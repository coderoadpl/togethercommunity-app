import type { AuthContext } from 'better-auth';
import { createAuthMiddleware, isAPIError } from 'better-auth/api';

import { serializeErrorChain } from '#core/server/log-safety.js';

type InternalAdapter = AuthContext['internalAdapter'];

interface ConsumedMagicLink {
  identifier: string;
  value: string;
  expiresAt: Date;
}

const MAGIC_LINK_IDENTIFIER_PREFIX = 'magic-link:';

const isMagicLinkIdentifier = (identifier: string): boolean => identifier.startsWith(MAGIC_LINK_IDENTIFIER_PREFIX);

/**
 * The magic-link provider consumes the one-time token before it looks up or
 * creates the user and issues the session, so an infrastructure failure in any
 * of those steps would otherwise burn the buyer's only link.
 */
export const restorableMagicLinkAdapter = (adapter: InternalAdapter, warn: (message: string) => void): InternalAdapter => {
  let consumed: ConsumedMagicLink | null = null;
  let sessionCreated = false;

  const restoreConsumedLink = async (): Promise<void> => {
    const link = consumed;
    consumed = null;
    if (link === null || link.expiresAt.getTime() <= Date.now()) return;
    try {
      await adapter.createVerificationValue(link);
    } catch (error) {
      warn(`[auth] magic-link reason=restore_failed errors=${serializeErrorChain(error)}`);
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
