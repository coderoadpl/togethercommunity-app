import { AsyncLocalStorage } from 'node:async_hooks';

import { passkey } from '@better-auth/passkey';
import { BASE_ERROR_CODES, betterAuth, type AuthContext, type DBAdapterInstance, type DBTransactionAdapter } from 'better-auth';
import {
  APIError,
  createAuthMiddleware,
  getAuthoritativeSessionFromCtx,
  isAPIError,
  sensitiveSessionMiddleware,
} from 'better-auth/api';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { createCookieGetter, deleteSessionCookie, getCookies, parseCookies } from 'better-auth/cookies';
import { bearer, magicLink, oneTap, twoFactor } from 'better-auth/plugins';
import { and, eq, inArray, or, relations, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pgTable, uuid } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { z } from 'zod';

import {
  DEFAULT_LANGUAGE,
  MAGIC_LINK_TOKEN_EXPIRES_IN_SECONDS,
  magicLink as renderMagicLink,
  normalizeEmail,
  PASSWORD_MIN_LENGTH,
  prerenderedTransactionalPayload,
  resetPassword as renderResetPassword,
  verifyEmail as renderVerifyEmail,
  type AppError,
  type EmailBranding,
  type EmailMessage,
  type EmailOutboxPayload,
  type RedactedAuthEmailKind,
  type Result,
} from '#core/domain/index.js';
import type { AccountEmailChangeAuthPort, AuthPort, Clock, EmailOutboxRepository, IdGenerator, PlatformAuthSendLog, TransactionalEmailSender } from '#core/server/index.js';
import { safeErrorMessage, safeLogMessage, serializeErrorChain } from '#core/server/log-safety.js';
import {
  SESSION_AUTHENTICATION_MAX_AGE_SECONDS, type SessionAuthenticationFactor, type SessionAuthenticationReader,
} from '#core/server/session-authentication.js';
import { authUserColumns, rateLimit } from '#adapters/db/auth-schema.js';
import type { Db } from '#adapters/db/client.js';
import type { MemberSignIn, MemberSignInBinding } from '#adapters/db/member-events.js';
import { account, devMagicLinks, passkey as passkeyTable, session, twoFactor as twoFactorTable, user, verification } from '#adapters/db/schema.js';

import { withoutBrowserSessionToken } from './browser-session-token.js';
import { callbackAddressEncoding } from './callback-address.js';
import { magicLinkConsumptionRestore } from './magic-link-restore.js';
import { encodeSessionAuthentication, readSessionAuthentication, SESSION_AUTHENTICATION_COOKIE } from './session-authentication.js';
import { twoFactorChallengeUrl } from './two-factor-challenge.js';

const incarnation = Symbol('authenticated account incarnation');
const privateUser = pgTable('user', {
  ...authUserColumns(),
  signInIncarnation: uuid('sign_in_incarnation').defaultRandom().notNull(),
});

const accountObservationSchema = z.object({ userId: z.string().min(1), incarnation: z.string().uuid() });
type AccountObservation = Readonly<z.infer<typeof accountObservationSchema>>;

type ObservedUser = { id: string; [incarnation]?: unknown };

const accountObservation = (user: unknown): AccountObservation | null => {
  if (typeof user !== 'object' || user === null || !('id' in user) || !(incarnation in user)) return null;
  const parsed = accountObservationSchema.safeParse({ userId: user.id, incarnation: user[incarnation] });
  return parsed.success ? parsed.data : null;
};

const sameAccountObservation = (left: AccountObservation | null, right: AccountObservation | null): boolean =>
  left !== null && right !== null && left.userId === right.userId && left.incarnation === right.incarnation;

const discardAccountObservation = (user: ObservedUser): void => {
  Reflect.deleteProperty(user, incarnation);
};

const markUserRow = (row: unknown): void => {
  if (typeof row !== 'object' || row === null || !('signInIncarnation' in row)) return;
  const value = row.signInIncarnation;
  delete row.signInIncarnation;
  if (typeof value !== 'string') return;
  // Better Auth spreads user snapshots and some endpoints return raw users. Symbols survive the spread but not serialization.
  Object.defineProperty(row, incarnation, { value, enumerable: true, configurable: true });
};

const markAdapterResult = <T>(row: T, model: string): T => {
  if (model === 'user') markUserRow(row);
  else if (typeof row === 'object' && row !== null && 'user' in row) markUserRow(row.user);
  return row;
};

const providerKind = (path: string): 'oauth' | 'passkey' | undefined => {
  if (path === '/callback/:id' || path === '/callback/google' || path === '/one-tap/callback') return 'oauth';
  if (path === '/passkey/verify-authentication') return 'passkey';
};

type ProviderObservation = {
  kind: NonNullable<ReturnType<typeof providerKind>>;
  selected?: AccountObservation | null;
  verifiedEmail?: AccountObservation | null;
};

const selectProviderUser = (state: ProviderObservation, row: unknown): void => {
  state.selected = state.selected === undefined ? accountObservation(row) : null;
};

const selectedOwner = (row: unknown): unknown =>
  typeof row === 'object' && row !== null && 'user' in row ? row.user : null;

const privateAuthSchema = { user: privateUser, account, passkey: passkeyTable, rateLimit, session, twoFactor: twoFactorTable, verification };

const providerReadAdapter = (db: Db): DBAdapterInstance | undefined => {
  if (!('$client' in db) || !(db.$client instanceof pg.Pool)) return undefined;
  const schema = {
    ...privateAuthSchema,
    accountRelations: relations(account, ({ one }) => ({ user: one(privateUser, { fields: [account.userId], references: [privateUser.id] }) })),
    passkeyRelations: relations(passkeyTable, ({ one }) => ({ user: one(privateUser, { fields: [passkeyTable.userId], references: [privateUser.id] }) })),
    userRelations: relations(privateUser, ({ many }) => ({ accounts: many(account) })),
  };
  const reader = drizzleAdapter(drizzle(db.$client, { schema }), { provider: 'pg', schema });
  // Better Auth's default join is a follow-up read, which cannot observe the credential and its owner together.
  return (options) => reader({ ...options, advanced: { ...options.advanced, database: { ...options.advanced?.database, joins: true } } });
};

const markAdapterRows = (adapter: DBTransactionAdapter, joinedReader: DBTransactionAdapter | undefined): void => {
  const { create, findOne, findMany, update, consumeOne, incrementOne } = adapter;
  adapter.create = async (input) => markAdapterResult(await create(input), input.model);
  adapter.findOne = async <T>(input: Parameters<typeof findOne>[0]): Promise<T | null> => {
    const read = joinedReader !== undefined && input.model === 'user' && input.join?.account === true ? joinedReader.findOne : findOne;
    return markAdapterResult(await read<T>(input), input.model);
  };
  adapter.findMany = async <T>(input: Parameters<typeof findMany>[0]): Promise<T[]> => {
    const read = joinedReader !== undefined && (input.model === 'account' || input.model === 'passkey')
      && input.join?.user === true ? joinedReader.findMany : findMany;
    return (await read<T>(input)).map((row) => markAdapterResult(row, input.model));
  };
  adapter.update = async (input) => markAdapterResult(await update(input), input.model);
  adapter.consumeOne = async (input) => markAdapterResult(await consumeOne(input), input.model);
  adapter.incrementOne = async (input) => markAdapterResult(await incrementOne(input), input.model);
};

const signInObservationAdapter = (db: Db, joinedReader: DBAdapterInstance | undefined): DBAdapterInstance => {
  const adapterFactory = drizzleAdapter(db, { provider: 'pg', schema: privateAuthSchema });
  return (options) => {
    const observationOptions = {
      ...options,
      user: {
        ...options.user,
        additionalFields: {
          ...options.user?.additionalFields,
          signInIncarnation: { type: 'string' as const, required: false, input: false, returned: false },
        },
      },
    };
    const adapter = adapterFactory(observationOptions);
    markAdapterRows(adapter, joinedReader?.(observationOptions));
    return adapter;
  };
};

const observeOAuth = (context: Pick<AuthContext, 'internalAdapter'>, state: ProviderObservation): void => {
  const adapter = context.internalAdapter;
  context.internalAdapter = {
    ...adapter,
    findAccountOwnerByKey: async (...args) => {
      const found = await adapter.findAccountOwnerByKey(...args);
      if (found !== null) selectProviderUser(state, found.kind === 'owned' ? found.user : null);
      return found;
    },
    findUserByEmail: async (...args) => {
      const found = await adapter.findUserByEmail(...args);
      if (found !== null && args[1]?.includeAccounts === true) selectProviderUser(state, found.user);
      return found;
    },
    createUser: async <T extends Record<string, unknown>>(...args: Parameters<typeof adapter.createUser>) => {
      const created = await adapter.createUser<T>(...args);
      selectProviderUser(state, created);
      return created;
    },
    updateUser: async <T extends Record<string, unknown>>(...args: Parameters<typeof adapter.updateUser>) => {
      const updated = await adapter.updateUser<T>(...args);
      if (args[1].emailVerified !== undefined) {
        const confirmed = updated?.emailVerified === true && args[1].emailVerified === true ? accountObservation(updated) : null;
        state.verifiedEmail = state.verifiedEmail === undefined && sameAccountObservation(state.selected ?? null, confirmed) ? confirmed : null;
      }
      return updated;
    },
  };
};

const observePasskey = (context: Pick<AuthContext, 'adapter'>, state: ProviderObservation): void => {
  const adapter = context.adapter;
  context.adapter = {
    ...adapter,
    findOne: async <T>(input: Parameters<typeof adapter.findOne>[0]): Promise<T | null> => {
      if (input.model !== 'passkey' || input.where.length !== 1 || input.where[0]?.field !== 'credentialID') {
        return adapter.findOne<T>(input);
      }
      const [row, other] = await adapter.findMany<T>({ ...input, join: { user: true }, limit: 2 });
      if (other !== undefined) {
        selectProviderUser(state, null);
        return adapter.findOne<T>(input);
      }
      if (row === undefined || typeof row !== 'object' || row === null) return null;
      selectProviderUser(state, selectedOwner(row));
      Reflect.deleteProperty(row, 'user');
      return row;
    },
  };
};

