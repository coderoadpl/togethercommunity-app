import { and, eq, gt, inArray, isNotNull, isNull, lte, not, notExists, or, sql, type SQLWrapper } from 'drizzle-orm';

import type { MarketingSesCorrelation } from '#core/domain/marketing-sns-erasure.js';
import type { BackfillPageMode, BackfillPageResult, EmailHmac, ErasedAddressBackfillRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { lockEmailEventErasure, scrubInboxPage, scrubStoredEmailEvent } from './email-event-erasure.js';
import { buyerNoticeOrderId, buyerRefundNoticeMatch, erasurePlaceholder } from './email-send-ownership.js';
import { contactErasureEventMatch, lockErasureAddresses, scrubAddressSuppressions } from './marketing-suppression-privacy.js';
import { lockNotAvailable } from './pg-errors.js';
import { createPlatformAuditRepository } from './platform-audit.js';
import { campaignSends, emailEvents, emailOutbox, erasedMemberImports, marketingContacts, marketingDirectoryEvents, members, orders, orderStaffRefunds, suppressions, tenants } from './schema.js';

const KEY_CHECK_SAMPLE_SIZE = 10;

const checkAddressKey = async (db: Db, tenantId: string, hmac: EmailHmac) => {
  const erasedContact = db.select({ id: marketingDirectoryEvents.id }).from(marketingDirectoryEvents)
    .where(contactErasureEventMatch(tenantId, marketingContacts.id));
  const sample = await db.select({ email: marketingContacts.email, emailHmac: marketingContacts.emailHmac }).from(marketingContacts)
    .where(and(eq(marketingContacts.tenantId, tenantId),
      not(erasurePlaceholder(marketingContacts.email)), notExists(erasedContact)))
    .orderBy(marketingContacts.id).limit(KEY_CHECK_SAMPLE_SIZE);
  if (sample.length === 0) return 'unverified';
  return sample.some(({ email, emailHmac }) => hmac.compute(tenantId, email) === emailHmac) ? 'matches' : 'mismatch';
};

const addressEvidence = (db: Db, tenantId: string) => db.select({
  emailHmac: erasedMemberImports.emailHmac,
  erasedAt: sql<string | null>`${erasedMemberImports.erasedAt}`.as('erased_at'),
  memberId: sql<string | null>`${erasedMemberImports.memberId}`.as('member_id'),
  contactId: sql<string | null>`null::text`.as('contact_id'),
  placeholder: sql<string | null>`null::text`.as('placeholder'),
}).from(erasedMemberImports).where(eq(erasedMemberImports.tenantId, tenantId)).unionAll(db.select({
  emailHmac: suppressions.emailHmac,
  erasedAt: sql<string>`${suppressions.createdAt}::text`.as('erased_at'),
  memberId: suppressions.sourceRef,
  contactId: sql<string | null>`null::text`,
  placeholder: sql<string | null>`null::text`,
}).from(suppressions).where(and(eq(suppressions.tenantId, tenantId), eq(suppressions.reason, 'erasure')))).unionAll(db.select({
  emailHmac: marketingContacts.emailHmac,
  erasedAt: marketingDirectoryEvents.occurredAt,
  memberId: sql<string | null>`null::text`,
  contactId: sql<string | null>`${marketingContacts.id}`,
  placeholder: sql<string | null>`case when ${erasurePlaceholder(marketingContacts.email)} then ${marketingContacts.email} end`,
}).from(marketingContacts).innerJoin(marketingDirectoryEvents, contactErasureEventMatch(tenantId, marketingContacts.id))
  .where(eq(marketingContacts.tenantId, tenantId))).unionAll(db.select({
  emailHmac: marketingContacts.emailHmac,
  erasedAt: sql<string | null>`null::text`,
  memberId: marketingContacts.memberId,
  contactId: sql<string | null>`${marketingContacts.id}`,
  placeholder: sql<string | null>`${marketingContacts.email}`,
}).from(marketingContacts).where(and(eq(marketingContacts.tenantId, tenantId), erasurePlaceholder(marketingContacts.email)))).as('address_evidence');

const readEvidence = (db: Db, tenantId: string) => {
  const evidence = addressEvidence(db, tenantId);
  return db.select().from(evidence);
};

const scopedMemberJoin = (tenantId: string, memberId: SQLWrapper) => and(eq(members.tenantId, tenantId), eq(members.id, memberId));

const marketingOwners = (db: Db, tenantId: string) => db.select({ id: campaignSends.id,
  sesMessageId: campaignSends.sesMessageId, email: campaignSends.email, contactId: campaignSends.contactId,
  createdAt: campaignSends.createdAt, ownerId: members.id, ownerDeletedAt: members.deletedAt,
}).from(campaignSends).leftJoin(marketingContacts, and(eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.id, campaignSends.contactId)))
  .leftJoin(members, scopedMemberJoin(tenantId, sql`coalesce(${campaignSends.memberId}, ${marketingContacts.memberId})`));

