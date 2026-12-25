import { and, asc, eq, gt, inArray, isNotNull, or, sql } from 'drizzle-orm';

import { emailEventSchema, normalizeEmail, snapshotPayloadsEqual, type EmailEventType } from '#core/domain/index.js';
import { readStoredMarketingSesCorrelations, scrubErasedMarketingSnsBody, type MarketingSesCorrelation } from '#core/domain/marketing-sns-erasure.js';
import { scrubErasedEmailEvent } from '#core/domain/email-event-erasure.js';
import { marketingSnsJsonValue, storedCanonicalSnsEnvelopeSchema } from '#core/domain/marketing-sns-inbox.js';
import type { EmailHmac } from '#core/server/index.js';

import { createContentHash } from '../crypto/content-hash.js';
import type { Db } from './client.js';
import { campaignSendMayUseIndirectErasure, isOwnerlessSend, sendRedaction } from './email-send-ownership.js';
import { marketingContactErasureProof } from './marketing-contact-erasure-proof.js';
import { campaignSends, emailEvents, emailOutbox, erasedMemberImports, marketingContacts, marketingSnsInbox, members, suppressions } from './schema.js';

const emailEventErasureKey = (tenantId: string) => sql`hashtextextended(${tenantId}, 814)`;

export const shareEmailEventErasureLock = async (db: Db, tenantId: string): Promise<void> => {
  await db.execute(sql`select pg_advisory_xact_lock_shared(${emailEventErasureKey(tenantId)})`);
};

export const lockEmailEventErasure = async (db: Db, tenantId: string): Promise<void> => {
  // Feedback and erasure must observe one order, including feedback that started before the member was erased.
  await db.execute(sql`select pg_advisory_xact_lock(${emailEventErasureKey(tenantId)})`);
};

const scrubRow = (row: typeof emailEvents.$inferSelect) => scrubErasedEmailEvent(emailEventSchema.parse({
  ...row, occurredAt: new Date(row.occurredAt).toISOString(), createdAt: new Date(row.createdAt).toISOString(),
}));

export const scrubStoredEmailEvent = async (db: Db, tenantId: string, row: typeof emailEvents.$inferSelect, apply: boolean): Promise<boolean> => {
  const scrubbed = scrubRow(row);
  if (snapshotPayloadsEqual(scrubbed.meta, row.meta)) return false;
  if (apply) await db.update(emailEvents).set({ meta: scrubbed.meta }).where(and(eq(emailEvents.tenantId, tenantId), eq(emailEvents.id, row.id)));
  return true;
};

const INBOX_PAGE_SIZE = 500;
type ClassifyCorrelation = (event: MarketingSesCorrelation) => 'scrub' | 'defer' | 'skip';
type ClassifyInboxPage = (correlations: MarketingSesCorrelation[]) => ClassifyCorrelation | Promise<ClassifyCorrelation>;

export const scrubInboxPage = async (
  db: Db, tenantId: string, classifyPage: ClassifyInboxPage, apply: boolean, hmac: EmailHmac, cursor: string | undefined,
) => {
  const rows = await db.select({ id: marketingSnsInbox.id, rawBody: marketingSnsInbox.rawBody, bodySha256: marketingSnsInbox.bodySha256,
    messageType: marketingSnsInbox.messageType, topicArn: marketingSnsInbox.topicArn,
  }).from(marketingSnsInbox).where(and(eq(marketingSnsInbox.tenantId, tenantId), isNotNull(marketingSnsInbox.rawBody),
    cursor === undefined ? undefined : gt(marketingSnsInbox.id, cursor))).orderBy(asc(marketingSnsInbox.id)).limit(INBOX_PAGE_SIZE);
  const page = rows.flatMap((row) => {
    if (row.rawBody === null) return [];
    const canonical = storedCanonicalSnsEnvelopeSchema.safeParse(marketingSnsJsonValue(row.rawBody));
    const canonicalBody = canonical.success ? JSON.stringify(canonical.data) : row.rawBody;
    const correlations = row.messageType === 'Notification' ? readStoredMarketingSesCorrelations(canonicalBody, row.topicArn) : [];
    const bodySha256 = canonical.success ? createContentHash().sha256(canonicalBody) : row.bodySha256;
    return [{ ...row, rawBody: row.rawBody, canonicalBody, correlations, canonicalSha256: bodySha256 }];
  });
  const classify = await classifyPage(page.flatMap(({ correlations }) => correlations));
  const totals = { matched: 0, changed: 0, deferred: 0 };
  for (const row of page) {
    const decisions = row.correlations.map(classify);
    const recipientErased = decisions.includes('scrub');
    const deferred = !recipientErased && decisions.includes('defer');
    if (deferred) totals.deferred += 1;
    const bodySha256 = row.canonicalSha256;
    const rawBody = recipientErased ? scrubErasedMarketingSnsBody(row.canonicalBody, row.topicArn, (email) => hmac.compute(tenantId, email)) : row.canonicalBody;
    const changed = rawBody !== row.rawBody || bodySha256 !== row.bodySha256;
    if (!deferred && (recipientErased || changed)) totals.matched += 1;
    if (!changed) continue;
    if (apply) {
      const [updated] = await db.update(marketingSnsInbox).set({ rawBody, bodySha256 }).where(and(eq(marketingSnsInbox.tenantId, tenantId),
        eq(marketingSnsInbox.id, row.id), eq(marketingSnsInbox.rawBody, row.rawBody))).returning({ id: marketingSnsInbox.id });
      if (updated === undefined) continue;
    }
    if (!deferred) totals.changed += 1;
  }
  return { ...totals, next: rows.length === INBOX_PAGE_SIZE ? rows.at(-1)?.id : undefined };
};

