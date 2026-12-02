import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { changeProposals, courseLessons, courseModules, courses, lessonAttachments, productPrices, products, shopManagementKeyEvents, tenantAdmins, tenantApiKeys, tenants, user } from '#adapters/db/schema.js';
import { API_PATHS, SHOP_COURSE_ROUTES, SHOP_PROPOSAL_ROUTES, shopCourseContracts, shopProposalContracts } from '#core/contract/index.js';
import { CHANGE_PROPOSAL_LIMITS, MODULE_CREATE_NEEDS_GROUP, type ChangeProposalGroupKeyReceipt, type ChangeProposalKeyReceipt, type Identity, type ShopManagementKeyMode, type ShopManagementScope } from '#core/domain/index.js';
import { approveChangeProposal, approveChangeProposalGroup, createShopManagementKey, rejectChangeProposal, rejectChangeProposalGroup, type Ctx } from '#core/server/index.js';

import { buildApp } from './app.js';
import { DEFAULT_API_BODY_LIMIT } from './body-limits.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const baseUrl = 'http://localhost:48730';
const OWNER = 'user-course-reads-owner';
const T0 = '2026-11-01T00:00:00.000Z';
const T1 = '2026-11-02T00:00:00.000Z';
const T2 = '2026-11-03T00:00:00.000Z';
const EXPIRES_AT = '2026-11-20T00:00:00.000Z';
const START = Date.parse('2026-11-15T10:00:00.000Z');
const SENTINEL = 'sentinel-stored-block-type-5c1d';
const UNDATED = 'sentinel-stored-created-at-8e2b';
const WIDE_TITLE = '\u00e9'.repeat(130_000);
const MIB = 1_048_576;

const exporter = new InMemorySpanExporter();
const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });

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

const READ_ROUTES = [
  SHOP_COURSE_ROUTES.listCourses, SHOP_COURSE_ROUTES.getCourse, SHOP_COURSE_ROUTES.listModules, SHOP_COURSE_ROUTES.listLessons, SHOP_COURSE_ROUTES.getLesson,
] as const;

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

let createdDeps: () => ReturnType<typeof createDeps>;

const createKey = async (name: string, scopes: ShopManagementScope[], mode: ShopManagementKeyMode, tenantId = 'acme') => {
  const created = await createShopManagementKey(ownerOf(tenantId), { name, scopes, expiresAt: EXPIRES_AT, mode }, createdDeps());
  if (!created.ok) throw new Error(created.error.message);
  expect(created.value.apiKey).toMatchObject({ scopes, mode });
  secrets[name] = created.value.secret;
};

const routeFor = (route: Route) => route.path.endsWith(':id')
  ? pathOf(route, route === SHOP_COURSE_ROUTES.getLesson ? 'lesson-paid' : 'course-private')
  : route.path;

const ALL_ROUTES = READ_ROUTES;

const postedWith = (path: string, body: unknown, headers: Record<string, string>) => {
  minute += 1;
  return app.request(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { host: 'acme.localhost:48730', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
};

const posted = (key: string, path: string, body: unknown, extra: Record<string, string> = {}) =>
  postedWith(path, body, { 'x-api-key': secrets[key] ?? key, ...extra });

const WRITE_ROUTES = [
  SHOP_COURSE_ROUTES.createCourse, SHOP_COURSE_ROUTES.renameCourse, SHOP_COURSE_ROUTES.updateCourse,
  SHOP_COURSE_ROUTES.archiveCourse, SHOP_COURSE_ROUTES.restoreCourse, SHOP_COURSE_ROUTES.createLesson, SHOP_COURSE_ROUTES.createModule,
  SHOP_COURSE_ROUTES.renameLesson, SHOP_COURSE_ROUTES.renameModule, SHOP_COURSE_ROUTES.setLessonContent,
  SHOP_COURSE_ROUTES.setLessonDuration, SHOP_COURSE_ROUTES.setLessonPreview,
] as const;

const proposedSchema = z.object({ ok: z.literal(true), data: shopCourseContracts.createCourse.output }).strict();

const LISTS = [
  { route: SHOP_COURSE_ROUTES.listCourses, ids: (body: unknown) => shopCourseContracts.listCourses.output.parse(body).courses.map((row) => row.id) },
  { route: SHOP_COURSE_ROUTES.listModules, ids: (body: unknown) => shopCourseContracts.listModules.output.parse(body).modules.map((row) => row.id) },
  { route: SHOP_COURSE_ROUTES.listLessons, ids: (body: unknown) => shopCourseContracts.listLessons.output.parse(body).lessons.map((row) => row.id) },
] as const;

const pageSchema = z.object({ ok: z.literal(true), data: z.object({ nextCursor: z.string().nullable() }).passthrough() }).strict();

const walk = async (key: string, path: string, tenantId: string, ids: (body: unknown) => string[]) => {
  const seen: string[] = [];
  const cursors: string[] = [];
  let cursor: string | null = null;
  do {
    const response: Response = await keyed(key, `${path}?limit=1${cursor === null ? '' : `&cursor=${cursor}`}`, tenantId);
    expect(response.status).toBe(200);
    const page = pageSchema.parse(await response.json()).data;
    seen.push(...ids(page));
    cursor = page.nextCursor;
    if (cursor !== null) cursors.push(cursor);
  } while (cursor !== null);
  return { seen, cursors };
};

const firstCursor = async (key: string, path: string, tenantId = 'acme'): Promise<string> => {
  const response = await keyed(key, `${path}?limit=1`, tenantId);
  const cursor = pageSchema.parse(await response.json()).data.nextCursor;
  if (cursor === null) throw new Error(`expected a cursor from ${path}`);
  return cursor;
};

const recordedTelemetry = async (): Promise<string> => {
  await provider.forceFlush();
  return JSON.stringify(exporter.getFinishedSpans().map((span) => ({ status: span.status, attributes: span.attributes, events: span.events })));
};

beforeAll(async () => {
  provider.register();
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
  for (const id of ['acme', 'studio', 'akademia']) {
    await db.insert(tenants).values({ id, slug: id, name: 'Workspace', createdAt: T0 });
    await db.insert(tenantAdmins).values({ id: `grant-${id}`, tenantId: id, userId: OWNER, role: 'owner' });
  }
  await db.insert(courses).values([
    { id: 'course-private', tenantId: 'acme', name: 'Private course', description: 'Not published, see https://docs.example.test/private', imageUrl: 'https://cdn.example.test/cover.png', salesUrl: 'https://acme.example.test/buy', moduleOrder: ['module-studio', 'module-attached'], publiclyVisible: false, archivedAt: T1, legacyId: 'legacy-course', createdAt: T0 },
    { id: 'course-paid', tenantId: 'acme', name: 'Paid course', description: 'For buyers', moduleOrder: ['module-paid'], publiclyVisible: true, createdAt: T0 },
    { id: 'course-studio', tenantId: 'studio', name: 'Studio course', description: '', createdAt: T0 },
    { id: 'course-private', tenantId: 'studio', name: 'Studio private course', description: '', createdAt: T0 },
    { id: 'course-undated', tenantId: 'studio', name: 'Undated course', description: '', createdAt: UNDATED },
    { id: 'course-b', tenantId: 'akademia', name: 'Milliseconds', description: '', createdAt: '2026-11-01T00:00:00.000Z' },
    { id: 'course-a', tenantId: 'akademia', name: 'Whole seconds', description: '', createdAt: '2026-11-01T00:00:00Z' },
    { id: 'course-0', tenantId: 'akademia', name: 'Offset', description: '', createdAt: '2026-11-01T01:00:00+01:00' },
    { id: 'course-c', tenantId: 'akademia', name: 'Half a second', description: '', createdAt: '2026-11-01T00:00:00.5Z' },
    { id: 'course-d', tenantId: 'akademia', name: 'Nanoseconds', description: '', createdAt: '2026-11-01T00:00:01.123456789Z' },
    { id: 'course-e', tenantId: 'akademia', name: 'After the nanoseconds', description: '', createdAt: '2026-11-01T00:00:02Z' },
  ]);
  await db.insert(courseModules).values([
    { id: 'module-attached', tenantId: 'acme', courseIds: ['course-private'], title: 'Basics', prefix: 'Part 1', chapters: [{ id: 'chapter-1', name: 'Start', contents: [{ id: 'content-1', name: 'Paid lesson', lessonId: 'lesson-paid' }] }], legacyId: 'legacy-module', createdAt: T0 },
    { id: 'module-paid', tenantId: 'acme', courseIds: ['course-paid'], title: 'Paid part', prefix: null, chapters: [{ id: 'chapter-paid', name: 'Paid', contents: [{ id: 'content-2', name: 'Paid lesson', lessonId: 'lesson-paid' }] }], createdAt: T0 },
    { id: 'module-crossing', tenantId: 'acme', courseIds: ['course-studio', 'course-private'], title: 'Crossing', prefix: null, chapters: [{ id: 'chapter-x', name: 'Mixed', contents: [{ id: 'content-3', name: 'Studio', lessonId: 'lesson-studio' }, { id: 'content-4', name: 'Unplaced', lessonId: 'lesson-unplaced' }] }], createdAt: T0 },
    { id: 'module-unattached', tenantId: 'acme', courseIds: [], title: 'Loose', prefix: null, chapters: [], createdAt: T1 },
    { id: 'module-studio', tenantId: 'studio', courseIds: ['course-private'], title: 'Studio module', prefix: null, chapters: [], createdAt: T0 },
    { id: 'module-bad', tenantId: 'akademia', courseIds: [], title: 'Bad chapters', prefix: null, chapters: [], createdAt: T0 },
    { id: 'module-keyed', tenantId: 'akademia', courseIds: [], title: 'Course ids as keys', prefix: null, chapters: [], createdAt: T1 },
    { id: 'module-scalar', tenantId: 'akademia', courseIds: [], title: 'Course id as text', prefix: null, chapters: [], createdAt: T1 },
    { id: 'module-z-early', tenantId: 'akademia', courseIds: ['course-b'], title: 'Whole seconds', prefix: null, chapters: [], createdAt: '2026-11-01T00:00:00Z' },
    { id: 'module-a-late', tenantId: 'akademia', courseIds: ['course-b'], title: 'Half a second', prefix: null, chapters: [], createdAt: '2026-11-01T00:00:00.5Z' },
    ...[1, 2, 3].map((index) => ({ id: `module-wide-${String(index)}`, tenantId: 'studio', courseIds: [], title: WIDE_TITLE, prefix: null, chapters: [], createdAt: `2026-10-0${String(index)}T00:00:00.000Z` })),
  ]);
  await db.execute(`update course_modules set chapters = '${JSON.stringify([{ id: 'chapter-bad', name: SENTINEL, contents: SENTINEL }])}'::jsonb where tenant_id = 'akademia' and id = 'module-bad'`);
  await db.execute(`update course_modules set course_ids = '{"course-a": true}'::jsonb where tenant_id = 'akademia' and id = 'module-keyed'`);
  await db.execute(`update course_modules set course_ids = '"course-a"'::jsonb where tenant_id = 'akademia' and id = 'module-scalar'`);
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
    { id: 'lesson-extra', tenantId: 'acme', name: 'Extra lesson', isPreview: false, contents: [], createdAt: T0 },
    { id: 'lesson-unplaced', tenantId: 'acme', name: 'Unplaced lesson', isPreview: true, contents: [], createdAt: T1 },
    { id: 'lesson-studio', tenantId: 'studio', name: 'Studio lesson', contents: [], createdAt: T0 },
    { id: 'lesson-paid', tenantId: 'studio', name: 'Studio paid lesson', contents: [], createdAt: T0 },
    { id: 'lesson-big', tenantId: 'studio', name: 'b'.repeat(1_100_000), contents: [], createdAt: '2026-10-01T00:00:00.000Z' },
    { id: 'lesson-broken', tenantId: 'studio', name: 'Broken blocks', contents: [], createdAt: '2026-10-02T00:00:00.000Z' },
    { id: 'lesson-undated', tenantId: 'studio', name: 'Undated lesson', contents: [], createdAt: UNDATED },
    { id: 'lesson-1', tenantId: 'akademia', name: 'First', contents: [{ type: 'html', html: '<p>1</p>' }], createdAt: T0 },
    { id: 'lesson-2', tenantId: 'akademia', name: 'Second', contents: [], createdAt: T0 },
    { id: 'lesson-3', tenantId: 'akademia', name: 'Scalar blocks', contents: [], createdAt: T1 },
    { id: 'lesson-4', tenantId: 'akademia', name: 'Unknown block', contents: [], createdAt: T2 },
  ]);
  await db.execute(`update course_lessons set contents = '"not a list"'::jsonb where tenant_id = 'akademia' and id = 'lesson-3'`);
  await db.execute(`update course_lessons set contents = '${JSON.stringify([{ type: 'html', html: '<p>4</p>' }, { type: SENTINEL }])}'::jsonb where tenant_id = 'akademia' and id = 'lesson-4'`);
  await db.execute(`update course_lessons set contents = '${JSON.stringify([{ type: SENTINEL }])}'::jsonb where tenant_id = 'studio' and id = 'lesson-broken'`);
  await db.insert(lessonAttachments).values([
    { id: 'attachment-ready', tenantId: 'acme', lessonId: 'lesson-paid', fileName: 'worksheet-name.pdf', contentType: 'application/pdf', sizeBytes: 4321, storageKey: 'lesson-attachments/acme/worksheet-storage-key.pdf', status: 'ready', createdAt: T0 },
    { id: 'attachment-pending', tenantId: 'acme', lessonId: 'lesson-paid', fileName: 'pending-name.pdf', contentType: 'application/pdf', sizeBytes: 99, storageKey: 'lesson-attachments/acme/pending-storage-key.pdf', status: 'pending', createdAt: T0 },
  ]);
  await db.insert(products).values({
    id: 'product-bundle', tenantId: 'acme', type: 'course', slug: 'course-bundle', title: 'Bundle title', description: 'Bundle description',
    priceCents: 4917, currency: 'pln', published: true, accessItems: [{ level: 'course', courseId: 'course-paid' }], createdAt: T0,
  });
  await db.insert(productPrices).values({ id: 'price-bundle', tenantId: 'acme', productId: 'product-bundle', kind: 'one_time', amountCents: 4917, currency: 'pln', createdAt: T0 });
  await db.insert(tenantApiKeys).values({ id: 'legacy-key', tenantId: 'acme', name: 'Legacy', keyHash: deps.apiKeyCrypto.hash('legacy-key-secret'), scopes: null, createdAt: T0, expiresAt: null, revokedAt: null });
  await createKey('direct', ['shop:courses:read'], 'direct');
  await createKey('propose', ['shop:catalog:read', 'shop:catalog:write', 'shop:courses:read'], 'propose');
  await createKey('without-scope-direct', ['shop:catalog:read', 'shop:orders:read', 'shop:settings:read'], 'direct');
  await createKey('without-scope-propose', ['shop:catalog:read', 'shop:catalog:write'], 'propose');
  await createKey('course-writer', ['shop:courses:read', 'shop:courses:write'], 'propose');
  await createKey('other-course-writer', ['shop:courses:read', 'shop:courses:write'], 'propose');
  await createKey('studio', ['shop:courses:read'], 'direct', 'studio');
  await createKey('akademia', ['shop:courses:read'], 'direct', 'akademia');
}, 120_000);