const transactionalOwners = (db: Db, tenantId: string) => db.select({ id: emailOutbox.id,
  sesMessageId: emailOutbox.sesMessageId, email: emailOutbox.to, createdAt: emailOutbox.createdAt,
  ownerId: members.id, ownerDeletedAt: members.deletedAt,
}).from(emailOutbox).leftJoin(orderStaffRefunds, buyerRefundNoticeMatch(tenantId))
  .leftJoin(orders, and(eq(orders.tenantId, tenantId), eq(orders.id, buyerNoticeOrderId)))
  .leftJoin(members, scopedMemberJoin(tenantId, orders.memberId));

const readDeliveryCandidates = async (db: Db, tenantId: string) => ({
  marketing: await marketingOwners(db, tenantId).where(eq(campaignSends.tenantId, tenantId)),
  transactional: await transactionalOwners(db, tenantId).where(eq(emailOutbox.tenantId, tenantId)),
});

const currentLiveOwners = async (db: Db, tenantId: string, kind: 'marketing' | 'transactional', refIds: string[], messageIds: string[] = []) => {
  if (refIds.length === 0 && messageIds.length === 0) return [];
  const live = and(isNotNull(members.id), isNull(members.deletedAt));
  if (kind === 'marketing') {
    const sends = await db.select({ id: campaignSends.id, contactId: campaignSends.contactId }).from(campaignSends)
      .where(and(eq(campaignSends.tenantId, tenantId), or(inArray(campaignSends.id, refIds), inArray(campaignSends.sesMessageId, messageIds))))
      .orderBy(campaignSends.id).for('no key update', { noWait: true });
    if (sends.length === 0) return [];
    const contactIds = [...new Set(sends.flatMap(({ contactId }) => contactId === null ? [] : [contactId]))];
    if (contactIds.length > 0) await db.select({ id: marketingContacts.id }).from(marketingContacts)
      .where(and(eq(marketingContacts.tenantId, tenantId), inArray(marketingContacts.id, contactIds)))
      .orderBy(marketingContacts.id).for('no key update', { noWait: true });
    return marketingOwners(db, tenantId).where(and(eq(campaignSends.tenantId, tenantId), inArray(campaignSends.id, sends.map(({ id }) => id)), live));
  }
  const outbox = await db.select({ id: emailOutbox.id }).from(emailOutbox)
    .where(and(eq(emailOutbox.tenantId, tenantId), or(inArray(emailOutbox.id, refIds), inArray(emailOutbox.sesMessageId, messageIds))))
    .orderBy(emailOutbox.id).for('no key update', { noWait: true });
  if (outbox.length === 0) return [];
  return transactionalOwners(db, tenantId).where(and(eq(emailOutbox.tenantId, tenantId), inArray(emailOutbox.id, outbox.map(({ id }) => id)), live));
};

type BackfillInboxMatcher = Parameters<ErasedAddressBackfillRepository['scrubInboxPage']>[1];

const matchInboxPage = async (db: Db, tenantId: string, matcher: BackfillInboxMatcher, correlations: MarketingSesCorrelation[]) => {
  const candidates = new Map(correlations.filter(matcher.matches).map((event) => [event, matcher.refsForMessage(event.messageId)]));
  const messageIds = new Set<string>();
  const marketingIds = new Set<string>();
  const transactionalIds = new Set<string>();
  for (const [event, refs] of candidates) {
    messageIds.add(event.messageId);
    if (event.campaignSendId !== undefined) marketingIds.add(event.campaignSendId);
    if (refs.marketing !== undefined) marketingIds.add(refs.marketing);
    if (refs.transactional !== undefined) transactionalIds.add(refs.transactional);
  }
  const marketing = await currentLiveOwners(db, tenantId, 'marketing', [...marketingIds], [...messageIds]);
  const transactional = await currentLiveOwners(db, tenantId, 'transactional', [...transactionalIds], [...messageIds]);
  const liveMarketingIds = new Set(marketing.map(({ id }) => id));
  const liveTransactionalIds = new Set(transactional.map(({ id }) => id));
  const liveMessageIds = new Set([...marketing, ...transactional].map(({ sesMessageId }) => sesMessageId));
  return (event: MarketingSesCorrelation) => {
    const refs = candidates.get(event);
    return refs !== undefined && !liveMessageIds.has(event.messageId)
      && (event.campaignSendId === undefined || !liveMarketingIds.has(event.campaignSendId))
      && (refs.marketing === undefined || !liveMarketingIds.has(refs.marketing))
      && (refs.transactional === undefined || !liveTransactionalIds.has(refs.transactional));
  };
};

