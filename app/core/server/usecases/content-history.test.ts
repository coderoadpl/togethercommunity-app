import { describe, expect, it } from 'vitest';

import {
  computeCourseModuleName,
  ok,
  type Course,
  type CourseLesson,
  type CourseModule,
  type EntityHistoryEntry,
  type Identity,
  type Product,
  type StaffRole,
  type TenantAuditEventInput,
} from '#core/domain/index.js';

import type {
  CourseLessonRepository,
  EntityVersionRecord,
  EntityVersionRepository,
  StoredEntityVersion,
} from '../ports.js';
import {
  getContentHistory,
  getContentVersion,
  restoreContentVersion,
  type ContentHistoryDeps,
  type ContentRestoreDeps,
} from './content-history.js';
import { serialCourseWriteFakeWithoutRollback } from '../testing/course-write-fake.js';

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

const entry = (
  over: Partial<EntityHistoryEntry> & { tenantId: string },
): EntityHistoryEntry & { tenantId: string } => ({
  id: 'v1',
  entityKind: 'course',
  entityId: 'c1',
  ordinal: 1,
  schemaVersion: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'u1',
  ...over,
});

const record = (
  over: Partial<StoredEntityVersion> & { tenantId: string },
): StoredEntityVersion & { tenantId: string } => ({
  id: 'v1',
  entityKind: 'course',
  entityId: 'c1',
  ordinal: 1,
  schemaVersion: 1,
  payload: {
    id: 'c1',
    tenantId: over.tenantId,
    name: 'Old name',
    description: '',
    imageUrl: null,
    legacyId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'u1',
  ...over,
});

const versionsRepo = (
  entries: (EntityHistoryEntry & { tenantId: string })[],
  records: (StoredEntityVersion & { tenantId: string })[] = [],
): EntityVersionRepository => ({
  list: async (tenantId, query) =>
    entries
      .filter(
        (item) =>
          item.tenantId === tenantId &&
          item.entityKind === query.entityKind &&
          item.entityId === query.entityId,
      )
      .slice(0, query.limit)
      .map((item) => ({
        id: item.id,
        entityKind: item.entityKind,
        entityId: item.entityId,
        ordinal: item.ordinal,
        schemaVersion: item.schemaVersion,
        createdAt: item.createdAt,
        createdBy: item.createdBy,
      })),
  findById: async (tenantId, id) => {
    const found = records.find((item) => item.tenantId === tenantId && item.id === id);
    if (!found) return null;
    return {
      id: found.id,
      entityKind: found.entityKind,
      entityId: found.entityId,
      ordinal: found.ordinal,
      schemaVersion: found.schemaVersion,
      payload: found.payload,
      createdAt: found.createdAt,
      createdBy: found.createdBy,
    };
  },
});

const course: Course = {
  id: 'c1',
  tenantId: 't-acme',
  name: 'Course one',
  description: 'Current description',
  imageUrl: null,
  moduleOrder: ['m1'],
  publiclyVisible: false,
  legacyId: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const moduleRow: CourseModule = {
  id: 'm1',
  tenantId: 't-acme',
  courseIds: ['c1'],
  title: 'Foundations',
  prefix: null,
  name: computeCourseModuleName(null, 'Foundations'),
  chapters: [],
  legacyId: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const lessonRow: CourseLesson = {
  id: 'l1',
  tenantId: 't-acme',
  name: 'Lesson one',
  isPreview: false,
  contents: [],
  legacyId: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const productRow: Product = {
  id: 'p1',
  tenantId: 't-acme',
  type: 'course',
  slug: 'product-one',
  title: 'Product one',
  description: 'Current copy',
  coverUrl: null,
  priceCents: 12_000,
  currency: 'PLN',
  visibility: 'listed',
  salesChannel: 'any',
  deliveryMethod: 'pickup',
  published: false,
  accessItems: [],
  checkoutConsentDefinitionIds: [],
  legacyId: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const readDeps = (repo: EntityVersionRepository): ContentHistoryDeps => ({
  entityVersions: repo,
  courses: {
    list: async () => [course],
    findById: async (tenantId, id) => (tenantId === course.tenantId && id === course.id ? course : null),
    findByIds: async () => [course],
    create: async () => undefined,
    delete: async () => false,
  },
  modules: {
    list: async (tenantId) => (tenantId === moduleRow.tenantId ? [moduleRow] : []),
    findById: async () => moduleRow,
    findByIds: async () => [moduleRow],
    create: async () => undefined,
    delete: async () => false,
  },
  lessons: { findById: async () => lessonRow },
  products: { findById: async () => productRow },
  userDisplays: {
    findDisplayNames: async (_tenantId, userIds) =>
      new Map(userIds.flatMap((userId) => (userId === 'u1' ? [[userId, 'Ada Creator'] as const] : []))),
  },
});

interface RestoreHarness {
  deps: ContentRestoreDeps;
  courses: Course[];
  modules: CourseModule[];
  lessons: CourseLesson[];
  products: Product[];
  writtenVersions: EntityVersionRecord[];
  auditTrail: TenantAuditEventInput[];
}

const restoreHarness = (records: (StoredEntityVersion & { tenantId: string })[]): RestoreHarness => {
  const courses = [{ ...course }];
  const modules = [{ ...moduleRow }];
  const lessons = [{ ...lessonRow }];
  const products = [{ ...productRow }];
  const writtenVersions: EntityVersionRecord[] = [];
  const auditTrail: TenantAuditEventInput[] = [];
  const store = <T extends { id: string; tenantId: string }>(items: T[]) => ({
    list: async (tenantId: string) => items.filter((item) => item.tenantId === tenantId),
    findById: async (tenantId: string, id: string) =>
      items.find((item) => item.tenantId === tenantId && item.id === id) ?? null,
    findByIds: async (tenantId: string, ids: string[]) =>
      items.filter((item) => item.tenantId === tenantId && ids.includes(item.id)),
    create: async (_tenantId: string, item: T) => {
      items.push(item);
    },
    update: async (tenantId: string, item: T, version?: EntityVersionRecord) => {
      const index = items.findIndex((row) => row.tenantId === tenantId && row.id === item.id);
      if (index < 0) return null;
      if (version) writtenVersions.push(version);
      items[index] = item;
      return item;
    },
    delete: async () => false,
  });

  const courseStore = store(courses);
  const moduleStore = store(modules);
  const lessonStore = store(lessons);

  const deps: ContentRestoreDeps = {
    logger: { error: () => undefined },
    courseWrites: serialCourseWriteFakeWithoutRollback({
      courses: courseStore,
      modules: moduleStore,
      lessons: lessonStore,
      replaceCourse: courseStore.update,
      replaceModule: moduleStore.update,
      replaceLesson: lessonStore.update,
    }),
    entityVersions: versionsRepo([], records),
    courses: courseStore,
    modules: moduleStore,
    lessons: { ...lessonStore, listOutlines: lessonStore.list, listPreviews: async () => [] } satisfies CourseLessonRepository,
    products: {
      listByTenant: async (tenantId) => products.filter((item) => item.tenantId === tenantId),
      listPublishedByTenant: async () => [],
      findById: async (tenantId, id) =>
        products.find((item) => item.tenantId === tenantId && item.id === id) ?? null,
      create: async () => 'created',
      updateAccessItems: async () => null,
      setPublished: async () => undefined,
      bumpContentVersion: async () => undefined,
      update: async (tenantId, id, decide) => {
        const index = products.findIndex((row) => row.tenantId === tenantId && row.id === id);
        const current = products[index];
        if (current === undefined) return null;
        const decided = decide(current);
        if (!decided.ok) return decided;
        writtenVersions.push(decided.value.version);
        const saved = { ...current, ...decided.value.product };
        products[index] = saved;
        return ok(saved);
      },
    },
    userDisplays: { findDisplayNames: async () => new Map() },
    progress: {
      findByMemberAndCourse: async () => null,
      listByMember: async () => [],
      addCompletedLesson: async () => {
        throw new Error('not used');
      },
      removeCompletedLesson: async () => [],
      setLastViewed: async () => {
        throw new Error('not used');
      },
      update: async (_tenantId, progress) => progress,
      countReferencingLesson: async () => 0,
    },
    attachments: {
      create: async () => undefined,
      findById: async () => null,
      listByLesson: async () => [],
      listReadyByLesson: async () => [],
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
      delete: async () => ok({ deleted: true }),
      head: async () => ok({ sizeBytes: 1 }),
      healthcheck: async () => ok({ healthy: true }),
      test: async () => ok({ code: 'storage.available', message: 'ok' }),
    },
    secretResolver: { resolve: async () => ok('{}') },
    auditEvents: {
      record: async (_tenantId, event) => {
        auditTrail.push(event);
      },
    },
    ids: { nextId: () => `generated-${writtenVersions.length + 1}` },
    clock: { nowIso: () => '2026-02-02T00:00:00.000Z' },
  };

  return { deps, courses, modules, lessons, products, writtenVersions, auditTrail };
};

describe('content history use-cases', () => {
  it('requires staff tenant context', async () => {
    const result = await getContentHistory(
      { identity: identity('t-acme', null) },
      { courseId: 'c1' },
      readDeps(versionsRepo([])),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('scopes history to the staff tenant', async () => {
    const repo = versionsRepo([
      entry({ tenantId: 't-acme', id: 'a1' }),
      entry({ tenantId: 't-other', id: 'b1' }),
    ]);
    const result = await getContentHistory(
      { identity: identity('t-acme', 'admin') },
      { courseId: 'c1' },
      readDeps(repo),
    );
    expect(result.ok && result.value).toEqual([
      expect.objectContaining({
        id: 'a1',
        ordinal: 1,
        subjectKind: 'course',
        subjectName: 'Course one',
        createdByDisplayName: 'Ada Creator',
      }),
    ]);
  });

  it('keeps each entity ordinal and falls back to the stored author label', async () => {
    const repo = versionsRepo([
      entry({ tenantId: 't-acme', id: 'a1', ordinal: 1, createdBy: 'legacy import' }),
      entry({ tenantId: 't-acme', id: 'a2', ordinal: 2, createdAt: '2026-01-03T00:00:00.000Z' }),
    ]);
    const result = await getContentHistory(
      { identity: identity('t-acme', 'owner') },
      { courseId: 'c1' },
      readDeps(repo),
    );
    expect(result.ok && result.value.map((version) => [version.ordinal, version.createdByDisplayName])).toEqual([
      [2, 'Ada Creator'],
      [1, 'legacy import'],
    ]);
  });

  it('applies the pagination-lite limit', async () => {
    const repo = versionsRepo([
      entry({ tenantId: 't-acme', id: 'a1' }),
      entry({ tenantId: 't-acme', id: 'a2' }),
      entry({ tenantId: 't-acme', id: 'a3' }),
    ]);
    const result = await getContentHistory(
      { identity: identity('t-acme', 'owner') },
      { courseId: 'c1', limit: 2 },
      readDeps(repo),
    );
    expect(result.ok && result.value).toHaveLength(2);
  });

  it('merges course and module snapshots chronologically with resolved creator names', async () => {
    const repo = versionsRepo([
      entry({ tenantId: 't-acme', id: 'course-old', createdAt: '2026-01-01T00:00:00.000Z' }),
      entry({
        tenantId: 't-acme',
        id: 'module-new',
        entityKind: 'course_module',
        entityId: 'm1',
        createdAt: '2026-01-02T00:00:00.000Z',
      }),
    ]);

    const result = await getContentHistory(
      { identity: identity('t-acme', 'owner') },
      { courseId: 'c1' },
      readDeps(repo),
    );

    expect(result.ok && result.value).toEqual([
      expect.objectContaining({
        id: 'module-new',
        subjectKind: 'module',
        subjectName: 'Foundations',
        createdByDisplayName: 'Ada Creator',
      }),
      expect.objectContaining({ id: 'course-old', subjectKind: 'course' }),
    ]);
  });

  it('rejects a missing course id', async () => {
    const result = await getContentHistory(
      { identity: identity('t-acme', 'owner') },
      {},
      readDeps(versionsRepo([])),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('fetches a single version and upcasts it to the current schema', async () => {
    const repo = versionsRepo([], [record({ tenantId: 't-acme', id: 'v9' })]);
    const result = await getContentVersion({ identity: identity('t-acme', 'owner') }, 'v9', readDeps(repo));
    expect(result).toMatchObject({
      ok: true,
      value: { version: { id: 'v9', entityKind: 'course', schemaVersion: 1, currentSchemaVersion: 6 } },
    });
    expect(result.ok && result.value.version.payload).toMatchObject({
      id: 'c1',
      name: 'Old name',
      moduleOrder: [],
      archivedAt: null,
    });
  });

  it('previews the snapshot as edit-form fields and diffs it against the current state', async () => {
    const repo = versionsRepo([], [record({ tenantId: 't-acme', id: 'v9' })]);
    const result = await getContentVersion({ identity: identity('t-acme', 'owner') }, 'v9', readDeps(repo));
    expect(result.ok && result.value.preview.fields.map((field) => field.name)).toEqual([
      'title',
      'description',
      'imageUrl',
      'salesUrl',
      'publiclyVisible',
      'modules',
    ]);
    expect(result.ok && result.value.changedFields).toEqual(['title', 'description', 'modules']);
    expect(result.ok && result.value.current?.fields[0]?.value).toEqual({
      kind: 'text',
      value: 'Course one',
    });
  });

  it('returns not_found for an unknown version id', async () => {
    const result = await getContentVersion(
      { identity: identity('t-acme', 'owner') },
      'missing',
      readDeps(versionsRepo([])),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('scopes a single-version fetch to the staff tenant', async () => {
    const repo = versionsRepo([], [record({ tenantId: 't-other', id: 'v9' })]);
    const result = await getContentVersion({ identity: identity('t-acme', 'owner') }, 'v9', readDeps(repo));
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

describe('restoring a content version', () => {
  it('re-applies a course snapshot as a new save and appends a version', async () => {
    const harness = restoreHarness([record({ tenantId: 't-acme', id: 'v9' })]);

    const result = await restoreContentVersion(
      { identity: identity('t-acme', 'owner') },
      { versionId: 'v9' },
      harness.deps,
    );

    expect(result).toMatchObject({
      ok: true,
      value: { entityKind: 'course', entityId: 'c1', restoredFromVersionId: 'v9', restoredFromOrdinal: 1 },
    });
    expect(harness.courses[0]).toMatchObject({
      name: 'Old name',
      description: '',
      moduleOrder: ['m1'],
    });
    expect(harness.writtenVersions).toMatchObject([
      { entityKind: 'course', entityId: 'c1', payload: expect.objectContaining({ name: 'Course one' }) },
    ]);
  });

  it('records a tenant audit event naming the restored version', async () => {
    const harness = restoreHarness([record({ tenantId: 't-acme', id: 'v9', ordinal: 3 })]);

    await restoreContentVersion(
      { identity: identity('t-acme', 'owner') },
      { versionId: 'v9' },
      harness.deps,
    );

    expect(harness.auditTrail).toMatchObject([
      {
        kind: 'content_version_restored',
        actorUserId: 'u1',
        actorEmail: 'creator@together.dev',
        subjectMemberId: null,
        reason: 'course c1 restored to version 3',
      },
    ]);
  });

  const orderRestoreHarness = (moduleOrder: string[]): RestoreHarness => {
    const harness = restoreHarness([
      record({
        tenantId: 't-acme',
        id: 'v9',
        payload: {
          id: 'c1',
          tenantId: 't-acme',
          name: 'Old name',
          description: '',
          imageUrl: null,
          moduleOrder,
          publiclyVisible: false,
          legacyId: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        schemaVersion: 4,
      }),
    ]);
    harness.modules.push({ ...moduleRow, id: 'm2', title: 'Second', name: 'Second' });
    harness.courses.splice(0, 1, { ...course, moduleOrder: ['m1', 'm2'] });
    return harness;
  };

  it('drops module ids the course no longer has attached', async () => {
    const harness = orderRestoreHarness(['m2', 'gone', 'm1']);

    const result = await restoreContentVersion(
      { identity: identity('t-acme', 'owner') },
      { versionId: 'v9' },
      harness.deps,
    );

    expect(result).toMatchObject({ ok: true, value: { entityKind: 'course', entityId: 'c1' } });
    expect(harness.courses[0]?.moduleOrder).toEqual(['m2', 'm1']);
  });

  it('restores an old order holding an entry the editor would refuse', async () => {
    const harness = orderRestoreHarness(['', 'm2']);

    const result = await restoreContentVersion(
      { identity: identity('t-acme', 'owner') },
      { versionId: 'v9' },
      harness.deps,
    );

    expect(result).toMatchObject({ ok: true, value: { entityKind: 'course', entityId: 'c1' } });
    expect(harness.courses[0]?.moduleOrder).toEqual(['m2', 'm1']);
  });

  it('answers a valid version of a course that no longer exists with not found and no audit event or bump', async () => {
    const harness = restoreHarness([record({ tenantId: 't-acme', id: 'v9' })]);
    harness.courses.splice(0);
    let bumps = 0;
    const deps: ContentRestoreDeps = {
      ...harness.deps,
      products: { ...harness.deps.products, bumpContentVersion: async () => { bumps += 1; } },
    };

    const result = await restoreContentVersion({ identity: identity('t-acme', 'owner') }, { versionId: 'v9' }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'not_found', message: 'No course "c1" in this tenant' } });
    expect(harness.auditTrail).toEqual([]);
    expect(harness.writtenVersions).toEqual([]);
    expect(bumps).toBe(0);
  });

  it('restores a product snapshot through the product update path', async () => {
    const harness = restoreHarness([
      record({
        tenantId: 't-acme',
        id: 'v9',
        entityKind: 'product',
        entityId: 'p1',
        schemaVersion: 4,
        payload: {
          id: 'p1',
          tenantId: 't-acme',
          type: 'course',
          slug: 'product-one',
          title: 'Older title',
          description: 'Older copy',
          coverUrl: null,
          priceCents: 9_900,
          currency: 'PLN',
          visibility: 'listed',
          salesChannel: 'any',
          published: false,
          accessItems: [],
          checkoutConsentDefinitionIds: [],
          legacyId: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      }),
    ]);

    const result = await restoreContentVersion(
      { identity: identity('t-acme', 'owner') },
      { versionId: 'v9' },
      harness.deps,
    );

    expect(result.ok).toBe(true);
    expect(harness.products[0]).toMatchObject({ title: 'Older title', description: 'Older copy' });
  });

  const productSnapshotPayload = {
    id: 'p1',
    tenantId: 't-acme',
    type: 'course',
    slug: 'product-one',
    title: 'Older title',
    description: 'Older copy',
    coverUrl: null,
    priceCents: 9_900,
    currency: 'PLN',
    visibility: 'listed',
    deliveryMethod: 'pickup',
    published: false,
    accessItems: [],
    checkoutConsentDefinitionIds: [],
    legacyId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  const restoreProductVersion = async (
    currentSalesChannel: Product['salesChannel'],
    snapshot: { schemaVersion: number; payload: Record<string, unknown> },
  ): Promise<Product | undefined> => {
    const harness = restoreHarness([
      record({ tenantId: 't-acme', id: 'v9', entityKind: 'product', entityId: 'p1', ...snapshot }),
    ]);
    harness.products[0] = { ...productRow, salesChannel: currentSalesChannel };

    const result = await restoreContentVersion(
      { identity: identity('t-acme', 'owner') },
      { versionId: 'v9' },
      harness.deps,
    );

    expect(result.ok).toBe(true);
    return harness.products[0];
  };

  it.each([
    ['sales_links_only', 'v9 snapshot without a sales channel', { schemaVersion: 9, payload: productSnapshotPayload }],
    [
      'sales_links_only',
      'v10 snapshot carrying any',
      { schemaVersion: 10, payload: { ...productSnapshotPayload, salesChannel: 'any' } },
    ],
    [
      'any',
      'v10 snapshot carrying sales_links_only',
      { schemaVersion: 10, payload: { ...productSnapshotPayload, salesChannel: 'sales_links_only' } },
    ],
  ] as const)('keeps the current %s sales channel when restoring a %s', async (current, _label, snapshot) => {
    const restored = await restoreProductVersion(current, snapshot);

    expect(restored).toMatchObject({ title: 'Older title', salesChannel: current });
  });

  it.each([
    ['keeps a current setting when the snapshot has none', { label: 'Add an engraving', description: '', inputLabel: 'Engraving text', maxLength: 200, condition: null }, productSnapshotPayload],
    ['does not resurrect a setting carried by an old snapshot', null, { ...productSnapshotPayload, personalization: { label: 'Old engraving', description: '', inputLabel: 'Old text', maxLength: 50, condition: null } }],
  ] as const)('%s on restore', async (_label, current, payload) => {
    const harness = restoreHarness([record({ tenantId: 't-acme', id: 'v9', entityKind: 'product', entityId: 'p1', schemaVersion: 10, payload })]);
    harness.products[0] = { ...productRow, personalization: current };
    const result = await restoreContentVersion({ identity: identity('t-acme', 'owner') }, { versionId: 'v9' }, harness.deps);
    expect(result.ok).toBe(true);
    expect(harness.products[0]).toMatchObject({ title: 'Older title', personalization: current });
    expect(harness.writtenVersions.at(-1)?.payload).not.toHaveProperty('personalization');
  });

  it.each([
    ['restores the gallery of a v12 snapshot', 12, { ...productSnapshotPayload, images: [{ url: 'https://cdn.example.test/old.jpg', alt: 'Old view' }] }, [{ url: 'https://cdn.example.test/old.jpg', alt: 'Old view' }]],
    ['clears the gallery when restoring a snapshot from before galleries', 11, productSnapshotPayload, []],
  ] as const)('%s', async (_label, schemaVersion, payload, expected) => {
    const harness = restoreHarness([record({ tenantId: 't-acme', id: 'v9', entityKind: 'product', entityId: 'p1', schemaVersion, payload })]);
    harness.products[0] = { ...productRow, images: [{ url: 'https://cdn.example.test/current.jpg', alt: '' }] };
    const result = await restoreContentVersion({ identity: identity('t-acme', 'owner') }, { versionId: 'v9' }, harness.deps);
    expect(result.ok).toBe(true);
    expect(harness.products[0]).toMatchObject({ title: 'Older title', images: expected });
    expect(harness.writtenVersions.at(-1)?.payload).toMatchObject({ images: [{ url: 'https://cdn.example.test/current.jpg', alt: '' }] });
  });

  it('refuses a restore without the write capability', async () => {
    const harness = restoreHarness([record({ tenantId: 't-acme', id: 'v9' })]);

    const result = await restoreContentVersion(
      { identity: identity('t-acme', 'owner'), capabilities: ['course:history:read'] },
      { versionId: 'v9' },
      harness.deps,
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(harness.auditTrail).toEqual([]);
  });

  it('returns not_found for an unknown version id', async () => {
    const harness = restoreHarness([]);
    const result = await restoreContentVersion(
      { identity: identity('t-acme', 'owner') },
      { versionId: 'missing' },
      harness.deps,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});