export interface AuthSettings {
  secret: string;
  /** Public URL of the API, e.g. http://localhost:48730 */
  baseUrl: string;
  /** Routing domain root, shared by auth cookies only in multi-tenant mode. */
  baseDomain: string;
  singleTenantMode: boolean;
  trustedOrigins: string[] | ((request?: Request) => string[] | Promise<string[]>);
  secureCookies: boolean;
  /** Dev-only: persist issued magic links into dev_magic_links (no mailer in the PoC). */
  exposeMagicLinks: boolean;
  emailOutbox: EmailOutboxRepository;
  emailSender: TransactionalEmailSender;
  authSendLog: PlatformAuthSendLog;
  ids: IdGenerator;
  clock: Clock;
  dispatchEmail(): void;
  keepAlive?(task: Promise<unknown>): void;
  defaultTenantName: string;
  trackRecentAuthentication?: boolean;
  /** Google OAuth credentials; the provider is wired only when both are present. */
  google: { clientId: string; clientSecret: string } | null;
  captureSignInBinding?(request: Request, userId: string): Promise<MemberSignInBinding | null>;
  recordSignIn?(input: MemberSignIn & { request: Request }): Promise<void>;
  activateTeamInvitation?(input: { request: Request; userId: string; email: string; occurredAt: string }): Promise<void>;
  importGoogleAvatar?(input: { userId: string; sourceUrl: string }): Promise<void>;
  logger?: { warn(message: string): void };
  /** Resolves whether a request host is a tenant's verified custom domain. */
  isVerifiedCustomHost?(host: string): Promise<boolean>;
  customAccountDomainAddedAt?(host: string): Promise<string | null>;
  validateSignUpConsent?(input: {
    request: Request;
    accepted: boolean | undefined;
  }): Promise<Result<{ required: boolean }, AppError>>;
  recordSignUpConsent?(input: {
    request: Request;
    email: string;
  }): Promise<Result<{ recorded: boolean }, AppError>>;
}

export const BETTER_AUTH_API_PATH_PATTERN = '/api/auth/*';

export const BETTER_AUTH_PASSWORD_VERIFY_PATH = '/api/auth/verify-password';
export const BETTER_AUTH_TWO_FACTOR_ENABLE_PATH = '/api/auth/two-factor/enable';
export const BETTER_AUTH_TWO_FACTOR_TOTP_PATH = '/api/auth/two-factor/verify-totp';

export const BETTER_AUTH_TWO_FACTOR_BACKUP_CODE_PATH = '/api/auth/two-factor/verify-backup-code';

export const BETTER_AUTH_OAUTH_CALLBACK_PATH_PATTERN = '/api/auth/callback/:provider';

export const BETTER_AUTH_SESSION_PATH = '/api/auth/get-session';

export const BETTER_AUTH_SIGN_OUT_PATH = '/api/auth/sign-out';

export const BETTER_AUTH_PASSWORD_SIGN_IN_PATH = '/api/auth/sign-in/email';

export const BETTER_AUTH_MAGIC_LINK_PATH = '/api/auth/sign-in/magic-link';

export const BETTER_AUTH_SIGN_UP_PATH = '/api/auth/sign-up/email';

export const BETTER_AUTH_PASSWORD_RESET_PATH = '/api/auth/request-password-reset';

export const BETTER_AUTH_EMAIL_VERIFICATION_PATH = '/api/auth/send-verification-email';

export const BETTER_AUTH_VERIFY_PASSWORD_PATH = '/api/auth/verify-password';

export const BETTER_AUTH_DELETE_PASSKEY_PATH = '/api/auth/passkey/delete-passkey';

export const PASSWORD_RESET_TOKEN_EXPIRES_IN_SECONDS = 60 * 60;

export const MAGIC_LINK_CONTEXT_MAX_ENTRIES = 512;

export const RESET_PASSWORD_CONTEXT_MAX_ENTRIES = 512;

export const EMAIL_VERIFICATION_CONTEXT_MAX_ENTRIES = 512;

export const AUTH_IP_ADDRESS_HEADERS = ['x-forwarded-for'] as const;

export const AUTH_POLICY = {
  sessionExpiresInSeconds: 60 * 60 * 24 * 7,
  sessionUpdateAgeSeconds: 60 * 60 * 24,
  twoFactorBackupCodeCount: 10,
  totpDigits: 6,
  totpPeriodSeconds: 30,
} as const;

export const PASSKEY_SENSITIVE_PROOF_MAX_AGE_SECONDS = 5 * 60;

const PASSKEY_SENSITIVE_COOKIE = 'passkey_sensitive';

const passwordResetRequestSchema = z.object({ redirectTo: z.string().url() });
const magicLinkRequestSchema = z.object({ callbackURL: z.string().min(1) });
const googleTokenPayloadSchema = z.object({ picture: z.string().url().optional() });

const googlePictureFromIdToken = (idToken: string | null | undefined): string | null => {
  const payload = idToken?.split('.')[1];
  if (payload === undefined) return null;
  try {
    const parsed = googleTokenPayloadSchema.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
    return parsed.success ? (parsed.data.picture ?? null) : null;
  } catch {
    return null;
  }
};

export const passwordResetOriginMatches = (
  body: unknown,
  headers: Headers | undefined,
): boolean => {
  const parsed = passwordResetRequestSchema.safeParse(body);
  const origin = headers?.get('origin');
  if (!parsed.success || origin === null || origin === undefined) return false;
  try {
    return new URL(parsed.data.redirectTo).origin === new URL(origin).origin;
  } catch {
    return false;
  }
};

export type MagicLinkCallbackOriginCheck = 'matches' | 'invalid-callback-url' | 'origin-mismatch';

export const magicLinkCallbackOriginCheck = (
  body: unknown,
  headers: Headers | undefined,
): MagicLinkCallbackOriginCheck => {
  const origin = headers?.get('origin');
  if (origin === null || origin === undefined) return 'matches';
  const parsed = magicLinkRequestSchema.safeParse(body);
  if (!parsed.success) return 'invalid-callback-url';
  try {
    const requestOrigin = new URL(origin).origin;
    const callbackOrigin = new URL(parsed.data.callbackURL, requestOrigin).origin;
    return callbackOrigin === requestOrigin ? 'matches' : 'origin-mismatch';
  } catch {
    return 'invalid-callback-url';
  }
};

export const magicLinkCallbackOriginMatches = (
  body: unknown,
  headers: Headers | undefined,
): boolean => magicLinkCallbackOriginCheck(body, headers) === 'matches';

const resetRedirectConfinement = () => ({
  id: 'reset-redirect-confinement',
  hooks: {
    before: [{
      matcher: (context: { path?: string }) => context.path === '/request-password-reset',
      handler: createAuthMiddleware(async (ctx) => {
        if (passwordResetOriginMatches(ctx.body, ctx.headers)) return;
        throw APIError.from('BAD_REQUEST', {
          code: 'INVALID_PASSWORD_RESET_ORIGIN',
          message: 'Password reset must return to the origin that requested it',
        });
      }),
    }],
  },
});

const sensitivePasskeyPaths = new Set([
  '/passkey/generate-register-options',
  '/passkey/verify-registration',
  '/passkey/delete-passkey',
]);

export const isSensitivePasskeyPath = (path: string | undefined): boolean =>
  path !== undefined && sensitivePasskeyPaths.has(path);

export const isSuccessfulPasswordVerification = (result: unknown): boolean =>
  z.object({ status: z.literal(true) }).safeParse(result).success;

const passkeyProofMiddleware = createAuthMiddleware(async (ctx) => {
  const session = await getAuthoritativeSessionFromCtx(ctx);
  const cookie = ctx.context.createAuthCookie(PASSKEY_SENSITIVE_COOKIE, {
    maxAge: PASSKEY_SENSITIVE_PROOF_MAX_AGE_SECONDS,
  });
  const verifiedUserId = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  if (!session || verifiedUserId !== session.user.id) {
    throw APIError.from('FORBIDDEN', {
      code: 'PASSKEY_REAUTHENTICATION_REQUIRED',
      message: 'Verify your account password before managing passkeys',
    });
  }
  return { session };
});

const sessionFactorSchema = z.object({ twoFactorEnabled: z.boolean().nullable() });
const completedPasskeySchema = z.object({ session: z.object({ id: z.string() }) });
const completedTotpSchema = z.object({ token: z.string().min(1), user: z.object({ id: z.string() }) });
const recentAuthCookie = (context: Pick<AuthContext, 'createAuthCookie'>) =>
  context.createAuthCookie(SESSION_AUTHENTICATION_COOKIE, { maxAge: SESSION_AUTHENTICATION_MAX_AGE_SECONDS });

export const primarySignInFactor = (path: string | undefined): SessionAuthenticationFactor | null => {
  if (path === '/sign-in/email') return 'password';
  if (path === '/magic-link/verify') return 'magic_link';
  return path !== undefined && providerKind(path) === 'oauth' ? 'social' : null;
};

