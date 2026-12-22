import {
  appError,
  EMAIL_TRANSPORT_KEYS,
  emailTransportSesCredentials,
  err,
  forbidden,
  isValidSenderFromName,
  notFound,
  ok,
  organizationEmailTransportUsable,
  organizationWorkspaceEmailSourceInputSchema,
  organizationWorkspaceSelectionSchema,
  validation,
  workspaceEmailSourceInputSchema,
  type AppError,
  type EmailSourceChange,
  type EmailSourceRefusalReason,
  type EmailTransportBundle,
  type EmailTransportKey,
  type EmailTransportSource,
  type OrganizationWorkspaceEmailSourceInput,
  type Result,
  type WorkspaceEmailSource,
  type WorkspaceEmailSourceInput,
} from '#core/domain/index.js';

import { authorizeOrganization, authorizeTenant, organizationSuspendedError, requireDirectGrant } from '../authorize.js';
import type { Ctx, OrganizationCtx } from '../context.js';
import type {
  Clock,
  EffectiveEmailTransport,
  IdGenerator,
  MarketingSesCredentialResolver,
  SecretCrypto,
  SesOnboardingControlPlane,
  TenantSesSettingsRepository,
  WorkspaceEmailSourceRefusal,
  WorkspaceEmailSourceRepository,
  WorkspaceEmailSourceSnapshot,
} from '../ports.js';
import { refreshTenantSesIdentityStatus } from './marketing-ses-onboarding.js';

export interface WorkspaceEmailSourceDeps {
  workspaceEmailSources: WorkspaceEmailSourceRepository;
  emailTransport: EffectiveEmailTransport;
  secretCrypto: Pick<SecretCrypto, 'decrypt'>;
  clock: Clock;
  ids: IdGenerator;
  sesIdentity?: {
    settings: TenantSesSettingsRepository;
    credentials: MarketingSesCredentialResolver;
    controlPlane: Pick<SesOnboardingControlPlane, 'readIdentity'>;
  };
}

const MESSAGES: Readonly<Record<EmailSourceRefusalReason, string>> = {
  configuration_changed: 'The e-mail configuration changed; retry the operation',
  email_delivery_in_progress: 'A marketing e-mail delivery for this workspace is still running or queued; wait for it to finish before switching the e-mail source',
  organization_email_unconfigured: 'The organization has no e-mail transport this workspace can use',
  sender_settings_required: 'Save the workspace sender name and address before taking e-mail from the organization',
};

const refusal = (reason: EmailSourceRefusalReason): AppError => appError('conflict', MESSAGES[reason], { reason });

const organizationBundle = (deps: Pick<WorkspaceEmailSourceDeps, 'secretCrypto'>, snapshot: WorkspaceEmailSourceSnapshot): EmailTransportBundle => {
  const secrets: Partial<Record<EmailTransportKey, Result<string, AppError>>> = {};
  for (const key of EMAIL_TRANSPORT_KEYS) {
    const envelope = snapshot.organizationSecrets[key];
    if (envelope !== undefined) secrets[key] = deps.secretCrypto.decrypt(envelope);
  }
  return {
    source: 'organization',
    settings: snapshot.settings,
    secrets,
    claimedSenderIdentities: snapshot.claimedSenderIdentities,
    verifiedWorkspaceDomains: snapshot.verifiedWorkspaceDomains,
  };
};

const organizationSourceUsable = (deps: Pick<WorkspaceEmailSourceDeps, 'secretCrypto'>, snapshot: WorkspaceEmailSourceSnapshot): Result<void, AppError> => {
  if (snapshot.organization === null) return err(notFound('Workspace not found in this organization'));
  if (snapshot.organization.suspended) return err(organizationSuspendedError());
  const settings = snapshot.settings;
  if (settings === null || !isValidSenderFromName(settings.fromName) || settings.fromAddress.trim() === '') return err(refusal('sender_settings_required'));
  if (!organizationEmailTransportUsable(organizationBundle(deps, snapshot))) return err(refusal('organization_email_unconfigured'));
  return ok(undefined);
};

const refusalError = (result: WorkspaceEmailSourceRefusal): AppError => {
  switch (result.status) {
    case 'configuration_changed': return refusal('configuration_changed');
    case 'email_delivery_in_progress': return refusal('email_delivery_in_progress');
    case 'not_in_organization': return notFound('Workspace not found in this organization');
    case 'organization_owner_required': return forbidden('Organization ownership is required');
    case 'workspace_owner_required': return forbidden('Switching the e-mail source back requires a direct owner grant in the workspace');
    case 'organization_suspended': return organizationSuspendedError();
  }
};

