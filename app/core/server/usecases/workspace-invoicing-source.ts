import {
  appError,
  defaultInvoiceSeries,
  err,
  forbidden,
  invoicingProviderConfigured,
  nipSchema,
  notFound,
  ok,
  organizationWorkspaceInvoicingSourceInputSchema,
  organizationWorkspaceSelectionSchema,
  validation,
  workspaceInvoicingSourceInputSchema,
  type AppError,
  type InvoicingSource,
  type InvoicingSourceChange,
  type InvoicingSourceRefusalReason,
  type OrganizationWorkspaceInvoicingSourceInput,
  type Result,
  type WorkspaceInvoicingSource,
  type WorkspaceInvoicingSourceInput,
} from '#core/domain/index.js';

import { authorizeOrganization, authorizeTenant, organizationSuspendedError, requireDirectGrant } from '../authorize.js';
import type { Ctx, OrganizationCtx } from '../context.js';
import type {
  Clock,
  IdGenerator,
  SecretCrypto,
  StoredSecretEnvelope,
  WorkspaceInvoicingEvidence,
  WorkspaceInvoicingSnapshot,
  WorkspaceInvoicingSourceRefusal,
  WorkspaceInvoicingSourceRepository,
} from '../ports.js';

export interface WorkspaceInvoicingSourceDeps {
  workspaceInvoicingSources: WorkspaceInvoicingSourceRepository;
  secretCrypto: Pick<SecretCrypto, 'decrypt'>;
  clock: Clock;
  ids: IdGenerator;
}

const MESSAGES: Readonly<Record<InvoicingSourceRefusalReason, string>> = {
  configuration_changed: 'The invoicing configuration changed; retry the operation',
  organization_invoicing_unconfigured: 'The organization invoicing configuration is not usable: set its invoice provider, the provider credentials and, for KSeF, its legal name and address',
  ksef_submission_in_progress: 'A KSeF submission of this workspace is still queued or running; retry when it has finished',
  ifirma_invoices_present: 'This workspace has iFirma invoices bound to the current iFirma account and cannot switch invoicing source',
  invoice_series_taken: 'This invoice series is already reserved by another workspace; choose another series',
  invoice_series_fixed: 'This workspace already holds an invoice series, which never changes',
};

const refusal = (reason: InvoicingSourceRefusalReason): AppError => appError('conflict', MESSAGES[reason], { reason });

const decrypted = (crypto: WorkspaceInvoicingSourceDeps['secretCrypto'], envelope: StoredSecretEnvelope | undefined): string | null => {
  if (envelope === undefined) return null;
  const value = crypto.decrypt(envelope);
  return value.ok ? value.value : null;
};

const organizationInvoicingReady = (
  crypto: WorkspaceInvoicingSourceDeps['secretCrypto'],
  evidence: WorkspaceInvoicingEvidence,
): boolean => {
  const settings = evidence.organizationSettings;
  if (settings === null) return false;
  const readable = (key: keyof WorkspaceInvoicingEvidence['organizationSecrets']) => decrypted(crypto, evidence.organizationSecrets[key]) !== null;
  if (!invoicingProviderConfigured(settings.invoicingProvider, readable)) return false;
  if (settings.invoicingProvider !== 'ksef') return true;
  const contextNip = decrypted(crypto, evidence.organizationSecrets['ksef.contextNip']);
  return settings.legalName !== null && settings.legalAddress !== null && contextNip !== null && nipSchema.safeParse(contextNip).success;
};

const refusalError = (result: WorkspaceInvoicingSourceRefusal): AppError => {
  switch (result.status) {
    case 'configuration_changed': return refusal('configuration_changed');
    case 'ksef_submission_in_progress': return refusal('ksef_submission_in_progress');
    case 'ifirma_invoices_present': return refusal('ifirma_invoices_present');
    case 'invoice_series_taken': return refusal('invoice_series_taken');
    case 'invoice_series_fixed': return refusal('invoice_series_fixed');
    case 'not_in_organization': return notFound('Workspace not found in this organization');
    case 'organization_owner_required': return forbidden('Organization ownership is required');
    case 'workspace_owner_required': return forbidden('Switching invoicing back requires a direct owner grant in the workspace');
    case 'organization_suspended': return organizationSuspendedError();
  }
};