const sensitivePasskeyManagement = (settings: AuthSettings) => ({
  id: 'sensitive-passkey-management',
  hooks: {
    after: [{
      matcher: (context: { path?: string }) => context.path === '/verify-password',
      handler: createAuthMiddleware(async (ctx) => {
        if (!isSuccessfulPasswordVerification(ctx.context.returned)) return;
        const session = await getAuthoritativeSessionFromCtx(ctx);
        if (!session) return;
        const verifiedUserId = session.user.id;
        if (settings.trackRecentAuthentication === true && !session.user.twoFactorEnabled) {
          const recent = recentAuthCookie(ctx.context);
          ctx.setCookie(recent.name, encodeSessionAuthentication({
            sessionId: session.session.id, at: settings.clock.nowIso(), factor: 'password',
          }, ctx.context.secret), recent.attributes);
        }
        const cookie = ctx.context.createAuthCookie(PASSKEY_SENSITIVE_COOKIE, {
          maxAge: PASSKEY_SENSITIVE_PROOF_MAX_AGE_SECONDS,
        });
        await ctx.setSignedCookie(
          cookie.name,
          verifiedUserId,
          ctx.context.secret,
          cookie.attributes,
        );
      }),
    }, {
      matcher: (ctx: { path?: string }) => settings.trackRecentAuthentication === true
        && (ctx.path === '/passkey/verify-authentication' || ctx.path === '/two-factor/verify-totp'),
      handler: createAuthMiddleware(async (ctx) => {
        const factor = ctx.path === '/passkey/verify-authentication' ? 'passkey' : 'totp';
        const issued = ctx.context.newSession;
        const authenticated = issued ?? (factor === 'totp' ? await getAuthoritativeSessionFromCtx(ctx) : null);
        if (!authenticated) return;
        if (factor === 'passkey') {
          const result = completedPasskeySchema.safeParse(ctx.context.returned);
          if (!result.success || result.data.session.id !== authenticated.session.id) return;
        } else {
          const result = completedTotpSchema.safeParse(ctx.context.returned);
          if (!result.success || authenticated.user.id !== result.data.user.id
            || (!issued && authenticated.session.token !== result.data.token)) return;
        }
        const recent = recentAuthCookie(ctx.context);
        ctx.setCookie(recent.name, encodeSessionAuthentication({
          sessionId: authenticated.session.id, at: settings.clock.nowIso(), factor,
        }, ctx.context.secret), recent.attributes);
      }),
    }, {
      matcher: (ctx: { path?: string }) => settings.trackRecentAuthentication === true && primarySignInFactor(ctx.path) !== null,
      handler: createAuthMiddleware(async (ctx) => {
        const factor = primarySignInFactor(ctx.path);
        const issued = ctx.context.newSession;
        const account = sessionFactorSchema.safeParse(issued?.user);
        if (factor === null || !issued || !account.success || account.data.twoFactorEnabled === true
          || (isAPIError(ctx.context.returned) && ctx.context.returned.statusCode >= 400)) return;
        const recent = recentAuthCookie(ctx.context);
        ctx.setCookie(recent.name, encodeSessionAuthentication({
          sessionId: issued.session.id, at: issued.session.createdAt.toISOString(), factor,
        }, ctx.context.secret), recent.attributes);
      }),
    }],
  },
});

const passkeyWithSensitiveManagement = () => {
  const plugin = passkey({ rpName: 'Together' });
  plugin.endpoints.generatePasskeyRegistrationOptions.options.use.push(
    sensitiveSessionMiddleware,
    passkeyProofMiddleware,
  );
  plugin.endpoints.verifyPasskeyRegistration.options.use.push(
    sensitiveSessionMiddleware,
    passkeyProofMiddleware,
  );
  plugin.endpoints.deletePasskey.options.use.push(
    sensitiveSessionMiddleware,
    passkeyProofMiddleware,
  );
  return plugin;
};

export interface HostRouting {
  baseUrl: string;
  baseDomain: string;
  singleTenantMode: boolean;
}

/** `Domain=.localhost` is invalid, and single-tenant deployments own one host only. */
const sharesBaseDomain = (routing: HostRouting): boolean =>
  !routing.singleTenantMode && routing.baseDomain !== 'localhost';

export const sharedCookieDomain = (routing: HostRouting): string | null =>
  sharesBaseDomain(routing) ? `.${routing.baseDomain}` : null;

/**
 * A passkey is bound to a relying party rather than an origin, so tenant subdomains
 * answer for the base domain and one credential covers the platform host and every
 * tenant. A base domain a browser accepts no registrable suffix for — `localhost`,
 * or a single-tenant host — would be rejected, so it keeps the configured host.
 */
export const baseRelyingPartyId = (routing: HostRouting): string =>
  sharesBaseDomain(routing) ? routing.baseDomain : new URL(routing.baseUrl).hostname;

/** Mirrors tenant resolution: only a single label in front of the base domain routes by slug. */
export const hostServedByBaseDomain = (host: string, baseDomain: string): boolean => {
  if (host === baseDomain) return true;
  if (!host.endsWith(`.${baseDomain}`)) return false;
  return !host.slice(0, -(baseDomain.length + 1)).includes('.');
};

const passkeyCeremonyPaths = new Set([
  '/passkey/generate-register-options',
  '/passkey/generate-authenticate-options',
  '/passkey/verify-registration',
  '/passkey/verify-authentication',
]);

export const isPasskeyCeremonyPath = (path: string | undefined): boolean =>
  path !== undefined && passkeyCeremonyPaths.has(path);

export const authRequestHost = (
  source: { request?: Request | undefined; headers?: Headers | undefined },
): string | null => {
  const header = (source.request?.headers ?? source.headers)?.get('host');
  const host = header ?? (source.request === undefined ? null : new URL(source.request.url).host);
  if (host === null) return null;
  const withoutPort = host.split(':')[0]?.toLowerCase() ?? '';
  return withoutPort === '' ? null : withoutPort;
};

type AuthOptions = Parameters<typeof getCookies>[0];

const withoutSharedCookieDomain = (options: AuthOptions): AuthOptions => {
  const advanced = { ...options.advanced };
  delete advanced.crossSubDomainCookies;
  return { ...options, advanced };
};

const verifiedCustomHost = async (settings: AuthSettings, host: string | null): Promise<string | null> => {
  if (host === null || settings.isVerifiedCustomHost === undefined) return null;
  if (hostServedByBaseDomain(host, settings.baseDomain)) return null;
  return (await settings.isVerifiedCustomHost(host)) ? host : null;
};

interface CustomAccountDomain {
  host: string;
  addedAt: number;
}

const customAccountDomain = async (settings: AuthSettings, host: string | null): Promise<CustomAccountDomain | null> => {
  const customHost = await verifiedCustomHost(settings, host);
  if (customHost === null || settings.customAccountDomainAddedAt === undefined) return null;
  const addedAt = await settings.customAccountDomainAddedAt(customHost);
  return addedAt === null ? null : { host: customHost, addedAt: Date.parse(addedAt) };
};

const exactOrigin = (entry: string): URL | null => {
  if (entry.includes('*')) return null;
  try {
    const url = new URL(entry);
    return url.origin === entry ? url : null;
  } catch {
    return null;
  }
};

const withinRelyingParty = (hostname: string, rpId: string): boolean =>
  hostname === rpId || hostname.endsWith(`.${rpId}`);

const servingSubdomainOrigin = (routing: HostRouting, host: string, trustedOrigins: readonly string[]): string | null => {
  if (host.length <= routing.baseDomain.length + 1 || !hostServedByBaseDomain(host, routing.baseDomain)) return null;
  const url = new URL(routing.baseUrl);
  url.hostname = host;
  const wildcard = `${url.protocol}//*.${routing.baseDomain}${url.port ? `:${url.port}` : ''}`;
  if (url.hostname !== host || !trustedOrigins.includes(wildcard) || trustedOrigins.includes(url.origin)) return null;
  return url.origin;
};

export interface PasskeyRelyingParty {
  rpId: string;
  trustedOrigins: string[];
  expectedServerOrigin?: string;
}

const passkeyRelyingPartyId = (routing: HostRouting, host: string | null, customAccountHost: string | null): string | null => {
  if (customAccountHost !== null) return customAccountHost;
  const sharedHost = host === null
    || hostServedByBaseDomain(host, routing.baseDomain)
    || host === new URL(routing.baseUrl).hostname;
  return sharedHost ? baseRelyingPartyId(routing) : null;
};

export const passkeyRelyingParty = (input: {
  routing: HostRouting;
  host: string | null;
  customAccountHost: string | null;
  trustedOrigins: readonly string[];
}): PasskeyRelyingParty | null => {
  const { routing, host, customAccountHost: customHost, trustedOrigins } = input;
  const rpId = passkeyRelyingPartyId(routing, host, customHost);
  if (rpId === null) return null;
  if (customHost !== null) {
    const origins = trustedOrigins.filter((entry) => exactOrigin(entry)?.hostname === customHost);
    const expectedServerOrigin = origins.find((origin) => origin === `https://${customHost}`) ?? origins[0];
    return expectedServerOrigin === undefined ? null : { rpId, trustedOrigins: origins, expectedServerOrigin };
  }
  const origins = trustedOrigins.filter((entry) => {
    const url = exactOrigin(entry);
    return url === null || withinRelyingParty(url.hostname, rpId);
  });
  const serving = host === null ? null : servingSubdomainOrigin(routing, host, trustedOrigins);
  return { rpId, trustedOrigins: serving === null ? origins : [...origins, serving] };
};

const passkeyListPath = '/passkey/list-user-passkeys';

const relyingPartyScopedPaths = new Set([...passkeyCeremonyPaths, passkeyListPath]);

const passkeyScopeSchema = z.object({ id: z.string(), rpId: z.string().nullish() });

const recordedRelyingParty = (row: unknown): { id: string; rpId: string | null } | null => {
  const parsed = passkeyScopeSchema.safeParse(row);
  return parsed.success ? { id: parsed.data.id, rpId: parsed.data.rpId ?? null } : null;
};

const passkeyRegistrationSchema = z.object({ createdAt: z.union([z.date(), z.string()]).pipe(z.coerce.date()) });

const registeredAt = (row: unknown): number | null => {
  const parsed = passkeyRegistrationSchema.safeParse(row);
  return parsed.success ? parsed.data.createdAt.getTime() : null;
};

interface RelyingPartyScope {
  rpId: string;
  registeredSince: number | null;
}

const relyingPartyScope = (rpId: string, domain: CustomAccountDomain | null): RelyingPartyScope => ({
  rpId,
  registeredSince: domain?.host === rpId ? domain.addedAt : null,
});

// A removed domain can be added again by any workspace, so a custom relying party accepts only
// passkeys registered while the current domain record existed.
const usableUnder = (row: unknown, scope: RelyingPartyScope): boolean => {
  const recorded = recordedRelyingParty(row)?.rpId ?? null;
  if (recorded !== null && recorded !== scope.rpId) return false;
  if (scope.registeredSince === null) return true;
  const registered = registeredAt(row);
  return registered !== null && registered >= scope.registeredSince;
};

