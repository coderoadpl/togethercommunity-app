import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

import { appError, buyerTimelineEntrySchema, encodeBuyerTimelineCursor, renderEmailOutboxPayload, type BuyerTimelinePage, type BuyerTimelineQuery } from '#core/domain/index.js';

import type { Db } from './client.js';
import { automaticTimelineRows, type TimelineMailOwner } from './buyer-timeline-mail.js';
import { buyerConversationEntries, buyerConversations, emailOutbox } from './schema.js';

const { createdAt, id } = buyerConversationEntries;
const notes = 0;
const mail = 1;

const before = (query: BuyerTimelineQuery, rank: number, timestamp: SQLWrapper, rowId: SQLWrapper) => {
  const cursor = query.cursor;
  if (!cursor) return sql`true`;
  if (rank < cursor.rank) return sql`${timestamp} < ${cursor.at}::timestamptz`;
  if (rank > cursor.rank) return sql`${timestamp} <= ${cursor.at}::timestamptz`;
  return sql`(${timestamp}, ${rowId}) < (${cursor.at}::timestamptz, ${cursor.id})`;
};

export const buyerTimelineStaleError = (ownerRevision: string) =>
  appError('owner_revision_stale', 'Buyer timeline owner changed; rerun without --before to start from the first page', { ownerRevision });

const conversationRows = (tenantId: string, query: BuyerTimelineQuery, filter: SQL, erased: boolean) => sql`
  select ${id} as id, ${createdAt} as at, ${sql.raw(String(notes))} as rank,
    ${buyerConversationEntries.kind} as kind, ${buyerConversationEntries.direction} as direction,
    (${erased} or ${buyerConversations.redactedAt} is not null) as masked,
    ${buyerConversationEntries.authorEmail} as author_email, ${buyerConversationEntries.subject} as subject,
    ${buyerConversationEntries.bodyText} as body_text, null::jsonb as payload,
    null::text as status, ${buyerConversationEntries.deliveryStatus} as delivery
  from ${buyerConversationEntries} join ${buyerConversations}
    on ${buyerConversations.tenantId} = ${tenantId} and ${buyerConversations.id} = ${buyerConversationEntries.conversationId}
  where ${buyerConversationEntries.tenantId} = ${tenantId} and (${filter}) and ${before(query, notes, createdAt, id)}
  order by ${createdAt} desc, ${id} desc limit ${query.limit + 1}`;

type Row = {
  id: string;
  created_at: string;
  rank: typeof notes | typeof mail;
  kind: string;
  direction: 'internal' | 'outbound' | 'inbound';
  masked: boolean;
  author_email: string | null;
  subject: string | null;
  body_text: string | null;
  payload: unknown;
  status: string | null;
  delivery: string | null;
};

const isRow = (row: unknown): row is Row => typeof row === 'object' && row !== null
  && 'rank' in row && (row.rank === notes || row.rank === mail) && 'masked' in row && typeof row.masked === 'boolean'
  && 'created_at' in row && typeof row.created_at === 'string' && 'id' in row && typeof row.id === 'string'
  && 'kind' in row && typeof row.kind === 'string';

const timelineRows = (result: unknown) => {
  if (typeof result !== 'object' || result === null || !('rows' in result) || !Array.isArray(result.rows)) {
    throw new Error('Expected database rows for buyer timeline');
  }
  return result.rows.map((row: unknown) => {
    if (!isRow(row)) throw new Error('Invalid database row for buyer timeline');
    return row;
  });
};

const automaticSubject = (row: Row) => {
  if (row.masked) return row.kind;
  const rendered = renderEmailOutboxPayload(row.payload);
  return rendered.success ? rendered.data.subject : row.kind;
};

const isDeliveryStatus = (status: string | null) => status === 'delivered' || status === 'bounced' || status === 'complained';

const project = (row: Row) => buyerTimelineEntrySchema.parse({
  id: row.id,
  channel: row.kind === 'note' ? 'note' : row.kind.startsWith('sms_') ? 'sms' : 'email',
  direction: row.direction,
  author: row.masked && row.rank === notes ? null : row.rank === mail ? 'automatic' : row.direction === 'inbound' ? 'buyer' : 'staff',
  authorEmail: row.masked || row.direction === 'inbound' ? null : row.author_email,
  createdAt: row.created_at,
  subject: row.rank === mail ? automaticSubject(row) : row.masked ? null : row.subject,
  bodyText: row.masked ? null : row.body_text,
  status: row.status ?? (isDeliveryStatus(row.delivery) ? null : row.delivery),
  deliveryStatus: isDeliveryStatus(row.delivery) ? row.delivery : null,
});

export const buyerTimelinePage = async (db: Db, tenantId: string, query: BuyerTimelineQuery, ownerRevision: string, filters: { conversations: SQL; mailOwner: TimelineMailOwner; erased: boolean }): Promise<BuyerTimelinePage> => {
  const conversations = conversationRows(tenantId, query, filters.conversations, filters.erased);
  const automatic = filters.mailOwner === null ? sql`` : sql`union all (${automaticTimelineRows(
    db, tenantId, query, filters.mailOwner, filters.erased, mail, before(query, mail, emailOutbox.createdAt, emailOutbox.id),
  )})`;
  const records: unknown = await db.execute(sql`
    select *, to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at
    from ((${conversations}) ${automatic}) as timeline
    order by at desc, rank asc, id desc limit ${query.limit + 1}`);
  const rows = timelineRows(records);
  const last = rows[query.limit - 1];
  const nextCursor = rows.length > query.limit && last !== undefined
    ? encodeBuyerTimelineCursor({ ownerRevision, rank: last.rank, id: last.id, at: last.created_at }) : null;
  return { entries: rows.slice(0, query.limit).map(project), ownerRevision, nextCursor };
};
