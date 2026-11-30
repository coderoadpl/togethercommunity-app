import { and, eq, exists, inArray, isNotNull, isNull, lt, not, notInArray, or, sql, type SQL } from 'drizzle-orm';

import { emailEventSchema, normalizeEmail, REDACTED_AUTH_EMAIL_KINDS, REDACTED_MARKETING_SEND_SUBJECT } from '#core/domain/index.js';

import type { Db } from './client.js';
import { buyerRefundNoticeMatch, campaignSendMayUseIndirectErasure, erasedConsentRedaction, erasedRecordedOutboxOwner, isOwnerlessSend, type Tx } from './email-send-ownership.js';
import { campaignSends, emailEvents, emailOutbox, marketingConsents, orders, orderStaffRefunds, tenants } from './schema.js';

type ErasedSendOwner = { memberId: string; contactIds: readonly string[]; at: string };

const CANCELLED_OUTBOX_ATTEMPTS = 2147483647;
const SKIPPED_EVENT_BATCH_SIZE = 1000;

const neutralOutboxPayload = sql`jsonb_set(${emailOutbox.payload}, '{subject}', to_jsonb(${emailOutbox.kind}))`;

export const needsOutboxSubjectRedaction = (condition = eq(emailOutbox.status, 'sent')) => sql<boolean>`
  (${condition} and ${inArray(emailOutbox.kind, ['m2m-transactional', 'support-message'])}
    and ${emailOutbox.payload} ? 'subject' and ${emailOutbox.payload}->>'subject' is distinct from ${emailOutbox.kind})`;

export const redactedOutboxPayload = (condition?: SQL) => sql`
  case when ${needsOutboxSubjectRedaction(condition)} then ${neutralOutboxPayload} else ${emailOutbox.payload} end`;

export const eraseMemberSendSubjects = async (
  db: Db,
  tenantId: string,
  input: { memberId: string; email: string; tombstoneEmail: string },
): Promise<void> => {
  const addressedToCurrentEmail = eq(campaignSends.email, input.email);
  await db.update(campaignSends).set({
    memberId: sql`case when ${addressedToCurrentEmail} then null else ${campaignSends.memberId} end`,
    email: sql`case when ${addressedToCurrentEmail} then ${input.tombstoneEmail} else ${campaignSends.email} end`,
    subject: REDACTED_MARKETING_SEND_SUBJECT,
  }).where(and(eq(campaignSends.tenantId, tenantId), eq(campaignSends.memberId, input.memberId)));

  const memberRefund = db.select({ id: orderStaffRefunds.id }).from(orderStaffRefunds)
    .innerJoin(orders, and(eq(orders.tenantId, tenantId), eq(orders.id, orderStaffRefunds.orderId)))
    .where(and(buyerRefundNoticeMatch(tenantId), eq(orders.memberId, input.memberId)));
  await db.update(emailOutbox).set({
    payload: neutralOutboxPayload,
  }).where(and(eq(emailOutbox.tenantId, tenantId), eq(emailOutbox.status, 'sent'), exists(memberRefund)));
};

const redactedCampaignValues = (at: string) => ({ redactedAt: at, subject: REDACTED_MARKETING_SEND_SUBJECT });

const redactedOutboxValues = (at: string) => ({
  redactedAt: at,
  payload: redactedOutboxPayload(),
});

const matchesErasedSendOwner = (
  send: typeof emailOutbox | typeof campaignSends,
  tenantId: string,
  { memberId, contactIds }: ErasedSendOwner,
) => and(
  eq(send.tenantId, tenantId),
  or(eq(send.ownerMemberId, memberId), contactIds.length === 0 ? undefined : inArray(send.ownerContactId, contactIds)),
);

export const markOwnerSendsRedacted = async (
  db: Db,
  tenantId: string,
  input: ErasedSendOwner,
): Promise<void> => {
  const matches = (send: typeof emailOutbox | typeof campaignSends) => and(isNull(send.redactedAt), matchesErasedSendOwner(send, tenantId, input));
  await db.update(emailOutbox).set(redactedOutboxValues(input.at)).where(matches(emailOutbox));
  await db.update(campaignSends).set(redactedCampaignValues(input.at)).where(matches(campaignSends));
};

const cancelledOutboxValues = () => ({
  status: 'failed' as const, attempts: CANCELLED_OUTBOX_ATTEMPTS, lastErrorCode: 'suppressed', lastError: 'Recipient erased',
  payload: redactedOutboxPayload(sql`true`),
});

