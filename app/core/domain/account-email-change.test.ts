import { describe, expect, it } from 'vitest';

import {
  EMAIL_CHANGE_TOKEN_TTL_MS,
  emailChangeConfirmInputSchema,
  emailChangeConfirmUrl,
  emailChangeRequestInputSchema,
  maskEmailAddress,
} from './account-email-change.js';

describe('email change request input', () => {
  it('normalizes the new address', () => {
    expect(emailChangeRequestInputSchema.parse({ newEmail: '  New@Example.COM ', password: 'secret' }))
      .toEqual({ newEmail: 'new@example.com', password: 'secret' });
  });

  it.each(['', 'not-an-address', 'a@', '@example.com', `${'a'.repeat(250)}@example.com`])('rejects the malformed address %j', (newEmail) => {
    expect(emailChangeRequestInputSchema.safeParse({ newEmail, password: 'secret' }).success).toBe(false);
  });

  it('requires a password and rejects unknown fields', () => {
    expect(emailChangeRequestInputSchema.safeParse({ newEmail: 'a@example.com', password: '' }).success).toBe(false);
    expect(emailChangeRequestInputSchema.safeParse({ newEmail: 'a@example.com', password: 'x', userId: 'u2' }).success).toBe(false);
  });
});

describe('email change token', () => {
  it('accepts only a 43-character base64url token', () => {
    expect(emailChangeConfirmInputSchema.safeParse({ token: 'A'.repeat(43) }).success).toBe(true);
    expect(emailChangeConfirmInputSchema.safeParse({ token: 'A'.repeat(42) }).success).toBe(false);
    expect(emailChangeConfirmInputSchema.safeParse({ token: `${'A'.repeat(42)}=` }).success).toBe(false);
  });

  it('expires within 60 minutes', () => {
    expect(EMAIL_CHANGE_TOKEN_TTL_MS).toBeLessThanOrEqual(60 * 60 * 1000);
  });

  it('carries the token in the fragment of the confirmation page link', () => {
    expect(emailChangeConfirmUrl('https://acme.test', 'tok')).toBe('https://acme.test/confirm-email-change#token=tok');
  });
});

describe('maskEmailAddress', () => {
  it.each([
    ['new.person@example.com', 'n***@e***.com'],
    ['a@b.example.org', '*@b***.org'],
    ['ab@localhost', 'a***@l***'],
  ])('masks %s as %s', (email, masked) => {
    expect(maskEmailAddress(email)).toBe(masked);
  });

  it('never returns the local part or host in full', () => {
    const masked = maskEmailAddress('jane.doe@company.example.com');
    expect(masked).toBe('j***@c***.com');
    expect(masked).not.toContain('jane.doe');
    expect(masked).not.toContain('company');
  });
});
