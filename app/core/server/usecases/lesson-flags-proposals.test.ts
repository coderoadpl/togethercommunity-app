import { describe, expect, it, vi } from 'vitest';

import {
  changeProposalCourseGroupConflictError,
  changeProposalReference,
  changeProposalsBusy,
  lessonFlagsSentences,
  ok,
  type AppError,
  type Course,
  type CourseLesson,
  type CourseModule,
  type Identity,
  type Result,
  type ShopManagementKey,
  type ShopManagementScope,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { ChangeProposalTransaction, StorageProvider } from '../ports.js';
import {
  changeProposalOwnerViewFakes,
  type FakeChangeProposalTransactionHooks,
  createChangeProposalStoreFake,
  createChangeProposalTransactionFake,
  createQuarantinedImagesFake,
  createUnreadNotificationsFake,
  emptyCatalogState,
  fakeContentHash,
} from '../testing/change-proposal-fakes.js';
import { noProposedFiles } from '../testing/key-download-fakes.js';
import { approveChangeProposalGroup, createChangeProposalGroup, getChangeProposalGroup, submitGroupedChangeProposal } from './change-proposal-groups.js';
import { approveChangeProposal, getChangeProposal, submitChangeProposal } from './change-proposals.js';
import { shopManagementKeyCapabilities } from './shop-machine-auth.js';

const TENANT = 'tenant-acme';
const NEIGHBOUR = 'tenant-studio';
const OWNER = 'user-owner';
const ISSUER = 'user-issuer';
const NOW = '2026-03-01T10:00:00.000Z';
const KEY_ID = 'key-courses';
const SCOPES: ShopManagementScope[] = ['shop:courses:read', 'shop:courses:write'];
const CREATED_AT = '2026-01-01T00:00:00.000Z';
const RECEIPT_KEYS = ['appliedResourceId', 'createdAt', 'decisionNote', 'expiresAt', 'failureCode', 'groupId', 'id', 'input', 'operation', 'status', 'target'];
const NOTHING_NEW = 'it would change nothing the owner can see';

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  ...overrides,
});

const ownerSession: Ctx = { identity: identity() };

const keyCtx = (): Ctx => ({
  identity: identity({ userId: ISSUER, email: 'issuer@example.test' }),
  capabilities: shopManagementKeyCapabilities({ scopes: SCOPES, mode: 'propose' }),
  machineActor: { kind: 'shop_management_key', apiKeyId: KEY_ID, mode: 'propose' },
});

const shopKey = (id: string): ShopManagementKey => ({
  id, tenantId: TENANT, name: 'Course agent', keyHash: `hash-${id}`, scopes: SCOPES, mode: 'propose',
  issuedByUserId: ISSUER, createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
});

const course = (id: string, overrides: Partial<Course> = {}): Course => ({
  id, tenantId: TENANT, name: id, description: '', imageUrl: null, salesUrl: null, moduleOrder: [], publiclyVisible: false, archivedAt: null,
  legacyId: null, createdAt: CREATED_AT, ...overrides,
});

const lesson = (id: string, overrides: Partial<CourseLesson> = {}): CourseLesson => ({
  id, tenantId: TENANT, name: `Lesson ${id}`, isPreview: false, contents: [], legacyId: null, createdAt: CREATED_AT, ...overrides,
});

const courseModule = (id: string, courseIds: string[], lessonIds: readonly string[], tenantId = TENANT): CourseModule => ({
  id, tenantId, courseIds, title: id, prefix: null, name: id, legacyId: null, createdAt: CREATED_AT,
  chapters: [{ id: `${id}-chapter`, name: 'Chapter', contents: lessonIds.map((lessonId, index) => ({ id: `${id}-${String(index)}`, name: lessonId, lessonId })) }],
});

const refusingStorage = (): StorageProvider => {
  const refuse = () => { throw new Error('No storage call is expected'); };
  return {
    objectUrl: (_configuration, key) => new URL(`https://storage.example.test/${key}`),
    delete: refuse, list: refuse, getObject: refuse, putObject: refuse, probe: refuse, copyObject: refuse, digestObject: refuse, probeCors: refuse,
    presignPut: refuse, presignGet: refuse, head: refuse, healthcheck: refuse, test: refuse,
  };
};

const noSecrets = { resolve: async () => ok('{}') };

