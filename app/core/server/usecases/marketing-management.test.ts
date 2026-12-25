import { withWorkspaceEmailTransport } from '#core/server/testing/email-transport-fake.js';
import { describe, expect, it } from 'vitest';

import type {
  Campaign,
  ConsentDefinition,
  ConsentDefinitionVersion,
  Identity,
  TenantSecret,
  TenantSecretKey,
  TenantSesSettings,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { TenantSecretRepository, TenantSesSettingsRepository, TenantSesVerificationExpectation } from '../ports.js';
import {
  InMemoryCampaignRepository,
  InMemoryConsentDefinitionRepository,
  InMemoryEmailLayoutRepository,
  InMemoryMarketingAudienceRepository,
  InMemoryTenantDocumentRepository,
  InMemorySnsWebhookDeliveryRepository,
  InMemoryTenantSesSettingsRepository,
} from '../testing/marketing-fakes.js';
import {
  createTenantDocument,
  getTenantSesMarketingSettings,
  previewMarketingAudience,
  publishTenantDocument,
  saveEmailLayout,
  saveTenantDocumentDraft,
  updateMarketingCampaign,
  updateMarketingConsentDefinition,
  updateTenantSesMarketingSettings,
} from './marketing-management.js';

import { emailTransportStatus, err, integrationUnavailable, ok, tenantSesSettingsSchema, type EmailTransportBundle } from '#core/domain/index.js';

const NOW = '2026-07-22T10:00:00.000Z';
const snsDeliveries = new InMemorySnsWebhookDeliveryRepository();

const ctx: Ctx = { identity: {
  userId: 'staff-1', email: 'staff@example.test', name: 'Staff', emailVerified: true, tenantAccess: 'staff', tenantId: 'tenant-1',
  tenantSlug: 'tenant', tenantName: 'Tenant', staffRole: 'owner', memberId: null,
image: null,
memberDisplayName: null,
memberBannedAt: null,
memberDmOptOutAt: null,
memberLanguage: null,
memberVideoAutoplay: false,
} satisfies Identity };
const clock = { nowIso: () => NOW };
const sequence = () => {
  let value = 0;
  return { nextId: () => `generated-${String(++value)}` };
};

const definition: ConsentDefinition = {
  id: 'definition-1', tenantId: 'tenant-1', key: 'newsletter', kind: 'optional_marketing',
  channel: 'email', doubleOptIn: true, documentRef: { mode: 'url', url: 'https://tenant.test/privacy' },
  status: 'active', createdAt: NOW, updatedAt: NOW,
};
const version: ConsentDefinitionVersion = {
  id: 'version-1', tenantId: 'tenant-1', definitionId: definition.id, version: 1,
  label: 'Send me the newsletter', documentVersionRef: { mode: 'url', url: 'https://tenant.test/privacy' },
  createdAt: NOW, createdBy: 'staff-1',
};
const campaign = (status: Campaign['status']): Campaign => ({
  id: 'campaign-1', tenantId: 'tenant-1', name: 'Weekly', subject: 'Hello', bodyHtml: '<p>News</p>',
  bodyText: null, replyTo: null, bodySource: '<p>News</p>', layoutId: null, consentDefinitionId: definition.id, audienceVersion: 1, audience: null, audienceSnapshotId: null, snapshotMaxContactId: null, cursorContactId: null, candidateCount: 0, skipped: 0,
  audienceFilter: null,
  status, sendAt: null, snapshotMaxMemberId: null, cursorMemberId: null, toSend: 0, sent: 0, failed: 0,
  lockedUntil: null, lockedBy: null, errorCount: 0, pausedReason: null, audienceNameSnapshot: null,
  consentLabelSnapshot: null, startedAt: null, finishedAt: null, createdAt: NOW,
});

const secretRow = (key: TenantSecretKey): TenantSecret => ({
  id: `secret-${key}`, tenantId: 'tenant-1', key, ciphertext: 'ciphertext', iv: 'iv', authTag: 'tag',
  maskedPreview: '••••test', updatedAt: NOW,
});

const secretRepository = (keys: TenantSecretKey[]): TenantSecretRepository => {
  const rows = keys.map(secretRow);
  return {
    listByTenant: async (tenantId) => rows.filter((row) => row.tenantId === tenantId),
    findByKey: async (tenantId, key) => rows.find((row) => row.tenantId === tenantId && row.key === key) ?? null,
    upsert: async (_tenantId, secret) => secret,
    upsertMany: async (_tenantId, secrets) => [...secrets],
    delete: async () => false,
  };
};

describe('marketing management use-cases', () => {
  it.each(['workspace', 'organization'] as const)('projects %s availability consistently in settings reads and saves', async (source) => {
    const settings = tenantSesSettingsSchema.parse({ tenantId: 'tenant-1', fromName: 'Example', fromAddress: 'sender@example.test', identity: 'example.test', webhookToken: 'example-webhook-token-123456', identityVerifiedAt: null, identityCheckedAt: null, identityCheckError: null, configurationSet: null, snsTopicArn: null, snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: false, quotaRatePerSec: 0, quotaDaily: 0, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: true, webhookVerifiedAt: null, footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null });
    const smtp = { 'smtp.host': ok('relay.example.test'), 'smtp.port': ok('465'), 'smtp.user': ok('example'), 'smtp.password': ok('example-password'), 'smtp.secure': ok('true') };
    for (const secrets of [
      {}, { 'resend.apiKey': err(integrationUnavailable('Unreadable')) },
      { ...smtp, 'smtp.password': err(integrationUnavailable('Unreadable')) },
      { ...smtp, 'smtp.port': ok('65536') }, { ...smtp, 'smtp.secure': ok('invalid') },
    ]) {
      const bundle: EmailTransportBundle = { source, settings, secrets, verifiedWorkspaceDomains: ['example.test'] };
      const configured = source === 'workspace';
      const deps = { settings: new InMemoryTenantSesSettingsRepository([settings]),
        emailTransport: { read: async () => bundle, status: async () => emailTransportStatus(bundle) },
        pool: { usage: async () => ({ sent: 0, reserved: 0 }), reserve: async () => true, settle: async () => undefined, recordCapExemptSend: async () => undefined },
        snsDeliveries, tokens: { nextToken: () => 'example-webhook-token-123456' }, clock,
        webhookBaseUrl: async () => 'https://example.test/api/webhooks/ses' };
      const expected = { credentialsConfigured: false, smtpConfigured: configured && 'smtp.host' in secrets, resendConfigured: configured && 'resend.apiKey' in secrets };
      expect(await getTenantSesMarketingSettings(ctx, { webhookBaseUrl: deps.webhookBaseUrl }, deps)).toMatchObject({ ok: true, value: expected });
      expect(await updateTenantSesMarketingSettings(ctx, settings, deps)).toMatchObject({ ok: true, value: expected });
    }
  });

  it('requires the declared marketing document write capability', async () => {
    const documents = new InMemoryTenantDocumentRepository();
    const readOnlyCtx: Ctx = {
      ...ctx,
      capabilities: ['marketing:document:read'],
    };
    expect(await createTenantDocument(
      readOnlyCtx,
      { slug: 'privacy', title: 'Privacy', content: '# Policy' },
      { documents, ids: sequence(), clock },
    )).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('publishes immutable hosted document versions while reusing only the active draft', async () => {
    const documents = new InMemoryTenantDocumentRepository();
    const ids = sequence();
    const created = await createTenantDocument(ctx, { slug: 'privacy', title: 'Privacy', content: '# First' }, { documents, ids, clock });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const firstPublish = await publishTenantDocument(ctx, { documentId: created.value.document.id }, { documents, clock });
    expect(firstPublish.ok).toBe(true);
    await saveTenantDocumentDraft(ctx, {
      documentId: created.value.document.id, title: 'Privacy policy', content: '# Second draft',
    }, { documents, ids, clock });
    await saveTenantDocumentDraft(ctx, {
      documentId: created.value.document.id, title: 'Privacy policy', content: '# Revised second draft',
    }, { documents, ids, clock });
    const secondPublish = await publishTenantDocument(ctx, { documentId: created.value.document.id }, { documents, clock });

    expect(secondPublish.ok).toBe(true);
    if (!secondPublish.ok) return;
    expect(secondPublish.value.versions.map(({ version: number, content, publishedAt }) => ({ number, content, publishedAt }))).toEqual([
      { number: 1, content: '# First', publishedAt: NOW },
      { number: 2, content: '# Revised second draft', publishedAt: NOW },
    ]);
  });

  it('keeps a publication started while a draft save is in progress', async () => {
    const documents = new InMemoryTenantDocumentRepository();
    const ids = sequence();
    const created = await createTenantDocument(ctx, { slug: 'privacy', title: 'Privacy', content: '# First' }, { documents, ids, clock });
    if (!created.ok) throw new Error('The document was not created');
    const documentId = created.value.document.id;

    const [saved, published] = await Promise.all([
      saveTenantDocumentDraft(ctx, { documentId, title: 'Privacy', content: '# Revised' }, { documents, ids, clock }),
      publishTenantDocument(ctx, { documentId }, { documents, clock }),
    ]);

    expect(saved.ok).toBe(true);
    expect(published.ok).toBe(true);
    expect(await documents.listVersions('tenant-1', documentId)).toMatchObject([
      { version: 1, content: '# Revised', publishedAt: NOW },
    ]);
    const [version] = created.value.versions;
    expect(await documents.findPublishedVersionById('tenant-1', version?.id ?? '')).toMatchObject({
      document: { status: 'published' }, version: { content: '# Revised', publishedAt: NOW },
    });
  });

  it('creates one next draft for two overlapping saves after a publication', async () => {
    const documents = new InMemoryTenantDocumentRepository();
    const ids = sequence();
    const created = await createTenantDocument(ctx, { slug: 'privacy', title: 'Privacy', content: '# First' }, { documents, ids, clock });
    if (!created.ok) throw new Error('The document was not created');
    const documentId = created.value.document.id;
    await publishTenantDocument(ctx, { documentId }, { documents, clock });

    const saves = await Promise.all(['# Second', '# Revised second'].map((content) =>
      saveTenantDocumentDraft(ctx, { documentId, title: 'Privacy', content }, { documents, ids, clock })
    ));

    expect(saves.map(({ ok: succeeded }) => succeeded)).toEqual([true, true]);
    expect(await documents.listVersions('tenant-1', documentId)).toMatchObject([
      { version: 1, content: '# First', publishedAt: NOW },
      { version: 2, content: '# Revised second', publishedAt: null },
    ]);
  });

  it('appends consent wording versions only when wording or document evidence changes', async () => {
    const documents = new InMemoryTenantDocumentRepository();
    const definitions = new InMemoryConsentDefinitionRepository(documents);
    await definitions.create('tenant-1', definition, version);
    const ids = sequence();

    const unchanged = await updateMarketingConsentDefinition(ctx, {
      definitionId: definition.id, label: version.label, doubleOptIn: false,
      footerLabel: 'Newsletter',
      documentRef: definition.documentRef, status: 'active',
    }, { definitions, ids, clock });
    expect(unchanged.ok && unchanged.value.versions).toHaveLength(1);
    expect(unchanged.ok && unchanged.value.definition.footerLabel).toBe('Newsletter');

    const changed = await updateMarketingConsentDefinition(ctx, {
      definitionId: definition.id, label: 'Send me product news', doubleOptIn: false,
      footerLabel: null,
      documentRef: definition.documentRef, status: 'active',
    }, { definitions, ids, clock });
    expect(changed.ok).toBe(true);
    if (!changed.ok) return;
    expect(changed.value.versions.map((entry) => entry.label)).toEqual([
      'Send me the newsletter',
      'Send me product news',
    ]);

    const created = await createTenantDocument(ctx, { slug: 'privacy', title: 'Privacy', content: '# Policy' }, { documents, ids, clock });
    if (!created.ok) throw new Error(created.error.message);
    const documentId = created.value.document.id;
    const referToDocument = () => updateMarketingConsentDefinition(ctx, {
      definitionId: definition.id, label: 'Send me product news', doubleOptIn: true,
      documentRef: { mode: 'hosted', documentId }, status: 'active',
    }, { definitions, ids, clock });
    expect(await referToDocument()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await definitions.findById('tenant-1', definition.id)).toEqual(changed.value.definition);

    const published = await publishTenantDocument(ctx, { documentId }, { documents, clock });
    if (!published.ok) throw new Error(published.error.message);
    expect(await referToDocument()).toMatchObject({ ok: true, value: { versions: [{ version: 1 }, { version: 2 }, {
      version: 3, label: 'Send me product news',
      documentVersionRef: { mode: 'hosted', documentVersionId: published.value.versions[0]?.id },
    }] } });
  });

  it.each(['url', 'hosted'] as const)('stores the wording of two overlapping consent updates with a %s document', async (mode) => {
    const documents = new InMemoryTenantDocumentRepository();
    const definitions = new InMemoryConsentDefinitionRepository(documents);
    await definitions.create('tenant-1', definition, version);
    const ids = sequence();
    const created = await createTenantDocument(ctx, { slug: 'privacy', title: 'Privacy', content: '# Policy' }, { documents, ids, clock });
    if (!created.ok) throw new Error(created.error.message);
    const documentId = created.value.document.id;
    await publishTenantDocument(ctx, { documentId }, { documents, clock });
    const documentRef = mode === 'hosted' ? { mode, documentId } : definition.documentRef;

    const updates = await Promise.all(['Second', 'Third'].map((label) => updateMarketingConsentDefinition(ctx, {
      definitionId: definition.id, label, doubleOptIn: false, footerLabel: `${label} footer`, documentRef, status: 'active',
    }, { definitions, ids, clock })));

    expect(updates).toMatchObject([
      { ok: true, value: { definition: { footerLabel: 'Second footer' }, versions: [{ version: 1 }, { version: 2, label: 'Second' }] } },
      { ok: true, value: { definition: { footerLabel: 'Third footer' }, versions: [{ version: 1 }, { version: 2 }, { version: 3, label: 'Third' }] } },
    ]);
    expect(await definitions.listVersions('tenant-1', definition.id)).toMatchObject([
      { version: 1, label: version.label }, { version: 2, label: 'Second' }, { version: 3, label: 'Third' },
    ]);
    expect(await definitions.findById('tenant-1', definition.id)).toMatchObject({ footerLabel: 'Third footer' });
  });

  it('validates layout slots, audience definitions, and campaign edit locks', async () => {
    const layouts = new InMemoryEmailLayoutRepository();
    const ids = sequence();
    const missingSlot = await saveEmailLayout(ctx, { name: 'Broken', bodyHtml: '<main>No content</main>' }, { layouts, ids, clock });
    const validLayout = await saveEmailLayout(ctx, {
      name: 'Newsletter', bodyHtml: '<html><body>{{{content}}}</body></html>',
    }, { layouts, ids, clock });
    expect(missingSlot.ok).toBe(false);
    expect(validLayout.ok).toBe(true);

    const definitions = new InMemoryConsentDefinitionRepository();
    await definitions.create('tenant-1', definition, version);
    const audience = new InMemoryMarketingAudienceRepository([
      { memberId: 'member-1', email: 'member@example.test', displayName: null, productIds: ['product-1'] },
    ]);
    const preview = await previewMarketingAudience(ctx, {
      consentDefinitionId: definition.id, productIds: ['product-1'],
    }, { definitions, audience });
    expect(preview).toEqual({ ok: true, value: { count: 1 } });

    const campaigns = new InMemoryCampaignRepository([campaign('running')]);
    const locked = await updateMarketingCampaign(ctx, {
      campaignId: 'campaign-1', name: 'Changed', subject: 'Changed', bodyHtml: '<p>Changed</p>',
      consentDefinitionId: definition.id, productIds: [], layoutId: null,
    }, { campaigns, definitions, layouts });
    expect(locked.ok).toBe(false);

    const editableCampaigns = new InMemoryCampaignRepository([campaign('draft')]);
    const updated = await updateMarketingCampaign(ctx, {
      campaignId: 'campaign-1', name: 'Changed', subject: 'Changed',
      bodyHtml: '<h1>Hello</h1>', bodyText: null, replyTo: null, bodySource: '# Hello',
      consentDefinitionId: definition.id, productIds: [], layoutId: null,
    }, { campaigns: editableCampaigns, definitions, layouts });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.value.campaign.bodySource).toBe('# Hello');
      expect(updated.value.campaign.bodyHtml).toBe('<h1>Hello</h1>');
    }
  });

  it('derives readiness from credentials and onboarding state instead of persisted flags', async () => {
    const settings: TenantSesSettings = {
      tenantId: 'tenant-1', fromAddress: 'news@tenant.test', fromName: 'Tenant', identity: 'tenant.test',
      replyTo: null, identityVerifiedAt: NOW, identityCheckedAt: NOW, identityCheckError: null,
      configurationSet: null, snsTopicArn: 'arn:topic',
      snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null,
      trackingEnabled: false,
      autoPauseOnCritical: false,
      webhookToken: 'webhook_token_123456789012345', quotaRatePerSec: 10, quotaDaily: 1000,
      quotaSentLast24Hours: 0,
      quotaRefreshedAt: NOW, inSandbox: false, webhookVerifiedAt: NOW, footerLegalName: 'Tenant Ltd',
      footerAddress: 'Street 1, Warsaw', broadcastsEnabled: false,
      reputationAlertStatus: null, reputationAlertedAt: null,
    };
    const repository = new InMemoryTenantSesSettingsRepository([settings]);
    const secrets = secretRepository(['ses.accessKeyId', 'ses.secretAccessKey', 'ses.region']);
    const pool = {
      usage: async () => ({ sent: 0, reserved: 0 }),
      reserve: async () => true,
      settle: async () => undefined,
      recordCapExemptSend: async () => undefined,
    };
    const read = await getTenantSesMarketingSettings(ctx, { webhookBaseUrl: async () => 'https://tenant.test/api/webhooks/ses' }, withWorkspaceEmailTransport({
      settings: repository, secrets, pool, snsDeliveries,
    }));
    expect(read.ok && read.value.settings?.broadcastsEnabled).toBe(false);
    await repository.upsert('tenant-1', { ...settings, configurationSet: 'marketing' });
    const configured = await getTenantSesMarketingSettings(ctx, {
      webhookBaseUrl: async () => 'https://tenant.test/api/webhooks/ses',
    }, withWorkspaceEmailTransport({ settings: repository, secrets, pool, snsDeliveries }));
    expect(configured.ok && configured.value.settings?.broadcastsEnabled).toBe(true);

    const sandboxed = await updateTenantSesMarketingSettings(ctx, {
      fromAddress: settings.fromAddress, fromName: settings.fromName, identity: settings.identity,
      configurationSet: 'marketing', snsTopicArn: settings.snsTopicArn,
      trackingEnabled: true,
      autoPauseOnCritical: true,
      footerLegalName: settings.footerLegalName, footerAddress: settings.footerAddress,
    }, withWorkspaceEmailTransport({
      settings: new InMemoryTenantSesSettingsRepository([{ ...settings, inSandbox: true }]), secrets,
      tokens: { nextToken: () => 'webhook_token_123456789012345' }, clock,
      webhookBaseUrl: async () => 'https://tenant.test/api/webhooks/ses',
      pool,
      snsDeliveries,
    }));
    expect(sandboxed.ok && sandboxed.value.settings?.broadcastsEnabled).toBe(false);
    expect(sandboxed.ok && sandboxed.value.settings?.trackingEnabled).toBe(true);
    expect(sandboxed.ok && sandboxed.value.settings?.autoPauseOnCritical).toBe(true);

    const changedIdentity = await updateTenantSesMarketingSettings(ctx, {
      fromAddress: settings.fromAddress,
      fromName: settings.fromName,
      identity: 'new-identity.tenant.test',
      configurationSet: null,
      snsTopicArn: settings.snsTopicArn,
      trackingEnabled: false,
      autoPauseOnCritical: false,
      footerLegalName: settings.footerLegalName,
      footerAddress: settings.footerAddress,
    }, withWorkspaceEmailTransport({
      settings: new InMemoryTenantSesSettingsRepository([settings]),
      secrets,
      tokens: { nextToken: () => 'webhook_token_123456789012345' },
      clock,
      webhookBaseUrl: async () => 'https://tenant.test/api/webhooks/ses',
      pool,
      snsDeliveries,
    }));
    expect(changedIdentity).toMatchObject({
      ok: true,
      value: {
        settings: {
          replyTo: null, identityVerifiedAt: null,
          identityCheckedAt: null,
          broadcastsEnabled: false,
        },
      },
    });

    expect(await updateTenantSesMarketingSettings(ctx, {
      fromAddress: settings.fromAddress, fromName: settings.fromName, identity: settings.identity,
      configurationSet: null, snsTopicArn: settings.snsTopicArn,
      trackingEnabled: true,
      autoPauseOnCritical: false,
      footerLegalName: settings.footerLegalName, footerAddress: settings.footerAddress,
    }, withWorkspaceEmailTransport({
      settings: repository, secrets,
      tokens: { nextToken: () => 'webhook_token_123456789012345' }, clock,
      webhookBaseUrl: async () => 'https://tenant.test/api/webhooks/ses',
      pool,
      snsDeliveries,
    }))).toMatchObject({ ok: false, error: { code: 'validation' } });

    const unrefreshed = await updateTenantSesMarketingSettings(ctx, {
      fromAddress: settings.fromAddress, fromName: settings.fromName, identity: settings.identity,
      configurationSet: null, snsTopicArn: settings.snsTopicArn,
      trackingEnabled: false,
      autoPauseOnCritical: false,
      footerLegalName: settings.footerLegalName, footerAddress: settings.footerAddress,
    }, withWorkspaceEmailTransport({
      settings: new InMemoryTenantSesSettingsRepository(), secrets,
      tokens: { nextToken: () => 'webhook_token_123456789012345' }, clock,
      webhookBaseUrl: async () => 'https://tenant.test/api/webhooks/ses',
      pool,
      snsDeliveries,
    }));
    expect(unrefreshed).toMatchObject({
      ok: true,
      value: {
        settings: {
          replyTo: null, identityVerifiedAt: null,
          inSandbox: true,
          quotaRefreshedAt: null,
          broadcastsEnabled: false,
        },
      },
    });
  });

  it('keeps the SNS subscription state only while the topic ARN stays the same', async () => {
    const stored: TenantSesSettings = {
      tenantId: 'tenant-1', fromAddress: 'news@tenant.test', fromName: 'Tenant', identity: 'tenant.test',
      replyTo: null, identityVerifiedAt: NOW, identityCheckedAt: NOW, identityCheckError: null,
      configurationSet: 'marketing', snsTopicArn: 'arn:topic',
      snsSubscriptionEndpoint: 'https://tenant.test/api/webhooks/ses/webhook_token_123456789012345',
      snsSubscriptionConfirmedAt: NOW,
      trackingEnabled: false, autoPauseOnCritical: false,
      webhookToken: 'webhook_token_123456789012345', quotaRatePerSec: 10, quotaDaily: 1000,
      quotaSentLast24Hours: 0, quotaRefreshedAt: NOW, inSandbox: false, webhookVerifiedAt: NOW,
      footerLegalName: 'Tenant Ltd', footerAddress: 'Street 1, Warsaw', broadcastsEnabled: false,
      reputationAlertStatus: null, reputationAlertedAt: null,
    };
    const secrets = secretRepository(['ses.accessKeyId', 'ses.secretAccessKey', 'ses.region']);
    const pool = {
      usage: async () => ({ sent: 0, reserved: 0 }),
      reserve: async () => true,
      settle: async () => undefined,
      recordCapExemptSend: async () => undefined,
    };
    const save = (snsTopicArn: string | null) => updateTenantSesMarketingSettings(ctx, {
      fromAddress: stored.fromAddress, fromName: stored.fromName, identity: stored.identity,
      configurationSet: stored.configurationSet, snsTopicArn,
      trackingEnabled: false, autoPauseOnCritical: false,
      footerLegalName: stored.footerLegalName, footerAddress: stored.footerAddress,
    }, withWorkspaceEmailTransport({
      settings: new InMemoryTenantSesSettingsRepository([stored]), secrets,
      tokens: { nextToken: () => 'webhook_token_123456789012345' }, clock,
      webhookBaseUrl: async () => 'https://tenant.test/api/webhooks/ses',
      pool,
      snsDeliveries,
    }));

    expect(await save(stored.snsTopicArn)).toMatchObject({
      ok: true,
      value: {
        settings: {
          snsSubscriptionEndpoint: stored.snsSubscriptionEndpoint,
          snsSubscriptionConfirmedAt: NOW,
        },
      },
    });
    expect(await save('arn:other-topic')).toMatchObject({
      ok: true,
      value: {
        settings: {
          snsSubscriptionEndpoint: null,
          snsSubscriptionConfirmedAt: null,
        },
      },
    });
  });

  it('flags a subscribed endpoint that no longer matches the tenant webhook address', async () => {
    const stored: TenantSesSettings = {
      tenantId: 'tenant-1', fromAddress: 'news@tenant.test', fromName: 'Tenant', identity: 'tenant.test',
      replyTo: null, identityVerifiedAt: NOW, identityCheckedAt: NOW, identityCheckError: null,
      configurationSet: 'marketing', snsTopicArn: 'arn:topic',
      snsSubscriptionEndpoint: 'https://apex.test/api/webhooks/ses/webhook_token_123456789012345',
      snsSubscriptionConfirmedAt: NOW,
      trackingEnabled: false, autoPauseOnCritical: false,
      webhookToken: 'webhook_token_123456789012345', quotaRatePerSec: 10, quotaDaily: 1000,
      quotaSentLast24Hours: 0, quotaRefreshedAt: NOW, inSandbox: false, webhookVerifiedAt: NOW,
      footerLegalName: 'Tenant Ltd', footerAddress: 'Street 1, Warsaw', broadcastsEnabled: false,
      reputationAlertStatus: null, reputationAlertedAt: null,
    };
    const read = (settings: TenantSesSettings) => getTenantSesMarketingSettings(
      ctx,
      { webhookBaseUrl: async () => 'https://tenant.test/api/webhooks/ses' },
      withWorkspaceEmailTransport({
        settings: new InMemoryTenantSesSettingsRepository([settings]),
        secrets: secretRepository(['ses.accessKeyId', 'ses.secretAccessKey', 'ses.region']),
        pool: {
          usage: async () => ({ sent: 0, reserved: 0 }),
          reserve: async () => true,
          settle: async () => undefined,
          recordCapExemptSend: async () => undefined,
        },
        snsDeliveries,
      }),
    );

    expect(await read(stored)).toMatchObject({
      ok: true,
      value: {
        webhookUrl: 'https://tenant.test/api/webhooks/ses/webhook_token_123456789012345',
        webhookEndpointStale: true,
      },
    });
    expect(await read({
      ...stored,
      snsSubscriptionEndpoint: 'https://tenant.test/api/webhooks/ses/webhook_token_123456789012345',
    })).toMatchObject({ ok: true, value: { webhookEndpointStale: false } });
  });

  it('reads secrets once and requires sender identity for SMTP and Resend readiness', async () => {
    const stored = secretRepository([
      'smtp.host',
      'smtp.port',
      'smtp.user',
      'smtp.password',
      'smtp.secure',
      'resend.apiKey',
    ]);
    let secretReads = 0;
    const secrets: TenantSecretRepository = {
      ...stored,
      listByTenant: async (tenantId) => {
        secretReads += 1;
        return stored.listByTenant(tenantId);
      },
    };
    const pool = {
      usage: async () => ({ sent: 0, reserved: 0 }),
      reserve: async () => true,
      settle: async () => undefined,
      recordCapExemptSend: async () => undefined,
    };
    const settings = new InMemoryTenantSesSettingsRepository();

    const missingIdentity = await getTenantSesMarketingSettings(
      ctx,
      { webhookBaseUrl: async () => 'https://tenant.test/api/webhooks/ses' },
      withWorkspaceEmailTransport({ settings, secrets, pool, snsDeliveries }),
    );

    expect(missingIdentity).toMatchObject({
      ok: true,
      value: { smtpConfigured: false, resendConfigured: false },
    });
    expect(secretReads).toBe(1);

    const configured = await updateTenantSesMarketingSettings(ctx, {
      fromAddress: 'news@tenant.test',
      fromName: 'Tenant',
      identity: 'tenant.test',
      configurationSet: null,
      snsTopicArn: null,
      trackingEnabled: false,
      autoPauseOnCritical: false,
      footerLegalName: 'Tenant Ltd',
      footerAddress: 'Street 1, Warsaw',
    }, withWorkspaceEmailTransport({
      settings,
      secrets,
      tokens: { nextToken: () => 'webhook_token_123456789012345' },
      clock,
      webhookBaseUrl: async () => 'https://tenant.test/api/webhooks/ses',
      pool,
      snsDeliveries,
    }));

    expect(configured).toMatchObject({
      ok: true,
      value: { smtpConfigured: true, resendConfigured: true },
    });
    expect(secretReads).toBe(2);
  });

  it('fences organization SES resources to workspace-owned names, region and account while requiring organization ownership for sender changes', async () => {
    const settings = new InMemoryTenantSesSettingsRepository();
    const orgSecrets = {
      'ses.accessKeyId': ok('AKIAORG'),
      'ses.secretAccessKey': ok('org-secret'),
      'ses.region': ok('eu-central-1'),
    };
    let claimedSenderIdentities: string[] = [];
    let verifiedWorkspaceDomains: string[] = ['tenant.test', 'brand.tenant.test'];
    const bundle = async (): Promise<EmailTransportBundle> => ({
      source: 'organization',
      settings: await settings.findByTenant('tenant-1'),
      secrets: orgSecrets,
      claimedSenderIdentities,
      verifiedWorkspaceDomains,
    });
    const emailTransport = {
      read: async () => bundle(),
      status: async () => emailTransportStatus(await bundle()),
    };
    const pool = {
      usage: async () => ({ sent: 0, reserved: 0 }),
      reserve: async () => true,
      settle: async () => undefined,
      recordCapExemptSend: async () => undefined,
    };
    let orgSuspended = false;
    let orgOwnerIds = new Set<string>(['staff-1']);
    const organizationSenderAccess = {
      workspaceEmailSources: {
        read: async () => ({
          organization: { id: 'org-1', slug: 'holding', name: 'Holding', suspended: orgSuspended },
          source: 'organization' as const,
          settings: await settings.findByTenant('tenant-1'),
          organizationSecrets: {},
          claimedSenderIdentities,
          verifiedWorkspaceDomains,
        }),
      },
      organizationMembers: {
        find: async (_organizationId: string, userId: string) => orgOwnerIds.has(userId)
          ? { id: 'm-1', organizationId: 'org-1', userId, role: 'owner' as const, createdAt: NOW, createdByUserId: 'op' }
          : null,
      },
    };
    const baseDepsWithoutOrgAccess = {
      settings,
      emailTransport,
      tokens: { nextToken: () => 'webhook_token_123456789012345' },
      clock,
      webhookBaseUrl: async () => 'https://tenant.test/api/webhooks/ses',
      pool,
      snsDeliveries,
    };
    const baseDeps = { ...baseDepsWithoutOrgAccess, organizationSenderAccess };
    const baseInput = {
      fromAddress: 'news@tenant.test',
      fromName: 'Tenant',
      identity: 'tenant.test',
      configurationSet: null,
      snsTopicArn: null,
      trackingEnabled: false,
      autoPauseOnCritical: false,
      footerLegalName: 'Tenant Ltd',
      footerAddress: 'Street 1, Warsaw',
    };

    const nonOrgAdminCtx = {
      ...ctx,
      identity: { ...ctx.identity, userId: 'ws-admin', staffRole: 'admin' as const },
    };
    expect(await updateTenantSesMarketingSettings(nonOrgAdminCtx, baseInput, baseDeps))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await updateTenantSesMarketingSettings(ctx, baseInput, baseDepsWithoutOrgAccess))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });

    expect(await updateTenantSesMarketingSettings(ctx, {
      ...baseInput,
      configurationSet: 'together-other-tenant',
    }, baseDeps)).toMatchObject({ ok: false, error: { code: 'validation' } });

    for (const badTopic of [
      'arn:aws:sns:eu-central-1:123456789012:together-other-tenant',
      'arn:aws:sns:us-east-1:123456789012:together-tenant-1',
      'arn:aws:sns:eu-central-1:12345:together-tenant-1',
      'arn:aws-evil:sns:eu-central-1:123456789012:together-tenant-1',
    ]) {
      expect(await updateTenantSesMarketingSettings(ctx, {
        ...baseInput,
        snsTopicArn: badTopic,
      }, baseDeps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }

    const owned = await updateTenantSesMarketingSettings(ctx, {
      ...baseInput,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
    }, baseDeps);
    expect(owned).toMatchObject({
      ok: true,
      value: {
        credentialsConfigured: true,
        settings: {
          configurationSet: 'together-tenant-1',
          snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
        },
      },
    });

    expect(await updateTenantSesMarketingSettings(ctx, {
      ...baseInput,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:999999999999:together-tenant-1',
    }, baseDeps)).toMatchObject({ ok: false, error: { code: 'validation' } });

    expect(await updateTenantSesMarketingSettings(nonOrgAdminCtx, {
      ...baseInput,
      configurationSet: 'together-tenant-1',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
      fromName: 'Updated Display Name',
      footerLegalName: 'Updated Ltd',
    }, baseDeps)).toMatchObject({ ok: true, value: { settings: { fromName: 'Updated Display Name', footerLegalName: 'Updated Ltd' } } });

    expect(await updateTenantSesMarketingSettings(nonOrgAdminCtx, {
      ...baseInput,
      configurationSet: null,
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-tenant-1',
    }, baseDeps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    expect(await updateTenantSesMarketingSettings(nonOrgAdminCtx, {
      ...baseInput,
      configurationSet: 'together-tenant-1',
      snsTopicArn: null,
    }, baseDeps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    expect(await updateTenantSesMarketingSettings(nonOrgAdminCtx, {
      ...baseInput,
      fromAddress: 'ceo@holding.example.test',
      identity: 'holding.example.test',
    }, baseDeps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    expect(await updateTenantSesMarketingSettings(nonOrgAdminCtx, {
      ...baseInput,
      fromAddress: 'other@tenant.test',
    }, baseDeps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    orgSuspended = true;
    expect(await updateTenantSesMarketingSettings(ctx, {
      ...baseInput,
      fromAddress: 'news@mail.tenant.test',
      identity: 'mail.tenant.test',
    }, baseDeps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    orgSuspended = false;

    const unverifiedOwnerCtx = {
      ...ctx,
      identity: { ...ctx.identity, emailVerified: false },
    };
    expect(await updateTenantSesMarketingSettings(unverifiedOwnerCtx, {
      ...baseInput,
      fromAddress: 'news@mail.tenant.test',
      identity: 'mail.tenant.test',
    }, baseDeps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    const impersonatedOwnerCtx = {
      ...ctx,
      impersonation: {
        id: 'imp-1',
        actorUserId: 'staff-1',
        actorEmail: 'owner@tenant.test',
        actorName: 'Owner',
        actorStaffRole: 'owner' as const,
        subjectMemberId: 'member-1',
        subjectName: 'Member',
        expiresAt: NOW,
      },
    };
    expect(await updateTenantSesMarketingSettings(impersonatedOwnerCtx, {
      ...baseInput,
      fromAddress: 'news@mail.tenant.test',
      identity: 'mail.tenant.test',
    }, baseDeps)).toMatchObject({ ok: false, error: { code: 'impersonation_read_only' } });

    for (const invalidFromName of ['Bad <ceo@holding.example.test>', 'Bad\r\nHeader', 'ceo@holding.example.test', 'A'.repeat(121)]) {
      expect(await updateTenantSesMarketingSettings(ctx, {
        ...baseInput,
        fromName: invalidFromName,
      }, baseDeps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }

    expect(await updateTenantSesMarketingSettings(ctx, {
      ...baseInput,
      fromAddress: 'ceo@holding.example.test',
      identity: 'holding.example.test',
    }, baseDeps)).toMatchObject({ ok: false, error: { code: 'validation' } });

    claimedSenderIdentities = ['brand.tenant.test'];
    expect(await updateTenantSesMarketingSettings(ctx, {
      ...baseInput,
      fromAddress: 'news@brand.tenant.test',
      identity: 'brand.tenant.test',
    }, baseDeps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    claimedSenderIdentities = [];
    verifiedWorkspaceDomains = ['tenant.test', 'brand.tenant.test'];

    orgOwnerIds = new Set(['staff-1']);
    expect(await updateTenantSesMarketingSettings(ctx, {
      ...baseInput,
      fromAddress: 'news@mail.tenant.test',
      identity: 'mail.tenant.test',
    }, baseDeps)).toMatchObject({ ok: true, value: { settings: { fromAddress: 'news@mail.tenant.test', identity: 'mail.tenant.test' } } });
  });

  it('returns configuration_changed when the e-mail source or SES state shifts before persisting sender settings', async () => {
    const settings = new InMemoryTenantSesSettingsRepository();
    const capturedExpectations: TenantSesVerificationExpectation[] = [];
    const guardedSettings: TenantSesSettingsRepository = {
      findByTenant: (tenantId) => settings.findByTenant(tenantId),
      findByWebhookToken: (webhookToken) => settings.findByWebhookToken(webhookToken),
      upsert: (tenantId, value) => settings.upsert(tenantId, value),
      upsertIfSesStateMatches: async (_tenantId, _value, expected) => {
        capturedExpectations.push(expected);
        return null;
      },
      updateQuotaIfSesStateMatches: (tenantId, quota, expected) => settings.updateQuotaIfSesStateMatches(tenantId, quota, expected),
    };
    const pool = {
      usage: async () => ({ sent: 0, reserved: 0 }),
      reserve: async () => true,
      settle: async () => undefined,
      recordCapExemptSend: async () => undefined,
    };
    const bundle: EmailTransportBundle = {
      source: 'workspace',
      settings: null,
      secrets: {},
      sesStateFingerprint: 'fp-before-switch',
    };
    const result = await updateTenantSesMarketingSettings(ctx, {
      fromAddress: 'news@tenant.test',
      fromName: 'Tenant',
      identity: 'tenant.test',
      configurationSet: null,
      snsTopicArn: null,
      trackingEnabled: false,
      autoPauseOnCritical: false,
      footerLegalName: 'Tenant Ltd',
      footerAddress: 'Street 1, Warsaw',
    }, {
      settings: guardedSettings,
      emailTransport: {
        read: async () => bundle,
        status: async () => emailTransportStatus(bundle),
      },
      tokens: { nextToken: () => 'webhook_token_123456789012345' },
      clock,
      webhookBaseUrl: async () => 'https://tenant.test/api/webhooks/ses',
      pool,
      snsDeliveries,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'configuration_changed' } } });
    expect(capturedExpectations).toEqual([{
      source: 'workspace',
      sesStateFingerprint: 'fp-before-switch',
      identity: null,
      fromAddress: null,
    }]);
    expect(await settings.findByTenant('tenant-1')).toBeNull();
  });
});
