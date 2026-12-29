import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CourseStructureRepository } from '#core/server/index.js';

import { createCourseStructureRepository } from './course-structure.js';
import * as schema from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-01T00:00:00.000Z';
const ACME = 'lesson-placement-acme';
const STUDIO = 'lesson-placement-studio';

type PlacementRead = 'lessonPlacement' | 'lessonContentForProposal' | 'lessonPreviewForProposal';

const FORMER_LESSON_FILTER = `exists (
  select 1
  from jsonb_array_elements("course_modules"."chapters") as chapter(value)
  cross join lateral jsonb_array_elements(coalesce(chapter.value->'contents', '[]'::jsonb)) as content(value)
  where content.value->>'lessonId' = $2
)`;

const FORMER_STATEMENTS: Record<PlacementRead, string> = {
  lessonPlacement: `
    select distinct "courses"."id", "courses"."publicly_visible", "courses"."archived_at" from "courses"
    inner join "course_modules" on ("course_modules"."tenant_id" = "courses"."tenant_id" and "course_modules"."course_ids" @> jsonb_build_array("courses"."id"))
    where ("courses"."tenant_id" = $1 and ${FORMER_LESSON_FILTER})
    order by "courses"."id"`,
  lessonContentForProposal: `
    select distinct "courses"."id" from "courses"
    inner join "course_modules" on ("course_modules"."tenant_id" = "courses"."tenant_id" and "course_modules"."course_ids" @> jsonb_build_array("courses"."id"))
    where ("courses"."tenant_id" = $1 and "courses"."publicly_visible" = true and "courses"."archived_at" is null and ${FORMER_LESSON_FILTER})
    order by "courses"."id"`,
  lessonPreviewForProposal: `
    select "course_modules"."id", "courses"."id", "courses"."publicly_visible", "courses"."archived_at" from "course_modules"
    inner join "courses" on ("courses"."tenant_id" = "course_modules"."tenant_id" and "course_modules"."course_ids" @> jsonb_build_array("courses"."id"))
    where ("course_modules"."tenant_id" = $1 and ${FORMER_LESSON_FILTER})
    order by "courses"."id", "course_modules"."id"`,
};

const READS = ['lessonPlacement', 'lessonContentForProposal', 'lessonPreviewForProposal'] as const satisfies readonly PlacementRead[];

type Statement = { query: string; params: unknown[] };

const openDatabase = async (name: string) => {
  const database = await createTestDatabase(name, baseDatabaseUrl);
  const pool = new pg.Pool({ connectionString: database.url });
  return { database, pool, close: async () => { await pool.end(); await database.close(); } };
};

const formerStatement = (read: PlacementRead, tenantId: string, lessonId: string): Statement =>
  ({ query: FORMER_STATEMENTS[read], params: [tenantId, lessonId] });

const currentStatement = async (pool: pg.Pool, read: PlacementRead, tenantId: string, lessonId: string): Promise<Statement> => {
  const statements: Statement[] = [];
  const repository: CourseStructureRepository = createCourseStructureRepository(drizzle(pool, { schema, logger: {
    logQuery: (query, params) => { if (/(?:from|join) "courses"/.test(query)) statements.push({ query, params }); },
  } }));
  await repository[read](tenantId, lessonId);
  const [statement] = statements;
  if (statement === undefined || statements.length !== 1) throw new Error(`${read} must read the placing courses in one statement`);
  return statement;
};

const rowsOf = async (pool: pg.Pool, { query, params }: Statement): Promise<unknown[][]> =>
  (await pool.query<unknown[]>({ text: query, values: params, rowMode: 'array' })).rows;

