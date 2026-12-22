import {
  appError,
  EMAIL_CHANGE_TOKEN_TTL_MS,
  emailChangeConfirmInputSchema,
  emailChangeConfirmUrl,
  emailChangeConfirmation,
  emailChangedNotice,
  emailChangeRequestInputSchema,
  err,
  forbidden,
  internal,
  invalidCredentials,
  maskEmailAddress,
  normalizeEmail,
  ok,
  prerenderedTransactionalPayload,
  resolveEmailLanguage,
  validation,
  type AppError,
  type EmailChangeConfirmed,
  type Result,
} from '#core/domain/index.js';

import type {
  AccountEmailChangeAuthPort,
  AccountEmailChangeRepository,
  EmailChangeApplyOutcome,
  EmailChangeTokenCodec,
} from '../account-email-change-ports.js';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { AuthPort, Clock, EmailOutboxRepository, IdGenerator, TenantRepository } from '../ports.js';
import { resolveTenantOrigin, type TenantOriginDeps } from '../tenant-url.js';
import { claimRateLimitWindow, type PublicRateLimitDeps, type RateLimitWindow } from './public-rate-limit.js';

const HOUR_MS = 60 * 60 * 1000;

export const EXPIRED_EMAIL_CHANGE_RETENTION_MS = 24 * HOUR_MS;

export const EMAIL_CHANGE_RATE_LIMITS = {
  requestPerAccount: { limit: 5, windowMs: HOUR_MS },
  requestPerAddress: { limit: 3, windowMs: HOUR_MS },
  confirmPerAccount: { limit: 10, windowMs: HOUR_MS },
  confirmPerAddress: { limit: 10, windowMs: HOUR_MS },
} as const satisfies Record<string, RateLimitWindow>;

export interface RequestEmailChangeDeps extends TenantOriginDeps {
  auth: AccountEmailChangeAuthPort;
  accounts: Pick<AuthPort, 'findUserByEmail'>;
  requests: AccountEmailChangeRepository;
  tokens: EmailChangeTokenCodec;
  limiter: PublicRateLimitDeps;
  ids: IdGenerator;
  clock: Clock;
}

export interface ConfirmEmailChangeDeps {
  requests: AccountEmailChangeRepository;
  tokens: EmailChangeTokenCodec;
  limiter: PublicRateLimitDeps;
  tenants: Pick<TenantRepository, 'findById'>;
  emailOutbox: Pick<EmailOutboxRepository, 'enqueue'>;
  dispatchEmail: () => void;
  ids: IdGenerator;
  clock: Clock;
}

const passwordRequired = (): AppError => validation(
  'This account has no password. Set one with the password reset link, then change the address.',
  { reason: 'password_required' },
);

const linkUnusable = (reason: 'invalid' | 'expired'): AppError => appError(
  'not_found',
  reason === 'expired' ? 'This confirmation link has expired' : 'This confirmation link is invalid or was already used',
  { reason },
);

export const requestMyEmailChange = async (
  ctx: Ctx,
  rawInput: unknown,
  deps: RequestEmailChangeDeps,
): Promise<Result<{ requested: true }, AppError>> => {
  const parsed = emailChangeRequestInputSchema.safeParse(rawInput);
  if (!parsed.success) return err(validation('Enter a valid email address and your password', parsed.error.flatten()));
  const tenantId = authorizeTenant(ctx, 'account:email:self-change');
  if (!tenantId.ok) return tenantId;
  if (ctx.machineActor !== undefined) return err(forbidden('Only the account holder can change its address'));
  const { newEmail, password } = parsed.data;
  const userId = ctx.identity.userId;
  if (newEmail === normalizeEmail(ctx.identity.email)) {
    return err(validation('This is already the address of your account', { reason: 'same_address' }));
  }
  const perAccount = await claimRateLimitWindow(
    { scope: 'email-change-request:account', key: userId, window: EMAIL_CHANGE_RATE_LIMITS.requestPerAccount },
    deps.limiter,
  );
  if (!perAccount.ok) return perAccount;
  const credential = await deps.auth.verifyPassword(userId, password);
  if (credential === 'no_password') return err(passwordRequired());
  if (credential === 'invalid') return err(invalidCredentials('The password is incorrect'));
  const perAddress = await claimRateLimitWindow(
    { scope: 'email-change-request:address', key: deps.tokens.digest(newEmail), window: EMAIL_CHANGE_RATE_LIMITS.requestPerAddress },
    deps.limiter,
  );
  if (!perAddress.ok) return perAddress;
  const owner = await deps.accounts.findUserByEmail(newEmail);
  if (owner !== null) {
    await deps.requests.discardPending(userId);
    return ok({ requested: true });
  }
  const { token, tokenHash } = deps.tokens.issue();
  const now = deps.clock.nowIso();
  const language = resolveEmailLanguage(ctx.identity.memberLanguage);
  await deps.requests.replacePending({
    id: deps.ids.nextId(),
    userId,
    tenantId: tenantId.value,
    newEmail,
    language,
    tokenHash,
    createdAt: now,
    expiresAt: new Date(Date.parse(now) + EMAIL_CHANGE_TOKEN_TTL_MS).toISOString(),
  });
  const origin = await resolveTenantOrigin({ id: tenantId.value, slug: ctx.identity.tenantSlug }, deps);
  await deps.auth.sendEmailChangeLink({
    tenantId: tenantId.value,
    userId,
    to: newEmail,
    message: emailChangeConfirmation(language, {
      tenantName: ctx.identity.tenantName ?? '',
      actionUrl: emailChangeConfirmUrl(origin, token),
    }),
  });
  return ok({ requested: true });
};

