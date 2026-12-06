import type { BuyerTimelineEntry } from './buyer-timeline.js';
import { emailOutboxPayloadSchema, isRedactedAuthEmailKind } from './email-outbox.js';
import { orderShippedEmailSubject, orderSoldOutRefundEmailSubject, purchaseConfirmationPreviewText, purchaseConfirmationSubject } from './transactional-email.js';

type TimelineEmail = { kind: string; masked: boolean; status: string | null; payload: unknown };
type TimelineEmailContent = Pick<BuyerTimelineEntry, 'subject' | 'previewText'>;
type PurchasePreview = Parameters<typeof purchaseConfirmationPreviewText>[2];

const isSafeLabel = (label: string): boolean =>
  !/[<>\p{Cc}\p{Cf}]|\/\/|\b(?:https?|mailto|javascript|data):|\bwww\./iu.test(label);

export const projectBuyerTimelineEmail = ({ kind, masked, status, payload }: TimelineEmail): TimelineEmailContent => {
  const fallback = { subject: /^[a-z][a-z0-9-]{0,63}$/u.test(kind) ? kind : null };
  if (masked !== false || isRedactedAuthEmailKind(kind)) return fallback;
  const parsed = emailOutboxPayloadSchema.safeParse(payload);
  if (!parsed.success || parsed.data.kind !== kind) return fallback;
  const message = parsed.data;
  if (message.kind === 'm2m-transactional') {
    return (message.html !== undefined || message.text !== undefined) && isSafeLabel(message.subject)
      ? { subject: message.subject } : fallback;
  }
  if (message.kind === 'order-shipped') {
    const { language, tenantName, shipment: { orderNumber } } = message;
    return isSafeLabel(tenantName) && isSafeLabel(orderNumber)
      ? { subject: orderShippedEmailSubject(language, tenantName, orderNumber) } : fallback;
  }
  if (message.kind === 'order-sold-out-refund') {
    const { language, tenantName, orderId, amountCents } = message;
    return isSafeLabel(tenantName) && isSafeLabel(orderId)
      ? { subject: orderSoldOutRefundEmailSubject(language, tenantName, orderId, amountCents) } : fallback;
  }
  if (message.kind !== 'welcome-sign-in' || message.purchase === undefined) return fallback;
  const { language, tenantName, purchase: { orderNumber, lines, currency, totalCents } } = message;
  if (!isSafeLabel(tenantName) || !isSafeLabel(orderNumber)) return fallback;
  const subject = purchaseConfirmationSubject(language, tenantName, orderNumber);
  if (status !== 'sent' || !lines.every((line) => isSafeLabel(typeof line === 'string' ? line : line.name))) return { subject };
  const purchase: PurchasePreview = { orderNumber, lines, currency, totalCents };
  return { subject, previewText: purchaseConfirmationPreviewText(language, tenantName, purchase) };
};
