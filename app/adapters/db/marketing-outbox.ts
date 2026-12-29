import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';

import { err, marketingUncertainRetryGate, ok } from '#core/domain/index.js';
import { marketingOutboxSchema } from '#core/domain/marketing-outbox.js';
import type { MarketingOutboxRepository, MarketingUncertainScope, MarketingUncertainSummary } from '#core/server/index.js';

import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { createTenantSesSettingsRepository, nextRunNumber } from './marketing-repositories.js';
import { campaignSends, campaigns, emailEvents, marketingOutbox, marketingSnsInbox, tenants } from './schema.js';

const iso = (value: string | null): string | null => value === null ? null : new Date(value).toISOString();

const parse = (row: typeof marketingOutbox.$inferSelect) => marketingOutboxSchema.parse({
  ...row, nextAttemptAt: new Date(row.nextAttemptAt).toISOString(),
  createdAt: new Date(row.createdAt).toISOString(), updatedAt: new Date(row.updatedAt).toISOString(),
  lockedUntil: iso(row.lockedUntil), payloadPurgedAt: iso(row.payloadPurgedAt),
  uncertainAt: iso(row.uncertainAt), resolvedAt: iso(row.resolvedAt),
});

const OPERATOR_BATCH = 10_000;
const EVENT_CHUNK = 1_000;
const RECONCILABLE = ['pending', 'retry', 'dispatching', 'uncertain', 'failed'] as const;

const isClosed = sql`(${marketingOutbox.status} = 'failed' AND ${marketingOutbox.resolution} IN ('expired', 'operator_not_sent'))`;
const isRetryCandidate = sql`((${marketingOutbox.status} = 'uncertain' OR ${isClosed})
  AND ${marketingOutbox.operatorRetries} = 0 AND ${marketingOutbox.payload} IS NOT NULL
  AND ${marketingOutbox.sesMessageId} IS NULL AND ${campaignSends.sesMessageId} IS NULL
  AND ${campaignSends.deliveryStatus} IS NULL AND ${marketingOutbox.uncertainAt} IS NOT NULL)`;

const campaignRows = (tenantId: string, campaignId: string): SQL | undefined => and(
  eq(marketingOutbox.tenantId, tenantId), eq(campaignSends.campaignId, campaignId),
);

const sendJoin = and(eq(campaignSends.tenantId, marketingOutbox.tenantId), eq(campaignSends.id, marketingOutbox.campaignSendId));

const insertEvents = async (db: Db, rows: Array<typeof emailEvents.$inferInsert>): Promise<void> => {
  for (let offset = 0; offset < rows.length; offset += EVENT_CHUNK) {
    await db.insert(emailEvents).values(rows.slice(offset, offset + EVENT_CHUNK)).onConflictDoNothing();
  }
};

const addCampaignFailures = async (db: Db, tenantId: string, campaignIds: Array<string | null>): Promise<void> => {
  const counts = new Map<string, number>();
  for (const id of campaignIds) if (id !== null) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const [campaignId, count] of counts) {
    await db.update(campaigns).set({ failed: sql`${campaigns.failed} + ${count}` })
      .where(and(eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId)));
  }
};

const countOpen = async (db: Db, tenantId: string, campaignId: string): Promise<number> => {
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(marketingOutbox).innerJoin(campaignSends, sendJoin)
    .where(and(campaignRows(tenantId, campaignId), eq(marketingOutbox.status, 'uncertain')));
  return row?.count ?? 0;
};

