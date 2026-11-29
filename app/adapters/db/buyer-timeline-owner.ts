import { and, desc, eq, exists, inArray, type SQLWrapper } from 'drizzle-orm';

import { createContentHash } from '../crypto/content-hash.js';
import type { Db } from './client.js';
import { marketingDirectoryEvents } from './schema.js';

export const BUYER_CONTACT_EPOCH_EVENTS = ['contact_created', 'member_linked', 'member_unlinked', 'contact_erased'] as const;
const { sha256 } = createContentHash();

export const buyerContactErased = (db: Db, tenantId: string, contactId: string | SQLWrapper) => {
  const events = marketingDirectoryEvents;
  return exists(db.select({ id: events.id }).from(events).where(and(
    eq(events.tenantId, tenantId), eq(events.subjectKind, 'contact'), eq(events.subjectId, contactId), eq(events.type, 'contact_erased'),
  ))).mapWith(Boolean);
};

export const currentBuyerContactEpoch = async (db: Db, tenantId: string, contactId: string): Promise<number> => {
  const events = marketingDirectoryEvents;
  const [row] = await db.select({ sequence: events.sequence }).from(events).where(and(
    eq(events.tenantId, tenantId), eq(events.subjectKind, 'contact'), eq(events.subjectId, contactId),
    inArray(events.type, BUYER_CONTACT_EPOCH_EVENTS),
  )).orderBy(desc(events.sequence)).limit(1);
  return row?.sequence ?? 0;
};

export const buyerOrderRevision = (orderId: string, memberId: string, memberErased: boolean) =>
  sha256(['v1', 'order', orderId, memberId, memberErased].map((part) => encodeURIComponent(String(part))).join('|'));

export const buyerContactRevision = (contactId: string, contactErased: boolean, epoch: number, memberId: string | null, memberErased: boolean) =>
  sha256(['v1', 'contact', contactId, contactErased, epoch, memberId ?? '', memberErased].map((part) => encodeURIComponent(String(part))).join('|'));
