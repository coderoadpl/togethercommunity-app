import { describe, expect, it } from 'vitest';

import { ok, type Identity } from '#core/domain/index.js';

import type { Ctx, OrganizationCtx } from '../context.js';
import type {
  StoredSecretEnvelope,
  WorkspaceInvoicingSnapshot,
  WorkspaceInvoicingSourceChange,
  WorkspaceInvoicingSourceRefusal,
  WorkspaceInvoicingSourceRepository,
} from '../ports.js';
import {
  getWorkspaceInvoicingSource,
  restoreWorkspaceInvoicingSource,
  switchOrganizationWorkspaceInvoicingSource,
  type WorkspaceInvoicingSourceDeps,
} from './workspace-invoicing-source.js';

const at = '2026-12-18T12:00:00.000Z';
const sealed = (value: string): StoredSecretEnvelope => ({ ciphertext: `sealed:${value}`, iv: 'iv', authTag: 'tag' });
const secretCrypto: WorkspaceInvoicingSourceDeps['secretCrypto'] = {
  decrypt: (input) => input.ciphertext.startsWith('sealed:')
    ? ok(input.ciphertext.slice('sealed:'.length))
    : { ok: false, error: { code: 'internal', message: 'unreadable' } },
};

const readySettings = { legalName: 'Acme Holding', legalAddress: 'Holding Street 2, 00-002 Warsaw', invoicingProvider: 'ksef', ksefSubmissionMode: 'automatic' } as const;
const readyEvidence = (): WorkspaceInvoicingSnapshot['evidence'] => ({
  organizationSettings: readySettings,
  organizationSecrets: { 'ksef.token': sealed('ksef-token'), 'ksef.contextNip': sealed('5260250274') },
});

const harness = (snapshot: Partial<WorkspaceInvoicingSnapshot> = {}, refusal: WorkspaceInvoicingSourceRefusal | null = null) => {
  const events: string[] = [];
  const changes: WorkspaceInvoicingSourceChange[] = [];
  const state: WorkspaceInvoicingSnapshot = {
    workspaceSlug: 'acme',
    organization: { id: 'org-1', slug: 'holding', name: 'Holding', status: 'active' },
    source: 'workspace',
    series: null,
    workspace: { invoicingProvider: 'ifirma', secretKeys: ['ifirma.invoiceApiKey', 'ifirma.username'] },
    evidence: readyEvidence(),
    ...snapshot,
  };
  const repository: WorkspaceInvoicingSourceRepository = {
    read: async (tenantId) => { events.push(`read:${tenantId}`); return state; },
    readInOrganization: async (tenantId, organizationId) => {
      events.push(`read:${tenantId}:${organizationId}`);
      return state.organization?.id === organizationId ? state : null;
    },
    change: async (tenantId, input) => {
      events.push(`change:${tenantId}`);
      changes.push(input);
      if (refusal !== null) return refusal;
      const series = input.source === 'organization' ? state.series ?? input.requestedSeries ?? input.defaultSeries : state.series;
      return { status: state.source === input.source ? 'unchanged' : 'changed', source: input.source, series };
    },
  };
  let next = 0;
  const deps: WorkspaceInvoicingSourceDeps = {
    workspaceInvoicingSources: repository, secretCrypto, clock: { nowIso: () => at }, ids: { nextId: () => `id-${String(++next)}` },
  };
  return { deps, events, changes, state };
};

const octx = (role: 'owner' | 'admin' = 'owner', organizationStatus: 'active' | 'suspended' = 'active', organizationId = 'org-1'): OrganizationCtx => ({
  identity: { userId: 'org-owner', email: 'org-owner@example.test', emailVerified: true },
  membership: { organizationId, role, organizationStatus },
});
const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: 'workspace-owner', email: 'workspace-owner@example.test', name: 'Owner', emailVerified: true, image: null,
  tenantAccess: 'staff', tenantId: 'workspace-1', tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', staffGrantSource: 'direct',
  memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: null,
  ...overrides,
});
const switchInput = (source: 'organization' | 'workspace' = 'organization', series?: string) =>
  ({ organizationId: 'org-1', tenantId: 'workspace-1', source, ...(series === undefined ? {} : { series }) });

