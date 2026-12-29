import { and, asc, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import {
  appError, cancellationSourceIdentity, err, memberEventSchema, memberSubscriptionSchema, notFound, ok, productGrantSchema,
  type CancellationRecord,
} from '#core/domain/index.js';
import type { SubscriptionCancellationRepository, SubscriptionCancellationState } from '#core/server/subscription-cancellation-ports.js';
import type { Db } from './client.js';
import { paymentDatabaseTime } from './payment-source-evidence.js';
import { createStripeWebhookSourcePort } from './stripe-webhook-source.js';
import { appendMemberEvent } from './member-events.js';
import { createAccountIdentityReader, createTenantAccessReader } from './repositories.js';
import { memberEvents, memberSubscriptions, members, productGrants } from './schema.js';

const readAttempts = async (db: Db, tenantId: string, subscriptionId: string) => {
  const rows = await db.select({ ...getTableColumns(memberEvents), exactSequence: sql<string>`${memberEvents.sequence}::text` }).from(memberEvents).where(and(
    eq(memberEvents.tenantId, tenantId),
    inArray(memberEvents.type, ['subscription-cancellation-requested', 'subscription-cancellation-result']),
    sql`${memberEvents.payload}->>'subscriptionId' = ${subscriptionId}`,
  )).orderBy(asc(memberEvents.sequence));
  const attempts = new Map<string, CancellationRecord>();
  const decisionRevision = { request: '0', result: '0' };
  for (const row of rows) {
    const parsed = memberEventSchema.safeParse(row);
    if (!parsed.success) throw new Error('Stored subscription cancellation event is invalid');
    const event = parsed.data;
    if (event.type === 'subscription-cancellation-requested') {
      decisionRevision.request = row.exactSequence;
      attempts.set(event.id, { id: event.id, requestedAt: event.occurredAt, request: event.payload, result: null });
    }
    if (event.type === 'subscription-cancellation-result') {
      decisionRevision.result = row.exactSequence;
      const attempt = attempts.get(event.payload.requestEventId);
      if (attempt === undefined || event.id !== `${attempt.id}:result`) throw new Error('Stored subscription cancellation result has no request');
      attempt.result = event.payload;
    }
  }
  return { attempts: [...attempts.values()], decisionRevision };
};
const readState = async (db: Db, tenantId: string, subscriptionId: string, actorUserId: string, databaseTime: typeof paymentDatabaseTime): Promise<SubscriptionCancellationState | null> => {
  const [row] = await db.select().from(memberSubscriptions).where(and(eq(memberSubscriptions.tenantId, tenantId), eq(memberSubscriptions.id, subscriptionId)));
  if (row === undefined) return null;
  const subscription = memberSubscriptionSchema.parse(row);
  const [grant] = await db.select().from(productGrants).where(and(eq(productGrants.tenantId, tenantId),
    eq(productGrants.memberId, subscription.memberId), eq(productGrants.productId, subscription.productId), eq(productGrants.mode, subscription.mode)));
  const membership = await createTenantAccessReader(db).findStaffGrant(actorUserId, { tenantId });
  const account = await createAccountIdentityReader(db).findById(actorUserId);
  const sourceState = await createStripeWebhookSourcePort(db).read(tenantId, subscription.mode);
  return { source: sourceState === null ? null : cancellationSourceIdentity(sourceState, tenantId), databaseNow: await databaseTime(db), subscription, grant: grant === undefined ? null : productGrantSchema.parse(grant),
    ...await readAttempts(db, tenantId, subscriptionId),
    actor: { role: membership?.tenant.status === 'active' ? membership.staffRole : null, emailVerified: account?.emailVerified ?? false } };
};

export const createSubscriptionCancellationRepository = (db: Db, databaseTime = paymentDatabaseTime): SubscriptionCancellationRepository => ({
  read: (tenantId, subscriptionId, actorUserId) => readState(db, tenantId, subscriptionId, actorUserId, databaseTime),
  change: (tenantId, subscriptionId, actorUserId, decide) => db.transaction(async (tx) => {
    const [reference] = await tx.select({ memberId: memberSubscriptions.memberId }).from(memberSubscriptions)
      .where(and(eq(memberSubscriptions.tenantId, tenantId), eq(memberSubscriptions.id, subscriptionId)));
    if (reference === undefined) return err(notFound('Subscription was not found'));
    const [member] = await tx.select({ id: members.id }).from(members)
      .where(and(eq(members.tenantId, tenantId), eq(members.id, reference.memberId))).for('no key update');
    if (member === undefined) return err(notFound('Subscription was not found'));
    const [subscription] = await tx.select({ memberId: memberSubscriptions.memberId }).from(memberSubscriptions)
      .where(and(eq(memberSubscriptions.tenantId, tenantId), eq(memberSubscriptions.id, subscriptionId))).for('update');
    if (subscription === undefined) return err(notFound('Subscription was not found'));
    if (subscription.memberId !== member.id) return err(appError('conflict', 'The subscription member changed'));
    const state = await readState(tx, tenantId, subscriptionId, actorUserId, databaseTime);
    if (state === null) return err(notFound('Subscription was not found'));
    const decision = decide(state, await databaseTime(tx));
    if (!decision.ok) return decision;
    if (decision.value.event !== undefined) {
      const event = decision.value.event;
      if (event.tenantId !== tenantId || event.memberId !== member.id || event.payload.subscriptionId !== subscriptionId) throw new Error('Cancellation event scope mismatch');
      await appendMemberEvent(tx, event);
    }
    return ok(decision.value.value);
  }, { isolationLevel: 'read committed' }),
});
