import { describe, expect, it, vi } from 'vitest';

import {
  encodeShopCourseCatalogCursor,
  type Identity,
  type ShopCourseCatalogList,
  type ShopCourseCatalogPosition,
  type ShopManagementKey,
  type ShopManagementScope,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type {
  ShopCourseCatalogPage,
  ShopCourseCatalogReader,
  StoredShopCourse,
  StoredShopLesson,
  StoredShopModule,
} from '../shop-course-catalog-ports.js';
import { shopManagementKeyCapabilities } from './shop-machine-auth.js';
import {
  getShopCourse,
  getShopLesson,
  listShopCourses,
  listShopLessons,
  listShopModules,
  type ShopCourseReadDeps,
} from './shop-course-reads.js';

const TENANT = 'tenant-acme';
const NEIGHBOUR = 'tenant-studio';
const CREATED = '2026-11-01T00:00:00.000Z';

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: 'user-owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  ...overrides,
});

const keyCtx = (
  mode: ShopManagementKey['mode'] = 'direct',
  scopes: ShopManagementScope[] = ['shop:courses:read'],
  tenantId = TENANT,
): Ctx => ({
  identity: identity({ tenantId }),
  capabilities: shopManagementKeyCapabilities({ scopes, mode }),
  machineActor: { kind: 'shop_management_key', apiKeyId: `key-${mode}`, mode },
});

const course = (id: string, createdAt = CREATED, name = `Course ${id}`): StoredShopCourse => ({
  id, name, publiclyVisible: false, archived: false, createdAt, storedModuleOrder: [], attachedModules: [],
});

const module = (id: string, createdAt = CREATED, title = `Module ${id}`): StoredShopModule => ({
  id, title, prefix: null, storedCourseIds: [], storedChapters: [], createdAt,
});

const lesson = (id: string, createdAt = CREATED, name = `Lesson ${id}`): StoredShopLesson => ({
  id, name, isPreview: false, durationMinutes: null, createdAt, storedBlockTypes: ['html'], attachmentCount: 0,
});

const canonical = (iso: string): string => `${iso.slice(0, 23)}000Z`;

const positionsAfter = (rows: readonly { createdAt: string; id: string }[], page: ShopCourseCatalogPage): ShopCourseCatalogPosition[] =>
  rows
    .map((row) => ({ id: row.id, instant: canonical(row.createdAt) }))
    .sort((a, b) => a.instant === b.instant ? a.id.localeCompare(b.id) : a.instant.localeCompare(b.instant))
    .filter((row) => page.after === null
      || row.instant > page.after.instant
      || (row.instant === page.after.instant && row.id > page.after.id))
    .slice(0, page.limit);

interface Stored {
  courses?: StoredShopCourse[];
  modules?: StoredShopModule[];
  lessons?: StoredShopLesson[];
  workspaceCourseIds?: string[];
  workspaceLessonIds?: string[];
}

const readerOf = (rows: Stored = {}): ShopCourseCatalogReader => {
  const inTenant = <T>(tenantId: string, value: T, empty: T): T => tenantId === TENANT ? value : empty;
  return {
    listCoursePositions: async (tenantId, page) => inTenant(tenantId, positionsAfter(rows.courses ?? [], page), []),
    findCourse: async (tenantId, id) => inTenant(tenantId, (rows.courses ?? []).find((row) => row.id === id) ?? null, null),
    listModulePositions: async (tenantId, page) => inTenant(tenantId, positionsAfter(rows.modules ?? [], page), []),
    findModule: async (tenantId, id) => inTenant(tenantId, (rows.modules ?? []).find((row) => row.id === id) ?? null, null),
    listLessonPositions: async (tenantId, page) => inTenant(tenantId, positionsAfter(rows.lessons ?? [], page), []),
    findLesson: async (tenantId, id) => inTenant(tenantId, (rows.lessons ?? []).find((row) => row.id === id) ?? null, null),
    existingCourseIds: async (tenantId, ids) => inTenant(tenantId, ids.filter((id) => (rows.workspaceCourseIds ?? []).includes(id)), []),
    existingLessonIds: async (tenantId, ids) => inTenant(tenantId, ids.filter((id) => (rows.workspaceLessonIds ?? []).includes(id)), []),
  };
};

const sha256 = (value: string): string => [...value].reverse().join('');

const depsOf = (reader: ShopCourseCatalogReader): ShopCourseReadDeps => ({
  shopCourseCatalog: reader,
  contentHash: { sha256 },
});