describe('organization-side invoicing source switch', () => {
  const organizationRefusals: Array<[string, OrganizationCtx, string]> = [
    ['an admin', octx('admin'), 'forbidden'],
    ['an owner of another organization', octx('owner', 'active', 'org-2'), 'not_found'],
    ['an owner while the organization is suspended', octx('owner', 'suspended'), 'forbidden'],
    ['a non-member', { ...octx(), membership: null }, 'not_found'],
  ];
  it.each(organizationRefusals)('refuses %s before any read', async (_name, context, code) => {
    const h = harness();
    expect(await switchOrganizationWorkspaceInvoicingSource(context, switchInput(), h.deps)).toMatchObject({ ok: false, error: { code } });
    expect(h.events).toEqual([]);
  });

  it('answers not found for a workspace outside the organization', async () => {
    const h = harness({ organization: null });
    expect(await switchOrganizationWorkspaceInvoicingSource(octx(), switchInput(), h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.events).toEqual(['read:workspace-1:org-1']);
  });

  it('switches with the slug series, the evidence it read and both audit events', async () => {
    const h = harness();
    expect(await switchOrganizationWorkspaceInvoicingSource(octx(), switchInput(), h.deps))
      .toEqual(ok({ changed: true, source: 'organization', series: 'ACME' }));
    expect(h.events).toEqual(['read:workspace-1:org-1', 'change:workspace-1']);
    expect(h.changes[0]).toMatchObject({
      organizationId: 'org-1', source: 'organization', expectedSource: 'workspace', requestedSeries: null, defaultSeries: 'ACME', at,
      actor: { side: 'organization', userId: 'org-owner' }, expected: h.state.evidence,
      organizationAudit: { kind: 'config_source.changed', subjectTenantId: 'workspace-1', actorKeyId: null },
      cutoverAudit: { kind: 'invoicing.series_cutover', subjectTenantId: 'workspace-1', actorKeyId: null },
      tenantAudit: { kind: 'config_source.changed', actorUserId: 'org-owner' },
    });
  });

  it('passes a requested series upper-cased and refuses a malformed one before reading', async () => {
    const h = harness();
    expect(await switchOrganizationWorkspaceInvoicingSource(octx(), switchInput('organization', 'north1'), h.deps))
      .toEqual(ok({ changed: true, source: 'organization', series: 'NORTH1' }));
    expect(h.changes[0]?.requestedSeries).toBe('NORTH1');
    const malformed = harness();
    expect(await switchOrganizationWorkspaceInvoicingSource(octx(), switchInput('organization', 'FV/1'), malformed.deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(malformed.events).toEqual([]);
  });

  const unconfigured: Array<[string, WorkspaceInvoicingSnapshot['evidence']]> = [
    ['no organization settings', { ...readyEvidence(), organizationSettings: null }],
    ['no provider', { ...readyEvidence(), organizationSettings: { ...readySettings, invoicingProvider: null } }],
    ['no legal name for KSeF', { ...readyEvidence(), organizationSettings: { ...readySettings, legalName: null } }],
    ['no KSeF token', { ...readyEvidence(), organizationSecrets: { 'ksef.contextNip': sealed('5260250274') } }],
    ['an invalid context NIP', { ...readyEvidence(), organizationSecrets: { 'ksef.token': sealed('t'), 'ksef.contextNip': sealed('1234567890') } }],
    ['an unreadable secret', { ...readyEvidence(), organizationSecrets: { 'ksef.token': { ciphertext: 'broken', iv: 'iv', authTag: 'tag' }, 'ksef.contextNip': sealed('5260250274') } }],
    ['iFirma without the username', {
      organizationSettings: { legalName: null, legalAddress: null, invoicingProvider: 'ifirma', ksefSubmissionMode: 'automatic' },
      organizationSecrets: { 'ifirma.invoiceApiKey': sealed('key') },
    }],
  ];
  it.each(unconfigured)('refuses an organization with %s without writing', async (_name, evidence) => {
    const h = harness({ evidence });
    expect(await switchOrganizationWorkspaceInvoicingSource(octx(), switchInput(), h.deps)).toMatchObject({
      ok: false, error: { code: 'conflict', details: { reason: 'organization_invoicing_unconfigured' } },
    });
    expect(h.events).toEqual(['read:workspace-1:org-1']);
  });

  it('accepts an iFirma organization without legal details', async () => {
    const h = harness({ evidence: {
      organizationSettings: { legalName: null, legalAddress: null, invoicingProvider: 'ifirma', ksefSubmissionMode: 'automatic' },
      organizationSecrets: { 'ifirma.invoiceApiKey': sealed('key'), 'ifirma.username': sealed('user') },
    } });
    expect(await switchOrganizationWorkspaceInvoicingSource(octx(), switchInput(), h.deps)).toMatchObject({ ok: true });
  });

  it('confirms a source already in force without checking the organization again', async () => {
    const h = harness({ source: 'organization', series: 'ACME', evidence: { organizationSettings: null, organizationSecrets: {} } });
    expect(await switchOrganizationWorkspaceInvoicingSource(octx(), switchInput(), h.deps))
      .toEqual(ok({ changed: false, source: 'organization', series: 'ACME' }));
  });

  it('switches back to workspace invoicing while keeping the reserved series without an organization readiness check', async () => {
    const h = harness({ source: 'organization', series: 'ACME', evidence: { organizationSettings: null, organizationSecrets: {} } });
    expect(await switchOrganizationWorkspaceInvoicingSource(octx(), switchInput('workspace'), h.deps))
      .toEqual(ok({ changed: true, source: 'workspace', series: 'ACME' }));
    expect(h.changes[0]).toMatchObject({ source: 'workspace', expectedSource: 'organization' });
  });

  const refusals: Array<[WorkspaceInvoicingSourceRefusal, { code: string; details?: { reason: string } }]> = [
    [{ status: 'configuration_changed' }, { code: 'conflict', details: { reason: 'configuration_changed' } }],
    [{ status: 'ksef_submission_in_progress' }, { code: 'conflict', details: { reason: 'ksef_submission_in_progress' } }],
    [{ status: 'ifirma_invoices_present' }, { code: 'conflict', details: { reason: 'ifirma_invoices_present' } }],
    [{ status: 'invoice_series_taken' }, { code: 'conflict', details: { reason: 'invoice_series_taken' } }],
    [{ status: 'invoice_series_fixed' }, { code: 'conflict', details: { reason: 'invoice_series_fixed' } }],
    [{ status: 'not_in_organization' }, { code: 'not_found' }],
    [{ status: 'organization_owner_required' }, { code: 'forbidden' }],
    [{ status: 'workspace_owner_required' }, { code: 'forbidden' }],
    [{ status: 'organization_suspended' }, { code: 'forbidden' }],
  ];
  it.each(refusals)('maps the transaction refusal %o', async (result, error) => {
    const h = harness({}, result);
    expect(await switchOrganizationWorkspaceInvoicingSource(octx(), switchInput(), h.deps)).toMatchObject({ ok: false, error });
  });
});

describe('workspace-side invoicing restore', () => {
  const ctx = (overrides: Partial<Identity> = {}): Ctx => ({ identity: identity(overrides) });

  it('lets a direct owner switch back to the workspace while keeping the reserved series', async () => {
    const h = harness({ source: 'organization', series: 'ACME' });
    expect(await restoreWorkspaceInvoicingSource(ctx(), { source: 'workspace' }, h.deps))
      .toEqual(ok({ changed: true, source: 'workspace', series: 'ACME' }));
    expect(h.changes[0]).toMatchObject({ actor: { side: 'workspace', userId: 'workspace-owner' }, requestedSeries: null });
  });

  it.each([
    ['an organization-derived owner', { staffGrantSource: 'organization' as const }],
    ['an admin', { staffRole: 'admin' as const }],
  ])('refuses %s before reading', async (_name, overrides) => {
    const h = harness({ source: 'organization', series: 'ACME' });
    expect(await restoreWorkspaceInvoicingSource(ctx(overrides), { source: 'workspace' }, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.events).toEqual([]);
  });
});

describe('invoicing source read', () => {
  const ctx = (): Ctx => ({ identity: identity({ staffRole: 'admin' }) });

  it('answers the workspace configuration and keeps reporting a reserved series while the workspace source is in force', async () => {
    const h = harness({ series: 'ACME' });
    expect(await getWorkspaceInvoicingSource(ctx(), h.deps)).toEqual(ok({
      organization: { slug: 'holding', name: 'Holding' }, source: 'workspace', series: 'ACME', workspaceConfigured: true, effectiveConfigured: true,
    }));
  });

  it('answers the organization readiness and the series in force while inherited', async () => {
    const h = harness({ source: 'organization', series: 'ACME', workspace: { invoicingProvider: null, secretKeys: [] } });
    expect(await getWorkspaceInvoicingSource(ctx(), h.deps)).toEqual(ok({
      organization: { slug: 'holding', name: 'Holding' }, source: 'organization', series: 'ACME', workspaceConfigured: false, effectiveConfigured: true,
    }));
  });

  it('reports inherited invoicing as not configured when the organization is suspended', async () => {
    const h = harness({
      organization: { id: 'org-1', slug: 'holding', name: 'Holding', status: 'suspended' },
      source: 'organization',
      series: 'ACME',
      workspace: { invoicingProvider: 'ksef', secretKeys: ['ksef.token', 'ksef.contextNip'] },
    });
    expect(await getWorkspaceInvoicingSource(ctx(), h.deps)).toEqual(ok({
      organization: { slug: 'holding', name: 'Holding' }, source: 'organization', series: 'ACME', workspaceConfigured: true, effectiveConfigured: false,
    }));
  });
});
