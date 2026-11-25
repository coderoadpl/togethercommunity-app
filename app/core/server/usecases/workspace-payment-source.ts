import {
  appError,
  err,
  forbidden,
  integrationUnavailable,
  notFound,
  ok,
  organizationWorkspacePaymentSourceInputSchema,
  organizationWorkspaceSelectionSchema,
  PAYMENT_CONFIG_GROUPS,
  paymentGroupOfStripeMode,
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

export interface WorkspacePaymentSourceDeps {
  workspacePaymentSources: WorkspacePaymentSourceRepository;
  payment: Pick<PaymentProvider, 'checkWorkspaceWebhookEndpoint'>;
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
  tenantId: string,
  mode: StripeMode,
  keys: { organization: string; workspace: string },
  webhookEndpointId: string,
): Promise<Proof> => {
  const check = deps.payment.checkWorkspaceWebhookEndpoint;
  if (check === undefined) return { status: 'refused', error: proofUnavailable() };
  for (const restrictedKey of [keys.organization, keys.workspace]) {
    let answer: Awaited<ReturnType<typeof check>>;
    try {
      answer = await check({ tenantId, restrictedKey, mode, webhookEndpointId });
    } catch {
      return { status: 'refused', error: proofUnavailable() };
    }
    if (!answer.ok) return { status: 'refused', error: proofUnavailable() };
    if (!answer.value.accessible) return { status: 'refused', error: refusal('provider_account_mismatch') };
  }
  return { status: 'proven' };
};

const prepareProof = async (
  deps: WorkspacePaymentSourceDeps,
  tenantId: string,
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
    if (evidence.workspaceKey === null) return ok(false);
    if (workspaceKey === null || endpointId === null) return err(refusal('workspace_payments_unconfigured'));
  } else {
    if (!workspaceReady(deps.secretCrypto, state, mode) || workspaceKey === null || endpointId === null) {
      return err(refusal('workspace_payments_unconfigured'));
    }
    if (organizationKey === null) return err(refusal('organization_payments_unconfigured'));
  }
  const proof = await proveSameAccount(deps, tenantId, mode, { organization: organizationKey, workspace: workspaceKey }, endpointId);
  return proof.status === 'proven' ? ok(true) : err(proof.error);
};

const refusalError = (result: WorkspacePaymentSourceRefusal): AppError => {
  switch (result.status) {
    case 'configuration_changed': return refusal('configuration_changed');
    case 'provider_account_mismatch': return refusal('provider_account_mismatch');
    case 'provider_objects_present': return refusal('provider_objects_present');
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
    const proof = await prepareProof(deps, tenantId, input.mode, input.source, state);
    if (!proof.ok) return proof;
    sameAccountProven = proof.value;
  }
  const group = paymentGroupOfStripeMode(input.mode);
  const at = deps.clock.nowIso();
  const actor = { actorUserId: input.actor.userId, actorEmail: input.actor.email };
  const result = await deps.workspacePaymentSources.change(tenantId, {
    organizationId: snapshot.organization?.id ?? null,
    mode: input.mode,
    source: input.source,
    actor: { side: input.actor.side, userId: input.actor.userId },
    expected: state.evidence,
    sameAccountProven,
    organizationAudit: {
      ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', actorKeyId: null, subjectTenantId: tenantId, subjectUserId: null,
      data: { group, from: state.source, to: input.source, sameAccountProof: sameAccountProven }, at,
    },
    tenantAudit: { ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', subjectMemberId: null, reason: `${group}:${state.source}->${input.source}`, at },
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
  const snapshot = await deps.workspacePaymentSources.read(tenantId);
  if (snapshot.organization?.id !== access.value.organizationId) return err(notFound('Workspace not found in this organization'));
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