const cursorFor = (list: ShopCourseCatalogList, position: ShopCourseCatalogPosition, tenantId = TENANT): string =>
  encodeShopCourseCatalogCursor(list, sha256(`shop-course-catalog:${list}:${tenantId}`).slice(0, 32), position);

const errorCode = (result: { ok: boolean; error?: { code: string } }): string | undefined => result.ok ? undefined : result.error?.code;

const allFive = (ctx: Ctx, deps: ShopCourseReadDeps) => Promise.all([
  listShopCourses(ctx, {}, deps),
  getShopCourse(ctx, 'course-1', deps),
  listShopModules(ctx, {}, deps),
  listShopLessons(ctx, {}, deps),
  getShopLesson(ctx, 'lesson-1', deps),
]);

type ListedRow = StoredShopCourse | StoredShopModule | StoredShopLesson;

interface ListCase {
  list: ShopCourseCatalogList;
  stored: (rows: ListedRow[]) => Stored;
  row: (id: string, createdAt?: string, large?: string) => ListedRow;
  read: (ctx: Ctx, query: Record<string, string>, deps: ShopCourseReadDeps) => Promise<{ ok: true; value: { ids: string[]; nextCursor: string | null } } | { ok: false; error: { code: string } }>;
  positions: 'listCoursePositions' | 'listModulePositions' | 'listLessonPositions';
  find: 'findCourse' | 'findModule' | 'findLesson';
}

const idsOf = <T extends { id: string }>(items: readonly T[]): string[] => items.map((item) => item.id);

const LISTS: ListCase[] = [
  {
    list: 'courses',
    stored: (rows) => ({ courses: rows.filter((row): row is StoredShopCourse => 'storedModuleOrder' in row) }),
    row: (id, createdAt, large) => course(id, createdAt, large),
    read: async (ctx, query, deps) => {
      const result = await listShopCourses(ctx, query, deps);
      return result.ok ? { ok: true, value: { ids: idsOf(result.value.courses), nextCursor: result.value.nextCursor } } : result;
    },
    positions: 'listCoursePositions',
    find: 'findCourse',
  },
  {
    list: 'modules',
    stored: (rows) => ({ modules: rows.filter((row): row is StoredShopModule => 'storedChapters' in row) }),
    row: (id, createdAt, large) => module(id, createdAt, large === undefined ? undefined : large.slice(0, large.length / 2)),
    read: async (ctx, query, deps) => {
      const result = await listShopModules(ctx, query, deps);
      return result.ok ? { ok: true, value: { ids: idsOf(result.value.modules), nextCursor: result.value.nextCursor } } : result;
    },
    positions: 'listModulePositions',
    find: 'findModule',
  },
  {
    list: 'lessons',
    stored: (rows) => ({ lessons: rows.filter((row): row is StoredShopLesson => 'storedBlockTypes' in row) }),
    row: (id, createdAt, large) => lesson(id, createdAt, large),
    read: async (ctx, query, deps) => {
      const result = await listShopLessons(ctx, query, deps);
      return result.ok ? { ok: true, value: { ids: idsOf(result.value.lessons), nextCursor: result.value.nextCursor } } : result;
    },
    positions: 'listLessonPositions',
    find: 'findLesson',
  },
];

const pageOf = async (testCase: ListCase, deps: ShopCourseReadDeps, query: Record<string, string> = {}) => {
  const result = await testCase.read(keyCtx(), query, deps);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
};

const spiedReader = (stored: Stored) => {
  const reader = readerOf(stored);
  return {
    reader,
    spies: {
      listCoursePositions: vi.spyOn(reader, 'listCoursePositions'),
      findCourse: vi.spyOn(reader, 'findCourse'),
      listModulePositions: vi.spyOn(reader, 'listModulePositions'),
      findModule: vi.spyOn(reader, 'findModule'),
      listLessonPositions: vi.spyOn(reader, 'listLessonPositions'),
      findLesson: vi.spyOn(reader, 'findLesson'),
      existingCourseIds: vi.spyOn(reader, 'existingCourseIds'),
      existingLessonIds: vi.spyOn(reader, 'existingLessonIds'),
    },
  };
};

