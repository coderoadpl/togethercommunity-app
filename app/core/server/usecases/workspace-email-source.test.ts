import { describe, expect, it } from 'vitest';

import { emailTransportSesCredentials, emailTransportStatus, err, integrationUnavailable, ok, tenantSesSettingsSchema, type EmailTransportBundle, type Identity, type TenantSesSettings } from '#core/domain/index.js';

import type { Ctx, OrganizationCtx } from '../context.js';
import type {
  SesOnboardingControlPlane,
  StoredSecretEnvelope,
  TenantSesSettingsRepository,
  WorkspaceEmailSourceChange,
  WorkspaceEmailSourceRepository,
  WorkspaceEmailSourceSnapshot,
} from '../ports.js';
import {
  getWorkspaceEmailSource,
  restoreWorkspaceEmailSource,
  switchOrganizationWorkspaceEmailSource,
  type WorkspaceEmailSourceDeps,
} from './workspace-email-source.js';

const at = '2026-12-18T12:00:00.000Z';
const sealed = (value: string): StoredSecretEnvelope => ({ ciphertext: `sealed:${value}`, iv: 'iv', authTag: 'tag' });
const secretCrypto: WorkspaceEmailSourceDeps['secretCrypto'] = {
  decrypt: (input) => input.ciphertext.startsWith('sealed:')
    ? ok(input.ciphertext.slice('sealed:'.length))
    : { ok: false, error: { code: 'internal', message: 'unreadable' } },
};

const sender: TenantSesSettings = tenantSesSettingsSchema.parse({
  tenantId: 'workspace-1', fromName: 'Studio', fromAddress: 'hello@studio.example.test', identity: 'studio.example.test',
  webhookToken: 'studio-webhook-token-1234567', identityVerifiedAt: null, identityCheckedAt: null, identityCheckError: null,
  configurationSet: null, snsTopicArn: null, snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null, trackingEnabled: false,
  autoPauseOnCritical: false, quotaRatePerSec: 0, quotaDaily: 0, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: true,
  webhookVerifiedAt: null, footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null,
});

const organizationSes = {
  'ses.accessKeyId': sealed('AKIAORGANIZATION'),
  'ses.secretAccessKey': sealed('organization-secret'),
  'ses.region': sealed('eu-central-1'),
};

const harness = (snapshot: Partial<WorkspaceEmailSourceSnapshot> = {}, identityVerified = true) => {
  const events: string[] = [];
  const changes: WorkspaceEmailSourceChange[] = [];
  const state: WorkspaceEmailSourceSnapshot = {
    organization: { id: 'org-1', slug: 'holding', name: 'Holding', suspended: false },
    source: 'workspace',
    settings: sender,
    organizationSecrets: organizationSes,
    claimedSenderIdentities: [],
    verifiedWorkspaceDomains: ['studio.example.test'],
    ...snapshot,
  };
  let stored: TenantSesSettings | null = state.settings;
  let source = state.source;
  const repository: WorkspaceEmailSourceRepository = {
    read: async (tenantId) => { events.push(`read:${tenantId}`); return state; },
    readInOrganization: async (tenantId, organizationId) => {
      events.push(`read:${tenantId}:${organizationId}`);
      return state.organization?.id === organizationId ? state : null;
    },
    change: async (tenantId, input) => {
      events.push(`change:${tenantId}`);
      changes.push(input);
      if (source === input.source) return { status: 'unchanged' };
      source = input.source;
      stored = stored === null ? null : { ...stored, identityVerifiedAt: null };
      return { status: 'changed' };
    },
  };
  const bundle = (): EmailTransportBundle => {
    const secrets: EmailTransportBundle['secrets'] = source === 'organization'
      ? Object.fromEntries(Object.entries(state.organizationSecrets).map(([key, envelope]) => [key, secretCrypto.decrypt(envelope)]))
      : {};
    return {
      source,
      settings: stored,
      secrets,
      claimedSenderIdentities: state.claimedSenderIdentities,
      verifiedWorkspaceDomains: state.verifiedWorkspaceDomains,
    };
  };
  const settings: TenantSesSettingsRepository = {
    findByTenant: async () => stored,
    findByWebhookToken: async () => null,
    upsert: async (_tenantId, next) => { events.push(`settings:${next.identityVerifiedAt ?? 'unverified'}`); stored = next; return next; },
    updateQuotaIfSesStateMatches: async () => false,
  };
  const readIdentity: SesOnboardingControlPlane['readIdentity'] = async (credentials, identity) => {
    events.push(`identity:${credentials.accessKeyId}:${identity}`);
    return ok({ verified: identityVerified, dkimVerified: identityVerified, records: [] });
  };
  let next = 0;
  const deps: WorkspaceEmailSourceDeps = {
    workspaceEmailSources: repository,
    emailTransport: {
      read: async () => bundle(),
      status: async () => emailTransportStatus(bundle()),
    },
    secretCrypto,
    clock: { nowIso: () => at },
    ids: { nextId: () => `id-${++next}` },
    sesIdentity: {
      settings,
      credentials: { resolve: async (_tenantId, current) => emailTransportSesCredentials(current ?? bundle()) },
      controlPlane: { readIdentity },
    },
  };
  return { deps, events, changes, state, stored: () => stored };
};