const summarize = async (db: Db, tenantId: string, campaignId: string, scope: MarketingUncertainScope): Promise<MarketingUncertainSummary> => {
  const { quarantineBefore } = scope;
  const [totals] = await db.select({
    open: sql<number>`count(*) filter (where ${marketingOutbox.status} = 'uncertain')::int`,
    closed: sql<number>`count(*) filter (where ${isClosed})::int`,
    oldestUncertainAt: sql<string | null>`min(${marketingOutbox.uncertainAt}) filter (where ${marketingOutbox.status} = 'uncertain')`,
    retryCandidates: sql<number>`count(*) filter (where ${isRetryCandidate})::int`,
    retryEligible: sql<number>`count(*) filter (where ${isRetryCandidate} and ${marketingOutbox.uncertainAt} <= ${quarantineBefore})::int`,
    oldestCandidateAt: sql<string | null>`min(${marketingOutbox.uncertainAt}) filter (where ${isRetryCandidate})`,
  }).from(marketingOutbox).innerJoin(campaignSends, sendJoin)
    .where(and(campaignRows(tenantId, campaignId), or(eq(marketingOutbox.status, 'uncertain'), isNotNull(marketingOutbox.resolution))));
  const causes = await db.select({ cause: sql<string>`coalesce(${marketingOutbox.uncertainCause}, 'unknown')`, count: sql<number>`count(*)::int` })
    .from(marketingOutbox).innerJoin(campaignSends, sendJoin)
    .where(and(campaignRows(tenantId, campaignId), eq(marketingOutbox.status, 'uncertain')))
    .groupBy(sql`coalesce(${marketingOutbox.uncertainCause}, 'unknown')`);
  const [campaign] = await db.select({ status: campaigns.status }).from(campaigns)
    .where(and(eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId))).limit(1);
  const oldestCandidateAt = iso(totals?.oldestCandidateAt ?? null);
  const [inbox] = await db.select({
    backlog: sql<number>`count(*) filter (where ${marketingSnsInbox.status} in ('pending', 'retry', 'processing'))::int`,
    deadLetters: oldestCandidateAt === null ? sql<number>`0`
      : sql<number>`count(*) filter (where ${marketingSnsInbox.status} = 'dead_letter' and ${marketingSnsInbox.receivedAt} >= ${oldestCandidateAt})::int`,
  }).from(marketingSnsInbox).where(eq(marketingSnsInbox.tenantId, tenantId));
  return {
    campaignStatus: campaign?.status ?? null,
    open: totals?.open ?? 0,
    closed: totals?.closed ?? 0,
    byCause: Object.fromEntries(causes.map((row) => [row.cause, row.count])),
    oldestUncertainAt: iso(totals?.oldestUncertainAt ?? null),
    retryCandidates: totals?.retryCandidates ?? 0,
    retryEligible: totals?.retryEligible ?? 0,
    oldestCandidateAt,
    subscriptionConfirmed: scope.subscriptionConfirmed,
    feedbackBacklog: inbox?.backlog ?? 0,
    deadLetters: Number(inbox?.deadLetters ?? 0),
  };
};

