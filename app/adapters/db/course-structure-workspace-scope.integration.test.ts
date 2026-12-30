import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { EntityVersionRecord } from '#core/server/index.js';

import { createCourseStructureRepository } from './course-structure.js';
import { courseLessons, courseModules, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-22T10:00:00.000Z';
const own = 'workspace';
const other = 'other';
const workspaces = [other, own];

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
let lessonId = '';
let moduleId = '';

const repository = () => createCourseStructureRepository(database.db);

const version = (entityKind: EntityVersionRecord['entityKind'], entityId: string): EntityVersionRecord => ({
  id: `version-${entityId}`, entityKind, entityId, schemaVersion: 1, payload: {}, createdAt: now, createdBy: null,
});

const minutesOf = (tenantId: string) => tenantId === own ? 10 : 20;

const lessonRows = async () => new Map((await database.db.select().from(courseLessons).where(eq(courseLessons.id, lessonId)))
  .map((row) => [row.tenantId, row]));

const moduleRows = async () => new Map((await database.db.select().from(courseModules).where(eq(courseModules.id, moduleId)))
  .map((row) => [row.tenantId, row]));

beforeAll(async () => {
  database = await createTestDatabase('together_course_structure_scope', baseDatabaseUrl);
  await database.db.insert(tenants).values(workspaces.map((id) => ({ id, slug: id, name: id, createdAt: now })));
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  sequence += 1;
  lessonId = `shared-lesson-${String(sequence)}`;
  moduleId = `shared-module-${String(sequence)}`;
  await database.db.insert(courseLessons).values(workspaces.map((tenantId) => ({
    id: lessonId, tenantId, name: `Lesson of ${tenantId}`, contents: [], durationMinutes: minutesOf(tenantId), createdAt: now,
  })));
  await database.db.insert(courseModules).values(workspaces.map((tenantId) => ({
    id: moduleId, tenantId, courseIds: [], title: `Module of ${tenantId}`, prefix: tenantId, chapters: [], createdAt: now,
  })));
});

describe('course structure reads of two workspaces with the same ids', () => {
  it('reads the lesson duration of the calling workspace for a proposal', async () => {
    expect(await repository().lessonDurationForProposal(own, lessonId)).toEqual({ durationMinutes: 10 });
    expect(await repository().lessonDurationForProposal(other, lessonId)).toEqual({ durationMinutes: 20 });
  });
});

describe('course structure writes of two workspaces with the same ids', () => {
  it('renames only the module of the calling workspace', async () => {
    expect(await repository().renameModule(own, moduleId, { title: 'Renamed module', prefix: 'New' }, version('course_module', moduleId))).toBe(true);

    const rows = await moduleRows();
    expect(rows.get(own)).toMatchObject({ title: 'Renamed module', prefix: 'New' });
    expect(rows.get(other)).toMatchObject({ title: `Module of ${other}`, prefix: other });
  });

  it('sets the duration only of the lesson of the calling workspace', async () => {
    expect(await repository().setLessonDuration(own, lessonId, 45, version('course_lesson', lessonId))).toBe(true);

    const rows = await lessonRows();
    expect(rows.get(own)).toMatchObject({ durationMinutes: 45 });
    expect(rows.get(other)).toMatchObject({ durationMinutes: 20 });
  });
});
