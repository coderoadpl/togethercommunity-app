import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { ImportAuthGateway } from '#adapters/auth/import-credential.js';

import type { Db } from './client.js';
import { runImport, type TenantBundle } from './importer.js';
import { createLockWaitWatch } from './lock-wait-test-helpers.js';
import {
  courseLessons,
  courseModules,
  courses,
  memberCourseProgress,
  members,
  productGrants,
  products,
  tenants,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-01T00:00:00.000Z';
const ACME = 'import-scope-acme';
const STUDIO = 'import-scope-studio';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);

const unused = (): never => { throw new Error('A bundle without users needs no accounts'); };
const gateway: ImportAuthGateway = { ensureImportedUser: unused, inspectImportedUser: unused };

const bundleOf = (entries: Partial<TenantBundle>): TenantBundle => ({
  users: [], courses: [], modules: [], lessons: [], products: [], members: [], grants: [], progress: [], ...entries,
});

const importIntoAcme = async (db: Db, entries: Partial<TenantBundle>) => {
  const { tenants: [result], verification } = await runImport(db, gateway, [
    { tenant: { bundleSlug: 'acme', tenantId: ACME, tenantSlug: 'acme', tenantName: 'Acme', created: false }, bundle: bundleOf(entries) },
  ], { apply: true, nowIso: () => now, emailHmac: { compute: (_tenantId, email) => email } });
  const verified = verification?.tenants[0];
  if (result === undefined || verified === undefined) throw new Error('The import reported no workspace');
  return { kinds: result.kinds, verified };
};

type Row = { id: string; legacyId?: string | null };
const rowOf = (tenantId: string, { id, legacyId = null }: Row) => ({ id, tenantId, legacyId, createdAt: now });

const seedCourse = async (tenantId: string, row: Row, values: Partial<typeof courses.$inferInsert> = {}): Promise<void> => {
  await database.db.insert(courses).values({ ...rowOf(tenantId, row), name: 'Course', description: '', ...values });
};
const seedModule = async (tenantId: string, row: Row, values: Partial<typeof courseModules.$inferInsert> = {}): Promise<void> => {
  await database.db.insert(courseModules).values({ ...rowOf(tenantId, row), title: 'Module', ...values });
};
const seedLesson = async (tenantId: string, row: Row): Promise<void> => {
  await database.db.insert(courseLessons).values({ ...rowOf(tenantId, row), name: 'Lesson' });
};
const seedProduct = async (tenantId: string, row: Row, values: Partial<typeof products.$inferInsert> = {}): Promise<void> => {
  await database.db.insert(products).values({
    ...rowOf(tenantId, row), slug: 'stored', title: 'Stored', description: '', priceCents: 0, currency: 'PLN', ...values,
  });
};
const seedMember = async (tenantId: string, row: Row): Promise<void> => {
  await database.db.insert(members).values({ ...rowOf(tenantId, row), userId: 'user-a', email: 'member@example.com' });
};

const courseEntry = (legacyId: string, moduleOrder: string[] = []) =>
  ({ legacyId, name: 'Course', description: '', imageUrl: null, moduleOrder });
const memberEntry = { legacyId: 'legacy-member', email: 'member@example.com', displayName: null };
const productEntry = { legacyId: 'legacy-product', title: 'Bundled', accessItems: [{ level: 'course' as const, courseId: 'legacy-course' }] };
const grantEntry = {
  legacyId: 'legacy-grant', memberLegacyId: 'legacy-member', productLegacyId: 'legacy-product', startsAt: null, expiresAt: null,
};
const progressEntry = {
  legacyId: 'legacy-progress', userLegacyId: 'legacy-member', courseLegacyId: 'legacy-course',
  lastViewedLessonId: null, lastViewedModuleId: null, lastViewedChapterId: null, completedLessonIds: [], updatedAt: now,
};

const storedRows = async (
  table: typeof courses | typeof courseModules | typeof courseLessons | typeof products | typeof members | typeof productGrants,
  tenantId: string,
) => database.db.select({ id: table.id, legacyId: table.legacyId }).from(table).where(eq(table.tenantId, tenantId));