export const createMarketingOutboxRepository = (db: Db): MarketingOutboxRepository => ({
  enqueue: async (tenantId, row) => {
    await db.transaction(async (tx) => {
      await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
      await tx.insert(marketingOutbox).values(marketingOutboxSchema.parse({ ...row, tenantId }));
    }, { isolationLevel: 'read committed' });
  },
  claim: async (tenantId, input) => db.transaction(async (tx) => {
    const [row] = await tx.select().from(marketingOutbox).where(and(
      eq(marketingOutbox.tenantId, tenantId), inArray(marketingOutbox.status, ['pending', 'retry']),
      lte(marketingOutbox.nextAttemptAt, input.now),
      or(isNull(marketingOutbox.lockedUntil), lte(marketingOutbox.lockedUntil, input.now)),
    )).orderBy(asc(marketingOutbox.nextAttemptAt), asc(marketingOutbox.id)).limit(1).for('update', { skipLocked: true });
    if (row === undefined) return null;
    const [claimed] = await tx.update(marketingOutbox).set({
      lockedBy: input.workerId, lockedUntil: input.lockedUntil, claimVersion: row.claimVersion + 1,
    }).where(and(eq(marketingOutbox.tenantId, tenantId), eq(marketingOutbox.id, row.id))).returning();
    return claimed === undefined ? null : parse(claimed);
  }, { isolationLevel: 'read committed' }),
  save: async (tenantId, row) => db.transaction(async (tx) => (await tx.update(marketingOutbox).set({ ...marketingOutboxSchema.parse(row), tenantId }).where(and(
    eq(marketingOutbox.tenantId, tenantId), eq(marketingOutbox.id, row.id), eq(marketingOutbox.claimVersion, row.claimVersion),
  )).returning({ id: marketingOutbox.id })).length > 0, { isolationLevel: 'read committed' }),
  recoverExpired: async (tenantId, now) => db.transaction(async (tx) => {
    const expired = await tx.select({ id: marketingOutbox.id }).from(marketingOutbox)
      .where(and(eq(marketingOutbox.tenantId, tenantId), eq(marketingOutbox.status, 'dispatching'), lte(marketingOutbox.lockedUntil, now)))
      .for('update', { skipLocked: true });
    if (expired.length === 0) return 0;
    const rows = await tx.update(marketingOutbox).set({
      status: 'uncertain', lockedBy: null, lockedUntil: null, updatedAt: now, uncertainAt: now, uncertainCause: 'lease_expired',
      claimVersion: sql`${marketingOutbox.claimVersion} + 1`, lastError: 'Worker lease expired after dispatch began',
    }).where(and(eq(marketingOutbox.tenantId, tenantId), inArray(marketingOutbox.id, expired.map(({ id }) => id)))).returning();
    for (const row of rows) await tx.insert(emailEvents).values({
      id: `${row.id}:uncertain:${String(row.claimVersion)}`, tenantId, mailKind: 'marketing', refId: row.campaignSendId,
      type: 'uncertain', meta: { error: row.lastError ?? 'Worker lease expired after dispatch began', cause: 'lease_expired' }, occurredAt: now, createdAt: now,
    });
    return rows.length;
  }, { isolationLevel: 'read committed' }),
  expireUncertain: async (tenantId, input) => db.transaction(async (tx) => {
    await lockEmailEventErasure(tx, tenantId);
    const due = await tx.select({ id: marketingOutbox.id }).from(marketingOutbox).where(and(
      eq(marketingOutbox.tenantId, tenantId), eq(marketingOutbox.status, 'uncertain'),
      sql`coalesce(${marketingOutbox.uncertainAt}, ${marketingOutbox.updatedAt}) <= ${input.cutoff}`,
    )).orderBy(asc(marketingOutbox.uncertainAt), asc(marketingOutbox.id)).limit(input.limit).for('update', { skipLocked: true });
    if (due.length === 0) return 0;
    const closed = await tx.update(marketingOutbox).set({
      status: 'failed', resolution: 'expired', resolvedAt: input.now, resolvedBy: 'system', lastError: 'acceptance_unconfirmed',
      claimVersion: sql`${marketingOutbox.claimVersion} + 1`, lockedBy: null, lockedUntil: null, updatedAt: input.now,
    }).where(and(eq(marketingOutbox.tenantId, tenantId), inArray(marketingOutbox.id, due.map((row) => row.id)), eq(marketingOutbox.status, 'uncertain')))
      .returning({ id: marketingOutbox.id, campaignSendId: marketingOutbox.campaignSendId, claimVersion: marketingOutbox.claimVersion });
    if (closed.length === 0) return 0;
    const failedSends = await tx.update(campaignSends).set({ status: 'failed' }).where(and(
      eq(campaignSends.tenantId, tenantId), inArray(campaignSends.id, closed.map((row) => row.campaignSendId)), eq(campaignSends.status, 'sending'),
    )).returning({ campaignId: campaignSends.campaignId });
    await addCampaignFailures(tx, tenantId, failedSends.map((row) => row.campaignId));
    await insertEvents(tx, closed.map((row) => ({
      id: `${row.id}:expired:${String(row.claimVersion)}`, tenantId, mailKind: 'marketing', refId: row.campaignSendId, type: 'failed',
      meta: { error: 'acceptance_unconfirmed', resolution: 'expired' }, occurredAt: input.now, createdAt: input.now,
    })));
    return closed.length;
  }, { isolationLevel: 'read committed' }),
  listTenantIds: async (input) => (await db.select({ tenantId: marketingOutbox.tenantId }).from(marketingOutbox)
    .groupBy(marketingOutbox.tenantId).having(input?.uncertainBefore === undefined
      ? sql`bool_or(${marketingOutbox.status} IN ('pending', 'retry', 'dispatching'))`
      : sql`bool_or(${marketingOutbox.status} IN ('pending', 'retry', 'dispatching') OR (${marketingOutbox.status} = 'uncertain'
        AND coalesce(${marketingOutbox.uncertainAt}, ${marketingOutbox.updatedAt}) <= ${input.uncertainBefore}))`)
    .orderBy(sql`max(${marketingOutbox.updatedAt}) ASC`, asc(marketingOutbox.tenantId))).map((row) => row.tenantId),
  purge: async (tenantId, before, now) => (await db.update(marketingOutbox).set({ payload: null, payloadPurgedAt: now })
    .where(and(eq(marketingOutbox.tenantId, tenantId), inArray(marketingOutbox.status, ['sent', 'skipped', 'failed']), lt(marketingOutbox.updatedAt, before), isNull(marketingOutbox.payloadPurgedAt)))
    .returning({ id: marketingOutbox.id })).length,
  reconcile: async (tenantId, send, event) => db.transaction(async (tx) => {
    const [prior] = await tx.select({ id: marketingOutbox.id, status: marketingOutbox.status }).from(marketingOutbox).where(and(
      eq(marketingOutbox.tenantId, tenantId), eq(marketingOutbox.campaignSendId, send.id),
    )).limit(1).for('update');
    if (prior === undefined) return;
    const [row] = await tx.update(marketingOutbox).set({ status: 'sent', sesMessageId: send.sesMessageId, updatedAt: event.occurredAt,
      lockedBy: null, lockedUntil: null, claimVersion: sql`${marketingOutbox.claimVersion} + 1`, lastError: null,
      resolution: 'feedback', resolvedAt: event.occurredAt, resolvedBy: 'system',
    }).where(and(
      eq(marketingOutbox.tenantId, tenantId), eq(marketingOutbox.id, prior.id),
      inArray(marketingOutbox.status, [...RECONCILABLE]),
      sql`(${marketingOutbox.status} <> 'failed' or ${marketingOutbox.attempts} > 0)`,
    )).returning({ id: marketingOutbox.id });
    if (row === undefined) return;
    await tx.update(campaignSends).set({ status: 'sent', sesMessageId: send.sesMessageId, sentAt: event.occurredAt }).where(and(eq(campaignSends.tenantId, tenantId), eq(campaignSends.id, send.id)));
    if (send.campaignId !== null) {
      await tx.update(campaigns).set({
        sent: sql`${campaigns.sent} + 1`,
        ...(prior.status === 'failed' ? { failed: sql`greatest(${campaigns.failed} - 1, 0)` } : {}),
      }).where(and(eq(campaigns.tenantId, tenantId), eq(campaigns.id, send.campaignId)));
    }
    await tx.insert(emailEvents).values(event);
  }, { isolationLevel: 'read committed' }),
  uncertainSummary: async (tenantId, campaignId, input) => summarize(db, tenantId, campaignId, input),
  markNotSent: async (tenantId, campaignId, input) => db.transaction(async (tx) => {
    await lockEmailEventErasure(tx, tenantId);
    const open = await tx.select({ id: marketingOutbox.id }).from(marketingOutbox).innerJoin(campaignSends, sendJoin)
      .where(and(campaignRows(tenantId, campaignId), eq(marketingOutbox.status, 'uncertain')))
      .orderBy(asc(marketingOutbox.uncertainAt), asc(marketingOutbox.id))
      .for('update', { of: marketingOutbox });
    if (open.length === 0) return err('none_eligible');
    if (open.length !== input.expectedCount) return err('count_mismatch');
    const picked = open.slice(0, OPERATOR_BATCH);
    const closed = await tx.update(marketingOutbox).set({
      status: 'failed', resolution: 'operator_not_sent', resolvedAt: input.now, resolvedBy: input.actor, lastError: 'operator_not_sent',
      claimVersion: sql`${marketingOutbox.claimVersion} + 1`, lockedBy: null, lockedUntil: null, updatedAt: input.now,
    }).where(and(eq(marketingOutbox.tenantId, tenantId), inArray(marketingOutbox.id, picked.map((row) => row.id)), eq(marketingOutbox.status, 'uncertain')))
      .returning({ id: marketingOutbox.id, campaignSendId: marketingOutbox.campaignSendId, claimVersion: marketingOutbox.claimVersion });
    if (closed.length > 0) {
      const failedSends = await tx.update(campaignSends).set({ status: 'failed' }).where(and(
        eq(campaignSends.tenantId, tenantId), inArray(campaignSends.id, closed.map((row) => row.campaignSendId)), eq(campaignSends.status, 'sending'),
      )).returning({ campaignId: campaignSends.campaignId });
      await addCampaignFailures(tx, tenantId, failedSends.map((row) => row.campaignId));
      await insertEvents(tx, closed.map((row) => ({
        id: `${row.id}:not-sent:${String(row.claimVersion)}`, tenantId, mailKind: 'marketing', refId: row.campaignSendId, type: 'failed',
        meta: { error: 'operator_not_sent', resolution: 'operator_not_sent', actor: input.actor }, occurredAt: input.now, createdAt: input.now,
      })));
    }
    return ok({ affected: closed.length, remaining: await countOpen(tx, tenantId, campaignId) });
  }, { isolationLevel: 'read committed' }),
  retryUncertain: async (tenantId, campaignId, input) => db.transaction(async (tx) => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
    await lockEmailEventErasure(tx, tenantId);
    const settings = await createTenantSesSettingsRepository(tx).findByTenant(tenantId);
    const stillConfirmed = settings !== null && settings.snsSubscriptionConfirmedAt !== null;
    const summary = await summarize(tx, tenantId, campaignId, {
      ...input, subscriptionConfirmed: input.subscriptionConfirmed && stillConfirmed,
    });
    const gate = marketingUncertainRetryGate(summary);
    if (gate !== null) return err(gate);
    if (summary.retryEligible !== input.expectedCount) return err('count_mismatch');
    const picked = await tx.select({ id: marketingOutbox.id, status: marketingOutbox.status }).from(marketingOutbox).innerJoin(campaignSends, sendJoin)
      .where(and(campaignRows(tenantId, campaignId), isRetryCandidate, lte(marketingOutbox.uncertainAt, input.quarantineBefore)))
      .orderBy(asc(marketingOutbox.uncertainAt), asc(marketingOutbox.id)).limit(OPERATOR_BATCH)
      .for('update', { of: marketingOutbox, skipLocked: true });
    if (picked.length === 0) return err('none_eligible');
    const retried = await tx.update(marketingOutbox).set({
      status: 'retry', resolution: 'operator_retry', resolvedAt: input.now, resolvedBy: input.actor,
      operatorRetries: sql`${marketingOutbox.operatorRetries} + 1`, transientFailures: 0, nextAttemptAt: input.now,
      claimVersion: sql`${marketingOutbox.claimVersion} + 1`, lockedBy: null, lockedUntil: null, lastError: null, updatedAt: input.now,
    }).where(and(eq(marketingOutbox.tenantId, tenantId), inArray(marketingOutbox.id, picked.map((row) => row.id))))
      .returning({ id: marketingOutbox.id, campaignSendId: marketingOutbox.campaignSendId, claimVersion: marketingOutbox.claimVersion });
    await tx.update(campaignSends).set({ status: 'pending' }).where(and(
      eq(campaignSends.tenantId, tenantId), inArray(campaignSends.id, retried.map((row) => row.campaignSendId)),
    ));
    const reopened = picked.filter((row) => row.status === 'failed').length;
    await tx.update(campaigns).set({
      failed: sql`greatest(${campaigns.failed} - ${reopened}, 0)`,
      status: sql`case when ${campaigns.status} = 'finished' then 'running' else ${campaigns.status} end`,
      finishedAt: sql`case when ${campaigns.status} = 'finished' then null else ${campaigns.finishedAt} end`,
      runNumber: sql`case when ${campaigns.status} = 'finished' then ${nextRunNumber} else ${campaigns.runNumber} end`,
    }).where(and(eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId)));
    await insertEvents(tx, retried.map((row) => ({
      id: `${row.id}:operator-retry:${String(row.claimVersion)}`, tenantId, mailKind: 'marketing', refId: row.campaignSendId, type: 'retried',
      meta: { error: 'operator_retry', actor: input.actor }, occurredAt: input.now, createdAt: input.now,
    })));
    return ok({ affected: retried.length, remaining: await countOpen(tx, tenantId, campaignId) });
  }, { isolationLevel: 'read committed' }),
});
