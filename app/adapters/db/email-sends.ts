import { and, desc, eq, ilike, isNull, lt, or, sql, type SQL } from 'drizzle-orm';

import {
  emailOutboxPayloadSchema,
  emailSendProjectionSchema,
  normalizeEmail,
  renderEmailOutboxPayload,
  type EmailSendListQuery,
  type EmailSendProjection,
} from '#core/domain/index.js';
import type { EmailSendRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { campaigns, campaignSends, emailEvents, emailOutbox, marketingContacts, orders, orderStaffRefunds } from './schema.js';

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
  currentEmailForUnattributedSend?: string,
): EmailSendProjection => emailSendProjectionSchema.parse({
  id: send.id,
  tenantId,
  kind: 'marketing',
  recipient: currentEmailForUnattributedSend === undefined || send.email === currentEmailForUnattributedSend ? send.email : '',
  ...(currentEmailForUnattributedSend === undefined
    ? { subject: send.subject }
    : { subject: campaignName || 'marketing-campaign', subjectRedacted: true }),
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

const refundNoticePrefix = 'order-refund-issued:';
const buyerNoticeOrderId = sql<string>`case ${emailOutbox.payload}->>'kind'
  when 'order-shipped' then ${emailOutbox.payload}#>>'{shipment,orderNumber}'
  when 'welcome-sign-in' then ${emailOutbox.payload}#>>'{purchase,orderNumber}'
  when 'order-sold-out-refund' then ${emailOutbox.payload}->>'orderId'
  when 'm2m-transactional' then ${orderStaffRefunds.orderId}
end`;

const transactionalRows = async (
  db: Db,
  tenantId: string,
  query: EmailSendListQuery,
  cursor: Cursor | undefined,
  sendId?: string,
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
  const sends = db.select({
    send: emailOutbox,
    subjectRedacted: contactId === undefined ? sql<boolean>`false` : sql<boolean>`${orders.memberId} is null`,
  }).from(emailOutbox);
  const scoped = contactId === undefined ? sends : sends
    .innerJoin(marketingContacts, and(
      eq(marketingContacts.tenantId, tenantId),
      eq(marketingContacts.id, contactId),
      eq(recipient, marketingContacts.email),
    ))
    .leftJoin(orderStaffRefunds, and(
      eq(orderStaffRefunds.tenantId, tenantId),
      eq(emailOutbox.sourceApp, 'staff-refunds'),
      eq(emailOutbox.kind, 'm2m-transactional'),
      sql`starts_with(${emailOutbox.id}, ${refundNoticePrefix})`,
      eq(orderStaffRefunds.id, sql`substring(${emailOutbox.id}, ${refundNoticePrefix.length + 1}::int)`),
    ))
    .leftJoin(orders, and(eq(orders.tenantId, tenantId), eq(orders.id, buyerNoticeOrderId)));
  const ownerMatches = or(isNull(orders.memberId), eq(orders.memberId, marketingContacts.memberId));
  const rows = await scoped.where(and(...filters, contactId === undefined ? undefined : ownerMatches))
    .orderBy(desc(emailOutbox.createdAt), desc(emailOutbox.id))
    .limit(query.limit + 1);
  return rows.flatMap(({ send, subjectRedacted }) => {
    const projection = transactionalProjection(tenantId, send, subjectRedacted);
    return projection === null ? [] : [projection];
  });
};

const marketingRows = async (
  db: Db,
  tenantId: string,
  query: EmailSendListQuery,
  cursor: Cursor | undefined,
  sendId?: string,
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
  const recipient = contactId === undefined ? sql<string>`${campaignSends.email}` : sql<string>`case
    when ${campaignSends.memberId} is null then ${marketingContacts.email}
    else ${campaignSends.email}
  end`;
  if (query.recipient !== undefined) filters.push(eq(recipient, query.recipient));
  if (query.search !== undefined) filters.push(ilike(recipient, `%${normalizeEmail(query.search)}%`));
  if (cursor !== undefined) filters.push(beforeCursor(campaignSends.createdAt, campaignSends.id, 'marketing', cursor));
  const sends = db.select({
    send: campaignSends,
    campaignName: campaigns.name,
    contactEmail: contactId === undefined ? sql<string | null>`null` : marketingContacts.email,
  }).from(campaignSends)
    .leftJoin(campaigns, and(
      eq(campaigns.tenantId, tenantId),
      eq(campaigns.id, campaignSends.campaignId),
    ));
  const scoped = contactId === undefined ? sends : sends.innerJoin(marketingContacts, and(
    eq(marketingContacts.tenantId, tenantId),
    eq(marketingContacts.id, contactId),
    eq(marketingContacts.id, campaignSends.contactId),
    or(isNull(campaignSends.memberId), eq(campaignSends.memberId, marketingContacts.memberId)),
  ));
  const rows = await scoped.where(and(...filters))
    .orderBy(desc(campaignSends.createdAt), desc(campaignSends.id))
    .limit(query.limit + 1);
  return rows.map(({ send, campaignName, contactEmail }) => marketingProjection(
    tenantId, send, campaignName, send.memberId === null ? contactEmail ?? undefined : undefined,
  ));
};

const transactionalRowsByEmail = async (
  db: Db,
  tenantId: string,
  email: string,
): Promise<EmailSendProjection[]> => {
  const normalized = normalizeEmail(email);
  const rows = await db.select().from(emailOutbox)
    .where(and(
      eq(emailOutbox.tenantId, tenantId),
      sql`lower(btrim(${emailOutbox.to})) = ${normalized}`,
    ))
    .orderBy(desc(emailOutbox.createdAt), desc(emailOutbox.id));
  return rows.flatMap((row) => {
    const projection = transactionalProjection(tenantId, row);
    return projection === null ? [] : [projection];
  });
};

const marketingRowsByEmail = async (
  db: Db,
  tenantId: string,
  email: string,
): Promise<EmailSendProjection[]> => {
  const rows = await db.select({ send: campaignSends, campaignName: campaigns.name })
    .from(campaignSends)
    .leftJoin(campaigns, and(
      eq(campaigns.tenantId, tenantId),
      eq(campaigns.id, campaignSends.campaignId),
    ))
    .where(and(
      eq(campaignSends.tenantId, tenantId),
      eq(campaignSends.email, normalizeEmail(email)),
    ))
    .orderBy(desc(campaignSends.createdAt), desc(campaignSends.id));
  return rows.map(({ send, campaignName }) => marketingProjection(tenantId, send, campaignName));
};

const newestFirst = (left: EmailSendProjection, right: EmailSendProjection): number =>
  right.createdAt.localeCompare(left.createdAt)
  || `${right.kind}:${right.id}`.localeCompare(`${left.kind}:${left.id}`);

export const createEmailSendRepository = (db: Db): EmailSendRepository => {
  const listPage: EmailSendRepository['listPage'] = async (tenantId, query) => {
    const cursor = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
    const rows = (await Promise.all([
      transactionalRows(db, tenantId, query, cursor),
      marketingRows(db, tenantId, query, cursor),
    ])).flat().sort(newestFirst);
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
    findById: async (tenantId, kind, id) => {
      const rows = kind === 'transactional'
        ? await transactionalRows(db, tenantId, { kind, limit: 1 }, undefined, id)
        : await marketingRows(db, tenantId, { kind, limit: 1 }, undefined, id);
      return rows[0] ?? null;
    },
    listByEmailAcrossKinds: async (tenantId, email) =>
      (await Promise.all([
        transactionalRowsByEmail(db, tenantId, email),
        marketingRowsByEmail(db, tenantId, email),
      ])).flat().sort(newestFirst),
  };
};
