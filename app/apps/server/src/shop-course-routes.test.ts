import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { courseLessons, courseModules, courses, lessonAttachments, tenantAdmins, tenantApiKeys, tenants, user } from '#adapters/db/schema.js';
import { SHOP_COURSE_ROUTES, shopCourseContracts } from '#core/contract/index.js';
import type { Identity, ShopManagementKeyMode, ShopManagementScope } from '#core/domain/index.js';
import { createShopManagementKey, type Ctx } from '#core/server/index.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const baseUrl = 'http://localhost:48730';
const OWNER = 'user-course-reads-owner';
const T0 = '2026-11-01T00:00:00.000Z';
const T1 = '2026-11-02T00:00:00.000Z';
const EXPIRES_AT = '2026-11-20T00:00:00.000Z';
const START = Date.parse('2026-11-15T10:00:00.000Z');

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let app: ReturnType<typeof buildApp>;
let minute = 0;
const secrets: Record<string, string> = {};

const ownerOf = (tenantId: string): Ctx => {
  const identity: Identity = {
    userId: OWNER, email: 'course-reads-owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
    tenantId, tenantSlug: tenantId, tenantName: 'Workspace', staffRole: 'owner', memberId: null, image: null,
    memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  };
  return { identity };
};

type Route = (typeof SHOP_COURSE_ROUTES)[keyof typeof SHOP_COURSE_ROUTES];

const pathOf = (route: Route, id = 'course-private'): string => route.path.replace(':id', encodeURIComponent(id));

const request = (path: string, headers: Record<string, string>, tenantId = 'acme') => {
  minute += 1;
  return app.request(`${baseUrl}${path}`, { method: 'GET', headers: { host: `${tenantId}.localhost:48730`, ...headers } });
};

const keyed = (key: string, path: string, tenantId = 'acme') => request(path, { 'x-api-key': secrets[key] ?? key }, tenantId);

const errorOf = async (response: Response) =>
  z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }).parse(await response.json()).error;

const dataOf = async <S extends z.ZodTypeAny>(response: Response, schema: S): Promise<z.output<S>> => {
  expect(response.status).toBe(200);
  return z.object({ ok: z.literal(true), data: schema }).strict().parse(await response.json()).data;
};

const createKey = async (name: string, scopes: ShopManagementScope[], mode: ShopManagementKeyMode, tenantId = 'acme', deps = createdDeps()) => {
  const created = await createShopManagementKey(ownerOf(tenantId), { name, scopes, expiresAt: EXPIRES_AT, mode }, deps);
  if (!created.ok) throw new Error(created.error.message);
  expect(created.value.apiKey).toMatchObject({ scopes, mode });
  secrets[name] = created.value.secret;
};

let createdDeps: () => ReturnType<typeof createDeps>;

const routeFor = (route: Route) => route.path.endsWith(':id')
  ? pathOf(route, route === SHOP_COURSE_ROUTES.getLesson ? 'lesson-paid' : 'course-private')
  : route.path;

const ALL_ROUTES = Object.values(SHOP_COURSE_ROUTES);

