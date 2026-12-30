import { describe, expect, it } from 'vitest';

import {
  err,
  integrationUnavailable,
  ok,
  type ConsentDefinition,
  type Course,
  type CourseLesson,
  type CourseModule,
  type Identity,
  type LessonAttachment,
  type MemberCourseProgress,
  type Product,
  type StaffRole,
} from '#core/domain/index.js';

import type {
  ConsentDefinitionRepository,
  CourseLessonIdLookup,
  CourseLessonRepository,
  CourseModuleRepository,
  CourseRepository,
  CourseArchiveRepository,
  EntityVersionRecord,
  MemberCourseProgressRepository,
  ProductRepository,
} from '../ports.js';
import {
  archiveCourse,
  restoreCourse,
  attachModuleToCourse,
  createCourse,
  createLesson,
  createModule,
  deleteLesson,
  detachModuleFromCourse,
  listCourses,
  listLessonReferences,
  updateCourse,
  updateLesson,
  updateModule,
  updateProductAccessItems,
  type CourseWriteDeps,
} from './course-management.js';
import { serialCourseWriteFakeWithoutRollback } from '../testing/course-write-fake.js';

const now = '2026-07-12T00:00:00.000Z';

const identity = (tenantId: string | null, staffRole: StaffRole | null): Identity => ({
  userId: 'u1',
  email: 'creator@together.dev',
  name: 'Creator',
  emailVerified: true,
  tenantAccess: tenantId === null ? 'none' : staffRole === null ? 'member' : 'staff',
  tenantId,
  tenantSlug: tenantId ? 'studio' : null,
  tenantName: tenantId ? 'Studio' : null,
  staffRole,
  memberId: null,
image: null,
memberDisplayName: null,
memberBannedAt: null,
memberDmOptOutAt: null,
memberLanguage: null,
memberVideoAutoplay: false,
});

const course = (
  id: string,
  tenantId: string,
  moduleOrder: string[] = [],
  publiclyVisible = false,
): Course => ({
  id,
  tenantId,
  name: `Course ${id}`,
  description: '',
  imageUrl: null,
  moduleOrder,
  publiclyVisible,
  legacyId: null,
  createdAt: now,
});

const lesson = (id: string, tenantId: string): CourseLesson => ({
  id,
  tenantId,
  name: `Lesson ${id}`,
  isPreview: false,
  contents: [],
  legacyId: null,
  createdAt: now,
});

const module = (id: string, tenantId: string, courseIds: string[] = []): CourseModule => ({
  id,
  tenantId,
  courseIds,
  title: `Module ${id}`,
  prefix: null,
  name: `Module ${id}`,
  chapters: [],
  legacyId: null,
  createdAt: now,
});

const product = (id: string, tenantId: string): Product => ({
  id,
  tenantId,
  type: 'course',
  slug: id,
  title: `Product ${id}`,
  description: '',
  coverUrl: null,
  priceCents: 1000,
  currency: 'PLN',
  visibility: 'listed',
  salesChannel: 'any',
  deliveryMethod: 'pickup',
  published: false,
  accessItems: [],
  legacyId: null,
  createdAt: now,
});

const courseRepo = (store: Course[], versions: EntityVersionRecord[] = [], products: Product[] = []): CourseRepository & CourseArchiveRepository => ({
  list: async (tenantId) => store.filter((item) => item.tenantId === tenantId),
  findById: async (tenantId, id) =>
    store.find((item) => item.tenantId === tenantId && item.id === id) ?? null,
  findByIds: async (tenantId, ids) =>
    store.filter((item) => item.tenantId === tenantId && ids.includes(item.id)),
  create: async (_tenantId, item) => {
    store.push(item);
  },
  setArchived: async (tenantId, courseId, archivedAt, version) => {
    const index = store.findIndex((candidate) => candidate.tenantId === tenantId && candidate.id === courseId);
    const existing = store[index];
    if (existing === undefined) return { kind: 'not_found' };
    const references = products.filter((product) => product.tenantId === tenantId
      && product.accessItems.some((item) => item.courseId === courseId));
    if (archivedAt !== null && references.length > 0) {
      return { kind: 'referenced', productTitles: references.map((product) => product.title) };
    }
    const saved = { ...existing, archivedAt };
    versions.push(version);
    store[index] = saved;
    return { kind: 'saved', course: saved };
  },
  delete: async (tenantId, id) => {
    const index = store.findIndex((candidate) => candidate.tenantId === tenantId && candidate.id === id);
    if (index < 0) return false;
    store.splice(index, 1);
    return true;
  },
});

const moduleRepo = (store: CourseModule[]): CourseModuleRepository => ({
  list: async (tenantId) => store.filter((item) => item.tenantId === tenantId),
  findById: async (tenantId, id) =>
    store.find((item) => item.tenantId === tenantId && item.id === id) ?? null,
  findByIds: async (tenantId, ids) =>
    store.filter((item) => item.tenantId === tenantId && ids.includes(item.id)),
  create: async (_tenantId, item) => {
    store.push(item);
  },
  delete: async (tenantId, id) => {
    const index = store.findIndex((candidate) => candidate.tenantId === tenantId && candidate.id === id);
    if (index < 0) return false;
    store.splice(index, 1);
    return true;
  },
});

const lessonRepo = (store: CourseLesson[]): CourseLessonRepository & CourseLessonIdLookup => ({
  list: async (tenantId) => store.filter((item) => item.tenantId === tenantId),
  listPreviews: async () => [],
  listOutlines: async (tenantId) => store.filter((item) => item.tenantId === tenantId),
  findById: async (tenantId, id) =>
    store.find((item) => item.tenantId === tenantId && item.id === id) ?? null,
  findByIds: async (tenantId, ids) =>
    store.filter((item) => item.tenantId === tenantId && ids.includes(item.id)),
  existingIds: async (tenantId, ids) =>
    store.filter((item) => item.tenantId === tenantId && ids.includes(item.id)).map((item) => item.id),
  create: async (_tenantId, item) => {
    store.push(item);
  },
  delete: async (tenantId, id) => {
    const index = store.findIndex((candidate) => candidate.tenantId === tenantId && candidate.id === id);
    if (index < 0) return false;
    store.splice(index, 1);
    return true;
  },
});

const replaceIn = <T extends { id: string; tenantId: string }>(
  store: T[],
  versions: EntityVersionRecord[],
) => async (tenantId: string, item: T, version?: EntityVersionRecord): Promise<T | null> => {
  const index = store.findIndex((candidate) => candidate.tenantId === tenantId && candidate.id === item.id);
  if (index < 0) return null;
  if (version) versions.push(version);
  store[index] = item;
  return item;
};

const productRepo = (
  store: Product[],
  versions: EntityVersionRecord[] = [],
  contentVersionBumps: string[] = [],
): ProductRepository => ({
  listByTenant: async (tenantId) => store.filter((item) => item.tenantId === tenantId),
  listPublishedByTenant: async (tenantId) =>
    store.filter((item) => item.tenantId === tenantId && item.published),
  findById: async (tenantId, id) =>
    store.find((item) => item.tenantId === tenantId && item.id === id) ?? null,
  create: async (_tenantId, item) => {
    store.push(item);
    return 'created';
  },
  updateAccessItems: async (tenantId, id, accessItems, version, checkoutConsentDefinitionIds) => {
    const found = store.find((item) => item.tenantId === tenantId && item.id === id);
    if (!found) return null;
    const decided = typeof accessItems === 'function' ? accessItems(found) : accessItems;
    if (decided === null && checkoutConsentDefinitionIds === undefined) return ok(found);
    const previous = version?.(found);
    if (previous?.ok === false) return previous;
    if (previous) versions.push(previous.value);
    if (decided !== null) found.accessItems = decided;
    if (checkoutConsentDefinitionIds !== undefined) found.checkoutConsentDefinitionIds = checkoutConsentDefinitionIds;
    return ok(found);
  },
  setPublished: async (tenantId, id, published) => {
    const found = store.find((item) => item.tenantId === tenantId && item.id === id);
    if (found) found.published = published;
  },
  bumpContentVersion: async (tenantId) => {
    contentVersionBumps.push(tenantId);
  },
});