afterAll(async () => {
  await database?.close();
  await provider.shutdown();
});

describe('course structure routes for a shop management key', () => {
  it.each(['direct', 'propose'])('answer a %s-mode key with the scope on all five routes', async (key) => {
    for (const route of ALL_ROUTES) expect((await keyed(key, routeFor(route))).status, route.path).toBe(200);
  });

  it('answer a course with exactly its listed fields and no description, private and archived included', async () => {
    const list = await dataOf(await keyed('direct', SHOP_COURSE_ROUTES.listCourses.path), shopCourseContracts.listCourses.output);
    expect(list.nextCursor).toBeNull();
    expect(list.courses.map((course) => course.id)).toEqual(['course-paid', 'course-private']);
    const listed = list.courses.find((course) => course.id === 'course-private');
    const detail = await dataOf(await keyed('propose', pathOf(SHOP_COURSE_ROUTES.getCourse)), shopCourseContracts.getCourse.output);
    for (const course of [listed, detail.course]) {
      expect(Object.keys(course ?? {}).sort()).toEqual(['archived', 'createdAt', 'id', 'moduleIds', 'name', 'publiclyVisible']);
      expect(course).toEqual({
        id: 'course-private', name: 'Private course', publiclyVisible: false, archived: true,
        createdAt: T0, moduleIds: ['module-attached', 'module-crossing'],
      });
    }
    const raw = await (await keyed('direct', SHOP_COURSE_ROUTES.listCourses.path)).text();
    for (const secret of ['Not published', 'docs.example.test', 'For buyers', 'module-studio', 'Studio private course']) expect(raw, secret).not.toContain(secret);
  });

  it('answer modules with exactly their listed fields, keeping only the course and lesson ids of the workspace', async () => {
    const page = await dataOf(await keyed('direct', SHOP_COURSE_ROUTES.listModules.path), shopCourseContracts.listModules.output);
    for (const module of page.modules) expect(Object.keys(module).sort()).toEqual(['chapters', 'courseIds', 'createdAt', 'id', 'name', 'prefix', 'title']);
    expect(page.modules).toEqual([
      { id: 'module-attached', title: 'Basics', prefix: 'Part 1', name: 'Part 1 - Basics', courseIds: ['course-private'], chapters: [{ id: 'chapter-1', name: 'Start', lessonIds: ['lesson-paid'] }], createdAt: T0 },
      { id: 'module-crossing', title: 'Crossing', prefix: null, name: 'Crossing', courseIds: ['course-private'], chapters: [{ id: 'chapter-x', name: 'Mixed', lessonIds: ['lesson-unplaced'] }], createdAt: T0 },
      { id: 'module-paid', title: 'Paid part', prefix: null, name: 'Paid part', courseIds: ['course-paid'], chapters: [{ id: 'chapter-paid', name: 'Paid', lessonIds: ['lesson-paid'] }], createdAt: T0 },
      { id: 'module-unattached', title: 'Loose', prefix: null, name: 'Loose', courseIds: [], chapters: [], createdAt: T1 },
    ]);
    expect(Object.keys(page.modules[0]?.chapters[0] ?? {}).sort()).toEqual(['id', 'lessonIds', 'name']);
    const studio = await dataOf(await keyed('studio', pathOf(SHOP_COURSE_ROUTES.getCourse), 'studio'), shopCourseContracts.getCourse.output);
    expect(studio.course).toMatchObject({ name: 'Studio private course', moduleIds: ['module-studio'] });
  });

  it('answer a lesson of a course a paid product grants, and an unplaced lesson, with block types and the ready attachment count only', async () => {
    const listed = await keyed('direct', SHOP_COURSE_ROUTES.listLessons.path);
    const raw = await listed.clone().text();
    const page = await dataOf(listed, shopCourseContracts.listLessons.output);
    const detailResponse = await keyed('propose', pathOf(SHOP_COURSE_ROUTES.getLesson, 'lesson-paid'));
    const detailRaw = await detailResponse.clone().text();
    const detail = await dataOf(detailResponse, shopCourseContracts.getLesson.output);
    expect(page.lessons.map((lesson) => lesson.id)).toEqual(['lesson-extra', 'lesson-paid', 'lesson-unplaced']);
    for (const lesson of [page.lessons[1], detail.lesson]) {
      expect(Object.keys(lesson ?? {}).sort()).toEqual(['attachmentCount', 'blocks', 'createdAt', 'durationMinutes', 'id', 'isPreview', 'name']);
      expect(lesson).toEqual({
        id: 'lesson-paid', name: 'Paid lesson', isPreview: false, durationMinutes: 15, createdAt: T0,
        blocks: ['video', 'pdf', 'embed', 'html'], attachmentCount: 1,
      });
    }
    expect(page.lessons[2]).toEqual({ id: 'lesson-unplaced', name: 'Unplaced lesson', isPreview: true, durationMinutes: null, createdAt: T1, blocks: [], attachmentCount: 0 });
    for (const body of [raw, detailRaw]) {
      for (const secret of ['secret-key', 'stream-video-id', 'stream-library-id', 'stream-collection-id', 'pdf-signature', 'playback-token', 'Paid lesson body', 'worksheet', 'pending', '4321', 'legacy-', 'cdn.example.test', 'acme.example.test', 'product-bundle', 'Bundle', 'price-bundle', '4917', 'pln']) {
        expect(body, secret).not.toContain(secret);
      }
    }
  });

  it('answer an id of another workspace and a missing id with the same complete 404 envelope', async () => {
    for (const [route, foreign, message] of [
      [SHOP_COURSE_ROUTES.getCourse, 'course-studio', 'Course not found'],
      [SHOP_COURSE_ROUTES.getLesson, 'lesson-studio', 'Lesson not found'],
    ] as const) {
      const foreignResponse = await keyed('direct', pathOf(route, foreign));
      const missingResponse = await keyed('direct', pathOf(route, `${foreign}-missing`));
      expect([foreignResponse.status, missingResponse.status]).toEqual([404, 404]);
      const foreignText = await foreignResponse.text();
      expect(foreignText).toBe(await missingResponse.text());
      expect(JSON.parse(foreignText)).toEqual({ ok: false, error: { code: 'not_found', message } });
    }
    const studioList = await dataOf(await keyed('studio', `${SHOP_COURSE_ROUTES.listCourses.path}?limit=2`, 'studio'), shopCourseContracts.listCourses.output);
    expect(studioList.courses.map((course) => course.id)).toEqual(['course-private', 'course-studio']);
  });

  it('answer 400 to a detail id that is too long or holds NUL', async () => {
    for (const route of [SHOP_COURSE_ROUTES.getCourse, SHOP_COURSE_ROUTES.getLesson]) {
      for (const id of ['i'.repeat(201), 'lesson\u00001']) {
        const response = await keyed('direct', pathOf(route, id));
        expect(response.status, `${route.path} ${String(id.length)}`).toBe(400);
        expect((await errorOf(response)).code).toBe('validation');
      }
    }
  });

  it.each(LISTS)('walk $route.path one row at a time through tied creation times in id order', async ({ route, ids }) => {
    const all = ids(await dataOf(await keyed('direct', route.path), z.unknown()));
    const { seen } = await walk('direct', route.path, 'acme', ids);
    expect(seen).toEqual(all);
    expect(seen.length).toBeGreaterThan(1);
  });

  it('order and continue by the creation instant whatever its stored spelling, with cursors of one length', async () => {
    const { seen, cursors } = await walk('akademia', SHOP_COURSE_ROUTES.listCourses.path, 'akademia', LISTS[0].ids);
    expect(seen).toEqual(['course-0', 'course-a', 'course-b', 'course-c', 'course-d', 'course-e']);
    expect(new Set(cursors.map((cursor) => cursor.length)).size).toBe(1);
  });

  it('continue after a row stored with a nine-digit fraction with the cursor answered for that row', async () => {
    const path = SHOP_COURSE_ROUTES.listCourses.path;
    const upTo = await dataOf(await keyed('akademia', `${path}?limit=5`, 'akademia'), shopCourseContracts.listCourses.output);
    expect(upTo.courses.map((course) => course.id).at(-1)).toBe('course-d');
    expect(upTo.courses.at(-1)?.createdAt).toBe('2026-11-01T00:00:01.123456789Z');
    if (upTo.nextCursor === null) throw new Error('expected a cursor for the nine-digit fraction row');
    const next = await dataOf(await keyed('akademia', `${path}?limit=5&cursor=${upTo.nextCursor}`, 'akademia'), shopCourseContracts.listCourses.output);
    expect(next).toEqual({ courses: [expect.objectContaining({ id: 'course-e' })], nextCursor: null });
  });

  it('order the modules of a course missing from its stored order by creation instant, not by the stored spelling', async () => {
    const answer = await dataOf(await keyed('akademia', pathOf(SHOP_COURSE_ROUTES.getCourse, 'course-b'), 'akademia'), shopCourseContracts.getCourse.output);
    expect(answer.course.moduleIds).toEqual(['module-z-early', 'module-a-late']);
  });

  it('attach no module whose stored course ids are an object keyed by the course id or a single text value', async () => {
    const answer = await dataOf(await keyed('akademia', pathOf(SHOP_COURSE_ROUTES.getCourse, 'course-a'), 'akademia'), shopCourseContracts.getCourse.output);
    expect(answer.course.moduleIds).toEqual([]);
    const listed = await dataOf(await keyed('akademia', `${SHOP_COURSE_ROUTES.listCourses.path}?limit=2`, 'akademia'), shopCourseContracts.listCourses.output);
    expect(listed.courses).toEqual([expect.objectContaining({ id: 'course-0', moduleIds: [] }), expect.objectContaining({ id: 'course-a', moduleIds: [] })]);
  });

  it('keep the complete encoded answer within 1 MiB, counting bytes of multibyte text near the bound', async () => {
    const response = await keyed('studio', `${SHOP_COURSE_ROUTES.listModules.path}?limit=10`, 'studio');
    expect(response.status).toBe(200);
    const bytes = new Uint8Array(await response.clone().arrayBuffer()).length;
    const page = await dataOf(response, shopCourseContracts.listModules.output);
    expect(page.modules.map((module) => module.id)).toEqual(['module-wide-1', 'module-wide-2']);
    expect(bytes).toBeLessThanOrEqual(MIB);
    expect(bytes).toBeGreaterThan(MIB - 10_000);
    expect(JSON.stringify(page).length).toBeLessThan(MIB / 2);
    if (page.nextCursor === null) throw new Error('expected a next page');
    const rest = await dataOf(await keyed('studio', `${SHOP_COURSE_ROUTES.listModules.path}?limit=10&cursor=${page.nextCursor}`, 'studio'), shopCourseContracts.listModules.output);
    expect(rest.modules.map((module) => module.id)).toEqual(['module-wide-3', 'module-studio']);
  });

  it('answer an oversized first row alone although an unreadable row follows it on a wider page', async () => {
    const path = SHOP_COURSE_ROUTES.listLessons.path;
    const response = await keyed('studio', `${path}?limit=10`, 'studio');
    const page = await dataOf(response, shopCourseContracts.listLessons.output);
    expect(page.lessons.map((lesson) => lesson.id)).toEqual(['lesson-big']);
    if (page.nextCursor === null) throw new Error('expected a next page');
    const next = await keyed('studio', `${path}?limit=10&cursor=${page.nextCursor}`, 'studio');
    expect(next.status).toBe(500);
    expect(await next.json()).toEqual({ ok: false, error: { code: 'internal', message: 'The stored lesson lesson-broken does not fit the course structure answer' } });
  });

  it('answer a row whose stored creation time is not a timestamp with the fixed error, in a list and in both details, keeping that value out of the answer and the telemetry', async () => {
    exporter.reset();
    const first = await dataOf(await keyed('studio', `${SHOP_COURSE_ROUTES.listCourses.path}?limit=2`, 'studio'), shopCourseContracts.listCourses.output);
    expect(first.courses.map((course) => course.id)).toEqual(['course-private', 'course-studio']);
    if (first.nextCursor === null) throw new Error('expected the undated course to sort after the others');
    const responses = [
      await keyed('studio', `${SHOP_COURSE_ROUTES.listCourses.path}?limit=2&cursor=${first.nextCursor}`, 'studio'),
      await keyed('studio', pathOf(SHOP_COURSE_ROUTES.getCourse, 'course-undated'), 'studio'),
      await keyed('studio', pathOf(SHOP_COURSE_ROUTES.getLesson, 'lesson-undated'), 'studio'),
    ];
    const texts = await Promise.all(responses.map(async (response) => {
      expect(response.status).toBe(500);
      return response.text();
    }));
    expect(texts.map((text) => JSON.parse(text))).toEqual([
      { ok: false, error: { code: 'internal', message: 'The stored course course-undated does not fit the course structure answer' } },
      { ok: false, error: { code: 'internal', message: 'The stored course course-undated does not fit the course structure answer' } },
      { ok: false, error: { code: 'internal', message: 'The stored lesson lesson-undated does not fit the course structure answer' } },
    ]);
    const telemetry = await recordedTelemetry();
    expect(telemetry).toContain('"app.error.code":"internal"');
    for (const recorded of [...texts, telemetry]) expect(recorded).not.toContain(UNDATED);
  });

  it.each(LISTS)('refuse on $route.path a malformed cursor, a cursor of another list, a cursor of another workspace and bad queries with 400', async ({ route }) => {
    const others = await Promise.all(LISTS.filter((other) => other.route !== route).map((other) => firstCursor('direct', other.route.path)));
    const own = await firstCursor('direct', route.path);
    for (const query of ['cursor=%E2%80%AE', 'cursor=e30', ...others.map((cursor) => `cursor=${cursor}`), 'limit=0', 'limit=101', 'archived=true']) {
      const response = await keyed('direct', `${route.path}?${query}`);
      expect(response.status, query).toBe(400);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    const foreign = await keyed('studio', `${route.path}?cursor=${own}`, 'studio');
    expect(foreign.status).toBe(400);
    expect(await foreign.json()).toEqual({ ok: false, error: expect.objectContaining({ code: 'validation' }) });
  });

  it('answer a full page although the lesson right after it cannot be shown, and fail only the page that holds it', async () => {
    const first = await dataOf(await keyed('akademia', `${SHOP_COURSE_ROUTES.listLessons.path}?limit=2`, 'akademia'), shopCourseContracts.listLessons.output);
    expect(first.lessons.map((lesson) => lesson.id)).toEqual(['lesson-1', 'lesson-2']);
    if (first.nextCursor === null) throw new Error('expected a next page');
    const next = await keyed('akademia', `${SHOP_COURSE_ROUTES.listLessons.path}?limit=2&cursor=${first.nextCursor}`, 'akademia');
    expect(next.status).toBe(500);
    expect(await next.json()).toEqual({ ok: false, error: { code: 'internal', message: 'The stored lesson lesson-3 does not fit the course structure answer' } });
  });

  it('answer a stored row the projection cannot hold with a fixed server error that keeps its stored value out of the answer and the telemetry', async () => {
    exporter.reset();
    const lesson = await keyed('akademia', pathOf(SHOP_COURSE_ROUTES.getLesson, 'lesson-4'), 'akademia');
    const modules = await keyed('akademia', SHOP_COURSE_ROUTES.listModules.path, 'akademia');
    expect([lesson.status, modules.status]).toEqual([500, 500]);
    const lessonText = await lesson.text();
    const modulesText = await modules.text();
    expect(JSON.parse(lessonText)).toEqual({ ok: false, error: { code: 'internal', message: 'The stored lesson lesson-4 does not fit the course structure answer' } });
    expect(JSON.parse(modulesText)).toEqual({ ok: false, error: { code: 'internal', message: 'The stored module module-bad does not fit the course structure answer' } });
    const telemetry = await recordedTelemetry();
    expect(telemetry).toContain('"http.route":"/api/m2m/shop/lessons/:id"');
    expect(telemetry).toContain('"app.error.code":"internal"');
    for (const recorded of [lessonText, modulesText, telemetry]) expect(recorded).not.toContain(SENTINEL);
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

describe('course write routes for a shop management key', () => {
  const liveCourses = async () => (await database.db.select().from(courses)).map((row) => `${row.tenantId}/${row.id}/${row.name}`).sort();

  it('store a new course as a proposal for a propose-mode key with the write scope, and change nothing live', async () => {
    const before = await liveCourses();
    const response = await posted('course-writer', SHOP_COURSE_ROUTES.createCourse.path, { name: 'Proposed course' });
    expect(response.status).toBe(202);
    const { proposal } = proposedSchema.parse(await response.json()).data;
    expect(proposal).toMatchObject({ operation: 'course.create', status: 'pending', target: { kind: 'course', id: null }, input: { name: 'Proposed course' } });
    expect(await liveCourses()).toEqual(before);
  });

  const keyEventIds = async () => new Set((await database.db.select({ id: shopManagementKeyEvents.id }).from(shopManagementKeyEvents)).map((row) => row.id));

  const keyEventsAfter = async (earlier: ReadonlySet<string>) =>
    (await database.db.select().from(shopManagementKeyEvents)).filter((row) => !earlier.has(row.id));

  it('take the course of a rename from the path, an archived course included, and record it in the key history', async () => {
    const history = await keyEventIds();
    const response = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.renameCourse), { name: 'Renamed private course' });
    expect(response.status).toBe(202);
    const { proposal } = proposedSchema.parse(await response.json()).data;
    expect(proposal).toMatchObject({ operation: 'course.update', target: { kind: 'course', id: 'course-private' }, input: { id: 'course-private', name: 'Renamed private course' } });
    const stored = (await database.db.select().from(changeProposals)).find((row) => row.id === proposal.id);
    expect(stored?.effect).toEqual({
      name: { before: 'Private course', after: 'Renamed private course' },
      publiclyVisible: { before: false, after: false },
      archived: { before: true, after: true },
    });
    const recorded = await keyEventsAfter(history);
    expect(recorded.map(({ kind, method, route, resourceId }) => ({ kind, method, route, resourceId })))
      .toEqual([{ kind: 'request', method: 'POST', route: SHOP_COURSE_ROUTES.renameCourse.path, resourceId: 'course-private' }]);
  });

  it('record no resource id for a new course, also when a refused body names an id', async () => {
    const before = await keyEventIds();
    const response = await posted('course-writer', SHOP_COURSE_ROUTES.createCourse.path, { id: 'course-paid', name: 'Proposed' });
    expect(response.status).toBe(400);
    const recorded = (await keyEventsAfter(before)).filter((row) => row.route === SHOP_COURSE_ROUTES.createCourse.path);
    expect(recorded.map(({ method, resourceId }) => ({ method, resourceId }))).toEqual([{ method: 'POST', resourceId: null }]);
  });

  it('publish the same strict name rule for the rename body as for a new course', () => {
    for (const name of ['Renamed\ncourse', 'Renamed\u0007', ' ', 'Renamed\u202e']) {
      expect(shopCourseContracts.renameCourse.input.safeParse({ name }).success, JSON.stringify(name)).toBe(false);
      expect(shopCourseContracts.createCourse.input.safeParse({ name }).success, JSON.stringify(name)).toBe(false);
    }
    expect(shopCourseContracts.renameCourse.input.safeParse({ name: '  Renamed  ' })).toEqual({ success: true, data: { name: 'Renamed' } });
  });

  it('refuse an owner session, a session cookie and an API key of another kind on every write route', async () => {
    for (const route of WRITE_ROUTES) {
      for (const headers of [
        { authorization: 'Bearer owner-session-token' },
        { cookie: 'better-auth.session_token=owner-session' },
        { 'x-api-key': 'legacy-key-secret' },
      ]) {
        const count = (await database.db.select().from(changeProposals)).length;
        const response = await postedWith(routeFor(route), { name: 'Proposed' }, headers);
        expect(response.status, `${route.path} ${Object.keys(headers).join(',')}`).toBe(401);
        expect((await database.db.select().from(changeProposals)).length).toBe(count);
      }
    }
  });

  it('answer a course of another workspace and a missing course with the read route\'s 404', async () => {
    for (const id of ['course-studio', 'course-missing']) {
      const response = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.renameCourse, id), { name: 'Taken over' });
      expect(response.status, id).toBe(404);
      expect(await errorOf(response)).toEqual({ code: 'not_found', message: 'Course not found' });
    }
  });

  it.each([
    ['a field besides the name', SHOP_COURSE_ROUTES.createCourse.path, { name: 'Proposed', publiclyVisible: true }],
    ['an id in the rename body', pathOf(SHOP_COURSE_ROUTES.renameCourse), { id: 'course-paid', name: 'Proposed' }],
    ['a name on two lines', SHOP_COURSE_ROUTES.createCourse.path, { name: 'Proposed\ncourse' }],
    ['an unchanged name', pathOf(SHOP_COURSE_ROUTES.renameCourse, 'course-paid'), { name: 'Paid course' }],
    ['a rename on two lines', pathOf(SHOP_COURSE_ROUTES.renameCourse, 'course-paid'), { name: 'Paid\ncourse' }],
    ['a rename with a control character', pathOf(SHOP_COURSE_ROUTES.renameCourse, 'course-paid'), { name: 'Paid\u0007course' }],
    ['a course id holding NUL', pathOf(SHOP_COURSE_ROUTES.renameCourse, 'course\u0000paid'), { name: 'Proposed' }],
    ['a course id over the length bound', pathOf(SHOP_COURSE_ROUTES.renameCourse, 'c'.repeat(201)), { name: 'Proposed' }],
  ])('answer 400 to %s and store nothing', async (_label, path, body) => {
    const count = (await database.db.select().from(changeProposals)).length;
    const response = await posted('course-writer', path, body);
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('validation');
    expect((await database.db.select().from(changeProposals)).length).toBe(count);
  });

  it('refuse a key without the write scope, in either mode, with 403', async () => {
    for (const key of ['direct', 'propose']) {
      for (const path of WRITE_ROUTES.map(routeFor)) {
        const response = await posted(key, path, { name: 'Proposed' });
        expect(response.status, `${key} ${path}`).toBe(403);
        expect(await errorOf(response)).toEqual({ code: 'forbidden', message: 'shop:courses:write is not permitted' });
      }
    }
  });

  const receiptKeys = ['appliedResourceId', 'createdAt', 'decisionNote', 'expiresAt', 'failureCode', 'groupId', 'id', 'input', 'operation', 'status', 'target'];

  it('store a visibility and sales address change of a course from the path and the body, answering the key only its own receipt', async () => {
    const history = await keyEventIds();
    const response = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.updateCourse, 'course-paid'), { publiclyVisible: false, salesUrl: 'https://acme.example.test/paid' });
    expect(response.status).toBe(202);
    const { proposal } = proposedSchema.parse(await response.json()).data;
    expect(Object.keys(proposal).sort()).toEqual(receiptKeys);
    expect(proposal).toMatchObject({
      operation: 'course.update', status: 'pending', target: { kind: 'course', id: 'course-paid' },
      input: { id: 'course-paid', publiclyVisible: false, salesUrl: 'https://acme.example.test/paid' }, decisionNote: null, failureCode: null,
    });
    const stored = (await database.db.select().from(changeProposals)).find((row) => row.id === proposal.id);
    expect(stored?.effect).toMatchObject({
      publiclyVisible: { before: true, after: false },
      salesUrl: { before: null, after: 'https://acme.example.test/paid' },
      placedModuleIds: { before: ['module-paid'], after: ['module-paid'] },
    });
    expect((await keyEventsAfter(history)).map(({ route, resourceId }) => ({ route, resourceId })))
      .toEqual([{ route: SHOP_COURSE_ROUTES.updateCourse.path, resourceId: 'course-paid' }]);
  });

  it('store a description of the course in the path with the key\'s own receipt, naming neither the stored description nor a kept fact', async () => {
    const response = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.updateCourse, 'course-paid'), { description: 'For buyers\nand gift givers' });
    expect(response.status).toBe(202);
    const accepted: unknown = await response.json();
    const raw = z.object({ data: z.object({ proposal: z.record(z.unknown()) }) }).parse(accepted).data;
    expect(Object.keys(raw.proposal).sort()).toEqual(receiptKeys);
    expect(raw.proposal).toMatchObject({ operation: 'course.update', target: { kind: 'course', id: 'course-paid' }, input: { id: 'course-paid', description: 'For buyers\nand gift givers' } });
    expect(JSON.stringify(accepted)).not.toMatch(/"For buyers"|publiclyVisible|archived/u);
    const stored = (await database.db.select().from(changeProposals)).find((row) => row.id === raw.proposal['id']);
    expect(stored?.effect).toEqual({
      description: { before: 'For buyers', after: 'For buyers\nand gift givers' },
      publiclyVisible: { before: true, after: true },
      archived: { before: false, after: false },
    });
  });

  it('store a restore of an archived course, and refuse an archive while a product names the course without naming the product', async () => {
    const restored = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.restoreCourse, 'course-private'), {});
    expect(restored.status).toBe(202);
    expect(proposedSchema.parse(await restored.json()).data.proposal).toMatchObject({ operation: 'course.restore', target: { kind: 'course', id: 'course-private' }, input: { courseId: 'course-private' } });
    const count = (await database.db.select().from(changeProposals)).length;
    const refused = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.archiveCourse, 'course-paid'), {});
    expect(refused.status).toBe(400);
    const body: unknown = await refused.json();
    expect(body).toEqual({ ok: false, error: { code: 'validation', message: 'A product\'s access list names this course, so it cannot be archived until no product names it' } });
    expect(JSON.stringify(body)).not.toMatch(/Bundle|product-bundle/u);
    expect((await database.db.select().from(changeProposals)).length).toBe(count);
  });

  it.each([
    ['a description beside a name', SHOP_COURSE_ROUTES.updateCourse, { description: 'New', name: 'Paid, renamed' }],
    ['a description beside a visibility change', SHOP_COURSE_ROUTES.updateCourse, { description: 'New', publiclyVisible: false }],
    ['a description equal to the stored one', SHOP_COURSE_ROUTES.updateCourse, { description: 'For buyers' }],
    ['a description with a tab', SHOP_COURSE_ROUTES.updateCourse, { description: 'For\tbuyers' }],
    ['a description over 5,000 characters', SHOP_COURSE_ROUTES.updateCourse, { description: 'a'.repeat(5_001) }],
    ['a description on the rename route', SHOP_COURSE_ROUTES.renameCourse, { description: 'New' }],
    ['an empty update', SHOP_COURSE_ROUTES.updateCourse, {}],
    ['an http sales address', SHOP_COURSE_ROUTES.updateCourse, { salesUrl: 'http://acme.example.test/' }],
    ['a sales address without slashes after the scheme', SHOP_COURSE_ROUTES.updateCourse, { salesUrl: 'https:acme.example.test' }],
    ['a sales address with a backslash before the at sign', SHOP_COURSE_ROUTES.updateCourse, { salesUrl: 'https://checkout.example.test\\@other.example.test/buy' }],
    ['a sales address with credentials', SHOP_COURSE_ROUTES.updateCourse, { salesUrl: 'https://agent:secret@acme.example.test/' }],
    ['a sales address with a percent sign in the host', SHOP_COURSE_ROUTES.updateCourse, { salesUrl: 'https://%65vil.example.test/' }],
    ['a sales address with an unpaired surrogate', SHOP_COURSE_ROUTES.updateCourse, { salesUrl: 'https://acme.example.test/\uD800' }],
    ['a sales address over 2,000 characters', SHOP_COURSE_ROUTES.updateCourse, { salesUrl: `https://acme.example.test/${'a'.repeat(1_975)}` }],
    ['a cover with a visibility change', SHOP_COURSE_ROUTES.updateCourse, { publiclyVisible: true, imageUrl: 'https://acme.example.test/cover.png' }],
    ['a cover with a sales address', SHOP_COURSE_ROUTES.updateCourse, { salesUrl: 'https://acme.example.test/buy', imageUrl: '/cover.png' }],
    ['a visibility change on the rename route', SHOP_COURSE_ROUTES.renameCourse, { name: 'Renamed', publiclyVisible: true }],
    ['a sales address on the rename route', SHOP_COURSE_ROUTES.renameCourse, { name: 'Renamed', salesUrl: 'https://acme.example.test/buy' }],
    ['a body field on an archive', SHOP_COURSE_ROUTES.archiveCourse, { courseId: 'course-paid' }],
    ['a body field on a restore', SHOP_COURSE_ROUTES.restoreCourse, { archived: false }],
  ])('answer 400 to %s and store nothing', async (_label, route, body) => {
    const count = (await database.db.select().from(changeProposals)).length;
    const response = await posted('course-writer', pathOf(route, 'course-paid'), body);
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('validation');
    expect((await database.db.select().from(changeProposals)).length).toBe(count);
  });

  it.each([
    ['constructor', { description: 'New', constructor: 'x' }],
    ['toString', { description: 'New', toString: 'x' }],
    ['__proto__', JSON.parse('{"description": "New", "__proto__": "x"}')],
  ])('answer 400 naming the description-alone rule to a description beside %s, and store nothing', async (field, body) => {
    expect(JSON.stringify(body)).toContain(`"${field}":"x"`);
    const count = (await database.db.select().from(changeProposals)).length;
    const response = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.updateCourse, 'course-paid'), body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: 'validation', message: 'Invalid course update', details: { formErrors: ['Send the description as its own item'], fieldErrors: {} } },
    });
    expect((await database.db.select().from(changeProposals)).length).toBe(count);
  });

  it('answer 400 naming the description-alone rule on the id field to a description beside an id in the body, and store nothing', async () => {
    const count = (await database.db.select().from(changeProposals)).length;
    const response = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.updateCourse, 'course-paid'), { description: 'New', id: 'course-paid' });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: 'validation', message: 'Invalid course update', details: { formErrors: [], fieldErrors: { id: ['Send the description as its own item'] } } },
    });
    expect((await database.db.select().from(changeProposals)).length).toBe(count);
  });

  it('answer a course of another workspace with the read route\'s 404 on the reach routes', async () => {
    for (const route of [SHOP_COURSE_ROUTES.updateCourse, SHOP_COURSE_ROUTES.archiveCourse, SHOP_COURSE_ROUTES.restoreCourse]) {
      const response = await posted('course-writer', pathOf(route, 'course-studio'), route === SHOP_COURSE_ROUTES.updateCourse ? { publiclyVisible: true } : {});
      expect(response.status, route.path).toBe(404);
      expect(await errorOf(response)).toEqual({ code: 'not_found', message: 'Course not found' });
    }
  });

  it('answer a course-only key in a group with its own receipt and the exact refusals of a second reach item and of a later rename, naming no kept fact', async () => {
    const created = await posted('course-writer', SHOP_PROPOSAL_ROUTES.createGroup.path, { title: 'Course reach' });
    expect(created.status).toBe(201);
    const group = z.object({ ok: z.literal(true), data: shopProposalContracts.createGroup.output }).parse(await created.json()).data.group;
    const header = { 'x-proposal-group': group.id };
    const first = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.updateCourse, 'course-paid'), { publiclyVisible: false }, header);
    expect(first.status).toBe(202);
    const accepted: unknown = await first.json();
    const { proposal } = proposedSchema.parse(accepted).data;
    const raw = z.object({ data: z.object({ proposal: z.record(z.unknown()), group: z.object({ items: z.array(z.record(z.unknown())) }).passthrough() }) }).parse(accepted).data;
    expect(Object.keys(raw.proposal).sort()).toEqual(receiptKeys);
    expect(raw.group.items.map((item) => Object.keys(item).sort())).toEqual([receiptKeys]);
    expect(JSON.stringify(accepted)).not.toMatch(/module-paid|previewLessonIds|placedModuleIds|previewsOpenElsewhere/u);
    const count = (await database.db.select().from(changeProposals)).length;

    const again = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.updateCourse, 'course-paid'), { salesUrl: null }, header);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ ok: false, error: {
      code: 'conflict',
      message: 'A group changes who can see a course at most once; put every change of this course into one item; nothing was stored',
      details: { changeProposalGroupItem: proposal.id },
    } });
    const renamed = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.renameCourse, 'course-paid'), { name: 'Paid, renamed' }, header);
    expect(renamed.status).toBe(409);
    expect(await renamed.json()).toEqual({ ok: false, error: {
      code: 'conflict',
      message: 'An earlier item of this group changes who can see this course; put the new name into that item; nothing was stored',
      details: { changeProposalGroupItem: proposal.id },
    } });
    expect((await database.db.select().from(changeProposals)).length).toBe(count);
    const status = await keyed('course-writer', SHOP_PROPOSAL_ROUTES.getGroup.path.replace(':id', group.id));
    expect(status.status).toBe(200);
    expect(JSON.stringify(await status.json())).not.toMatch(/module-paid|previewLessonIds|placedModuleIds|previewsOpenElsewhere/u);
  });

  const generatedSchema = z.object({ id: z.string(), createdAt: z.string(), expiresAt: z.string() });

  const generatedProposalSchema = z.object({ ok: z.literal(true), data: z.object({ proposal: generatedSchema }) });

  const generatedGroupOf = generatedSchema.extend({ items: z.array(generatedSchema) });

  const generatedGroupSchema = z.object({ ok: z.literal(true), data: z.object({ group: generatedGroupOf }) });

  const generatedGroupedSchema = z.object({ ok: z.literal(true), data: z.object({ proposal: generatedSchema, group: generatedGroupOf }) });

  type Generated = z.output<typeof generatedSchema>;

  type Submitted = Pick<ChangeProposalKeyReceipt, 'operation' | 'target' | 'input' | 'groupId'>;

  type Outcome = Pick<ChangeProposalKeyReceipt, 'status' | 'decisionNote' | 'appliedResourceId' | 'failureCode'>;

  const PENDING: Outcome = { status: 'pending', decisionNote: null, appliedResourceId: null, failureCode: null };

  const expectedReceipt = (generated: Generated, submitted: Submitted, outcome: Outcome): ChangeProposalKeyReceipt => ({
    id: generated.id,
    status: outcome.status,
    operation: submitted.operation,
    target: submitted.target,
    groupId: submitted.groupId,
    createdAt: generated.createdAt,
    expiresAt: generated.expiresAt,
    input: submitted.input,
    decisionNote: outcome.decisionNote,
    appliedResourceId: outcome.appliedResourceId,
    failureCode: outcome.failureCode,
  });

  const expectedGroupReceipt = (
    generated: z.output<typeof generatedGroupOf>,
    title: string,
    status: ChangeProposalGroupKeyReceipt['status'],
    submitted: readonly Submitted[],
    outcomeAt: (index: number) => Outcome,
  ): ChangeProposalGroupKeyReceipt => ({
    id: generated.id,
    title,
    status,
    createdAt: generated.createdAt,
    expiresAt: generated.expiresAt,
    items: submitted.map((item, index) => {
      const itemGenerated = generated.items[index];
      if (itemGenerated === undefined) throw new Error('missing group item');
      return expectedReceipt(itemGenerated, item, outcomeAt(index));
    }),
  });

  const newGroup = async (title: string, key = 'course-writer') => {
    const created = await posted(key, SHOP_PROPOSAL_ROUTES.createGroup.path, { title });
    expect(created.status).toBe(201);
    return z.object({ ok: z.literal(true), data: shopProposalContracts.createGroup.output }).parse(await created.json()).data.group;
  };

  const proposalCount = async () => (await database.db.select().from(changeProposals)).length;

  const seedOwnCourse = async (id: string, values: { publiclyVisible?: boolean } = {}) => {
    await database.db.insert(courses).values({ id, tenantId: 'acme', name: `Course ${id}`, description: '', publiclyVisible: values.publiclyVisible ?? false, createdAt: T0 });
    await database.db.insert(courseLessons).values({ id: `${id}-preview`, tenantId: 'acme', name: 'Preview', isPreview: true, contents: [], createdAt: T0 });
    await database.db.insert(courseModules).values({
      id: `${id}-module`, tenantId: 'acme', courseIds: [id], title: 'Module', prefix: null, createdAt: T0,
      chapters: [{ id: `${id}-chapter`, name: 'Chapter', contents: [{ id: `${id}-content`, name: 'Preview', lessonId: `${id}-preview` }] }],
    });
  };

  const proposedBy = async (path: string, body: unknown, extra: Record<string, string> = {}) => {
    const response = await posted('course-writer', path, body, extra);
    expect(response.status).toBe(202);
    const raw: unknown = await response.json();
    return { raw, generated: generatedProposalSchema.parse(raw).data.proposal };
  };

  const readOwn = async (path: string): Promise<unknown> => {
    const response = await keyed('course-writer', path);
    expect(response.status).toBe(200);
    return response.json();
  };

  it('answer a course-only key the complete envelope of its own stale and failed proposals, with no reason and no fact', async () => {
    await seedOwnCourse('course-reach-stale');
    await seedOwnCourse('course-reach-failed');
    const staleSubmitted: Submitted = {
      operation: 'course.update', target: { kind: 'course', id: 'course-reach-stale' }, input: { id: 'course-reach-stale', publiclyVisible: true }, groupId: null,
    };
    const failedSubmitted: Submitted = {
      operation: 'course.archive', target: { kind: 'course', id: 'course-reach-failed' }, input: { courseId: 'course-reach-failed' }, groupId: null,
    };
    const stale = await proposedBy(pathOf(SHOP_COURSE_ROUTES.updateCourse, 'course-reach-stale'), { publiclyVisible: true });
    expect(stale.raw).toEqual({ ok: true, data: { outcome: 'proposed', proposal: expectedReceipt(stale.generated, staleSubmitted, PENDING) } });
    const failed = await proposedBy(pathOf(SHOP_COURSE_ROUTES.archiveCourse, 'course-reach-failed'), {});
    expect(failed.raw).toEqual({ ok: true, data: { outcome: 'proposed', proposal: expectedReceipt(failed.generated, failedSubmitted, PENDING) } });
    await database.db.execute(`update courses set archived_at = '${T1}' where tenant_id = 'acme' and id = 'course-reach-stale'`);
    await database.db.insert(products).values({
      id: 'product-reach-failed', tenantId: 'acme', type: 'course', slug: 'reach-failed', title: 'Secret reach bundle', description: '',
      priceCents: 100, currency: 'pln', published: false, accessItems: [{ level: 'course', courseId: 'course-reach-failed' }], createdAt: T0,
    });
    expect(await approveChangeProposal(ownerOf('acme'), { id: stale.generated.id }, createdDeps())).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await approveChangeProposal(ownerOf('acme'), { id: failed.generated.id }, createdDeps())).toMatchObject({ ok: true, value: { status: 'failed' } });

    expect(await readOwn(SHOP_PROPOSAL_ROUTES.getProposal.path.replace(':id', stale.generated.id))).toEqual({ ok: true, data: {
      proposal: expectedReceipt(stale.generated, staleSubmitted, { ...PENDING, status: 'stale' }),
    } });
    expect(await readOwn(SHOP_PROPOSAL_ROUTES.getProposal.path.replace(':id', failed.generated.id))).toEqual({ ok: true, data: {
      proposal: expectedReceipt(failed.generated, failedSubmitted, { ...PENDING, status: 'failed', failureCode: 'validation' }),
    } });
  });

  it('answer a course-only key the complete envelope of its own stale group, with no reason and no fact', async () => {
    await seedOwnCourse('course-reach-group-a');
    await seedOwnCourse('course-reach-group-b', { publiclyVisible: true });
    const group = await newGroup('Stale reach');
    const header = { 'x-proposal-group': group.id };
    const submitted: Submitted[] = [
      { operation: 'course.update', target: { kind: 'course', id: 'course-reach-group-a' }, input: { id: 'course-reach-group-a', publiclyVisible: true }, groupId: group.id },
      { operation: 'course.archive', target: { kind: 'course', id: 'course-reach-group-b' }, input: { courseId: 'course-reach-group-b' }, groupId: group.id },
    ];
    await proposedBy(pathOf(SHOP_COURSE_ROUTES.updateCourse, 'course-reach-group-a'), { publiclyVisible: true }, header);
    await proposedBy(pathOf(SHOP_COURSE_ROUTES.archiveCourse, 'course-reach-group-b'), {}, header);
    const groupPath = SHOP_PROPOSAL_ROUTES.getGroup.path.replace(':id', group.id);
    const pendingRaw = await readOwn(groupPath);
    const generated = generatedGroupSchema.parse(pendingRaw).data.group;
    expect(generated.id).toBe(group.id);
    expect(pendingRaw).toEqual({ ok: true, data: { group: expectedGroupReceipt(generated, 'Stale reach', 'open', submitted, () => PENDING) } });
    await database.db.insert(courseModules).values({ id: 'course-reach-group-a-late', tenantId: 'acme', courseIds: ['course-reach-group-a'], title: 'Late', prefix: null, chapters: [], createdAt: T0 });
    const approved = await approveChangeProposalGroup(ownerOf('acme'), { id: group.id, itemIds: generated.items.map((item) => item.id) }, createdDeps());
    expect(approved).toMatchObject({ ok: true, value: { status: 'stale' } });

    expect(await readOwn(groupPath)).toEqual({ ok: true, data: { group: expectedGroupReceipt(generated, 'Stale reach', 'stale', submitted, () => ({ ...PENDING, status: 'stale' })) } });
  });

  const proposeCourseGroup = async (title: string, lead?: string) => {
    const group = await newGroup(title);
    const header = { 'x-proposal-group': group.id };
    const submitted: Submitted[] = [];
    const propose = async (path: string, body: Submitted['input'], item: Omit<Submitted, 'groupId'>): Promise<string> => {
      const response = await posted('course-writer', path, body, header);
      expect(response.status).toBe(202);
      const raw: unknown = await response.json();
      const generated = generatedGroupedSchema.parse(raw).data;
      submitted.push({ ...item, groupId: group.id });
      expect(raw).toEqual({ ok: true, data: {
        outcome: 'proposed',
        proposal: expectedReceipt(generated.proposal, { ...item, groupId: group.id }, PENDING),
        group: expectedGroupReceipt(generated.group, title, 'open', submitted, () => PENDING),
      } });
      return generated.proposal.id;
    };
    if (lead !== undefined) {
      await propose(pathOf(SHOP_COURSE_ROUTES.updateCourse, lead), { publiclyVisible: true }, { operation: 'course.update', target: { kind: 'course', id: lead }, input: { id: lead, publiclyVisible: true } });
    }
    const course = await propose(SHOP_COURSE_ROUTES.createCourse.path, { name: `${title} course` }, { operation: 'course.create', target: { kind: 'course', id: null }, input: { name: `${title} course` } });
    const lesson = await propose(SHOP_COURSE_ROUTES.createLesson.path, { name: `${title} lesson` }, { operation: 'lesson.create', target: { kind: 'lesson', id: null }, input: { name: `${title} lesson` } });
    const moduleInput = { courseId: `$proposal:${course}`, title: `${title} module`, prefix: null, chapters: [{ name: 'Start', lessons: [`$proposal:${lesson}`] }] };
    await propose(SHOP_COURSE_ROUTES.createModule.path, moduleInput, { operation: 'module.create', target: { kind: 'module', id: null }, input: moduleInput });
    const groupPath = SHOP_PROPOSAL_ROUTES.getGroup.path.replace(':id', group.id);
    const pendingRaw = await readOwn(groupPath);
    const generated = generatedGroupSchema.parse(pendingRaw).data.group;
    expect(pendingRaw).toEqual({ ok: true, data: { group: expectedGroupReceipt(generated, title, 'open', submitted, () => PENDING) } });
    const settled = async (status: ChangeProposalGroupKeyReceipt['status'], outcomeAt: (index: number) => Outcome) => {
      expect(await readOwn(groupPath)).toEqual({ ok: true, data: { group: expectedGroupReceipt(generated, title, status, submitted, outcomeAt) } });
      for (const [index, item] of generated.items.entries()) {
        const own = submitted[index];
        if (own === undefined) throw new Error('missing submitted item');
        expect(await readOwn(SHOP_PROPOSAL_ROUTES.getProposal.path.replace(':id', item.id))).toEqual({ ok: true, data: { proposal: expectedReceipt(item, own, outcomeAt(index)) } });
      }
    };
    return { id: group.id, itemIds: generated.items.map((item) => item.id), settled };
  };

  it('answer the key the complete receipts of a group that builds a course, and once applied the id of each created row', async () => {
    const built = await proposeCourseGroup('Applied ceramics');
    expect(await approveChangeProposalGroup(ownerOf('acme'), { id: built.id, itemIds: built.itemIds }, createdDeps())).toMatchObject({ ok: true, value: { status: 'applied' } });
    const course = (await database.db.select().from(courses)).find((row) => row.tenantId === 'acme' && row.name === 'Applied ceramics course');
    const lesson = (await database.db.select().from(courseLessons)).find((row) => row.tenantId === 'acme' && row.name === 'Applied ceramics lesson');
    const module = (await database.db.select().from(courseModules)).find((row) => row.tenantId === 'acme' && row.title === 'Applied ceramics module');
    const createdIds = [course?.id, lesson?.id, module?.id];
    expect(createdIds.every((id) => typeof id === 'string')).toBe(true);
    expect(module?.prefix).toBeNull();
    await built.settled('applied', (index) => ({ ...PENDING, status: 'applied', appliedResourceId: createdIds[index] ?? null }));
  });

  it('answer the key the owner\'s note on every item of a rejected group and on a rejected lesson outside a group', async () => {
    const built = await proposeCourseGroup('Rejected ceramics');
    expect(await rejectChangeProposalGroup(ownerOf('acme'), { id: built.id, note: 'Not now' }, createdDeps())).toMatchObject({ ok: true, value: { status: 'rejected' } });
    await built.settled('rejected', () => ({ ...PENDING, status: 'rejected', decisionNote: 'Not now' }));

    const lessonSubmitted: Submitted = { operation: 'lesson.create', target: { kind: 'lesson', id: null }, input: { name: 'Loose clay' }, groupId: null };
    const lesson = await proposedBy(SHOP_COURSE_ROUTES.createLesson.path, { name: 'Loose clay' });
    expect(lesson.raw).toEqual({ ok: true, data: { outcome: 'proposed', proposal: expectedReceipt(lesson.generated, lessonSubmitted, PENDING) } });
    const lessonPath = SHOP_PROPOSAL_ROUTES.getProposal.path.replace(':id', lesson.generated.id);
    expect(await readOwn(lessonPath)).toEqual({ ok: true, data: { proposal: expectedReceipt(lesson.generated, lessonSubmitted, PENDING) } });
    expect(await rejectChangeProposal(ownerOf('acme'), { id: lesson.generated.id, note: 'Name it after the glaze' }, createdDeps())).toMatchObject({ ok: true, value: { status: 'rejected' } });
    expect(await readOwn(lessonPath)).toEqual({ ok: true, data: {
      proposal: expectedReceipt(lesson.generated, lessonSubmitted, { ...PENDING, status: 'rejected', decisionNote: 'Name it after the glaze' }),
    } });
  });

  it('answer the key a stale group that builds a course with no reason, no note and no created row', async () => {
    await seedOwnCourse('course-structure-stale');
    const built = await proposeCourseGroup('Stale ceramics', 'course-structure-stale');
    await database.db.insert(courseModules).values({ id: 'course-structure-stale-late', tenantId: 'acme', courseIds: ['course-structure-stale'], title: 'Late', prefix: null, chapters: [], createdAt: T0 });
    expect(await approveChangeProposalGroup(ownerOf('acme'), { id: built.id, itemIds: built.itemIds }, createdDeps())).toMatchObject({ ok: true, value: { status: 'stale' } });
    await built.settled('stale', () => ({ ...PENDING, status: 'stale' }));
    expect((await database.db.select().from(courseLessons)).filter((row) => row.name === 'Stale ceramics lesson')).toEqual([]);
  });

  it('answer the exact refusals of a module outside a group, of a malformed or literal one, of one after a change of who can see its course, and of a reference its group does not hold, the same for a missing id and another group\'s or key\'s item', async () => {
    const refused = async (body: unknown, headers: Record<string, string>, status: number, error: unknown) => {
      const count = await proposalCount();
      const response = await posted('course-writer', SHOP_COURSE_ROUTES.createModule.path, body, headers);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ ok: false, error });
      expect(await proposalCount()).toBe(count);
    };
    const group = await newGroup('Refused modules');
    const header = { 'x-proposal-group': group.id };
    const course = proposedSchema.parse((await proposedBy(SHOP_COURSE_ROUTES.createCourse.path, { name: 'Refused course' }, header)).raw).data.proposal.id;
    const lesson = proposedSchema.parse((await proposedBy(SHOP_COURSE_ROUTES.createLesson.path, { name: 'Refused lesson' }, header)).raw).data.proposal.id;
    const valid = { courseId: `$proposal:${course}`, title: 'Basics', chapters: [{ name: 'Start', lessons: [`$proposal:${lesson}`] }] };

    await refused(valid, {}, 400, { code: 'validation', message: MODULE_CREATE_NEEDS_GROUP });
    await refused({ ...valid, chapters: [{ name: 'Start', lessons: `$proposal:${lesson}` }] }, header, 400, {
      code: 'validation', message: 'Invalid module', details: { formErrors: [], fieldErrors: { chapters: ['Expected array, received string'] } },
    });
    await refused({ ...valid, courseId: 'course-paid' }, header, 400, {
      code: 'validation',
      message: '"courseId" must name the course an earlier item of this group creates, as $proposal:<item id>; a new module goes only into a course proposed in the same group',
    });

    const elsewhere = await newGroup('Elsewhere');
    const ownElsewhere = proposedSchema.parse((await proposedBy(SHOP_COURSE_ROUTES.createCourse.path, { name: 'Elsewhere course' }, { 'x-proposal-group': elsewhere.id })).raw).data.proposal.id;
    const otherGroup = await newGroup('Other key', 'other-course-writer');
    const otherResponse = await posted('other-course-writer', SHOP_COURSE_ROUTES.createCourse.path, { name: 'Other key course' }, { 'x-proposal-group': otherGroup.id });
    expect(otherResponse.status).toBe(202);
    const otherKeys = proposedSchema.parse(await otherResponse.json()).data.proposal.id;
    for (const id of ['proposal-missing', ownElsewhere, otherKeys]) {
      await refused({ ...valid, courseId: `$proposal:${id}` }, header, 400, { code: 'validation', message: `$proposal:${id} names no earlier proposal of this group` });
    }
    for (const id of ['proposal-missing', otherKeys]) {
      const response = await keyed('course-writer', SHOP_PROPOSAL_ROUTES.getProposal.path.replace(':id', id));
      expect(response.status, id).toBe(404);
      expect(await response.json()).toEqual({ ok: false, error: { code: 'not_found', message: `No change proposal "${id}" for this key` } });
    }

    const reach = proposedSchema.parse((await proposedBy(pathOf(SHOP_COURSE_ROUTES.updateCourse, `$proposal:${course}`), { publiclyVisible: true }, header)).raw).data.proposal.id;
    await refused(valid, header, 409, {
      code: 'conflict',
      message: 'An earlier item of this group sets the visibility or sales address of this course, archives it or restores it, so no module of it can join this group; withdraw the group, propose the course, its lessons and its modules in a new group, and propose that course change again once that group is approved, naming the approved course by its id; nothing was stored',
      details: { changeProposalGroupItem: reach },
    });
  });

  it('join a group and let a later item rename the course an earlier item creates', async () => {
    const created = await posted('course-writer', SHOP_PROPOSAL_ROUTES.createGroup.path, { title: 'Course launch' });
    expect(created.status).toBe(201);
    const group = z.object({ ok: z.literal(true), data: shopProposalContracts.createGroup.output }).parse(await created.json()).data.group;
    const first = await posted('course-writer', SHOP_COURSE_ROUTES.createCourse.path, { name: 'Grouped course' }, { 'x-proposal-group': group.id });
    expect(first.status).toBe(202);
    const item = proposedSchema.parse(await first.json()).data.proposal;
    const renamed = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.renameCourse, `$proposal:${item.id}`), { name: 'Grouped course, renamed' }, { 'x-proposal-group': group.id });
    expect(renamed.status).toBe(202);
    expect(proposedSchema.parse(await renamed.json()).data).toMatchObject({
      proposal: { operation: 'course.update', target: { kind: 'course', id: `$proposal:${item.id}` } },
      group: { id: group.id, items: [{ id: item.id }, { operation: 'course.update' }] },
    });
  });

  it('build a course with a lesson and a module in one group, answering the key its stored input with names trimmed and recording no resource id', async () => {
    const created = await posted('course-writer', SHOP_PROPOSAL_ROUTES.createGroup.path, { title: 'Ceramics launch' });
    const group = z.object({ ok: z.literal(true), data: shopProposalContracts.createGroup.output }).parse(await created.json()).data.group;
    const inGroup = { 'x-proposal-group': group.id };
    const courseItem = proposedSchema.parse(await (await posted('course-writer', SHOP_COURSE_ROUTES.createCourse.path, { name: 'Ceramics' }, inGroup)).json()).data.proposal;
    const history = await keyEventIds();
    const lessonResponse = await posted('course-writer', SHOP_COURSE_ROUTES.createLesson.path, { name: '  Clay  ' }, inGroup);
    expect(lessonResponse.status).toBe(202);
    const lessonItem = proposedSchema.parse(await lessonResponse.json()).data.proposal;
    const moduleBody = { courseId: `$proposal:${courseItem.id}`, title: 'Basics', chapters: [{ name: 'Start', lessons: [`$proposal:${lessonItem.id}`] }] };
    const moduleResponse = await posted('course-writer', SHOP_COURSE_ROUTES.createModule.path, moduleBody, inGroup);
    expect(moduleResponse.status).toBe(202);
    const moduleItem = proposedSchema.parse(await moduleResponse.json()).data.proposal;
    expect(Object.keys(moduleItem).sort()).toEqual(receiptKeys);
    expect({ ...moduleItem, id: null, createdAt: null, expiresAt: null }).toEqual({
      id: null, createdAt: null, expiresAt: null, status: 'pending', operation: 'module.create', target: { kind: 'module', id: null }, groupId: group.id,
      input: moduleBody, decisionNote: null, appliedResourceId: null, failureCode: null,
    });
    expect(lessonItem).toMatchObject({ operation: 'lesson.create', target: { kind: 'lesson', id: null }, input: { name: 'Clay' } });
    expect((await keyEventsAfter(history)).map(({ route, resourceId }) => ({ route, resourceId })).sort((left, right) => (left.route ?? '').localeCompare(right.route ?? ''))).toEqual([
      { route: SHOP_COURSE_ROUTES.createLesson.path, resourceId: null },
      { route: SHOP_COURSE_ROUTES.createModule.path, resourceId: null },
    ]);
  });

  it.each([
    ['a module outside a group', SHOP_COURSE_ROUTES.createModule.path, { courseId: 'course-private', title: 'Basics', chapters: [] }],
    ['a lesson id in the body', SHOP_COURSE_ROUTES.createLesson.path, { id: 'lesson-1', name: 'Clay' }],
    ['a preview flag', SHOP_COURSE_ROUTES.createLesson.path, { name: 'Clay', isPreview: true }],
    ['a chapter id', SHOP_COURSE_ROUTES.createModule.path, { courseId: 'course-private', title: 'Basics', chapters: [{ id: 'chapter-1', name: 'Start', lessons: [] }] }],
    ['51 chapters', SHOP_COURSE_ROUTES.createModule.path, { courseId: 'course-private', title: 'Basics', chapters: Array.from({ length: 51 }, () => ({ name: 'Start', lessons: [] })) }],
  ])('answer 400 to %s and store nothing', async (_label, path, body) => {
    const count = await proposalCount();
    const response = await posted('course-writer', path, body);
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('validation');
    expect(await proposalCount()).toBe(count);
  });

  const storedEffectOf = async (id: string) => (await database.db.select().from(changeProposals)).find((row) => row.id === id)?.effect;

  it('store a lesson rename and a module rename from the path and the body, answering the key only its own receipt and changing nothing live', async () => {
    const history = await keyEventIds();
    const lessonSubmitted: Submitted = { operation: 'lesson.update', target: { kind: 'lesson', id: 'lesson-extra' }, input: { id: 'lesson-extra', name: 'Glaze' }, groupId: null };
    const lesson = await proposedBy(pathOf(SHOP_COURSE_ROUTES.renameLesson, 'lesson-extra'), { name: '  Glaze ' });
    expect(lesson.raw).toEqual({ ok: true, data: { outcome: 'proposed', proposal: expectedReceipt(lesson.generated, lessonSubmitted, PENDING) } });
    expect(await storedEffectOf(lesson.generated.id)).toEqual({ name: { before: 'Extra lesson', after: 'Glaze' } });

    const moduleSubmitted: Submitted = { operation: 'module.update', target: { kind: 'module', id: 'module-attached' }, input: { id: 'module-attached', prefix: null }, groupId: null };
    const module = await proposedBy(pathOf(SHOP_COURSE_ROUTES.renameModule, 'module-attached'), { prefix: null });
    expect(module.raw).toEqual({ ok: true, data: { outcome: 'proposed', proposal: expectedReceipt(module.generated, moduleSubmitted, PENDING) } });
    expect(await storedEffectOf(module.generated.id)).toEqual({ title: { before: 'Basics', after: 'Basics' }, prefix: { before: 'Part 1', after: null } });

    expect((await keyEventsAfter(history)).map(({ route, resourceId }) => ({ route, resourceId })).sort((left, right) => (left.route ?? '').localeCompare(right.route ?? ''))).toEqual([
      { route: SHOP_COURSE_ROUTES.renameLesson.path, resourceId: 'lesson-extra' },
      { route: SHOP_COURSE_ROUTES.renameModule.path, resourceId: 'module-attached' },
    ]);
    expect((await database.db.select().from(courseLessons)).find((row) => row.tenantId === 'acme' && row.id === 'lesson-extra')?.name).toBe('Extra lesson');
    expect((await database.db.select().from(courseModules)).find((row) => row.tenantId === 'acme' && row.id === 'module-attached')?.prefix).toBe('Part 1');
  });

  it.each([
    ['lesson', SHOP_COURSE_ROUTES.renameLesson, 'lesson-studio', 'lesson-missing', { name: 'Taken over' }, 'Lesson not found'],
    ['module', SHOP_COURSE_ROUTES.renameModule, 'module-studio', 'module-missing', { title: 'Taken over' }, 'Module not found'],
  ] as const)('answer a %s rename of another workspace and of a missing id with the same 404 body', async (_kind, route, foreignId, missingId, body, message) => {
    const count = await proposalCount();
    const answers = [];
    for (const id of [foreignId, missingId]) {
      const response = await posted('course-writer', pathOf(route, id), body);
      expect(response.status, id).toBe(404);
      answers.push(await response.text());
    }
    expect(answers[1]).toBe(answers[0]);
    expect(z.unknown().parse(JSON.parse(answers[0] ?? ''))).toEqual({ ok: false, error: { code: 'not_found', message } });
    expect(await proposalCount()).toBe(count);
  });

  it('store a lesson content change from the path and the body, answering the key only its own input and changing nothing live', async () => {
    const live = [
      { type: 'video', storageKey: 'videos/acme/kiln-key.mp4', streamVideoId: 'stream-kiln', streamLibraryId: 'stream-library-id', streamCollectionId: 'stream-collection-id' },
      { type: 'pdf', pdfUrl: 'https://files.example.test/kiln.pdf?signature=pdf-signature', name: 'Workbook' },
      { type: 'html', html: '<p>Kiln body</p>' },
    ];
    await database.db.insert(courseLessons).values({ id: 'lesson-kiln', tenantId: 'acme', name: 'Kiln', isPreview: false, contents: [], createdAt: T1 });
    await database.db.execute(`update course_lessons set contents = '${JSON.stringify(live)}'::jsonb where tenant_id = 'acme' and id = 'lesson-kiln'`);
    const history = await keyEventIds();
    const contents = [{ kept: 2 }, { type: 'html', html: '<p>Glaze notes</p>' }, { kept: 0 }];
    const submitted: Submitted = { operation: 'lesson.update-content', target: { kind: 'lesson', id: 'lesson-kiln' }, input: { id: 'lesson-kiln', contents }, groupId: null };
    const proposal = await proposedBy(pathOf(SHOP_COURSE_ROUTES.setLessonContent, 'lesson-kiln'), { contents });
    expect(proposal.raw).toEqual({ ok: true, data: { outcome: 'proposed', proposal: expectedReceipt(proposal.generated, submitted, PENDING) } });
    expect(await storedEffectOf(proposal.generated.id)).toEqual({
      contents: { before: live, after: [live[2], { type: 'html', html: '<p>Glaze notes</p>' }, live[0]] },
      isPreview: { before: false, after: false },
      publicCourseIds: { before: [], after: [] },
    });
    expect((await keyEventsAfter(history)).map(({ route, resourceId }) => ({ route, resourceId })))
      .toEqual([{ route: SHOP_COURSE_ROUTES.setLessonContent.path, resourceId: 'lesson-kiln' }]);
    expect((await database.db.select().from(courseLessons)).find((row) => row.tenantId === 'acme' && row.id === 'lesson-kiln')?.contents).toEqual(live);
  });

  it('store a lesson duration change and a preview change from the path and the body, answering the key only its own receipt and changing nothing live until approval', async () => {
    await seedOwnCourse('course-flags', { publiclyVisible: true });
    await database.db.execute(`update course_lessons set duration_minutes = 20 where tenant_id = 'acme' and id = 'course-flags-preview'`);
    const history = await keyEventIds();
    const durationSubmitted: Submitted = {
      operation: 'lesson.set-duration', target: { kind: 'lesson', id: 'course-flags-preview' }, input: { id: 'course-flags-preview', durationMinutes: 45 }, groupId: null,
    };
    const previewSubmitted: Submitted = {
      operation: 'lesson.set-preview', target: { kind: 'lesson', id: 'course-flags-preview' }, input: { id: 'course-flags-preview', isPreview: false }, groupId: null,
    };
    const duration = await proposedBy(pathOf(SHOP_COURSE_ROUTES.setLessonDuration, 'course-flags-preview'), { durationMinutes: 45 });
    expect(duration.raw).toEqual({ ok: true, data: { outcome: 'proposed', proposal: expectedReceipt(duration.generated, durationSubmitted, PENDING) } });
    expect(Object.keys(z.object({ data: z.object({ proposal: z.record(z.unknown()) }) }).parse(duration.raw).data.proposal).sort()).toEqual(receiptKeys);
    const preview = await proposedBy(pathOf(SHOP_COURSE_ROUTES.setLessonPreview, 'course-flags-preview'), { isPreview: false });
    expect(preview.raw).toEqual({ ok: true, data: { outcome: 'proposed', proposal: expectedReceipt(preview.generated, previewSubmitted, PENDING) } });
    expect(await storedEffectOf(duration.generated.id)).toEqual({ durationMinutes: { before: 20, after: 45 } });
    expect(await storedEffectOf(preview.generated.id)).toEqual({ isPreview: { before: true, after: false } });
    expect((await keyEventsAfter(history)).map(({ route, resourceId }) => ({ route, resourceId })).sort((a, b) => (a.route ?? '').localeCompare(b.route ?? ''))).toEqual([
      { route: SHOP_COURSE_ROUTES.setLessonDuration.path, resourceId: 'course-flags-preview' },
      { route: SHOP_COURSE_ROUTES.setLessonPreview.path, resourceId: 'course-flags-preview' },
    ]);
    const lessonRow = async () => (await database.db.select().from(courseLessons)).find((row) => row.tenantId === 'acme' && row.id === 'course-flags-preview');
    expect(await lessonRow()).toMatchObject({ durationMinutes: 20, isPreview: true });
    expect(await approveChangeProposal(ownerOf('acme'), { id: duration.generated.id }, createdDeps())).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'course-flags-preview' } });
    expect(await approveChangeProposal(ownerOf('acme'), { id: preview.generated.id }, createdDeps())).toMatchObject({ ok: true, value: { status: 'applied', appliedResourceId: 'course-flags-preview' } });
    expect(await lessonRow()).toMatchObject({ durationMinutes: 45, isPreview: false, name: 'Preview', contents: [] });
  });

  it('refuse a lesson duration or preview change that breaks the body, changes nothing or turns the flag on without a publicly visible course, and answer the same 404 for another workspace and a missing lesson', async () => {
    const count = await proposalCount();
    const duration = (id: string) => pathOf(SHOP_COURSE_ROUTES.setLessonDuration, id);
    const preview = (id: string) => pathOf(SHOP_COURSE_ROUTES.setLessonPreview, id);
    for (const body of [{ durationMinutes: 0 }, { durationMinutes: 1441 }, { durationMinutes: 2.5 }, {}, { durationMinutes: 30, name: 'Extra' }]) {
      const response = await posted('course-writer', duration('lesson-paid'), body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await errorOf(response), JSON.stringify(body)).toEqual({ code: 'validation', message: 'Invalid lesson duration' });
    }
    for (const body of [{}, { isPreview: 'yes' }, { isPreview: true, durationMinutes: 5 }]) {
      const response = await posted('course-writer', preview('lesson-paid'), body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await errorOf(response), JSON.stringify(body)).toEqual({ code: 'validation', message: 'Invalid lesson preview flag' });
    }
    await seedOwnCourse('course-flags-same');
    const sameDuration = await posted('course-writer', duration('course-flags-same-preview'), { durationMinutes: null });
    expect(sameDuration.status).toBe(400);
    expect(await errorOf(sameDuration)).toEqual({ code: 'validation', message: 'Invalid lesson duration: it would change nothing the owner can see' });
    const sameFlag = await posted('course-writer', preview('course-flags-same-preview'), { isPreview: true });
    expect(sameFlag.status).toBe(400);
    expect(await errorOf(sameFlag)).toEqual({ code: 'validation', message: 'Invalid lesson preview flag: it would change nothing the owner can see' });
    const unplaced = await posted('course-writer', preview('lesson-extra'), { isPreview: true });
    expect(unplaced.status).toBe(400);
    expect(await errorOf(unplaced)).toEqual({ code: 'validation', message: 'Preview requires a publicly visible course' });
    for (const [path, body] of [[duration, { durationMinutes: 30 }], [preview, { isPreview: true }]] as const) {
      const answers = [];
      for (const id of ['lesson-studio', 'lesson-missing']) {
        const response = await posted('course-writer', path(id), body);
        expect(response.status, id).toBe(404);
        answers.push(await response.text());
      }
      expect(answers[1]).toBe(answers[0]);
      expect(z.unknown().parse(JSON.parse(answers[0] ?? ''))).toEqual({ ok: false, error: { code: 'not_found', message: 'Lesson not found' } });
    }
    expect(await proposalCount()).toBe(count);
  });

  it('answer a lesson content change with the group header refusal, then the body refusal, then the same 404 for another workspace and a missing lesson', async () => {
    const count = await proposalCount();
    const path = (id: string) => pathOf(SHOP_COURSE_ROUTES.setLessonContent, id);
    const badHeader = await posted('course-writer', path('lesson-missing'), { contents: [{ kept: -1 }] }, { 'x-proposal-group': 'not a group id!' });
    expect(badHeader.status).toBe(400);
    expect(await errorOf(badHeader)).toEqual({ code: 'validation', message: 'Invalid x-proposal-group header' });
    const badBody = await posted('course-writer', path('lesson-missing'), { contents: [{ kept: -1 }] });
    expect(badBody.status).toBe(400);
    expect(await badBody.json()).toEqual({ ok: false, error: {
      code: 'validation', message: 'Invalid lesson content', details: { formErrors: [], fieldErrors: { contents: ['Block 1: kept must be a whole number from 0'] } },
    } });
    const answers = [];
    for (const id of ['lesson-studio', 'lesson-missing']) {
      const response = await posted('course-writer', path(id), { contents: [{ kept: 0 }] });
      expect(response.status, id).toBe(404);
      answers.push(await response.text());
    }
    expect(answers[1]).toBe(answers[0]);
    expect(z.unknown().parse(JSON.parse(answers[0] ?? ''))).toEqual({ ok: false, error: { code: 'not_found', message: 'Lesson not found' } });
    expect(await proposalCount()).toBe(count);
  });

  it('refuse a kept position past the current content and a lesson whose current content exceeds 512 KiB, naming only the block or the rule, and store nothing', async () => {
    await database.db.insert(courseLessons).values({
      id: 'lesson-wide-content', tenantId: 'acme', name: 'Wide', isPreview: false, createdAt: T1,
      contents: [{ type: 'html', html: `<p>${'w'.repeat(512 * 1024)}</p>` }],
    });
    try {
      const count = await proposalCount();
      const outside = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.setLessonContent, 'lesson-extra'), { contents: [{ type: 'html', html: '<p>Intro</p>' }, { kept: 0 }] });
      expect(outside.status).toBe(400);
      expect(await outside.json()).toEqual({ ok: false, error: { code: 'validation', message: 'Block 2: there is no block at position 0' } });
      const wide = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.setLessonContent, 'lesson-wide-content'), { contents: [{ kept: 0 }] });
      expect(wide.status).toBe(400);
      expect(await wide.json()).toEqual({ ok: false, error: {
        code: 'validation', message: 'The current lesson content is too large to change through a proposal', details: { changeProposalRefusal: 'lesson_content_too_large' },
      } });
      expect(await proposalCount()).toBe(count);
    } finally {
      await database.db.execute(`delete from course_lessons where tenant_id = 'acme' and id = 'lesson-wide-content'`);
    }
  });

  it('answer a lesson id holding NUL with 400 before any lesson lookup, which a NUL would turn into a database error', async () => {
    const count = await proposalCount();
    const response = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.setLessonContent, 'lesson\u0000extra'), { contents: [{ kept: 0 }] });
    expect(response.status).toBe(400);
    expect(await errorOf(response)).toMatchObject({ code: 'validation', message: 'Invalid lesson content' });
    expect(await proposalCount()).toBe(count);
  });

  it('name a refused element in the answer details while keeping it out of the message and the telemetry', async () => {
    const sentinel = 'acme-sentinel-element';
    exporter.reset();
    const count = await proposalCount();
    const response = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.setLessonContent, 'lesson-extra'), {
      contents: [{ type: 'html', html: `<p><${sentinel}>a</${sentinel}></p>` }],
    });
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ ok: false, error: {
      code: 'validation',
      message: 'Block 1: the HTML holds an element that is not allowed',
      details: { changeProposalRefusal: 'html_element_not_allowed', refusedElement: sentinel },
    } });
    const telemetry = await recordedTelemetry();
    expect(telemetry).toContain('"app.error.code":"validation"');
    expect(telemetry).not.toContain(sentinel);
    expect(await proposalCount()).toBe(count);
  });

  it('answer a lesson content body over the body limit before authentication, adding no request history event and storing nothing', async () => {
    const [history, count] = [await keyEventIds(), await proposalCount()];
    const response = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.setLessonContent, 'lesson-extra'), {
      contents: [{ type: 'html', html: `<p>${'w'.repeat(DEFAULT_API_BODY_LIMIT)}</p>` }],
    });
    expect(response.status).toBe(400);
    expect(await errorOf(response)).toEqual({ code: 'validation', message: `Request body exceeds the ${String(DEFAULT_API_BODY_LIMIT)} byte limit` });
    expect(await keyEventsAfter(history)).toEqual([]);
    expect(await proposalCount()).toBe(count);
  });

  it('record one request history event for a lesson content submission refused by validation after authentication, storing no proposal', async () => {
    const [history, count] = [await keyEventIds(), await proposalCount()];
    const path = pathOf(SHOP_COURSE_ROUTES.setLessonContent, 'lesson-extra');
    const response = await posted('course-writer', path, { contents: [{ type: 'html', html: '<p onclick="go()">a</p>' }] });
    expect(response.status).toBe(400);
    expect(await errorOf(response)).toMatchObject({ code: 'validation', message: 'Block 1: the HTML holds an attribute that is not allowed' });
    expect((await keyEventsAfter(history)).map(({ kind, method, route, resourceId }) => ({ kind, method, route, resourceId })))
      .toEqual([{ kind: 'request', method: 'POST', route: SHOP_COURSE_ROUTES.setLessonContent.path, resourceId: 'lesson-extra' }]);
    expect(await proposalCount()).toBe(count);
  });

  it('store a link to a host named constructor as an ordinary link block and answer one named __proto__ with the address rule', async () => {
    const url = 'https://constructor/x';
    const proposal = await proposedBy(pathOf(SHOP_COURSE_ROUTES.setLessonContent, 'lesson-extra'), { contents: [{ type: 'link', url }] });
    expect(await storedEffectOf(proposal.generated.id)).toMatchObject({ contents: { after: [{ type: 'link', url }] } });
    expect(await rejectChangeProposal(ownerOf('acme'), { id: proposal.generated.id, note: null }, createdDeps())).toMatchObject({ ok: true });
    const count = await proposalCount();
    const proto = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.setLessonContent, 'lesson-extra'), { contents: [{ type: 'link', url: 'https://__proto__/x' }] });
    expect(proto.status).toBe(400);
    expect(await errorOf(proto)).toEqual({ code: 'validation', message: 'Block 1: the link address must be a full address starting with https://' });
    expect(await proposalCount()).toBe(count);
  });

  it('answer the key the exact receipt of a rejected lesson rename and of a rejected group of renames, each with the owner\'s note', async () => {
    const lessonSubmitted: Submitted = { operation: 'lesson.update', target: { kind: 'lesson', id: 'lesson-extra' }, input: { id: 'lesson-extra', name: 'Glaze' }, groupId: null };
    const lesson = await proposedBy(pathOf(SHOP_COURSE_ROUTES.renameLesson, 'lesson-extra'), { name: 'Glaze' });
    expect(await rejectChangeProposal(ownerOf('acme'), { id: lesson.generated.id, note: 'Keep the old name' }, createdDeps())).toMatchObject({ ok: true, value: { status: 'rejected' } });
    expect(await readOwn(SHOP_PROPOSAL_ROUTES.getProposal.path.replace(':id', lesson.generated.id))).toEqual({ ok: true, data: {
      proposal: expectedReceipt(lesson.generated, lessonSubmitted, { ...PENDING, status: 'rejected', decisionNote: 'Keep the old name' }),
    } });

    const group = await newGroup('Rejected renames');
    const header = { 'x-proposal-group': group.id };
    const submitted: Submitted[] = [
      { operation: 'module.update', target: { kind: 'module', id: 'module-attached' }, input: { id: 'module-attached', title: 'Firing' }, groupId: group.id },
      { operation: 'lesson.update', target: { kind: 'lesson', id: 'lesson-extra' }, input: { id: 'lesson-extra', name: 'Kiln' }, groupId: group.id },
    ];
    await proposedBy(pathOf(SHOP_COURSE_ROUTES.renameModule, 'module-attached'), { title: 'Firing' }, header);
    await proposedBy(pathOf(SHOP_COURSE_ROUTES.renameLesson, 'lesson-extra'), { name: 'Kiln' }, header);
    const groupPath = SHOP_PROPOSAL_ROUTES.getGroup.path.replace(':id', group.id);
    const generated = generatedGroupSchema.parse(await readOwn(groupPath)).data.group;
    expect(await rejectChangeProposalGroup(ownerOf('acme'), { id: group.id, note: 'Not this term' }, createdDeps())).toMatchObject({ ok: true, value: { status: 'rejected' } });
    const rejected: Outcome = { ...PENDING, status: 'rejected', decisionNote: 'Not this term' };
    expect(await readOwn(groupPath)).toEqual({ ok: true, data: { group: expectedGroupReceipt(generated, 'Rejected renames', 'rejected', submitted, () => rejected) } });
    for (const [index, item] of generated.items.entries()) {
      const own = submitted[index];
      if (own === undefined) throw new Error('missing submitted item');
      expect(await readOwn(SHOP_PROPOSAL_ROUTES.getProposal.path.replace(':id', item.id))).toEqual({ ok: true, data: { proposal: expectedReceipt(item, own, rejected) } });
    }
  });

  it('answer the effect size refusal to a rename of a lesson or module whose stored effect exceeds the cap, alone and in a group, and store nothing', async () => {
    const oversized = 'n'.repeat(CHANGE_PROPOSAL_LIMITS.effectMaxBytes);
    await database.db.insert(courseLessons).values({ id: 'lesson-oversized', tenantId: 'acme', name: oversized, isPreview: false, contents: [], createdAt: T1 });
    await database.db.insert(courseModules).values([
      { id: 'module-oversized', tenantId: 'acme', courseIds: [], title: 'Loose', prefix: oversized, chapters: [], createdAt: T1 },
      { id: 'module-wide-title', tenantId: 'acme', courseIds: [], title: 't'.repeat(CHANGE_PROPOSAL_LIMITS.effectMaxBytes / 2), prefix: null, chapters: [], createdAt: T1 },
    ]);
    try {
      const group = await newGroup('Oversized renames');
      for (const [route, id, body, header] of [
        [SHOP_COURSE_ROUTES.renameLesson, 'lesson-oversized', { name: 'Glaze' }, {}],
        [SHOP_COURSE_ROUTES.renameModule, 'module-oversized', { title: 'Firing' }, {}],
        [SHOP_COURSE_ROUTES.renameLesson, 'lesson-oversized', { name: 'Glaze' }, { 'x-proposal-group': group.id }],
        [SHOP_COURSE_ROUTES.renameModule, 'module-oversized', { title: 'Firing' }, { 'x-proposal-group': group.id }],
        [SHOP_COURSE_ROUTES.renameModule, 'module-wide-title', { prefix: 'Part 2' }, {}],
      ] as const) {
        const count = await proposalCount();
        const response = await posted('course-writer', pathOf(route, id), body, header);
        expect(response.status, id).toBe(409);
        expect(await response.json()).toEqual({ ok: false, error: { code: 'conflict', message: 'The proposed change is larger than 1310720 bytes', details: { changeProposalCap: 'effect_size' } } });
        expect(await proposalCount()).toBe(count);
      }
      expect(await readOwn(SHOP_PROPOSAL_ROUTES.getGroup.path.replace(':id', group.id))).toMatchObject({ ok: true, data: { group: { status: 'open', items: [] } } });
    } finally {
      await database.db.execute(`delete from course_lessons where tenant_id = 'acme' and id = 'lesson-oversized'`);
      await database.db.execute(`delete from course_modules where tenant_id = 'acme' and id in ('module-oversized', 'module-wide-title')`);
    }
  });

  it.each([
    ['an id in the lesson rename body', SHOP_COURSE_ROUTES.renameLesson, 'lesson-extra', { id: 'lesson-paid', name: 'Glaze' }],
    ['a preview flag on a lesson rename', SHOP_COURSE_ROUTES.renameLesson, 'lesson-extra', { name: 'Glaze', isPreview: true }],
    ['a lesson rename on two lines', SHOP_COURSE_ROUTES.renameLesson, 'lesson-extra', { name: 'Glaze\nfiring' }],
    ['the stored lesson name', SHOP_COURSE_ROUTES.renameLesson, 'lesson-extra', { name: 'Extra lesson' }],
    ['a proposal reference as the lesson id', SHOP_COURSE_ROUTES.renameLesson, '$proposal:p-lesson', { name: 'Glaze' }],
    ['an empty module rename', SHOP_COURSE_ROUTES.renameModule, 'module-unattached', {}],
    ['chapters on a module rename', SHOP_COURSE_ROUTES.renameModule, 'module-unattached', { title: 'Loose', chapters: [] }],
    ['the stored module title and prefix', SHOP_COURSE_ROUTES.renameModule, 'module-unattached', { title: 'Loose', prefix: null }],
    ['a prefix with a direction override', SHOP_COURSE_ROUTES.renameModule, 'module-unattached', { prefix: 'Part\u202e' }],
  ])('answer 400 to %s and store nothing', async (_label, route, id, body) => {
    const count = await proposalCount();
    const response = await posted('course-writer', pathOf(route, id), body);
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('validation');
    expect(await proposalCount()).toBe(count);
  });

  it('refuse a second rename of the same module and a course reach item in a group that renames, naming the earlier item', async () => {
    const group = await newGroup('Renames');
    const header = { 'x-proposal-group': group.id };
    const first = await proposedBy(pathOf(SHOP_COURSE_ROUTES.renameModule, 'module-unattached'), { title: 'Loose ends' }, header);
    const count = await proposalCount();
    const again = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.renameModule, 'module-unattached'), { prefix: 'Part 3' }, header);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupItem: first.generated.id } } });
    const reach = await posted('course-writer', pathOf(SHOP_COURSE_ROUTES.updateCourse, 'course-paid'), { publiclyVisible: false }, header);
    expect(reach.status).toBe(409);
    expect(await reach.json()).toEqual({ ok: false, error: {
      code: 'conflict',
      message: 'An earlier item of this group renames a lesson or module, so no item that sets the visibility or sales address of a course, archives it or restores it can join this group; propose that course change in a separate group or on its own; nothing was stored',
      details: { changeProposalGroupItem: first.generated.id },
    } });
    expect(await proposalCount()).toBe(count);
  });

  it('answer the key an applied and a stale rename with its own input and status only', async () => {
    await seedOwnCourse('course-rename-receipts');
    const applied = await proposedBy(pathOf(SHOP_COURSE_ROUTES.renameLesson, 'course-rename-receipts-preview'), { name: 'Open preview' });
    const stale = await proposedBy(pathOf(SHOP_COURSE_ROUTES.renameModule, 'course-rename-receipts-module'), { title: 'Renamed module' });
    await database.db.execute(`update course_modules set prefix = 'Moved' where tenant_id = 'acme' and id = 'course-rename-receipts-module'`);
    expect(await approveChangeProposal(ownerOf('acme'), { id: applied.generated.id }, createdDeps())).toMatchObject({ ok: true, value: { status: 'applied' } });
    expect(await approveChangeProposal(ownerOf('acme'), { id: stale.generated.id }, createdDeps())).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await readOwn(SHOP_PROPOSAL_ROUTES.getProposal.path.replace(':id', applied.generated.id))).toEqual({ ok: true, data: {
      proposal: expectedReceipt(applied.generated, {
        operation: 'lesson.update', target: { kind: 'lesson', id: 'course-rename-receipts-preview' }, input: { id: 'course-rename-receipts-preview', name: 'Open preview' }, groupId: null,
      }, { ...PENDING, status: 'applied', appliedResourceId: 'course-rename-receipts-preview' }),
    } });
    expect(await readOwn(SHOP_PROPOSAL_ROUTES.getProposal.path.replace(':id', stale.generated.id))).toEqual({ ok: true, data: {
      proposal: expectedReceipt(stale.generated, {
        operation: 'module.update', target: { kind: 'module', id: 'course-rename-receipts-module' }, input: { id: 'course-rename-receipts-module', title: 'Renamed module' }, groupId: null,
      }, { ...PENDING, status: 'stale' }),
    } });
  });

  it('answer a conditional read of a public course page with 304 after a module rename and a rename of a lesson that is not a preview, and with the new names after a preview rename', async () => {
    await seedOwnCourse('course-public-names', { publiclyVisible: true });
    await database.db.insert(courseLessons).values({ id: 'course-public-names-paid', tenantId: 'acme', name: 'Paid', isPreview: false, contents: [], createdAt: T0 });
    await database.db.insert(courseModules).values({
      id: 'course-public-names-paid-module', tenantId: 'acme', courseIds: ['course-public-names'], title: 'Paid part', prefix: null, createdAt: T0,
      chapters: [{ id: 'course-public-names-paid-chapter', name: 'Chapter', contents: [{ id: 'course-public-names-paid-content', name: 'Paid', lessonId: 'course-public-names-paid' }] }],
    });
    const stored = await database.db.query.courseLessons.findFirst({ where: (lesson, { and, eq }) => and(eq(lesson.tenantId, 'acme'), eq(lesson.id, 'lesson-paid')) });
    if (stored === undefined) throw new Error('lesson-paid is not seeded');
    const setContents = (contents: typeof stored.contents) =>
      database.db.insert(courseLessons).values(stored).onConflictDoUpdate({ target: [courseLessons.tenantId, courseLessons.id], set: { contents } });
    await setContents([]);
    await database.db.execute(`update products set published = false where tenant_id = 'acme' and id = 'product-bundle'`);
    try {
      const path = API_PATHS.publicCourseStructure.replace(':courseId', 'course-public-names');
      const loaded = await request(path, {});
      expect(loaded.status).toBe(200);
      const etag = loaded.headers.get('etag') ?? '';
      const approved = async (route: Route, id: string, body: Record<string, string>) => {
        const proposal = await proposedBy(pathOf(route, id), body);
        expect(await approveChangeProposal(ownerOf('acme'), { id: proposal.generated.id }, createdDeps())).toMatchObject({ ok: true, value: { status: 'applied' } });
        return request(path, { 'if-none-match': etag });
      };

      expect((await approved(SHOP_COURSE_ROUTES.renameModule, 'course-public-names-module', { title: 'Firing' })).status).toBe(304);
      expect((await approved(SHOP_COURSE_ROUTES.renameLesson, 'course-public-names-paid', { name: 'Glaze' })).status).toBe(304);
      const fresh = await approved(SHOP_COURSE_ROUTES.renameLesson, 'course-public-names-preview', { name: 'Open preview' });

      expect(fresh.status).toBe(200);
      const outline = z.object({ data: z.object({ structure: z.object({ modules: z.array(z.object({
        name: z.string(), chapters: z.array(z.object({ lessons: z.array(z.object({ name: z.string() })) })),
      })) }) }) }).parse(await fresh.json());
      expect(outline.data.structure.modules.map(({ name, chapters }) => [name, chapters.flatMap(({ lessons }) => lessons.map((lesson) => lesson.name))]).sort())
        .toEqual([['Firing', ['Open preview']], ['Paid part', ['Glaze']]]);
    } finally {
      await setContents(stored.contents);
      await database.db.execute(`update products set published = true where tenant_id = 'acme' and id = 'product-bundle'`);
    }
  });
});

