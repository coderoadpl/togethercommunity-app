import { and, eq, exists, gt, inArray, isNotNull, isNull, lte, not, notExists, or, sql, type SQLWrapper } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { MarketingSesCorrelation } from '#core/domain/marketing-sns-erasure.js';
import type { BackfillPageMode, BackfillPageResult, EmailHmac, ErasedAddressBackfillRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { lockEmailEventErasure, scrubInboxPage, scrubStoredEmailEvent } from './email-event-erasure.js';
import { buyerNoticeOrderId } from './email-send-ownership.js';
import { erasurePlaceholder, marketingContactErasureProof } from './marketing-contact-erasure-proof.js';
import { contactErasureEventMatch, lockErasureAddresses, scrubAddressSuppressions } from './marketing-suppression-privacy.js';
import { lockNotAvailable } from './pg-errors.js';
import { createPlatformAuditRepository } from './platform-audit.js';
import { campaignSends, emailEvents, emailOutbox, erasedMemberImports, marketingContacts, marketingDirectoryEvents, members, orders, suppressions, tenants } from './schema.js';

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

type SendTable = typeof campaignSends | typeof emailOutbox;

const recordedOwnerMember = (send: SendTable, legacyMemberId: SQLWrapper) =>
  sql`case when ${send.ownerRecordedAt} is null then ${legacyMemberId} else ${send.ownerMemberId} end`;

const ownerState = (db: Db, tenantId: string, send: SendTable) => {
  const contactOwner = and(isNotNull(send.ownerRecordedAt), isNull(send.ownerMemberId), isNotNull(send.ownerContactId));
  const ownerContact = (erased: boolean) => exists(db.select({ id: marketingContacts.id }).from(marketingContacts).where(and(
    eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.id, send.ownerContactId),
    erased ? marketingContactErasureProof(db) : not(marketingContactErasureProof(db)),
  )));
  const memberOwner = isNotNull(members.id);
  const recipient = alias(members, 'campaign_recipient');
  const otherLiveOwner = send === campaignSends
    ? exists(db.select({ id: recipient.id }).from(recipient).where(and(
      eq(recipient.tenantId, tenantId), eq(recipient.id, campaignSends.memberId), isNull(recipient.deletedAt))))
    : and(contactOwner, ownerContact(false));
  return {
    liveOwner: sql<boolean>`coalesce(${or(and(memberOwner, isNull(members.deletedAt)), otherLiveOwner)}, false)`,
    erasedSubject: sql<boolean>`coalesce(${or(isNotNull(send.redactedAt), and(isNotNull(send.ownerRecordedAt), or(
      and(isNotNull(send.ownerMemberId), memberOwner, isNotNull(members.deletedAt)),
      and(contactOwner, ownerContact(true)),
    )))}, false)`,
  };
};

const marketingOwners = (db: Db, tenantId: string) => db.select({ id: campaignSends.id,
  sesMessageId: campaignSends.sesMessageId, email: campaignSends.email, contactId: campaignSends.contactId,
  createdAt: campaignSends.createdAt, ownerId: members.id, ownerDeletedAt: members.deletedAt, ...ownerState(db, tenantId, campaignSends),
}).from(campaignSends).leftJoin(marketingContacts, and(eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.id, campaignSends.contactId)))
  .leftJoin(members, scopedMemberJoin(tenantId, recordedOwnerMember(campaignSends, sql`coalesce(${campaignSends.memberId}, ${marketingContacts.memberId})`)));

const transactionalOwners = (db: Db, tenantId: string) => db.select({ id: emailOutbox.id,
  sesMessageId: emailOutbox.sesMessageId, email: emailOutbox.to, createdAt: emailOutbox.createdAt,
  ownerId: members.id, ownerDeletedAt: members.deletedAt, ...ownerState(db, tenantId, emailOutbox),
}).from(emailOutbox).leftJoin(orders, and(eq(orders.tenantId, tenantId), eq(orders.id, buyerNoticeOrderId(db))))
  .leftJoin(members, scopedMemberJoin(tenantId, recordedOwnerMember(emailOutbox, orders.memberId)));

const readDeliveryCandidates = async (db: Db, tenantId: string) => ({
  marketing: await marketingOwners(db, tenantId).where(eq(campaignSends.tenantId, tenantId)),
  transactional: await transactionalOwners(db, tenantId).where(eq(emailOutbox.tenantId, tenantId)),
});