describe('rows of the lesson placement reads', () => {
  let opened: Awaited<ReturnType<typeof openDatabase>>;

  const chapter = (id: string, lessonIds: string[]) =>
    ({ id, name: id, contents: lessonIds.map((lessonId, index) => ({ id: `${id}-${String(index)}`, name: lessonId, lessonId })) });

  beforeAll(async () => {
    opened = await openDatabase('together_lesson_placement_rows');
    const { db } = opened.database;
    const course = (tenantId: string, id: string, publiclyVisible: boolean, archivedAt: string | null) =>
      ({ id, tenantId, name: id, description: '', publiclyVisible, archivedAt, createdAt: now });
    const module = (tenantId: string, id: string, courseIds: string[], chapters: ReturnType<typeof chapter>[]) =>
      ({ id, tenantId, courseIds, title: id, chapters, createdAt: now });
    await db.insert(schema.tenants).values([
      { id: ACME, slug: 'acme', name: 'Acme', createdAt: now },
      { id: STUDIO, slug: 'studio', name: 'Studio', createdAt: now },
    ]);
    await db.insert(schema.courses).values([
      course(ACME, 'hidden', false, null),
      course(ACME, 'hidden-archived', false, now),
      course(ACME, 'public', true, null),
      course(ACME, 'public-archived', true, now),
      course(ACME, 'public-second', true, null),
      course(STUDIO, 'public', true, null),
      course(STUDIO, 'studio-only', true, null),
    ]);
    const lessonIds = ['unplaced', 'one-module', 'many-modules', 'many-courses', 'repeated', 'detached', 'unknown-course', 'shared-id', 'studio-placed'];
    await db.insert(schema.courseLessons).values([ACME, STUDIO].flatMap((tenantId) =>
      lessonIds.map((id) => ({ id, tenantId, name: id, createdAt: now }))));
    await db.insert(schema.courseModules).values([
      module(ACME, 'm-without-chapters', ['public', 'hidden'], []),
      module(ACME, 'm-empty-chapter', ['public'], [chapter('empty', [])]),
      module(ACME, 'm-one', ['public'], [chapter('first', ['other']), chapter('second', ['other', 'one-module'])]),
      module(ACME, 'm-many-b', ['public'], [chapter('first', ['many-modules'])]),
      module(ACME, 'm-many-a', ['public'], [chapter('first', ['many-modules', 'many-courses'])]),
      module(ACME, 'm-every-status', ['public-archived', 'hidden', 'public-second', 'hidden-archived'], [chapter('first', ['many-courses'])]),
      module(ACME, 'm-repeated', ['public'], [chapter('first', ['repeated', 'repeated']), chapter('second', ['repeated'])]),
      module(ACME, 'm-detached', [], [chapter('first', ['detached'])]),
      module(ACME, 'm-unknown-course', ['studio-only'], [chapter('first', ['unknown-course'])]),
      module(ACME, 'm-shared', ['hidden'], [chapter('first', ['shared-id'])]),
      module(STUDIO, 'm-shared', ['public', 'studio-only'], [chapter('first', ['shared-id', 'studio-placed'])]),
    ]);
    await opened.pool.query(`
      insert into course_modules (id, tenant_id, course_ids, title, chapters, created_at)
      values ('m-chapter-without-contents', $1, '["public"]', 'Module', '[{"id":"bare","name":"Bare"}]', $2)`, [ACME, now]);
  });
  afterAll(async () => { await opened?.close(); });

  it.each<{ lesson: string; tenantId: string; lessonId: string; pairs: [moduleId: string, courseId: string][]; publicCourses: string[] }>([
    { lesson: 'placed in no module', tenantId: ACME, lessonId: 'unplaced', pairs: [], publicCourses: [] },
    { lesson: 'placed in one module', tenantId: ACME, lessonId: 'one-module', pairs: [['m-one', 'public']], publicCourses: ['public'] },
    {
      lesson: 'placed in several modules of one course', tenantId: ACME, lessonId: 'many-modules',
      pairs: [['m-many-a', 'public'], ['m-many-b', 'public']], publicCourses: ['public'],
    },
    {
      lesson: 'placed in several courses of every status', tenantId: ACME, lessonId: 'many-courses',
      pairs: [
        ['m-every-status', 'hidden'], ['m-every-status', 'hidden-archived'], ['m-many-a', 'public'],
        ['m-every-status', 'public-archived'], ['m-every-status', 'public-second'],
      ],
      publicCourses: ['public', 'public-second'],
    },
    { lesson: 'repeated inside one module', tenantId: ACME, lessonId: 'repeated', pairs: [['m-repeated', 'public']], publicCourses: ['public'] },
    { lesson: 'placed in a module of no course', tenantId: ACME, lessonId: 'detached', pairs: [], publicCourses: [] },
    { lesson: 'placed in a module naming a course of another workspace', tenantId: ACME, lessonId: 'unknown-course', pairs: [], publicCourses: [] },
    { lesson: 'sharing its identifier with a lesson of another workspace', tenantId: ACME, lessonId: 'shared-id', pairs: [['m-shared', 'hidden']], publicCourses: [] },
    {
      lesson: 'sharing its identifier, read from the other workspace', tenantId: STUDIO, lessonId: 'shared-id',
      pairs: [['m-shared', 'public'], ['m-shared', 'studio-only']], publicCourses: ['public', 'studio-only'],
    },
    { lesson: 'placed only in another workspace', tenantId: ACME, lessonId: 'studio-placed', pairs: [], publicCourses: [] },
  ])('are the former rows for a lesson $lesson', async ({ tenantId, lessonId, pairs, publicCourses }) => {
    const { pool } = opened;
    const currentRows = async (read: PlacementRead) => rowsOf(pool, await currentStatement(pool, read, tenantId, lessonId));
    const current: Record<PlacementRead, unknown[][]> = {
      lessonPlacement: await currentRows('lessonPlacement'),
      lessonContentForProposal: await currentRows('lessonContentForProposal'),
      lessonPreviewForProposal: await currentRows('lessonPreviewForProposal'),
    };
    for (const read of READS) {
      expect(current[read], read).toEqual(await rowsOf(pool, formerStatement(read, tenantId, lessonId)));
    }
    expect(current.lessonPreviewForProposal.map(([moduleId, courseId]) => [moduleId, courseId])).toEqual(pairs);
    expect(current.lessonPlacement.map(([courseId]) => courseId)).toEqual([...new Set(pairs.map(([, courseId]) => courseId))]);
    expect(current.lessonContentForProposal).toEqual(publicCourses.map((courseId) => [courseId]));
  });
});

