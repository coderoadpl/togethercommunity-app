import { sql, type SQL } from 'drizzle-orm';

import type { BuyerTimelineQuery } from '#core/domain/index.js';

import { buyerOrderReference } from './buyer-order-reference.js';
import type { Db } from './client.js';
import { ownedSendRedaction } from './email-send-ownership.js';
import { emailEvents, emailOutbox, orders, orderStaffRefunds } from './schema.js';

export type TimelineMailOwner = { orderId: string } | { memberId: string; contactId: string } | null;

const mailColumns = (db: Db) => sql`${emailOutbox.id} as id, ${emailOutbox.createdAt} as at, ${emailOutbox.kind} as kind,
  ${emailOutbox.payload} as payload, ${emailOutbox.status} as status, ${emailOutbox.deliveryStatus} as delivery_status,
  (${emailOutbox.ownerRecordedAt} is null or ${ownedSendRedaction(db, emailOutbox)}) as masked`;

const payloadOrderId = buyerOrderReference(emailOutbox.payload);

const payloadMail = (columns: SQL, tenantId: string, limit: number, boundary: SQL) => sql`
  select ${columns} from ${emailOutbox}
  where ${emailOutbox.tenantId} = ${tenantId} and (${payloadOrderId}) is not null
    and (${payloadOrderId}) = owned_order.order_id and ${boundary}
  order by ${emailOutbox.createdAt} desc, ${emailOutbox.id} desc limit ${limit}`;

const staffRefundMail = (columns: SQL, tenantId: string, limit: number, boundary: SQL) => sql`
  select ${columns} from ${orderStaffRefunds}
  cross join lateral (
    select ${emailOutbox}.* from ${emailOutbox}
    where ${emailOutbox.id} = 'order-refund-issued:' || ${orderStaffRefunds.id}
    limit 1
  ) ${emailOutbox}
  where ${orderStaffRefunds.tenantId} = ${tenantId} and ${orderStaffRefunds.orderId} = owned_order.order_id
    and ${emailOutbox.tenantId} = ${tenantId} and ${emailOutbox.sourceApp} = 'staff-refunds'
    and ${emailOutbox.kind} = 'm2m-transactional' and ${emailOutbox.payload}->>'kind' = 'm2m-transactional' and ${boundary}
  order by ${emailOutbox.createdAt} desc, ${emailOutbox.id} desc limit ${limit}`;

const automaticCandidates = (db: Db, tenantId: string, owner: NonNullable<TimelineMailOwner>, limit: number, before: SQL) => {
  const columns = mailColumns(db);
  const matchingContact = 'contactId' in owner
    ? sql`(${emailOutbox.ownerContactId} is null or ${emailOutbox.ownerContactId} = ${owner.contactId})`
    : sql`true`;
  const boundary = sql`${emailOutbox.createdAt} >= owned_order.order_created_at and ${before}
    and (${emailOutbox.ownerRecordedAt} is null or (${emailOutbox.ownerMemberId} = owned_order.member_id and ${matchingContact}))`;
  return sql`
    select candidate.* from (
      select ${orders.id} as order_id, ${orders.memberId} as member_id, ${orders.createdAt}::timestamptz as order_created_at
      from ${orders}
      where ${orders.tenantId} = ${tenantId}
        and ${'orderId' in owner ? sql`${orders.id} = ${owner.orderId}` : sql`${orders.memberId} = ${owner.memberId}`}
    ) owned_order
    cross join lateral (
      (${payloadMail(columns, tenantId, limit, boundary)}) union all (${staffRefundMail(columns, tenantId, limit, boundary)})
      order by at desc, id desc limit ${limit}
    ) candidate
    order by candidate.at desc, candidate.id desc limit ${limit}`;
};

export const automaticTimelineRows = (
  db: Db, tenantId: string, query: BuyerTimelineQuery, owner: NonNullable<TimelineMailOwner>, erased: boolean, rank: number, before: SQL,
) => sql`
  select id, at, ${sql.raw(String(rank))} as rank, kind, 'outbound'::text as direction, (${erased} or page.masked) as masked,
    null::text as author_email, null::text as subject, null::text as body_text, payload, status,
    coalesce(page.delivery_status, (
      select ${emailEvents.type} from ${emailEvents}
      where ${emailEvents.tenantId} = ${tenantId} and ${emailEvents.mailKind} = 'transactional'
        and ${emailEvents.refId} = page.id and ${emailEvents.type} in ('delivered', 'bounced', 'complained')
      order by ${emailEvents.occurredAt} desc, ${emailEvents.sequence} desc limit 1
    )) as delivery
  from (${automaticCandidates(db, tenantId, owner, query.limit + 1, before)}) page`;
