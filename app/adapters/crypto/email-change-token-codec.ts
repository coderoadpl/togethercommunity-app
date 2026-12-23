import { createHash, randomBytes } from 'node:crypto';
import { EMAIL_CHANGE_TOKEN_BYTES } from '#core/domain/index.js';
import type { EmailChangeTokenCodec } from '#core/server/index.js';

const sha256Hex = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

export const createEmailChangeTokenCodec = (): EmailChangeTokenCodec => ({
  issue: () => {
    const token = randomBytes(EMAIL_CHANGE_TOKEN_BYTES).toString('base64url');
    return { token, tokenHash: sha256Hex(token) };
  },
  digest: sha256Hex,
});
