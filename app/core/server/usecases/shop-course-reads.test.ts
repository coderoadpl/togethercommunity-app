import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import type { Identity, ShopManagementKey, ShopManagementScope } from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type {
  ShopCourseCatalogCourseRow,
  ShopCourseCatalogLessonRow,
  ShopCourseCatalogPage,
  ShopCourseCatalogReader,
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

const course = (id: string, createdAt = CREATED, description = ''): ShopCourseCatalogCourseRow => ({
  id, name: `Course ${id}`, description, publiclyVisible: false, archived: false, createdAt, moduleOrder: [], modules: [],
});

const lesson = (id: string, createdAt = CREATED): ShopCourseCatalogLessonRow => ({
  id, name: `Lesson ${id}`, isPreview: false, durationMinutes: null, createdAt, blocks: ['html'], attachmentCount: 0,
});

const afterPosition = <T extends { createdAt: string; id: string }>(rows: readonly T[], page: ShopCourseCatalogPage): T[] =>
  [...rows]
    .sort((a, b) => a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt))
    .filter((row) => page.after === null
      || row.createdAt > page.after.createdAt
      || (row.createdAt === page.after.createdAt && row.id > page.after.id))
    .slice(0, page.limit);

const readerOf = (
  rows: { courses?: ShopCourseCatalogCourseRow[]; lessons?: ShopCourseCatalogLessonRow[] } = {},
): ShopCourseCatalogReader => ({
  listCourses: async (tenantId, page) => tenantId === TENANT ? afterPosition(rows.courses ?? [], page) : [],
  findCourse: async (tenantId, id) => tenantId === TENANT ? (rows.courses ?? []).find((row) => row.id === id) ?? null : null,
  listModules: async () => [],
  listLessons: async (tenantId, page) => tenantId === TENANT ? afterPosition(rows.lessons ?? [], page) : [],
  findLesson: async (tenantId, id) => tenantId === TENANT ? (rows.lessons ?? []).find((row) => row.id === id) ?? null : null,
});

const depsOf = (reader: ShopCourseCatalogReader): ShopCourseReadDeps => ({
  shopCourseCatalog: reader,
  contentHash: { sha256: (value) => createHash('sha256').update(value).digest('hex') },
});

const errorCode = (result: { ok: boolean; error?: { code: string } }): string | undefined => result.ok ? undefined : result.error?.code;

const allFive = (ctx: Ctx, deps: ShopCourseReadDeps) => Promise.all([
  listShopCourses(ctx, {}, deps),
  getShopCourse(ctx, 'course-1', deps),
  listShopModules(ctx, {}, deps),
  listShopLessons(ctx, {}, deps),
  getShopLesson(ctx, 'lesson-1', deps),
]);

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

