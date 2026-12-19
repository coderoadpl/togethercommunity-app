import { describe, expect, it } from 'vitest';

import { err, internal, ok, type Identity, type StripeMode } from '#core/domain/index.js';

import type { Ctx, OrganizationCtx } from '../context.js';
import type {
  PaymentProvider,
  StoredSecretEnvelope,
  WorkspacePaymentModeSnapshot,
  WorkspacePaymentSnapshot,
  WorkspacePaymentSourceChange,
  WorkspacePaymentSourceRepository,
} from '../ports.js';
import {
  getWorkspacePaymentSources,
  restoreWorkspacePaymentSource,
  switchOrganizationWorkspacePaymentSource,
  type WorkspacePaymentSourceDeps,
} from './workspace-payment-source.js';

const at = '2026-11-25T12:00:00.000Z';
const liveWebhookUrl = 'https://workspace.example.test/api/webhooks/stripe/workspace-1';
const testWebhookUrl = `${liveWebhookUrl}?mode=test`;
const sealed = (value: string): StoredSecretEnvelope => ({ ciphertext: `sealed:${value}`, iv: 'iv', authTag: 'tag' });
const secretCrypto: WorkspacePaymentSourceDeps['secretCrypto'] = {
  decrypt: (input) => input.ciphertext.startsWith('sealed:')
    ? ok(input.ciphertext.slice('sealed:'.length))
    : { ok: false, error: { code: 'internal', message: 'unreadable' } },
};

const mode = (overrides: Partial<WorkspacePaymentModeSnapshot['evidence']> = {}, source: 'organization' | 'workspace' = 'workspace', value: StripeMode = 'live'): WorkspacePaymentModeSnapshot => ({
  source,
  organizationEndpointReadable: true,
  evidence: {
    organizationKey: sealed(`rk_${value}_organization_private`),
    organizationEndpoint: { endpointId: 'we_organization_private', ...sealed('whsec_organization_private') },
    workspaceKey: null, workspaceWebhookSecret: null, workspaceEndpointId: null,
    ...overrides,
  },
});
const ownConfiguration = (value: StripeMode = 'live') => ({
  workspaceKey: sealed(`rk_${value}_workspace_private`),
  workspaceWebhookSecret: sealed('whsec_workspace_private'),
  workspaceEndpointId: sealed('we_workspace_private'),
});

const harness = (snapshot: Partial<WorkspacePaymentSnapshot> = {}, freshRefusal: 'provider_objects_present' | 'checkout_in_progress' | null = null) => {
  const events: string[] = [];
  const changes: WorkspacePaymentSourceChange[] = [];
  const proofs: Array<Parameters<NonNullable<PaymentProvider['checkWorkspaceWebhookEndpoint']>>[0]> = [];
  const state: WorkspacePaymentSnapshot = {
    workspaceSlug: 'workspace',
    organization: { id: 'org-1', slug: 'holding', name: 'Holding' },
    modes: { live: mode(), test: mode({}, 'workspace', 'test') },
    ...snapshot,
  };
  const repository: WorkspacePaymentSourceRepository = {
    freshSwitchRefusal: async () => freshRefusal,
    read: async (tenantId) => { events.push(`read:${tenantId}`); return state; },
    readInOrganization: async (tenantId, organizationId) => {
      events.push(`read:${tenantId}:${organizationId}`);
      return state.organization?.id === organizationId ? state : null;
    },
    change: async (tenantId, input) => {
      events.push(`change:${tenantId}`);
      changes.push(input);
      return { status: state.modes[input.mode].source === input.source ? 'unchanged' : 'changed' };
    },
  };
  const payment: Pick<PaymentProvider, 'checkWorkspaceWebhookEndpoint' | 'checkOrganizationWebhookEndpoint'> = {
    checkOrganizationWebhookEndpoint: async () => ok({ accessible: true }),
    checkWorkspaceWebhookEndpoint: async (input) => { events.push(`proof:${input.restrictedKey}`); proofs.push(input); return ok({ accessible: true }); },
  };
  let next = 0;
  const deps: WorkspacePaymentSourceDeps = {
    workspacePaymentSources: repository, payment, secretCrypto, clock: { nowIso: () => at }, ids: { nextId: () => `id-${++next}` },
    appBaseUrl: 'https://app.example.test', baseDomain: 'example.test', singleTenantMode: false,
  };
  return { deps, events, changes, proofs, state };
};