describe('plan of the lesson placement reads', () => {
  const COURSES = 20;
  const MODULES = 60;
  let opened: Awaited<ReturnType<typeof openDatabase>>;

  type Plan = { 'Plans'?: Plan[]; 'Actual Loops': number; 'Parent Relationship'?: string };
  const plansOf = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(plansOf)];

  const lessonFilterRuns = async ({ query, params }: Statement): Promise<number> => {
    const result = await opened.pool.query<{ 'QUERY PLAN': [{ Plan: Plan }] }>(`explain (analyze, timing off, format json) ${query}`, params);
    const plan = result.rows[0]?.['QUERY PLAN'][0].Plan;
    if (plan === undefined) throw new Error('Expected a query plan');
    const filters = plansOf(plan).filter((node) => node['Parent Relationship'] === 'SubPlan');
    if (filters.length === 0) throw new Error('Expected the lesson filter in the query plan');
    return filters.reduce((runs, node) => runs + node['Actual Loops'], 0);
  };

  const analysedTables = async (): Promise<number> => {
    const result = await opened.pool.query<{ relname: string }>(
      `select relname from pg_class where oid in ('courses'::regclass, 'course_modules'::regclass) and reltuples >= 0`,
    );
    return result.rows.length;
  };

  beforeAll(async () => {
    opened = await openDatabase('together_lesson_placement_plan');
    // An automatic ANALYZE between the inserts and the plans would hide the former plan.
    await opened.pool.query(`
      alter table courses set (autovacuum_enabled = false);
      alter table course_modules set (autovacuum_enabled = false);
      insert into tenants (id, slug, name, created_at)
        values ('${ACME}', 'acme', 'Acme', '${now}'), ('${STUDIO}', 'studio', 'Studio', '${now}');
      insert into courses (id, tenant_id, name, description, publicly_visible, created_at)
        select 'course-' || n, tenants.id, 'Course', '', true, '${now}' from tenants, generate_series(1, ${String(COURSES)}) as seq(n);
      insert into course_lessons (id, tenant_id, name, created_at)
        select 'lesson-' || n, tenants.id, 'Lesson', '${now}' from tenants, generate_series(1, ${String(MODULES)}) as seq(n);
      insert into course_modules (id, tenant_id, course_ids, title, chapters, created_at)
        select 'module-' || n, tenants.id, jsonb_build_array('course-' || (n % ${String(COURSES)} + 1)), 'Module',
          jsonb_build_array(jsonb_build_object('id', 'chapter', 'name', 'Chapter', 'contents',
            jsonb_build_array(jsonb_build_object('id', 'entry', 'name', 'Lesson', 'lessonId', 'lesson-' || n)))), '${now}'
        from tenants, generate_series(1, ${String(MODULES)}) as seq(n);
    `);
  });
  afterAll(async () => { await opened?.close(); });

  it('runs the lesson filter once per module of the workspace with and without table statistics', async () => {
    expect(await analysedTables()).toBe(0);
    for (const read of READS) {
      expect(await lessonFilterRuns(formerStatement(read, ACME, 'lesson-5')), `former ${read}`).toBeGreaterThan(MODULES);
      expect(await lessonFilterRuns(await currentStatement(opened.pool, read, ACME, 'lesson-5')), read).toBe(MODULES);
    }
    await opened.pool.query('analyze courses, course_modules');
    expect(await analysedTables()).toBe(2);
    for (const read of READS) {
      expect(await lessonFilterRuns(await currentStatement(opened.pool, read, ACME, 'lesson-5')), `analysed ${read}`).toBe(MODULES);
    }
  });
});
