import { describe, expect, it } from 'vitest';
import { signDomainRouting, verifyDomainRouting } from './domain-routing-hmac.js';

const secret = 'synthetic-key-'.repeat(3);
const host = 'shop.example.net';
const nonce = '01'.repeat(16);
const signature = '20ead9d7ad019a8ca86ea3359fc4949268d713da1595cb27981fc603bb530173';

describe('domain routing HMAC', () => {
  it('signs the exact UTF-8 host and nonce message', () => {
    expect(signDomainRouting(secret, host, nonce)).toBe(signature);
    expect(verifyDomainRouting(secret, host, nonce, Buffer.from(signature))).toBe(true);
  });

  it('fails closed on a different host, nonce, key or body format', () => {
    expect(verifyDomainRouting(secret, 'other.example.net', nonce, Buffer.from(signature))).toBe(false);
    expect(verifyDomainRouting(secret, host, '10'.repeat(16), Buffer.from(signature))).toBe(false);
    expect(verifyDomainRouting(secret.repeat(2), host, nonce, Buffer.from(signature))).toBe(false);
    for (const body of [signature.toUpperCase(), `${signature}\n`, signature.slice(1), 'g'.repeat(64)]) {
      expect(verifyDomainRouting(secret, host, nonce, Buffer.from(body))).toBe(false);
    }
  });
});