const scrubStoredEmailInbox = async (
  db: Db, tenantId: string, matches: (event: MarketingSesCorrelation) => boolean, apply: boolean, hmac: EmailHmac,
): Promise<{ matched: number; changed: number }> => {
  const totals = { matched: 0, changed: 0 };
  let cursor: string | undefined;
  do {
    const result = await scrubInboxPage(db, tenantId, () => (event) => matches(event) ? 'scrub' : 'skip', apply, hmac, cursor);
    totals.matched += result.matched;
    totals.changed += result.changed;
    cursor = result.next;
  } while (cursor !== undefined);
  return totals;
};

export const scrubMemberEmailEvents = async (
  db: Db,
  tenantId: string,
  input: { memberId: string; email: string; emailHmac: string; markedCampaignSends: { id: string; sesMessageId: string | null }[] },
  hmac: EmailHmac,
): Promise<void> => {
  const address = normalizeEmail(input.email);
  const sends = await db.select({ id: campaignSends.id, sesMessageId: campaignSends.sesMessageId }).from(campaignSends).where(and(eq(campaignSends.tenantId, tenantId), or(
    eq(campaignSends.memberId, input.memberId), sql`lower(btrim(${campaignSends.email})) = ${address}`,
    inArray(campaignSends.contactId, db.select({ id: marketingContacts.id }).from(marketingContacts).where(and(
      eq(marketingContacts.tenantId, tenantId), or(eq(marketingContacts.memberId, input.memberId), eq(marketingContacts.emailHmac, input.emailHmac)),
    ))),
  )));
  const outbox = await db.select({ id: emailOutbox.id, sesMessageId: emailOutbox.sesMessageId }).from(emailOutbox)
    .where(and(eq(emailOutbox.tenantId, tenantId), sql`lower(btrim(${emailOutbox.to})) = ${address}`));
  const campaignLinks = [...sends, ...input.markedCampaignSends];
  const sendIds = new Set(campaignLinks.map((row) => row.id));
  const messageIds = new Set([...campaignLinks, ...outbox].flatMap((row) => row.sesMessageId === null ? [] : [row.sesMessageId]));
  await scrubStoredEmailInbox(db, tenantId, (event) => messageIds.has(event.messageId)
    || (event.campaignSendId !== undefined && sendIds.has(event.campaignSendId))
    || event.recipients.some((email) => normalizeEmail(email) === address), true, hmac);
  const rows = await db.select().from(emailEvents).where(and(eq(emailEvents.tenantId, tenantId), or(
    and(eq(emailEvents.mailKind, 'marketing'), sql`${emailEvents.refId} = any(${sql.param([...sendIds])}::text[])`),
    and(eq(emailEvents.mailKind, 'transactional'), sql`${emailEvents.refId} = any(${sql.param(outbox.map((row) => row.id))}::text[])`),
  )));
  for (const row of rows) await scrubStoredEmailEvent(db, tenantId, row, true);
};

