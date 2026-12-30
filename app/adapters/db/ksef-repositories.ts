import { and, eq, lt, lte, sql } from 'drizzle-orm';

import { appError, err, ksefInvoiceNumber, ok, type AppError, type Result } from '#core/domain/index.js';

import {
  organizationSuspendedError,
  type FiscalArtifactRepository,
  type KsefNumberRepository,
  type KsefSubmissionJobClaim,
  type KsefSubmissionJobRepository,
} from '#core/server/index.js';

import { boundedAdvisoryLock, lockWaitMs } from './bounded-advisory-lock.js';
import type { Db } from './client.js';
import { uniqueViolation } from './pg-errors.js';
import { organizations } from './organization-schema.js';
import {
  fiscalArtifacts,
  ksefInvoiceSeries,
  ksefNumberAllocations,
  ksefNumberSequences,
  ksefSubmissionJobs,
  tenantConfigSources,
  tenants,
  orders,
} from './app-schema.js';

export const lockWorkspaceInvoicing = (tx: Db, tenantId: string, lock: 'exclusive' | 'shared'): Promise<boolean> =>
  boundedAdvisoryLock(tx, `workspace-invoicing:${tenantId}`, { lockWaitMs: lockWaitMs(), lockWaitAfterMs: null }, lock);

const invoicingChanged = (): Result<never, AppError> =>
  err(appError('conflict', 'The invoicing configuration changed; retry the operation', { reason: 'configuration_changed' }));

const currentNumbering = async (tx: Db, tenantId: string) => {
  const [row] = await tx.select({
    source: tenantConfigSources.source,
    series: ksefInvoiceSeries.series,
    organizationStatus: organizations.status,
  }).from(tenants)
    .leftJoin(tenantConfigSources, and(eq(tenantConfigSources.tenantId, tenants.id), eq(tenantConfigSources.configGroup, 'invoicing')))
    .leftJoin(organizations, eq(organizations.id, tenants.organizationId))
    .leftJoin(ksefInvoiceSeries, eq(ksefInvoiceSeries.tenantId, tenants.id))
    .where(eq(tenants.id, tenantId));
  return {
    source: row?.source ?? 'workspace',
    series: row?.series ?? null,
    organizationStatus: row?.organizationStatus ?? null,
  };
};

export const createKsefNumberRepository = (db: Db): KsefNumberRepository => ({
  allocate: async (tenantId, input) => {
    return db.transaction(async (tx) => {
      await tx.select({ id: orders.id }).from(orders)
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, input.orderId))).for('update');
      if (!await lockWorkspaceInvoicing(tx, tenantId, 'shared')) return invoicingChanged();
      const numbering = await currentNumbering(tx, tenantId);
      if (numbering.source === 'organization' && numbering.organizationStatus === 'suspended') {
        return err(organizationSuspendedError());
      }
      if (numbering.source !== input.source || (numbering.source === 'organization' && (numbering.series === null || numbering.organizationStatus !== 'active'))) {
        return invoicingChanged();
      }
      const series = numbering.series;
      const invoiceType = input.environment === 'test' ? `${input.invoiceType}_TEST` as const : input.invoiceType;
      const existing = (
        await tx
          .select({ p2: ksefNumberAllocations.p2, sequence: ksefNumberAllocations.sequence })
          .from(ksefNumberAllocations)
          .where(and(
            eq(ksefNumberAllocations.tenantId, tenantId),
            eq(ksefNumberAllocations.orderId, input.orderId),
          ))
          .limit(1)
      )[0];
      if (existing !== undefined) return ok(existing);
      const sequenceId = `${tenantId}:${invoiceType}:${String(input.year)}`;
      await tx
        .insert(ksefNumberSequences)
        .values({
          id: sequenceId,
          tenantId,
          invoiceType,
          year: input.year,
          nextValue: 1,
          updatedAt: input.allocatedAt,
        })
        .onConflictDoNothing();
      const row = (
        await tx
          .update(ksefNumberSequences)
          .set({
            nextValue: sql`${ksefNumberSequences.nextValue} + 1`,
            updatedAt: input.allocatedAt,
          })
          .where(and(
            eq(ksefNumberSequences.tenantId, tenantId),
            eq(ksefNumberSequences.invoiceType, invoiceType),
            eq(ksefNumberSequences.year, input.year),
          ))
          .returning({ allocated: sql<number>`${ksefNumberSequences.nextValue} - 1` })
      )[0];
      if (row === undefined) throw new Error('KSeF number sequence allocation failed');
      const p2 = ksefInvoiceNumber({ series, year: input.year, sequence: row.allocated });
      await tx.insert(ksefNumberAllocations).values({
        id: `${sequenceId}:${String(row.allocated)}`,
        tenantId,
        invoiceType,
        year: input.year,
        sequence: row.allocated,
        p2,
        orderId: input.orderId,
        allocatedAt: input.allocatedAt,
      });
      return ok({ p2, sequence: row.allocated });
    }, { isolationLevel: 'read committed' });
  },
});

