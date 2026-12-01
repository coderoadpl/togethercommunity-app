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
  StoredShopCourseModule,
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

const canonical = (iso: string): string => `${iso.slice(0, 23)}000Z`;

const course = (id: string, createdAt = CREATED, name = `Course ${id}`): StoredShopCourse => ({
  id, name, publiclyVisible: false, archived: false, createdAt, instant: canonical(createdAt), storedModuleOrder: [],
});

const module = (id: string, createdAt = CREATED, title = `Module ${id}`): StoredShopModule => ({
  id, title, prefix: null, storedCourseIds: [], storedChapters: [], createdAt, instant: canonical(createdAt),
});

const lesson = (id: string, createdAt = CREATED, name = `Lesson ${id}`): StoredShopLesson => ({
  id, name, isPreview: false, durationMinutes: null, createdAt, instant: canonical(createdAt), storedBlockTypes: ['html'], attachmentCount: 0,
});

const pageAfter = <Row extends { instant: string | null; id: string }>(rows: readonly Row[], page: ShopCourseCatalogPage): Row[] =>
  [...rows]
    .sort((a, b) => {
      if (a.instant === b.instant) return a.id < b.id ? -1 : 1;
      if (a.instant === null) return 1;
      if (b.instant === null) return -1;
      return a.instant < b.instant ? -1 : 1;
    })
    .filter((row) => page.after === null
      || row.instant === null
      || row.instant > page.after.instant
      || (row.instant === page.after.instant && row.id > page.after.id))
    .slice(0, page.limit);

interface Stored {
  courses?: StoredShopCourse[];
  courseModules?: StoredShopCourseModule[];
  modules?: StoredShopModule[];
  lessons?: StoredShopLesson[];
  workspaceCourseIds?: string[];
  workspaceLessonIds?: string[];
}

