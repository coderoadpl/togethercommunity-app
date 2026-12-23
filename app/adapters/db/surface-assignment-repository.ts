import { and, asc, eq } from 'drizzle-orm';

import { notFound, validation } from '#core/domain/errors.js';
import { err, ok } from '#core/domain/result.js';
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

export const clearDomainSurfaceAssignments = async (
  db: Db,
  tenantId: string,
  domainId: string,
  change: SurfaceAssignmentChange,
): Promise<void> => {
  const previous = await readAssignments(db, tenantId);
  await writeAssignments(db, tenantId, previous, previous.filter((entry) => entry.domainId !== domainId), change);
};

export const createSurfaceAssignmentRepository = (db: Db): SurfaceAssignmentRepository => ({
  listByTenant: (tenantId) => readAssignments(db, tenantId),
  replace: async (tenantId, assignments, change) => db.transaction(async (tx) => {
    if (!await lockSurfaceWorkspace(tx, tenantId)) return err(notFound('Workspace not found'));
    const parsed = surfaceAssignmentSchema.array().safeParse(assignments);
    if (!parsed.success) return err(validation('Invalid surface assignments'));
    const domains = await tx.select().from(tenantDomains).where(eq(tenantDomains.tenantId, tenantId));
    const validated = validateSurfaceAssignments(tenantId, parsed.data, domains);
    if (!validated.ok) return validated;
    await writeAssignments(tx, tenantId, await readAssignments(tx, tenantId), parsed.data, change);
    return ok(undefined);
  }),
  listEvents: async (tenantId) => (await db.select().from(surfaceAssignmentEvents)
    .where(eq(surfaceAssignmentEvents.tenantId, tenantId)).orderBy(asc(surfaceAssignmentEvents.sequence)))
    .map((row) => surfaceAssignmentEventSchema.parse({ ...row, at: new Date(row.at).toISOString() })),
});
