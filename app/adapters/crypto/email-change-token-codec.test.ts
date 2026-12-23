import { describe, expect, it } from 'vitest';
import { emailChangeTokenHashSchema, emailChangeTokenSchema } from '#core/domain/index.js';
import { createEmailChangeTokenCodec } from './email-change-token-codec.js';

describe('email change token codec', () => {
  const codec = createEmailChangeTokenCodec();

  it('issues 256-bit url-safe tokens and stores only their SHA-256 digest', () => {
    const { token, tokenHash } = codec.issue();
    expect(emailChangeTokenSchema.safeParse(token).success).toBe(true);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(emailChangeTokenHashSchema.safeParse(tokenHash).success).toBe(true);
    expect(tokenHash).not.toContain(token);
    expect(codec.digest(token)).toBe(tokenHash);
  });

  it('never repeats a token', () => {
    const tokens = new Set(Array.from({ length: 256 }, () => codec.issue().token));
    expect(tokens.size).toBe(256);
  });
});
