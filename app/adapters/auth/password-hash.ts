import { verifyPassword } from 'better-auth/crypto';

export const passwordMatchesHash = (hash: string, password: string): Promise<boolean> =>
  verifyPassword({ hash, password });
