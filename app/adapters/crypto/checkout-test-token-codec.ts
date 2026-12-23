import { createHash, randomBytes } from 'node:crypto';
import { CHECKOUT_TEST_TOKEN_PREFIX } from '#core/domain/index.js';
import type { CheckoutTestTokenCodec } from '#core/server/index.js';

const sha256Hex = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

export const createCheckoutTestTokenCodec = (): CheckoutTestTokenCodec => ({
  issue: () => {
    const token = `${CHECKOUT_TEST_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    return { token, tokenHash: sha256Hex(token) };
  },
  digest: sha256Hex,
});