beforeAll(async () => {
  database = await createTestDatabase('together_import_scope', baseDatabaseUrl);
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  await database.db.delete(productGrants);
  await database.db.delete(tenants);
  await database.db.insert(tenants).values([
    { id: ACME, slug: 'acme', name: 'Acme', createdAt: now },
    { id: STUDIO, slug: 'studio', name: 'Studio', createdAt: now },
  ]);
});

describe('planning beside a workspace that already holds the same legacy ids', () => {
  it('gives a new course its own id', async () => {
    await seedCourse(STUDIO, { id: 'studio-row', legacyId: 'legacy-a' });
    await importIntoAcme(database.db, { courses: [courseEntry('legacy-a')] });
    expect(await storedRows(courses, ACME)).toEqual([{ id: 'legacy-a', legacyId: 'legacy-a' }]);
  });

  it('gives a new module its own id', async () => {
    await seedModule(STUDIO, { id: 'studio-row', legacyId: 'legacy-a' });
    await importIntoAcme(database.db, {
      modules: [{ legacyId: 'legacy-a', courseLegacyIds: [], title: 'Module', prefix: null, chapters: [] }],
    });
    expect(await storedRows(courseModules, ACME)).toEqual([{ id: 'legacy-a', legacyId: 'legacy-a' }]);
  });

  it('gives a new lesson its own id', async () => {
    await seedLesson(STUDIO, { id: 'studio-row', legacyId: 'legacy-a' });
    await importIntoAcme(database.db, { lessons: [{ legacyId: 'legacy-a', name: 'Lesson', contents: [] }] });
    expect(await storedRows(courseLessons, ACME)).toEqual([{ id: 'legacy-a', legacyId: 'legacy-a' }]);
  });

  it('creates a new product', async () => {
    await seedProduct(STUDIO, { id: 'studio-row', legacyId: 'legacy-a' });
    await importIntoAcme(database.db, { products: [{ legacyId: 'legacy-a', title: 'Bundled', accessItems: [] }] });
    expect(await storedRows(products, ACME)).toEqual([{ id: 'legacy-a', legacyId: 'legacy-a' }]);
  });

  it('creates a new member', async () => {
    await seedMember(STUDIO, { id: 'studio-row', legacyId: 'legacy-member' });
    await importIntoAcme(database.db, { members: [memberEntry] });
    expect(await storedRows(members, ACME)).toEqual([{ id: 'legacy-member', legacyId: 'legacy-member' }]);
  });

  it('creates a new grant', async () => {
    for (const tenantId of [ACME, STUDIO]) {
      await seedMember(tenantId, { id: 'row-member', legacyId: 'legacy-member' });
      await seedProduct(tenantId, { id: 'row-product', legacyId: 'legacy-product' });
    }
    await database.db.insert(productGrants).values({
      ...rowOf(STUDIO, { id: 'studio-row', legacyId: 'legacy-grant' }), memberId: 'row-member', productId: 'row-product', source: 'manual',
    });
    await importIntoAcme(database.db, { members: [memberEntry], products: [productEntry], grants: [grantEntry] });
    expect(await storedRows(productGrants, ACME)).toEqual([{ id: 'legacy-grant', legacyId: 'legacy-grant' }]);
  });

  it('creates new progress', async () => {
    for (const tenantId of [ACME, STUDIO]) {
      await seedMember(tenantId, { id: 'row-member', legacyId: 'legacy-member' });
      await seedCourse(tenantId, { id: 'row-course', legacyId: 'legacy-course' });
    }
    await database.db.insert(memberCourseProgress).values({
      id: 'studio-row', tenantId: STUDIO, memberId: 'row-member', courseId: 'row-course', completedLessonIds: ['studio-lesson'], updatedAt: now,
    });
    await importIntoAcme(database.db, { members: [memberEntry], courses: [courseEntry('legacy-course')], progress: [progressEntry] });
    expect(await database.db.select().from(memberCourseProgress).where(eq(memberCourseProgress.tenantId, ACME)))
      .toMatchObject([{ id: 'legacy-progress', memberId: 'row-member', courseId: 'row-course', completedLessonIds: [] }]);
  });
});

