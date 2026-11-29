import { and, eq, exists, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import { normalizeEmail, type Suppression } from '#core/domain/index.js';
import type { SuppressionRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { campaignSends, erasedMemberImports, marketingContacts, marketingDirectoryEvents, members, suppressions, tenants } from './schema.js';

const opaqueReference = /^[A-Za-z0-9_:/.-]+$/;

export const scrubErasedSuppression = (suppression: Suppression): Suppression => ({
  ...suppression,
  email: null,
  meta: null,
  sourceRef: suppression.reason === 'manual' && !opaqueReference.test(suppression.sourceRef ?? '') ? null : suppression.sourceRef,
});

export const scrubAddressSuppressions = async (db: Db, tenantId: string, emailHashes: string[]): Promise<void> => {
  await db.update(suppressions).set({
    email: null,
    meta: null,
    sourceRef: sql`case when ${suppressions.reason} = 'manual' and ${suppressions.sourceRef} !~ ${opaqueReference.source} then null else ${suppressions.sourceRef} end`,
  }).where(and(eq(suppressions.tenantId, tenantId), inArray(suppressions.emailHmac, emailHashes)));
};

export const hasScrubbedSuppression = async (db: Db, tenantId: string, emailHmac: string): Promise<boolean> => (
  await db.select({ id: suppressions.id }).from(suppressions).where(and(
    eq(suppressions.tenantId, tenantId), eq(suppressions.emailHmac, emailHmac), isNull(suppressions.email),
  )).limit(1)
).length !== 0;

export const isSuppressionSubjectErased = async (
  db: Db,
  tenantId: string,
  input: Omit<Parameters<SuppressionRepository['isErased']>[1], 'email'> & { campaignSendId?: string | null },
  feedbackEmail?: string,
): Promise<boolean> => {
  const sendContact = input.campaignSendId == null ? undefined : exists(db.select({ id: campaignSends.id }).from(campaignSends).where(and(
    eq(campaignSends.tenantId, tenantId), eq(campaignSends.id, input.campaignSendId), eq(campaignSends.contactId, marketingContacts.id),
  )));
  const contactErasureEvent = exists(db.select({ id: marketingDirectoryEvents.id }).from(marketingDirectoryEvents).where(and(
    eq(marketingDirectoryEvents.tenantId, tenantId), eq(marketingDirectoryEvents.subjectKind, 'contact'),
    eq(marketingDirectoryEvents.subjectId, marketingContacts.id), eq(marketingDirectoryEvents.type, 'contact_erased'),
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
      contactErasureEvent,
      or(eq(marketingContacts.emailHmac, input.emailHmac), input.contactId == null ? undefined : eq(marketingContacts.id, input.contactId), sendContact),
    ))),
    exists(db.select({ id: suppressions.id }).from(suppressions).where(and(eq(suppressions.tenantId, tenantId), eq(suppressions.reason, 'erasure'), eq(suppressions.emailHmac, input.emailHmac)))),
  )}` }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return row?.erased === true;
};
