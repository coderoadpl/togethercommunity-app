import { and, eq, gt, inArray, lte, not, notExists, or, sql, type SQLWrapper } from 'drizzle-orm';

import { memberTombstone, normalizeEmail } from '#core/domain/index.js';
import type { EmailHmac, ErasedAddressBackfillRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { lockEmailEventErasure, scrubInboxPage, scrubStoredEmailEvent, scrubStoredEmailInbox } from './email-event-erasure.js';
import { buyerNoticeOrderId, buyerRefundNoticeMatch, erasurePlaceholder } from './email-send-ownership.js';
import { contactErasureEventMatch, lockErasureAddresses, scrubAddressSuppressions } from './marketing-suppression-privacy.js';
import { campaignSends, emailEvents, emailOutbox, erasedMemberImports, marketingContacts, marketingDirectoryEvents, members, orders, orderStaffRefunds, suppressions, tenants } from './schema.js';

const KEY_PAGE_SIZE = 100;
const KEY_CHECK_SAMPLE_SIZE = 10;

export class InvalidErasureTimestampError extends Error {
  constructor() { super('An erasure record has an invalid timestamp'); }
}

export const checkBackfillAddressKey = async (db: Db, tenantId: string, hmac: EmailHmac) => {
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

const historicalRecipients = (evidence: Awaited<ReturnType<typeof readEvidence>>, hash: (email: string) => string) => {
  const cutoffs = new Map<string, number>();
  const keys = new Set<string>();
  const placeholders = new Set<string>();
  const memberIds = new Set<string>();
  const contactIds = new Set<string>();
  for (const row of evidence) {
    if (row.erasedAt === null) {
      if (row.placeholder === null || hash(row.placeholder) === row.emailHmac) continue;
    } else {
      const erasedAt = Date.parse(row.erasedAt);
      if (!Number.isFinite(erasedAt)) throw new InvalidErasureTimestampError();
      cutoffs.set(row.emailHmac, Math.max(cutoffs.get(row.emailHmac) ?? -Infinity, erasedAt));
      if (row.memberId !== null) placeholders.add(normalizeEmail(memberTombstone(row.memberId).email));
    }
    if (row.placeholder !== null) placeholders.add(normalizeEmail(row.placeholder));
    keys.add(row.emailHmac);
    if (row.memberId !== null) memberIds.add(row.memberId);
    if (row.contactId !== null) contactIds.add(row.contactId);
  }
  return {
    keys: [...keys],
    address: (email: string) => keys.has(hash(email)),
    historicalSend: (email: string, createdAt: string) => Date.parse(createdAt) <= (cutoffs.get(hash(email)) ?? -Infinity),
    placeholder: (email: string) => placeholders.has(normalizeEmail(email)),
    member: (id: string | null) => id !== null && memberIds.has(id),
    contact: (id: string | null) => id !== null && contactIds.has(id),
  };
};

const scopedMemberJoin = (tenantId: string, memberId: SQLWrapper) => and(eq(members.tenantId, tenantId), eq(members.id, memberId));

const readDeliveryCandidates = async (db: Db, tenantId: string) => {
  const sends = await db.select({ id: campaignSends.id, sesMessageId: campaignSends.sesMessageId, email: campaignSends.email,
    contactId: campaignSends.contactId, createdAt: campaignSends.createdAt,
    ownerId: members.id, ownerDeletedAt: members.deletedAt,
  }).from(campaignSends).leftJoin(marketingContacts, and(eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.id, campaignSends.contactId)))
    .leftJoin(members, scopedMemberJoin(tenantId, sql`coalesce(${campaignSends.memberId}, ${marketingContacts.memberId})`))
    .where(eq(campaignSends.tenantId, tenantId));
  const outbox = await db.select({ id: emailOutbox.id, sesMessageId: emailOutbox.sesMessageId, email: emailOutbox.to,
    createdAt: emailOutbox.createdAt, ownerId: members.id, ownerDeletedAt: members.deletedAt,
  }).from(emailOutbox).leftJoin(orderStaffRefunds, buyerRefundNoticeMatch(tenantId))
    .leftJoin(orders, and(eq(orders.tenantId, tenantId), eq(orders.id, buyerNoticeOrderId)))
    .leftJoin(members, scopedMemberJoin(tenantId, orders.memberId)).where(eq(emailOutbox.tenantId, tenantId));
  return { marketing: sends, transactional: outbox };
};

const historicDeliveryRefs = async (db: Db, tenantId: string, recipients: ReturnType<typeof historicalRecipients>) => {
  const { marketing: sends, transactional: outbox } = await readDeliveryCandidates(db, tenantId);
  const attributedToErased = (row: (typeof outbox)[number]) => {
    if (row.ownerId !== null && row.ownerDeletedAt === null) return false;
    return recipients.placeholder(row.email)
      || (row.ownerDeletedAt !== null && recipients.member(row.ownerId))
      || recipients.historicalSend(row.email, row.createdAt);
  };
  const marketing = sends.filter((row) => recipients.contact(row.contactId) || attributedToErased(row));
  const transactional = outbox.filter(attributedToErased);
  return {
    marketing: new Set(marketing.map((row) => row.id)),
    transactional: new Set(transactional.map((row) => row.id)),
    messageIds: new Set([...marketing, ...transactional].flatMap((row) => row.sesMessageId === null ? [] : [row.sesMessageId])),
  };
};

const DELIVERY_PAGE_SIZE = 500;

const scrubDeliveryEvents = async (db: Db, tenantId: string, refs: Awaited<ReturnType<typeof historicDeliveryRefs>>, apply: boolean) => {
  let changed = 0;
  for (const kind of ['marketing', 'transactional'] as const) {
    const ids = [...refs[kind]];
    for (let offset = 0; offset < ids.length; offset += DELIVERY_PAGE_SIZE) {
      const batch = ids.slice(offset, offset + DELIVERY_PAGE_SIZE);
      let cursor: string | undefined;
      do {
        const result = await db.transaction(async (tx) => {
          await lockEmailEventErasure(tx, tenantId);
          const rows = await tx.select().from(emailEvents).where(and(eq(emailEvents.tenantId, tenantId), eq(emailEvents.mailKind, kind),
            inArray(emailEvents.refId, batch), cursor === undefined ? undefined : gt(emailEvents.id, cursor)))
            .orderBy(emailEvents.id).limit(DELIVERY_PAGE_SIZE);
          let pageChanged = 0;
          for (const row of rows) if (await scrubStoredEmailEvent(tx, tenantId, row, apply)) pageChanged += 1;
          return { changed: pageChanged, next: rows.length === DELIVERY_PAGE_SIZE ? rows.at(-1)?.id : undefined };
        });
        changed += result.changed;
        cursor = result.next;
      } while (cursor !== undefined);
    }
  }
  return changed;
};

export const backfillErasedAddresses = async (db: Db, tenantId: string, hmac: EmailHmac, apply: boolean) => {
  const { recipients, refs } = await db.transaction(async (tx) => {
    const recipients = historicalRecipients(await readEvidence(tx, tenantId), (email) => hmac.compute(tenantId, email));
    const refs = recipients.keys.length === 0 ? null : await historicDeliveryRefs(tx, tenantId, recipients);
    return { recipients, refs };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  const inbox = await scrubStoredEmailInbox(db, tenantId, (event) => refs !== null && (refs.messageIds.has(event.messageId)
    || (event.campaignSendId !== undefined && refs.marketing.has(event.campaignSendId))
    || event.recipients.some(recipients.address)), apply, hmac, { lockEachPage: true });
  const eventsToScrub = refs === null ? 0 : await scrubDeliveryEvents(db, tenantId, refs, apply);
  let suppressionsToScrub = 0;
  for (let offset = 0; offset < recipients.keys.length; offset += KEY_PAGE_SIZE) {
    const keys = recipients.keys.slice(offset, offset + KEY_PAGE_SIZE);
    suppressionsToScrub += await db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      await lockErasureAddresses(tx, tenantId, keys);
      return scrubAddressSuppressions(tx, tenantId, keys, apply);
    });
  }
  return { addressKeys: recipients.keys.length, suppressionsToScrub, receiptsToScrub: inbox.changed, eventsToScrub };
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
  checkAddressKey: (tenantId, hmac) => checkBackfillAddressKey(db, tenantId, hmac),
  readSnapshot: (tenantId, read) => db.transaction((tx) => read({
    readEvidence: () => readEvidence(tx, tenantId),
    readDeliveryCandidates: () => readDeliveryCandidates(tx, tenantId),
  }), { isolationLevel: 'repeatable read', accessMode: 'read only' }),
  scrubInboxPage: (tenantId, matcher, apply, afterId) => db.transaction(async (tx) => {
    await lockEmailEventErasure(tx, tenantId);
    const { changed, next } = await scrubInboxPage(tx, tenantId, matcher.matches, apply, matcher.hmac, afterId ?? undefined);
    return { changed, next: next ?? null };
  }),
  scrubEventPage: (tenantId, kind, refIds, after, apply) => db.transaction(async (tx) => {
    await lockEmailEventErasure(tx, tenantId);
    const ref = sql<string>`${emailEvents.refId} collate "C"`;
    const seek = after === null ? undefined : or(
      gt(ref, after.refId),
      after.eventId === null ? undefined : and(eq(ref, after.refId), gt(emailEvents.id, after.eventId)),
    );
    const rows = await tx.select().from(emailEvents).where(and(eq(emailEvents.tenantId, tenantId), eq(emailEvents.mailKind, kind),
      inArray(emailEvents.refId, refIds), seek)).orderBy(ref, emailEvents.id).limit(DELIVERY_PAGE_SIZE);
    let changed = 0;
    for (const row of rows) if (await scrubStoredEmailEvent(tx, tenantId, row, apply)) changed += 1;
    const last = rows.length === DELIVERY_PAGE_SIZE ? rows.at(-1) : undefined;
    return { changed, next: last === undefined ? null : { refId: last.refId, eventId: last.id } };
  }),
  scrubSuppressionKeys: (tenantId, keys, apply) => db.transaction(async (tx) => {
    await lockEmailEventErasure(tx, tenantId);
    await lockErasureAddresses(tx, tenantId, keys);
    return scrubAddressSuppressions(tx, tenantId, keys, apply);
  }),
});
