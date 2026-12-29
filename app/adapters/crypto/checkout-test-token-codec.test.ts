import { describe, expect, it } from 'vitest';
import { checkoutTestTokenSchema } from '#core/domain/index.js';
import { createCheckoutTestTokenCodec } from './checkout-test-token-codec.js';

describe('checkout test token codec', () => {
  const codec = createCheckoutTestTokenCodec();

  it('issues prefixed 256-bit url-safe tokens and keeps only their SHA-256 digest', () => {
    const { token, tokenHash } = codec.issue();
    expect(checkoutTestTokenSchema.safeParse(token).success).toBe(true);
    expect(Buffer.from(token.slice('ctt_'.length), 'base64url')).toHaveLength(32);
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).not.toContain(token);
    expect(codec.digest(token)).toBe(tokenHash);
  });

  it('never repeats a token', () => {
    const tokens = new Set(Array.from({ length: 256 }, () => codec.issue().token));
    expect(tokens.size).toBe(256);
  });
});
