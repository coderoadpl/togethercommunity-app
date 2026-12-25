import { and, asc, eq, inArray } from 'drizzle-orm';

import type { Db } from './client.js';
import { courses } from './schema.js';

export const lockCourseRows = async (
  tx: Db,
  tenantId: string,
  courseIds: readonly string[],
): Promise<{ id: string; createdAt: string; archivedAt: string | null }[]> => {
  const ids = [...new Set(courseIds)];
  if (ids.length === 0) return [];
  return tx.select({ id: courses.id, createdAt: courses.createdAt, archivedAt: courses.archivedAt }).from(courses)
    .where(and(eq(courses.tenantId, tenantId), inArray(courses.id, ids)))
    .orderBy(asc(courses.id)).for('update');
};

export const lockActiveCourses = async (
  tx: Db,
  tenantId: string,
  courseIds: string[],
): Promise<boolean> => (await lockCourseRows(tx, tenantId, courseIds)).every((course) => course.archivedAt === null);
