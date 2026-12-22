import { describe, expect, it } from 'vitest';

import { parseStripeSourceRefusal, paymentEventRejectedOutboxId, stripeSourceRefusalReason } from './payment-event-rejection.js';

describe('the source refusal reason', () => {
  it.each(['live', 'test'] as const)('round-trips the %s mode without recognizing ordinary reasons', (mode) => {
    expect(parseStripeSourceRefusal(stripeSourceRefusalReason(mode))).toBe(mode);
    expect(parseStripeSourceRefusal({ reasonCode: 'validation', reasonMessage: stripeSourceRefusalReason(mode).reasonMessage })).toBeNull();
    expect(parseStripeSourceRefusal({ reasonCode: 'conflict', reasonMessage: 'Checkout snapshot not found' })).toBeNull();
  });
});

describe('the outbox id of a rejected payment alert', () => {
  it('keys the recipient by a short hash of the trimmed lower-case address, never the address itself', () => {
    const id = paymentEventRejectedOutboxId('tenant-acme', 'evt_paid', ' Owner@Example.com ');

    expect(id).toBe('payment-event-rejected:tenant-acme:evt_paid:c8cd3c6427301eaf');
    expect(id).not.toContain('example');
    expect(paymentEventRejectedOutboxId('tenant-acme', 'evt_paid', 'owner@example.com')).toBe(id);
  });

  it('differs per address, event and workspace', () => {
    const ids = [
      paymentEventRejectedOutboxId('tenant-acme', 'evt_paid', 'owner@example.com'),
      paymentEventRejectedOutboxId('tenant-acme', 'evt_paid', 'admin@example.com'),
      paymentEventRejectedOutboxId('tenant-acme', 'evt_other', 'owner@example.com'),
      paymentEventRejectedOutboxId('tenant-studio', 'evt_paid', 'owner@example.com'),
    ];

    expect(new Set(ids).size).toBe(ids.length);
  });
});
