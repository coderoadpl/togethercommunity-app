import { describe, expect, it } from 'vitest';

import { paymentEventRejectedOutboxId } from './payment-event-rejection.js';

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