beforeAll(async () => {
  database = await createTestDatabase(
    'together_shop_course_routes_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres',
  );
  const deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost',
    BETTER_AUTH_SECRET: 'shop-course-routes-test-secret-at-least-32-characters',
  }), { db: database.db, clock: { nowIso: () => new Date(START + minute * 60_000).toISOString() } });
  createdDeps = () => deps;
  app = buildApp(deps);
  const { db } = database;
  await db.insert(user).values({ id: OWNER, name: 'Owner', email: 'course-reads-owner@example.test', emailVerified: true });
  for (const id of ['acme', 'studio']) {
    await db.insert(tenants).values({ id, slug: id, name: 'Workspace', createdAt: T0 });
    await db.insert(tenantAdmins).values({ id: `grant-${id}`, tenantId: id, userId: OWNER, role: 'owner' });
  }
  await db.insert(courses).values([
    { id: 'course-private', tenantId: 'acme', name: 'Private course', description: 'Not published', imageUrl: 'https://cdn.example.test/cover.png', salesUrl: 'https://acme.example.test/buy', moduleOrder: ['module-attached'], publiclyVisible: false, archivedAt: T1, legacyId: 'legacy-course', createdAt: T0 },
    { id: 'course-studio', tenantId: 'studio', name: 'Studio course', description: '', createdAt: T0 },
  ]);
  await db.insert(courseModules).values([
    { id: 'module-attached', tenantId: 'acme', courseIds: ['course-private'], title: 'Basics', prefix: 'Part 1', chapters: [{ id: 'chapter-1', name: 'Start', contents: [{ id: 'content-1', name: 'Paid lesson', lessonId: 'lesson-paid' }] }], legacyId: 'legacy-module', createdAt: T0 },
    { id: 'module-unattached', tenantId: 'acme', courseIds: [], title: 'Loose', prefix: null, chapters: [], createdAt: T1 },
  ]);
  await db.insert(courseLessons).values([
    {
      id: 'lesson-paid', tenantId: 'acme', name: 'Paid lesson', isPreview: false, durationMinutes: 15, legacyId: 'legacy-lesson', createdAt: T0,
      contents: [
        { type: 'video', storageKey: 'videos/acme/secret-key.mp4', streamVideoId: 'stream-video-id', streamLibraryId: 'stream-library-id', streamCollectionId: 'stream-collection-id' },
        { type: 'pdf', pdfUrl: 'https://files.example.test/signed.pdf?signature=pdf-signature', name: 'Workbook' },
        { type: 'embed', embedUrl: 'https://player.vimeo.com/video/123456?h=playback-token' },
        { type: 'html', html: '<p>Paid lesson body</p>' },
      ],
    },
    { id: 'lesson-unplaced', tenantId: 'acme', name: 'Unplaced lesson', isPreview: true, contents: [], createdAt: T1 },
    { id: 'lesson-studio', tenantId: 'studio', name: 'Studio lesson', contents: [], createdAt: T0 },
  ]);
  await db.insert(lessonAttachments).values([
    { id: 'attachment-ready', tenantId: 'acme', lessonId: 'lesson-paid', fileName: 'worksheet-name.pdf', contentType: 'application/pdf', sizeBytes: 4321, storageKey: 'lesson-attachments/acme/worksheet-storage-key.pdf', status: 'ready', createdAt: T0 },
    { id: 'attachment-pending', tenantId: 'acme', lessonId: 'lesson-paid', fileName: 'pending-name.pdf', contentType: 'application/pdf', sizeBytes: 99, storageKey: 'lesson-attachments/acme/pending-storage-key.pdf', status: 'pending', createdAt: T0 },
  ]);
  await db.insert(tenantApiKeys).values({ id: 'legacy-key', tenantId: 'acme', name: 'Legacy', keyHash: deps.apiKeyCrypto.hash('legacy-key-secret'), scopes: null, createdAt: T0, expiresAt: null, revokedAt: null });
  await createKey('direct', ['shop:courses:read'], 'direct');
  await createKey('propose', ['shop:catalog:read', 'shop:catalog:write', 'shop:courses:read'], 'propose');
  await createKey('without-scope-direct', ['shop:catalog:read', 'shop:orders:read', 'shop:settings:read'], 'direct');
  await createKey('without-scope-propose', ['shop:catalog:read', 'shop:catalog:write'], 'propose');
  await createKey('studio', ['shop:courses:read'], 'direct', 'studio');
}, 120_000);

afterAll(async () => { await database?.close(); });