const sendChangedNotice = async (
  changed: Extract<EmailChangeApplyOutcome, { status: 'changed' }>,
  deps: ConfirmEmailChangeDeps,
): Promise<void> => {
  const tenant = await deps.tenants.findById(changed.tenantId);
  const message = emailChangedNotice(changed.language, {
    tenantName: tenant?.name ?? '',
    maskedEmail: maskEmailAddress(changed.newEmail),
  });
  const queued = await deps.emailOutbox.enqueue({
    id: deps.ids.nextId(),
    tenantId: changed.tenantId,
    owner: { memberId: changed.memberId, contactId: null },
    to: changed.previousEmail,
    payload: prerenderedTransactionalPayload(message),
    tenantTransportRequired: false,
    now: deps.clock.nowIso(),
  });
  if (queued.ok) deps.dispatchEmail();
};

export const confirmAccountEmailChange = async (
  rawInput: unknown,
  scope: { tenantId: string },
  deps: ConfirmEmailChangeDeps,
): Promise<Result<EmailChangeConfirmed, AppError>> => {
  const parsed = emailChangeConfirmInputSchema.safeParse(rawInput);
  if (!parsed.success) return err(linkUnusable('invalid'));
  const tokenHash = deps.tokens.digest(parsed.data.token);
  const pending = await deps.requests.findPending(tokenHash);
  if (pending === null || pending.tenantId !== scope.tenantId) return err(linkUnusable('invalid'));
  const perAccount = await claimRateLimitWindow(
    { scope: 'email-change-confirm:account', key: pending.userId, window: EMAIL_CHANGE_RATE_LIMITS.confirmPerAccount },
    deps.limiter,
  );
  if (!perAccount.ok) return perAccount;
  const perAddress = await claimRateLimitWindow(
    { scope: 'email-change-confirm:address', key: deps.tokens.digest(pending.newEmail), window: EMAIL_CHANGE_RATE_LIMITS.confirmPerAddress },
    deps.limiter,
  );
  if (!perAddress.ok) return perAddress;
  const outcome = await deps.requests.apply({ tokenHash, tenantId: scope.tenantId, now: deps.clock.nowIso() });
  switch (outcome.status) {
    case 'invalid':
    case 'expired':
      return err(linkUnusable(outcome.status));
    case 'taken':
      return err(appError('conflict', 'This address now belongs to another account', { reason: 'address_taken' }));
    case 'changed':
      await sendChangedNotice(outcome, deps);
      return ok({ changed: true, signInRequired: true });
  }
};

export const purgeExpiredEmailChangeRequests = async (
  deps: { requests: AccountEmailChangeRepository; clock: Clock },
): Promise<Result<{ purged: number }, AppError>> => {
  const cutoff = new Date(Date.parse(deps.clock.nowIso()) - EXPIRED_EMAIL_CHANGE_RETENTION_MS).toISOString();
  try {
    return ok({ purged: await deps.requests.purgeExpiredBefore(cutoff) });
  } catch (cause) {
    return err(internal(cause instanceof Error ? cause.message : String(cause)));
  }
};
