import {
  appError,
  CHECKOUT_IN_FLIGHT_WINDOW_MINUTES,
  err,
  forbidden,
  integrationUnavailable,
  notFound,
  ok,
  organizationWorkspacePaymentSourceInputSchema,
  organizationWorkspaceSelectionSchema,
  PAYMENT_CONFIG_GROUPS,
  stripeModeFromKey,
  stripeModeOfPaymentGroup,
  validation,
  workspacePaymentSourceInputSchema,
  type AppError,
  type OrganizationWorkspacePaymentSourceInput,
  type PaymentSourceChange,
  type PaymentSourceChoice,
  type PaymentSourceRefusalReason,
  type Result,
  type StripeMode,
  type WorkspacePaymentSourceInput,
  type WorkspacePaymentSources,
} from '#core/domain/index.js';

import { authorizeOrganization, authorizeTenant, organizationSuspendedError, requireDirectGrant } from '../authorize.js';
import type { Ctx, OrganizationCtx } from '../context.js';
import type { TenantUrlDeps } from '../tenant-url.js';
import type {
  Clock,
  IdGenerator,
  PaymentProvider,
  SecretCrypto,
  StoredSecretEnvelope,
  WorkspacePaymentModeSnapshot,
  WorkspacePaymentSnapshot,
  WorkspacePaymentSourceRefusal,
  WorkspacePaymentSourceRepository,
} from '../ports.js';
import { minutesBefore } from '../time.js';
import { workspaceStripeWebhookUrl } from './configure-stripe.js';
import { organizationStripeWebhookUrl } from './organization-stripe.js';

export interface WorkspacePaymentSourceDeps extends TenantUrlDeps {
  workspacePaymentSources: WorkspacePaymentSourceRepository;
  payment: Pick<PaymentProvider, 'checkWorkspaceWebhookEndpoint' | 'checkOrganizationWebhookEndpoint'>;
  secretCrypto: Pick<SecretCrypto, 'decrypt'>;
  clock: Clock;
  ids: IdGenerator;
}

const MESSAGES: Readonly<Record<PaymentSourceRefusalReason, string>> = {
  configuration_changed: 'The payment configuration changed; retry the operation',
  provider_account_mismatch: 'The organization and the workspace could not be confirmed as the same Stripe account',
  organization_payments_unconfigured: 'The organization payment configuration of this mode is not usable',
  workspace_payments_unconfigured: 'The workspace payment configuration of this mode is not usable',
  provider_objects_present: 'The workspace already holds Stripe objects of this mode',
  checkout_in_progress: `A checkout of this workspace was started in the last ${CHECKOUT_IN_FLIGHT_WINDOW_MINUTES} minutes and may still be in progress; retry later`,
};

const refusal = (reason: PaymentSourceRefusalReason): AppError => appError('conflict', MESSAGES[reason], { reason });
const proofUnavailable = (): AppError => integrationUnavailable('Stripe could not be reached to confirm the account');

const decrypted = (crypto: WorkspacePaymentSourceDeps['secretCrypto'], envelope: StoredSecretEnvelope | null): string | null => {
  if (envelope === null) return null;
  const value = crypto.decrypt(envelope);
  return value.ok ? value.value : null;
};

const keyOfMode = (crypto: WorkspacePaymentSourceDeps['secretCrypto'], envelope: StoredSecretEnvelope | null, mode: StripeMode): string | null => {
  const key = decrypted(crypto, envelope);
  return key !== null && stripeModeFromKey(key) === mode ? key : null;
};

const organizationReady = (crypto: WorkspacePaymentSourceDeps['secretCrypto'], state: WorkspacePaymentModeSnapshot, mode: StripeMode): boolean =>
  keyOfMode(crypto, state.evidence.organizationKey, mode) !== null
  && state.organizationEndpointReadable && decrypted(crypto, state.evidence.organizationEndpoint) !== null;

const workspaceReady = (crypto: WorkspacePaymentSourceDeps['secretCrypto'], state: WorkspacePaymentModeSnapshot, mode: StripeMode): boolean =>
  keyOfMode(crypto, state.evidence.workspaceKey, mode) !== null && decrypted(crypto, state.evidence.workspaceWebhookSecret) !== null;

type Proof = { status: 'proven' } | { status: 'refused'; error: AppError };