const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

type Operation =
  | 'lesson.set-duration'
  | 'lesson.set-preview'
  | 'lesson.update'
  | 'lesson.update-content'
  | 'lesson.create'
  | 'course.create'
  | 'course.update'
  | 'course.archive'
  | 'module.create';

const harness = (hooks: FakeChangeProposalTransactionHooks = {}) => {
  const state = emptyCatalogState();
  state.courses.push(
    course('course-private'),
    course('course-public', { publiclyVisible: true }),
    course('course-shelved', { publiclyVisible: true, archivedAt: '2026-02-01T00:00:00.000Z' }),
    { ...course('course-neighbour', { publiclyVisible: true }), tenantId: NEIGHBOUR },
  );
  state.lessons.push(
    lesson('lesson-plain', { durationMinutes: 15 }),
    lesson('lesson-public'),
    lesson('lesson-shelved'),
    lesson('lesson-free', { isPreview: true, durationMinutes: 10 }),
    lesson('lesson-loose'),
    { ...lesson('lesson-neighbour'), tenantId: NEIGHBOUR },
  );
  state.modules.push(
    courseModule('module-private', ['course-private'], ['lesson-plain']),
    courseModule('module-public', ['course-public'], ['lesson-public', 'lesson-free']),
    courseModule('module-shelved', ['course-shelved'], ['lesson-shelved']),
    courseModule('module-neighbour', ['course-neighbour'], ['lesson-neighbour'], NEIGHBOUR),
  );
  const keys = [shopKey(KEY_ID)];
  const store = createChangeProposalStoreFake(keys);
  const transaction = createChangeProposalTransactionFake(state, store, noSecrets, hooks);
  const accounts = [
    { userId: ISSUER, email: 'issuer@example.test', ownerOf: [TENANT] },
    { userId: OWNER, email: 'owner@example.test', ownerOf: [TENANT] },
  ];
  let sequence = 0;
  const deps = {
    changeProposalTransaction: transaction,
    changeProposals: store.repository,
    changeProposalGroups: store.groups,
    changeProposalEvents: store.events,
    shopManagementKeys: { listByTenant: async (tenantId: string) => keys.filter((key) => key.tenantId === tenantId) },
    ...createUnreadNotificationsFake(accounts),
    ...changeProposalOwnerViewFakes(state, accounts),
    ...noProposedFiles(),
    storage: refusingStorage(),
    quarantinedImages: createQuarantinedImagesFake(state, store).repository,
    secretResolver: noSecrets,
    contentHash: fakeContentHash,
    logger: { error: vi.fn<(message: string) => void>() },
    ids: { nextId: () => `generated-${String(++sequence)}` },
    clock: { nowIso: () => NOW },
  };
  const propose = (operation: Operation, input: unknown) => submitChangeProposal(keyCtx(), { operation, input }, deps);
  const approve = async (id: string) => unwrap(await approveChangeProposal(ownerSession, { id }, deps));
  const group = async () => unwrap(await createChangeProposalGroup(keyCtx(), { title: 'Lesson flags' }, deps)).id;
  const join = (groupId: string, operation: Operation, input: unknown) => submitGroupedChangeProposal(keyCtx(), { groupId, operation, input }, deps);
  const approveGroup = async (groupId: string) => {
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, deps));
    return unwrap(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: shown.items.map((item) => item.id) }, deps));
  };
  const lessonRow = (id: string) => state.lessons.find((row) => row.tenantId === TENANT && row.id === id);
  const courseRow = (id: string) => state.courses.find((row) => row.tenantId === TENANT && row.id === id);
  const moduleRow = (id: string) => state.modules.find((row) => row.tenantId === TENANT && row.id === id);
  const show = async (id: string) => unwrap(await getChangeProposal(ownerSession, { id }, deps));
  return { state, store, transaction, deps, propose, approve, show, group, join, approveGroup, lessonRow, courseRow, moduleRow };
};

type Harness = ReturnType<typeof harness>;