const progressRepo = (store: MemberCourseProgress[] = []): MemberCourseProgressRepository => ({
  findByMemberAndCourse: async () => null,
  listByMember: async (tenantId, memberId) =>
    store.filter((progress) => progress.tenantId === tenantId && progress.memberId === memberId),
  addCompletedLesson: async () => {
    throw new Error('not used');
  },
  removeCompletedLesson: async () => [],
  setLastViewed: async () => {
    throw new Error('not used');
  },
  update: async (_tenantId, progress) => progress,
  countReferencingLesson: async (tenantId, lessonId) =>
    store.filter(
      (progress) =>
        progress.tenantId === tenantId &&
        (progress.completedLessonIds.includes(lessonId) || progress.lastViewedLessonId === lessonId),
    ).length,
});

const pendingMicrotasks = () => new Promise<void>((resolve) => { setImmediate(resolve); });

const consentDefinition = (id: string, tenantId = 't-acme'): ConsentDefinition => ({
  id, tenantId, key: id, kind: 'optional_marketing', channel: 'email', doubleOptIn: false,
  documentRef: { mode: 'url', url: 'https://example.test/privacy' }, status: 'active', createdAt: now, updatedAt: now,
});
const deps = (input: {
  courses?: Course[];
  modules?: CourseModule[];
  lessons?: CourseLesson[];
  products?: Product[];
  progress?: MemberCourseProgress[];
  ids?: string[];
  versions?: EntityVersionRecord[];
  contentVersionBumps?: string[];
  attachments?: LessonAttachment[];
  removedObjects?: string[];
  storageDeleteFails?: boolean;
  errors?: string[];
} = {}): CourseWriteDeps & { checkoutConsentDefinitions: Pick<ConsentDefinitionRepository, 'findById'>; courses: CourseRepository & CourseArchiveRepository; lessons: CourseLessonRepository & CourseLessonIdLookup } => {
  const ids = input.ids ?? ['generated-id'];
  const versions = input.versions ?? [];
  const attachments = input.attachments ?? [];
  const courseStore = input.courses ?? [];
  const moduleStore = input.modules ?? [];
  const lessonStore = input.lessons ?? [];
  const courses = courseRepo(courseStore, versions, input.products);
  const modules = moduleRepo(moduleStore);
  const lessons = lessonRepo(lessonStore);
  const products = productRepo(input.products ?? [], versions, input.contentVersionBumps);
  return {
    logger: { error: (message) => input.errors?.push(message) },
    checkoutConsentDefinitions: { findById: async (tenantId, id) => id === 'consent-1' ? consentDefinition(id, tenantId) : null },
    courses,
    modules,
    lessons,
    courseWrites: serialCourseWriteFakeWithoutRollback({
      courses,
      modules,
      lessons,
      products,
      replaceCourse: replaceIn(courseStore, versions),
      replaceModule: replaceIn(moduleStore, versions),
      replaceLesson: replaceIn(lessonStore, versions),
    }),
    products,
    progress: progressRepo(input.progress ?? []),
    attachments: {
      create: async (_tenantId, attachment) => {
        attachments.push(attachment);
      },
      findById: async (tenantId, attachmentId) =>
        attachments.find((item) => item.tenantId === tenantId && item.id === attachmentId) ?? null,
      listByLesson: async (tenantId, lessonId) =>
        attachments.filter((item) => item.tenantId === tenantId && item.lessonId === lessonId),
      listReadyByLesson: async (tenantId, lessonId) =>
        attachments.filter(
          (item) => item.tenantId === tenantId && item.lessonId === lessonId && item.status === 'ready',
        ),
      markReady: async () => null,
      delete: async () => false,
    },
    storage: {
      putObject: async () => ok(undefined),
      list: async () => ok({ objects: [], continuationToken: null }),
      getObject: async () => ok(new Uint8Array()),
      objectUrl: (configuration, key) =>
        new URL(`${configuration.endpoint}/${configuration.bucket}/${key}`),
      probe: async () => ok({ code: 'storage.available', message: 'ok' }),
      copyObject: () => Promise.reject(new Error('copyObject is not used here')),
      digestObject: () => Promise.reject(new Error('digestObject is not used here')),
      probeCors: async (_configuration, origins) => origins.map((origin) => ({ origin, status: 'ok' })),
      presignPut: (request) => ok(request.url),
      presignGet: (request) => ok(request.url),
      delete: async (request) => {
        if (input.storageDeleteFails) return err(integrationUnavailable('Storage unavailable'));
        input.removedObjects?.push(request.url);
        return ok({ deleted: true });
      },
      head: async () => ok({ sizeBytes: 1 }),
      healthcheck: async () => ok({ healthy: true }),
      test: async () => ok({ code: 'storage.available', message: 'ok' }),
    },
    secretResolver: {
      resolve: async () => ok(JSON.stringify({
        provider: 'minio',
        endpoint: 'https://storage.example.test/prefix',
        region: 'eu-central-1',
        bucket: 'creator-files',
        accessKeyId: 'access-key',
        secretAccessKey: 'secret-key',
      })),
    },
    ids: {
      nextId: () => {
        const next = ids.shift();
        if (!next) throw new Error('No fake ID available');
        return next;
      },
    },
    clock: { nowIso: () => now },
  };
};