describe('course structure routes for a shop management key', () => {
  it.each(['direct', 'propose'])('answer a %s-mode key with the scope on all five routes', async (key) => {
    for (const route of ALL_ROUTES) expect((await keyed(key, routeFor(route))).status, route.path).toBe(200);
  });

  it('answer a course with exactly its listed fields, private and archived included', async () => {
    const list = await dataOf(await keyed('direct', SHOP_COURSE_ROUTES.listCourses.path), shopCourseContracts.listCourses.output);
    expect(list.nextCursor).toBeNull();
    expect(list.courses).toHaveLength(1);
    const detail = await dataOf(await keyed('propose', pathOf(SHOP_COURSE_ROUTES.getCourse)), shopCourseContracts.getCourse.output);
    for (const course of [list.courses[0], detail.course]) {
      expect(Object.keys(course ?? {}).sort()).toEqual(['archived', 'createdAt', 'description', 'id', 'moduleIds', 'name', 'publiclyVisible']);
      expect(course).toEqual({
        id: 'course-private', name: 'Private course', description: 'Not published', publiclyVisible: false, archived: true,
        createdAt: T0, moduleIds: ['module-attached'],
      });
    }
  });

  it('answer modules with exactly their listed fields, an unattached one included', async () => {
    const page = await dataOf(await keyed('direct', SHOP_COURSE_ROUTES.listModules.path), shopCourseContracts.listModules.output);
    expect(page.modules.map((module) => Object.keys(module).sort())).toEqual([
      ['chapters', 'courseIds', 'createdAt', 'id', 'name', 'prefix', 'title'],
      ['chapters', 'courseIds', 'createdAt', 'id', 'name', 'prefix', 'title'],
    ]);
    expect(page.modules).toEqual([
      { id: 'module-attached', title: 'Basics', prefix: 'Part 1', name: 'Part 1 - Basics', courseIds: ['course-private'], chapters: [{ id: 'chapter-1', name: 'Start', lessonIds: ['lesson-paid'] }], createdAt: T0 },
      { id: 'module-unattached', title: 'Loose', prefix: null, name: 'Loose', courseIds: [], chapters: [], createdAt: T1 },
    ]);
    expect(Object.keys(page.modules[0]?.chapters[0] ?? {}).sort()).toEqual(['id', 'lessonIds', 'name']);
  });

  it('answer a lesson of a paid course and an unplaced lesson with block types and the ready attachment count only', async () => {
    const listed = await keyed('direct', SHOP_COURSE_ROUTES.listLessons.path);
    const raw = await listed.clone().text();
    const page = await dataOf(listed, shopCourseContracts.listLessons.output);
    const detail = await dataOf(await keyed('propose', pathOf(SHOP_COURSE_ROUTES.getLesson, 'lesson-paid')), shopCourseContracts.getLesson.output);
    expect(page.lessons.map((lesson) => lesson.id)).toEqual(['lesson-paid', 'lesson-unplaced']);
    for (const lesson of [page.lessons[0], detail.lesson]) {
      expect(Object.keys(lesson ?? {}).sort()).toEqual(['attachmentCount', 'blocks', 'createdAt', 'durationMinutes', 'id', 'isPreview', 'name']);
      expect(lesson).toEqual({
        id: 'lesson-paid', name: 'Paid lesson', isPreview: false, durationMinutes: 15, createdAt: T0,
        blocks: ['video', 'pdf', 'embed', 'html'], attachmentCount: 1,
      });
    }
    expect(page.lessons[1]).toEqual({ id: 'lesson-unplaced', name: 'Unplaced lesson', isPreview: true, durationMinutes: null, createdAt: T1, blocks: [], attachmentCount: 0 });
    for (const secret of ['secret-key', 'stream-video-id', 'stream-library-id', 'stream-collection-id', 'pdf-signature', 'playback-token', 'Paid lesson body', 'worksheet', 'pending', '4321', 'legacy-', 'cdn.example.test', 'acme.example.test']) {
      expect(raw, secret).not.toContain(secret);
    }
  });

  it('answer an id of another workspace and a missing id with the same 404', async () => {
    for (const [route, foreign] of [[SHOP_COURSE_ROUTES.getCourse, 'course-studio'], [SHOP_COURSE_ROUTES.getLesson, 'lesson-studio']] as const) {
      const foreignResponse = await keyed('direct', pathOf(route, foreign));
      const missingResponse = await keyed('direct', pathOf(route, `${foreign}-missing`));
      expect([foreignResponse.status, missingResponse.status]).toEqual([404, 404]);
      expect(await errorOf(foreignResponse)).toEqual(await errorOf(missingResponse));
    }
    const studioList = await dataOf(await keyed('studio', SHOP_COURSE_ROUTES.listCourses.path, 'studio'), shopCourseContracts.listCourses.output);
    expect(studioList.courses.map((course) => course.id)).toEqual(['course-studio']);
  });

  it('refuse a malformed cursor and a cursor of another workspace or list with 400', async () => {
    const lessonsPage = await dataOf(await keyed('direct', `${SHOP_COURSE_ROUTES.listLessons.path}?limit=1`), shopCourseContracts.listLessons.output);
    if (lessonsPage.nextCursor === null) throw new Error('expected a lesson cursor');
    const next = await dataOf(await keyed('direct', `${SHOP_COURSE_ROUTES.listLessons.path}?limit=1&cursor=${lessonsPage.nextCursor}`), shopCourseContracts.listLessons.output);
    expect(next.lessons.map((lesson) => lesson.id)).toEqual(['lesson-unplaced']);
    for (const query of ['cursor=%E2%80%AE', `cursor=${lessonsPage.nextCursor}`, 'limit=0', 'archived=true']) {
      const path = `${SHOP_COURSE_ROUTES.listCourses.path}?${query}`;
      const response = await keyed('direct', path);
      expect(response.status, query).toBe(400);
      expect((await errorOf(response)).code).toBe('validation');
    }
    const foreign = await keyed('studio', `${SHOP_COURSE_ROUTES.listLessons.path}?cursor=${lessonsPage.nextCursor}`, 'studio');
    expect(foreign.status).toBe(400);
  });

  it.each(['without-scope-direct', 'without-scope-propose'])('refuse the key %s on all five routes', async (key) => {
    for (const route of ALL_ROUTES) {
      const response = await keyed(key, routeFor(route));
      expect(response.status, route.path).toBe(403);
      expect(await errorOf(response)).toEqual({ code: 'forbidden', message: 'shop:courses:read is not permitted' });
    }
  });

  it('refuse an owner session, a session cookie and an API key of another kind on all five routes', async () => {
    for (const route of ALL_ROUTES) {
      for (const headers of [
        { authorization: 'Bearer owner-session-token' },
        { cookie: 'better-auth.session_token=owner-session' },
        { 'x-api-key': 'legacy-key-secret' },
      ]) {
        const response = await request(routeFor(route), headers);
        expect(response.status, `${route.path} ${Object.keys(headers).join(',')}`).toBe(401);
      }
    }
  });
});