describe('who may read the course structure', () => {
  const deps = depsOf(readerOf({ courses: [course('course-1')], lessons: [lesson('lesson-1')] }));
  const impersonation: Ctx = {
    identity: identity({ userId: 'user-member', staffRole: null, memberId: 'member-1', tenantAccess: 'member' }),
    impersonation: {
      id: 'imp-1', actorUserId: 'user-owner', actorEmail: 'owner@example.test', actorName: 'Owner', actorStaffRole: 'owner',
      subjectMemberId: 'member-1', subjectName: 'Member', expiresAt: '2026-11-01T01:00:00.000Z',
    },
  };

  it.each([
    ['an owner session', { identity: identity() }],
    ['an admin session', { identity: identity({ staffRole: 'admin' }) }],
    ['a member session', { identity: identity({ staffRole: null, memberId: 'member-1', tenantAccess: 'member' }) }],
    ['an impersonation', impersonation],
    ['an impersonation that carries a key actor', { ...impersonation, capabilities: ['course:catalog:read'], machineActor: { kind: 'shop_management_key', apiKeyId: 'key', mode: 'direct' } }],
    ['an API key of another kind', { identity: identity({ staffRole: null }), capabilities: ['course:catalog:read'] }],
    ['a key actor without its capability list', { identity: identity(), machineActor: { kind: 'shop_management_key', apiKeyId: 'key', mode: 'direct' } }],
  ] satisfies Array<[string, Ctx]>)('refuses %s on all five reads', async (_label, ctx) => {
    for (const result of await allFive(ctx, deps)) expect(errorCode(result)).toBe('forbidden');
  });

  it('refuses a key without shop:courses:read', async () => {
    for (const mode of ['direct', 'propose'] as const) {
      const ctx = keyCtx(mode, ['shop:catalog:read', 'shop:orders:read', 'shop:settings:read']);
      for (const result of await allFive(ctx, deps)) expect(errorCode(result)).toBe('forbidden');
    }
  });

  it.each(['direct', 'propose'] as const)('serves a %s-mode key with the scope', async (mode) => {
    for (const result of await allFive(keyCtx(mode), deps)) expect(result.ok).toBe(true);
  });

  it('answers a missing id and an id of another workspace with the same not found', async () => {
    const missing = await getShopCourse(keyCtx(), 'course-missing', deps);
    const foreign = await getShopCourse(keyCtx('direct', ['shop:courses:read'], NEIGHBOUR), 'course-1', deps);
    expect(missing).toEqual(foreign);
    expect(errorCode(missing)).toBe('not_found');
    expect(await getShopLesson(keyCtx(), 'lesson-missing', deps)).toEqual(await getShopLesson(keyCtx('direct', ['shop:courses:read'], NEIGHBOUR), 'lesson-1', deps));
  });
});