const readerOf = (rows: Stored = {}): ShopCourseCatalogReader => {
  const inTenant = <T>(tenantId: string, value: T, empty: T): T => tenantId === TENANT ? value : empty;
  return {
    listCourses: async (tenantId, page) => inTenant(tenantId, pageAfter(rows.courses ?? [], page), []),
    findCourse: async (tenantId, id) => inTenant(tenantId, (rows.courses ?? []).find((row) => row.id === id) ?? null, null),
    modulesOfCourses: async (tenantId) => inTenant(tenantId, rows.courseModules ?? [], []),
    listModules: async (tenantId, page) => inTenant(tenantId, pageAfter(rows.modules ?? [], page), []),
    listLessons: async (tenantId, page) => inTenant(tenantId, pageAfter(rows.lessons ?? [], page), []),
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

type ReadResult = { ok: true; value: { ids: string[]; nextCursor: string | null; answer: unknown } } | { ok: false; error: { code: string; message: string } };

interface ListCase {
  list: ShopCourseCatalogList;
  kind: 'course' | 'module' | 'lesson';
  stored: (rows: ListedRow[]) => Stored;
  row: (id: string, createdAt?: string, large?: string) => ListedRow;
  broken: (id: string, createdAt?: string) => ListedRow;
  referenced: (id: string, createdAt?: string) => ListedRow;
  read: (ctx: Ctx, query: Record<string, string>, deps: ShopCourseReadDeps) => Promise<ReadResult>;
  calls: Partial<Record<keyof ShopCourseCatalogReader, number>>;
}

const idsOf = <T extends { id: string }>(items: readonly T[]): string[] => items.map((item) => item.id);

const SENTINEL = 'sentinel-stored-value-7f3a';

const isCourse = (row: ListedRow): row is StoredShopCourse => 'storedModuleOrder' in row;
const isModule = (row: ListedRow): row is StoredShopModule => 'storedChapters' in row;
const isLesson = (row: ListedRow): row is StoredShopLesson => 'storedBlockTypes' in row;

const LISTS: ListCase[] = [
  {
    list: 'courses',
    kind: 'course',
    stored: (rows) => ({
      courses: rows.filter(isCourse),
      courseModules: rows.filter(isCourse).map((row) => ({ id: `module-of-${row.id}`, instant: row.instant, storedCourseIds: [row.id] })),
    }),
    row: (id, createdAt, large) => course(id, createdAt, large),
    broken: (id, createdAt) => ({ ...course(id, createdAt), storedModuleOrder: { [SENTINEL]: 1 } }),
    referenced: (id, createdAt) => course(id, createdAt),
    read: async (ctx, query, deps) => {
      const result = await listShopCourses(ctx, query, deps);
      return result.ok ? { ok: true, value: { ids: idsOf(result.value.courses), nextCursor: result.value.nextCursor, answer: result.value } } : result;
    },
    calls: { listCourses: 1, modulesOfCourses: 1 },
  },
  {
    list: 'modules',
    kind: 'module',
    stored: (rows) => ({ modules: rows.filter(isModule), workspaceCourseIds: ['course-1'], workspaceLessonIds: ['lesson-1'] }),
    row: (id, createdAt, large) => module(id, createdAt, large === undefined ? undefined : large.slice(0, large.length / 2)),
    broken: (id, createdAt) => ({ ...module(id, createdAt), storedChapters: [{ id: 'chapter-1', name: SENTINEL, contents: SENTINEL }] }),
    referenced: (id, createdAt) => ({
      ...module(id, createdAt), storedCourseIds: ['course-1'], storedChapters: [{ id: `chapter-${id}`, name: 'Start', contents: [{ lessonId: 'lesson-1' }] }],
    }),
    read: async (ctx, query, deps) => {
      const result = await listShopModules(ctx, query, deps);
      return result.ok ? { ok: true, value: { ids: idsOf(result.value.modules), nextCursor: result.value.nextCursor, answer: result.value } } : result;
    },
    calls: { listModules: 1, existingCourseIds: 1, existingLessonIds: 1 },
  },
  {
    list: 'lessons',
    kind: 'lesson',
    stored: (rows) => ({ lessons: rows.filter(isLesson) }),
    row: (id, createdAt, large) => lesson(id, createdAt, large),
    broken: (id, createdAt) => ({ ...lesson(id, createdAt), storedBlockTypes: ['video', SENTINEL] }),
    referenced: (id, createdAt) => ({ ...lesson(id, createdAt), storedBlockTypes: ['video', 'html'], attachmentCount: 2 }),
    read: async (ctx, query, deps) => {
      const result = await listShopLessons(ctx, query, deps);
      return result.ok ? { ok: true, value: { ids: idsOf(result.value.lessons), nextCursor: result.value.nextCursor, answer: result.value } } : result;
    },
    calls: { listLessons: 1 },
  },
];

const pageOf = async (testCase: ListCase, deps: ShopCourseReadDeps, query: Record<string, string> = {}) => {
  const result = await testCase.read(keyCtx(), query, deps);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
};

const READER_METHODS = [
  'listCourses', 'findCourse', 'modulesOfCourses', 'listModules', 'listLessons', 'findLesson', 'existingCourseIds', 'existingLessonIds',
] as const satisfies readonly (keyof ShopCourseCatalogReader)[];

const spiedReader = (stored: Stored) => {
  const reader = readerOf(stored);
  const spies = Object.fromEntries(READER_METHODS.map((method) => [method, vi.spyOn(reader, method)]));
  const counts = (): Partial<Record<keyof ShopCourseCatalogReader, number>> =>
    Object.fromEntries(Object.entries(spies).flatMap(([method, spy]) => spy.mock.calls.length === 0 ? [] : [[method, spy.mock.calls.length]]));
  return { reader, spies, counts };
};

const encodedAnswerBytes = (answer: unknown): number => new TextEncoder().encode(JSON.stringify({ ok: true, data: answer })).length;

const MIB = 1_048_576;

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
    const last = await pageOf(testCase, deps, { limit: '100', cursor: widest.nextCursor });
    expect({ ids: last.ids, nextCursor: last.nextCursor }).toEqual({ ids: ['row-100'], nextCursor: null });
    for (const limit of ['0', '101']) expect(errorCode(await testCase.read(keyCtx(), { limit }, deps)), limit).toBe('validation');
  });

  it('stop before a row that would take the answer over 1 MiB and continue there', async () => {
    const large = 'x'.repeat(400_000);
    const deps = depsOf(readerOf(testCase.stored([...['row-1', 'row-2', 'row-3'].map((id) => testCase.row(id, CREATED, large)), testCase.row('row-4')])));
    const first = await pageOf(testCase, deps, { limit: '10' });
    expect(first.ids).toEqual(['row-1', 'row-2']);
    if (first.nextCursor === null) throw new Error('expected a next page');
    const rest = await pageOf(testCase, deps, { limit: '10', cursor: first.nextCursor });
    expect({ ids: rest.ids, nextCursor: rest.nextCursor }).toEqual({ ids: ['row-3', 'row-4'], nextCursor: null });
  });

  it('measure the complete encoded answer in bytes, so multibyte text near the bound stays within 1 MiB', async () => {
    const wide = '\u00e9'.repeat(260_000);
    const deps = depsOf(readerOf(testCase.stored(['row-1', 'row-2', 'row-3'].map((id) => testCase.row(id, CREATED, wide)))));
    const first = await pageOf(testCase, deps, { limit: '10' });
    expect(first.ids).toEqual(['row-1', 'row-2']);
    const bytes = encodedAnswerBytes(first.answer);
    expect(bytes).toBeLessThanOrEqual(MIB);
    expect(bytes).toBeGreaterThan(MIB - 10_000);
    expect(JSON.stringify(first.answer).length).toBeLessThan(MIB / 2);
  });

  it('always answer the first row of a page, even one over the bound, so the walk advances', async () => {
    const deps = depsOf(readerOf(testCase.stored([testCase.row('row-1', CREATED, 'y'.repeat(1_200_000)), testCase.row('row-2')])));
    const first = await pageOf(testCase, deps);
    expect(first.ids).toEqual(['row-1']);
    if (first.nextCursor === null) throw new Error('expected a next page');
    expect((await pageOf(testCase, deps, { cursor: first.nextCursor })).ids).toEqual(['row-2']);
  });

  it('answer an oversized first row alone, projecting nothing after it, although an unreadable row follows on a wider page', async () => {
    const deps = depsOf(readerOf(testCase.stored([testCase.row('row-1', CREATED, 'y'.repeat(1_200_000)), testCase.broken('row-2')])));
    const first = await pageOf(testCase, deps, { limit: '10' });
    expect(first.ids).toEqual(['row-1']);
    if (first.nextCursor === null) throw new Error('expected a next page');
    expect(await testCase.read(keyCtx(), { limit: '10', cursor: first.nextCursor }, deps)).toEqual({
      ok: false, error: { code: 'internal', message: `The stored ${testCase.kind} row-2 does not fit the course structure answer` },
    });
  });

  it('read limit + 1 rows in one call and learn of a next page from the lookahead row alone, which is never projected', async () => {
    const { reader, spies } = spiedReader(testCase.stored([...['row-1', 'row-2'].map((id) => testCase.row(id)), testCase.broken('row-3')]));
    const page = await pageOf(testCase, depsOf(reader), { limit: '2' });
    expect(page.ids).toEqual(['row-1', 'row-2']);
    expect(page.nextCursor).not.toBeNull();
    const read = Object.keys(testCase.calls).find((method) => method.startsWith('list'));
    expect(read === undefined ? [] : spies[read]?.mock.calls).toEqual([[TENANT, { after: null, limit: 3 }]]);
  });

  it('read a page with the same number of reader calls whatever the limit', async () => {
    const stored = testCase.stored(Array.from({ length: 60 }, (_, index) => testCase.referenced(`row-${String(index).padStart(3, '0')}`)));
    for (const limit of ['1', '2', '50']) {
      const { reader, counts } = spiedReader(stored);
      const page = await pageOf(testCase, depsOf(reader), { limit });
      expect(page.ids).toHaveLength(Number(limit));
      expect(counts(), limit).toEqual(testCase.calls);
    }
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
      cursorFor(testCase.list, { instant: '0000-12-31T00:00:00.000000Z', id: 'row-1' }),
      cursorFor(testCase.list, { instant: 'not a time', id: 'row-1' }),
      cursorFor(testCase.list, { instant: position.instant, id: 'row\u00001' }),
      cursorFor(testCase.list, { instant: position.instant, id: 'row-\ud800' }),
      cursorFor(testCase.list, { instant: position.instant, id: 'r'.repeat(201) }),
      cursorFor(testCase.list, { instant: position.instant, id: '' }),
    ]) {
      expect(errorCode(await testCase.read(keyCtx(), { cursor }, depsOf(reader))), cursor).toBe('validation');
    }
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
    expect((await pageOf(testCase, depsOf(reader), { cursor: cursorFor(testCase.list, { ...position, id: 'row-000' }) })).ids).toEqual(['row-001']);
  });

  it.each([
    ['an id of 201 characters', { id: 'r'.repeat(201) }, `A stored %s does not fit the course structure answer`],
    ['no readable creation instant', { id: 'row-undated', instant: null }, `The stored %s row-undated does not fit the course structure answer`],
  ] as const)('never answer a stored row with %s nor mint a cursor from it', async (_label, override, message) => {
    const deps = depsOf(readerOf(testCase.stored([testCase.row('row-000'), { ...testCase.row('row-x', '2026-11-02T00:00:00.000Z'), ...override }])));
    const first = await pageOf(testCase, deps, { limit: '1' });
    expect(first.ids).toEqual(['row-000']);
    if (first.nextCursor === null) throw new Error('expected a next page');
    const expected = { ok: false, error: { code: 'internal', message: message.replace('%s', testCase.kind) } };
    expect(await testCase.read(keyCtx(), { cursor: first.nextCursor }, deps)).toEqual(expected);
    expect(await testCase.read(keyCtx(), { limit: '2' }, deps)).toEqual(expected);
  });
});