const octx = (role: 'owner' | 'admin' = 'owner', organizationStatus: 'active' | 'suspended' = 'active', organizationId = 'org-1'): OrganizationCtx => ({
  identity: { userId: 'org-owner', email: 'org-owner@example.test', emailVerified: true },
  membership: { organizationId, role, organizationStatus },
});

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: 'workspace-owner', email: 'workspace-owner@example.test', name: 'Owner', emailVerified: true, image: null,
  tenantAccess: 'staff', tenantId: 'workspace-1', tenantSlug: 'studio', tenantName: 'Studio', staffRole: 'owner', staffGrantSource: 'direct',
  memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: null,
  ...overrides,
});

const switchInput = (source: 'organization' | 'workspace' = 'organization') => ({ organizationId: 'org-1', tenantId: 'workspace-1', source });

describe('organization-side e-mail source switch', () => {
  it.each<[string, OrganizationCtx, string]>([
    ['an admin', octx('admin'), 'forbidden'],
    ['an owner with an unverified e-mail', { ...octx('owner'), identity: { ...octx('owner').identity, emailVerified: false } }, 'forbidden'],
    ['an owner of another organization', octx('owner', 'active', 'org-2'), 'not_found'],
    ['an owner while the organization is suspended', octx('owner', 'suspended'), 'forbidden'],
    ['a non-member', { ...octx(), membership: null }, 'not_found'],
  ])('refuses %s before any read', async (_name, context, code) => {
    const h = harness();
    expect(await switchOrganizationWorkspaceEmailSource(context, switchInput(), h.deps)).toMatchObject({ ok: false, error: { code } });
    expect(h.events).toEqual([]);
  });

  it('answers not found for a workspace outside the organization', async () => {
    const h = harness({ organization: null });
    expect(await switchOrganizationWorkspaceEmailSource(octx(), switchInput(), h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.events).toEqual(['read:workspace-1:org-1']);
  });

  it('switches to inherited SES and re-verifies the workspace sender with the organization credentials', async () => {
    const h = harness();
    const result = await switchOrganizationWorkspaceEmailSource(octx(), switchInput(), h.deps);
    expect(result).toEqual(ok({ changed: true, transport: {
      source: 'organization', inheritedSesAvailable: true, credentialsConfigured: true,
      smtpConfigured: false, resendConfigured: false, emailSendingConfigured: true,
    } }));
    expect(h.events).toEqual(['read:workspace-1:org-1', 'change:workspace-1', 'identity:AKIAORGANIZATION:studio.example.test', `settings:${at}`]);
    expect(h.changes[0]).toMatchObject({
      organizationId: 'org-1', source: 'organization', expectedSource: 'workspace',
      actor: { side: 'organization', userId: 'org-owner' }, expectedOrganizationSecrets: organizationSes,
      expectedSender: { fromName: 'Studio', fromAddress: 'hello@studio.example.test', identity: 'studio.example.test' },
      organizationAudit: { kind: 'config_source.changed', subjectTenantId: 'workspace-1', actorEmail: 'org-owner@example.test', at },
      tenantAudit: { kind: 'config_source.changed', actorEmail: 'org-owner@example.test', at },
    });
  });

  it('keeps SES sending disabled until the sender is verified in the organization account', async () => {
    const h = harness({}, false);
    const result = await switchOrganizationWorkspaceEmailSource(octx(), switchInput(), h.deps);
    expect(result).toMatchObject({ ok: true, value: { changed: true, transport: { credentialsConfigured: true, emailSendingConfigured: false } } });
    expect(h.stored()?.identityVerifiedAt).toBeNull();
  });

  it('refuses a sender identity another workspace of the organization already verified', async () => {
    const h = harness({ claimedSenderIdentities: ['studio.example.test'] });
    expect(await switchOrganizationWorkspaceEmailSource(octx(), switchInput(), h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_email_unconfigured' } } });
    expect(h.changes).toEqual([]);
  });

  it.each<[string, Partial<WorkspaceEmailSourceSnapshot>, string, string | undefined]>([
    ['a suspended organization', { organization: { id: 'org-1', slug: 'holding', name: 'Holding', suspended: true } }, 'forbidden', undefined],
    ['missing sender settings', { settings: null }, 'conflict', 'sender_settings_required'],
    ['a blank sender name', { settings: { ...sender, fromName: ' ' } }, 'conflict', 'sender_settings_required'],
    ['an invalid sender display name with angle brackets', { settings: { ...sender, fromName: 'Studio <ceo@holding.example.test>' } }, 'conflict', 'sender_settings_required'],
    ['an unowned sender domain', { verifiedWorkspaceDomains: [] }, 'conflict', 'organization_email_unconfigured'],
    ['incomplete organization SES keys', { organizationSecrets: { 'ses.accessKeyId': sealed('AKIAORGANIZATION'), 'ses.region': sealed('eu-central-1') } }, 'conflict', 'organization_email_unconfigured'],
    ['unreadable organization SES keys', { organizationSecrets: { ...organizationSes, 'ses.secretAccessKey': { ciphertext: 'broken', iv: 'iv', authTag: 'tag' } } }, 'conflict', 'organization_email_unconfigured'],
    ['a sender outside the verified identity', { settings: { ...sender, fromAddress: 'hello@other.example.test' } }, 'conflict', 'organization_email_unconfigured'],
    ['an organization without any transport', { organizationSecrets: {} }, 'conflict', 'organization_email_unconfigured'],
  ])('fails closed for %s before the transaction', async (_name, snapshot, code, reason) => {
    const h = harness(snapshot);
    const result = await switchOrganizationWorkspaceEmailSource(octx(), switchInput(), h.deps);
    expect(result).toMatchObject({ ok: false, error: { code, ...(reason === undefined ? {} : { details: { reason } }) } });
    expect(h.changes).toEqual([]);
  });

  it('refuses switching with organization SMTP or Resend when organization SES is absent', async () => {
    for (const organizationSecrets of [
      {
        'smtp.host': sealed('relay.example.test'), 'smtp.port': sealed('587'), 'smtp.user': sealed('relay'),
        'smtp.password': sealed('relay-password'), 'smtp.secure': sealed('false'),
      },
      { 'resend.apiKey': sealed('re_org_key') },
    ]) {
      const h = harness({ organizationSecrets });
      expect(await switchOrganizationWorkspaceEmailSource(octx(), switchInput(), h.deps))
        .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_email_unconfigured' } } });
      expect(h.changes).toEqual([]);
    }
  });

  it('propagates infrastructure rejections from recheckSesIdentity while recording provider Result errors cleanly', async () => {
    const failing = harness();
    if (failing.deps.sesIdentity !== undefined) {
      failing.deps.sesIdentity = {
        ...failing.deps.sesIdentity,
        controlPlane: {
          readIdentity: async () => {
            throw new Error('database connection lost');
          },
        },
      };
    }
    await expect(switchOrganizationWorkspaceEmailSource(octx(), switchInput(), failing.deps))
      .rejects.toThrow('database connection lost');

    const providerErr = harness();
    if (providerErr.deps.sesIdentity !== undefined) {
      providerErr.deps.sesIdentity = {
        ...providerErr.deps.sesIdentity,
        controlPlane: {
          readIdentity: async () => err(integrationUnavailable('Could not read identity. AWS: AccessDenied arn:aws:iam::123456789012:user/org')),
        },
      };
    }
    const result = await switchOrganizationWorkspaceEmailSource(octx(), switchInput(), providerErr.deps);
    expect(result).toMatchObject({ ok: true, value: { changed: true, transport: { credentialsConfigured: true, emailSendingConfigured: false } } });
    expect(providerErr.stored()?.identityCheckError).toBe('SES provider request failed');
  });

  it('confirms a source already in force without validating the organization again', async () => {
    const h = harness({ source: 'organization', organizationSecrets: {} });
    expect(await switchOrganizationWorkspaceEmailSource(octx(), switchInput(), h.deps)).toMatchObject({ ok: true, value: { changed: false } });
    expect(h.events).toEqual(['read:workspace-1:org-1', 'change:workspace-1']);
  });

  it('switches an inheriting workspace back to its own configuration', async () => {
    const h = harness({ source: 'organization' });
    expect(await switchOrganizationWorkspaceEmailSource(octx(), switchInput('workspace'), h.deps))
      .toMatchObject({ ok: true, value: { changed: true, transport: { source: 'workspace' } } });
    expect(h.changes[0]).toMatchObject({ source: 'workspace', expectedSource: 'organization' });
  });

  it.each<[string, Awaited<ReturnType<WorkspaceEmailSourceRepository['change']>>, string, string | undefined]>([
    ['a changed configuration', { status: 'configuration_changed' }, 'conflict', 'configuration_changed'],
    ['an in-progress marketing delivery', { status: 'email_delivery_in_progress' }, 'conflict', 'email_delivery_in_progress'],
    ['a lost ownership', { status: 'organization_owner_required' }, 'forbidden', undefined],
    ['a suspension inside the transaction', { status: 'organization_suspended' }, 'forbidden', undefined],
    ['an unlinked workspace', { status: 'not_in_organization' }, 'not_found', undefined],
  ])('maps %s from the transaction', async (_name, outcome, code, reason) => {
    const h = harness();
    h.deps.workspaceEmailSources = { ...h.deps.workspaceEmailSources, change: async () => outcome };
    expect(await switchOrganizationWorkspaceEmailSource(octx(), switchInput(), h.deps))
      .toMatchObject({ ok: false, error: { code, ...(reason === undefined ? {} : { details: { reason } }) } });
  });

  it('drops a stale AWS identity verification when the e-mail source switches back mid-flight', async () => {
    const h = harness();
    let activeSource: 'workspace' | 'organization' = 'organization';
    let fingerprint = 'fp-initial';
    const currentBundle = (): EmailTransportBundle => ({
      source: activeSource,
      settings: h.stored(),
      secrets: activeSource === 'organization'
        ? Object.fromEntries(Object.entries(organizationSes).map(([key, envelope]) => [key, secretCrypto.decrypt(envelope)]))
        : {},
      claimedSenderIdentities: [],
      verifiedWorkspaceDomains: ['studio.example.test'],
      sesStateFingerprint: fingerprint,
    });
    h.deps.emailTransport = {
      read: async () => currentBundle(),
      status: async () => emailTransportStatus(currentBundle()),
    };
    if (h.deps.sesIdentity !== undefined) {
      h.deps.sesIdentity = {
        ...h.deps.sesIdentity,
        controlPlane: {
          readIdentity: async () => {
            activeSource = 'workspace';
            fingerprint = 'fp-switched-back';
            return ok({ verified: true, dkimVerified: true, records: [] });
          },
        },
      };
    }
    const result = await switchOrganizationWorkspaceEmailSource(octx(), switchInput(), h.deps);
    expect(result).toMatchObject({ ok: true, value: { changed: true, transport: { source: 'workspace' } } });
    expect(h.stored()?.identityVerifiedAt).toBeNull();
    expect(h.events.some((event) => event.startsWith('settings:'))).toBe(false);
  });
});

describe('workspace-side e-mail source restore', () => {
  const ctx = (overrides: Partial<Identity> = {}): Ctx => ({ identity: identity(overrides) });

  it('lets a direct owner take the e-mail transport back', async () => {
    const h = harness({ source: 'organization' });
    expect(await restoreWorkspaceEmailSource(ctx(), { source: 'workspace' }, h.deps)).toMatchObject({ ok: true, value: { changed: true } });
    expect(h.changes[0]).toMatchObject({ source: 'workspace', actor: { side: 'workspace', userId: 'workspace-owner' } });
  });

  it.each<[string, Partial<Identity>]>([
    ['an owner derived from the organization', { staffGrantSource: 'organization' }],
    ['an admin', { staffRole: 'admin' }],
  ])('refuses %s', async (_name, overrides) => {
    const h = harness({ source: 'organization' });
    expect(await restoreWorkspaceEmailSource(ctx(overrides), { source: 'workspace' }, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.events).toEqual([]);
  });

  it('shows the organization and the transport in force to staff with secret access', async () => {
    const h = harness({ source: 'organization' });
    expect(await getWorkspaceEmailSource(ctx({ staffRole: 'admin' }), h.deps)).toMatchObject({
      ok: true, value: { organization: { slug: 'holding', name: 'Holding' }, transport: { source: 'organization', inheritedSesAvailable: true } },
    });
  });
});