const changeSource = async (
  deps: WorkspaceInvoicingSourceDeps,
  tenantId: string,
  snapshot: WorkspaceInvoicingSnapshot,
  input: { source: InvoicingSource; requestedSeries: string | null; actor: { side: 'organization' | 'workspace'; userId: string; email: string } },
): Promise<Result<InvoicingSourceChange, AppError>> => {
  if (input.source === 'organization' && snapshot.source !== 'organization' && !organizationInvoicingReady(deps.secretCrypto, snapshot.evidence)) {
    return err(refusal('organization_invoicing_unconfigured'));
  }
  const actor = { actorUserId: input.actor.userId, actorEmail: input.actor.email };
  const organizationEvent = (kind: 'config_source.changed' | 'invoicing.series_cutover') => ({
    ...actor, id: deps.ids.nextId(), kind, actorKeyId: null, subjectTenantId: tenantId, subjectUserId: null,
  });
  const result = await deps.workspaceInvoicingSources.change(tenantId, {
    organizationId: snapshot.organization?.id ?? null,
    source: input.source,
    expectedSource: snapshot.source,
    requestedSeries: input.requestedSeries,
    defaultSeries: defaultInvoiceSeries(snapshot.workspaceSlug ?? tenantId),
    at: deps.clock.nowIso(),
    actor: { side: input.actor.side, userId: input.actor.userId },
    expected: snapshot.evidence,
    organizationAudit: organizationEvent('config_source.changed'),
    cutoverAudit: organizationEvent('invoicing.series_cutover'),
    tenantAudit: { ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', subjectMemberId: null },
  });
  if (result.status === 'changed' || result.status === 'unchanged') {
    return ok({ changed: result.status === 'changed', source: result.source, series: result.series });
  }
  return err(refusalError(result));
};

export const switchOrganizationWorkspaceInvoicingSource = async (
  octx: OrganizationCtx,
  input: { organizationId: string; tenantId: string } & OrganizationWorkspaceInvoicingSourceInput,
  deps: WorkspaceInvoicingSourceDeps,
): Promise<Result<InvoicingSourceChange, AppError>> => {
  const access = authorizeOrganization(octx, input.organizationId, 'organization:config-source:write');
  if (!access.ok) return access;
  const selection = organizationWorkspaceSelectionSchema.safeParse({ tenantId: input.tenantId });
  const parsed = organizationWorkspaceInvoicingSourceInputSchema.safeParse({ source: input.source, series: input.series });
  if (!selection.success || !parsed.success) return err(validation('Invalid invoicing source change'));
  const { tenantId } = selection.data;
  const snapshot = await deps.workspaceInvoicingSources.readInOrganization(tenantId, access.value.organizationId);
  if (snapshot === null) return err(notFound('Workspace not found in this organization'));
  return changeSource(deps, tenantId, snapshot, {
    source: parsed.data.source,
    requestedSeries: parsed.data.series ?? null,
    actor: { side: 'organization', userId: octx.identity.userId, email: octx.identity.email },
  });
};

export const restoreWorkspaceInvoicingSource = async (
  ctx: Ctx,
  input: WorkspaceInvoicingSourceInput,
  deps: WorkspaceInvoicingSourceDeps,
): Promise<Result<InvoicingSourceChange, AppError>> => {
  const tenant = requireDirectGrant(ctx, authorizeTenant(ctx, 'tenant:config-source:write'),
    'Switching invoicing back requires a direct owner grant in the workspace');
  if (!tenant.ok) return tenant;
  const parsed = workspaceInvoicingSourceInputSchema.safeParse({ source: input.source });
  if (!parsed.success) return err(validation('Invalid invoicing source change'));
  const snapshot = await deps.workspaceInvoicingSources.read(tenant.value);
  return changeSource(deps, tenant.value, snapshot, {
    source: parsed.data.source,
    requestedSeries: null,
    actor: { side: 'workspace', userId: ctx.identity.userId, email: ctx.identity.email },
  });
};

export const getWorkspaceInvoicingSource = async (
  ctx: Ctx,
  deps: Pick<WorkspaceInvoicingSourceDeps, 'workspaceInvoicingSources' | 'secretCrypto'>,
): Promise<Result<WorkspaceInvoicingSource, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:read');
  if (!tenant.ok) return tenant;
  const snapshot = await deps.workspaceInvoicingSources.read(tenant.value);
  const stored = new Set(snapshot.workspace.secretKeys);
  const workspaceConfigured = invoicingProviderConfigured(snapshot.workspace.invoicingProvider, (key) => stored.has(key));
  return ok({
    organization: snapshot.organization === null ? null : { slug: snapshot.organization.slug, name: snapshot.organization.name },
    source: snapshot.source,
    series: snapshot.series,
    workspaceConfigured,
    effectiveConfigured: snapshot.source === 'organization'
      ? snapshot.organization?.status === 'active' && organizationInvoicingReady(deps.secretCrypto, snapshot.evidence)
      : workspaceConfigured,
  });
};
