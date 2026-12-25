import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { ImportAuthGateway } from '#adapters/auth/import-credential.js';

import { runImport, type ImportTarget, type TenantBundle } from './importer.js';
import * as schema from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const { courseLessons, courseModules, courses, memberCourseProgress, memberEvents, members, productGrants, products, tenants } = schema;

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-01T00:00:00.000Z';
const KINDS = ['courses', 'modules', 'lessons', 'products', 'members', 'grants', 'progress'] as const;
type Kind = (typeof KINDS)[number];

const ACME = { bundleSlug: 'acme', tenantId: 'import-row-ids-acme', tenantSlug: 'acme', tenantName: 'Acme', created: false };
const STUDIO = { bundleSlug: 'studio', tenantId: 'import-row-ids-studio', tenantSlug: 'studio', tenantName: 'Studio', created: false };
type Workspace = typeof ACME;

const LEGACY_ID = 'legacy-a';
const PREFIXED_ID = 'acme-legacy-a';
const NO_FREE_ID = `Cannot allocate a row id for legacyId ${LEGACY_ID}`;

const tableOf = {
  courses,
  modules: courseModules,
  lessons: courseLessons,
  products,
  members,
  grants: productGrants,
  progress: memberCourseProgress,
} as const;

let database: Awaited<ReturnType<typeof createTestDatabase>>;

const unused = (): never => { throw new Error('A bundle without users needs no accounts'); };
const gateway: ImportAuthGateway = { ensureImportedUser: unused, inspectImportedUser: unused };

const linkedBundle = (changedIds: Partial<Record<Kind, string>> = {}): TenantBundle => {
  const idOf = (kind: Kind): string => changedIds[kind] ?? LEGACY_ID;
  return {
    users: [],
    courses: [{ legacyId: idOf('courses'), name: 'Course', description: '', imageUrl: null, moduleOrder: [idOf('modules')] }],
    modules: [{
      legacyId: idOf('modules'),
      courseLegacyIds: [idOf('courses')],
      title: 'Module',
      prefix: null,
      chapters: [{ id: 'chapter-a', name: 'Chapter', contents: [{ id: 'content-a', name: 'Lesson', lessonId: idOf('lessons') }] }],
    }],
    lessons: [{ legacyId: idOf('lessons'), name: 'Lesson', contents: [{ type: 'html', html: '<p>Lesson</p>' }] }],
    products: [{ legacyId: idOf('products'), title: 'Product', accessItems: [{ level: 'course', courseId: idOf('courses') }] }],
    members: [{ legacyId: idOf('members'), email: 'learner@example.com', displayName: 'Learner' }],
    grants: [{
      legacyId: idOf('grants'), memberLegacyId: idOf('members'), productLegacyId: idOf('products'), startsAt: now, expiresAt: null,
    }],
    progress: [{
      legacyId: idOf('progress'),
      userLegacyId: idOf('members'),
      courseLegacyId: idOf('courses'),
      lastViewedLessonId: idOf('lessons'),
      lastViewedModuleId: idOf('modules'),
      lastViewedChapterId: 'chapter-a',
      completedLessonIds: [idOf('lessons')],
      updatedAt: now,
    }],
  };
};

const insertNativeRow = async (kind: Kind, { tenantId }: Workspace, id: string): Promise<void> => {
  const { db } = database;
  const holderId = `holder-of-${id}`;
  const insertCourse = (courseId: string) =>
    db.insert(courses).values({ id: courseId, tenantId, name: 'Native', description: '', moduleOrder: [], createdAt: now });
  const insertProduct = (productId: string) =>
    db.insert(products).values({
      id: productId, tenantId, slug: `native-${productId}`, title: 'Native', description: '', priceCents: 0, currency: 'PLN', published: false, accessItems: [], createdAt: now,
    });
  const insertMember = (memberId: string) =>
    db.insert(members).values({ id: memberId, tenantId, userId: `user-of-${memberId}`, email: `${memberId}@example.com`, createdAt: now });

  if (kind === 'courses') await insertCourse(id);
  if (kind === 'modules') await db.insert(courseModules).values({ id, tenantId, title: 'Native', courseIds: [], chapters: [], createdAt: now });
  if (kind === 'lessons') await db.insert(courseLessons).values({ id, tenantId, name: 'Native', contents: [], createdAt: now });
  if (kind === 'products') await insertProduct(id);
  if (kind === 'members') await insertMember(id);
  if (kind === 'grants') {
    await insertMember(holderId);
    await insertProduct(holderId);
    await db.insert(productGrants).values({ id, tenantId, memberId: holderId, productId: holderId, startsAt: now, source: 'manual', createdAt: now });
  }
  if (kind === 'progress') {
    await insertMember(holderId);
    await insertCourse(holderId);
    await db.insert(memberCourseProgress).values({ id, tenantId, memberId: holderId, courseId: holderId, completedLessonIds: [], updatedAt: now });
  }
};