const lockMarketingOwners = async (db: Db, tenantId: string, refIds: string[], messageIds: string[]) => {
  if (refIds.length === 0 && messageIds.length === 0) return [];
  const sends = await db.select({ id: campaignSends.id, contactId: campaignSends.contactId, ownerContactId: campaignSends.ownerContactId }).from(campaignSends)
    .where(and(eq(campaignSends.tenantId, tenantId), or(inArray(campaignSends.id, refIds), inArray(campaignSends.sesMessageId, messageIds))))
    .orderBy(campaignSends.id).for('no key update', { noWait: true });
  if (sends.length === 0) return [];
  const contactIds = [...new Set(sends.flatMap(({ contactId, ownerContactId }) => [contactId, ownerContactId].filter((id) => id !== null)))].sort();
  if (contactIds.length > 0) await db.select({ id: marketingContacts.id }).from(marketingContacts)
    .where(and(eq(marketingContacts.tenantId, tenantId), inArray(marketingContacts.id, contactIds)))
    .orderBy(marketingContacts.id).for('no key update', { noWait: true });
  return marketingOwners(db, tenantId).where(and(eq(campaignSends.tenantId, tenantId), inArray(campaignSends.id, sends.map(({ id }) => id))));
};

const lockTransactionalOwners = async (db: Db, tenantId: string, refIds: string[], messageIds: string[]) => {
  if (refIds.length === 0 && messageIds.length === 0) return [];
  const outbox = await db.select({ id: emailOutbox.id }).from(emailOutbox)
    .where(and(eq(emailOutbox.tenantId, tenantId), or(inArray(emailOutbox.id, refIds), inArray(emailOutbox.sesMessageId, messageIds))))
    .orderBy(emailOutbox.id).for('no key update', { noWait: true });
  if (outbox.length === 0) return [];
  return transactionalOwners(db, tenantId).where(and(eq(emailOutbox.tenantId, tenantId), inArray(emailOutbox.id, outbox.map(({ id }) => id))));
};

const isLiveOwner = (delivery: { liveOwner: boolean; erasedSubject: boolean }) => delivery.liveOwner && !delivery.erasedSubject;

const byMessageId = <Delivery extends { sesMessageId: string | null }>(rows: Delivery[]) =>
  new Map(rows.flatMap((row) => row.sesMessageId === null ? [] : [[row.sesMessageId, row] as const]));

type BackfillInboxMatcher = Parameters<ErasedAddressBackfillRepository['scrubInboxPage']>[1];

const matchInboxPage = async (db: Db, tenantId: string, matcher: BackfillInboxMatcher, correlations: MarketingSesCorrelation[]) => {
  const candidates = correlations.filter((event) => matcher.matches(event));
  const messageIds = [...new Set(candidates.map(({ messageId }) => messageId))];
  const tagIds = [...new Set(candidates.flatMap(({ campaignSendId }) => campaignSendId === undefined ? [] : [campaignSendId]))];
  const marketing = await lockMarketingOwners(db, tenantId, tagIds, messageIds);
  const marketingByMessage = byMessageId(marketing);
  const byTag = new Map(marketing.map((row) => [row.id, row]));
  const marketingSend = (event: MarketingSesCorrelation) => {
    const send = marketingByMessage.get(event.messageId);
    if (send !== undefined) return send;
    const tagged = event.campaignSendId === undefined ? undefined : byTag.get(event.campaignSendId);
    return tagged?.sesMessageId === null ? tagged : undefined;
  };
  const unresolved = new Set(candidates.filter((event) => marketingSend(event) === undefined).map(({ messageId }) => messageId));
  const transactionalByMessage = byMessageId(await lockTransactionalOwners(db, tenantId, [], [...unresolved]));
  const classify = (event: MarketingSesCorrelation): 'scrub' | 'defer' | 'skip' => {
    const send = marketingSend(event);
    if (send !== undefined) return !isLiveOwner(send) && matcher.matches(event, { kind: 'marketing', id: send.id }) ? 'scrub' : 'skip';
    const outbox = transactionalByMessage.get(event.messageId);
    if (outbox !== undefined) return !isLiveOwner(outbox) && matcher.matches(event, { kind: 'transactional', id: outbox.id }) ? 'scrub' : 'skip';
    return event.recipients.some(matcher.matchesAddress) ? 'defer' : 'skip';
  };
  const matches = new Map(candidates.map((event) => [event, classify(event)]));
  return (event: MarketingSesCorrelation) => matches.get(event) ?? 'skip';
};