describe('course structure details', () => {
  it.each([
    ['getShopCourse', getShopCourse, 'findCourse'],
    ['getShopLesson', getShopLesson, 'findLesson'],
  ] as const)('%s refuses an empty, overlong, NUL-holding or malformed id without reading', async (_name, read, find) => {
    const { reader, spies } = spiedReader({ courses: [course('course-1')], lessons: [lesson('lesson-1')] });
    for (const id of ['', 'i'.repeat(201), 'lesson\u00001', 'lesson-\ud800', 'lesson-\udfff-1']) {
      expect(errorCode(await read(keyCtx(), id, depsOf(reader))), JSON.stringify(id)).toBe('validation');
    }
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
    expect(errorCode(await read(keyCtx(), 'i'.repeat(200), depsOf(reader)))).toBe('not_found');
    expect(spies[find]).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['getShopCourse', (deps: ShopCourseReadDeps) => getShopCourse(keyCtx(), 'row-1', deps), 'course'],
    ['getShopLesson', (deps: ShopCourseReadDeps) => getShopLesson(keyCtx(), 'row-1', deps), 'lesson'],
  ] as const)('%s answers the fixed error for a stored row without a creation instant a cursor could hold', async (_name, read, kind) => {
    for (const instant of [null, '0000-12-31T23:00:00.000000Z', '10000-01-01T00:00:00.000000Z']) {
      const deps = depsOf(readerOf({ courses: [{ ...course('row-1', SENTINEL), instant }], lessons: [{ ...lesson('row-1', SENTINEL), instant }] }));
      const result = await read(deps);
      expect(result, String(instant)).toEqual({ ok: false, error: { code: 'internal', message: `The stored ${kind} row-1 does not fit the course structure answer` } });
      expect(JSON.stringify(result)).not.toContain(SENTINEL);
    }
  });
});