describe('proposing a lesson duration', () => {
  it('stores the duration before and after, answers only the receipt, locks the lesson and changes nothing live', async () => {
    const h = harness();
    const before = structuredClone(h.state);

    const receipt = unwrap(await h.propose('lesson.set-duration', { id: 'lesson-plain', durationMinutes: 45 }));

    expect(Object.keys(receipt).sort()).toEqual(RECEIPT_KEYS);
    expect(receipt).toMatchObject({ status: 'pending', operation: 'lesson.set-duration', target: { kind: 'lesson', id: 'lesson-plain' }, input: { id: 'lesson-plain', durationMinutes: 45 } });
    expect(h.store.proposals[0]?.effect).toEqual({ durationMinutes: { before: 15, after: 45 } });
    expect(h.state).toEqual(before);
    expect(h.transaction.locks).toEqual([{ kind: 'lesson', id: 'lesson-plain' }]);
  });

  it.each([
    ['zero', { durationMinutes: 0 }],
    ['a negative number', { durationMinutes: -5 }],
    ['more than a day', { durationMinutes: 1441 }],
    ['a fraction', { durationMinutes: 2.5 }],
    ['a string', { durationMinutes: '30' }],
    ['a missing field', {}],
    ['an extra field', { durationMinutes: 30, isPreview: true }],
  ])('refuses %s as invalid, storing nothing', async (_label, fields) => {
    const h = harness();
    expect(await h.propose('lesson.set-duration', { id: 'lesson-plain', ...fields })).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid lesson duration' } });
    expect(h.store.proposals).toEqual([]);
  });

  it('accepts a day and a removal, and replaces a stored duration longer than a day', async () => {
    const h = harness();
    unwrap(await h.propose('lesson.set-duration', { id: 'lesson-plain', durationMinutes: 1440 }));
    unwrap(await h.propose('lesson.set-duration', { id: 'lesson-free', durationMinutes: null }));
    h.state.lessons[1] = lesson('lesson-public', { durationMinutes: 2000 });
    unwrap(await h.propose('lesson.set-duration', { id: 'lesson-public', durationMinutes: 60 }));
    expect(h.store.proposals.map((proposal) => proposal.effect)).toEqual([
      { durationMinutes: { before: 15, after: 1440 } },
      { durationMinutes: { before: 10, after: null } },
      { durationMinutes: { before: 2000, after: 60 } },
    ]);
  });

  it.each([
    ['the stored duration', 'lesson-plain', 15],
    ['no duration for a lesson without one', 'lesson-public', null],
  ])('refuses %s as a change of nothing', async (_label, id, durationMinutes) => {
    const h = harness();
    expect(await h.propose('lesson.set-duration', { id, durationMinutes })).toEqual({ ok: false, error: { code: 'validation', message: `Invalid lesson duration: ${NOTHING_NEW}` } });
    expect(h.store.proposals).toEqual([]);
  });

  it.each([
    ['a missing lesson', 'lesson-missing'],
    ['a lesson of another workspace', 'lesson-neighbour'],
  ])('answers %s as not found', async (_label, id) => {
    const h = harness();
    expect(await h.propose('lesson.set-duration', { id, durationMinutes: 30 })).toEqual({ ok: false, error: { code: 'not_found', message: 'Lesson not found' } });
    expect(h.store.proposals).toEqual([]);
  });

  it('writes only the duration on approval with one entity version by the owner, and leaves the content version of a lesson that is no preview', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('lesson.set-duration', { id: 'lesson-plain', durationMinutes: 45 }));
    const others = structuredClone(h.state.lessons.filter((row) => row.id !== 'lesson-plain'));
    const modules = structuredClone(h.state.modules);

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied', appliedResourceId: 'lesson-plain' });

    expect(h.lessonRow('lesson-plain')).toEqual(lesson('lesson-plain', { durationMinutes: 45 }));
    expect(h.state.lessons.filter((row) => row.id !== 'lesson-plain')).toEqual(others);
    expect(h.state.modules).toEqual(modules);
    expect(h.state.entityVersionAuthors).toEqual([OWNER]);
    expect(h.state.contentVersionBumps).toBe(0);
  });

  it('removes the duration and moves the content version of a preview lesson', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('lesson.set-duration', { id: 'lesson-free', durationMinutes: null }));
    await h.approve(receipt.id);
    expect(h.lessonRow('lesson-free')).toEqual(lesson('lesson-free', { isPreview: true }));
    expect(h.state.contentVersionBumps).toBe(1);
  });

  it.each([
    ['the stored duration moved', (h: Harness) => { h.state.lessons[0] = lesson('lesson-plain', { durationMinutes: 20 }); }],
    ['the stored duration was removed', (h: Harness) => { h.state.lessons[0] = lesson('lesson-plain'); }],
    ['the lesson is gone', (h: Harness) => { h.state.lessons.splice(0, 1); }],
  ])('ends stale, writing nothing, when %s after submission', async (_label, move) => {
    const h = harness();
    const receipt = unwrap(await h.propose('lesson.set-duration', { id: 'lesson-plain', durationMinutes: 45 }));
    move(h);
    const before = structuredClone(h.state);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale', appliedResourceId: null });
    expect(h.state).toEqual(before);
    expect(h.state.entityVersionAuthors).toEqual([]);
  });
});

