import { and, desc, eq, exists, ilike, isNotNull, isNull, lt, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import {
  emailOutboxPayloadSchema,
  emailSendProjectionSchema,
  normalizeEmail,
  renderEmailOutboxPayload,
  type EmailSendListQuery,
  type EmailSendProjection,
} from '#core/domain/index.js';
import type { EmailHmac, EmailSendRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { buyerNoticeOrderId, buyerRefundNoticeMatch, emailSendOwnerRedacted, findErasedAddressHmacs } from './email-send-ownership.js';
import { campaigns, campaignSends, emailEvents, emailOutbox, marketingContacts, members, orders, orderStaffRefunds } from './schema.js';

interface Cursor {
  createdAt: string;
  key: string;
}

const decodeCursor = (value: string): Cursor => {
  const parts = value.split('~');
  const createdAt = decodeURIComponent(parts[0] ?? '');
  const kind = parts[1] ?? '';
  const id = decodeURIComponent(parts[2] ?? '');
  return { createdAt, key: `${kind}:${id}` };
};

const encodeCursor = (send: EmailSendProjection): string =>
  `${encodeURIComponent(send.createdAt)}~${send.kind}~${encodeURIComponent(send.id)}`;

const beforeCursor = (
  createdAt: typeof emailOutbox.createdAt | typeof campaignSends.createdAt,
  id: typeof emailOutbox.id | typeof campaignSends.id,
  kind: EmailSendProjection['kind'],
  cursor: Cursor,
): SQL => or(
  lt(createdAt, cursor.createdAt),
  and(eq(createdAt, cursor.createdAt), sql`(${kind + ':'} || ${id}) < ${cursor.key}`),
) ?? sql`false`;

const transactionalStatus = (status: EmailSendListQuery['status']): status is 'queued' | 'sending' | 'sent' | 'failed' =>
  status === 'queued' || status === 'sending' || status === 'sent' || status === 'failed';

const marketingStatus = (status: EmailSendListQuery['status']): status is 'pending' | 'sending' | 'sent' | 'failed' | 'skipped' =>
  status === 'pending' || status === 'sending' || status === 'sent' || status === 'failed' || status === 'skipped';

const erasurePlaceholder = (recipient: SQLWrapper) =>
  sql<boolean>`coalesce(lower(btrim(${recipient})) ~ '^deleted-.+@anonymized[.]invalid$', false)`;

const transactionalSubject = (payload: unknown, subjectRedacted: boolean) => {
  if (subjectRedacted) {
    const parsed = emailOutboxPayloadSchema.safeParse(payload);
    return parsed.success ? { subject: parsed.data.kind, sourceKind: parsed.data.kind } : null;
  }
  const rendered = renderEmailOutboxPayload(payload);
  return rendered.success ? { subject: rendered.data.subject, sourceKind: rendered.payload.kind } : null;
};

const transactionalProjection = (
  tenantId: string,
  row: typeof emailOutbox.$inferSelect,
  subjectRedacted = false,
): EmailSendProjection | null => {
  const content = transactionalSubject(row.payload, subjectRedacted);
  if (content === null) return null;
  return emailSendProjectionSchema.parse({
    id: row.id,
    tenantId,
    kind: 'transactional',
    recipient: row.to,
    ...content,
    ...(subjectRedacted ? { subjectRedacted } : {}),
    source: row.kind,
    sourceApp: row.sourceApp,
    status: row.status,
    skipReason: null,
    failureCode: row.lastErrorCode,
    failureMessage: subjectRedacted ? null : row.lastError,
    deliveryStatus: row.deliveryStatus,
    deliveryOccurredAt: row.deliveryOccurredAt === null ? null : new Date(row.deliveryOccurredAt).toISOString(),
    campaignId: null,
    campaignName: null,
    sesMessageId: row.sesMessageId,
    transport: row.transport ?? 'platform',
    createdAt: new Date(row.createdAt).toISOString(),
    sentAt: row.sentAt === null ? null : new Date(row.sentAt).toISOString(),
  });
};

const marketingProjection = (
  tenantId: string,
  send: typeof campaignSends.$inferSelect,
  campaignName: string | null,
  subjectRedacted: boolean,
): EmailSendProjection => emailSendProjectionSchema.parse({
  id: send.id,
  tenantId,
  kind: 'marketing',
  recipient: send.email,
  ...(subjectRedacted
    ? { subject: campaignName || 'marketing-campaign', subjectRedacted: true }
    : { subject: send.subject }),
  sourceKind: 'marketing-campaign',
  source: send.source,
  sourceApp: null,
  status: send.status,
    skipReason: send.skipReason,
    failureCode: null,
    failureMessage: null,
  deliveryStatus: send.deliveryStatus,
  deliveryOccurredAt: send.deliveryOccurredAt === null ? null : new Date(send.deliveryOccurredAt).toISOString(),
  campaignId: send.campaignId,
  contactId: send.contactId,
  audienceSnapshotId: send.audienceSnapshotId,
  campaignName,
  sesMessageId: send.sesMessageId,
  transport: 'tenant-ses',
  createdAt: new Date(send.createdAt).toISOString(),
  sentAt: send.sentAt === null ? null : new Date(send.sentAt).toISOString(),
});

type SendFilters = Omit<EmailSendListQuery, 'limit'> & { limit?: number };
type SendSelection = { cursor?: Cursor | undefined; sendId?: string; memberId?: string };

type SendTable = typeof emailOutbox | typeof campaignSends;
const personContact = alias(marketingContacts, 'person_contact');

const personSendFilter = (
  db: Db, tenantId: string, send: SendTable, recipient: SQL<string>, memberId: string | undefined, contactId: string | undefined,
) => {
  const recorded = isNotNull(send.ownerRecordedAt);
  const legacy = isNull(send.ownerRecordedAt);
  if (memberId !== undefined) return or(and(recorded, eq(send.ownerMemberId, memberId)), and(legacy, exists(
    db.select({ id: members.id }).from(members).where(and(
      eq(members.tenantId, tenantId), eq(members.id, memberId), eq(sql<string>`lower(btrim(${members.email}))`, recipient),
    )),
  )));
  if (contactId !== undefined) return exists(db.select({ id: personContact.id }).from(personContact).where(and(
    eq(personContact.tenantId, tenantId), eq(personContact.id, contactId),
    or(and(recorded, eq(send.ownerContactId, personContact.id), or(
      isNull(send.ownerMemberId), eq(send.ownerMemberId, personContact.memberId), eq(personContact.source, 'erasure'),
    )), and(legacy, eq(recipient, personContact.email))),
  )));
  return undefined;
};

const subjectRedaction = (db: Db, send: SendTable, personScope: boolean, legacyProof: SQL<boolean>) =>
  sql<boolean>`(${emailSendOwnerRedacted(db, send)}) or (${send.ownerRecordedAt} is null and (${personScope} or ${legacyProof}))`;

const legacyRedactionFor = async <T>(
  db: Db, hmac: EmailHmac, tenantId: string,
  rows: { send: T & { ownerRecordedAt: string | null }; subjectRedacted: boolean }[], recipient: (send: T) => string,
) => {
  const hashes = new Map<T, string>();
  for (const { send, subjectRedacted } of rows) {
    if (send.ownerRecordedAt === null && !subjectRedacted) hashes.set(send, hmac.compute(tenantId, recipient(send)));
  }
  const erased = await findErasedAddressHmacs(db, tenantId, [...new Set(hashes.values())]);
  return (send: T) => erased.has(hashes.get(send) ?? '');
};

const transactionalRows = async (
  db: Db,
  hmac: EmailHmac,
  tenantId: string,
  query: SendFilters,
  { cursor, sendId, memberId }: SendSelection,
): Promise<EmailSendProjection[]> => {
  if (query.kind === 'marketing' || (query.status !== undefined && !transactionalStatus(query.status)) || query.campaignId !== undefined) return [];
  const filters: SQL[] = [eq(emailOutbox.tenantId, tenantId)];
  if (sendId !== undefined) filters.push(eq(emailOutbox.id, sendId));
  if (query.status !== undefined) filters.push(eq(emailOutbox.status, query.status));
  if (query.deliveryStatus !== undefined) filters.push(eq(emailOutbox.deliveryStatus, query.deliveryStatus));
  if (query.transport !== undefined) filters.push(eq(emailOutbox.transport, query.transport));
  if (query.sourceApp !== undefined) filters.push(eq(emailOutbox.sourceApp, query.sourceApp));
  if (query.runId !== undefined) filters.push(sql`exists (
    select 1 from ${emailEvents}
    where ${emailEvents.tenantId} = ${tenantId}
      and ${emailEvents.mailKind} = 'transactional'
      and ${emailEvents.refId} = ${emailOutbox.id}
      and ${emailEvents.meta}->>'runId' = ${query.runId}
  )`);
  const recipient = sql<string>`lower(btrim(${emailOutbox.to}))`;
  if (query.recipient !== undefined) filters.push(eq(recipient, query.recipient));
  if (query.search !== undefined) filters.push(ilike(emailOutbox.to, `%${query.search}%`));
  if (cursor !== undefined) filters.push(beforeCursor(emailOutbox.createdAt, emailOutbox.id, 'transactional', cursor));
  const contactId = query.contactId;
  const legacyProof = sql<boolean>`${members.deletedAt} is not null or ${erasurePlaceholder(emailOutbox.to)}`;
  const sorted = db.select({
    send: emailOutbox,
    subjectRedacted: subjectRedaction(db, emailOutbox, contactId !== undefined || memberId !== undefined, legacyProof),
  }).from(emailOutbox)
    .leftJoin(orderStaffRefunds, buyerRefundNoticeMatch(tenantId))
    .leftJoin(orders, and(eq(orders.tenantId, tenantId), eq(orders.id, buyerNoticeOrderId)))
    .leftJoin(members, and(eq(members.tenantId, tenantId), eq(members.id, orders.memberId)))
    .where(and(...filters, personSendFilter(db, tenantId, emailOutbox, recipient, memberId, contactId)))
    .orderBy(desc(emailOutbox.createdAt), desc(emailOutbox.id));
  const rows = await (query.limit === undefined ? sorted : sorted.limit(query.limit + 1));
  const legacyErased = await legacyRedactionFor(db, hmac, tenantId, rows, (send) => send.to);
  return rows.flatMap(({ send, subjectRedacted }) => {
    const projection = transactionalProjection(tenantId, send, subjectRedacted || legacyErased(send));
    return projection === null ? [] : [projection];
  });
};

const marketingRows = async (
  db: Db,
  hmac: EmailHmac,
  tenantId: string,
  query: SendFilters,
  { cursor, sendId, memberId }: SendSelection,
): Promise<EmailSendProjection[]> => {
  if (query.kind === 'transactional' || (query.status !== undefined && !marketingStatus(query.status))) return [];
  if (query.transport !== undefined && query.transport !== 'tenant-ses') return [];
  if (query.sourceApp !== undefined) return [];
  const filters: SQL[] = [eq(campaignSends.tenantId, tenantId)];
  if (sendId !== undefined) filters.push(eq(campaignSends.id, sendId));
  if (query.status !== undefined) filters.push(eq(campaignSends.status, query.status));
  if (query.deliveryStatus !== undefined) filters.push(eq(campaignSends.deliveryStatus, query.deliveryStatus));
  if (query.campaignId !== undefined) filters.push(eq(campaignSends.campaignId, query.campaignId));
  if (query.runId !== undefined) filters.push(eq(campaignSends.runId, query.runId));
  const contactId = query.contactId;
  const recipient = sql<string>`lower(btrim(${campaignSends.email}))`;
  if (query.recipient !== undefined) filters.push(eq(recipient, query.recipient));
  if (query.search !== undefined) filters.push(ilike(recipient, `%${normalizeEmail(query.search)}%`));
  if (cursor !== undefined) filters.push(beforeCursor(campaignSends.createdAt, campaignSends.id, 'marketing', cursor));
  const legacyProof = sql<boolean>`
    ${members.deletedAt} is not null
    or ${marketingContacts.source} is not distinct from 'erasure'
    or ${erasurePlaceholder(marketingContacts.email)}
    or ${erasurePlaceholder(campaignSends.email)}
  `;
  const sorted = db.select({
    send: campaignSends,
    campaignName: campaigns.name,
    subjectRedacted: subjectRedaction(db, campaignSends, contactId !== undefined || memberId !== undefined, legacyProof),
  }).from(campaignSends)
    .leftJoin(campaigns, and(
      eq(campaigns.tenantId, tenantId),
      eq(campaigns.id, campaignSends.campaignId),
    ))
    .leftJoin(members, and(eq(members.tenantId, tenantId), eq(members.id, campaignSends.memberId)))
    .leftJoin(marketingContacts, and(
      eq(marketingContacts.tenantId, tenantId),
      eq(marketingContacts.id, campaignSends.contactId),
    ))
    .where(and(...filters, personSendFilter(db, tenantId, campaignSends, recipient, memberId, contactId)))
    .orderBy(desc(campaignSends.createdAt), desc(campaignSends.id));
  const rows = await (query.limit === undefined ? sorted : sorted.limit(query.limit + 1));
  const legacyErased = await legacyRedactionFor(db, hmac, tenantId, rows, (send) => send.email);
  return rows.map(({ send, campaignName, subjectRedacted }) => marketingProjection(tenantId, send, campaignName, subjectRedacted || legacyErased(send)));
};

const newestFirst = (left: EmailSendProjection, right: EmailSendProjection): number =>
  right.createdAt.localeCompare(left.createdAt)
  || `${right.kind}:${right.id}`.localeCompare(`${left.kind}:${left.id}`);

export const createEmailSendRepository = (db: Db, hmac: EmailHmac): EmailSendRepository => {
  const listRows = async (tenantId: string, query: SendFilters, selection: SendSelection = {}) =>
    (await Promise.all([
      transactionalRows(db, hmac, tenantId, query, selection),
      marketingRows(db, hmac, tenantId, query, selection),
    ])).flat().sort(newestFirst);
  const listPage: EmailSendRepository['listPage'] = async (tenantId, query) => {
    const cursor = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
    const rows = await listRows(tenantId, query, { cursor });
    const sends = rows.slice(0, query.limit);
    const lastSend = sends.at(-1);
    return {
      sends,
      nextCursor: rows.length > query.limit && lastSend !== undefined
        ? encodeCursor(lastSend)
        : null,
    };
  };
  return {
    listPage,
    findById: async (tenantId, kind, id, context) => {
      const query = { kind, limit: 1, contactId: context?.contactId };
      const selection = { sendId: id, ...(context?.memberId === undefined ? {} : { memberId: context.memberId }) };
      const rows = kind === 'transactional'
        ? await transactionalRows(db, hmac, tenantId, query, selection)
        : await marketingRows(db, hmac, tenantId, query, selection);
      return rows[0] ?? null;
    },
    listByEmailAcrossKinds: (tenantId, email) => listRows(tenantId, { recipient: normalizeEmail(email) }),
    listForMember: (tenantId, { memberId }) => listRows(tenantId, {}, { memberId }),
  };
};
