import { and, eq, gt, inArray, sql, type SQLWrapper } from 'drizzle-orm';

import { memberTombstone, normalizeEmail } from '#core/domain/index.js';
import type { EmailHmac } from '#core/server/index.js';

import type { Db } from './client.js';
import { lockEmailEventErasure, scrubStoredEmailEvent, scrubStoredEmailInbox } from './email-event-erasure.js';
import { buyerNoticeOrderId, buyerRefundNoticeMatch, erasurePlaceholder } from './email-send-ownership.js';
import { contactErasureEventMatch, lockErasureAddresses, scrubAddressSuppressions } from './marketing-suppression-privacy.js';
import { campaignSends, emailEvents, emailOutbox, erasedMemberImports, marketingContacts, marketingDirectoryEvents, members, orders, orderStaffRefunds, suppressions } from './schema.js';

const KEY_PAGE_SIZE = 100;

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

const readEvidence = (db: Db, tenantId: string, keys: string[]) => {
  const evidence = addressEvidence(db, tenantId);
  return db.select().from(evidence).where(inArray(evidence.emailHmac, keys));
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
      if (!Number.isFinite(erasedAt)) throw new Error('Invalid erasure timestamp');
      cutoffs.set(row.emailHmac, Math.max(cutoffs.get(row.emailHmac) ?? -Infinity, erasedAt));
      if (row.memberId !== null) placeholders.add(normalizeEmail(memberTombstone(row.memberId).email));
      if (row.placeholder !== null) placeholders.add(normalizeEmail(row.placeholder));
    }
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

const historicDeliveryRefs = async (db: Db, tenantId: string, recipients: ReturnType<typeof historicalRecipients>) => {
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
  const attributedToErased = (row: (typeof outbox)[number]) => recipients.placeholder(row.email)
    || (row.ownerDeletedAt !== null && recipients.member(row.ownerId))
    || ((row.ownerId === null || row.ownerDeletedAt !== null) && recipients.historicalSend(row.email, row.createdAt));
  const marketing = sends.filter((row) => recipients.contact(row.contactId) || attributedToErased(row));
  const transactional = outbox.filter(attributedToErased);
  return {
    marketing: new Set(marketing.map((row) => row.id)),
    transactional: new Set(transactional.map((row) => row.id)),
    messageIds: new Set([...marketing, ...transactional].flatMap((row) => row.sesMessageId === null ? [] : [row.sesMessageId])),
  };
};

const scrubDeliveryEvents = async (db: Db, tenantId: string, refs: Awaited<ReturnType<typeof historicDeliveryRefs>>, apply: boolean, counted: Set<string>) => {
  const batchSize = 500;
  let changed = 0;
  for (const kind of ['marketing', 'transactional'] as const) {
    const ids = [...refs[kind]];
    for (let offset = 0; offset < ids.length; offset += batchSize) {
      const batch = ids.slice(offset, offset + batchSize);
      let cursor: string | undefined;
      while (true) {
        const rows = await db.select().from(emailEvents).where(and(eq(emailEvents.tenantId, tenantId), eq(emailEvents.mailKind, kind),
          inArray(emailEvents.refId, batch), cursor === undefined ? undefined : gt(emailEvents.id, cursor)))
          .orderBy(emailEvents.id).limit(batchSize);
        const last = rows.at(-1);
        if (last === undefined) break;
        for (const row of rows) {
          if (counted.has(row.id) || !await scrubStoredEmailEvent(db, tenantId, row, apply)) continue;
          changed += 1;
          if (!apply) counted.add(row.id);
        }
        cursor = last.id;
      }
    }
  }
  return changed;
};

export const backfillErasedAddresses = async (db: Db, tenantId: string, hmac: EmailHmac, apply: boolean) => {
  const totals = { addressKeys: 0, suppressionsToScrub: 0, receiptsToScrub: 0, eventsToScrub: 0 };
  const countedEvents = new Set<string>();
  const countedReceipts = new Set<string>();
  let cursor: string | undefined;
  while (true) {
    const page = await db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      const evidence = addressEvidence(tx, tenantId);
      const keys = (await tx.selectDistinct({ emailHmac: evidence.emailHmac }).from(evidence)
        .where(cursor === undefined ? undefined : gt(evidence.emailHmac, cursor)).orderBy(evidence.emailHmac).limit(KEY_PAGE_SIZE)).map((row) => row.emailHmac);
      const last = keys.at(-1);
      if (last === undefined) return null;
      const recipients = historicalRecipients(await readEvidence(tx, tenantId, keys), (email) => hmac.compute(tenantId, email));
      if (recipients.keys.length === 0) return { last, addressKeys: 0, suppressionsToScrub: 0, receiptsToScrub: 0, eventsToScrub: 0 };
      await lockErasureAddresses(tx, tenantId, recipients.keys);
      const refs = await historicDeliveryRefs(tx, tenantId, recipients);
      const suppressionCount = await scrubAddressSuppressions(tx, tenantId, recipients.keys, apply);
      const inbox = await scrubStoredEmailInbox(tx, tenantId, (event) => refs.messageIds.has(event.messageId)
        || (event.campaignSendId !== undefined && refs.marketing.has(event.campaignSendId))
        || event.recipients.some(recipients.address), apply, hmac, { matchingOnly: true, ...(apply ? {} : { counted: countedReceipts }) });
      const eventCount = await scrubDeliveryEvents(tx, tenantId, refs, apply, countedEvents);
      return { last, addressKeys: recipients.keys.length, suppressionsToScrub: suppressionCount, receiptsToScrub: inbox.changed, eventsToScrub: eventCount };
    });
    if (page === null) break;
    cursor = page.last;
    totals.addressKeys += page.addressKeys;
    totals.suppressionsToScrub += page.suppressionsToScrub;
    totals.receiptsToScrub += page.receiptsToScrub;
    totals.eventsToScrub += page.eventsToScrub;
  }
  const canonicalized = await db.transaction(async (tx) => {
    await lockEmailEventErasure(tx, tenantId);
    return scrubStoredEmailInbox(tx, tenantId, () => false, apply, hmac, { counted: countedReceipts });
  });
  totals.receiptsToScrub += canonicalized.changed;
  return totals;
};