const usableOnSomeHost = async (settings: AuthSettings, routing: HostRouting, row: unknown): Promise<boolean> => {
  const recorded = recordedRelyingParty(row)?.rpId ?? null;
  if (recorded === null || recorded === baseRelyingPartyId(routing)) return true;
  const domain = await customAccountDomain(settings, recorded);
  return domain !== null && usableUnder(row, relyingPartyScope(recorded, domain));
};

const passkeyIdOf = (where: readonly { field: string; value: unknown }[]): string | null => {
  const [condition] = where;
  return where.length === 1 && condition?.field === 'id' && typeof condition.value === 'string' ? condition.value : null;
};

const markedUsable = <T>(row: T, usable: boolean): T => ({ ...row, usable });

const listedPasskeys = async <T>(
  rows: T[],
  scope: RelyingPartyScope,
  usableElsewhere: (row: T) => Promise<boolean>,
): Promise<T[]> => {
  const listed = await Promise.all(rows.map(async (row) => {
    if (usableUnder(row, scope)) return [markedUsable(row, true)];
    return (await usableElsewhere(row)) ? [] : [markedUsable(row, false)];
  }));
  return listed.flat();
};

const scopePasskeysToRelyingParty = (
  context: Pick<AuthContext, 'adapter'>,
  scope: RelyingPartyScope,
  usableElsewhere: ((row: unknown) => Promise<boolean>) | null,
): void => {
  const adapter = context.adapter;
  const unrecorded = new Set<string>();
  const { rpId } = scope;
  context.adapter = {
    ...adapter,
    findMany: async <T>(input: Parameters<typeof adapter.findMany>[0]): Promise<T[]> => {
      const rows = await adapter.findMany<T>(input);
      if (input.model !== 'passkey') return rows;
      if (usableElsewhere === null) return rows.filter((row) => usableUnder(row, scope));
      return listedPasskeys(rows, scope, usableElsewhere);
    },
    findOne: async <T>(input: Parameters<typeof adapter.findOne>[0]): Promise<T | null> => {
      const row = await adapter.findOne<T>(input);
      if (input.model !== 'passkey' || row === null) return row;
      if (!usableUnder(row, scope)) return null;
      const recorded = recordedRelyingParty(row);
      if (recorded !== null && recorded.rpId === null) unrecorded.add(recorded.id);
      return row;
    },
    update: async <T>(input: Parameters<typeof adapter.update>[0]): Promise<T | null> => {
      const id = input.model === 'passkey' ? passkeyIdOf(input.where) : null;
      const recording = id !== null && unrecorded.has(id);
      return adapter.update<T>(recording ? { ...input, update: { ...input.update, rpId } } : input);
    },
  };
};

const passkeyHostRefused = () => APIError.from('FORBIDDEN', {
  code: 'PASSKEY_UNAVAILABLE_ON_HOST',
  message: 'Passkeys are not available on this address',
});

const adaptersRecordingRelyingParty = new WeakSet<DBTransactionAdapter>();

const recordRelyingPartyOnCreate = (adapter: DBTransactionAdapter, relyingPartyOfRequest: () => string): void => {
  if (adaptersRecordingRelyingParty.has(adapter)) return;
  adaptersRecordingRelyingParty.add(adapter);
  const { create } = adapter;
  adapter.create = async (input) => create(
    input.model === 'passkey' ? { ...input, data: { ...input.data, rpId: relyingPartyOfRequest() } } : input,
  );
};

const passkeysCreatedUnderRelyingParty = (
  factory: DBAdapterInstance,
  relyingPartyOfRequest: () => string,
): DBAdapterInstance => (options) => {
  const adapter = factory(options);
  recordRelyingPartyOnCreate(adapter, relyingPartyOfRequest);
  const { transaction } = adapter;
  adapter.transaction = async <R>(callback: (trx: DBTransactionAdapter) => Promise<R>): Promise<R> =>
    transaction(async (trx) => {
      recordRelyingPartyOnCreate(trx, relyingPartyOfRequest);
      return callback(trx);
    });
  return adapter;
};

// Better Auth freezes the cookie domain and the passkey relying party into the instance
// and hands each dispatch its own copy of the auth context, so a before hook re-derives both per request.
const hostScopedCredentials = (settings: AuthSettings, bindRequestToRelyingParty: (rpId: string) => void) => {
  const routing = {
    baseUrl: settings.baseUrl,
    baseDomain: settings.baseDomain,
    singleTenantMode: settings.singleTenantMode,
  };
  return {
    id: 'host-scoped-credentials',
    schema: {
      passkey: { fields: { rpId: { type: 'string' as const, required: false, input: false } } },
    },
    hooks: {
      before: [{
        matcher: () => true,
        handler: createAuthMiddleware(async (ctx) => {
          const host = authRequestHost(ctx);
          const customHost = await verifiedCustomHost(settings, host);
          if (customHost !== null) ctx.context.options = withoutSharedCookieDomain(ctx.context.options);
          if (relyingPartyScopedPaths.has(ctx.path ?? '')) {
            const accountDomain = await customAccountDomain(settings, host);
            const relyingParty = passkeyRelyingParty({
              routing,
              host,
              customAccountHost: accountDomain?.host ?? null,
              trustedOrigins: ctx.context.trustedOrigins,
            });
            if (relyingParty === null) throw passkeyHostRefused();
            scopePasskeysToRelyingParty(
              ctx.context,
              relyingPartyScope(relyingParty.rpId, accountDomain),
              ctx.path === passkeyListPath ? (row) => usableOnSomeHost(settings, routing, row) : null,
            );
            bindRequestToRelyingParty(relyingParty.rpId);
            if (isPasskeyCeremonyPath(ctx.path)) {
              ctx.context.trustedOrigins = relyingParty.trustedOrigins;
              ctx.context.options = { ...ctx.context.options, baseURL: `https://${relyingParty.rpId}` };
              if (relyingParty.expectedServerOrigin !== undefined) {
                ctx.context.baseURL = `${relyingParty.expectedServerOrigin}${new URL(ctx.context.baseURL).pathname}`;
              }
            }
          }
          if (customHost === null) return;
          ctx.context.authCookies = getCookies(ctx.context.options);
          ctx.context.createAuthCookie = createCookieGetter(ctx.context.options);
        }),
      }],
    },
  };
};

// The app never calls these; they would hand a page script the stored Google id token, which mints a fresh session.
const UNUSED_PROVIDER_TOKEN_PATHS = ['/get-access-token', '/refresh-token', '/account-info'];

const additionalTwoFactorPaths = new Set([
  '/sign-in/social',
  '/magic-link/verify',
  '/passkey/verify-authentication',
  '/one-tap/callback',
  '/verify-email',
]);

const magicLinkTeamProofSchema = z.object({ userId: z.string(), origin: z.string().url() });

const magicLinkReturnSchema = z.object({ callbackURL: z.string().optional(), errorCallbackURL: z.string().optional() });

const invalidMagicLinkAddress = (query: unknown, baseUrl: string): string => {
  const { callbackURL, errorCallbackURL } = magicLinkReturnSchema.parse(query);
  const address = new URL(errorCallbackURL || callbackURL || '/', baseUrl);
  address.searchParams.set('error', BASE_ERROR_CODES.INVALID_TOKEN.code);
  return address.toString();
};