const rowsOf = async (kind: Kind, { tenantId }: Workspace) => {
  const table = tableOf[kind];
  return database.db.select().from(table).where(eq(table.tenantId, tenantId)).orderBy(asc(table.id));
};

const idsOf = async (kind: Kind, workspace: Workspace): Promise<string[]> =>
  (await rowsOf(kind, workspace)).map((row) => row.id).filter((id) => !id.startsWith('holder-of-'));

const importBundles = (targets: ImportTarget[], apply = true) =>
  runImport(database.db, gateway, targets, { apply, nowIso: () => now, emailHmac: { compute: (_tenantId, email) => email } });

beforeAll(async () => {
  database = await createTestDatabase('together_import_row_ids', baseDatabaseUrl);
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  await database.db.delete(productGrants);
  await database.db.delete(memberEvents);
  await database.db.delete(tenants);
  await database.db.insert(tenants).values([ACME, STUDIO].map(({ tenantId, tenantSlug, tenantName }) =>
    ({ id: tenantId, slug: tenantSlug, name: tenantName, createdAt: now })));
});

describe.each(KINDS)('row ids a bundle import gives to new %s', (kind) => {
  it.each([
    ['the legacy id', [LEGACY_ID]],
    ['the legacy id and the id prefixed with the slug', [LEGACY_ID, PREFIXED_ID]],
  ])('keep the legacy id when another workspace holds %s', async (_held, heldIds) => {
    for (const id of heldIds) await insertNativeRow(kind, STUDIO, id);
    const studioRows = await rowsOf(kind, STUDIO);
    const result = await importBundles([{ tenant: ACME, bundle: linkedBundle() }]);
    expect(await idsOf(kind, ACME)).toEqual([LEGACY_ID]);
    expect(result.verification?.pass).toBe(true);
    expect(await rowsOf(kind, STUDIO)).toEqual(studioRows);
  });

  it('keep the legacy id in every workspace one run imports into', async () => {
    const result = await importBundles([ACME, STUDIO].map((tenant) => ({ tenant, bundle: linkedBundle() })));
    expect(await idsOf(kind, ACME)).toEqual([LEGACY_ID]);
    expect(await idsOf(kind, STUDIO)).toEqual([LEGACY_ID]);
    expect(result.verification?.pass).toBe(true);
  });

  it('get the slug prefix when a row of the same workspace holds the legacy id', async () => {
    await insertNativeRow(kind, ACME, LEGACY_ID);
    const result = await importBundles([{ tenant: ACME, bundle: linkedBundle() }]);
    expect(await idsOf(kind, ACME)).toEqual([PREFIXED_ID, LEGACY_ID]);
    expect(result.verification?.pass).toBe(true);
  });

  it('are refused when rows of the same workspace hold both ids', async () => {
    await insertNativeRow(kind, ACME, LEGACY_ID);
    await insertNativeRow(kind, ACME, PREFIXED_ID);
    await expect(importBundles([{ tenant: ACME, bundle: linkedBundle() }])).rejects.toThrow(NO_FREE_ID);
  });

  it.each([['a dry run', false], ['an import', true]])('are refused by %s when an earlier bundle for the same workspace takes the last free id', async (_mode, apply) => {
    await insertNativeRow(kind, ACME, LEGACY_ID);
    await expect(importBundles([
      { tenant: ACME, bundle: linkedBundle({ [kind]: PREFIXED_ID }) },
      { tenant: ACME, bundle: linkedBundle() },
    ], apply)).rejects.toThrow(NO_FREE_ID);
  });

  it('do not replace the prefixed id of a row imported before', async () => {
    await insertNativeRow(kind, STUDIO, LEGACY_ID);
    await insertNativeRow(kind, ACME, LEGACY_ID);
    await importBundles([{ tenant: ACME, bundle: linkedBundle() }]);
    const table = tableOf[kind];
    await database.db.delete(table).where(and(eq(table.tenantId, ACME.tenantId), eq(table.id, LEGACY_ID)));
    const result = await importBundles([{ tenant: ACME, bundle: linkedBundle() }]);
    expect(result.tenants[0]?.kinds.find((report) => report.kind === kind)).toMatchObject({ create: 0, update: 0, skip: 1 });
    expect(await idsOf(kind, ACME)).toEqual([PREFIXED_ID]);
    expect(result.verification?.pass).toBe(true);
  });
});