const DELIVERY_PAGE_SIZE = 500;

const auditChangedPage = async (tx: Db, mode: BackfillPageMode, changed: number) => {
  if (mode.apply && changed > 0) await createPlatformAuditRepository(tx).record(mode.audit(changed));
};

const runDeliveryPage = async <Position>(db: Db, tenantId: string, after: Position | null,
  scrub: (tx: Db) => Promise<{ changed: number; next: Position | null }>,
): Promise<BackfillPageResult<Position>> => {
  try {
    return await db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      return scrub(tx);
    });
  } catch (error) {
    if (!lockNotAvailable(error)) throw error;
    return { changed: 0, next: after, busy: true };
  }
};

export const createErasedAddressBackfillRepository = (db: Db): ErasedAddressBackfillRepository => ({
  listTenantIds: async ({ tenantId, afterId, createdAtOrBefore, limit }) => {
    const rows = await db.select({ id: tenants.id }).from(tenants).where(and(
      tenantId === null ? undefined : eq(tenants.id, tenantId),
      afterId === null ? undefined : gt(tenants.id, afterId),
      lte(tenants.createdAt, createdAtOrBefore),
    )).orderBy(tenants.id).limit(limit);
    return rows.map(({ id }) => id);
  },
  checkAddressKey: (tenantId, hmac) => checkAddressKey(db, tenantId, hmac),
  readSnapshot: (tenantId, read) => db.transaction((tx) => read({
    readEvidence: () => readEvidence(tx, tenantId),
    readDeliveryCandidates: () => readDeliveryCandidates(tx, tenantId),
  }), { isolationLevel: 'repeatable read', accessMode: 'read only' }),
  scrubInboxPage: (tenantId, matcher, mode, afterId) => runDeliveryPage(db, tenantId, afterId, async (tx) => {
    const { changed, next } = await scrubInboxPage(tx, tenantId, (events) => matchInboxPage(tx, tenantId, matcher, events), mode.apply, matcher.hmac, afterId ?? undefined);
    await auditChangedPage(tx, mode, changed);
    return { changed, next: next ?? null };
  }),
  scrubEventPage: (tenantId, kind, refIds, after, mode) => runDeliveryPage(db, tenantId, after, async (tx) => {
    const ref = sql<string>`${emailEvents.refId} collate "C"`;
    const seek = after === null ? undefined : or(
      gt(ref, after.refId),
      after.eventId === null ? undefined : and(eq(ref, after.refId), gt(emailEvents.id, after.eventId)),
    );
    const liveRefs = new Set((await currentLiveOwners(tx, tenantId, kind, refIds)).map(({ id }) => id));
    const rows = await tx.select().from(emailEvents).where(and(eq(emailEvents.tenantId, tenantId), eq(emailEvents.mailKind, kind),
      inArray(emailEvents.refId, refIds.filter((id) => !liveRefs.has(id))), seek)).orderBy(ref, emailEvents.id).limit(DELIVERY_PAGE_SIZE);
    let changed = 0;
    for (const row of rows) if (await scrubStoredEmailEvent(tx, tenantId, row, mode.apply)) changed += 1;
    await auditChangedPage(tx, mode, changed);
    const last = rows.length === DELIVERY_PAGE_SIZE ? rows.at(-1) : undefined;
    return { changed, next: last === undefined ? null : { refId: last.refId, eventId: last.id } };
  }),
  scrubSuppressionKeys: (tenantId, keys, mode) => db.transaction(async (tx) => {
    await lockEmailEventErasure(tx, tenantId);
    await lockErasureAddresses(tx, tenantId, keys);
    const changed = await scrubAddressSuppressions(tx, tenantId, keys, mode.apply);
    await auditChangedPage(tx, mode, changed);
    return changed;
  }),
});