const magicLinkMailboxProof = (db: Db, settings: AuthSettings) => ({
  id: 'magic-link-mailbox-proof',
  hooks: {
    before: [{
      matcher: (ctx: { path?: string }) => ctx.path === '/magic-link/verify',
      handler: createAuthMiddleware(async (ctx) => {
        const adapter = ctx.context.internalAdapter;
        let mailboxUserId: string | undefined;
        ctx.context.internalAdapter = {
          ...adapter,
          createVerificationValue: async (data) => {
            const created = await adapter.createVerificationValue(data);
            if (data.value === mailboxUserId && data.identifier.startsWith('2fa-') && ctx.request) {
              try {
                await adapter.createVerificationValue({
                  identifier: `magic-link-team:${data.identifier}`,
                  value: JSON.stringify({ userId: mailboxUserId, origin: new URL(ctx.request.url).origin }),
                  expiresAt: data.expiresAt,
                });
              } catch (error) {
                (settings.logger ?? console).warn(`[auth] tenant-sign-in-events reason=team_invitation_activation_failed errors=${serializeErrorChain(error)}`);
              }
            }
            return created;
          },
          findUserByEmail: async (...args) => {
            const found = await adapter.findUserByEmail(...args);
            if (found === null) return found;
            // The provider reaches this lookup only after consuming a valid mailbox token.
            // Return the locked state so it cannot challenge with a revoked 2FA enrollment.
            const verified = await db.transaction(async (tx) => {
              const [current] = await tx.select({
                email: user.email, emailVerified: user.emailVerified, twoFactorEnabled: user.twoFactorEnabled,
                ...(settings.captureSignInBinding === undefined ? {} : { incarnation: sql<string>`${user}."sign_in_incarnation"` }),
              }).from(user)
                .where(eq(user.id, found.user.id)).for('update');
              if (current === undefined) throw new Error('Magic-link user no longer exists');
              if (current.email !== found.user.email) throw new Error('Magic-link user no longer uses this address');
              if (accountObservation(found.user)?.incarnation !== current.incarnation) discardAccountObservation(found.user);
              if (current.emailVerified) return { emailVerified: true, twoFactorEnabled: current.twoFactorEnabled };
              await tx.delete(account).where(and(
                eq(account.userId, found.user.id), eq(account.providerId, 'credential'),
              ));
              await tx.delete(session).where(eq(session.userId, found.user.id));
              await tx.delete(passkeyTable).where(eq(passkeyTable.userId, found.user.id));
              await tx.delete(twoFactorTable).where(eq(twoFactorTable.userId, found.user.id));
              const pending = await tx.delete(verification).where(or(
                eq(verification.value, found.user.id),
                sql`strpos(${verification.value}, ${`"userData":{"id":${JSON.stringify(found.user.id)}`}) > 0`,
                sql`strpos(${verification.value}, ${`"userId":${JSON.stringify(found.user.id)}`}) > 0`,
              )).returning({ identifier: verification.identifier });
              if (pending.length > 0) {
                await tx.delete(verification).where(inArray(verification.identifier, pending.flatMap(({ identifier }) => [
                  `2fa-attempts-${identifier}`, `2fa-otp-${identifier}`, `magic-link-team:${identifier}`,
                ])));
              }
              await tx.update(user).set({ emailVerified: true, twoFactorEnabled: false, updatedAt: new Date() })
                .where(eq(user.id, found.user.id));
              return { emailVerified: true, twoFactorEnabled: false };
            }, { isolationLevel: 'read committed' });
            mailboxUserId = found.user.id;
            return { ...found, user: { ...found.user, ...verified } };
          },
        };
      }),
    }],
    after: [{
      matcher: (ctx: { path?: string }) => ctx.path === '/magic-link/verify',
      handler: createAuthMiddleware(async (ctx) => {
        const signedIn = ctx.context.newSession;
        if (signedIn === null) return;
        const addressIsCurrent = await db.transaction(async (tx) => {
          const [current] = await tx.select({ email: user.email }).from(user)
            .where(eq(user.id, signedIn.user.id)).for('update');
          if (current?.email === signedIn.user.email) return true;
          await tx.delete(session).where(eq(session.id, signedIn.session.id));
          return false;
        }, { isolationLevel: 'read committed' });
        if (addressIsCurrent) return;
        ctx.context.newSession = null;
        deleteSessionCookie(ctx);
        throw ctx.redirect(invalidMagicLinkAddress(ctx.query, ctx.context.baseURL));
      }),
    }],
  },
});

const passwordSessionGuard = (db: Db) => ({
  id: 'password-session-guard',
  hooks: {
    after: [{
      matcher: (ctx: { path?: string }) =>
        ctx.path === '/sign-in/email' || ctx.path === '/sign-up/email',
      handler: createAuthMiddleware(async (ctx) => {
        const signedIn = ctx.context.newSession;
        if (signedIn === null) return;
        // Password sign-in or sign-up can create a session after mailbox proof removes its credential.
        const credentialExists = await db.transaction(async (tx) => {
          await tx.select({ id: user.id }).from(user)
            .where(eq(user.id, signedIn.user.id)).for('update');
          const credentials = await tx.select({ id: account.id }).from(account).where(and(
            eq(account.userId, signedIn.user.id), eq(account.providerId, 'credential'),
          ));
          if (credentials.length > 0) return true;
          await tx.delete(session).where(eq(session.id, signedIn.session.id));
          return false;
        }, { isolationLevel: 'read committed' });
        if (credentialExists) return;
        ctx.context.newSession = null;
        deleteSessionCookie(ctx);
        throw APIError.from('UNAUTHORIZED', BASE_ERROR_CODES.INVALID_EMAIL_OR_PASSWORD);
      }),
    }],
  },
});

export const isAdditionalTwoFactorPath = (path: string | undefined): boolean =>
  path !== undefined && (additionalTwoFactorPaths.has(path) || path.startsWith('/callback/'));

const factorObservationKey = (challenge: string): string => `entitlement-factor:${challenge}`;
const factorChallengeIdentifier = /^2fa-[a-zA-Z0-9_-]{20}$/u;
const factorBindingSchema = z.object({
  tenantId: z.string().min(1), memberId: z.string().min(1), userId: z.string().min(1),
  accountIncarnation: z.string().uuid(), membershipIncarnation: z.string().min(1),
});

const bindingForAccount = (binding: MemberSignInBinding | null | undefined, account: AccountObservation | null): MemberSignInBinding | null =>
  binding && account && binding.userId === account.userId && binding.accountIncarnation === account.incarnation ? binding : null;

const sameMembershipBinding = (primary: MemberSignInBinding, completion: MemberSignInBinding): boolean =>
  primary.tenantId === completion.tenantId && primary.memberId === completion.memberId
  && primary.membershipIncarnation === completion.membershipIncarnation
  && primary.userId === completion.userId && primary.accountIncarnation === completion.accountIncarnation;

type PrimaryProofUser = ObservedUser & { emailVerified: boolean };

const twoFactorForEverySignIn = (
  primaryBinding: (request: Request, path: string, user: PrimaryProofUser, token: string) => MemberSignInBinding | null,
  warn: () => void,
) => {
  const plugin = twoFactor({
    issuer: 'Together',
    trustDeviceMaxAge: 0,
    totpOptions: {
      digits: AUTH_POLICY.totpDigits,
      period: AUTH_POLICY.totpPeriodSeconds,
    },
    backupCodeOptions: { amount: AUTH_POLICY.twoFactorBackupCodeCount },
  });
  return {
    ...plugin,
    hooks: {
      ...plugin.hooks,
      after: plugin.hooks.after.map((hook) => ({
        ...hook,
        matcher: (context: Parameters<typeof hook.matcher>[0]) => {
          // Verification also sets newSession when refreshing the caller's existing session cookie.
          if (context.path === '/verify-email'
            && context.context.session !== null
            && context.context.session.session.id === context.context.newSession?.session.id) return false;
          return hook.matcher(context) || isAdditionalTwoFactorPath(context.path);
        },
        handler: Object.assign(async (ctx: Parameters<typeof hook.handler>[0]
          & Partial<Pick<Parameters<typeof hook.matcher>[0], 'context' | 'path'>>) => {
          const context = ctx.context;
          const pending = context?.newSession;
          if (context === undefined || !pending?.user.twoFactorEnabled
            || ctx.request === undefined || ctx.path === undefined) return hook.handler(ctx);
          const binding = primaryBinding(ctx.request, ctx.path, pending.user, pending.session.token);
          if (binding === null || pending.session.userId !== binding.userId) return hook.handler(ctx);
          const adapter = context.internalAdapter;
          context.internalAdapter = {
            ...adapter,
            createVerificationValue: async (data) => {
              const created = await adapter.createVerificationValue(data);
              if (created?.identifier === data.identifier && created.value === binding.userId
                && factorChallengeIdentifier.test(created.identifier)) {
                try {
                  await adapter.createVerificationValue({
                    identifier: factorObservationKey(created.identifier),
                    value: JSON.stringify(binding),
                    expiresAt: created.expiresAt,
                  });
                } catch {
                  warn();
                }
              }
              return created;
            },
          };
          try {
            return await hook.handler(ctx);
          } finally {
            context.internalAdapter = adapter;
          }
        }, { options: hook.handler.options }),
      })),
    },
  };
};

const twoFactorRedirectSchema = z.object({ twoFactorRedirect: z.literal(true) });

const redirectTarget = (location: string | null, fallback: string): URL | null => {
  if (location === null) return null;
  try {
    return new URL(location, fallback);
  } catch {
    return null;
  }
};

const redirectTwoFactorNavigation = (settings: AuthSettings) => ({
  id: 'two-factor-navigation',
  hooks: {
    after: [{
      matcher: (context: { path?: string }) =>
        context.path === '/magic-link/verify'
        || context.path === '/verify-email'
        || context.path?.startsWith('/callback/') === true,
      handler: createAuthMiddleware(async (ctx) => {
        if (!twoFactorRedirectSchema.safeParse(ctx.context.returned).success) return;
        const location = ctx.context.responseHeaders?.get('location');
        const deploymentUrl = new URL(settings.baseUrl);
        const requestOrigin = ctx.request === undefined
          ? null
          : new URL(`${deploymentUrl.protocol}//${new URL(ctx.request.url).host}`).origin;
        const fallbackOrigin = requestOrigin !== null && ctx.context.isTrustedOrigin(requestOrigin)
          ? requestOrigin
          : deploymentUrl.origin;
        const target = redirectTarget(location ?? null, fallbackOrigin);
        // The challenge cookie is host-only on a verified custom host, so the challenge must stay there.
        const customHostOrigin = requestOrigin !== null && await verifiedCustomHost(settings, authRequestHost(ctx)) !== null
          ? requestOrigin
          : null;
        const origin = customHostOrigin ?? target?.origin ?? fallbackOrigin;
        // Social sign-in redirects straight to the requested page, not to a login URL carrying returnTo.
        const continuation = ctx.path?.startsWith('/callback/') === true
          && target !== null && target.origin === origin && target.pathname !== '/login'
          ? new URLSearchParams({ returnTo: `${target.pathname}${target.search}` })
          : target?.searchParams ?? new URLSearchParams();
        throw ctx.redirect(twoFactorChallengeUrl(origin, continuation));
      }),
    }],
  },
});

const signUpConsentSchema = z.object({
  email: z.string().email(),
  termsAccepted: z.boolean().optional(),
});

const signUpEmailSchema = z.object({ email: z.string().email() });

const successfulSignUpSchema = z.object({
  user: z.object({ email: z.string().email() }),
});

const IMAGE_REJECTING_PATHS = new Set(['/update-user', '/sign-up/email']);

const carriesImage = (body: unknown): boolean =>
  typeof body === 'object' && body !== null && 'image' in body;

const throwConsentError = (error: AppError): never => {
  throw APIError.from('BAD_REQUEST', {
    code: error.code,
    message: error.message,
  });
};

export interface MagicLinkDeliveryContext {
  tenantId?: string;
  tenantName?: string;
  language: string;
  /** 'email' sends a magic-link email; 'capture' returns the URL without sending. */
  mode: 'email' | 'capture';
  baseUrl?: string;
  branding?: EmailBranding;
}

const rebaseUrl = (rawUrl: string, base: string): string => {
  try {
    const target = new URL(base);
    const rebased = new URL(rawUrl);
    rebased.protocol = target.protocol;
    rebased.host = target.host;
    rebased.port = target.port;
    return rebased.toString();
  } catch {
    return rawUrl;
  }
};

export interface ResetPasswordDeliveryContext {
  tenantId?: string;
  language: string;
  baseUrl?: string;
}

export interface EmailVerificationDeliveryContext {
  tenantId?: string;
  language: string;
  baseUrl: string;
}

const boundedContextMap = <T>(maxEntries: number) => {
  const entries = new Map<string, T>();
  return {
    get: (email: string): T | undefined => entries.get(email),
    set: (email: string, context: T): void => {
      entries.delete(email);
      while (entries.size >= maxEntries) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        entries.delete(oldest.value);
      }
      entries.set(email, context);
    },
    delete: (email: string): void => { entries.delete(email); },
  };
};

