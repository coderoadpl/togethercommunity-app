import { z } from 'zod';

import { normalizeEmail } from './email.js';

export const EMAIL_CHANGE_TOKEN_TTL_MS = 30 * 60 * 1000;

export const EMAIL_CHANGE_TOKEN_BYTES = 32;

export const EMAIL_CHANGE_CONFIRM_PATH = '/confirm-email-change';

export const emailChangeTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const emailChangeTokenHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const emailChangeAddressSchema = z.string().trim().max(254).transform(normalizeEmail).pipe(z.string().email());

export const emailChangeRequestInputSchema = z.object({
  newEmail: emailChangeAddressSchema,
  password: z.string().min(1).max(1024),
}).strict();

export type EmailChangeRequestInput = z.output<typeof emailChangeRequestInputSchema>;

export const emailChangeConfirmInputSchema = z.object({ token: emailChangeTokenSchema }).strict();

export type EmailChangeConfirmInput = z.output<typeof emailChangeConfirmInputSchema>;

export const emailChangeRequestedSchema = z.object({ requested: z.literal(true) }).strict();

export const emailChangeConfirmedSchema = z.object({ changed: z.literal(true), signInRequired: z.literal(true) }).strict();

export type EmailChangeConfirmed = z.output<typeof emailChangeConfirmedSchema>;

export const emailChangeConfirmUrl = (origin: string, token: string): string =>
  `${origin}${EMAIL_CHANGE_CONFIRM_PATH}#token=${token}`;

const maskPart = (part: string): string => (part.length <= 1 ? '*' : `${part.slice(0, 1)}***`);

export const maskEmailAddress = (email: string): string => {
  const at = email.lastIndexOf('@');
  if (at < 0) return maskPart(email);
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const host = dot < 0 ? domain : domain.slice(0, dot);
  const suffix = dot < 0 ? '' : domain.slice(dot);
  return `${maskPart(local)}@${maskPart(host)}${suffix}`;
};
