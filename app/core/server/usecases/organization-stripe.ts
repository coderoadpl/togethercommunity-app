import {
  appError, err, forbidden, integrationUnavailable, ok, organizationStripeConfigureInputSchema,
  stripeModeFromKey, stripeModeSchema, validation,
  type AppError, type OrganizationAuditEvent, type OrganizationStripeConfigureInput,
  type OrganizationStripeModeStatus, type Result, type StripeMode,
} from '#core/domain/index.js';

import { authorizeOrganization, organizationSuspendedError } from '../authorize.js';
import type { OrganizationCtx } from '../context.js';
import type {
  Clock, IdGenerator, OrganizationStripeModeState, OrganizationStripeRepository,
  OrganizationStripeWriteRefusal, PaymentProvider, SecretCrypto,
} from '../ports.js';

export interface OrganizationStripeDeps {
  organizationStripe: OrganizationStripeRepository;
  payment: PaymentProvider;
  secretCrypto: SecretCrypto;
  clock: Clock;
  ids: IdGenerator;
  appBaseUrl: string;
  logger: { error(message: string): void };
}

const providerFailure = () => integrationUnavailable('Organization Stripe operation failed');
const safeProvider = async <T>(operation: () => Promise<Result<T, AppError>>): Promise<Result<T, AppError>> => {
  try {
    const result = await operation();
    return result.ok ? result : err(providerFailure());
  } catch {
    return err(providerFailure());
  }
};
const keyFor = (mode: StripeMode) => mode === 'test' ? 'stripe.testRestrictedKey' as const : 'stripe.restrictedKey' as const;
const mask = (value: string) => value.length >= 12 ? `••••${value.slice(-4)}` : '••••';
const statusOf = (mode: StripeMode, state: OrganizationStripeModeState): OrganizationStripeModeStatus => ({
  mode,
  maskedKeyPreview: state.key?.maskedPreview ?? null,
  endpointConfigured: state.endpoint !== null,
  apiVersion: state.endpoint?.apiVersion ?? null,
  updatedAt: state.endpoint?.updatedAt ?? state.key?.updatedAt ?? null,
});
const auditOf = (octx: OrganizationCtx, deps: Pick<OrganizationStripeDeps, 'ids' | 'clock'>,
  kind: 'stripe.credential_configured' | 'secret.deleted', data: OrganizationAuditEvent['data']): Omit<OrganizationAuditEvent, 'organizationId'> => ({
  id: deps.ids.nextId(), kind, actorUserId: octx.identity.userId, actorEmail: octx.identity.email,
  actorKeyId: null, subjectTenantId: null, subjectUserId: null, at: deps.clock.nowIso(), data,
});
const writeRefusal = (result: OrganizationStripeWriteRefusal): AppError => {
  switch (result.status) {
    case 'organization_suspended': return organizationSuspendedError();
    case 'organization_owner_required': return forbidden('Organization ownership is required');
    case 'configuration_changed': return appError('conflict', 'Organization Stripe configuration changed; retry the operation', { reason: 'configuration_changed' });
    case 'provider_account_mismatch': return appError('conflict', 'The Stripe account could not be confirmed', { reason: 'provider_account_mismatch' });
    case 'config_inherited': return appError('conflict', 'A workspace inherits this payment mode', { reason: 'config_inherited' });
  }
};

const ORPHAN_SWEEP_GRACE_MS = 15 * 60 * 1000;
const SWEEP_INCOMPLETE_MARKER = '[organization-stripe] sweep-incomplete';

const sweepOrphanedEndpoints = async (
  deps: Pick<OrganizationStripeDeps, 'organizationStripe' | 'payment' | 'clock' | 'logger'>,
  input: { organizationId: string; mode: StripeMode; restrictedKey: string },
): Promise<void> => {
  const { listOrganizationWebhookEndpoints: list, deleteOrganizationWebhookEndpoint: remove } = deps.payment;
  if (list === undefined || remove === undefined) return;
  try {
    const listed = await safeProvider(() => list(input));
    if (!listed.ok) {
      deps.logger.error(SWEEP_INCOMPLETE_MARKER);
      return;
    }
    const committed = await deps.organizationStripe.readMode(input.organizationId, input.mode);
    const now = Date.parse(deps.clock.nowIso());
    const orphans = listed.value.filter((endpoint) => endpoint.webhookEndpointId !== committed.endpoint?.endpointId
      && now - Date.parse(endpoint.createdAt) >= ORPHAN_SWEEP_GRACE_MS);
    let complete = true;
    for (const { webhookEndpointId } of orphans) {
      const removed = await safeProvider(() => remove({ ...input, webhookEndpointId }));
      if (!removed.ok || !removed.value.deleted) complete = false;
    }
    if (!complete) deps.logger.error(SWEEP_INCOMPLETE_MARKER);
  } catch {
    deps.logger.error(SWEEP_INCOMPLETE_MARKER);
  }
};