describe('a stored row the course structure answer cannot hold', () => {
  it.each([
    ['a lesson with an unknown block type', () => getShopLesson(keyCtx(), 'row-1', depsOf(readerOf({ lessons: [{ ...lesson('row-1'), storedBlockTypes: ['video', SENTINEL] }] }))), 'lesson'],
    ['a lesson with a block without a type', () => getShopLesson(keyCtx(), 'row-1', depsOf(readerOf({ lessons: [{ ...lesson('row-1'), storedBlockTypes: ['video', null] }] }))), 'lesson'],
    ['a lesson whose blocks are not a list', () => getShopLesson(keyCtx(), 'row-1', depsOf(readerOf({ lessons: [{ ...lesson('row-1'), storedBlockTypes: null }] }))), 'lesson'],
    ['a module with malformed chapters', () => listShopModules(keyCtx(), {}, depsOf(readerOf({ modules: [{ ...module('row-1'), storedChapters: [{ id: 'chapter-1', name: SENTINEL, contents: SENTINEL }] }] }))), 'module'],
    ['a module with course ids stored as text', () => listShopModules(keyCtx(), {}, depsOf(readerOf({ modules: [{ ...module('row-1'), storedCourseIds: SENTINEL }] }))), 'module'],
    ['a module with course ids stored as object keys', () => listShopModules(keyCtx(), {}, depsOf(readerOf({ modules: [{ ...module('row-1'), storedCourseIds: { [SENTINEL]: true } }] }))), 'module'],
    ['a course with a malformed module order', () => getShopCourse(keyCtx(), 'row-1', depsOf(readerOf({ courses: [{ ...course('row-1'), storedModuleOrder: { [SENTINEL]: 1 } }] }))), 'course'],
  ] as const)('answers %s with the generic server error naming only the row id', async (_label, read, kind) => {
    const result = await read();
    expect(result).toEqual({ ok: false, error: { code: 'internal', message: `The stored ${kind} row-1 does not fit the course structure answer` } });
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
  });

  it.each([
    ['row 1', false],
    ['row/1', false],
    ['-row-1', false],
    [`row-\u00e9`, false],
    ['row\u202e1', false],
    ['Row_1.v2:part-3', true],
    ['r'.repeat(200), true],
  ])('names the stored id %j in the fixed error only when it is plain (%s)', async (id, named) => {
    const result = await getShopLesson(keyCtx(), id, depsOf(readerOf({ lessons: [{ ...lesson(id), storedBlockTypes: [SENTINEL] }] })));
    const message = named ? `The stored lesson ${id} does not fit the course structure answer` : 'A stored lesson does not fit the course structure answer';
    expect(result).toEqual({ ok: false, error: { code: 'internal', message } });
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
  it('orders the module ids of a course by its module order, then by creation instant, then by id', async () => {
    const row: StoredShopCourse = { ...course('course-1'), storedModuleOrder: ['module-b', 'module-gone', 'module-a'] };
    const courseModules: StoredShopCourseModule[] = [
      { id: 'module-a', instant: '2026-11-01T00:00:00.000000Z', storedCourseIds: ['course-1'] },
      { id: 'module-c', instant: '2026-11-03T00:00:00.000000Z', storedCourseIds: ['course-1', 'course-2'] },
      { id: 'module-undated', instant: null, storedCourseIds: ['course-1'] },
      { id: 'module-e', instant: '2026-11-02T00:00:00.000000Z', storedCourseIds: ['course-1'] },
      { id: 'module-d', instant: '2026-11-02T00:00:00.000000Z', storedCourseIds: ['course-1'] },
      { id: 'module-b', instant: '2026-11-01T00:00:00.000000Z', storedCourseIds: ['course-1'] },
      { id: 'module-other', instant: '2026-11-01T00:00:00.000000Z', storedCourseIds: ['course-2'] },
    ];
    const result = await getShopCourse(keyCtx(), 'course-1', depsOf(readerOf({ courses: [row], courseModules })));
    expect(result.ok && result.value.course).toEqual({
      id: 'course-1', name: 'Course course-1', publiclyVisible: false, archived: false, createdAt: CREATED,
      moduleIds: ['module-b', 'module-a', 'module-d', 'module-e', 'module-c', 'module-undated'],
    });
  });

  it('orders unranked modules by their instant, not by how their creation time is spelled', async () => {
    const courseModules: StoredShopCourseModule[] = [
      { id: 'module-a-late', instant: '2026-11-01T00:00:00.500000Z', storedCourseIds: ['course-1'] },
      { id: 'module-z-early', instant: '2026-11-01T00:00:00.000000Z', storedCourseIds: ['course-1'] },
    ];
    const result = await getShopCourse(keyCtx(), 'course-1', depsOf(readerOf({ courses: [course('course-1')], courseModules })));
    expect(result.ok && result.value.course.moduleIds).toEqual(['module-z-early', 'module-a-late']);
  });

  it('attaches no module whose stored course ids are not a list of ids', async () => {
    const courseModules: StoredShopCourseModule[] = [
      { id: 'module-keyed', instant: '2026-11-01T00:00:00.000000Z', storedCourseIds: { 'course-1': true } },
      { id: 'module-text', instant: '2026-11-01T00:00:00.000000Z', storedCourseIds: 'course-1' },
      { id: 'module-mixed', instant: '2026-11-01T00:00:00.000000Z', storedCourseIds: ['course-1', 7] },
      { id: 'module-listed', instant: '2026-11-01T00:00:00.000000Z', storedCourseIds: ['course-1'] },
    ];
    const deps = depsOf(readerOf({ courses: [course('course-1')], courseModules }));
    const detail = await getShopCourse(keyCtx(), 'course-1', deps);
    const list = await listShopCourses(keyCtx(), {}, deps);
    expect(detail.ok && detail.value.course.moduleIds).toEqual(['module-listed']);
    expect(list.ok && list.value.courses.map((row) => row.moduleIds)).toEqual([['module-listed']]);
  });

  it('derives the display name of a module from its prefix and title', async () => {
    const reader = readerOf({ modules: [{ ...module('module-1', CREATED, 'Basics'), prefix: 'Part 1' }, module('module-2', CREATED, 'Extras')] });
    const result = await listShopModules(keyCtx(), {}, depsOf(reader));
    expect(result.ok && result.value.modules.map((row) => row.name)).toEqual(['Part 1 - Basics', 'Extras']);
  });

  it('keeps only the course and lesson ids of the workspace in a module, in stored order, resolving the page in one call each', async () => {
    const { reader, spies } = spiedReader({
      modules: [{
        ...module('module-1'),
        storedCourseIds: ['course-foreign', 'course-2', 'course-1'],
        storedChapters: [{ id: 'chapter-1', name: 'Start', contents: [{ id: 'content-1', name: 'A', lessonId: 'lesson-2' }, { id: 'content-2', name: 'B', lessonId: 'lesson-foreign' }, { id: 'content-3', name: 'C', lessonId: 'lesson-1' }] }],
      }, { ...module('module-2'), storedCourseIds: ['course-3'] }],
      workspaceCourseIds: ['course-1', 'course-2'],
      workspaceLessonIds: ['lesson-1', 'lesson-2'],
    });
    const result = await listShopModules(keyCtx(), {}, depsOf(reader));
    expect(result.ok && result.value.modules[0]).toEqual({
      id: 'module-1', title: 'Module module-1', prefix: null, name: 'Module module-1', courseIds: ['course-2', 'course-1'],
      chapters: [{ id: 'chapter-1', name: 'Start', lessonIds: ['lesson-2', 'lesson-1'] }], createdAt: CREATED,
    });
    expect(spies['existingCourseIds']?.mock.calls).toEqual([[TENANT, ['course-foreign', 'course-2', 'course-1', 'course-3']]]);
    expect(spies['existingLessonIds']?.mock.calls).toEqual([[TENANT, ['lesson-2', 'lesson-foreign', 'lesson-1']]]);
  });
});
