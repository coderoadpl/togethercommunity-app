import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { createShipxWebhookSecurity } from './shipx-webhook.js';

const timestamp = '2026-12-21T10:00:00.000Z';
const body = '{"trackingNumber":"PL123","eventCode":"FUL.1003"}';
const capability = 'a'.repeat(64);
const secret = 'inpost-shared-webhook-secret';
const masterKey = Buffer.alloc(32, 7).toString('base64');

const sign = (message: string): string => createHmac('sha256', secret).update(message).digest('base64');

describe('ShipX webhook security', () => {
  it('verifies the timestamp and raw body with the configured shared secret', () => {
    const security = createShipxWebhookSecurity(masterKey);
    expect(security.verifySignature({ body, timestamp, signature: sign(`${timestamp}.${body}`), secret })).toBe(true);
    expect(security.verifySignature({ body, timestamp, signature: sign(body), secret })).toBe(false);
    expect(security.verifySignature({ body, timestamp, signature: sign(`${timestamp}.${body}`), secret: capability })).toBe(false);
  });

  it('rejects altered content, signatures and invalid master keys', () => {
    const security = createShipxWebhookSecurity(masterKey);
    expect(security.verifySignature({ body: `${body}.`, timestamp, signature: sign(`${timestamp}.${body}`), secret })).toBe(false);
    expect(security.verifySignature({ body, timestamp, signature: sign(`${timestamp}.${body}`).slice(1), secret })).toBe(false);
    expect(() => createShipxWebhookSecurity(Buffer.alloc(31).toString('base64'))).toThrow('32-byte signing key');
  });
});
