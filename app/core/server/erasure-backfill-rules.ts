import { appError, err, memberTombstone, normalizeEmail, ok } from '#core/domain/index.js';

import type { BackfillDeliveryCandidate, BackfillDeliveryCandidates, ErasedAddressEvidence } from './ports.js';

export const historicalRecipients = (tenantId: string, evidence: ErasedAddressEvidence[], hash: (email: string) => string, keyConfirmed: boolean) => {
  const cutoffs = new Map<string, number>();
  const keys = new Set<string>();
  const placeholders = new Set<string>();
  const memberIds = new Set<string>();
  const contactIds = new Set<string>();
  for (const row of evidence) {
    if (row.erasedAt === null) {
      if (!keyConfirmed || row.placeholder === null || hash(row.placeholder) === row.emailHmac) continue;
    } else {
      const erasedAt = Date.parse(row.erasedAt);
      if (!Number.isFinite(erasedAt)) {
        return err(appError('conflict', `An erasure record in workspace ${tenantId} has an invalid timestamp`, { tenantId }));
      }
      cutoffs.set(row.emailHmac, Math.max(cutoffs.get(row.emailHmac) ?? -Infinity, erasedAt));
      if (row.memberId !== null) placeholders.add(normalizeEmail(memberTombstone(row.memberId).email));
    }
    if (row.placeholder !== null) placeholders.add(normalizeEmail(row.placeholder));
    keys.add(row.emailHmac);
    if (row.memberId !== null) memberIds.add(row.memberId);
    if (row.contactId !== null) contactIds.add(row.contactId);
  }
  return ok({
    keys: [...keys],
    address: (email: string) => keys.has(hash(email)),
    historicalSend: (email: string, createdAt: string) => Date.parse(createdAt) <= (cutoffs.get(hash(email)) ?? -Infinity),
    placeholder: (email: string) => placeholders.has(normalizeEmail(email)),
    member: (id: string | null) => id !== null && memberIds.has(id),
    contact: (id: string | null) => id !== null && contactIds.has(id),
  });
};

type HistoricalRecipients = Extract<ReturnType<typeof historicalRecipients>, { ok: true }>['value'];

export const historicDeliveryRefs = (candidates: BackfillDeliveryCandidates, recipients: HistoricalRecipients) => {
  const attributedToErased = (row: BackfillDeliveryCandidate, contactId: string | null) => {
    if (row.erasedSubject) return true;
    if (row.liveOwner) return false;
    return recipients.contact(contactId)
      || recipients.placeholder(row.email)
      || (row.ownerDeletedAt !== null && recipients.member(row.ownerId))
      || recipients.historicalSend(row.email, row.createdAt);
  };
  const marketing = candidates.marketing.filter((row) => attributedToErased(row, row.contactId));
  const transactional = candidates.transactional.filter((row) => attributedToErased(row, null));
  const byMessage = (rows: BackfillDeliveryCandidate[]) => new Map<string, string>(rows.flatMap(({ id, sesMessageId }) => sesMessageId === null ? [] : [[sesMessageId, id]]));
  const marketingByMessage = byMessage(marketing);
  const transactionalByMessage = byMessage(transactional);
  return {
    marketing: new Set(marketing.map((row) => row.id)),
    transactional: new Set(transactional.map((row) => row.id)),
    marketingByMessage, transactionalByMessage,
  };
};