const proveSameAccount = async (
  deps: WorkspacePaymentSourceDeps,
  workspace: { tenantId: string; slug: string | null },
  mode: StripeMode,
  keys: { organization: string; workspace: string },
  webhookEndpointId: string,
): Promise<Proof> => {
  const check = deps.payment.checkWorkspaceWebhookEndpoint;
  if (check === undefined) return { status: 'refused', error: proofUnavailable() };
  const webhookUrl = workspaceStripeWebhookUrl(workspace.slug, workspace.tenantId, mode, deps);
  for (const restrictedKey of [keys.organization, keys.workspace]) {
    const answer = await check({ tenantId: workspace.tenantId, restrictedKey, mode, webhookEndpointId, webhookUrl });
    if (!answer.ok) return { status: 'refused', error: proofUnavailable() };
    if (!answer.value.accessible) return { status: 'refused', error: refusal('provider_account_mismatch') };
  }
  return { status: 'proven' };
};

const holdsOwnCredential = (evidence: WorkspacePaymentModeSnapshot['evidence']): boolean =>
  evidence.workspaceKey !== null || evidence.workspaceWebhookSecret !== null || evidence.workspaceEndpointId !== null;

const prepareProof = async (
  deps: WorkspacePaymentSourceDeps,
  workspace: { tenantId: string; slug: string | null; organizationId: string | null },
  mode: StripeMode,
  source: PaymentSourceChoice,
  state: WorkspacePaymentModeSnapshot,
): Promise<Result<boolean, AppError>> => {
  const { evidence } = state;
  const organizationKey = keyOfMode(deps.secretCrypto, evidence.organizationKey, mode);
  const workspaceKey = keyOfMode(deps.secretCrypto, evidence.workspaceKey, mode);
  const endpointId = decrypted(deps.secretCrypto, evidence.workspaceEndpointId);
  if (source === 'organization') {
    if (!organizationReady(deps.secretCrypto, state, mode) || organizationKey === null) return err(refusal('organization_payments_unconfigured'));
    const check = deps.payment.checkOrganizationWebhookEndpoint;
    if (check === undefined || workspace.organizationId === null || evidence.organizationEndpoint === null) {
      return err(refusal('organization_payments_unconfigured'));
    }
    const endpoint = await check({ organizationId: workspace.organizationId, restrictedKey: organizationKey, mode,
      webhookEndpointId: evidence.organizationEndpoint.endpointId,
      webhookUrl: organizationStripeWebhookUrl(deps.appBaseUrl, workspace.organizationId, mode) });
    if (!endpoint.ok) return err(proofUnavailable());
    if (!endpoint.value.accessible) return err(refusal('organization_payments_unconfigured'));
    if (!holdsOwnCredential(evidence)) return ok(false);
    if (workspaceKey === null || endpointId === null) return err(refusal('workspace_payments_unconfigured'));
  } else {
    const freshRefusal = await deps.workspacePaymentSources.freshSwitchRefusal(workspace.tenantId, mode,
      minutesBefore(deps.clock.nowIso(), CHECKOUT_IN_FLIGHT_WINDOW_MINUTES));
    if (freshRefusal === null) return ok(false);
    if (freshRefusal === 'checkout_in_progress') return err(refusal(freshRefusal));
    if (!workspaceReady(deps.secretCrypto, state, mode) || workspaceKey === null || endpointId === null) {
      return err(refusal('workspace_payments_unconfigured'));
    }
    if (organizationKey === null) return err(refusal('organization_payments_unconfigured'));
  }
  const proof = await proveSameAccount(deps, workspace, mode, { organization: organizationKey, workspace: workspaceKey }, endpointId);
  return proof.status === 'proven' ? ok(true) : err(proof.error);
};

const refusalError = (result: WorkspacePaymentSourceRefusal): AppError => {
  switch (result.status) {
    case 'configuration_changed': return refusal('configuration_changed');
    case 'provider_account_mismatch': return refusal('provider_account_mismatch');
    case 'provider_objects_present': return refusal('provider_objects_present');
    case 'checkout_in_progress': return refusal('checkout_in_progress');
    case 'not_in_organization': return notFound('Workspace not found in this organization');
    case 'organization_owner_required': return forbidden('Organization ownership is required');
    case 'workspace_owner_required': return forbidden('Switching a payment source back requires a direct owner grant in the workspace');
    case 'organization_suspended': return organizationSuspendedError();
  }
};