describe.each(LISTS)('the $list pages', (testCase) => {
  const rowsNamed = (count: number) => Array.from({ length: count }, (_, index) => testCase.row(`row-${String(index).padStart(3, '0')}`));

  it('walk rows with tied creation times in id order without repeating or skipping one', async () => {
    const deps = depsOf(readerOf(testCase.stored(['row-c', 'row-a', 'row-e', 'row-b', 'row-d'].map((id) => testCase.row(id)))));
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof pageOf>> = await pageOf(testCase, deps, { limit: '2', ...(cursor === null ? {} : { cursor }) });
      expect(page.ids.length).toBeLessThanOrEqual(2);
      seen.push(...page.ids);
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual(['row-a', 'row-b', 'row-c', 'row-d', 'row-e']);
  });

  it('answer 50 rows by default, 100 rows at the maximum with a cursor, and refuse a limit of 0 or 101', async () => {
    const deps = depsOf(readerOf(testCase.stored(rowsNamed(101))));
    const byDefault = await pageOf(testCase, deps);
    expect(byDefault.ids).toEqual(rowsNamed(50).map((row) => row.id));
    expect(byDefault.nextCursor).not.toBeNull();
    const widest = await pageOf(testCase, deps, { limit: '100' });
    expect(widest.ids).toEqual(rowsNamed(100).map((row) => row.id));
    if (widest.nextCursor === null) throw new Error('expected a next page');
    expect(await pageOf(testCase, deps, { limit: '100', cursor: widest.nextCursor })).toEqual({ ids: ['row-100'], nextCursor: null });
    for (const limit of ['0', '101']) expect(errorCode(await testCase.read(keyCtx(), { limit }, deps)), limit).toBe('validation');
  });

  it('stop before a row that would take the answer over 1 MiB, continue there, and hydrate no row after the one that overflowed', async () => {
    const large = 'x'.repeat(400_000);
    const rows = [...['row-1', 'row-2', 'row-3'].map((id) => testCase.row(id, CREATED, large)), testCase.row('row-4')];
    const { reader, spies } = spiedReader(testCase.stored(rows));
    const deps = depsOf(reader);
    const first = await pageOf(testCase, deps, { limit: '10' });
    expect(first.ids).toEqual(['row-1', 'row-2']);
    expect(spies[testCase.find].mock.calls.map((call) => call[1])).toEqual(['row-1', 'row-2', 'row-3']);
    if (first.nextCursor === null) throw new Error('expected a next page');
    expect(await pageOf(testCase, deps, { limit: '10', cursor: first.nextCursor })).toEqual({ ids: ['row-3', 'row-4'], nextCursor: null });
  });

  it('always answer the first row of a page, even one over the bound, so the walk advances', async () => {
    const deps = depsOf(readerOf(testCase.stored([testCase.row('row-1', CREATED, 'y'.repeat(1_200_000)), testCase.row('row-2')])));
    const first = await pageOf(testCase, deps);
    expect(first.ids).toEqual(['row-1']);
    if (first.nextCursor === null) throw new Error('expected a next page');
    expect((await pageOf(testCase, deps, { cursor: first.nextCursor })).ids).toEqual(['row-2']);
  });

  it('hydrate only the rows the page answers and learn of a next page from the positions alone', async () => {
    const { reader, spies } = spiedReader(testCase.stored(['row-1', 'row-2', 'row-3'].map((id) => testCase.row(id))));
    const page = await pageOf(testCase, depsOf(reader), { limit: '2' });
    expect(page.ids).toEqual(['row-1', 'row-2']);
    expect(page.nextCursor).not.toBeNull();
    expect(spies[testCase.positions].mock.calls).toEqual([[TENANT, { after: null, limit: 3 }]]);
    expect(spies[testCase.find].mock.calls).toEqual([[TENANT, 'row-1'], [TENANT, 'row-2']]);
  });

  it('refuse a malformed cursor, a cursor of another list and a cursor of another workspace without reading', async () => {
    const position = { instant: '2026-11-01T00:00:00.000000Z', id: 'row-1' };
    const otherList = LISTS.find((other) => other.list !== testCase.list)?.list ?? 'courses';
    const { reader, spies } = spiedReader(testCase.stored(rowsNamed(2)));
    for (const cursor of [
      'not a cursor',
      'e30',
      cursorFor(otherList, position),
      cursorFor(testCase.list, position, NEIGHBOUR),
      cursorFor(testCase.list, { instant: '2026-11-01T00:00:00.000Z', id: 'row-1' }),
      cursorFor(testCase.list, { instant: '2026-11-01T00:00:00Z', id: 'row-1' }),
      cursorFor(testCase.list, { instant: '2026-11-01T00:00:00.000000+00:00', id: 'row-1' }),
      cursorFor(testCase.list, { instant: '2026-02-30T00:00:00.000000Z', id: 'row-1' }),
      cursorFor(testCase.list, { instant: 'not a time', id: 'row-1' }),
      cursorFor(testCase.list, { instant: position.instant, id: 'row\u00001' }),
      cursorFor(testCase.list, { instant: position.instant, id: 'r'.repeat(201) }),
      cursorFor(testCase.list, { instant: position.instant, id: '' }),
    ]) {
      expect(errorCode(await testCase.read(keyCtx(), { cursor }, depsOf(reader))), cursor).toBe('validation');
    }
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
    expect((await pageOf(testCase, depsOf(reader), { cursor: cursorFor(testCase.list, { ...position, id: 'row-000' }) })).ids).toEqual(['row-001']);
  });
});

describe('course structure details', () => {
  it.each([
    ['getShopCourse', getShopCourse, 'findCourse'],
    ['getShopLesson', getShopLesson, 'findLesson'],
  ] as const)('%s refuses an empty, overlong or NUL-holding id without reading', async (_name, read, find) => {
    const { reader, spies } = spiedReader({ courses: [course('course-1')], lessons: [lesson('lesson-1')] });
    for (const id of ['', 'i'.repeat(201), 'lesson\u00001']) {
      expect(errorCode(await read(keyCtx(), id, depsOf(reader))), JSON.stringify(id)).toBe('validation');
    }
    expect(spies[find]).not.toHaveBeenCalled();
    expect(errorCode(await read(keyCtx(), 'i'.repeat(200), depsOf(reader)))).toBe('not_found');
  });
});