export const getOrganizationStripeStatus = async (
  octx: OrganizationCtx, input: { organizationId: string }, deps: Pick<OrganizationStripeDeps, 'organizationStripe'>,
): Promise<Result<{ modes: OrganizationStripeModeStatus[] }, AppError>> => {
  const access = authorizeOrganization(octx, input.organizationId, 'organization:secret:read');
  if (!access.ok) return access;
  const modes: OrganizationStripeModeStatus[] = [];
  for (const mode of ['live', 'test'] as const) modes.push(statusOf(mode, await deps.organizationStripe.readMode(access.value.organizationId, mode)));
  return ok({ modes });
};

export const configureOrganizationStripe = async (
  octx: OrganizationCtx, input: { organizationId: string } & OrganizationStripeConfigureInput, deps: OrganizationStripeDeps,
): Promise<Result<OrganizationStripeModeStatus, AppError>> => {
  const access = authorizeOrganization(octx, input.organizationId, 'organization:secret:write');
  if (!access.ok) return access;
  const parsed = organizationStripeConfigureInputSchema.safeParse({ mode: input.mode, restrictedKey: input.restrictedKey });
  if (!parsed.success || stripeModeFromKey(parsed.data.restrictedKey) !== parsed.data.mode) return err(validation('Invalid organization Stripe configuration'));
  const { mode, restrictedKey } = parsed.data;
  const { organizationId } = access.value;
  const { probeOrganizationStripePermissions: probe, configureOrganizationWebhook: register,
    checkOrganizationWebhookEndpoint: check, deleteOrganizationWebhookEndpoint: remove } = deps.payment;
  if (probe === undefined || register === undefined || check === undefined || remove === undefined) return err(providerFailure());
  const origin = new URL(deps.appBaseUrl).origin;
  const checks = await safeProvider(() => probe({ organizationId, restrictedKey, mode, origin }));
  if (!checks.ok) return checks;
  if (checks.value.length === 0 || checks.value.some((entry) => entry.status !== 'ok')) {
    return err(validation('The restricted key does not have the required permissions', { reason: 'stripe_permissions_missing' }));
  }
  const current = await deps.organizationStripe.readMode(organizationId, mode);
  let sameAccountProven = false;
  if (current.inherited) {
    if (current.endpoint !== null) {
      const webhookEndpointId = current.endpoint.endpointId;
      const proof = await safeProvider(() => check({ organizationId, restrictedKey, mode, webhookEndpointId }));
      if (!proof.ok) return proof;
      sameAccountProven = proof.value.accessible;
    }
    if (!sameAccountProven) return err(writeRefusal({ status: 'provider_account_mismatch' }));
  }
  const oldKey = current.endpoint !== null && current.key !== null ? deps.secretCrypto.decrypt(current.key) : null;
  const webhookUrl = `${origin}/api/webhooks/stripe-organization/${encodeURIComponent(organizationId)}${mode === 'test' ? '?mode=test' : ''}`;
  const registered = await safeProvider(() => register({ organizationId, mode, restrictedKey, webhookUrl }));
  if (!registered.ok) return registered;
  const cleanup = async (): Promise<Result<'committed' | 'removed', AppError>> => {
    try {
      const committed = await deps.organizationStripe.readMode(organizationId, mode);
      if (committed.endpoint?.endpointId === registered.value.webhookEndpointId) return ok('committed');
      const removed = await safeProvider(() => remove({ organizationId, mode, restrictedKey, webhookEndpointId: registered.value.webhookEndpointId }));
      if (removed.ok && removed.value.deleted) return ok('removed');
    } catch {
      deps.logger.error('[organization-stripe] cleanup-state-unavailable');
      return err(integrationUnavailable('Organization Stripe configuration cleanup could not be confirmed'));
    }
    deps.logger.error('[organization-stripe] cleanup-incomplete');
    return err(integrationUnavailable('Organization Stripe configuration cleanup is incomplete'));
  };
  let saved: Awaited<ReturnType<OrganizationStripeRepository['configure']>>;
  try {
    const audit = auditOf(octx, deps, 'stripe.credential_configured', { mode, keyPreview: mask(restrictedKey), rotated: current.endpoint !== null });
    saved = await deps.organizationStripe.configure(organizationId, {
      mode, actorUserId: octx.identity.userId, expectedEndpoint: current.endpoint, sameAccountProven,
      key: { id: deps.ids.nextId(), key: keyFor(mode), ...deps.secretCrypto.encrypt(restrictedKey), maskedPreview: mask(restrictedKey), updatedAt: audit.at },
      endpoint: {
        organizationId, mode, endpointId: registered.value.webhookEndpointId, ...deps.secretCrypto.encrypt(registered.value.webhookSecret),
        previousCiphertext: null, previousIv: null, previousAuthTag: null, previousExpiresAt: null,
        apiVersion: registered.value.apiVersion, updatedAt: audit.at, updatedByUserId: octx.identity.userId,
      },
      audit,
    });
  } catch {
    const cleaned = await cleanup();
    if (!cleaned.ok) return cleaned;
    if (cleaned.value !== 'committed') throw new Error('Organization Stripe configuration could not be saved');
    saved = { status: 'configured' };
  }
  if (saved.status !== 'configured') {
    const cleaned = await cleanup();
    return cleaned.ok ? err(writeRefusal(saved)) : cleaned;
  }
  const cleanupKey = oldKey?.ok && stripeModeFromKey(oldKey.value) === mode ? oldKey.value : restrictedKey;
  if (current.endpoint !== null) {
    const webhookEndpointId = current.endpoint.endpointId;
    const removed = await safeProvider(() => remove({ organizationId, mode, restrictedKey: cleanupKey, webhookEndpointId }));
    if (!removed.ok || !removed.value.deleted) deps.logger.error('[organization-stripe] old-endpoint-cleanup-incomplete');
  }
  await sweepOrphanedEndpoints(deps, { organizationId, mode, restrictedKey });
  return ok(statusOf(mode, await deps.organizationStripe.readMode(organizationId, mode)));
};