describe('proposing a lesson preview flag', () => {
  it.each([
    ['only a private course contains it', 'lesson-plain'],
    ['no course contains it', 'lesson-loose'],
  ])('refuses turning it on when %s, the rule of the live lesson editor', async (_label, id) => {
    const h = harness();
    expect(await h.propose('lesson.set-preview', { id, isPreview: true })).toEqual({ ok: false, error: { code: 'validation', message: 'Preview requires a publicly visible course' } });
    expect(h.store.proposals).toEqual([]);
  });

  it('turns it on through an archived publicly visible course, keeping every placing course with its visibility and archive state in id order', async () => {
    const h = harness();
    h.moduleRow('module-private')?.chapters[0]?.contents.push({ id: 'module-private-extra', name: 'Shelved', lessonId: 'lesson-shelved' });
    const before = structuredClone(h.state);

    unwrap(await h.propose('lesson.set-preview', { id: 'lesson-shelved', isPreview: true }));

    const placingCourses = [
      { id: 'course-private', publiclyVisible: false, archived: false },
      { id: 'course-shelved', publiclyVisible: true, archived: true },
    ];
    expect(h.store.proposals[0]?.effect).toEqual({ isPreview: { before: false, after: true }, placingCourses: { before: placingCourses, after: placingCourses } });
    expect(h.state).toEqual(before);
    expect(h.transaction.locks).toEqual([{ kind: 'lesson', id: 'lesson-shelved' }]);
  });

  it('keeps only the flag when turning it off, even when no publicly visible course contains the lesson', async () => {
    const h = harness();
    Object.assign(h.courseRow('course-public') ?? {}, { publiclyVisible: false });
    unwrap(await h.propose('lesson.set-preview', { id: 'lesson-free', isPreview: false }));
    expect(h.store.proposals[0]?.effect).toEqual({ isPreview: { before: true, after: false } });
  });

  it('shows the owner the lesson and the titles of its public placing courses, marking an archived one, and no course for a turn-off', async () => {
    const h = harness();
    h.moduleRow('module-private')?.chapters[0]?.contents.push({ id: 'module-private-extra', name: 'Public', lessonId: 'lesson-public' });
    h.moduleRow('module-shelved')?.chapters[0]?.contents.push({ id: 'module-shelved-extra', name: 'Public', lessonId: 'lesson-public' });
    const on = unwrap(await h.propose('lesson.set-preview', { id: 'lesson-public', isPreview: true }));
    const off = unwrap(await h.propose('lesson.set-preview', { id: 'lesson-free', isPreview: false }));

    const shown = await h.show(on.id);
    expect(shown.targetLabel).toBe('Lesson lesson-public');
    expect(shown.accessLabels).toEqual({
      courses: [{ id: 'course-public', title: 'course-public' }, { id: 'course-shelved', title: 'course-shelved' }],
      modules: [],
      lessons: [],
      archivedCourses: ['course-shelved'],
    });
    expect(lessonFlagsSentences(shown, { courses: shown.accessLabels?.courses ?? [] })?.[1]).toEqual({ kind: 'preview-public-courses', courses: [{ id: 'course-public', title: 'course-public' }] });
    const shownOff = await h.show(off.id);
    expect(shownOff.targetLabel).toBe('Lesson lesson-free');
    expect(shownOff.accessLabels).toBeUndefined();
  });

  it('names the courses public at submission by the names they hold when the owner reads, whatever their visibility then', async () => {
    const h = harness();
    h.moduleRow('module-private')?.chapters[0]?.contents.push({ id: 'module-private-extra', name: 'Public', lessonId: 'lesson-public' });
    const on = unwrap(await h.propose('lesson.set-preview', { id: 'lesson-public', isPreview: true }));
    Object.assign(h.courseRow('course-public') ?? {}, { publiclyVisible: false, name: 'Ceramics, now private' });
    Object.assign(h.courseRow('course-private') ?? {}, { publiclyVisible: true, name: 'Glazes, now public' });

    const shown = await h.show(on.id);

    expect(lessonFlagsSentences(shown, { courses: shown.accessLabels?.courses ?? [] })?.[1])
      .toEqual({ kind: 'preview-public-courses', courses: [{ id: 'course-public', title: 'Ceramics, now private' }] });
    expect(shown.accessLabels?.courses).toEqual([{ id: 'course-public', title: 'Ceramics, now private' }]);
  });

  it.each([
    ['on for a preview lesson', 'lesson-free', true],
    ['off for a lesson that is no preview', 'lesson-plain', false],
  ])('refuses %s as a change of nothing', async (_label, id, isPreview) => {
    const h = harness();
    expect(await h.propose('lesson.set-preview', { id, isPreview })).toEqual({ ok: false, error: { code: 'validation', message: `Invalid lesson preview flag: ${NOTHING_NEW}` } });
  });

  it.each([
    ['a missing field', {}],
    ['a string', { isPreview: 'true' }],
    ['an extra field', { isPreview: true, durationMinutes: 5 }],
  ])('refuses %s as invalid', async (_label, fields) => {
    const h = harness();
    expect(await h.propose('lesson.set-preview', { id: 'lesson-public', ...fields })).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid lesson preview flag' } });
  });

  it.each([
    ['a missing lesson', 'lesson-missing'],
    ['a lesson of another workspace', 'lesson-neighbour'],
  ])('answers %s as not found', async (_label, id) => {
    const h = harness();
    expect(await h.propose('lesson.set-preview', { id, isPreview: true })).toEqual({ ok: false, error: { code: 'not_found', message: 'Lesson not found' } });
  });

  it.each([
    ['on', 'lesson-public', true],
    ['off', 'lesson-free', false],
  ])('writes only the flag when turning it %s, records one entity version and always moves the content version', async (_label, id, isPreview) => {
    const h = harness();
    const receipt = unwrap(await h.propose('lesson.set-preview', { id, isPreview }));
    const stored = structuredClone(h.lessonRow(id));
    const others = structuredClone(h.state.lessons.filter((row) => row.id !== id));
    const courses = structuredClone(h.state.courses);
    const modules = structuredClone(h.state.modules);

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied', appliedResourceId: id });

    expect(h.lessonRow(id)).toEqual({ ...stored, isPreview });
    expect(h.state.lessons.filter((row) => row.id !== id)).toEqual(others);
    expect(h.state.courses).toEqual(courses);
    expect(h.state.modules).toEqual(modules);
    expect(h.state.entityVersionAuthors).toEqual([OWNER]);
    expect(h.state.contentVersionBumps).toBe(1);
  });

  it.each([
    ['the flag was turned on live', (h: Harness) => { Object.assign(h.lessonRow('lesson-public') ?? {}, { isPreview: true }); }],
    ['the lesson is gone', (h: Harness) => { h.state.lessons.splice(1, 1); }],
    ['the placing course was made private', (h: Harness) => { Object.assign(h.courseRow('course-public') ?? {}, { publiclyVisible: false }); }],
    ['the placing course was archived', (h: Harness) => { Object.assign(h.courseRow('course-public') ?? {}, { archivedAt: NOW }); }],
    ['another course started to contain the lesson', (h: Harness) => { h.moduleRow('module-private')?.courseIds.push('course-shelved'); h.moduleRow('module-private')?.chapters[0]?.contents.push({ id: 'moved', name: 'Public', lessonId: 'lesson-public' }); }],
    ['the placing course no longer contains the lesson', (h: Harness) => { Object.assign(h.moduleRow('module-public') ?? {}, { courseIds: [] }); }],
  ])('ends a turn-on stale, writing nothing, when %s after submission', async (_label, move) => {
    const h = harness();
    const receipt = unwrap(await h.propose('lesson.set-preview', { id: 'lesson-public', isPreview: true }));
    move(h);
    const before = structuredClone(h.state);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale', appliedResourceId: null });
    expect(h.state).toEqual(before);
    expect(h.state.entityVersionAuthors).toEqual([]);
    expect(h.state.contentVersionBumps).toBe(0);
  });

  it('ends a turn-on stale when a restored course moves the archive state, and applies it when nothing it kept moved', async () => {
    const h = harness();
    const shelved = unwrap(await h.propose('lesson.set-preview', { id: 'lesson-shelved', isPreview: true }));
    Object.assign(h.courseRow('course-shelved') ?? {}, { archivedAt: null });
    expect(await h.approve(shelved.id)).toMatchObject({ status: 'stale' });
    const kept = unwrap(await h.propose('lesson.set-preview', { id: 'lesson-shelved', isPreview: true }));
    expect(await h.approve(kept.id)).toMatchObject({ status: 'applied' });
    expect(h.lessonRow('lesson-shelved')?.isPreview).toBe(true);
  });

  it('applies a turn-off whose placing course moved, since it keeps only the flag, and ends it stale when the flag moved', async () => {
    const h = harness();
    const off = unwrap(await h.propose('lesson.set-preview', { id: 'lesson-free', isPreview: false }));
    Object.assign(h.courseRow('course-public') ?? {}, { publiclyVisible: false });
    expect(await h.approve(off.id)).toMatchObject({ status: 'applied' });
    expect(h.lessonRow('lesson-free')?.isPreview).toBe(false);

    Object.assign(h.lessonRow('lesson-free') ?? {}, { isPreview: true });
    const again = unwrap(await h.propose('lesson.set-preview', { id: 'lesson-free', isPreview: false }));
    Object.assign(h.lessonRow('lesson-free') ?? {}, { isPreview: false });
    expect(await h.approve(again.id)).toMatchObject({ status: 'stale' });
  });
});