const recheckSesIdentity = async (deps: WorkspaceEmailSourceDeps, tenantId: string): Promise<void> => {
  const sesIdentity = deps.sesIdentity;
  if (sesIdentity === undefined) return;
  const bundle = await deps.emailTransport.read(tenantId);
  if (bundle.settings === null || bundle.settings.identity.trim() === '' || !emailTransportSesCredentials(bundle).ok) return;
  await refreshTenantSesIdentityStatus(
    tenantId,
    bundle.settings,
    { ...sesIdentity, emailTransport: deps.emailTransport, clock: deps.clock },
    bundle,
  );
};

const changeSource = async (
  deps: WorkspaceEmailSourceDeps,
  tenantId: string,
  snapshot: WorkspaceEmailSourceSnapshot,
  input: { source: EmailTransportSource; actor: { side: 'organization' | 'workspace'; userId: string; email: string } },
): Promise<Result<EmailSourceChange, AppError>> => {
  if (snapshot.source !== input.source && input.source === 'organization') {
    const usable = organizationSourceUsable(deps, snapshot);
    if (!usable.ok) return usable;
  }
  const at = deps.clock.nowIso();
  const actor = { actorUserId: input.actor.userId, actorEmail: input.actor.email };
  const settings = snapshot.settings;
  const result = await deps.workspaceEmailSources.change(tenantId, {
    organizationId: snapshot.organization?.id ?? null,
    source: input.source,
    expectedSource: snapshot.source,
    actor: { side: input.actor.side, userId: input.actor.userId },
    expectedOrganizationSecrets: snapshot.organizationSecrets,
    expectedSender: settings === null ? null : { fromName: settings.fromName, fromAddress: settings.fromAddress, identity: settings.identity },
    organizationAudit: { ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', actorKeyId: null, subjectTenantId: tenantId, subjectUserId: null, at },
    tenantAudit: { ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', subjectMemberId: null, at },
  });
  if (result.status !== 'changed' && result.status !== 'unchanged') return err(refusalError(result));
  if (result.status === 'changed') await recheckSesIdentity(deps, tenantId);
  return ok({ changed: result.status === 'changed', transport: await deps.emailTransport.status(tenantId) });
};

export const switchOrganizationWorkspaceEmailSource = async (
  octx: OrganizationCtx,
  input: { organizationId: string; tenantId: string } & OrganizationWorkspaceEmailSourceInput,
  deps: WorkspaceEmailSourceDeps,
): Promise<Result<EmailSourceChange, AppError>> => {
  const access = authorizeOrganization(octx, input.organizationId, 'organization:config-source:write');
  if (!access.ok) return access;
  const selection = organizationWorkspaceSelectionSchema.safeParse({ tenantId: input.tenantId });
  const parsed = organizationWorkspaceEmailSourceInputSchema.safeParse({ source: input.source });
  if (!selection.success || !parsed.success) return err(validation('Invalid e-mail source change'));
  const { tenantId } = selection.data;
  const snapshot = await deps.workspaceEmailSources.readInOrganization(tenantId, access.value.organizationId);
  if (snapshot === null) return err(notFound('Workspace not found in this organization'));
  return changeSource(deps, tenantId, snapshot, {
    source: parsed.data.source,
    actor: { side: 'organization', userId: octx.identity.userId, email: octx.identity.email },
  });
};

export const restoreWorkspaceEmailSource = async (
  ctx: Ctx,
  input: WorkspaceEmailSourceInput,
  deps: WorkspaceEmailSourceDeps,
): Promise<Result<EmailSourceChange, AppError>> => {
  const tenant = requireDirectGrant(ctx, authorizeTenant(ctx, 'tenant:config-source:write'),
    'Switching the e-mail source back requires a direct owner grant in the workspace');
  if (!tenant.ok) return tenant;
  const parsed = workspaceEmailSourceInputSchema.safeParse({ source: input.source });
  if (!parsed.success) return err(validation('Invalid e-mail source change'));
  const snapshot = await deps.workspaceEmailSources.read(tenant.value);
  return changeSource(deps, tenant.value, snapshot, {
    source: parsed.data.source,
    actor: { side: 'workspace', userId: ctx.identity.userId, email: ctx.identity.email },
  });
};

export const getWorkspaceEmailSource = async (
  ctx: Ctx,
  deps: Pick<WorkspaceEmailSourceDeps, 'workspaceEmailSources' | 'emailTransport'>,
): Promise<Result<WorkspaceEmailSource, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:read');
  if (!tenant.ok) return tenant;
  const [snapshot, transport] = await Promise.all([
    deps.workspaceEmailSources.read(tenant.value),
    deps.emailTransport.status(tenant.value),
  ]);
  return ok({
    organization: snapshot.organization === null ? null : { slug: snapshot.organization.slug, name: snapshot.organization.name },
    transport,
  });
};