describe('a stored row the course structure answer cannot hold', () => {
  const SENTINEL = 'sentinel-stored-value-7f3a';

  it.each([
    ['a lesson with an unknown block type', () => getShopLesson(keyCtx(), 'row-1', depsOf(readerOf({ lessons: [{ ...lesson('row-1'), storedBlockTypes: ['video', SENTINEL] }] }))), 'lesson'],
    ['a lesson with a block without a type', () => getShopLesson(keyCtx(), 'row-1', depsOf(readerOf({ lessons: [{ ...lesson('row-1'), storedBlockTypes: ['video', null] }] }))), 'lesson'],
    ['a lesson whose blocks are not a list', () => getShopLesson(keyCtx(), 'row-1', depsOf(readerOf({ lessons: [{ ...lesson('row-1'), storedBlockTypes: null }] }))), 'lesson'],
    ['a module with malformed chapters', () => listShopModules(keyCtx(), {}, depsOf(readerOf({ modules: [{ ...module('row-1'), storedChapters: [{ id: 'chapter-1', name: SENTINEL, contents: SENTINEL }] }] }))), 'module'],
    ['a module with malformed course ids', () => listShopModules(keyCtx(), {}, depsOf(readerOf({ modules: [{ ...module('row-1'), storedCourseIds: SENTINEL }] }))), 'module'],
    ['a course with a malformed module order', () => getShopCourse(keyCtx(), 'row-1', depsOf(readerOf({ courses: [{ ...course('row-1'), storedModuleOrder: { [SENTINEL]: 1 } }] }))), 'course'],
  ] as const)('answers %s with the generic server error naming only the row id', async (_label, read, kind) => {
    const result = await read();
    expect(result).toEqual({ ok: false, error: { code: 'internal', message: `The stored ${kind} row-1 does not fit the course structure answer` } });
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
  });

  it('never reads a malformed row after the page it answers', async () => {
    const deps = depsOf(readerOf({ lessons: [lesson('lesson-1'), lesson('lesson-2'), { ...lesson('lesson-3'), storedBlockTypes: [SENTINEL] }] }));
    const first = await listShopLessons(keyCtx(), { limit: '2' }, deps);
    if (!first.ok || first.value.nextCursor === null) throw new Error('expected a page with a cursor');
    expect(idsOf(first.value.lessons)).toEqual(['lesson-1', 'lesson-2']);
    expect(errorCode(await listShopLessons(keyCtx(), { cursor: first.value.nextCursor }, deps))).toBe('internal');
  });
});

describe('course structure projections', () => {
  it('orders the module ids of a course by its module order, then by creation', async () => {
    const row: StoredShopCourse = {
      ...course('course-1'),
      storedModuleOrder: ['module-b', 'module-gone', 'module-a'],
      attachedModules: [
        { id: 'module-a', courseIds: ['course-1'], createdAt: CREATED },
        { id: 'module-c', courseIds: ['course-1', 'course-2'], createdAt: '2026-11-03T00:00:00.000Z' },
        { id: 'module-d', courseIds: ['course-1'], createdAt: '2026-11-02T00:00:00.000Z' },
        { id: 'module-b', courseIds: ['course-1'], createdAt: CREATED },
      ],
    };
    const result = await getShopCourse(keyCtx(), 'course-1', depsOf(readerOf({ courses: [row] })));
    expect(result.ok && result.value.course).toEqual({
      id: 'course-1', name: 'Course course-1', publiclyVisible: false, archived: false, createdAt: CREATED,
      moduleIds: ['module-b', 'module-a', 'module-d', 'module-c'],
    });
  });

  it('derives the display name of a module from its prefix and title', async () => {
    const reader = readerOf({ modules: [{ ...module('module-1', CREATED, 'Basics'), prefix: 'Part 1' }, module('module-2', CREATED, 'Extras')] });
    const result = await listShopModules(keyCtx(), {}, depsOf(reader));
    expect(result.ok && result.value.modules.map((row) => row.name)).toEqual(['Part 1 - Basics', 'Extras']);
  });

  it('keeps only the course and lesson ids of the workspace in a module, in stored order', async () => {
    const reader = readerOf({
      modules: [{
        ...module('module-1'),
        storedCourseIds: ['course-foreign', 'course-2', 'course-1'],
        storedChapters: [{ id: 'chapter-1', name: 'Start', contents: [{ id: 'content-1', name: 'A', lessonId: 'lesson-2' }, { id: 'content-2', name: 'B', lessonId: 'lesson-foreign' }, { id: 'content-3', name: 'C', lessonId: 'lesson-1' }] }],
      }],
      workspaceCourseIds: ['course-1', 'course-2'],
      workspaceLessonIds: ['lesson-1', 'lesson-2'],
    });
    const result = await listShopModules(keyCtx(), {}, depsOf(reader));
    expect(result.ok && result.value.modules).toEqual([{
      id: 'module-1', title: 'Module module-1', prefix: null, name: 'Module module-1', courseIds: ['course-2', 'course-1'],
      chapters: [{ id: 'chapter-1', name: 'Start', lessonIds: ['lesson-2', 'lesson-1'] }], createdAt: CREATED,
    }]);
  });
});
