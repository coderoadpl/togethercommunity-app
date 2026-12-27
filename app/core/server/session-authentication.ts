export const SESSION_AUTHENTICATION_MAX_AGE_SECONDS = 15 * 60;

export const SESSION_AUTHENTICATION_FACTORS = ['password', 'magic_link', 'social', 'passkey', 'totp'] as const;
export type SessionAuthenticationFactor = (typeof SESSION_AUTHENTICATION_FACTORS)[number];

const TWO_FACTOR_ACCOUNT_FACTORS: ReadonlySet<SessionAuthenticationFactor> = new Set(['passkey', 'totp']);

export const qualifiesAsRecentAuthentication = (factor: SessionAuthenticationFactor, twoFactorEnabled: boolean): boolean =>
  !twoFactorEnabled || TWO_FACTOR_ACCOUNT_FACTORS.has(factor);

export const isRecentSessionAuthentication = (authenticatedAt: string, now: string): boolean => {
  const age = Date.parse(now) - Date.parse(authenticatedAt);
  return age >= 0 && age <= SESSION_AUTHENTICATION_MAX_AGE_SECONDS * 1000;
};

export interface SessionAuthenticationReader {
  read(headers: Headers, expectedSessionId: string): Promise<string | null>;
}
