import { describe, expect, it } from 'vitest';

import { projectBuyerTimelineEmail } from './buyer-timeline-email.js';
import { REDACTED_AUTH_EMAIL_KINDS, renderEmailOutboxPayload } from './email-outbox.js';

const payload = {
  kind: 'welcome-sign-in', language: 'en', tenantName: 'Sample shop',
  actionUrl: 'https://mail.example.invalid/access?token=synthetic-action',
  branding: { logoUrl: 'https://mail.example.invalid/logo', accentColor: null },
  purchase: {
    orderNumber: 'test-order-1',
    lines: [{ name: 'Printed guide', quantity: 2, grossCents: 1500, vatRate: null }],
    currency: 'PLN', totalCents: 1500,
    verificationUrl: 'https://mail.example.invalid/synthetic-proof',
    qrImageUrl: 'https://mail.example.invalid/synthetic-qr',
    signInPageUrl: 'https://mail.example.invalid/sign-in',
    contactUrl: 'https://mail.example.invalid/contact',
    delivery: { method: 'Omitted delivery method', pickupPoint: null, address: null },
    personalizations: [{ name: 'Card', text: 'Omitted personalization', condition: null }],
  },
};
const sent = { kind: payload.kind, masked: false, status: 'sent', payload };

const preview = (overrides: Partial<typeof sent> = {}) => projectBuyerTimelineEmail({ ...sent, ...overrides });

describe('buyer timeline email projection', () => {
  it('uses the localized purchase subject and only the approved part of the purchase text', () => {
    const projected = preview();
    const delivered = renderEmailOutboxPayload(payload);
    expect(delivered.success && delivered.data.subject).toBe(projected.subject);
    expect(projected.previewText).toContain('Printed guide');
    expect(projected.previewText).toContain('15.00');
    expect(projected.previewText).toContain('test-order-1');
    expect(JSON.stringify(projected)).not.toMatch(/example\.invalid|synthetic-|actionUrl|Omitted|<|>|payload|branding|html/u);
    const polish = preview({ payload: { ...payload, language: 'pl' } });
    expect(polish.subject).not.toBe(projected.subject);
    expect(polish.previewText).toContain('Printed guide');
  });

  it.each(REDACTED_AUTH_EMAIL_KINDS)('does not expose a preview for %s', (kind) => {
    expect(projectBuyerTimelineEmail({ ...sent, kind, payload: { kind } })).toEqual({ subject: kind });
  });

  it('retains only the kind when masked, invalid, mismatched or not linked to a purchase', () => {
    const signInOnly = { ...payload, purchase: undefined };
    for (const candidate of [
      { ...sent, masked: true }, { ...sent, payload: null }, { ...sent, payload: signInOnly },
      { ...sent, payload: { ...payload, kind: 'unknown' } }, { ...sent, payload: { ...payload, actionUrl: null } },
    ]) expect(projectBuyerTimelineEmail(candidate)).toEqual({ subject: payload.kind });
    expect(preview({ kind: 'unknown' })).toEqual({ subject: 'unknown' });
    expect(preview({ kind: '' })).toEqual({ subject: null });
  });

  it.each(['queued', 'sending', 'failed'])('does not preview a %s purchase', (status) => {
    expect(preview({ status })).toEqual({ subject: preview().subject });
  });

  it('does not preview opaque bodies or catalog labels containing markup or links', () => {
    expect(projectBuyerTimelineEmail({ ...sent, kind: 'm2m-transactional', payload: {
      kind: 'm2m-transactional', subject: 'Refund issued', html: '<strong>Opaque copy</strong>', text: 'Opaque copy',
    } })).toEqual({ subject: 'Refund issued' });
    for (const name of ['<strong>Printed guide</strong>', 'Guide: https://mail.example.invalid/synthetic-proof']) {
      const lines = payload.purchase.lines.map((line) => ({ ...line, name }));
      expect(preview({ payload: { ...payload, purchase: { ...payload.purchase, lines } } }))
        .toEqual({ subject: preview().subject });
    }
  });
});