describe('lesson duration and preview items in a group', () => {
  const PREVIEW_ON = ['lesson.set-preview', { id: 'lesson-public', isPreview: true }] as const;
  const CONTENT = ['lesson.update-content', { id: 'lesson-public', contents: [] }] as const;
  const DURATION = ['lesson.set-duration', { id: 'lesson-public', durationMinutes: 30 }] as const;
  const REACH = ['course.update', { id: 'course-private', publiclyVisible: true }] as const;
  const ARCHIVE = ['course.archive', { courseId: 'course-shelved' }] as const;

  it.each([
    ['a second duration item of one lesson', 'lesson_duration_repeated', DURATION, ['lesson.set-duration', { id: 'lesson-public', durationMinutes: null }]],
    ['a second preview item of one lesson', 'lesson_preview_repeated', PREVIEW_ON, PREVIEW_ON],
    ['a preview item after a content item of the lesson', 'lesson_preview_with_content', CONTENT, PREVIEW_ON],
    ['a content item after a preview item of the lesson', 'lesson_content_with_preview', PREVIEW_ON, CONTENT],
    ['a preview item after a visibility change of another course', 'lesson_preview_with_reach', REACH, PREVIEW_ON],
    ['a visibility change of another course after a preview item', 'course_reach_with_lesson_preview', PREVIEW_ON, REACH],
    ['an archive of another course after a preview item', 'course_reach_with_lesson_preview', PREVIEW_ON, ARCHIVE],
  ] as const)('refuses %s naming the earlier item, storing nothing more', async (_label, kind, first, second) => {
    const h = harness();
    const groupId = await h.group();
    const earlier = unwrap(await h.join(groupId, first[0], first[1])).items.at(-1)?.id ?? '';
    const before = structuredClone(h.state);

    expect(await h.join(groupId, second[0], second[1])).toEqual({ ok: false, error: changeProposalCourseGroupConflictError({ kind, existingId: earlier }) });
    expect(h.store.proposals).toHaveLength(1);
    expect(h.state).toEqual(before);
  });

  it('applies a duration, a rename and a preview change of one lesson in their order, locking the placing course and module before the lesson', async () => {
    const h = harness();
    const groupId = await h.group();
    unwrap(await h.join(groupId, DURATION[0], DURATION[1]));
    unwrap(await h.join(groupId, 'lesson.update', { id: 'lesson-public', name: 'Tasting' }));
    unwrap(await h.join(groupId, PREVIEW_ON[0], PREVIEW_ON[1]));
    const locksBefore = h.transaction.locks.length;
    const courseLocksBefore = h.transaction.courseLocks.length;

    expect(await h.approveGroup(groupId)).toMatchObject({ status: 'applied' });

    expect(h.lessonRow('lesson-public')).toEqual(lesson('lesson-public', { name: 'Tasting', durationMinutes: 30, isPreview: true }));
    expect(h.transaction.courseLocks.slice(courseLocksBefore)[0]).toEqual({ courseIds: ['course-public'], targetLocksBefore: locksBefore });
    const approvalLocks = h.transaction.locks.slice(locksBefore);
    expect(approvalLocks[0]).toEqual({ kind: 'module', id: 'module-public' });
    expect(approvalLocks.slice(1).map((lock) => lock.kind)).toEqual(['lesson', 'settings', 'lesson', 'lesson', 'lesson']);
    expect(h.state.entityVersionAuthors).toEqual([OWNER, OWNER, OWNER]);
  });

  it('answers busy when a course comes to place the lesson after the group locked its placement, taking no lock out of order', async () => {
    const attach = { armed: false };
    const h = harness({
      afterTargetLock: (tenantId, target, _found, state) => {
        if (!attach.armed || target.kind !== 'lesson' || target.id !== 'lesson-public') return;
        attach.armed = false;
        const bridge = state.modules.find((row) => row.tenantId === tenantId && row.id === 'module-bridge');
        if (bridge !== undefined) bridge.courseIds = ['course-private'];
      },
    });
    h.state.modules.push(courseModule('module-bridge', [], ['lesson-public']));
    const groupId = await h.group();
    unwrap(await h.join(groupId, PREVIEW_ON[0], PREVIEW_ON[1]));
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps));
    const before = structuredClone(h.state);
    const locksBefore = h.transaction.locks.length;
    const courseLocksBefore = h.transaction.courseLocks.length;
    const placementLocksBefore = h.transaction.lessonPlacementLocks.length;
    attach.armed = true;

    expect(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: shown.items.map((item) => item.id) }, h.deps))
      .toEqual({ ok: false, error: changeProposalsBusy() });

    expect(h.lessonRow('lesson-public')?.isPreview).toBe(false);
    expect(h.state.lessons).toEqual(before.lessons);
    const approvalLocks = h.transaction.locks.slice(locksBefore);
    const firstLesson = approvalLocks.findIndex((lock) => lock.kind === 'lesson');
    expect(approvalLocks.slice(firstLesson).map((lock) => lock.kind)).toEqual(['lesson', 'settings', 'lesson']);
    expect(h.transaction.courseLocks.slice(courseLocksBefore).every((lock) => lock.targetLocksBefore <= locksBefore + firstLesson)).toBe(true);
    expect(h.transaction.lessonPlacementLocks.slice(placementLocksBefore).every((lock) => lock.targetLocksBefore <= locksBefore + firstLesson)).toBe(true);
    expect(h.store.proposals[0]?.status).toBe('pending');
  });

  it('answers busy when the ordered course pass does not return a placing course, taking no second course lock', async () => {
    const h = harness();
    const groupId = await h.group();
    unwrap(await h.join(groupId, PREVIEW_ON[0], PREVIEW_ON[1]));
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps));
    const passing: ChangeProposalTransaction = {
      ...h.transaction,
      run: (tenantId, operation) => h.transaction.run(tenantId, (scope) => operation({
        ...scope,
        repositories: {
          ...scope.repositories,
          targets: {
            ...scope.repositories.targets,
            lockCourses: async (lockTenantId, courseIds) =>
              (await scope.repositories.targets.lockCourses(lockTenantId, courseIds)).filter((id) => id !== 'course-public'),
          },
        },
      })),
    };
    const before = structuredClone(h.state);
    const courseLocksBefore = h.transaction.courseLocks.length;
    const placementLocksBefore = h.transaction.lessonPlacementLocks.length;

    expect(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: shown.items.map((item) => item.id) }, { ...h.deps, changeProposalTransaction: passing }))
      .toEqual({ ok: false, error: changeProposalsBusy() });

    expect(h.state.lessons).toEqual(before.lessons);
    expect(h.transaction.courseLocks.slice(courseLocksBefore).map((lock) => lock.courseIds)).toEqual([['course-public']]);
    expect(h.transaction.lessonPlacementLocks.slice(placementLocksBefore)).toEqual([]);
    expect(h.store.proposals[0]?.status).toBe('pending');
  });

  const PREVIEW_LIVE_ID_ONLY = 'a lesson preview change names a live lesson by its id; propose the preview flag of a lesson an item of this group creates once that group is approved';

  it.each([
    ['lesson.set-duration', { durationMinutes: 30 }, 'a lesson duration change names a live lesson by its id; propose the duration of a lesson an item of this group creates once that group is approved'],
    ['lesson.set-preview', { isPreview: true }, PREVIEW_LIVE_ID_ONLY],
  ] as const)('refuses %s naming a lesson an earlier item of the group creates, with the message of that operation', async (operation, fields, message) => {
    const h = harness();
    const groupId = await h.group();
    const created = unwrap(await h.join(groupId, 'lesson.create', { name: 'Clay' })).items.at(-1)?.id ?? '';

    expect(await h.join(groupId, operation, { id: changeProposalReference(created), ...fields }))
      .toEqual({ ok: false, error: { code: 'validation', message: `"id" cannot hold a proposal reference: ${message}` } });
    expect(h.store.proposals).toHaveLength(1);
  });

  it.each([
    ['lesson.set-duration', { durationMinutes: 30 }],
    ['lesson.set-preview', { isPreview: true }],
  ] as const)('refuses %s outside a group naming a reference, with the message shared by every proposal outside a group', async (operation, fields) => {
    const h = harness();

    expect(await h.propose(operation, { id: changeProposalReference('item-1'), ...fields })).toEqual({ ok: false, error: {
      code: 'validation',
      message: '"id" starts with $proposal:: a proposal reference stands only in an item of a group, and no value of a proposal outside a group may start like one',
    } });
    expect(h.store.proposals).toEqual([]);
  });

  it('never reaches the placement rule between a new module and a preview item: each side is refused by its reference rule first', async () => {
    const h = harness();
    const groupId = await h.group();
    const courseItem = unwrap(await h.join(groupId, 'course.create', { name: 'Ceramics' })).items.at(-1)?.id ?? '';
    const lessonItem = unwrap(await h.join(groupId, 'lesson.create', { name: 'Clay' })).items.at(-1)?.id ?? '';
    unwrap(await h.join(groupId, 'module.create', { courseId: changeProposalReference(courseItem), title: 'Basics', chapters: [{ name: 'Start', lessons: [changeProposalReference(lessonItem)] }] }));

    expect(await h.join(groupId, 'lesson.set-preview', { id: changeProposalReference(lessonItem), isPreview: true })).toEqual({ ok: false, error: { code: 'validation', message: `"id" cannot hold a proposal reference: ${PREVIEW_LIVE_ID_ONLY}` } });

    const other = await h.group();
    const otherCourse = unwrap(await h.join(other, 'course.create', { name: 'Glazes' })).items.at(-1)?.id ?? '';
    unwrap(await h.join(other, PREVIEW_ON[0], PREVIEW_ON[1]));

    expect(await h.join(other, 'module.create', { courseId: changeProposalReference(otherCourse), title: 'Basics', chapters: [{ name: 'Start', lessons: ['lesson-public'] }] }))
      .toEqual({ ok: false, error: { code: 'validation', message: '"chapters.0.lessons.0" must name a lesson an earlier item of this group creates, as $proposal:<item id>; a new module places only lessons proposed in the same group' } });
    expect(h.store.proposals).toHaveLength(5);
  });

  it('allows a duration item beside a content item and a reach item, and a preview item of one lesson beside a content item of another', async () => {
    const h = harness();
    const groupId = await h.group();
    unwrap(await h.join(groupId, CONTENT[0], CONTENT[1]));
    unwrap(await h.join(groupId, DURATION[0], DURATION[1]));
    unwrap(await h.join(groupId, 'lesson.set-preview', { id: 'lesson-free', isPreview: false }));
    const other = await h.group();
    unwrap(await h.join(other, REACH[0], REACH[1]));
    unwrap(await h.join(other, 'lesson.set-duration', { id: 'lesson-free', durationMinutes: 20 }));
    expect(h.store.proposals).toHaveLength(5);
  });
});