describe('course management use-cases', () => {
  it('lists only courses from the staff tenant', async () => {
    const result = await listCourses(
      { identity: identity('t-acme', 'owner') },
      deps({ courses: [course('c1', 't-acme'), course('c2', 't-other')] }),
    );
    expect(result.ok && result.value.map((item) => item.id)).toEqual(['c1']);
  });

  it('enforces the declared course capability independently for reads and writes', async () => {
    const d = deps({ courses: [course('c1', 't-acme')] });
    const ctx = {
      identity: identity('t-acme', 'owner'),
      capabilities: ['course:read'] as const,
    };
    expect(await listCourses(ctx, d)).toMatchObject({ ok: true });
    expect(await createCourse(ctx, { name: 'Course', imageUrl: null }, d)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('creates and updates a course', async () => {
    const store: Course[] = [];
    const d = deps({ courses: store, ids: ['course-1', 'course-snapshot-1'] });
    const created = await createCourse(
      { identity: identity('t-acme', 'admin') },
      { name: 'Course', imageUrl: null },
      d,
    );
    expect(created).toMatchObject({ ok: true, value: { id: 'course-1', tenantId: 't-acme' } });

    const updated = await updateCourse(
      { identity: identity('t-acme', 'admin') },
      { id: 'course-1', name: 'Updated' },
      d,
    );
    expect(updated).toMatchObject({ ok: true, value: { name: 'Updated' } });
    expect(store[0]?.name).toBe('Updated');
  });

  it('invalidates the public offer when visibility or visible offer details change', async () => {
    const contentVersionBumps: string[] = [];
    const d = deps({
      courses: [course('c1', 't-acme')],
      ids: ['snapshot-1', 'snapshot-2', 'snapshot-3', 'snapshot-4'],
      contentVersionBumps,
    });
    const ctx = { identity: identity('t-acme', 'owner') };

    expect(await updateCourse(ctx, { id: 'c1', name: 'Renamed' }, d)).toMatchObject({ ok: true });
    expect(contentVersionBumps).toEqual([]);

    expect(await updateCourse(ctx, { id: 'c1', publiclyVisible: true }, d)).toMatchObject({
      ok: true,
      value: { publiclyVisible: true },
    });
    expect(contentVersionBumps).toEqual(['t-acme']);

    expect(await updateCourse(ctx, { id: 'c1', publiclyVisible: true }, d)).toMatchObject({ ok: true });
    expect(contentVersionBumps).toEqual(['t-acme']);
    expect(await updateCourse(ctx, { id: 'c1', salesUrl: 'https://courses.example.org/offer' }, d)).toMatchObject({ ok: true });
    expect(contentVersionBumps).toEqual(['t-acme', 't-acme']);
  });

  it('refuses to make a lesson a free preview outside a publicly visible course', async () => {
    const chapters = [
      { id: 'ch1', name: 'Chapter', contents: [{ id: 'ct1', name: 'Intro', lessonId: 'l1' }] },
    ];
    const d = deps({
      courses: [course('c1', 't-acme')],
      lessons: [lesson('l1', 't-acme')],
      modules: [{ ...module('m1', 't-acme', ['c1']), chapters }],
      ids: ['snapshot-1'],
    });

    expect(
      await updateLesson({ identity: identity('t-acme', 'owner') }, { id: 'l1', isPreview: true }, d),
    ).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('allows a free preview once a referencing course is publicly visible', async () => {
    const chapters = [
      { id: 'ch1', name: 'Chapter', contents: [{ id: 'ct1', name: 'Intro', lessonId: 'l1' }] },
    ];
    const lessons = [lesson('l1', 't-acme')];
    const d = deps({
      courses: [course('c1', 't-acme'), course('c2', 't-acme', [], true)],
      lessons,
      modules: [{ ...module('m1', 't-acme', ['c1', 'c2']), chapters }],
      ids: ['snapshot-1', 'snapshot-2'],
    });
    const ctx = { identity: identity('t-acme', 'owner') };

    expect(await updateLesson(ctx, { id: 'l1', isPreview: true }, d)).toMatchObject({
      ok: true,
      value: { isPreview: true },
    });
    expect(await updateLesson(ctx, { id: 'l1', isPreview: false }, d)).toMatchObject({
      ok: true,
      value: { isPreview: false },
    });
  });

  it('refuses to create a lesson that is a free preview from the start', async () => {
    const store: CourseLesson[] = [];
    const d = deps({ lessons: store, ids: ['lesson-1'] });

    expect(
      await createLesson({ identity: identity('t-acme', 'owner') }, { name: 'Intro', isPreview: true }, d),
    ).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(store).toEqual([]);
  });

  it('snapshots the previous course state before applying an update', async () => {
    const versions: EntityVersionRecord[] = [];
    const d = deps({
      courses: [course('c1', 't-acme')],
      ids: ['snapshot-1'],
      versions,
    });
    const result = await updateCourse(
      { identity: identity('t-acme', 'owner') },
      { id: 'c1', name: 'Renamed' },
      d,
    );
    expect(result.ok).toBe(true);
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      id: 'snapshot-1',
      entityKind: 'course',
      entityId: 'c1',
      schemaVersion: 6,
      createdBy: 'u1',
    });
    // The snapshot captures the PREVIOUS name, not the new one.
    expect(versions[0]?.payload).toMatchObject({ id: 'c1', name: 'Course c1' });
  });

  it('snapshots module, lesson and product updates in the same write-through path', async () => {
    const versions: EntityVersionRecord[] = [];
    const d = deps({
      courses: [course('c1', 't-acme')],
      modules: [module('m1', 't-acme', ['c1'])],
      lessons: [lesson('l1', 't-acme')],
      products: [product('p1', 't-acme')],
      ids: ['v-module', 'v-lesson', 'v-product'],
      versions,
    });
    const ctx = { identity: identity('t-acme', 'owner') };

    await updateModule(ctx, { id: 'm1', title: 'New title' }, d);
    await updateLesson(ctx, { id: 'l1', name: 'New lesson name' }, d);
    await updateProductAccessItems(ctx, { id: 'p1', accessItems: [{ level: 'course', courseId: 'c1' }] }, d);

    expect(versions.map((v) => v.entityKind)).toEqual(['course_module', 'course_lesson', 'product']);
    expect(versions.map((v) => v.schemaVersion)).toEqual([1, 7, 13]);
    expect(versions[0]?.payload).toMatchObject({ id: 'm1', title: 'Module m1' });
    expect(versions[1]?.payload).toMatchObject({ id: 'l1', name: 'Lesson l1' });
    expect(versions[2]?.payload).toMatchObject({ id: 'p1', title: 'Product p1' });
  });

  it('creates a lesson with closed typed blocks and rejects unknown block shapes', async () => {
    const d = deps({ lessons: [], ids: ['lesson-1'] });
    const created = await createLesson(
      { identity: identity('t-acme', 'owner') },
      {
        name: 'Intro',
        contents: [{ type: 'link', url: 'https://example.com', description: 'Read' }],
      },
      d,
    );
    expect(created).toMatchObject({ ok: true, value: { id: 'lesson-1' } });

    const invalid = await createLesson(
      { identity: identity('t-acme', 'owner') },
      { name: 'Broken', contents: [{ type: 'audio', url: 'https://example.com' }] },
      d,
    );
    expect(invalid).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('updates a lesson by replacing ordered contents', async () => {
    const d = deps({ lessons: [lesson('l1', 't-acme')] });
    const result = await updateLesson(
      { identity: identity('t-acme', 'owner') },
      { id: 'l1', contents: [{ type: 'html', html: '<p>Hi</p>' }] },
      d,
    );
    expect(result).toMatchObject({ ok: true, value: { contents: [{ type: 'html' }] } });
  });

  it('creates and updates modules with computed names', async () => {
    const d = deps({
      courses: [course('c1', 't-acme')],
      lessons: [lesson('l1', 't-acme')],
      modules: [],
      ids: ['module-1', 'module-snapshot-1'],
    });
    const created = await createModule(
      { identity: identity('t-acme', 'owner') },
      {
        courseIds: ['c1'],
        title: 'Basics',
        prefix: '01',
        chapters: [{ id: 'chapter-1', name: 'Start', contents: [{ id: 'content-1', name: 'Intro', lessonId: 'l1' }] }],
      },
      d,
    );
    expect(created).toMatchObject({ ok: true, value: { name: '01 - Basics' } });

    const updated = await updateModule(
      { identity: identity('t-acme', 'owner') },
      { id: 'module-1', prefix: null, title: 'Advanced' },
      d,
    );
    expect(updated).toMatchObject({ ok: true, value: { name: 'Advanced' } });
  });

  it('rejects module chapters that reference lessons outside the tenant', async () => {
    const result = await createModule(
      { identity: identity('t-acme', 'owner') },
      {
        title: 'Bad module',
        chapters: [{ id: 'chapter-1', name: 'Start', contents: [{ id: 'content-1', name: 'Intro', lessonId: 'l-other' }] }],
      },
      deps({ lessons: [lesson('l-other', 't-other')] }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('attaches a module to a course idempotently', async () => {
    const modules = [module('m1', 't-acme')];
    const d = deps({ courses: [course('c1', 't-acme')], modules });
    const first = await attachModuleToCourse(
      { identity: identity('t-acme', 'owner') },
      { courseId: 'c1', moduleId: 'm1' },
      d,
    );
    const second = await attachModuleToCourse(
      { identity: identity('t-acme', 'owner') },
      { courseId: 'c1', moduleId: 'm1' },
      d,
    );
    expect(first).toMatchObject({ ok: true, value: { courseIds: ['c1'] } });
    expect(second).toMatchObject({ ok: true, value: { courseIds: ['c1'] } });
    expect(modules[0]?.courseIds).toEqual(['c1']);
  });

  it('validates product access item references and module-course ownership', async () => {
    const products = [product('p1', 't-acme')];
    const d = deps({
      courses: [course('c1', 't-acme'), course('c2', 't-acme')],
      modules: [{ ...module('m1', 't-acme', ['c2']), chapters: [{ id: 'ch1', name: 'Chapter 1', contents: [{ id: 'content-l1', lessonId: 'l1', name: 'Lesson l1' }] }] }],
      lessons: [lesson('l1', 't-acme')],
      products,
    });

    const invalid = await updateProductAccessItems(
      { identity: identity('t-acme', 'owner') },
      {
        id: 'p1',
        accessItems: [{ level: 'modules', courseId: 'c1', moduleIds: ['m1'] }],
      },
      d,
    );
    expect(invalid).toMatchObject({ ok: false, error: { code: 'validation' } });

    const valid = await updateProductAccessItems(
      { identity: identity('t-acme', 'owner') },
      {
        id: 'p1',
        accessItems: [
          { level: 'modules', courseId: 'c2', moduleIds: ['m1'] },
          { level: 'lessons', courseId: 'c2', lessonIds: ['l1'] },
        ],
      },
      d,
    );
    expect(valid).toMatchObject({ ok: true });
    expect(products[0]?.accessItems).toEqual([
      { level: 'modules', courseId: 'c2', moduleIds: ['m1'] },
      { level: 'lessons', courseId: 'c2', lessonIds: ['l1'] },
    ]);
  });

  it.each(['foreign', 'unknown'])('requires newly attached checkout consents to belong to the workspace (%s)', async (id) => {
    const products = [product('p1', 't-acme')];
    const versions: EntityVersionRecord[] = [];
    const foreign = consentDefinition('foreign', 't-other');
    const d = { ...deps({ products, versions }), checkoutConsentDefinitions: {
      findById: async (tenantId: string, definitionId: string) => tenantId === foreign.tenantId && definitionId === foreign.id ? foreign : null,
    } };
    expect(await updateProductAccessItems({ identity: identity('t-acme', 'owner') }, {
      id: 'p1', accessItems: [], checkoutConsentDefinitionIds: [id],
    }, d)).toMatchObject({ ok: false, error: { code: 'validation', details: { reason: 'checkout_consent_not_found' } } });
    expect(products[0]?.checkoutConsentDefinitionIds ?? []).toEqual([]);
    expect(versions).toEqual([]);
  });

  it('keeps already attached unknown checkout consents editable and allows clearing them', async () => {
    const products = [{ ...product('p1', 't-acme'), checkoutConsentDefinitionIds: ['unknown'] }];
    const d = { ...deps({ products, ids: ['kept-snapshot', 'cleared-snapshot'] }), checkoutConsentDefinitions: { findById: async () => null } };
    const ctx = { identity: identity('t-acme', 'owner') };
    expect((await updateProductAccessItems(ctx, { id: 'p1', accessItems: [], checkoutConsentDefinitionIds: ['unknown'] }, d)).ok).toBe(true);
    expect((await updateProductAccessItems(ctx, { id: 'p1', accessItems: [], checkoutConsentDefinitionIds: [] }, d)).ok).toBe(true);
    expect(products[0]?.checkoutConsentDefinitionIds).toEqual([]);
  });

  it('invalidates the public offer after changing checkout consent definitions', async () => {
    const contentVersionBumps: string[] = [];
    const d = deps({
      products: [product('p1', 't-acme')],
      ids: ['product-snapshot'],
      contentVersionBumps,
    });

    const result = await updateProductAccessItems(
      { identity: identity('t-acme', 'owner') },
      {
        id: 'p1',
        accessItems: [],
        checkoutConsentDefinitionIds: ['consent-1'],
      },
      d,
    );

    expect(result).toMatchObject({ ok: true });
    expect(contentVersionBumps).toEqual(['t-acme']);
  });

  it('refuses a lesson that exists but sits in no module of the item course', async () => {
    const products = [product('p1', 't-acme')];
    const inCourse = (id: string, courseId: string, lessonId: string): CourseModule => ({
      ...module(id, 't-acme', [courseId]),
      chapters: [{ id: `${id}-chapter`, name: 'Chapter', contents: [{ id: `${id}-content`, lessonId, name: 'Lesson' }] }],
    });
    const d = deps({
      courses: [course('c1', 't-acme'), course('c2', 't-acme')],
      modules: [inCourse('m1', 'c1', 'l1'), inCourse('m2', 'c2', 'l2')],
      lessons: [lesson('l1', 't-acme'), lesson('l2', 't-acme'), lesson('l-loose', 't-acme')],
      products,
    });
    const refusal = { ok: false, error: { code: 'validation', message: 'Product access lessonIds must belong to the item courseId through its modules and chapters' } };
    for (const lessonIds of [['l2'], ['l1', 'l2'], ['l-loose']]) {
      expect(await updateProductAccessItems(
        { identity: identity('t-acme', 'owner') },
        { id: 'p1', accessItems: [{ level: 'lessons', courseId: 'c1', lessonIds }] },
        d,
      )).toMatchObject(refusal);
    }
    expect(products[0]?.accessItems).toEqual([]);
    expect(await updateProductAccessItems(
      { identity: identity('t-acme', 'owner') },
      { id: 'p1', accessItems: [{ level: 'lessons', courseId: 'c1', lessonIds: ['l1'] }] },
      d,
    )).toMatchObject({ ok: true });
  });

  it('rejects a course item whose excludedModuleIds do not belong to the course', async () => {
    const products = [product('p1', 't-acme')];
    const d = deps({
      courses: [course('c1', 't-acme'), course('c2', 't-acme')],
      modules: [module('m1', 't-acme', ['c2'])],
      products,
    });

    const invalid = await updateProductAccessItems(
      { identity: identity('t-acme', 'owner') },
      { id: 'p1', accessItems: [{ level: 'course', courseId: 'c1', excludedModuleIds: ['m1'] }] },
      d,
    );
    expect(invalid).toMatchObject({ ok: false, error: { code: 'validation' } });

    const valid = await updateProductAccessItems(
      { identity: identity('t-acme', 'owner') },
      { id: 'p1', accessItems: [{ level: 'course', courseId: 'c2', excludedModuleIds: ['m1'] }] },
      d,
    );
    expect(valid).toMatchObject({ ok: true });
    expect(products[0]?.accessItems).toEqual([
      { level: 'course', courseId: 'c2', excludedModuleIds: ['m1'] },
    ]);
  });

  it('requires staff tenant context for management operations', async () => {
    const result = await createCourse(
      { identity: identity('t-acme', null) },
      { name: 'Course' },
      deps(),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('creates a course with an empty module order', async () => {
    const store: Course[] = [];
    const created = await createCourse(
      { identity: identity('t-acme', 'admin') },
      { name: 'Course' },
      deps({ courses: store, ids: ['course-1'] }),
    );
    expect(created).toMatchObject({ ok: true, value: { moduleOrder: [] } });
  });

  it('appends an attached module to the course module order and cleans it on detach', async () => {
    const courses = [course('c1', 't-acme')];
    const modules = [module('m1', 't-acme'), module('m2', 't-acme')];
    const d = deps({ courses, modules, ids: ['snap-1', 'snap-2', 'snap-3'] });

    await attachModuleToCourse({ identity: identity('t-acme', 'owner') }, { courseId: 'c1', moduleId: 'm1' }, d);
    await attachModuleToCourse({ identity: identity('t-acme', 'owner') }, { courseId: 'c1', moduleId: 'm2' }, d);
    expect(courses[0]?.moduleOrder).toEqual(['m1', 'm2']);

    const detached = await detachModuleFromCourse(
      { identity: identity('t-acme', 'owner') },
      { courseId: 'c1', moduleId: 'm1' },
      d,
    );
    expect(detached).toMatchObject({ ok: true, value: { courseIds: [] } });
    expect(courses[0]?.moduleOrder).toEqual(['m2']);
    expect(modules.find((m) => m.id === 'm1')?.courseIds).toEqual([]);
  });

  it('reorders modules through updateCourse and appends unlisted attached modules', async () => {
    const courses = [course('c1', 't-acme', ['m1', 'm2', 'm3'])];
    const modules = [
      module('m1', 't-acme', ['c1']),
      module('m2', 't-acme', ['c1']),
      module('m3', 't-acme', ['c1']),
    ];
    const d = deps({ courses, modules, ids: ['snap-1'] });

    const reordered = await updateCourse(
      { identity: identity('t-acme', 'owner') },
      { id: 'c1', moduleOrder: ['m3', 'm1'] },
      d,
    );
    expect(reordered).toMatchObject({ ok: true });
    expect(courses[0]?.moduleOrder).toEqual(['m3', 'm1', 'm2']);
  });

  it('rejects a module order referencing modules not attached to the course', async () => {
    const d = deps({
      courses: [course('c1', 't-acme', ['m1'])],
      modules: [module('m1', 't-acme', ['c1']), module('m2', 't-acme')],
    });
    const result = await updateCourse(
      { identity: identity('t-acme', 'owner') },
      { id: 'c1', moduleOrder: ['m1', 'm2'] },
      d,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('rejects a module order with duplicate ids', async () => {
    const d = deps({
      courses: [course('c1', 't-acme', ['m1'])],
      modules: [module('m1', 't-acme', ['c1'])],
    });
    const result = await updateCourse(
      { identity: identity('t-acme', 'owner') },
      { id: 'c1', moduleOrder: ['m1', 'm1'] },
      d,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('refuses a module order with duplicate ids before reading any module', async () => {
    const d = deps({ courses: [course('c1', 't-acme', ['m1'])] });
    const unreadModules = { ...d.modules, list: () => Promise.reject(new Error('Modules must not be read')) };
    const result = await updateCourse(
      { identity: identity('t-acme', 'owner') },
      { id: 'c1', moduleOrder: ['m1', 'm1'] },
      { ...d, courseWrites: serialCourseWriteFakeWithoutRollback({ courses: d.courses, modules: unreadModules, lessons: d.lessons }) },
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'validation', message: 'Module order may not contain duplicate module ids' },
    });
  });

  it('keeps both modules in the course order when two attachments overlap', async () => {
    const courses = [course('c1', 't-acme')];
    const d = deps({ courses, modules: [module('m1', 't-acme'), module('m2', 't-acme')], ids: ['snap-1', 'snap-2'] });
    const owner = { identity: identity('t-acme', 'owner') };

    const attached = await Promise.all([
      attachModuleToCourse(owner, { courseId: 'c1', moduleId: 'm1' }, d),
      attachModuleToCourse(owner, { courseId: 'c1', moduleId: 'm2' }, d),
    ]);

    expect(attached).toMatchObject([{ ok: true }, { ok: true }]);
    expect(courses[0]?.moduleOrder).toEqual(['m1', 'm2']);
  });

  it('keeps both courses on a module when two attachments overlap', async () => {
    const modules = [module('m1', 't-acme')];
    const d = deps({ courses: [course('c1', 't-acme'), course('c2', 't-acme')], modules, ids: ['snap-1', 'snap-2'] });
    const owner = { identity: identity('t-acme', 'owner') };

    const attached = await Promise.all([
      attachModuleToCourse(owner, { courseId: 'c1', moduleId: 'm1' }, d),
      attachModuleToCourse(owner, { courseId: 'c2', moduleId: 'm1' }, d),
    ]);

    expect(attached).toMatchObject([{ ok: true }, { ok: true }]);
    expect(modules[0]?.courseIds).toEqual(['c1', 'c2']);
  });

  it('lists what references a lesson before deletion', async () => {
    const chapters = [
      { id: 'ch1', name: 'Chapter', contents: [{ id: 'ct1', name: 'Intro', lessonId: 'l1' }] },
    ];
    const d = deps({
      lessons: [lesson('l1', 't-acme')],
      modules: [{ ...module('m1', 't-acme', ['c1']), chapters }],
      products: [{ ...product('p1', 't-acme'), accessItems: [{ level: 'lessons', courseId: 'c1', lessonIds: ['l1'] }] }],
      progress: [
        {
          id: 'pr1',
          tenantId: 't-acme',
          memberId: 'mem1',
          courseId: 'c1',
          completedLessonIds: ['l1'],
          updatedAt: now,
        },
      ],
    });

    const result = await listLessonReferences({ identity: identity('t-acme', 'owner') }, { id: 'l1' }, d);
    expect(result.ok && result.value).toMatchObject({
      lessonId: 'l1',
      chapters: [{ moduleId: 'm1', chapterId: 'ch1', contentId: 'ct1' }],
      products: [{ productId: 'p1' }],
      progressCount: 1,
    });
  });

  it('reports the public visibility of every course a lesson is attached to', async () => {
    const chapters = [
      { id: 'ch1', name: 'Chapter', contents: [{ id: 'ct1', name: 'Intro', lessonId: 'l1' }] },
    ];
    const d = deps({
      courses: [course('c1', 't-acme', [], true), course('c2', 't-acme'), course('c3', 't-acme')],
      lessons: [lesson('l1', 't-acme')],
      modules: [{ ...module('m1', 't-acme', ['c1', 'c2']), chapters }],
    });

    const result = await listLessonReferences({ identity: identity('t-acme', 'owner') }, { id: 'l1' }, d);
    expect(result.ok && result.value.courses).toEqual([
      { courseId: 'c1', courseName: 'Course c1', publiclyVisible: true },
      { courseId: 'c2', courseName: 'Course c2', publiclyVisible: false },
    ]);
  });

  it('deletes a lesson and cleans chapter and product references, leaving progress', async () => {
    const chapters = [
      {
        id: 'ch1',
        name: 'Chapter',
        contents: [
          { id: 'ct1', name: 'Intro', lessonId: 'l1' },
          { id: 'ct2', name: 'Keep', lessonId: 'l2' },
        ],
      },
    ];
    const modules = [{ ...module('m1', 't-acme', ['c1']), chapters }];
    const products = [
      { ...product('p1', 't-acme'), accessItems: [{ level: 'lessons' as const, courseId: 'c1', lessonIds: ['l1', 'l2'] }] },
      { ...product('p2', 't-acme'), accessItems: [{ level: 'lessons' as const, courseId: 'c1', lessonIds: ['l1'] }] },
    ];
    const lessons = [lesson('l1', 't-acme'), lesson('l2', 't-acme')];
    const removedObjects: string[] = [];
    const d = deps({
      lessons,
      modules,
      products,
      attachments: [{
        id: 'attachment-1',
        tenantId: 't-acme',
        lessonId: 'l1',
        fileName: 'handout.pdf',
        contentType: 'application/pdf',
        sizeBytes: 1024,
        storageKey: 'lesson-attachments/l1/attachment-1/handout.pdf',
        status: 'ready',
        createdAt: now,
      }],
      removedObjects,
      ids: ['snap-module', 'snap-p1', 'snap-p2'],
    });

    const result = await deleteLesson({ identity: identity('t-acme', 'owner') }, { id: 'l1' }, d);
    expect(result).toMatchObject({ ok: true, value: { lessonId: 'l1' } });
    expect(lessons.map((item) => item.id)).toEqual(['l2']);
    expect(modules[0]?.chapters[0]?.contents.map((content) => content.id)).toEqual(['ct2']);
    expect(products[0]?.accessItems).toEqual([{ level: 'lessons', courseId: 'c1', lessonIds: ['l2'] }]);
    expect(products[1]?.accessItems).toEqual([]);
    expect(removedObjects).toEqual([
      'https://storage.example.test/prefix/creator-files/lesson-attachments/l1/attachment-1/handout.pdf',
    ]);
  });

  it('deletes the lesson even when storage cleanup fails', async () => {
    const errors: string[] = [];
    const lessons = [lesson('l1', 't-acme')];
    const d = deps({
      lessons,
      storageDeleteFails: true,
      errors,
      attachments: [{
        id: 'attachment-1',
        tenantId: 't-acme',
        lessonId: 'l1',
        fileName: 'handout.pdf',
        contentType: 'application/pdf',
        sizeBytes: 1024,
        storageKey: 'lesson-attachments/l1/attachment-1/handout.pdf',
        status: 'ready',
        createdAt: now,
      }],
    });

    await expect(
      deleteLesson({ identity: identity('t-acme', 'owner') }, { id: 'l1' }, d),
    ).resolves.toMatchObject({ ok: true, value: { lessonId: 'l1' } });
    expect(lessons).toHaveLength(0);
    expect(errors).toEqual([expect.stringContaining('tenant "t-acme" could not delete storage object "lesson-attachments/l1/attachment-1/handout.pdf"')]);
  });

  it('retries a busy product cleanup and logs a cleanup that stays busy, after the lesson is gone', async () => {
    const setup = () => {
      const lessons = [lesson('l1', 't-acme')];
      const products = [{ ...product('p1', 't-acme'), accessItems: [{ level: 'lessons' as const, courseId: 'c1', lessonIds: ['l1'] }] }];
      const errors: string[] = [];
      const d = deps({ lessons, products, errors, ids: ['snap-p1-1', 'snap-p1-2', 'snap-p1-3'] });
      const write = d.products.updateAccessItems;
      let calls = 0;
      return { lessons, products, errors, d, write, calls: () => calls, count: () => { calls += 1; } };
    };

    const once = setup();
    once.d.products.updateAccessItems = async (...args) => { once.count(); return once.calls() === 1 ? 'busy' : once.write(...args); };
    expect(await deleteLesson({ identity: identity('t-acme', 'owner') }, { id: 'l1' }, once.d)).toMatchObject({ ok: true, value: { lessonId: 'l1' } });
    expect(once.calls()).toBe(2);
    expect(once.products[0]?.accessItems).toEqual([]);
    expect(once.errors).toEqual([]);

    const stuck = setup();
    stuck.d.products.updateAccessItems = async () => { stuck.count(); return 'busy'; };
    expect(await deleteLesson({ identity: identity('t-acme', 'owner') }, { id: 'l1' }, stuck.d)).toMatchObject({ ok: true, value: { lessonId: 'l1' } });
    expect(stuck.errors).toEqual(['[lesson-delete] tenant "t-acme" deleted lesson "l1" but could not update product "p1": it stayed busy']);
    expect(stuck.calls()).toBe(3);
    expect(stuck.lessons).toHaveLength(0);
  });

  it('retries a busy product cleanup from the list an editor committed meanwhile, not from the list read before', async () => {
    const lessons = [lesson('l1', 't-acme')];
    const products = [{
      ...product('p1', 't-acme'),
      accessItems: [
        { level: 'lessons' as const, courseId: 'c1', lessonIds: ['l1'] },
        { level: 'course' as const, courseId: 'c2' },
      ],
    }];
    const versions: EntityVersionRecord[] = [];
    const d = deps({ lessons, products, versions, ids: ['snap-1', 'snap-2', 'snap-3'] });
    const write = d.products.updateAccessItems;
    let calls = 0;
    d.products.updateAccessItems = async (...args) => {
      calls += 1;
      if (calls > 1) return write(...args);
      const stored = products[0];
      if (stored) stored.accessItems = [{ level: 'lessons', courseId: 'c1', lessonIds: ['l1'] }];
      return 'busy';
    };

    expect(await deleteLesson({ identity: identity('t-acme', 'owner') }, { id: 'l1' }, d)).toMatchObject({ ok: true });
    expect(products[0]?.accessItems).toEqual([]);
    expect(versions.at(-1)).toMatchObject({ id: 'snap-1', payload: expect.objectContaining({ accessItems: [{ level: 'lessons', courseId: 'c1', lessonIds: ['l1'] }] }) });
  });

  it('cleans every later product when one stays busy and logs only the busy one', async () => {
    const lessons = [lesson('l1', 't-acme')];
    const grant = [{ level: 'lessons' as const, courseId: 'c1', lessonIds: ['l1'] }];
    const products = [
      { ...product('p1', 't-acme'), accessItems: grant },
      { ...product('p2', 't-acme'), accessItems: grant },
    ];
    const errors: string[] = [];
    const d = deps({ lessons, products, errors, ids: ['s1', 's2', 's3', 's4'] });
    const write = d.products.updateAccessItems;
    d.products.updateAccessItems = async (tenantId, id, ...rest) => (id === 'p1' ? 'busy' : write(tenantId, id, ...rest));

    expect(await deleteLesson({ identity: identity('t-acme', 'owner') }, { id: 'l1' }, d)).toMatchObject({ ok: true, value: { lessonId: 'l1' } });
    expect(errors).toEqual([expect.stringContaining('could not update product "p1"')]);
    expect(products[0]?.accessItems).toEqual(grant);
    expect(products[1]?.accessItems).toEqual([]);
  });

  it('lets a failed module read after the deletion escape and leaves the products as they were', async () => {
    const lessons = [lesson('l1', 't-acme')];
    const grant = [{ level: 'lessons' as const, courseId: 'c1', lessonIds: ['l1'] }];
    const products = [{ ...product('p1', 't-acme'), accessItems: grant }];
    const errors: string[] = [];
    const d = deps({ lessons, products, errors, ids: ['snap-p1'] });
    const list = d.modules.list;
    d.modules.list = async (tenantId) => {
      if (lessons.length === 0) throw new Error('connection lost');
      return list(tenantId);
    };

    await expect(deleteLesson({ identity: identity('t-acme', 'owner') }, { id: 'l1' }, d)).rejects.toThrow('connection lost');
    expect(lessons).toHaveLength(0);
    expect(products[0]?.accessItems).toEqual(grant);
    expect(errors).toEqual([]);
  });

  it.each(['module', 'product'] as const)('returns the error of a %s that cannot be versioned and cleans nothing after it', async (broken) => {
    const chapters = [{ id: 'ch1', name: 'Intro', contents: [{ id: 'ct1', name: 'First', lessonId: 'l1' }] }];
    const grant = [{ level: 'lessons' as const, courseId: 'c1', lessonIds: ['l1'] }];
    const invalid = { createdAt: 'not a date' };
    const lessons = [lesson('l1', 't-acme')];
    const modules = [
      { ...module('m1', 't-acme'), chapters, ...(broken === 'module' ? invalid : {}) },
      { ...module('m2', 't-acme'), chapters },
    ];
    const products = [
      { ...product('p1', 't-acme'), accessItems: grant, ...(broken === 'product' ? invalid : {}) },
      { ...product('p2', 't-acme'), accessItems: grant },
    ];
    const versions: EntityVersionRecord[] = [];
    const errors: string[] = [];
    const d = deps({ lessons, modules, products, versions, errors, ids: ['s1', 's2', 's3', 's4'] });

    expect(await deleteLesson({ identity: identity('t-acme', 'owner') }, { id: 'l1' }, d)).toMatchObject({ ok: false, error: { code: 'internal' } });

    const emptied = [{ id: 'ch1', name: 'Intro', contents: [] }];
    expect(lessons).toHaveLength(0);
    expect(modules.map((item) => item.chapters)).toEqual(broken === 'module' ? [chapters, chapters] : [emptied, emptied]);
    expect(products.map((item) => item.accessItems)).toEqual([grant, grant]);
    expect(versions.map((version) => version.entityId)).toEqual(broken === 'module' ? [] : ['m1', 'm2']);
    expect(errors).toEqual([]);
  });

  it('answers success and cleans the rest when a listed module and product are gone or no longer name the lesson', async () => {
    const chapters = [{ id: 'ch1', name: 'Intro', contents: [{ id: 'ct1', name: 'First', lessonId: 'l1' }] }];
    const emptied = [{ id: 'ch1', name: 'Intro', contents: [] }];
    const grant = [{ level: 'lessons' as const, courseId: 'c1', lessonIds: ['l1'] }];
    const lessons = [lesson('l1', 't-acme')];
    const modules = ['m-gone', 'm-edited', 'm-last'].map((id) => ({ ...module(id, 't-acme'), chapters }));
    const products = ['p-gone', 'p-edited', 'p-last'].map((id) => ({ ...product(id, 't-acme'), accessItems: grant }));
    const versions: EntityVersionRecord[] = [];
    const errors: string[] = [];
    const d = deps({ lessons, modules, products, versions, errors, ids: ['s1', 's2', 's3', 's4'] });
    const listModules = d.modules.list;
    const listProducts = d.products.listByTenant;
    d.modules.list = async (tenantId) => {
      const listed = structuredClone(await listModules(tenantId));
      if (lessons.length === 0) modules.splice(0, 2, { ...module('m-edited', 't-acme'), chapters: emptied });
      return listed;
    };
    d.products.listByTenant = async (tenantId) => {
      const listed = structuredClone(await listProducts(tenantId));
      if (lessons.length === 0) products.splice(0, 2, { ...product('p-edited', 't-acme'), accessItems: [] });
      return listed;
    };

    expect(await deleteLesson({ identity: identity('t-acme', 'owner') }, { id: 'l1' }, d)).toMatchObject({ ok: true, value: { lessonId: 'l1' } });

    expect(modules.map(({ id, chapters: stored }) => [id, stored])).toEqual([['m-edited', emptied], ['m-last', emptied]]);
    expect(products.map(({ id, accessItems }) => [id, accessItems])).toEqual([['p-edited', []], ['p-last', []]]);
    expect(versions.map((version) => version.entityId)).toEqual(['m-last', 'p-last']);
    expect(errors).toEqual([]);
  });

  it('keeps a chapter added by an overlapping module edit when a deleted lesson is removed', async () => {
    const intro = { id: 'ch1', name: 'Intro', contents: [{ id: 'ct1', name: 'First', lessonId: 'l1' }] };
    const added = { id: 'ch2', name: 'Added', contents: [{ id: 'ct2', name: 'Second', lessonId: 'l2' }] };
    const modules = [{ ...module('m1', 't-acme'), chapters: [intro] }];
    const d = deps({ lessons: [lesson('l1', 't-acme'), lesson('l2', 't-acme')], modules, ids: ['snap-1', 'snap-2'] });
    const owner = { identity: identity('t-acme', 'owner') };
    const emptied = { ...intro, contents: [] };
    let edit: ReturnType<typeof updateModule> | undefined;
    const overlapped: CourseWriteDeps = {
      ...d,
      courseWrites: {
        ...d.courseWrites,
        runUnlessBusy: (tenantId, targets, operation) => d.courseWrites.runUnlessBusy(tenantId, targets, async (locked, repositories) => {
          edit = updateModule(owner, { id: 'm1', chapters: [emptied, added] }, d);
          await pendingMicrotasks();
          return operation(locked, repositories);
        }),
      },
    };

    expect(await deleteLesson(owner, { id: 'l1' }, overlapped)).toMatchObject({ ok: true });
    expect(await edit).toMatchObject({ ok: true });
    expect(modules[0]?.chapters).toEqual([emptied, added]);
  });

  it('reports not found when deleting a missing lesson', async () => {
    const result = await deleteLesson(
      { identity: identity('t-acme', 'owner') },
      { id: 'missing' },
      deps(),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

describe('course management guard and fallback branches', () => {
  const owner = { identity: identity('t-acme', 'owner') };

  it('rejects malformed create/update inputs with validation errors', async () => {
    const d = deps();
    expect(await createCourse(owner, {}, d)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await updateCourse(owner, {}, d)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await createModule(owner, { title: 5 }, d)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await updateModule(owner, {}, d)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await updateLesson(owner, {}, d)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await attachModuleToCourse(owner, {}, d)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await detachModuleFromCourse(owner, {}, d)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('reports not found when an update targets an absent entity', async () => {
    const d = deps();
    expect(await updateCourse(owner, { id: 'nope', name: 'X' }, d)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await updateModule(owner, { id: 'nope', title: 'X' }, d)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await updateLesson(owner, { id: 'nope', name: 'X' }, d)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await updateProductAccessItems(owner, { id: 'nope', accessItems: [] }, d)).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
  });

  it('reports not found for attach/detach when the course or module is missing', async () => {
    const missingCourse = deps({ modules: [module('m1', 't-acme')] });
    expect(await attachModuleToCourse(owner, { courseId: 'c1', moduleId: 'm1' }, missingCourse)).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    expect(await detachModuleFromCourse(owner, { courseId: 'c1', moduleId: 'm1' }, missingCourse)).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });

    const missingModule = deps({ courses: [course('c1', 't-acme')] });
    expect(await attachModuleToCourse(owner, { courseId: 'c1', moduleId: 'm1' }, missingModule)).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
  });

  it('is idempotent when detaching a module that is not attached to the course', async () => {
    const d = deps({ courses: [course('c1', 't-acme')], modules: [module('m1', 't-acme')] });
    const result = await detachModuleFromCourse(owner, { courseId: 'c1', moduleId: 'm1' }, d);
    expect(result).toMatchObject({ ok: true, value: { id: 'm1' } });
  });


  it('sets, preserves and clears the course sales URL', async () => {
    const d = deps({ courses: [course('c1', 't-acme')], ids: ['v1', 'v2', 'v3'] });
    const ctx = { identity: identity('t-acme', 'owner') };
    expect(await updateCourse(ctx, { id: 'c1', salesUrl: 'https://courses.example.org/offer' }, d))
      .toMatchObject({ ok: true, value: { salesUrl: 'https://courses.example.org/offer' } });
    expect(await updateCourse(ctx, { id: 'c1', name: 'Updated course' }, d))
      .toMatchObject({ ok: true, value: { salesUrl: 'https://courses.example.org/offer' } });
    expect(await updateCourse(ctx, { id: 'c1', salesUrl: null }, d))
      .toMatchObject({ ok: true, value: { salesUrl: null } });
  });

  it('keeps existing fields on a partial course update and can set an image url', async () => {
    const store = [{ ...course('c1', 't-acme', ['m1']), description: 'Original', imageUrl: null }];
    const d = deps({ courses: store, ids: ['snap-1'] });
    const result = await updateCourse(owner, { id: 'c1', imageUrl: 'https://img.example/x.png' }, d);
    expect(result).toMatchObject({
      ok: true,
      value: { name: 'Course c1', description: 'Original', imageUrl: 'https://img.example/x.png' },
    });
  });

  it('keeps the existing prefix when a module update omits it', async () => {
    const existing = module('m1', 't-acme');
    const store = [{ ...existing, prefix: '01', name: '01 - Module m1' }];
    const d = deps({ modules: store, ids: ['snap-1'] });
    const result = await updateModule(owner, { id: 'm1', title: 'Renamed' }, d);
    expect(result).toMatchObject({ ok: true, value: { name: '01 - Renamed' } });
  });

  it('sets and then clears a lesson duration through updates', async () => {
    const d = deps({ lessons: [lesson('l1', 't-acme')], ids: ['s1', 's2'] });
    const withDuration = await updateLesson(owner, { id: 'l1', durationMinutes: 30 }, d);
    expect(withDuration).toMatchObject({ ok: true, value: { durationMinutes: 30 } });
    const cleared = await updateLesson(owner, { id: 'l1', durationMinutes: null }, d);
    expect(cleared.ok && 'durationMinutes' in cleared.value).toBe(false);
  });
});


describe('course archive lifecycle', () => {
  const ctx = { identity: identity('t1', 'owner'), requestId: 'r1' };

  it.each([false, true])('refuses courses referenced by products with published=%s', async (published) => {
    const referenced = { ...product('p1', 't1'), published, accessItems: [{ level: 'course' as const, courseId: 'c1' }] };
    const d = deps({ courses: [course('c1', 't1')], products: [referenced] });
    expect(await archiveCourse(ctx, { courseId: 'c1' }, d)).toMatchObject({
      ok: false, error: { code: 'validation', message: 'Course is referenced by products: Product p1' },
    });
    expect(await d.courses.findById('t1', 'c1')).not.toHaveProperty('archivedAt', now);
  });

  it('archives and restores with snapshots while preserving shared repository reads', async () => {
    const versions: EntityVersionRecord[] = [];
    const bumps: string[] = [];
    const d = deps({ courses: [course('c1', 't1')], versions, ids: ['archive-version', 'restore-version'], contentVersionBumps: bumps });
    expect(await archiveCourse(ctx, { courseId: 'c1' }, d)).toMatchObject({ ok: true, value: { archivedAt: now } });
    expect(await listCourses(ctx, d)).toEqual({ ok: true, value: [] });
    expect(await listCourses(ctx, d, { archived: true })).toMatchObject({ ok: true, value: [{ id: 'c1', archivedAt: now }] });
    expect(await d.courses.list('t1')).toHaveLength(1);
    expect(await d.courses.findById('t1', 'c1')).toMatchObject({ id: 'c1' });
    expect(await restoreCourse(ctx, { courseId: 'c1' }, d)).toMatchObject({ ok: true, value: { archivedAt: null } });
    expect(await listCourses(ctx, d)).toMatchObject({ ok: true, value: [{ id: 'c1' }] });
    expect(await listCourses(ctx, d, { archived: true })).toEqual({ ok: true, value: [] });
    expect(versions).toHaveLength(2);
    expect(versions[1]?.payload).toMatchObject({ archivedAt: now });
    expect(bumps).toEqual(['t1', 't1']);
  });

  it('enforces tenant boundaries and authorization for both transitions', async () => {
    const d = deps({ courses: [course('c1', 't2')] });
    for (const action of [archiveCourse, restoreCourse]) {
      expect(await action(ctx, { courseId: 'c1' }, d)).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await action({ ...ctx, identity: identity('t1', null) }, { courseId: 'c1' }, d)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      expect(await action(ctx, { courseId: '' }, d)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
  });
});


describe('archived product access', () => {
  const ctx = { identity: identity('t1', 'owner'), requestId: 'r1' };
  const input = { id: 'p1', accessItems: [{ level: 'course' as const, courseId: 'c1' }] };

  it('rejects archived courses before writing access items', async () => {
    const d = deps({ courses: [{ ...course('c1', 't1'), archivedAt: now }], products: [product('p1', 't1')] });
    expect(await updateProductAccessItems(ctx, input, d)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await d.products.findById('t1', 'p1')).toMatchObject({ accessItems: [] });
  });

  it('returns validation when a course is archived between validation and persistence', async () => {
    const d = deps({ courses: [course('c1', 't1')], products: [product('p1', 't1')] });
    d.products.updateAccessItems = async () => 'course_unavailable';
    expect(await updateProductAccessItems(ctx, input, d)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});

describe('saving a product whose stored access list the check refuses', () => {
  const ctx = { identity: identity('t1', 'owner') };
  const inCourse = (id: string, courseId: string, lessonId: string): CourseModule => ({
    ...module(id, 't1', [courseId]),
    chapters: [{ id: `${id}-chapter`, name: 'Chapter', contents: [{ id: `${id}-content`, lessonId, name: 'Lesson' }] }],
  });
  const stored = [
    { level: 'lessons' as const, courseId: 'c1', lessonIds: ['l2'] },
    { level: 'course' as const, courseId: 'c2' },
  ];
  const setup = () => {
    const products = [{ ...product('p1', 't1'), accessItems: structuredClone(stored) }];
    const d = deps({
      courses: [course('c1', 't1'), course('c2', 't1')],
      modules: [inCourse('m1', 'c1', 'l1'), inCourse('m2', 'c2', 'l2')],
      lessons: [lesson('l1', 't1'), lesson('l2', 't1')],
      products,
      ids: ['snapshot-1', 'snapshot-2'],
    });
    return { products, d };
  };

  it('saves the checkout consents with the stored list resent, in any order and with repeats, and leaves the stored list as it is', async () => {
    const { products, d } = setup();
    const resent = [{ level: 'course' as const, courseId: 'c2' }, { level: 'lessons' as const, courseId: 'c1', lessonIds: ['l2', 'l2'] }];
    expect(await updateProductAccessItems(ctx, { id: 'p1', accessItems: resent, checkoutConsentDefinitionIds: ['consent-1'] }, d)).toMatchObject({ ok: true });
    expect(products[0]).toMatchObject({ accessItems: stored, checkoutConsentDefinitionIds: ['consent-1'] });
  });

  it('never restores the list it read once another editor removed a grant before its write', async () => {
    const { products, d } = setup();
    const narrowed = [{ level: 'course' as const, courseId: 'c2' }];
    const read = d.products.findById;
    d.products.findById = async (tenantId, id) => {
      const found = structuredClone(await read(tenantId, id));
      const live = products[0];
      if (live !== undefined) live.accessItems = structuredClone(narrowed);
      return found;
    };
    expect(await updateProductAccessItems(ctx, { id: 'p1', accessItems: stored, checkoutConsentDefinitionIds: ['consent-1'] }, d)).toMatchObject({ ok: true });
    expect(products[0]).toMatchObject({ accessItems: narrowed, checkoutConsentDefinitionIds: ['consent-1'] });
  });

  it('refuses the list itself until the item is corrected', async () => {
    const { products, d } = setup();
    const refusal = { ok: false, error: { code: 'validation', message: 'Product access lessonIds must belong to the item courseId through its modules and chapters' } };
    expect(await updateProductAccessItems(ctx, { id: 'p1', accessItems: [...stored, { level: 'course', courseId: 'c1' }] }, d)).toMatchObject(refusal);
    expect(products[0]?.accessItems).toEqual(stored);
    const corrected = [{ level: 'lessons' as const, courseId: 'c2', lessonIds: ['l2'] }, { level: 'course' as const, courseId: 'c2' }];
    expect(await updateProductAccessItems(ctx, { id: 'p1', accessItems: corrected }, d)).toMatchObject({ ok: true });
    expect(products[0]?.accessItems).toEqual(corrected);
  });
});

describe('excluding a module that other courses also use', () => {
  const ctx = { identity: identity('t1', 'owner') };
  const excluding = [{ level: 'course' as const, courseId: 'c1', excludedModuleIds: ['m-shared'] }];
  const setup = () => {
    const products = [product('p1', 't1')];
    const d = deps({ courses: [course('c1', 't1'), course('c2', 't1')], modules: [module('m-shared', 't1', ['c1', 'c2'])], products });
    return { products, d };
  };

  it('is saved by the owner editor', async () => {
    const { products, d } = setup();
    expect(await updateProductAccessItems(ctx, { id: 'p1', accessItems: excluding }, d)).toMatchObject({ ok: true });
    expect(products[0]?.accessItems).toEqual(excluding);
  });
});

describe('a product access write that the database aborts', () => {
  it('answers busy and changes nothing', async () => {
    const ctx = { identity: identity('t1', 'owner') };
    const d = deps({ courses: [course('c1', 't1')], products: [product('p1', 't1')] });
    d.products.updateAccessItems = async () => 'busy';
    expect(await updateProductAccessItems(ctx, { id: 'p1', accessItems: [{ level: 'course', courseId: 'c1' }] }, d)).toEqual({
      ok: false,
      error: { code: 'unavailable', message: 'The product is busy; nothing was changed, retry the request', details: { retryAfterSeconds: 1 } },
    });
  });
});