describe('writing products beside a workspace that holds the same row ids', () => {
  it('ignores that the other workspace archived its course', async () => {
    await seedCourse(ACME, { id: 'row-course', legacyId: 'legacy-course' });
    await seedCourse(STUDIO, { id: 'row-course', legacyId: 'legacy-course' }, { archivedAt: now });
    await importIntoAcme(database.db, { courses: [courseEntry('legacy-course')], products: [productEntry] });
    expect(await database.db.select().from(products).where(eq(products.tenantId, ACME)))
      .toMatchObject([{ id: 'legacy-product', accessItems: [{ level: 'course', courseId: 'row-course' }] }]);
  });

  it('leaves the product of the other workspace unchanged', async () => {
    for (const tenantId of [ACME, STUDIO]) await seedProduct(tenantId, { id: 'row-product', legacyId: 'legacy-product' });
    await importIntoAcme(database.db, { products: [{ ...productEntry, accessItems: [] }] });
    const titles = await database.db.select({ tenantId: products.tenantId, title: products.title }).from(products);
    expect(Object.fromEntries(titles.map((row) => [row.tenantId, row.title]))).toEqual({ [ACME]: 'Bundled', [STUDIO]: 'Stored' });
  });
});

describe('checking the import beside a workspace that holds the same rows', () => {
  it('counts no product of the other workspace', async () => {
    await seedProduct(STUDIO, { id: 'studio-row', legacyId: 'studio-only' });
    const { verified } = await importIntoAcme(database.db, { products: [{ ...productEntry, accessItems: [] }] });
    expect(verified.counts.find((count) => count.kind === 'products')).toMatchObject({ matchedInDb: 1, extraLegacyInDb: 0, pass: true });
  });

  it('does not find progress through the course of the other workspace', async () => {
    for (const tenantId of [ACME, STUDIO]) {
      await seedMember(tenantId, { id: 'row-member', legacyId: 'legacy-member' });
      await seedCourse(tenantId, { id: 'row-course', legacyId: 'legacy-course' });
    }
    const { verified } = await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault: 'read committed',
      hold: (tx) => tx.update(courses).set({ legacyId: null }).where(and(eq(courses.tenantId, ACME), eq(courses.id, 'row-course'))),
      take: (db) => importIntoAcme(db, { members: [memberEntry], courses: [courseEntry('legacy-course')], progress: [progressEntry] }),
    });
    expect(await database.db.select().from(memberCourseProgress).where(eq(memberCourseProgress.tenantId, ACME))).toHaveLength(1);
    expect(verified.counts.find((count) => count.kind === 'progress')).toMatchObject({ expectedInDb: 1, matchedInDb: 0, pass: false });
  });

  it('does not find a lesson through the other workspace', async () => {
    const chaptersWith = (lessonId: string) => [{ id: 'chapter-a', name: 'Chapter', contents: [{ id: 'content-a', name: 'Lesson', lessonId }] }];
    for (const tenantId of [ACME, STUDIO]) {
      await seedMember(tenantId, { id: 'row-member', legacyId: 'legacy-member' });
      await seedCourse(tenantId, { id: 'row-course', legacyId: 'legacy-course' }, { moduleOrder: ['row-module'] });
      await seedModule(tenantId, { id: 'row-module', legacyId: 'legacy-module' }, { courseIds: ['row-course'], chapters: chaptersWith('row-lesson') });
      await seedLesson(tenantId, { id: 'row-lesson', legacyId: 'legacy-lesson' });
    }
    const { verified } = await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault: 'read committed',
      hold: (tx) => tx.update(courseLessons).set({ legacyId: null }).where(and(eq(courseLessons.tenantId, ACME), eq(courseLessons.id, 'row-lesson'))),
      take: (db) => importIntoAcme(db, {
        members: [memberEntry],
        courses: [courseEntry('legacy-course', ['legacy-module'])],
        modules: [{ legacyId: 'legacy-module', courseLegacyIds: ['legacy-course'], title: 'Module', prefix: null, chapters: chaptersWith('legacy-lesson') }],
        lessons: [{ legacyId: 'legacy-lesson', name: 'Lesson', contents: [] }],
        products: [productEntry],
        grants: [grantEntry],
      }),
    });
    expect(verified.spotChecks).toMatchObject([{ lessonLegacyId: 'legacy-lesson', expectedAccessible: true, actual: 'lesson-not-imported', pass: false }]);
  });
});