const octx = (role: 'owner' | 'admin' = 'owner', organizationStatus: 'active' | 'suspended' = 'active', organizationId = 'org-1'): OrganizationCtx => ({
  identity: { userId: 'org-owner', email: 'org-owner@example.test', emailVerified: true },
  membership: { organizationId, role, organizationStatus },
});
const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: 'workspace-owner', email: 'workspace-owner@example.test', name: 'Owner', emailVerified: true, image: null,
  tenantAccess: 'staff', tenantId: 'workspace-1', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner', staffGrantSource: 'direct',
  memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: null,
  ...overrides,
});
const impersonation = {
  id: 'view-1', actorUserId: 'workspace-owner', actorEmail: 'workspace-owner@example.test', actorName: 'Owner',
  actorStaffRole: 'owner', subjectMemberId: 'member-1', subjectName: 'Member', expiresAt: at,
} as const;
const switchInput = (source: 'organization' | 'workspace' = 'organization', group: 'payments_live' | 'payments_test' = 'payments_live') =>
  ({ organizationId: 'org-1', tenantId: 'workspace-1', group, source });

describe('organization-side payment source switch', () => {
  const organizationRefusals: Array<[string, OrganizationCtx, string]> = [
    ['an admin', octx('admin'), 'forbidden'],
    ['an owner of another organization', octx('owner', 'active', 'org-2'), 'not_found'],
    ['an owner while the organization is suspended', octx('owner', 'suspended'), 'forbidden'],
    ['a non-member', { ...octx(), membership: null }, 'not_found'],
  ];
  it.each(organizationRefusals)('refuses %s before any read or provider call', async (_name, context, code) => {
    const h = harness();
    expect(await switchOrganizationWorkspacePaymentSource(context, switchInput(), h.deps)).toMatchObject({ ok: false, error: { code } });
    expect(h.events).toEqual([]);
  });

  it('answers not found for a workspace linked elsewhere or not linked through a read scoped to the organization', async () => {
    for (const organization of [{ id: 'org-2', slug: 'other', name: 'Other' }, null]) {
      const h = harness({ organization });
      expect(await switchOrganizationWorkspacePaymentSource(octx(), switchInput(), h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(h.events).toEqual(['read:workspace-1:org-1']);
    }
  });

  it('calls the provider only before the transaction, with the explicit keys of the requested mode', async () => {
    const h = harness({ modes: { live: mode(), test: mode(ownConfiguration('test'), 'workspace', 'test') } });
    expect(await switchOrganizationWorkspacePaymentSource(octx(), switchInput('organization', 'payments_test'), h.deps)).toEqual(ok({ changed: true }));
    expect(h.events).toEqual(['read:workspace-1:org-1', 'proof:rk_test_organization_private', 'proof:rk_test_workspace_private', 'change:workspace-1']);
    expect(h.changes[0]).toMatchObject({ organizationId: 'org-1', mode: 'test', source: 'organization', expectedSource: 'workspace', sameAccountProven: true,
      actor: { side: 'organization', userId: 'org-owner' }, expected: h.state.modes.test.evidence });
    expect(h.proofs.map((proof) => proof.webhookUrl)).toEqual([testWebhookUrl, testWebhookUrl]);
  });

  it('asks the transaction to confirm a state already in force without a proof and with the source the snapshot showed', async () => {
    const h = harness({ modes: { live: mode(ownConfiguration(), 'organization'), test: mode({}, 'workspace', 'test') } });
    expect(await switchOrganizationWorkspacePaymentSource(octx(), switchInput(), h.deps)).toEqual(ok({ changed: false }));
    expect(h.events).toEqual(['read:workspace-1:org-1', 'change:workspace-1']);
    expect(h.changes[0]).toMatchObject({ source: 'organization', expectedSource: 'organization', sameAccountProven: false });
  });

  it.each([false, true])('checks the organization endpoint before switching, with own credentials=%s', async (own) => {
    const h = harness({ modes: { live: mode(own ? ownConfiguration() : {}), test: mode({}, 'workspace', 'test') } });
    h.deps.payment.checkOrganizationWebhookEndpoint = async (input) => {
      expect(input).toMatchObject({ organizationId: 'org-1', restrictedKey: 'rk_live_organization_private',
        webhookEndpointId: 'we_organization_private', webhookUrl: 'https://app.example.test/api/webhooks/stripe-organization/org-1' });
      expect(h.changes).toEqual([]);
      return ok({ accessible: false });
    };
    expect(await switchOrganizationWorkspacePaymentSource(octx(), switchInput(), h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_payments_unconfigured' } } });
    expect(h.changes).toEqual([]);
    expect(h.proofs).toEqual([]);
  });

  it('reports an unavailable target endpoint read without changing source or audit evidence', async () => {
    const h = harness();
    h.deps.payment.checkOrganizationWebhookEndpoint = async () => err(internal('Private provider diagnostic'));
    expect(await switchOrganizationWorkspacePaymentSource(octx(), switchInput(), h.deps)).toEqual({ ok: false,
      error: { code: 'integration_unavailable', message: 'Stripe could not be reached to confirm the account' } });
    expect(h.changes).toEqual([]);
    expect(h.proofs).toEqual([]);
    expect(h.events).toEqual(['read:workspace-1:org-1']);
  });

  it('passes the fresh path to the transaction without a proof', async () => {
    const h = harness();
    expect(await switchOrganizationWorkspacePaymentSource(octx(), switchInput(), h.deps)).toEqual(ok({ changed: true }));
    expect(h.changes[0]).toMatchObject({ sameAccountProven: false, expectedSource: 'workspace' });
    expect(h.events.some((event) => event.startsWith('proof:'))).toBe(false);
  });

  it('passes the checkout in-flight bound from the fixed switch instant', async () => {
    const h = harness();
    const switchAt = '2026-11-25T00:15:13.429Z';
    const deps = { ...h.deps, clock: { nowIso: () => switchAt } };
    expect(await switchOrganizationWorkspacePaymentSource(octx(), switchInput(), deps)).toEqual(ok({ changed: true }));
    expect(h.changes[0]).toMatchObject({ checkoutInFlightSince: '2026-11-24T23:15:13.429Z' });
    expect(h.changes[0]?.organizationAudit).not.toHaveProperty('at');
    expect(h.changes[0]?.tenantAudit).not.toHaveProperty('at');
  });

  it('maps a checkout in progress to a conflict with a retry message', async () => {
    const h = harness();
    const workspacePaymentSources = { ...h.deps.workspacePaymentSources, change: async () => ({ status: 'checkout_in_progress' } as const) };
    expect(await switchOrganizationWorkspacePaymentSource(octx(), switchInput(), { ...h.deps, workspacePaymentSources })).toEqual({
      ok: false, error: { code: 'conflict', details: { reason: 'checkout_in_progress' },
        message: 'A checkout of this workspace was started in the last 60 minutes and may still be in progress; retry later' },
    });
  });

  it.each([
    ['an own signing secret', { workspaceWebhookSecret: sealed('whsec_workspace_private') }],
    ['an own endpoint id', { workspaceEndpointId: sealed('we_workspace_private') }],
  ])('treats a workspace holding only %s as not fresh', async (_name, own) => {
    const h = harness({ modes: { live: mode(own), test: mode({}, 'workspace', 'test') } });
    expect(await switchOrganizationWorkspacePaymentSource(octx(), switchInput(), h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'workspace_payments_unconfigured' } } });
    expect(h.events).toEqual(['read:workspace-1:org-1']);
  });

  it('lets an unexpected provider rejection reach the error seam', async () => {
    const h = harness({ modes: { live: mode(ownConfiguration()), test: mode({}, 'workspace', 'test') } });
    const payment: Pick<PaymentProvider, 'checkWorkspaceWebhookEndpoint' | 'checkOrganizationWebhookEndpoint'> = { ...h.deps.payment, checkWorkspaceWebhookEndpoint: async () => { throw new Error('adapter defect'); } };
    await expect(switchOrganizationWorkspacePaymentSource(octx(), switchInput(), { ...h.deps, payment })).rejects.toThrow('adapter defect');
    expect(h.changes).toEqual([]);
  });

  it('answers unavailable when the provider adapter cannot prove an account', async () => {
    const h = harness({ modes: { live: mode(ownConfiguration()), test: mode({}, 'workspace', 'test') } });
    expect(await switchOrganizationWorkspacePaymentSource(octx(), switchInput(), { ...h.deps, payment: { checkOrganizationWebhookEndpoint: async () => ok({ accessible: true }) } }))
      .toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expect(h.changes).toEqual([]);
  });
});

describe('workspace-side payment source switch', () => {
  const inherited = { modes: { live: mode(ownConfiguration(), 'organization'), test: mode({}, 'workspace', 'test') } };

  it.each(['organization', 'workspace'] as const)('returns to an empty workspace source from the %s side without provider proof', async (side) => {
    const h = harness({ modes: { live: mode({}, 'organization'), test: mode({}, 'workspace', 'test') } });
    h.deps.workspacePaymentSources.freshSwitchRefusal = async () => null;
    const result = side === 'workspace'
      ? await restoreWorkspacePaymentSource({ identity: identity() }, { group: 'payments_live', source: 'workspace' }, h.deps)
      : await switchOrganizationWorkspacePaymentSource(octx(), switchInput('workspace'), h.deps);
    expect(result).toEqual(ok({ changed: true }));
    expect(h.proofs).toEqual([]);
    expect(h.changes[0]).toMatchObject({ sameAccountProven: false, source: 'workspace' });
  });

  it('lets a direct owner switch back through the proof', async () => {
    const h = harness(inherited, 'provider_objects_present');
    expect(await restoreWorkspacePaymentSource({ identity: identity() }, { group: 'payments_live', source: 'workspace' }, h.deps)).toEqual(ok({ changed: true }));
    expect(h.events).toEqual(['read:workspace-1', 'proof:rk_live_organization_private', 'proof:rk_live_workspace_private', 'change:workspace-1']);
    expect(h.changes[0]).toMatchObject({ actor: { side: 'workspace', userId: 'workspace-owner' }, sameAccountProven: true, expectedSource: 'organization',
      tenantAudit: { kind: 'config_source.changed', actorUserId: 'workspace-owner' } });
    expect(h.proofs.map((proof) => proof.webhookUrl)).toEqual([liveWebhookUrl, liveWebhookUrl]);
  });

  const refused: Array<[string, Ctx, string]> = [
    ['an admin', { identity: identity({ staffRole: 'admin' }) }, 'forbidden'],
    ['an owner through the organization', { identity: identity({ staffGrantSource: 'organization' }) }, 'forbidden'],
    ['an unverified owner', { identity: identity({ emailVerified: false }) }, 'forbidden'],
    ['a shop management key', { identity: identity(), machineActor: { kind: 'shop_management_key', apiKeyId: 'key-1', mode: 'direct' } }, 'forbidden'],
    ['an impersonated view', { identity: identity({ staffRole: null, tenantAccess: 'member', memberId: 'member-1' }), impersonation }, 'impersonation_read_only'],
  ];
  it.each(refused)('refuses %s before any read', async (_name, ctx, code) => {
    const h = harness(inherited, 'provider_objects_present');
    expect(await restoreWorkspacePaymentSource(ctx, { group: 'payments_live', source: 'workspace' }, h.deps)).toMatchObject({ ok: false, error: { code } });
    expect(h.events).toEqual([]);
  });

  const unreadable = { ciphertext: 'broken', iv: 'iv', authTag: 'tag' };
  const invalidOwnCredentials: Array<[string, Partial<WorkspacePaymentModeSnapshot['evidence']>]> = [
    ['a key of the wrong mode', { workspaceKey: sealed('rk_test_workspace_private') }],
    ['a missing signing secret', { workspaceWebhookSecret: null }],
    ['an unreadable signing secret', { workspaceWebhookSecret: unreadable }],
    ['a missing endpoint ID', { workspaceEndpointId: null }],
    ['an unreadable endpoint ID', { workspaceEndpointId: unreadable }],
  ];
  it.each(invalidOwnCredentials)('refuses to restore live payments with %s before the proof', async (_name, evidence) => {
    const h = harness({ modes: { ...inherited.modes, live: mode({ ...ownConfiguration(), ...evidence }, 'organization') } }, 'provider_objects_present');
    expect(await restoreWorkspacePaymentSource({ identity: identity() }, { group: 'payments_live', source: 'workspace' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'workspace_payments_unconfigured' } } });
    expect(h.events).toEqual(['read:workspace-1']);
    expect(h.proofs).toEqual([]);
    expect(h.changes).toEqual([]);
  });

  it('refuses an unusable organization key before the proof', async () => {
    const h = harness({ modes: { live: mode({ ...ownConfiguration(), organizationKey: sealed('rk_test_wrong_mode') }, 'organization'), test: mode({}, 'workspace', 'test') } }, 'provider_objects_present');
    expect(await restoreWorkspacePaymentSource({ identity: identity() }, { group: 'payments_live', source: 'workspace' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_payments_unconfigured' } } });
    expect(h.events).toEqual(['read:workspace-1']);
  });
});

describe('workspace payment source read', () => {
  const read = (snapshot: Partial<WorkspacePaymentSnapshot>, ctx: Ctx = { identity: identity({ staffRole: 'admin' }) }) =>
    getWorkspacePaymentSources(ctx, harness(snapshot).deps);

  it('answers a workspace without a link', async () => {
    expect(await read({ organization: null, modes: { live: mode({ organizationKey: null, organizationEndpoint: null, ...ownConfiguration() }), test: mode({ organizationKey: null, organizationEndpoint: null }, 'workspace', 'test') } })).toEqual(ok({
      organization: null,
      payments: [
        { group: 'payments_live', source: 'workspace', workspaceConfigured: true, effectiveConfigured: true },
        { group: 'payments_test', source: 'workspace', workspaceConfigured: false, effectiveConfigured: false },
      ],
    }));
  });

  it('answers a linked workspace without a source row and an inheriting one', async () => {
    expect(await read({})).toEqual(ok({
      organization: { slug: 'holding', name: 'Holding' },
      payments: [
        { group: 'payments_live', source: 'workspace', workspaceConfigured: false, effectiveConfigured: false },
        { group: 'payments_test', source: 'workspace', workspaceConfigured: false, effectiveConfigured: false },
      ],
    }));
    const inheriting = await read({ modes: {
      live: mode({}, 'organization'),
      test: mode({ ...ownConfiguration('test'), organizationEndpoint: { endpointId: 'we_organization_private', ...sealed('whsec') } }, 'organization', 'test'),
    } });
    expect(inheriting).toEqual(ok({
      organization: { slug: 'holding', name: 'Holding' },
      payments: [
        { group: 'payments_live', source: 'organization', workspaceConfigured: false, effectiveConfigured: true },
        { group: 'payments_test', source: 'organization', workspaceConfigured: true, effectiveConfigured: true },
      ],
    }));
    expect(JSON.stringify(inheriting)).not.toMatch(/rk_|whsec|we_|sealed|org-1/);
  });

  it('reports an inherited mode whose organization configuration is unusable as not in force', async () => {
    expect(await read({ modes: { live: { ...mode({}, 'organization'), organizationEndpointReadable: false }, test: mode({ organizationKey: { ciphertext: 'broken', iv: 'iv', authTag: 'tag' } }, 'organization', 'test') } }))
      .toMatchObject({ ok: true, value: { payments: [{ effectiveConfigured: false }, { effectiveConfigured: false }] } });
  });

  const readers: Array<[string, Ctx]> = [
    ['a member', { identity: identity({ staffRole: null, tenantAccess: 'member', memberId: 'member-1' }) }],
    ['an impersonated view', { identity: identity({ staffRole: null, tenantAccess: 'member', memberId: 'member-1' }), impersonation }],
  ];
  it.each(readers)('refuses %s', async (_name, ctx) => {
    expect(await read({}, ctx)).toMatchObject({ ok: false });
  });
});
