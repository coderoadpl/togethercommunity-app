import { and, eq, exists, inArray, isNull, or, sql } from 'drizzle-orm';

import { normalizeEmail } from '#core/domain/index.js';

import type { Db } from './client.js';
import { buyerRefundNoticeMatch, erasedSendConsent, isOwnerlessSend } from './email-send-ownership.js';
import { campaigns, campaignSends, emailOutbox, marketingConsents, orders, orderStaffRefunds } from './schema.js';

export const eraseMemberSendSubjects = async (
  db: Db,
  tenantId: string,
  input: { memberId: string; email: string; tombstoneEmail: string },
): Promise<void> => {
  const campaignName = db.select({ name: campaigns.name }).from(campaigns).where(and(
    eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignSends.campaignId),
  ));
  const addressedToCurrentEmail = eq(campaignSends.email, input.email);
  await db.update(campaignSends).set({
    memberId: sql`case when ${addressedToCurrentEmail} then null else ${campaignSends.memberId} end`,
    email: sql`case when ${addressedToCurrentEmail} then ${input.tombstoneEmail} else ${campaignSends.email} end`,
    subject: sql`coalesce(nullif((${campaignName}), ''), 'marketing-campaign')`,
  }).where(and(eq(campaignSends.tenantId, tenantId), eq(campaignSends.memberId, input.memberId)));

  const memberRefund = db.select({ id: orderStaffRefunds.id }).from(orderStaffRefunds)
    .innerJoin(orders, and(eq(orders.tenantId, tenantId), eq(orders.id, orderStaffRefunds.orderId)))
    .where(and(buyerRefundNoticeMatch(tenantId), eq(orders.memberId, input.memberId)));
  await db.update(emailOutbox).set({
    payload: sql`jsonb_set(${emailOutbox.payload}, '{subject}', to_jsonb(${emailOutbox.kind}))`,
  }).where(and(eq(emailOutbox.tenantId, tenantId), eq(emailOutbox.status, 'sent'), exists(memberRefund)));
};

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
  await db.update(emailOutbox).set({ redactedAt: input.at }).where(matches(emailOutbox));
  await db.update(campaignSends).set({ redactedAt: input.at }).where(matches(campaignSends));
};

export const markOwnerlessSendsRedacted = async (
  db: Db,
  tenantId: string,
  input: { memberId: string; email: string; at: string },
): Promise<void> => {
  const address = normalizeEmail(input.email);
  const ownerless = (send: typeof emailOutbox | typeof campaignSends) => and(
    eq(send.tenantId, tenantId), isNull(send.redactedAt), isOwnerlessSend(send),
  );
  const memberConsents = db.select({ id: marketingConsents.id }).from(marketingConsents).where(and(
    eq(marketingConsents.tenantId, tenantId), eq(marketingConsents.memberId, input.memberId),
  ));
  await db.update(emailOutbox).set({ redactedAt: input.at }).where(and(
    ownerless(emailOutbox), sql`lower(btrim(${emailOutbox.to})) = ${address}`,
  ));
  await db.update(campaignSends).set({ redactedAt: input.at }).where(and(
    ownerless(campaignSends), or(sql`lower(btrim(${campaignSends.email})) = ${address}`, inArray(campaignSends.consentRowId, memberConsents)),
  ));
};

export const persistErasedConsentSendRedactions = async (db: Db, tenantId: string, consentIds: string[], at: string): Promise<void> => {
  if (consentIds.length === 0) return;
  await db.update(campaignSends).set({ redactedAt: at, subject: 'marketing-campaign' }).where(and(
    eq(campaignSends.tenantId, tenantId), isNull(campaignSends.redactedAt), isOwnerlessSend(campaignSends),
    sql`${campaignSends.consentRowId} = any(${sql.param(consentIds)}::text[])`, erasedSendConsent(db),
  ));
};
