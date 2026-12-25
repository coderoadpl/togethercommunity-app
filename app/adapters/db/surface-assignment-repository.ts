import { and, asc, eq, isNull, lt, or, sql } from 'drizzle-orm';

import { notFound, validation, type AppError } from '#core/domain/errors.js';
import { err, ok, type Result } from '#core/domain/result.js';
import {
  surfaceAssignmentEventSchema,
  surfaceAssignmentSchema,
  surfaceRoleSchema,
  validateStorefrontAssignment,
  validateSurfaceAssignments,
  type SurfaceAssignment,
} from '#core/domain/surface-domain.js';
import type { StudioReachabilityRepository, SurfaceAssignmentChange, SurfaceAssignmentRepository } from '#core/server/surface-assignment-ports.js';

import type { Db } from './client.js';
import { tenantDomains, tenants } from './app-schema.js';
import { surfaceAssignmentEvents, surfaceAssignments } from './surface-assignment-schema.js';

export const lockSurfaceWorkspace = async (db: Db, tenantId: string): Promise<boolean> =>
  (await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update')).length > 0;

const readAssignments = async (db: Db, tenantId: string): Promise<SurfaceAssignment[]> =>
  (await db.select({
    role: surfaceAssignments.role,
    domainId: surfaceAssignments.domainId,
    reachable: surfaceAssignments.reachable,
    checkedAt: surfaceAssignments.reachabilityCheckedAt,
  }).from(surfaceAssignments).where(eq(surfaceAssignments.tenantId, tenantId)).orderBy(surfaceAssignments.role))
    .map(({ role, domainId, reachable, checkedAt }) => surfaceAssignmentSchema.parse({
      role,
      domainId,
      ...(reachable === null || checkedAt === null ? {} : { reachability: { reachable, checkedAt: new Date(checkedAt).toISOString() } }),
    }));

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
        .onConflictDoUpdate({ target: [surfaceAssignments.tenantId, surfaceAssignments.role], set: {
          domainId: newDomainId, updatedAt: change.at, reachable: null, reachabilityCheckedAt: null,
        } });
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
  const [workspace] = await tx.select({ storefrontMode: tenants.storefrontMode }).from(tenants)
    .where(eq(tenants.id, tenantId)).for('no key update');
  if (workspace === undefined) return err(notFound('Workspace not found'));
  const current = await readAssignments(tx, tenantId);
  const parsed = surfaceAssignmentSchema.array().safeParse(plan(current));
  if (!parsed.success) return err(validation('Invalid surface assignments'));
  const domains = await tx.select().from(tenantDomains).where(eq(tenantDomains.tenantId, tenantId));
  const validated = validateSurfaceAssignments(tenantId, parsed.data, domains);
  if (!validated.ok) return validated;
  const storefront = validateStorefrontAssignment(workspace.storefrontMode, current, parsed.data);
  if (!storefront.ok) return storefront;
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

const currentStudioAssignmentId = sql<string | null>`(
  select ${surfaceAssignmentEvents.id} from ${surfaceAssignmentEvents}
  where ${surfaceAssignmentEvents.tenantId} = ${surfaceAssignments.tenantId} and ${surfaceAssignmentEvents.role} = 'studio'
  order by ${surfaceAssignmentEvents.sequence} desc limit 1
)`;

export const createStudioReachabilityRepository = (db: Db): StudioReachabilityRepository => ({
  listLeastRecentlyChecked: (limit) => db.select({
    tenantId: surfaceAssignments.tenantId,
    domainId: surfaceAssignments.domainId,
    domain: tenantDomains.domain,
    assignmentId: currentStudioAssignmentId,
  }).from(surfaceAssignments)
    .innerJoin(tenantDomains, and(
      eq(tenantDomains.id, surfaceAssignments.domainId),
      eq(tenantDomains.tenantId, surfaceAssignments.tenantId),
    ))
    .where(and(
      eq(surfaceAssignments.role, 'studio'),
      eq(tenantDomains.kind, 'custom'),
      eq(tenantDomains.provider, 'dns'),
      eq(tenantDomains.verified, true),
    ))
    .orderBy(sql`${surfaceAssignments.reachabilityCheckedAt} asc nulls first`, asc(surfaceAssignments.tenantId))
    .limit(limit),
  record: (tenantId, { domainId, assignmentId }, { reachable, checkedAt }) => db.transaction(async (tx) => {
    // An UPDATE that waits for a concurrent assignment would still read the events from its older snapshot.
    if (!await lockSurfaceWorkspace(tx, tenantId)) return false;
    const stored = await tx.update(surfaceAssignments)
      .set({ reachable, reachabilityCheckedAt: checkedAt })
      .where(and(
        eq(surfaceAssignments.tenantId, tenantId),
        eq(surfaceAssignments.role, 'studio'),
        eq(surfaceAssignments.domainId, domainId),
        sql`${currentStudioAssignmentId} is not distinct from ${assignmentId}`,
        or(isNull(surfaceAssignments.reachabilityCheckedAt), lt(surfaceAssignments.reachabilityCheckedAt, checkedAt)),
      ))
      .returning({ role: surfaceAssignments.role });
    return stored.length > 0;
  }, { isolationLevel: 'read committed' }),
});
