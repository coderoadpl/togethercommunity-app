import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_SIGN_UP_PATH } from '#adapters/auth/create-auth.js';
import { closeDb, createDb, type Db } from '#adapters/db/client.js';
import { courseLessons, courseModules, courses, entityVersions, products, tenantAdmins, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { API_PATHS } from '#core/contract/index.js';
import type { AccessItem, Chapter } from '#core/domain/index.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const baseUrl = 'http://localhost:48730';
const password = 'lesson-delete-route-15';
const now = '2026-11-15T10:00:00.000Z';
const TENANT = 'acme';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let boundedDb: Db;
let app: ReturnType<typeof buildApp>;
let ownerToken: string;
const loggedError = vi.fn<(message: string) => void>();

const authPost = (path: string, body: unknown) => app.request(`${baseUrl}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl }, body: JSON.stringify(body),
});

beforeAll(async () => {
  database = await createTestDatabase(
    'together_lesson_delete_route_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres',
  );
  const boundedUrl = new URL(database.url);
  boundedUrl.searchParams.set('options', '-c lock_timeout=100');
  boundedDb = createDb('node-postgres', boundedUrl.toString());
  const deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost',
    BETTER_AUTH_SECRET: 'lesson-delete-route-test-secret-at-least-32-characters',
  }), { db: boundedDb, clock: { nowIso: () => now } });
  app = buildApp({ ...deps, dispatchEmail: () => undefined, logger: { ...deps.logger, error: loggedError } });

  const email = 'lesson-owner@example.test';
  const signup = await authPost(BETTER_AUTH_SIGN_UP_PATH, { name: 'Lesson Owner', email, password });
  const userId = z.object({ user: z.object({ id: z.string() }) }).parse(await signup.json()).user.id;
  await database.db.execute(`update "user" set email_verified = true where id = '${userId}'`);
  const signin = await authPost(BETTER_AUTH_PASSWORD_SIGN_IN_PATH, { email, password });
  ownerToken = z.object({ token: z.string() }).parse(await signin.json()).token;
  await database.db.insert(tenants).values({ id: TENANT, slug: TENANT, name: 'Workspace', createdAt: now });
  await database.db.insert(tenantAdmins).values({ id: 'grant-acme', tenantId: TENANT, userId, role: 'owner' });
}, 120_000);

afterAll(async () => {
  if (boundedDb) await closeDb(boundedDb);
  await database?.close();
});

const ownerRequest = async (method: string, path: string, body?: unknown) => {
  const response = await app.request(`${baseUrl}${path}`, {
    method,
    headers: { host: 'acme.localhost:48730', authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: z.unknown().parse(await response.json()) };
};

const deleteLesson = (id: string) => ownerRequest('DELETE', API_PATHS.lessonsDelete.replace(':lessonId', id));

const holdingRow = <T>(table: 'course_modules' | 'products' | 'tenants', id: string, action: () => Promise<T>): Promise<T> =>
  database.db.transaction(async (holder) => {
    await holder.execute(`select id from ${table} where id = '${id}' for no key update`);
    return action();
  });

const chaptersNaming = (lessonId: string): Chapter[] =>
  [{ id: 'chapter', name: 'Chapter', contents: [{ id: 'entry', name: 'Entry', lessonId }] }];
const emptiedChapters: Chapter[] = [{ id: 'chapter', name: 'Chapter', contents: [] }];
const listNaming = (id: string): AccessItem[] => [{ level: 'lessons', courseId: `${id}-course`, lessonIds: [id] }];

const seedLesson = async (id: string, isPreview = false): Promise<void> => {
  await database.db.insert(courses).values({ id: `${id}-course`, tenantId: TENANT, name: 'Course', description: '', moduleOrder: [`${id}-module`], publiclyVisible: true, createdAt: now });
  await database.db.insert(courseModules).values(['module', 'module-second'].map((suffix) => ({
    id: `${id}-${suffix}`, tenantId: TENANT, courseIds: [`${id}-course`], title: 'Module', chapters: chaptersNaming(id), createdAt: now,
  })));
  await database.db.insert(courseLessons).values({ id, tenantId: TENANT, name: 'Lesson', isPreview, contents: [], createdAt: now });
  await database.db.insert(products).values(['product', 'product-second'].map((suffix) => ({
    id: `${id}-${suffix}`, tenantId: TENANT, type: 'course' as const, slug: `${id}-${suffix}`, title: 'Product', description: '',
    priceCents: 1000, currency: 'PLN' as const, vatRate: 23 as const, published: false, accessItems: listNaming(id), createdAt: now,
  })));
};

const stored = async (id: string) => {
  const lessonRows = await database.db.select().from(courseLessons);
  const moduleRows = await database.db.select().from(courseModules);
  const productRows = await database.db.select().from(products);
  const versionRows = await database.db.select().from(entityVersions);
  return {
    lessons: lessonRows.filter((row) => row.id === id).length,
    modules: ['module', 'module-second'].map((suffix) => moduleRows.find((row) => row.id === `${id}-${suffix}`)?.chapters),
    products: ['product', 'product-second'].map((suffix) => productRows.find((row) => row.id === `${id}-${suffix}`)?.accessItems),
    versioned: versionRows.map((row) => row.entityId).filter((entityId) => entityId.startsWith(`${id}-`)).sort(),
  };
};

const deletedAnswer = (id: string) => ({ status: 200, body: { ok: true, data: { references: expect.objectContaining({ lessonId: id }) } } });

describe('the lesson deletion answer after the deletion is stored', () => {
  it('answers success and names the product whose list stays, when that product is locked', async () => {
    await seedLesson('busy-product');

    expect(await holdingRow('products', 'busy-product-product', () => deleteLesson('busy-product'))).toEqual(deletedAnswer('busy-product'));

    expect(await stored('busy-product')).toEqual({
      lessons: 0,
      modules: [emptiedChapters, emptiedChapters],
      products: [listNaming('busy-product'), []],
      versioned: ['busy-product-module', 'busy-product-module-second', 'busy-product-product-second'],
    });
    expect(loggedError).toHaveBeenCalledWith(expect.stringContaining('product "busy-product-product"'));
    expect(await ownerRequest('GET', API_PATHS.productsAccessIssues)).toMatchObject({
      status: 200, body: { data: { issues: [{ productId: 'busy-product-product', missingLessonIds: ['busy-product'] }] } },
    });
    expect((await deleteLesson('busy-product')).status).toBe(404);
  });

  it('answers success and cleans every other place, when a module that names the lesson is locked', async () => {
    await seedLesson('busy-module');

    expect(await holdingRow('course_modules', 'busy-module-module', () => deleteLesson('busy-module'))).toEqual(deletedAnswer('busy-module'));

    expect(await stored('busy-module')).toEqual({
      lessons: 0,
      modules: [chaptersNaming('busy-module'), emptiedChapters],
      products: [[], []],
      versioned: ['busy-module-module-second', 'busy-module-product', 'busy-module-product-second'],
    });
    expect(loggedError).toHaveBeenCalledWith(expect.stringContaining('module "busy-module-module"'));
    const saveChapters = (chapters: Chapter[]) => ownerRequest('POST', API_PATHS.modulesUpdate, { id: 'busy-module-module', chapters });
    expect(await saveChapters(chaptersNaming('busy-module'))).toMatchObject({ status: 400, body: { error: { code: 'validation' } } });
    expect((await saveChapters(emptiedChapters)).status).toBe(200);
    expect((await deleteLesson('busy-module')).status).toBe(404);
  });

  it('answers success and cleans modules and products, when the content version of a preview lesson cannot be moved', async () => {
    await seedLesson('busy-version', true);

    expect(await holdingRow('tenants', TENANT, () => deleteLesson('busy-version'))).toEqual(deletedAnswer('busy-version'));

    expect(await stored('busy-version')).toMatchObject({ lessons: 0, modules: [emptiedChapters, emptiedChapters], products: [[], []] });
    expect(loggedError).toHaveBeenCalledWith(expect.stringContaining('content version'));
    expect((await deleteLesson('busy-version')).status).toBe(404);
  });

  it('answers an internal error and stops the cleanup, when a module write fails for another reason than a lock', async () => {
    await seedLesson('broken-module');
    await database.db.execute(`
      create function refuse_broken_module() returns trigger language plpgsql as $$ begin raise exception 'injected module failure'; end $$;
      create trigger refuse_broken_module before update on course_modules
        for each row when (old.id like 'broken-module-%') execute function refuse_broken_module();
    `);

    expect(await deleteLesson('broken-module')).toMatchObject({ status: 500, body: { error: { code: 'internal' } } });

    expect(await stored('broken-module')).toEqual({
      lessons: 0,
      modules: [chaptersNaming('broken-module'), chaptersNaming('broken-module')],
      products: [listNaming('broken-module'), listNaming('broken-module')],
      versioned: [],
    });
    expect((await deleteLesson('broken-module')).status).toBe(404);
  });
});