const changeSource = async (
  deps: WorkspacePaymentSourceDeps,
  tenantId: string,
  snapshot: WorkspacePaymentSnapshot,
  input: { mode: StripeMode; source: PaymentSourceChoice; actor: { side: 'organization' | 'workspace'; userId: string; email: string } },
): Promise<Result<PaymentSourceChange, AppError>> => {
  const state = snapshot.modes[input.mode];
  let sameAccountProven = false;
  if (state.source !== input.source) {
    const proof = await prepareProof(deps, { tenantId, slug: snapshot.workspaceSlug, organizationId: snapshot.organization?.id ?? null }, input.mode, input.source, state);
    if (!proof.ok) return proof;
    sameAccountProven = proof.value;
  }
  const at = deps.clock.nowIso();
  const actor = { actorUserId: input.actor.userId, actorEmail: input.actor.email };
  const result = await deps.workspacePaymentSources.change(tenantId, {
    organizationId: snapshot.organization?.id ?? null,
    mode: input.mode,
    source: input.source,
    expectedSource: state.source,
    actor: { side: input.actor.side, userId: input.actor.userId },
    expected: state.evidence,
    sameAccountProven,
    checkoutInFlightSince: minutesBefore(at, CHECKOUT_IN_FLIGHT_WINDOW_MINUTES),
    organizationAudit: { ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', actorKeyId: null, subjectTenantId: tenantId, subjectUserId: null },
    tenantAudit: { ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', subjectMemberId: null },
  });
  if (result.status === 'changed' || result.status === 'unchanged') return ok({ changed: result.status === 'changed' });
  return err(refusalError(result));
};

export const switchOrganizationWorkspacePaymentSource = async (
  octx: OrganizationCtx,
  input: { organizationId: string; tenantId: string } & OrganizationWorkspacePaymentSourceInput,
  deps: WorkspacePaymentSourceDeps,
): Promise<Result<PaymentSourceChange, AppError>> => {
  const access = authorizeOrganization(octx, input.organizationId, 'organization:config-source:write');
  if (!access.ok) return access;
  const selection = organizationWorkspaceSelectionSchema.safeParse({ tenantId: input.tenantId });
  const parsed = organizationWorkspacePaymentSourceInputSchema.safeParse({ group: input.group, source: input.source });
  if (!selection.success || !parsed.success) return err(validation('Invalid payment source change'));
  const { tenantId } = selection.data;
  const snapshot = await deps.workspacePaymentSources.readInOrganization(tenantId, access.value.organizationId);
  if (snapshot === null) return err(notFound('Workspace not found in this organization'));
  return changeSource(deps, tenantId, snapshot, {
    mode: stripeModeOfPaymentGroup(parsed.data.group), source: parsed.data.source,
    actor: { side: 'organization', userId: octx.identity.userId, email: octx.identity.email },
  });
};

export const restoreWorkspacePaymentSource = async (
  ctx: Ctx,
  input: WorkspacePaymentSourceInput,
  deps: WorkspacePaymentSourceDeps,
): Promise<Result<PaymentSourceChange, AppError>> => {
  const tenant = requireDirectGrant(ctx, authorizeTenant(ctx, 'tenant:config-source:write'),
    'Switching a payment source back requires a direct owner grant in the workspace');
  if (!tenant.ok) return tenant;
  const parsed = workspacePaymentSourceInputSchema.safeParse({ group: input.group, source: input.source });
  if (!parsed.success) return err(validation('Invalid payment source change'));
  const snapshot = await deps.workspacePaymentSources.read(tenant.value);
  return changeSource(deps, tenant.value, snapshot, {
    mode: stripeModeOfPaymentGroup(parsed.data.group), source: parsed.data.source,
    actor: { side: 'workspace', userId: ctx.identity.userId, email: ctx.identity.email },
  });
};

export const getWorkspacePaymentSources = async (
  ctx: Ctx,
  deps: Pick<WorkspacePaymentSourceDeps, 'workspacePaymentSources' | 'secretCrypto'>,
): Promise<Result<WorkspacePaymentSources, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:read');
  if (!tenant.ok) return tenant;
  const snapshot = await deps.workspacePaymentSources.read(tenant.value);
  return ok({
    organization: snapshot.organization === null ? null : { slug: snapshot.organization.slug, name: snapshot.organization.name },
    payments: PAYMENT_CONFIG_GROUPS.map((group) => {
      const mode = stripeModeOfPaymentGroup(group);
      const state = snapshot.modes[mode];
      const workspaceConfigured = workspaceReady(deps.secretCrypto, state, mode);
      return {
        group,
        source: state.source,
        workspaceConfigured,
        effectiveConfigured: state.source === 'organization' ? organizationReady(deps.secretCrypto, state, mode) : workspaceConfigured,
      };
    }),
  });
};