const AUTH_SEND_ATTEMPTS = 3;
const AUTH_SEND_RETRY_DELAY_MS = 250;

const afterDelay = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => { setTimeout(resolve, milliseconds); });

/**
 * Redaction forbids storing the rendered body, so the outbox worker can never re-render these
 * messages: this bounded retry is the only durability the platform transport gets for them.
 */
const deliverAuthEmail = async (
  settings: AuthSettings,
  input: { id: string; tenantId: string; to: string; message: EmailMessage },
): Promise<void> => {
  const message = {
    tenantId: input.tenantId,
    to: input.to,
    ...input.message,
    forcePlatformTransport: true,
    unmeteredPlatformSend: true,
  };
  let sent = await settings.emailSender.send(message);
  for (let attempt = 1; attempt < AUTH_SEND_ATTEMPTS && !sent.ok; attempt += 1) {
    await afterDelay(AUTH_SEND_RETRY_DELAY_MS * attempt);
    sent = await settings.emailSender.send(message);
  }
  const settled = await settings.authSendLog.settle({
    id: input.id,
    tenantId: input.tenantId,
    at: settings.clock.nowIso(),
    outcome: sent,
  });
  if (!settled.ok) {
    process.stderr.write(`[auth] ${safeLogMessage(`Could not settle the auth send log: ${settled.error.message}`)}\n`);
  }
};