export const repairErasedEmailEvents = async (
  db: Db,
  tenantId: string,
  hmac: EmailHmac,
  apply: boolean,
): Promise<{ matched: Partial<Record<EmailEventType, number>>; changed: Partial<Record<EmailEventType, number>>; unlinked: number; inbox: { matched: number; changed: number } }> => db.transaction(async (tx) => {
  await lockEmailEventErasure(tx, tenantId);
  const erased = await tx.select({ email: members.email }).from(members)
    .where(and(eq(members.tenantId, tenantId), isNotNull(members.deletedAt)));
  const imports = await tx.select({ emailHmac: erasedMemberImports.emailHmac }).from(erasedMemberImports)
    .where(eq(erasedMemberImports.tenantId, tenantId));
  const tombstones = await tx.select({ emailHmac: suppressions.emailHmac }).from(suppressions)
    .where(and(eq(suppressions.tenantId, tenantId), eq(suppressions.reason, 'erasure')));
  const contacts = await tx.select({ emailHmac: marketingContacts.emailHmac }).from(marketingContacts)
    .where(and(eq(marketingContacts.tenantId, tenantId), marketingContactErasureProof(tx, true)));
  const addressHashes = new Set([...imports, ...tombstones, ...contacts].map((row) => row.emailHmac));
  const erasedAddresses = new Set(erased.map((member) => normalizeEmail(member.email)));
  const erasedReceiptAddress = (email: string) => erasedAddresses.has(normalizeEmail(email)) || addressHashes.has(hmac.compute(tenantId, email));
  const sends = await tx.select({
    id: campaignSends.id, sesMessageId: campaignSends.sesMessageId, recipient: campaignSends.email,
    redacted: sendRedaction(tx, campaignSends), addressErasureEligible: campaignSendMayUseIndirectErasure(tx),
  }).from(campaignSends).where(eq(campaignSends.tenantId, tenantId));
  const outbox = await tx.select({
    id: emailOutbox.id, sesMessageId: emailOutbox.sesMessageId, recipient: emailOutbox.to,
    redacted: sendRedaction(tx, emailOutbox), addressErasureEligible: isOwnerlessSend(emailOutbox),
  }).from(emailOutbox).where(eq(emailOutbox.tenantId, tenantId));
  const masked = (row: { redacted: boolean; addressErasureEligible: boolean; recipient: string }) => row.redacted
    || (row.addressErasureEligible && addressHashes.has(hmac.compute(tenantId, row.recipient)));
  const erasedSends = new Set(sends.filter(masked).map((row) => row.id));
  const erasedOutbox = new Set(outbox.filter(masked).map((row) => row.id));
  const knownSends = new Set(sends.map((send) => send.id));
  const knownOutbox = new Set(outbox.map((row) => row.id));
  const matched: Partial<Record<EmailEventType, number>> = {};
  const changed: Partial<Record<EmailEventType, number>> = {};
  let unlinked = 0;
  let cursor: string | undefined;
  while (true) {
    const rows = await tx.select().from(emailEvents).where(and(eq(emailEvents.tenantId, tenantId),
      cursor === undefined ? undefined : gt(emailEvents.id, cursor))).orderBy(asc(emailEvents.id)).limit(500);
    if (rows.length === 0) break;
    for (const row of rows) {
      if (!(row.mailKind === 'marketing' ? knownSends : knownOutbox).has(row.refId)) unlinked += 1;
      if (!(row.mailKind === 'marketing' ? erasedSends : erasedOutbox).has(row.refId)) continue;
      matched[row.type] = (matched[row.type] ?? 0) + 1;
      if (!await scrubStoredEmailEvent(tx, tenantId, row, apply)) continue;
      changed[row.type] = (changed[row.type] ?? 0) + 1;
    }
    cursor = rows.at(-1)?.id;
  }
  const receiptSends = sends.filter((row) => erasedSends.has(row.id) || erasedReceiptAddress(row.recipient));
  const receiptOutbox = outbox.filter((row) => erasedOutbox.has(row.id) || erasedReceiptAddress(row.recipient));
  const receiptSendIds = new Set(receiptSends.map((row) => row.id));
  const messageIds = new Set([...receiptSends, ...receiptOutbox].flatMap((row) => row.sesMessageId === null ? [] : [row.sesMessageId]));
  const inbox = await scrubStoredEmailInbox(tx, tenantId, (event) => messageIds.has(event.messageId)
    || (event.campaignSendId !== undefined && receiptSendIds.has(event.campaignSendId))
    || event.recipients.some(erasedReceiptAddress), apply, hmac);
  return { matched, changed, unlinked, inbox };
}, { isolationLevel: 'read committed' });
