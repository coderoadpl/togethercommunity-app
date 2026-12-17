export const SESSION_AUTHENTICATION_MAX_AGE_SECONDS = 15 * 60;

export const isRecentSessionAuthentication = (authenticatedAt: string, now: string): boolean => {
  const age = Date.parse(now) - Date.parse(authenticatedAt);
  return age >= 0 && age <= SESSION_AUTHENTICATION_MAX_AGE_SECONDS * 1000;
};

export interface SessionAuthenticationReader {
  read(headers: Headers, expectedSessionId: string): Promise<string | null>;
}