const createAuthEmailSender = (settings: AuthSettings) => {
  const pending = new Set<Promise<void>>();
  const track = (task: Promise<void>): void => {
    const tracked = task.catch((cause: unknown) => {
      process.stderr.write(`[auth] Auth e-mail delivery failed: ${safeErrorMessage(cause)}\n`);
    });
    pending.add(tracked);
    try {
      settings.keepAlive?.(tracked);
    } catch (cause: unknown) {
      process.stderr.write(`[auth] Could not register background delivery: ${safeErrorMessage(cause)}\n`);
    }
    void tracked.finally(() => { pending.delete(tracked); });
  };
  return {
    /**
     * The queued row makes failed transports visible without storing the rendered body. The owner
     * lookup, the queued row and delivery stay outside the response path so timing and status do
     * not reveal membership.
     */
    send: async (input: {
      tenantId: string | undefined;
      authUserId: string | null | (() => Promise<string | null>);
      to: string;
      kind: RedactedAuthEmailKind;
      message: EmailMessage;
      outboxPayload: EmailOutboxPayload;
    }): Promise<void> => {
      const tenantId = input.tenantId;
      const id = settings.ids.nextId();
      if (tenantId === undefined) {
        const queued = await settings.emailOutbox.enqueue({
          id,
          tenantId: null,
          owner: { memberId: null, contactId: null },
          to: input.to,
          payload: input.outboxPayload,
          now: settings.clock.nowIso(),
        });
        if (!queued.ok) throw new Error(queued.error.message);
        settings.dispatchEmail();
        return;
      }
      track((async () => {
        let authUserId: string | null = null;
        try {
          authUserId = typeof input.authUserId === 'function' ? await input.authUserId() : input.authUserId;
        } catch (cause: unknown) {
          process.stderr.write(`[auth] Could not resolve the auth e-mail owner: ${safeErrorMessage(cause)}\n`);
        }
        try {
          const queued = await settings.authSendLog.queue({
            id,
            tenantId,
            to: input.to,
            kind: input.kind,
            authUserId,
            now: settings.clock.nowIso(),
          });
          if (!queued.ok) {
            process.stderr.write(`[auth] ${safeLogMessage(`Could not queue the auth send log: ${queued.error.message}`)}\n`);
          }
        } catch (cause: unknown) {
          process.stderr.write(`[auth] Could not queue the auth send log: ${safeErrorMessage(cause)}\n`);
        }
        await deliverAuthEmail(settings, { id, tenantId, to: input.to, message: input.message });
      })());
    },
    drain: async (): Promise<void> => {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
};

const recordsTenantSignIn = (path: string | undefined): boolean => path?.startsWith('/sign-in/') === true
  || path?.startsWith('/callback/') === true
  || path?.startsWith('/two-factor/verify-') === true
  || ['/sign-up/email', '/magic-link/verify', '/passkey/verify-authentication', '/one-tap/callback'].includes(path ?? '');

const observedPrimaryAuthenticationPaths = new Set([
  '/sign-in/email', '/sign-up/email', '/magic-link/verify', '/verify-email',
]);

const isObservedPrimaryAuthentication = (path: string): boolean =>
  observedPrimaryAuthenticationPaths.has(path) || providerKind(path) !== undefined;

const factorAuthenticationPaths = new Set([
  '/two-factor/verify-totp', '/two-factor/verify-otp', '/two-factor/verify-backup-code',
]);

export const createAuth = (db: Db, settings: AuthSettings) => {
  type SessionProofAttempt = { path: string; token: string; binding: MemberSignInBinding | null };
  const sessionProofs = new WeakMap<Request, SessionProofAttempt | null>();
  const pendingVerification = new WeakMap<Request, AccountObservation | null>();
  const verifiedAccount = new WeakMap<Request, AccountObservation>();
  const providers = new WeakMap<Request, ProviderObservation>();
  const joinedReader = settings.captureSignInBinding === undefined ? undefined : providerReadAdapter(db);
  const primaryBinding = (request: Request, path: string, user: PrimaryProofUser, token: string): MemberSignInBinding | null => {
    const attempt = sessionProofs.get(request);
    if (!isObservedPrimaryAuthentication(path) || attempt?.path !== path || attempt.token !== token) return null;
    const observed = accountObservation(user);
    const provider = providerKind(path);
    if (provider !== undefined) {
      const state = providers.get(request);
      if (state?.kind !== provider || !sameAccountObservation(observed, state.selected ?? null)) return null;
      if (!user.emailVerified && !sameAccountObservation(observed, state.verifiedEmail ?? null)) return null;
    } else if (!user.emailVerified || (path === '/verify-email' && !sameAccountObservation(observed, verifiedAccount.get(request) ?? null))) {
      return null;
    }
    return bindingForAccount(attempt.binding, observed);
  };
  const warnFactorObservation = (): void => {
    (settings.logger ?? console).warn('[auth] tenant-sign-in-events reason=factor_observation_unavailable');
  };
  const deliveryContexts = boundedContextMap<MagicLinkDeliveryContext>(
    MAGIC_LINK_CONTEXT_MAX_ENTRIES,
  );
  const resetPasswordContexts = boundedContextMap<ResetPasswordDeliveryContext>(
    RESET_PASSWORD_CONTEXT_MAX_ENTRIES,
  );
  const emailVerificationContexts = boundedContextMap<EmailVerificationDeliveryContext>(
    EMAIL_VERIFICATION_CONTEXT_MAX_ENTRIES,
  );
  const capturedLinks = new Map<string, { url: string; token: string }>();
  const authEmails = createAuthEmailSender(settings);
  const cookieDomain = sharedCookieDomain(settings);
  // The passkey plugin inserts through Better Auth's per-request adapter store, which never sees the scoped context adapter.
  const requestRelyingParty = new AsyncLocalStorage<{ rpId: string | null }>();
  const relyingPartyOfRequest = (): string => {
    const rpId = requestRelyingParty.getStore()?.rpId ?? null;
    if (rpId === null) throw passkeyHostRefused();
    return rpId;
  };
  const bindRequestToRelyingParty = (rpId: string): void => {
    const scope = requestRelyingParty.getStore();
    if (scope !== undefined) scope.rpId = rpId;
  };

  const auth = betterAuth({
    database: passkeysCreatedUnderRelyingParty(
      settings.captureSignInBinding === undefined ? drizzleAdapter(db, { provider: 'pg' }) : signInObservationAdapter(db, joinedReader),
      relyingPartyOfRequest,
    ),
    secret: settings.secret,
    baseURL: settings.baseUrl,
    trustedOrigins: settings.trustedOrigins,
    disabledPaths: UNUSED_PROVIDER_TOKEN_PATHS,
    logger: {
      level: 'error',
      log: (level, message) => {
        const safeMessage = typeof message === 'string'
          ? safeLogMessage(message)
          : safeErrorMessage(message);
        process.stderr.write(`[Better Auth] ${level}: ${safeMessage}\n`);
      },
    },
    session: {
      expiresIn: AUTH_POLICY.sessionExpiresInSeconds,
      updateAge: AUTH_POLICY.sessionUpdateAgeSeconds,
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      // The e-mail-sending endpoints carry the anti-bombing throttle (S3). The other
      // entries relax the tighter limits Better-Auth applies by default once rate
      // limiting is on, so token verification and password sign-in stay usable.
      customRules: {
        '/sign-in/magic-link': { window: 60, max: 20 },
        '/request-password-reset': { window: 60, max: 20 },
        '/send-verification-email': { window: 60, max: 20 },
        '/change-password': { window: 60, max: 20 },
        '/magic-link/verify': { window: 60, max: 20 },
        '/sign-in/email': { window: 60, max: 20 },
      },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (created, ctx) => {
            const request = ctx?.request;
            const path = ctx?.path;
            const capture = settings.captureSignInBinding;
            if (request === undefined || capture === undefined) return;
            const firstCreation = !sessionProofs.has(request);
            sessionProofs.set(request, null);
            if (!firstCreation || path === undefined) return;
            // Better Auth resolves the authoritative request session before either factor completion or enrollment.
            if (!isObservedPrimaryAuthentication(path)
              && !(factorAuthenticationPaths.has(path) && ctx?.context.session === null)) return;
            const attempt: SessionProofAttempt = { path, token: created.token, binding: null };
            sessionProofs.set(request, attempt);
            try {
              attempt.binding = await capture(request, created.userId);
            } catch {
              (settings.logger ?? console).warn('[auth] tenant-sign-in-events reason=capture_sign_in_binding_failed');
            }
          },
        },
      },
      user: {
        create: {
          before: async (createdUser) => {
            const image = createdUser.image;
            if (typeof image !== 'string' || !/^https?:\/\//u.test(image)) return;
            return { data: { image: null } };
          },
        },
      },
      account: {
        create: {
          after: async (createdAccount) => {
            if (createdAccount.providerId !== 'google' || settings.importGoogleAvatar === undefined) return;
            const sourceUrl = googlePictureFromIdToken(createdAccount.idToken);
            if (sourceUrl === null) return;
            await settings.importGoogleAvatar({
              userId: createdAccount.userId,
              sourceUrl,
            }).catch(() => undefined);
          },
        },
        update: {
          after: async (updatedAccount) => {
            if (updatedAccount.providerId !== 'google' || settings.importGoogleAvatar === undefined) return;
            const sourceUrl = googlePictureFromIdToken(updatedAccount.idToken);
            if (sourceUrl === null) return;
            await settings.importGoogleAvatar({
              userId: updatedAccount.userId,
              sourceUrl,
            }).catch(() => undefined);
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const kind = providerKind(ctx.path);
        if (kind !== undefined && joinedReader !== undefined && ctx.request !== undefined) {
          const state: ProviderObservation = { kind };
          providers.set(ctx.request, state);
          if (kind === 'oauth') observeOAuth(ctx.context, state);
          else observePasskey(ctx.context, state);
        }
        if (ctx.path === '/sign-in/magic-link') {
          const callbackOriginCheck = magicLinkCallbackOriginCheck(ctx.body, ctx.headers);
          if (callbackOriginCheck !== 'matches') {
            throw APIError.from('BAD_REQUEST', {
              code: callbackOriginCheck === 'origin-mismatch'
                ? 'INVALID_MAGIC_LINK_CALLBACK_ORIGIN'
                : 'INVALID_MAGIC_LINK_CALLBACK_URL',
              message: callbackOriginCheck === 'origin-mismatch'
                ? 'Magic link must return to the origin that requested it'
                : 'Magic link callback URL is invalid',
            });
          }
        }
        if (IMAGE_REJECTING_PATHS.has(ctx.path) && carriesImage(ctx.body)) {
          throw APIError.from('BAD_REQUEST', {
            code: 'IMAGE_IS_PROVIDER_MANAGED',
            message: 'user.image cannot be set through this endpoint',
          });
        }
        if (ctx.path !== '/sign-up/email') return;
        if (settings.validateSignUpConsent === undefined) return;
        const email = signUpEmailSchema.safeParse(ctx.body);
        if (!email.success) return;
        const parsed = signUpConsentSchema.safeParse(ctx.body);
        const request = ctx.request ?? new Request(settings.baseUrl);
        const consent = await settings.validateSignUpConsent({
          request,
          accepted: parsed.success ? parsed.data.termsAccepted : undefined,
        });
        if (!consent.ok) throwConsentError(consent.error);
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-up/email') return;
        if (settings.recordSignUpConsent === undefined) return;
        if (!successfulSignUpSchema.safeParse(ctx.context.returned).success) return;
        const parsed = signUpConsentSchema.safeParse(ctx.body);
        if (!parsed.success || parsed.data.termsAccepted !== true) return;
        const request = ctx.request ?? new Request(settings.baseUrl);
        const consent = await settings.recordSignUpConsent({ request, email: parsed.data.email });
        if (!consent.ok) throwConsentError(consent.error);
      }),
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      resetPasswordTokenExpiresIn: PASSWORD_RESET_TOKEN_EXPIRES_IN_SECONDS,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        const normalizedEmail = normalizeEmail(user.email);
        const context = resetPasswordContexts.get(normalizedEmail) ?? { language: DEFAULT_LANGUAGE };
        resetPasswordContexts.delete(normalizedEmail);
        const actionUrl = context.baseUrl ? rebaseUrl(url, context.baseUrl) : url;
        await authEmails.send({
          tenantId: context.tenantId,
          to: normalizedEmail,
          authUserId: user.id,
          kind: 'auth-password-reset',
          message: renderResetPassword(context.language, { actionUrl }),
          outboxPayload: { kind: 'reset-password', language: context.language, actionUrl },
        });
      },
      // Completing a reset proves control of the mailbox the link was delivered
      // to. Leaving the row unverified would let the next email-primary sign-in
      // treat the just-created credential as unproven and delete it.
      onPasswordReset: async ({ user: resetUser }) => {
        await db.update(user).set({ emailVerified: true }).where(eq(user.id, resetUser.id));
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      beforeEmailVerification: async (observed, request) => {
        if (request !== undefined) pendingVerification.set(request, accountObservation(observed));
      },
      afterEmailVerification: async (updated, request) => {
        if (request === undefined) return;
        const before = pendingVerification.get(request) ?? null;
        pendingVerification.delete(request);
        const after = updated?.emailVerified === true ? accountObservation(updated) : null;
        if (after !== null && sameAccountObservation(before, after)) verifiedAccount.set(request, after);
      },
      sendVerificationEmail: async ({ user, url }) => {
        const normalizedEmail = normalizeEmail(user.email);
        const context = emailVerificationContexts.get(normalizedEmail) ?? {
          language: DEFAULT_LANGUAGE,
          baseUrl: settings.baseUrl,
        };
        emailVerificationContexts.delete(normalizedEmail);
        await authEmails.send({
          tenantId: context.tenantId,
          to: normalizedEmail,
          authUserId: user.id,
          kind: 'auth-email-verification',
          message: renderVerifyEmail(context.language, { actionUrl: rebaseUrl(url, context.baseUrl) }),
          outboxPayload: {
            kind: 'verify-email',
            language: context.language,
            actionUrl: rebaseUrl(url, context.baseUrl),
          },
        });
      },
    },
    ...(settings.google
      ? { socialProviders: { google: { ...settings.google, disableIdTokenSignIn: true } } }
      : {}),
    plugins: [
      ...(settings.google ? [oneTap()] : []),
      hostScopedCredentials(settings, bindRequestToRelyingParty),
      passwordSessionGuard(db),
      magicLinkMailboxProof(db, settings),
      magicLinkConsumptionRestore((message) => (settings.logger ?? console).warn(message)),
      bearer(),
      resetRedirectConfinement(),
      callbackAddressEncoding(),
      // Magic-link auto-signup intentionally defers consent until first checkout because enrollment and login share this path.
      magicLink({
        expiresIn: MAGIC_LINK_TOKEN_EXPIRES_IN_SECONDS,
        sendMagicLink: async ({ email, url, token }, ctx) => {
          const normalizedEmail = normalizeEmail(email);
          const context = deliveryContexts.get(normalizedEmail) ?? {
            language: DEFAULT_LANGUAGE,
            mode: 'email' as const,
          };
          deliveryContexts.delete(normalizedEmail);
          const tenantName = context.tenantName ?? settings.defaultTenantName;
          const deliveredUrl = context.baseUrl ? rebaseUrl(url, context.baseUrl) : url;
          if (context.mode === 'capture') {
            capturedLinks.set(normalizedEmail, { url: deliveredUrl, token });
          } else {
            await authEmails.send({
              tenantId: context.tenantId,
              to: normalizedEmail,
              authUserId: async () => (await ctx?.context.internalAdapter.findUserByEmail(normalizedEmail))?.user.id ?? null,
              kind: 'auth-magic-link',
              message: renderMagicLink(context.language, {
                tenantName,
                url: deliveredUrl,
                ...(context.branding === undefined ? {} : { branding: context.branding }),
              }),
              outboxPayload: {
                kind: 'magic-link',
                language: context.language,
                tenantName,
                url: deliveredUrl,
                ...(context.branding === undefined ? {} : { branding: context.branding }),
              },
            });
          }
          if (settings.exposeMagicLinks) {
            const createdAt = settings.clock.nowIso();
            await db
              .insert(devMagicLinks)
              .values({ email: normalizedEmail, url: deliveredUrl, token, createdAt })
              .onConflictDoUpdate({
                target: devMagicLinks.email,
                set: { url: deliveredUrl, token, createdAt },
              });
          }
        },
      }),
      twoFactorForEverySignIn(primaryBinding, warnFactorObservation),
      sensitivePasskeyManagement(settings),
      redirectTwoFactorNavigation(settings),
      passkeyWithSensitiveManagement(),
      {
        id: 'tenant-sign-in-events',
        hooks: {
          after: [{
            matcher: (ctx) => recordsTenantSignIn(ctx.path) || ctx.path === '/verify-email',
            handler: createAuthMiddleware(async (ctx) => {
              // Two-factor hooks must finish before a new session counts as a sign-in.
              const signedIn = ctx.context.newSession;
              const request = ctx.request;
              if (request === undefined) return;
              const attempt = sessionProofs.get(request);
              const accepted = signedIn !== null && ctx.path !== undefined && attempt?.path === ctx.path
                && attempt.token === signedIn.session.token && signedIn.session.userId === signedIn.user.id
                && !(isAPIError(ctx.context.returned) && ctx.context.returned.statusCode >= 400);
              let binding = accepted ? primaryBinding(request, ctx.path, signedIn.user, signedIn.session.token) : null;
              sessionProofs.delete(request);
              verifiedAccount.delete(request);
              providers.delete(request);
              if (signedIn === null) return;
              if (accepted && signedIn.user.emailVerified && factorAuthenticationPaths.has(ctx.path)) {
                const completion = bindingForAccount(attempt.binding, accountObservation(signedIn.user));
                if (completion !== null) {
                  try {
                    const cookie = ctx.context.createAuthCookie('two_factor');
                    const challenge = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
                    const marker = challenge && factorChallengeIdentifier.test(challenge)
                      ? await ctx.context.internalAdapter.consumeVerificationValue(factorObservationKey(challenge)) : null;
                    const primary = marker === null ? null : factorBindingSchema.safeParse(JSON.parse(marker.value));
                    if (primary?.success === true && sameMembershipBinding(primary.data, completion)) binding = completion;
                  } catch {
                    warnFactorObservation();
                  }
                }
              }
              const proof = binding === null ? undefined : Object.freeze({ sessionId: signedIn.session.id, binding });
              if (proof === undefined && !recordsTenantSignIn(ctx.path)) return;
              if (signedIn.user.emailVerified) {
                try {
                  let magicLinkSignIn = ctx.path === '/magic-link/verify';
                  if (ctx.path?.startsWith('/two-factor/verify-')) {
                    const cookie = ctx.context.createAuthCookie('two_factor');
                    const challenge = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
                    const marker = challenge
                      ? await ctx.context.internalAdapter.consumeVerificationValue(`magic-link-team:${challenge}`)
                      : null;
                    if (marker) {
                      const proof = magicLinkTeamProofSchema.parse(JSON.parse(marker.value));
                      magicLinkSignIn = proof.userId === signedIn.user.id && proof.origin === new URL(request.url).origin;
                    }
                  }
                  if (magicLinkSignIn) {
                    await settings.activateTeamInvitation?.({
                      request,
                      userId: signedIn.user.id,
                      email: signedIn.user.email,
                      occurredAt: signedIn.session.createdAt.toISOString(),
                    });
                  }
                } catch (error) {
                  (settings.logger ?? console).warn(`[auth] tenant-sign-in-events reason=team_invitation_activation_failed errors=${serializeErrorChain(error)}`);
                }
              }
              const recorded = Promise.resolve()
                .then(() => settings.recordSignIn?.({
                  request,
                  userId: signedIn.user.id,
                  emailVerified: signedIn.user.emailVerified || proof !== undefined,
                  sessionId: signedIn.session.id,
                  occurredAt: signedIn.session.createdAt.toISOString(),
                  ...(proof === undefined ? {} : { proof }),
                }))
                .catch(() => {
                  settings.logger?.warn('[auth] tenant-sign-in-events reason=record_sign_in_failed');
                });
              try {
                settings.keepAlive?.(recorded);
              } catch (cause: unknown) {
                process.stderr.write(`[auth] Could not register background sign-in recording: ${safeErrorMessage(cause)}\n`);
              }
            }),
          }],
        },
      },
    ],
    advanced: {
      useSecureCookies: settings.secureCookies,
      ipAddress: { ipAddressHeaders: [...AUTH_IP_ADDRESS_HEADERS] },
      ...(cookieDomain === null
        ? {}
        : { crossSubDomainCookies: { enabled: true, domain: cookieDomain } }),
    },
  });
  // Better Auth starts initialization eagerly; observe rejection before a request awaits it.
  void auth.$context.catch(() => undefined);
  const sessionCookieName = getCookies(auth.options).sessionToken.name;
  return {
    ...auth,
    handler: async (request: Request): Promise<Response> => {
      const response = await requestRelyingParty.run({ rpId: null }, () => auth.handler(request));
      return withoutBrowserSessionToken(request, response, sessionCookieName);
    },
    setMagicLinkDeliveryContext: (email: string, context: MagicLinkDeliveryContext) => {
      deliveryContexts.set(normalizeEmail(email), context);
    },
    clearMagicLinkDeliveryContext: (email: string) => {
      deliveryContexts.delete(normalizeEmail(email));
    },
    setResetPasswordDeliveryContext: (email: string, context: ResetPasswordDeliveryContext) => {
      resetPasswordContexts.set(normalizeEmail(email), context);
    },
    clearResetPasswordDeliveryContext: (email: string) => {
      resetPasswordContexts.delete(normalizeEmail(email));
    },
    setEmailVerificationDeliveryContext: (email: string, context: EmailVerificationDeliveryContext) => {
      emailVerificationContexts.set(normalizeEmail(email), context);
    },
    clearEmailVerificationDeliveryContext: (email: string) => {
      emailVerificationContexts.delete(normalizeEmail(email));
    },
    consumeCapturedMagicLink: (email: string) => {
      const normalizedEmail = normalizeEmail(email);
      const captured = capturedLinks.get(normalizedEmail) ?? null;
      capturedLinks.delete(normalizedEmail);
      return captured;
    },
    sendAccountEmailChangeLink: (input: { tenantId: string; userId: string; to: string; message: EmailMessage }) =>
      authEmails.send({
        tenantId: input.tenantId,
        authUserId: input.userId,
        to: normalizeEmail(input.to),
        kind: 'auth-email-verification',
        message: input.message,
        outboxPayload: prerenderedTransactionalPayload(input.message),
      }),
    flushAuthEmails: () => authEmails.drain(),
  };
};

export type Auth = ReturnType<typeof createAuth>;

export const createSessionAuthenticationReader = (auth: Auth, clock: Clock): SessionAuthenticationReader => ({
  read: async (headers, expectedSessionId) => {
    const current = await auth.api.getSession({ headers, query: { disableCookieCache: true, disableRefresh: true } });
    if (!current || current.session.id !== expectedSessionId || !current.user.emailVerified) return null;
    const factor = sessionFactorSchema.safeParse(current.user);
    if (!factor.success) return null;
    const context = await auth.$context;
    const proof = parseCookies(headers.get('cookie') ?? '').get(recentAuthCookie(context).name);
    return readSessionAuthentication({
      id: current.session.id, createdAt: current.session.createdAt, twoFactorEnabled: factor.data.twoFactorEnabled === true,
    }, proof, context.secret, clock.nowIso());
  },
});

const nameFromEmail = (email: string): string => email.split('@')[0] ?? email;

export const createAccountEmailChangeAuthPort = (auth: Auth): AccountEmailChangeAuthPort => ({
  verifyPassword: async (userId, password) => {
    const context = await auth.$context;
    const accounts = await context.internalAdapter.findAccounts(userId);
    const hash = accounts.find((row) => row.providerId === 'credential')?.password ?? null;
    if (hash === null) return 'no_password';
    return await context.password.verify({ hash, password }) ? 'verified' : 'invalid';
  },
  sendEmailChangeLink: (input) => auth.sendAccountEmailChangeLink(input),
});

/**
 * AuthPort implementation: the only place the core's identity touches Better Auth.
 * ensureUser provisions a passwordless account through Better Auth's own
 * `internalAdapter` (reached via `auth.$context`) instead of a hand-rolled
 * insert — the adapter owns id generation, field mapping and creation hooks, so
 * this stays correct if Better Auth reshapes the user model. The credential
 * account (and thus a password) is only ever created on real sign-up/import;
 * these accounts sign in via magic link or passkey.
 */
export const createAuthPort = (
  auth: Auth,
  withUserCreation: (create: () => Promise<{ id: string }>) => Promise<{ id: string }> = (create) => create(),
): AuthPort => ({
  initialize: async () => { await auth.$context; },
  findUserByEmail: async (email) => {
    const { internalAdapter } = await auth.$context;
    const found = await internalAdapter.findUserByEmail(normalizeEmail(email));
    return found === null ? null : { userId: found.user.id, emailVerified: found.user.emailVerified };
  },
  getAuthenticatedUser: async (requestHeaders) => {
    const session = await auth.api.getSession({ headers: requestHeaders });
    if (!session) return null;
    return {
      sessionId: session.session.id,
      userId: session.user.id,
      email: session.user.email,
      name: session.user.name,
      emailVerified: session.user.emailVerified,
      image: session.user.image ?? null,
    };
  },
  listSessions: async (userId) => {
    const { internalAdapter } = await auth.$context;
    const sessions = await internalAdapter.listSessions(userId, { onlyActiveSessions: true });
    return sessions.map((session) => ({
      id: session.id,
      createdAt: new Date(session.createdAt).toISOString(),
      lastActiveAt: new Date(session.updatedAt).toISOString(),
      userAgent: session.userAgent ?? null,
    }));
  },
  revokeSessions: async (userId, sessionIds) => {
    const { internalAdapter } = await auth.$context;
    const owned = new Set(sessionIds);
    const sessions = await internalAdapter.listSessions(userId);
    const tokens = sessions
      .filter((session) => owned.has(session.id))
      .map((session) => session.token);
    if (tokens.length > 0) await internalAdapter.deleteSessions(tokens);
  },
  ensureUser: async (email) => {
    const normalizedEmail = normalizeEmail(email);
    const { internalAdapter } = await auth.$context;
    const existing = await internalAdapter.findUserByEmail(normalizedEmail);
    if (existing) return { userId: existing.user.id, created: false };

    try {
      const created = await withUserCreation(() => internalAdapter.createUser({
        name: nameFromEmail(normalizedEmail),
        email: normalizedEmail,
        emailVerified: false,
      }, { method: 'admin' }));
      return { userId: created.id, created: true };
    } catch (cause) {
      // A concurrent ensureUser may have won the unique-email race; re-read.
      const afterConflict = await internalAdapter.findUserByEmail(normalizedEmail);
      if (!afterConflict) throw cause;
      return { userId: afterConflict.user.id, created: false };
    }
  },
  requestMagicLink: async ({ email, callbackURL, tenantId, tenantName, language, baseUrl, branding }) => {
    const normalizedEmail = normalizeEmail(email);
    auth.setMagicLinkDeliveryContext(normalizedEmail, {
      ...(tenantId === undefined ? {} : { tenantId }),
      tenantName: tenantName ?? 'Together',
      language: language ?? DEFAULT_LANGUAGE,
      mode: 'email',
      ...(baseUrl ? { baseUrl } : {}),
      ...(branding === undefined ? {} : { branding }),
    });
    await auth.api.signInMagicLink({
      body: { email: normalizedEmail, callbackURL },
      headers: new Headers(),
    });
  },
  createEnrollmentMagicLink: async ({ email, callbackURL, baseUrl, tenantName, language }) => {
    const normalizedEmail = normalizeEmail(email);
    auth.setMagicLinkDeliveryContext(normalizedEmail, {
      tenantName,
      language,
      mode: 'capture',
      baseUrl,
    });
    await auth.api.signInMagicLink({
      body: {
        email: normalizedEmail,
        callbackURL,
        errorCallbackURL: new URL('/login?error=INVALID_TOKEN', baseUrl).toString(),
      },
      headers: new Headers(),
    });
    const captured = auth.consumeCapturedMagicLink(normalizedEmail);
    if (!captured) throw new Error('Magic-link generation did not capture a URL');
    return { url: captured.url };
  },
});
