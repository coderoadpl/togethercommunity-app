import { and, eq, exists, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';

import { normalizeEmail, REDACTED_MARKETING_SEND_SUBJECT } from '#core/domain/index.js';

import type { Db } from './client.js';
import { buyerRefundNoticeMatch, campaignSendMayUseIndirectErasure, erasedConsentRedaction, isOwnerlessSend } from './email-send-ownership.js';
import { campaignSends, emailOutbox, marketingConsents, orders, orderStaffRefunds } from './schema.js';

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

export const markOwnerSendsRedacted = async (
  db: Db,
  tenantId: string,
  input: { memberId: string; contactIds: string[]; at: string },
): Promise<void> => {
  const matches = (send: typeof emailOutbox | typeof campaignSends) => and(
    eq(send.tenantId, tenantId), isNull(send.redactedAt), or(
      eq(send.ownerMemberId, input.memberId),
      input.contactIds.length === 0 ? undefined : inArray(send.ownerContactId, input.contactIds),
    ),
  );
  await db.update(emailOutbox).set(redactedOutboxValues(input.at)).where(matches(emailOutbox));
  await db.update(campaignSends).set(redactedCampaignValues(input.at)).where(matches(campaignSends));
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