export const createFiscalArtifactRepository = (db: Db): FiscalArtifactRepository => ({
  findByKey: async (tenantId, key) => {
    const row = (
      await db
        .select()
        .from(fiscalArtifacts)
        .where(and(eq(fiscalArtifacts.tenantId, tenantId), eq(fiscalArtifacts.key, key)))
        .limit(1)
    )[0];
    return row ?? null;
  },
  store: async (tenantId, artifact) => {
    const rows = await db
      .insert(fiscalArtifacts)
      .values({ ...artifact, tenantId })
      .onConflictDoNothing()
      .returning({ key: fiscalArtifacts.key });
    return rows.length > 0;
  },
});

const heldByClaim = (tenantId: string, jobId: string, claim: KsefSubmissionJobClaim) => and(
  eq(ksefSubmissionJobs.tenantId, tenantId),
  eq(ksefSubmissionJobs.id, jobId),
  eq(ksefSubmissionJobs.status, 'running'),
  eq(ksefSubmissionJobs.attempts, claim.attempts),
);

export const createKsefSubmissionJobRepository = (
  db: Db,
): KsefSubmissionJobRepository => ({
  claimDue: async (now) =>
    db.transaction(async (tx) => {
      const staleBefore = new Date(Date.parse(now) - 15 * 60 * 1000).toISOString();
      await tx
        .update(ksefSubmissionJobs)
        .set({ status: 'queued', lockedAt: null })
        .where(and(
          eq(ksefSubmissionJobs.status, 'running'),
          lt(ksefSubmissionJobs.lockedAt, staleBefore),
        ));
      const row = (
        await tx
          .select({
            id: ksefSubmissionJobs.id,
            tenantId: ksefSubmissionJobs.tenantId,
            invoiceId: ksefSubmissionJobs.invoiceId,
            status: ksefSubmissionJobs.status,
            attempts: ksefSubmissionJobs.attempts,
            nextAttemptAt: ksefSubmissionJobs.nextAttemptAt,
            lockedAt: ksefSubmissionJobs.lockedAt,
            lastError: ksefSubmissionJobs.lastError,
            createdAt: ksefSubmissionJobs.createdAt,
          })
          .from(ksefSubmissionJobs)
          .innerJoin(tenants, eq(tenants.id, ksefSubmissionJobs.tenantId))
          .where(and(
            eq(ksefSubmissionJobs.status, 'queued'),
            lte(ksefSubmissionJobs.nextAttemptAt, now),
            sql`not exists (
              select 1 from ksef_submission_jobs running
              where running.tenant_id = ${ksefSubmissionJobs.tenantId}
                and running.status = 'running'
            )`,
          ))
          .orderBy(ksefSubmissionJobs.nextAttemptAt, ksefSubmissionJobs.createdAt)
          .limit(1)
          .for('update', { of: [ksefSubmissionJobs, tenants], skipLocked: true })
      )[0];
      if (row === undefined) return null;
      const claimed = (
        await tx
          .update(ksefSubmissionJobs)
          .set({
            status: 'running',
            attempts: row.attempts + 1,
            lockedAt: now,
          })
          .where(and(
            eq(ksefSubmissionJobs.tenantId, row.tenantId),
            eq(ksefSubmissionJobs.id, row.id),
            eq(ksefSubmissionJobs.status, 'queued'),
          ))
          .returning()
      )[0];
      return claimed ?? null;
    }, { isolationLevel: 'read committed' }).catch((cause: unknown) => {
      if (uniqueViolation(cause, 'ksef_submission_jobs_one_running_per_tenant_uidx')) return null;
      throw cause;
    }),
  reschedule: async (tenantId, jobId, claim, input) => {
    const rescheduled = await db
      .update(ksefSubmissionJobs)
      .set({
        status: 'queued',
        nextAttemptAt: input.nextAttemptAt,
        lockedAt: null,
        lastError: input.error,
      })
      .where(heldByClaim(tenantId, jobId, claim))
      .returning({ id: ksefSubmissionJobs.id });
    return rescheduled.length > 0;
  },
  complete: async (tenantId, jobId, claim) => {
    const completed = await db
      .update(ksefSubmissionJobs)
      .set({ status: 'completed', lockedAt: null, lastError: null })
      .where(heldByClaim(tenantId, jobId, claim))
      .returning({ id: ksefSubmissionJobs.id });
    return completed.length > 0;
  },
});
