import { describe, expect, it } from 'vitest';

import {
  ok,
  organizationShippingReady,
  SHIPPING_CONFIG_GROUP,
  type Identity,
  type OrganizationShippingState,
  type OrganizationWorkspaceShippingSourceInput,
  type ShipxSender,
  type WorkspaceShippingSourceInput,
} from '#core/domain/index.js';

import type { Ctx, OrganizationCtx } from '../context.js';
import type {
  WorkspaceShippingSourceChange,
  WorkspaceShippingSourceRefusal,
  WorkspaceShippingSourceRepository,
} from '../ports.js';
import {
  restoreWorkspaceShippingSource,
  switchOrganizationWorkspaceShippingSource,
  type WorkspaceShippingSourceDeps,
} from './workspace-shipping-source.js';

const at = '2026-12-18T12:00:00.000Z';

const sender: ShipxSender = {
  name: 'Holding Warehouse',
  company: 'Holding Logistics',
  email: 'shipping@example.test',
  phone: '600700800',
  street: 'Main',
  buildingNumber: '12',
  city: 'Warsaw',
  postCode: '00-001',
};

const octx = (
  role: 'owner' | 'admin' = 'owner',
  organizationStatus: 'active' | 'suspended' = 'active',
  organizationId = 'org-1',
): OrganizationCtx => ({
  identity: { userId: 'org-owner', email: 'org-owner@example.test', emailVerified: true },
  membership: { organizationId, role, organizationStatus },
});

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: 'workspace-owner',
  email: 'workspace-owner@example.test',
  name: 'Workspace Owner',
  emailVerified: true,
  image: null,
  tenantAccess: 'staff',
  tenantId: 'workspace-1',
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole: 'owner',
  staffGrantSource: 'direct',
  memberId: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: null,
  ...overrides,
});

const impersonation = {
  id: 'view-1',
  actorUserId: 'workspace-owner',
  actorEmail: 'workspace-owner@example.test',
  actorName: 'Workspace Owner',
  actorStaffRole: 'owner',
  subjectMemberId: 'member-1',
  subjectName: 'Member',
  expiresAt: at,
} as const;

const harness = (
  result: { status: 'changed' } | { status: 'unchanged' } | WorkspaceShippingSourceRefusal = { status: 'changed' },
) => {
  const calls: Array<{ tenantId: string; input: WorkspaceShippingSourceChange }> = [];
  let next = 0;
  const repository: WorkspaceShippingSourceRepository = {
    change: async (tenantId, input) => {
      calls.push({ tenantId, input });
      return result;
    },
  };
  const deps: WorkspaceShippingSourceDeps = {
    workspaceShippingSources: repository,
    clock: { nowIso: () => at },
    ids: { nextId: () => `id-${String(++next)}` },
  };
  return { deps, calls };
};

