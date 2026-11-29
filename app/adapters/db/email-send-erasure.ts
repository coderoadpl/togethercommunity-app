import { and, eq, exists, sql } from 'drizzle-orm';

import type { Db } from './client.js';
import { buyerRefundNoticeMatch } from './email-send-ownership.js';
import { campaigns, campaignSends, emailOutbox, orders, orderStaffRefunds } from './schema.js';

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