describe('course structure pages', () => {
  const pageOf = async (ctx: Ctx, deps: ShopCourseReadDeps, query: Record<string, string>) => {
    const result = await listShopCourses(ctx, query, deps);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  };

  it('walks rows with tied creation times in id order without repeating or skipping one', async () => {
    const rows = ['course-c', 'course-a', 'course-e', 'course-b', 'course-d'].map((id) => course(id));
    const deps = depsOf(readerOf({ courses: rows }));
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof pageOf>> = await pageOf(keyCtx(), deps, { limit: '2', ...(cursor === null ? {} : { cursor }) });
      expect(page.courses.length).toBeLessThanOrEqual(2);
      seen.push(...page.courses.map((row) => row.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual(['course-a', 'course-b', 'course-c', 'course-d', 'course-e']);
  });

  it('answers 50 rows by default and refuses a limit above 100', async () => {
    const deps = depsOf(readerOf({ courses: Array.from({ length: 60 }, (_, index) => course(`course-${String(index).padStart(2, '0')}`)) }));
    const page = await pageOf(keyCtx(), deps, {});
    expect(page.courses).toHaveLength(50);
    expect(page.nextCursor).not.toBeNull();
    expect(errorCode(await listShopCourses(keyCtx(), { limit: '101' }, deps))).toBe('validation');
  });

  it('stops before a row that would take the answer over 1 MiB and continues there', async () => {
    const large = 'x'.repeat(400_000);
    const rows = ['course-1', 'course-2', 'course-3'].map((id) => course(id, CREATED, large));
    const deps = depsOf(readerOf({ courses: rows }));
    const first = await pageOf(keyCtx(), deps, { limit: '10' });
    expect(first.courses.map((row) => row.id)).toEqual(['course-1', 'course-2']);
    expect(new TextEncoder().encode(JSON.stringify({ ok: true, data: first })).length).toBeLessThanOrEqual(1_048_576);
    if (first.nextCursor === null) throw new Error('expected a next page');
    const second = await pageOf(keyCtx(), deps, { limit: '10', cursor: first.nextCursor });
    expect(second).toEqual({ courses: [expect.objectContaining({ id: 'course-3' })], nextCursor: null });
  });

  it('always answers the first row of a page, even one over the bound, so the walk advances', async () => {
    const rows = [course('course-1', CREATED, 'y'.repeat(1_200_000)), course('course-2')];
    const deps = depsOf(readerOf({ courses: rows }));
    const first = await pageOf(keyCtx(), deps, {});
    expect(first.courses.map((row) => row.id)).toEqual(['course-1']);
    if (first.nextCursor === null) throw new Error('expected a next page');
    expect((await pageOf(keyCtx(), deps, { cursor: first.nextCursor })).courses.map((row) => row.id)).toEqual(['course-2']);
  });

  it('refuses a malformed cursor, a cursor of another list and a cursor of another workspace with 400', async () => {
    const rows = ['course-1', 'course-2'].map((id) => course(id));
    const deps = depsOf(readerOf({ courses: rows, lessons: ['lesson-1', 'lesson-2'].map((id) => lesson(id)) }));
    const lessons = await listShopLessons(keyCtx(), { limit: '1' }, deps);
    if (!lessons.ok || lessons.value.nextCursor === null) throw new Error('expected a lesson cursor');
    const neighbourCursor = await listShopCourses(keyCtx('direct', ['shop:courses:read'], NEIGHBOUR), { limit: '1' }, depsOf({
      ...readerOf(),
      listCourses: async (_tenantId, page) => afterPosition(rows, page),
    }));
    if (!neighbourCursor.ok || neighbourCursor.value.nextCursor === null) throw new Error('expected a neighbour cursor');
    for (const cursor of ['not a cursor', 'e30', lessons.value.nextCursor, neighbourCursor.value.nextCursor]) {
      const refused = await listShopCourses(keyCtx(), { cursor }, deps);
      expect(errorCode(refused), cursor).toBe('validation');
    }
  });

  it('asks the reader only for the rows of the page and reads no lesson outside it', async () => {
    const reader = readerOf({ lessons: ['lesson-1', 'lesson-2', 'lesson-3'].map((id) => lesson(id)) });
    const spies = {
      listLessons: vi.spyOn(reader, 'listLessons'),
      findLesson: vi.spyOn(reader, 'findLesson'),
      listCourses: vi.spyOn(reader, 'listCourses'),
      findCourse: vi.spyOn(reader, 'findCourse'),
      listModules: vi.spyOn(reader, 'listModules'),
    };
    const page = await listShopLessons(keyCtx(), { limit: '2' }, depsOf(reader));
    expect(page.ok && page.value.lessons.map((row) => row.id)).toEqual(['lesson-1', 'lesson-2']);
    expect(spies.listLessons.mock.calls).toEqual([[TENANT, { after: null, limit: 3 }]]);
    for (const spy of [spies.findLesson, spies.listCourses, spies.findCourse, spies.listModules]) expect(spy).not.toHaveBeenCalled();
  });
});

describe('course structure projections', () => {
  it('orders the module ids of a course by its module order, then by creation', async () => {
    const row: ShopCourseCatalogCourseRow = {
      ...course('course-1'),
      moduleOrder: ['module-b', 'module-gone', 'module-a'],
      modules: [
        { id: 'module-a', courseIds: ['course-1'], createdAt: CREATED },
        { id: 'module-c', courseIds: ['course-1', 'course-2'], createdAt: '2026-11-03T00:00:00.000Z' },
        { id: 'module-d', courseIds: ['course-1'], createdAt: '2026-11-02T00:00:00.000Z' },
        { id: 'module-b', courseIds: ['course-1'], createdAt: CREATED },
      ],
    };
    const result = await getShopCourse(keyCtx(), 'course-1', depsOf(readerOf({ courses: [row] })));
    expect(result.ok && result.value.course.moduleIds).toEqual(['module-b', 'module-a', 'module-d', 'module-c']);
  });

  it('derives the display name of a module from its prefix and title', async () => {
    const reader: ShopCourseCatalogReader = {
      ...readerOf(),
      listModules: async () => [
        { id: 'module-1', title: 'Basics', prefix: 'Part 1', courseIds: [], chapters: [], createdAt: CREATED },
        { id: 'module-2', title: 'Extras', prefix: null, courseIds: [], chapters: [], createdAt: CREATED },
      ],
    };
    const result = await listShopModules(keyCtx(), {}, depsOf(reader));
    expect(result.ok && result.value.modules.map((row) => row.name)).toEqual(['Part 1 - Basics', 'Extras']);
  });
});