describe('organizationShippingReady', () => {
  const readyState: OrganizationShippingState = {
    status: 'active',
    shipxEnvironment: 'sandbox',
    shipxSender: sender,
    secrets: { 'shipx.sandbox.organizationId': '9001', 'shipx.sandbox.token': 'sandbox-token' },
  };

  it('requires an active organization, a valid sender and valid credentials for shipxEnvironment', () => {
    expect(organizationShippingReady(readyState)).toBe(true);
    expect(organizationShippingReady({
      ...readyState,
      shipxEnvironment: 'production',
      secrets: { 'shipx.production.organizationId': '9002', 'shipx.production.token': 'production-token' },
    })).toBe(true);
    expect(organizationShippingReady({ ...readyState, status: 'suspended' })).toBe(false);
    expect(organizationShippingReady({ ...readyState, shipxSender: null })).toBe(false);
    expect(organizationShippingReady({ ...readyState, shipxSender: { name: 'Incomplete' } })).toBe(false);
    expect(organizationShippingReady({ ...readyState, secrets: { 'shipx.sandbox.organizationId': '9001' } })).toBe(false);
    expect(organizationShippingReady({ ...readyState, secrets: { 'shipx.sandbox.token': 'sandbox-token' } })).toBe(false);
    expect(organizationShippingReady({
      ...readyState,
      secrets: { 'shipx.production.organizationId': '9002', 'shipx.production.token': 'production-token' },
    })).toBe(false);
    expect(organizationShippingReady({
      ...readyState,
      secrets: { 'shipx.organizationId': '9001', 'shipx.token': 'legacy-token' },
    })).toBe(false);
    expect(organizationShippingReady({
      ...readyState,
      secrets: { 'shipx.sandbox.organizationId': 'not-a-number', 'shipx.sandbox.token': 'sandbox-token' },
    })).toBe(false);
    expect(organizationShippingReady({
      ...readyState,
      secrets: { 'shipx.sandbox.organizationId': ' 9001 ', 'shipx.sandbox.token': 'sandbox-token' },
    })).toBe(false);
    expect(organizationShippingReady({
      ...readyState,
      secrets: { 'shipx.sandbox.organizationId': '1'.repeat(21), 'shipx.sandbox.token': 'sandbox-token' },
    })).toBe(false);
    expect(organizationShippingReady({
      ...readyState,
      secrets: { 'shipx.sandbox.organizationId': '9001', 'shipx.sandbox.token': '' },
    })).toBe(false);
    expect(organizationShippingReady({
      ...readyState,
      secrets: { 'shipx.sandbox.organizationId': '9001', 'shipx.sandbox.token': ' sandbox-token ' },
    })).toBe(false);
    expect(organizationShippingReady({
      ...readyState,
      secrets: { 'shipx.sandbox.organizationId': '9001', 'shipx.sandbox.token': 't'.repeat(4001) },
    })).toBe(false);
  });
});

describe('switchOrganizationWorkspaceShippingSource', () => {
  const input = (source: 'organization' | 'workspace' = 'organization'): { organizationId: string; tenantId: string } & OrganizationWorkspaceShippingSourceInput => ({
    organizationId: 'org-1',
    tenantId: 'workspace-1',
    group: SHIPPING_CONFIG_GROUP,
    source,
  });

  const refusals: ReadonlyArray<readonly [string, OrganizationCtx, string]> = [
    ['an organization admin', octx('admin'), 'forbidden'],
    ['an owner of another organization', octx('owner', 'active', 'org-2'), 'not_found'],
    ['an owner while the organization is suspended', octx('owner', 'suspended'), 'forbidden'],
    ['a non-member', { ...octx(), membership: null }, 'not_found'],
  ];

  it.each(refusals)('refuses %s before reaching the repository', async (_label, context, code) => {
    const h = harness();
    expect(await switchOrganizationWorkspaceShippingSource(context, input(), h.deps)).toMatchObject({ ok: false, error: { code } });
    expect(h.calls).toEqual([]);
  });

  it('switches the group and records config_source.changed audit inputs for both sides', async () => {
    const h = harness({ status: 'changed' });
    expect(await switchOrganizationWorkspaceShippingSource(octx(), input('organization'), h.deps)).toEqual(ok({ changed: true }));
    expect(h.calls).toEqual([{
      tenantId: 'workspace-1',
      input: {
        organizationId: 'org-1',
        source: 'organization',
        actor: { side: 'organization', userId: 'org-owner' },
        organizationAudit: {
          id: 'id-1',
          kind: 'config_source.changed',
          actorUserId: 'org-owner',
          actorEmail: 'org-owner@example.test',
          actorKeyId: null,
          subjectTenantId: 'workspace-1',
          subjectUserId: null,
          at,
        },
        tenantAudit: {
          id: 'id-2',
          kind: 'config_source.changed',
          actorUserId: 'org-owner',
          actorEmail: 'org-owner@example.test',
          subjectMemberId: null,
          at,
        },
      },
    }]);
  });

  it('returns changed=false when the requested source is already in force', async () => {
    const h = harness({ status: 'unchanged' });
    expect(await switchOrganizationWorkspaceShippingSource(octx(), input('workspace'), h.deps)).toEqual(ok({ changed: false }));
  });

  const repositoryRefusals: ReadonlyArray<readonly [WorkspaceShippingSourceRefusal, string, string | undefined]> = [
    [{ status: 'organization_shipping_unconfigured' }, 'conflict', 'organization_shipping_unconfigured'],
    [{ status: 'configuration_changed' }, 'conflict', 'configuration_changed'],
    [{ status: 'not_in_organization' }, 'not_found', undefined],
    [{ status: 'organization_owner_required' }, 'forbidden', undefined],
    [{ status: 'workspace_owner_required' }, 'forbidden', undefined],
    [{ status: 'organization_suspended' }, 'forbidden', undefined],
  ];

  it.each(repositoryRefusals)('maps repository refusal %o to %s', async (refusal, code, reason) => {
    const h = harness(refusal);
    const result = await switchOrganizationWorkspaceShippingSource(octx(), input(), h.deps);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code,
        ...(reason === undefined ? {} : { details: { reason } }),
      },
    });
  });

  it('rejects an empty tenantId before calling the repository', async () => {
    const h = harness();
    expect(await switchOrganizationWorkspaceShippingSource(octx(), { ...input(), tenantId: '   ' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.calls).toEqual([]);
  });
});

