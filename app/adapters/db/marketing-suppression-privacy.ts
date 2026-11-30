import { and, eq, exists, inArray, isNotNull, isNull, not, or, sql, type SQLWrapper } from 'drizzle-orm';

import { normalizeEmail, type Suppression } from '#core/domain/index.js';
import type { SuppressionRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { marketingContactErasureProof } from './marketing-contact-erasure-proof.js';
import { campaignSends, emailOutbox, erasedMemberImports, marketingContacts, marketingDirectoryEvents, members, suppressions, tenants } from './schema.js';

export const scrubErasedSuppression = (suppression: Suppression): Suppression => ({
  ...suppression,
  email: null,
  meta: null,
  sourceRef: suppression.reason === 'manual' ? null : suppression.sourceRef,
});

export const lockErasureAddresses = async (db: Db, tenantId: string, emailHashes: string[]): Promise<void> => {
  for (const emailHmac of [...new Set(emailHashes)].sort()) {
    await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${tenantId + ':' + emailHmac}, 815))`);
  }
};

export const scrubAddressSuppressions = async (db: Db, tenantId: string, emailHashes: string[], apply = true): Promise<number> => {
  const manual = eq(suppressions.reason, 'manual');
  const dirty = and(eq(suppressions.tenantId, tenantId), inArray(suppressions.emailHmac, emailHashes), or(
    isNotNull(suppressions.email), isNotNull(suppressions.meta), and(manual, isNotNull(suppressions.sourceRef)),
  ));
  if (!apply) return db.$count(suppressions, dirty);
  const rows = await db.update(suppressions).set({
    email: null,
    meta: null,
    sourceRef: sql`case when ${manual} then null else ${suppressions.sourceRef} end`,
  }).where(dirty).returning({ id: suppressions.id });
  return rows.length;
};

const sendFeedbackBlock = (db: Db, tenantId: string) => sql<boolean>`(${inArray(suppressions.reason, ['hard_bounce', 'complaint'])} and (${
  exists(db.select({ id: campaignSends.id }).from(campaignSends).where(and(eq(campaignSends.tenantId, tenantId), eq(campaignSends.id, suppressions.sourceRef))))
} or ${exists(db.select({ id: emailOutbox.id }).from(emailOutbox).where(and(eq(emailOutbox.tenantId, tenantId), eq(emailOutbox.id, suppressions.sourceRef))))}))`;

export const contactErasureEventMatch = (tenantId: string, contactId: SQLWrapper) => and(
  eq(marketingDirectoryEvents.tenantId, tenantId), eq(marketingDirectoryEvents.subjectKind, 'contact'),
  eq(marketingDirectoryEvents.subjectId, contactId), eq(marketingDirectoryEvents.type, 'contact_erased'),
);

export const isSuppressionSubjectErased = async (
  db: Db,
  tenantId: string,
  input: Omit<Parameters<SuppressionRepository['isErased']>[1], 'email'> & { campaignSendId?: string | null },
  feedbackEmail?: string,
): Promise<boolean> => {
  const sendContact = input.campaignSendId == null ? undefined : exists(db.select({ id: campaignSends.id }).from(campaignSends).where(and(
    eq(campaignSends.tenantId, tenantId), eq(campaignSends.id, input.campaignSendId), eq(campaignSends.contactId, marketingContacts.id),
  )));
  const deletedFeedbackMember = feedbackEmail === undefined ? undefined : exists(db.select({ id: members.id }).from(members).where(and(
    eq(members.tenantId, tenantId), isNotNull(members.deletedAt),
    or(sql`lower(btrim(${members.email})) = ${normalizeEmail(feedbackEmail)}`, input.memberId == null ? undefined : eq(members.id, input.memberId)),
  )));
  const [row] = await db.select({ erased: sql<boolean>`${or(
    exists(db.select({ id: erasedMemberImports.memberId }).from(erasedMemberImports).where(and(
      eq(erasedMemberImports.tenantId, tenantId),
      or(eq(erasedMemberImports.emailHmac, input.emailHmac), feedbackEmail !== undefined || input.memberId == null ? undefined : eq(erasedMemberImports.memberId, input.memberId)),
    ))),
    deletedFeedbackMember,
    exists(db.select({ id: marketingContacts.id }).from(marketingContacts).where(and(
      eq(marketingContacts.tenantId, tenantId),
      marketingContactErasureProof(db, true),
      or(eq(marketingContacts.emailHmac, input.emailHmac), input.contactId == null ? undefined : eq(marketingContacts.id, input.contactId), sendContact),
    ))),
    exists(db.select({ id: suppressions.id }).from(suppressions).where(and(
      eq(suppressions.tenantId, tenantId), eq(suppressions.emailHmac, input.emailHmac),
      or(eq(suppressions.reason, 'erasure'), and(isNull(suppressions.email), not(sendFeedbackBlock(db, tenantId)))),
    ))),
  )}` }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return row?.erased === true;
};