const DELIVERY_PAGE_SIZE = 500;

const scrubSendSuppressions = async (db: Db, tenantId: string, sends: { id: string; emailHmac: string }[], apply: boolean) => {
  if (sends.length === 0) return 0;
  await lockErasureAddresses(db, tenantId, sends.map(({ emailHmac }) => emailHmac));
  const dirty = and(eq(suppressions.tenantId, tenantId), inArray(suppressions.reason, ['hard_bounce', 'complaint']),
    or(...sends.map(({ id, emailHmac }) => and(eq(suppressions.sourceRef, id), eq(suppressions.emailHmac, emailHmac)))),
    or(isNotNull(suppressions.email), isNotNull(suppressions.meta)));
  if (!apply) return db.$count(suppressions, dirty);
  return (await db.update(suppressions).set({ email: null, meta: null }).where(dirty).returning({ id: suppressions.id })).length;
};

const auditChangedPage = async (tx: Db, mode: BackfillPageMode, changed: number, suppressionCount = 0) => {
  if (mode.apply && changed + suppressionCount > 0) await createPlatformAuditRepository(tx).record(mode.audit(changed, suppressionCount));
};

const runDeliveryPage = async <Position, Page extends { changed: number; next: Position | null }>(db: Db, tenantId: string, after: Position | null,
  scrub: (tx: Db) => Promise<Page>,
): Promise<Page | Extract<BackfillPageResult<Position>, { busy: true }>> => {
  try {
    return await db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      return scrub(tx);
    }, { isolationLevel: 'read committed' });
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
    const { changed, deferred, next } = await scrubInboxPage(tx, tenantId, (events) => matchInboxPage(tx, tenantId, matcher, events), mode.apply, matcher.hmac, afterId ?? undefined);
    await auditChangedPage(tx, mode, changed);
    return { changed, deferred, next: next ?? null };
  }),
  scrubEventPage: (tenantId, kind, refIds, after, mode, addresses) => runDeliveryPage(db, tenantId, after, async (tx) => {
    const ref = sql<string>`${emailEvents.refId} collate "C"`;
    const seek = after === null ? undefined : or(
      gt(ref, after.refId),
      after.eventId === null ? undefined : and(eq(ref, after.refId), gt(emailEvents.id, after.eventId)),
    );
    const owners = kind === 'marketing' ? await lockMarketingOwners(tx, tenantId, refIds, []) : await lockTransactionalOwners(tx, tenantId, refIds, []);
    const liveRefs = new Set(owners.filter(isLiveOwner).map(({ id }) => id));
    const rows = await tx.select().from(emailEvents).where(and(eq(emailEvents.tenantId, tenantId), eq(emailEvents.mailKind, kind),
      inArray(emailEvents.refId, refIds.filter((id) => !liveRefs.has(id))), seek)).orderBy(ref, emailEvents.id).limit(DELIVERY_PAGE_SIZE);
    const last = rows.length === DELIVERY_PAGE_SIZE ? rows.at(-1) : undefined;
    const pageRefs = owners.filter(({ id }) => !liveRefs.has(id) && (after === null || id > after.refId) && (last === undefined || id <= last.refId));
    const sendAddresses = pageRefs.map(({ id, email }) => ({ id, emailHmac: addresses.hmac.compute(tenantId, email) }));
    const suppressionCount = await scrubSendSuppressions(tx, tenantId, sendAddresses.filter(({ emailHmac }) => !addresses.erasedKeys.has(emailHmac)), mode.apply);
    let changed = 0;
    for (const row of rows) if (await scrubStoredEmailEvent(tx, tenantId, row, mode.apply)) changed += 1;
    await auditChangedPage(tx, mode, changed, suppressionCount);
    return { changed, suppressions: suppressionCount, next: last === undefined ? null : { refId: last.refId, eventId: last.id } };
  }),
  scrubSuppressionKeys: (tenantId, keys, mode) => db.transaction(async (tx) => {
    await lockEmailEventErasure(tx, tenantId);
    await lockErasureAddresses(tx, tenantId, keys);
    const changed = await scrubAddressSuppressions(tx, tenantId, keys, mode.apply);
    await auditChangedPage(tx, mode, changed);
    return changed;
  }, { isolationLevel: 'read committed' }),
});
