import type { AuthContext } from 'better-auth';
import { createAuthMiddleware, isAPIError } from 'better-auth/api';

import { errorChainEntrySchema } from '#core/domain/index.js';

type InternalAdapter = AuthContext['internalAdapter'];

interface ConsumedMagicLink {
  identifier: string;
  value: string;
  expiresAt: Date;
}

const MAGIC_LINK_IDENTIFIER_PREFIX = 'magic-link:';

const LOGGABLE_ERROR_NAME = /^[a-z]{0,40}error$/iu;
const LOGGABLE_ERROR_CODE = /^(?:[0-9A-Z]{5}|E[A-Z]{3,20})$/u;
const MAX_CAUSE_DEPTH = 5;

const errorDiagnostics = (error: unknown, depth = 0): { name?: string; code?: string } => {
  const parsed = errorChainEntrySchema.safeParse(error);
  if (!parsed.success || depth >= MAX_CAUSE_DEPTH) return {};
  const { name, code, cause } = parsed.data;
  return {
    ...errorDiagnostics(cause, depth + 1),
    ...(name !== undefined && LOGGABLE_ERROR_NAME.test(name) ? { name } : {}),
    ...(code !== undefined && LOGGABLE_ERROR_CODE.test(code) ? { code } : {}),
  };
};

const isMagicLinkIdentifier = (identifier: string): boolean => identifier.startsWith(MAGIC_LINK_IDENTIFIER_PREFIX);

const restorableMagicLinkAdapter = (adapter: InternalAdapter, warn: (message: string) => void): InternalAdapter => {
  let consumed: ConsumedMagicLink | null = null;
  let sessionCreated = false;

  const restoreConsumedLink = async (): Promise<void> => {
    const link = consumed;
    consumed = null;
    if (link === null || link.expiresAt.getTime() <= Date.now()) return;
    try {
      await adapter.createVerificationValue(link);
    } catch (error) {
      const { name = 'unknown', code = 'none' } = errorDiagnostics(error);
      warn(`[auth] magic-link reason=restore_failed name=${name} code=${code}`);
    }
  };

  const restoreOnFailure = async <T>(step: () => Promise<T>): Promise<T> => {
    try {
      return await step();
    } catch (error) {
      if (!sessionCreated && !isAPIError(error)) await restoreConsumedLink();
      throw error;
    }
  };

  return {
    ...adapter,
    consumeVerificationValue: async (identifier) => {
      const row = await adapter.consumeVerificationValue(identifier);
      if (row !== null && consumed === null && !sessionCreated && isMagicLinkIdentifier(identifier)) {
        consumed = { identifier, value: row.value, expiresAt: row.expiresAt };
      }
      return row;
    },
    findUserByEmail: (...args) => restoreOnFailure(() => adapter.findUserByEmail(...args)),
    createUser: (...args) => restoreOnFailure(() => adapter.createUser(...args)),
    findUserById: (...args) => restoreOnFailure(() => adapter.findUserById(...args)),
    findAccounts: (...args) => restoreOnFailure(() => adapter.findAccounts(...args)),
    deleteAccount: (...args) => restoreOnFailure(() => adapter.deleteAccount(...args)),
    deleteUserSessions: (...args) => restoreOnFailure(() => adapter.deleteUserSessions(...args)),
    updateUser: (...args) => restoreOnFailure(() => adapter.updateUser(...args)),
    createSession: async (...args) => {
      const created = await restoreOnFailure(() => adapter.createSession(...args));
      sessionCreated = true;
      consumed = null;
      return created;
    },
  };
};

export const magicLinkConsumptionRestore = (warn: (message: string) => void) => ({
  id: 'magic-link-consumption-restore',
  hooks: {
    before: [{
      matcher: (ctx: { path?: string }) => ctx.path === '/magic-link/verify',
      handler: createAuthMiddleware(async (ctx) => {
        ctx.context.internalAdapter = restorableMagicLinkAdapter(ctx.context.internalAdapter, warn);
      }),
    }],
  },
});
