import { and, asc, eq } from 'drizzle-orm';

import { notFound, validation, type AppError } from '#core/domain/errors.js';
import { err, ok, type Result } from '#core/domain/result.js';
import {
  surfaceAssignmentEventSchema,
  surfaceAssignmentSchema,
  surfaceRoleSchema,
  validateSurfaceAssignments,
  type SurfaceAssignment,
} from '#core/domain/surface-domain.js';
import type { SurfaceAssignmentChange, SurfaceAssignmentRepository } from '#core/server/surface-assignment-ports.js';

import type { Db } from './client.js';
import { tenantDomains, tenants } from './app-schema.js';
import { surfaceAssignmentEvents, surfaceAssignments } from './surface-assignment-schema.js';

export const lockSurfaceWorkspace = async (db: Db, tenantId: string): Promise<boolean> =>
  (await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update')).length > 0;

const readAssignments = async (db: Db, tenantId: string): Promise<SurfaceAssignment[]> =>
  (await db.select({ role: surfaceAssignments.role, domainId: surfaceAssignments.domainId })
    .from(surfaceAssignments).where(eq(surfaceAssignments.tenantId, tenantId)).orderBy(surfaceAssignments.role))
    .map((row) => surfaceAssignmentSchema.parse(row));

const writeAssignments = async (
  db: Db,
  tenantId: string,
  previous: readonly SurfaceAssignment[],
  next: readonly SurfaceAssignment[],
  change: SurfaceAssignmentChange,
): Promise<void> => {
  for (const role of surfaceRoleSchema.options) {
    const previousDomainId = previous.find((entry) => entry.role === role)?.domainId ?? null;
    const newDomainId = next.find((entry) => entry.role === role)?.domainId ?? null;
    if (previousDomainId === newDomainId) continue;
    if (newDomainId === null) {
      await db.delete(surfaceAssignments).where(and(eq(surfaceAssignments.tenantId, tenantId), eq(surfaceAssignments.role, role)));
    } else {
      await db.insert(surfaceAssignments).values({ tenantId, role, domainId: newDomainId, updatedAt: change.at })
        .onConflictDoUpdate({ target: [surfaceAssignments.tenantId, surfaceAssignments.role], set: { domainId: newDomainId, updatedAt: change.at } });
    }
    await db.insert(surfaceAssignmentEvents).values({
      id: `${change.id}:${role}`, tenantId, role, previousDomainId, newDomainId,
      actorUserId: change.actorUserId, at: change.at,
    });
  }
};

type TenantDomainRow = typeof tenantDomains.$inferSelect;

export const reconcileSurfaceAssignments = async (
  db: Db,
  tenantId: string,
  plan: (current: readonly SurfaceAssignment[], domains: readonly TenantDomainRow[]) => SurfaceAssignment[],
  change: SurfaceAssignmentChange,
): Promise<void> => {
  const previous = await readAssignments(db, tenantId);
  const domains = await db.select().from(tenantDomains).where(eq(tenantDomains.tenantId, tenantId));
  await writeAssignments(db, tenantId, previous, plan(previous, domains), change);
};

const replaceLocked = async (
  db: Db,
  tenantId: string,
  plan: (current: readonly SurfaceAssignment[]) => readonly SurfaceAssignment[],
  change: SurfaceAssignmentChange,
): Promise<Result<void, AppError>> => db.transaction(async (tx) => {
  if (!await lockSurfaceWorkspace(tx, tenantId)) return err(notFound('Workspace not found'));
  const current = await readAssignments(tx, tenantId);
  const parsed = surfaceAssignmentSchema.array().safeParse(plan(current));
  if (!parsed.success) return err(validation('Invalid surface assignments'));
  const domains = await tx.select().from(tenantDomains).where(eq(tenantDomains.tenantId, tenantId));
  const validated = validateSurfaceAssignments(tenantId, parsed.data, domains);
  if (!validated.ok) return validated;
  await writeAssignments(tx, tenantId, current, parsed.data, change);
  return ok(undefined);
}, { isolationLevel: 'read committed' });

export const createSurfaceAssignmentRepository = (db: Db): SurfaceAssignmentRepository => ({
  listByTenant: (tenantId) => readAssignments(db, tenantId),
  replace: (tenantId, assignments, change) => replaceLocked(db, tenantId, () => assignments, change),
  assign: (tenantId, role, domainId, change) => replaceLocked(db, tenantId, (current) => [
    ...current.filter((entry) => entry.role !== role),
    ...(domainId === null ? [] : [{ role, domainId }]),
  ], change),
  listEvents: async (tenantId) => (await db.select().from(surfaceAssignmentEvents)
    .where(eq(surfaceAssignmentEvents.tenantId, tenantId)).orderBy(asc(surfaceAssignmentEvents.sequence)))
    .map((row) => surfaceAssignmentEventSchema.parse({ ...row, at: new Date(row.at).toISOString() })),
});