describe('restoreWorkspaceShippingSource', () => {
  const input: WorkspaceShippingSourceInput = { group: SHIPPING_CONFIG_GROUP, source: 'workspace' };

  const refused: ReadonlyArray<readonly [string, Ctx, string]> = [
    ['a workspace admin', { identity: identity({ staffRole: 'admin' }) }, 'forbidden'],
    ['a workspace member', { identity: identity({ staffRole: null, tenantAccess: 'member', memberId: 'member-1' }) }, 'forbidden'],
    ['an owner derived from the organization', { identity: identity({ staffGrantSource: 'organization' }) }, 'forbidden'],
    ['an unverified direct owner', { identity: identity({ emailVerified: false }) }, 'forbidden'],
    ['a shop management key', { identity: identity(), machineActor: { kind: 'shop_management_key', apiKeyId: 'key-1', mode: 'direct' } }, 'forbidden'],
    ['an impersonated view', { identity: identity({ staffRole: null, tenantAccess: 'member', memberId: 'member-1' }), impersonation }, 'impersonation_read_only'],
  ];

  it.each(refused)('refuses %s before calling the repository', async (_label, ctx, code) => {
    const h = harness();
    expect(await restoreWorkspaceShippingSource(ctx, input, h.deps)).toMatchObject({ ok: false, error: { code } });
    expect(h.calls).toEqual([]);
  });

  it('switches back to workspace for a direct verified owner with workspace-side audit metadata', async () => {
    const h = harness({ status: 'changed' });
    expect(await restoreWorkspaceShippingSource({ identity: identity() }, input, h.deps)).toEqual(ok({ changed: true }));
    expect(h.calls).toEqual([{
      tenantId: 'workspace-1',
      input: {
        organizationId: null,
        source: 'workspace',
        actor: { side: 'workspace', userId: 'workspace-owner' },
        organizationAudit: {
          id: 'id-1',
          kind: 'config_source.changed',
          actorUserId: 'workspace-owner',
          actorEmail: 'workspace-owner@example.test',
          actorKeyId: null,
          subjectTenantId: 'workspace-1',
          subjectUserId: null,
          at,
        },
        tenantAudit: {
          id: 'id-2',
          kind: 'config_source.changed',
          actorUserId: 'workspace-owner',
          actorEmail: 'workspace-owner@example.test',
          subjectMemberId: null,
          at,
        },
      },
    }]);
  });
});