export const removeOrganizationStripeMode = async (
  octx: OrganizationCtx, input: { organizationId: string; mode: StripeMode }, deps: OrganizationStripeDeps,
): Promise<Result<{ removed: true }, AppError>> => {
  const access = authorizeOrganization(octx, input.organizationId, 'organization:secret:write');
  if (!access.ok) return access;
  const parsed = stripeModeSchema.safeParse(input.mode);
  if (!parsed.success) return err(validation('Invalid organization Stripe mode'));
  const mode = parsed.data;
  const { organizationId } = access.value;
  const removedKey: { value: string | null } = { value: null };
  const result = await deps.organizationStripe.remove(organizationId, {
    mode, actorUserId: octx.identity.userId,
    audit: auditOf(octx, deps, 'secret.deleted', { key: keyFor(mode), group: `payments_${mode}` }),
    removeEndpoint: async (state) => {
      const key = state.key === null ? null : deps.secretCrypto.decrypt(state.key);
      const restrictedKey = key?.ok && stripeModeFromKey(key.value) === mode ? key.value : null;
      removedKey.value = restrictedKey;
      if (state.endpoint === null) return ok(undefined);
      const remove = deps.payment.deleteOrganizationWebhookEndpoint;
      if (restrictedKey === null || remove === undefined) return err(providerFailure());
      const webhookEndpointId = state.endpoint.endpointId;
      const removed = await safeProvider(() => remove({ organizationId, mode, restrictedKey, webhookEndpointId }));
      return removed.ok && removed.value.deleted ? ok(undefined) : err(providerFailure());
    },
  });
  if (result.status === 'provider_failed') return err(providerFailure());
  if (result.status !== 'removed') return err(writeRefusal(result));
  const sweepKey = removedKey.value;
  if (sweepKey !== null) await sweepOrphanedEndpoints(deps, { organizationId, mode, restrictedKey: sweepKey });
  return ok({ removed: true });
};