const notToSupportAddress = sql`lower(btrim(${emailOutbox.to})) is distinct from (
  select lower(btrim(${tenants.supportEmail})) from ${tenants} where ${tenants.id} = ${emailOutbox.tenantId})`;

const cancellableOutboxSend = and(
  lt(emailOutbox.attempts, CANCELLED_OUTBOX_ATTEMPTS),
  notInArray(emailOutbox.kind, REDACTED_AUTH_EMAIL_KINDS),
  notToSupportAddress,
);

const recordSkippedErasureEvents = async (tx: Tx, cancelled: readonly { id: string; tenantId: string | null }[], at: string) => {
  for (let start = 0; start < cancelled.length; start += SKIPPED_EVENT_BATCH_SIZE) {
    const events = cancelled.slice(start, start + SKIPPED_EVENT_BATCH_SIZE).flatMap(({ id, tenantId }) => tenantId === null ? [] : [emailEventSchema.parse({
      id: `${id}:skipped:erasure`, tenantId, mailKind: 'transactional', refId: id, type: 'skipped',
      occurredAt: at, createdAt: at, meta: { reason: 'erasure' },
    })]);
    if (events.length > 0) await tx.insert(emailEvents).values(events).onConflictDoNothing();
  }
};

export const cancelOwnedQueuedSends = async (tx: Tx, tenantId: string, input: ErasedSendOwner): Promise<number> => {
  const cancelled = await tx.update(emailOutbox).set(cancelledOutboxValues()).where(and(
    eq(emailOutbox.tenantId, tenantId),
    or(eq(emailOutbox.ownerMemberId, input.memberId), input.contactIds.length === 0 ? undefined : and(
      isNull(emailOutbox.ownerMemberId), inArray(emailOutbox.ownerContactId, input.contactIds),
    )),
    isNotNull(emailOutbox.ownerRecordedAt),
    inArray(emailOutbox.status, ['queued', 'failed']),
    cancellableOutboxSend,
  )).returning({ id: emailOutbox.id, tenantId: emailOutbox.tenantId });
  await recordSkippedErasureEvents(tx, cancelled, input.at);
  return cancelled.length;
};

export const cancelErasedOwnerOutboxSends = async (tx: Tx, ids: readonly string[], at: string): Promise<ReadonlySet<string>> => {
  if (ids.length === 0) return new Set();
  const cancelled = await tx.update(emailOutbox).set(cancelledOutboxValues()).where(and(
    inArray(emailOutbox.id, [...ids]),
    isNotNull(emailOutbox.tenantId),
    or(and(isNotNull(emailOutbox.redactedAt), not(isOwnerlessSend(emailOutbox))), erasedRecordedOutboxOwner(tx)),
    cancellableOutboxSend,
  )).returning({ id: emailOutbox.id, tenantId: emailOutbox.tenantId });
  await recordSkippedErasureEvents(tx, cancelled, at);
  return new Set(cancelled.map(({ id }) => id));
};

export const markSendsByAddressOrConsent = async (
  db: Db,
  tenantId: string,
  input: { memberId: string; email: string; at: string },
): Promise<{ id: string; sesMessageId: string | null }[]> => {
  const address = normalizeEmail(input.email);
  const campaignEligible = and(
    eq(campaignSends.tenantId, tenantId), isNull(campaignSends.redactedAt), campaignSendMayUseIndirectErasure(db, input.memberId),
  );
  const memberConsents = db.select({ id: marketingConsents.id }).from(marketingConsents).where(and(
    eq(marketingConsents.tenantId, tenantId), eq(marketingConsents.memberId, input.memberId),
  ));
  await db.update(emailOutbox).set(redactedOutboxValues(input.at)).where(and(
    eq(emailOutbox.tenantId, tenantId), isNull(emailOutbox.redactedAt), isOwnerlessSend(emailOutbox), sql`lower(btrim(${emailOutbox.to})) = ${address}`,
  ));
  return db.update(campaignSends).set(redactedCampaignValues(input.at)).where(and(
    campaignEligible, or(eq(campaignSends.email, address), inArray(campaignSends.consentRowId, memberConsents)),
  )).returning({ id: campaignSends.id, sesMessageId: campaignSends.sesMessageId });
};

export const persistErasedConsentSendRedactions = async (db: Db, tenantId: string, consentIds: string[], at: string): Promise<void> => {
  if (consentIds.length === 0) return;
  await db.update(campaignSends).set(redactedCampaignValues(at)).where(and(
    eq(campaignSends.tenantId, tenantId), isNull(campaignSends.redactedAt),
    sql`${campaignSends.consentRowId} = any(${sql.param(consentIds)}::text[])`, erasedConsentRedaction(db),
  ));
};
