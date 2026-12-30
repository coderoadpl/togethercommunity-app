import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { EMAIL_TRANSPORT_KEYS, organizationAuditEventSchema, tenantAuditEventSchema, type Identity } from '#core/domain/index.js';
import type { Ctx, OrganizationCtx } from '#core/server/context.js';
import type { WorkspaceEmailSourceChange } from '#core/server/ports.js';
import { restoreWorkspaceEmailSource, switchOrganizationWorkspaceEmailSource, type WorkspaceEmailSourceDeps } from '#core/server/usecases/workspace-email-source.js';

import { createEffectiveEmailTransport } from '../crypto/effective-email-transport.js';
import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createEffectiveTenantConfigReader } from './organizations.js';
import { createMarketingDeliveryTransaction } from './marketing-delivery-transactions.js';
import { createCampaignRepository } from './marketing-repositories.js';
import {
  campaigns,
  campaignSends,
  consentDefinitions,
  marketingOutbox,
  organizationAuditEvents,
  organizationMembers,
  organizationSecrets,
  organizations,
  tenantAdmins,
  tenantAuditEvents,
  tenantConfigSources,
  tenantDomains,
  tenants,
  tenantSesSettings,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';
import { createWorkspaceEmailSourceRepository } from './workspace-email-source.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const at = '2026-12-18T12:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 31).toString('base64'));

const SES_VALUES = { 'ses.accessKeyId': 'AKIAORGANIZATION', 'ses.secretAccessKey': 'organization-secret', 'ses.region': 'eu-central-1' } as const;

describe('workspace e-mail source repository', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let sequence = 0;

  beforeAll(async () => {
    database = await createTestDatabase('together_email_source_test', databaseUrl);
  });

  afterAll(async () => {
    await database?.close();
  });

  const fixture = async (options: { status?: 'active' | 'suspended'; inherited?: boolean; verifiedDomain?: boolean } = {}) => {
    sequence += 1;
    const organizationId = `org-mail-${sequence}`;
    const tenantId = `studio-${sequence}`;
    const owner = `${organizationId}-owner`;
    const workspaceOwner = `${tenantId}-owner`;
    const domain = `studio-${sequence}.example.test`;
    await database.db.insert(organizations).values({ id: organizationId, slug: organizationId, name: `Organization ${sequence}`, status: options.status ?? 'active', maxWorkspaces: 5, createdAt: at, updatedAt: at });
    await database.db.insert(organizationMembers).values({ id: `${organizationId}-member`, organizationId, userId: owner, role: 'owner', createdAt: at, createdByUserId: 'operator' });
    await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: tenantId, organizationId, createdAt: at });
    await database.db.insert(tenantAdmins).values({ id: `${tenantId}-grant`, tenantId, userId: workspaceOwner, role: 'owner' });
    if (options.verifiedDomain !== false) {
      await database.db.insert(tenantDomains).values({
        id: `${tenantId}-domain`, tenantId, domain, kind: 'custom', verified: true, verifiedAt: at, createdAt: at,
      });
    }
    await database.db.insert(tenantSesSettings).values({
      tenantId, fromAddress: `hello@${domain}`, fromName: 'Studio', identity: domain,
      webhookToken: `${tenantId}-webhook-token-123456`, identityVerifiedAt: at, configurationSet: 'together-own-account',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-own-account', webhookVerifiedAt: at, trackingEnabled: true,
      quotaRefreshedAt: at, inSandbox: false, broadcastsEnabled: true,
    });
    await database.db.insert(organizationSecrets).values(Object.entries(SES_VALUES).map(([key, value]) => ({
      id: `${organizationId}-${key}`, organizationId, key, ...crypto.encrypt(value), maskedPreview: '***', updatedAt: at,
    })));
    if (options.inherited === true) {
      await database.db.insert(tenantConfigSources).values({ tenantId, configGroup: 'email_transport', source: 'organization', updatedAt: at, updatedByUserId: owner });
    }
    let next = 0;
    const deps: WorkspaceEmailSourceDeps = {
      workspaceEmailSources: createWorkspaceEmailSourceRepository(database.db),
      emailTransport: createEffectiveEmailTransport(createEffectiveTenantConfigReader(database.db), crypto),
      secretCrypto: crypto,
      clock: { nowIso: () => at },
      ids: { nextId: () => `${tenantId}-event-${++next}` },
    };
    const octx: OrganizationCtx = {
      identity: { userId: owner, email: `${owner}@example.test`, emailVerified: true },
      membership: { organizationId, role: 'owner', organizationStatus: 'active' },
    };
    const identity: Identity = {
      userId: workspaceOwner, email: `${workspaceOwner}@example.test`, name: 'Owner', emailVerified: true, image: null,
      tenantAccess: 'staff', tenantId, tenantSlug: tenantId, tenantName: tenantId, staffRole: 'owner', staffGrantSource: 'direct',
      memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: null,
    };
    const ctx: Ctx = { identity };
    return { organizationId, tenantId, domain, owner, workspaceOwner, deps, octx, ctx };
  };

  const sourceOf = async (tenantId: string) => (await database.db.select().from(tenantConfigSources)
    .where(and(eq(tenantConfigSources.tenantId, tenantId), eq(tenantConfigSources.configGroup, 'email_transport'))))[0]?.source ?? 'workspace';

  const settingsOf = async (tenantId: string) => (await database.db.select().from(tenantSesSettings).where(eq(tenantSesSettings.tenantId, tenantId)))[0];

  it('switches to the organization, resets the account-bound SES state and audits both sides', async () => {
    const h = await fixture();
    const result = await switchOrganizationWorkspaceEmailSource(h.octx, { organizationId: h.organizationId, tenantId: h.tenantId, source: 'organization' }, h.deps);
    expect(result).toMatchObject({ ok: true, value: { changed: true, transport: {
      source: 'organization', inheritedSesAvailable: true, credentialsConfigured: true, emailSendingConfigured: false,
    } } });
    expect(await sourceOf(h.tenantId)).toBe('organization');
    expect(await settingsOf(h.tenantId)).toMatchObject({
      fromName: 'Studio', fromAddress: `hello@${h.domain}`, identity: h.domain,
      identityVerifiedAt: null, configurationSet: null, snsTopicArn: null, webhookVerifiedAt: null,
      trackingEnabled: false, quotaRefreshedAt: null, inSandbox: true, broadcastsEnabled: false,
    });
    const bundle = await h.deps.emailTransport.read(h.tenantId);
    for (const key of EMAIL_TRANSPORT_KEYS.filter((key) => key.startsWith('ses.'))) expect(bundle.secrets[key]).toBeDefined();
    const organizationAudit = (await database.db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.subjectTenantId, h.tenantId)))
      .map((row) => organizationAuditEventSchema.parse(row));
    expect(organizationAudit).toEqual([expect.objectContaining({
      kind: 'config_source.changed', actorUserId: h.owner, data: { group: 'email_transport', from: 'workspace', to: 'organization' }, at,
    })]);
    const tenantAudit = (await database.db.select().from(tenantAuditEvents).where(eq(tenantAuditEvents.tenantId, h.tenantId)))
      .map((row) => tenantAuditEventSchema.parse({ ...row, subjectLabel: null }));
    expect(tenantAudit).toEqual([expect.objectContaining({ kind: 'config_source.changed', reason: 'email_transport:workspace->organization' })]);
  });

  it('lets a direct workspace owner restore the workspace source', async () => {
    const h = await fixture({ inherited: true });
    expect(await restoreWorkspaceEmailSource(h.ctx, { source: 'workspace' }, h.deps)).toMatchObject({ ok: true, value: { changed: true, transport: { source: 'workspace' } } });
    expect(await sourceOf(h.tenantId)).toBe('workspace');
    expect((await settingsOf(h.tenantId))?.identityVerifiedAt).toBeNull();
    expect(await restoreWorkspaceEmailSource(h.ctx, { source: 'workspace' }, h.deps)).toMatchObject({ ok: true, value: { changed: false } });
  });

  it('fails closed for a suspended organization and keeps the workspace source', async () => {
    const h = await fixture({ status: 'suspended' });
    expect(await switchOrganizationWorkspaceEmailSource(h.octx, { organizationId: h.organizationId, tenantId: h.tenantId, source: 'organization' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await sourceOf(h.tenantId)).toBe('workspace');
  });

  it('refuses the switch when incomplete organization credentials leave no usable transport', async () => {
    const h = await fixture();
    await database.db.delete(organizationSecrets).where(and(eq(organizationSecrets.organizationId, h.organizationId), eq(organizationSecrets.key, 'ses.region')));
    expect(await switchOrganizationWorkspaceEmailSource(h.octx, { organizationId: h.organizationId, tenantId: h.tenantId, source: 'organization' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_email_unconfigured' } } });
    expect(await sourceOf(h.tenantId)).toBe('workspace');
  });

  const change = (h: Awaited<ReturnType<typeof fixture>>, overrides: Partial<WorkspaceEmailSourceChange> = {}): WorkspaceEmailSourceChange => ({
    organizationId: h.organizationId, source: 'organization', expectedSource: 'workspace',
    actor: { side: 'organization', userId: h.owner }, expectedOrganizationSecrets: {},
    expectedSender: { fromName: 'Studio', fromAddress: `hello@${h.domain}`, identity: h.domain },
    organizationAudit: { id: `${h.tenantId}-manual-org`, kind: 'config_source.changed', actorUserId: h.owner, actorEmail: 'owner@example.test', actorKeyId: null, subjectTenantId: h.tenantId, subjectUserId: null, at },
    tenantAudit: { id: `${h.tenantId}-manual-tenant`, kind: 'config_source.changed', actorUserId: h.owner, actorEmail: 'owner@example.test', subjectMemberId: null, at },
    ...overrides,
  });

  it('re-checks the organization credentials and sender inside the transaction', async () => {
    const h = await fixture();
    const repository = createWorkspaceEmailSourceRepository(database.db);
    const snapshot = await repository.read(h.tenantId);
    expect(await repository.change(h.tenantId, change(h))).toEqual({ status: 'configuration_changed' });
    expect(await repository.change(h.tenantId, change(h, {
      expectedOrganizationSecrets: snapshot.organizationSecrets,
      expectedSender: { fromName: 'Studio', fromAddress: `other@${h.domain}`, identity: h.domain },
    }))).toEqual({ status: 'configuration_changed' });
    expect(await repository.change(h.tenantId, change(h, { expectedSource: 'organization', expectedOrganizationSecrets: snapshot.organizationSecrets }))).toEqual({ status: 'configuration_changed' });
    expect(await sourceOf(h.tenantId)).toBe('workspace');
    expect(await repository.change(h.tenantId, change(h, { expectedOrganizationSecrets: snapshot.organizationSecrets }))).toEqual({ status: 'changed' });
    expect(await sourceOf(h.tenantId)).toBe('organization');
  });

  it('requires organization ownership and the link to the named organization', async () => {
    const h = await fixture();
    const repository = createWorkspaceEmailSourceRepository(database.db);
    const snapshot = await repository.read(h.tenantId);
    expect(await repository.change(h.tenantId, change(h, { actor: { side: 'organization', userId: 'someone-else' }, expectedOrganizationSecrets: snapshot.organizationSecrets })))
      .toEqual({ status: 'organization_owner_required' });
    expect(await repository.change(h.tenantId, change(h, { organizationId: 'org-elsewhere', expectedOrganizationSecrets: snapshot.organizationSecrets })))
      .toEqual({ status: 'not_in_organization' });
    expect(await repository.change(h.tenantId, change(h, { source: 'workspace', expectedSource: 'organization', actor: { side: 'workspace', userId: h.workspaceOwner } })))
      .toEqual({ status: 'unchanged' });
    expect(await sourceOf(h.tenantId)).toBe('workspace');
  });

  it('refuses a workspace-side restore by anyone without a direct owner grant', async () => {
    const h = await fixture({ inherited: true });
    const repository = createWorkspaceEmailSourceRepository(database.db);
    expect(await repository.change(h.tenantId, change(h, { source: 'workspace', expectedSource: 'organization', actor: { side: 'workspace', userId: h.owner } })))
      .toEqual({ status: 'workspace_owner_required' });
    expect(await sourceOf(h.tenantId)).toBe('organization');
  });

  it('reads sender identities claimed by other inheriting workspaces into the snapshot even before verification and blocks unowned, SMTP-only and sibling-claimed switches', async () => {
    const h = await fixture({ inherited: true });
    await database.db.update(tenantSesSettings).set({ identityVerifiedAt: null }).where(eq(tenantSesSettings.tenantId, h.tenantId));
    const sibling = `${h.tenantId}-sibling`;
    await database.db.insert(tenants).values({ id: sibling, slug: sibling, name: sibling, organizationId: h.organizationId, createdAt: at });
    await database.db.insert(tenantDomains).values({
      id: `${sibling}-domain`, tenantId: sibling, domain: `sub.${h.domain}`, kind: 'custom', verified: true, verifiedAt: at, createdAt: at,
    });
    await database.db.insert(tenantSesSettings).values({
      tenantId: sibling, fromAddress: `news@sub.${h.domain}`, fromName: 'Sibling', identity: `sub.${h.domain}`,
      webhookToken: `${sibling}-webhook-token-123456`, identityVerifiedAt: at,
    });
    expect((await createWorkspaceEmailSourceRepository(database.db).read(sibling)).claimedSenderIdentities).toEqual([h.domain]);
    expect((await createWorkspaceEmailSourceRepository(database.db).readInOrganization(sibling, 'org-elsewhere'))).toBeNull();
    expect(await switchOrganizationWorkspaceEmailSource(h.octx, { organizationId: h.organizationId, tenantId: sibling, source: 'organization' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_email_unconfigured' } } });
    expect(await sourceOf(sibling)).toBe('workspace');

    const unowned = await fixture({ verifiedDomain: false });
    expect(await switchOrganizationWorkspaceEmailSource(unowned.octx, { organizationId: unowned.organizationId, tenantId: unowned.tenantId, source: 'organization' }, unowned.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_email_unconfigured' } } });
    const unownedRepo = createWorkspaceEmailSourceRepository(database.db);
    const unownedSnapshot = await unownedRepo.read(unowned.tenantId);
    expect(await unownedRepo.change(unowned.tenantId, change(unowned, { expectedOrganizationSecrets: unownedSnapshot.organizationSecrets })))
      .toEqual({ status: 'configuration_changed' });
    expect(await sourceOf(unowned.tenantId)).toBe('workspace');

    const smtpOnly = await fixture();
    await database.db.delete(organizationSecrets).where(eq(organizationSecrets.organizationId, smtpOnly.organizationId));
    const nonSesOrgSecrets = [
      ['smtp.host', 'relay.example.test'],
      ['smtp.port', '465'],
      ['smtp.user', 'mailer'],
      ['smtp.password', 'secret-pass'],
      ['smtp.secure', 'true'],
      ['resend.apiKey', 're_org_key'],
    ] as const;
    await database.db.insert(organizationSecrets).values(nonSesOrgSecrets.map(([key, value]) => ({
      id: `${smtpOnly.organizationId}-${key}`, organizationId: smtpOnly.organizationId, key,
      ...crypto.encrypt(value), maskedPreview: '***', updatedAt: at,
    })));
    expect(await switchOrganizationWorkspaceEmailSource(smtpOnly.octx, { organizationId: smtpOnly.organizationId, tenantId: smtpOnly.tenantId, source: 'organization' }, smtpOnly.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_email_unconfigured' } } });
    expect(await sourceOf(smtpOnly.tenantId)).toBe('workspace');
  });

  it('returns unchanged when a standalone workspace direct owner restores workspace source', async () => {
    sequence += 1;
    const tenantId = `solo-mail-${sequence}`;
    const owner = `${tenantId}-owner`;
    await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: tenantId, createdAt: at });
    await database.db.insert(tenantAdmins).values({ id: `${tenantId}-grant`, tenantId, userId: owner, role: 'owner' });
    let next = 0;
    const deps: WorkspaceEmailSourceDeps = {
      workspaceEmailSources: createWorkspaceEmailSourceRepository(database.db),
      emailTransport: createEffectiveEmailTransport(createEffectiveTenantConfigReader(database.db), crypto),
      secretCrypto: crypto,
      clock: { nowIso: () => at },
      ids: { nextId: () => `${tenantId}-event-${++next}` },
    };
    const ctx: Ctx = {
      identity: {
        userId: owner, email: `${owner}@example.test`, name: 'Owner', emailVerified: true, image: null,
        tenantAccess: 'staff', tenantId, tenantSlug: tenantId, tenantName: tenantId, staffRole: 'owner', staffGrantSource: 'direct',
        memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: null,
      },
    };
    expect(await restoreWorkspaceEmailSource(ctx, { source: 'workspace' }, deps))
      .toMatchObject({ ok: true, value: { changed: false, transport: { source: 'workspace' } } });
  });

  it('refuses switching in either direction while a marketing campaign is running or outbox delivery is pending', async () => {
    const h = await fixture();
    await database.db.insert(consentDefinitions).values({
      id: `${h.tenantId}-consent`, tenantId: h.tenantId, key: 'newsletter', kind: 'optional_marketing',
      channel: 'email', documentRef: { mode: 'url', url: 'https://studio.example.test/privacy' },
      status: 'active', createdAt: at, updatedAt: at,
    });
    await database.db.insert(campaigns).values({
      id: `${h.tenantId}-camp`, tenantId: h.tenantId, name: 'Launch', subject: 'Hello', bodyHtml: '<p>Hi</p>',
      bodySource: '<p>Hi</p>', consentDefinitionId: `${h.tenantId}-consent`, status: 'running', createdAt: at,
    });
    expect(await switchOrganizationWorkspaceEmailSource(h.octx, { organizationId: h.organizationId, tenantId: h.tenantId, source: 'organization' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'email_delivery_in_progress' } } });
    expect(await sourceOf(h.tenantId)).toBe('workspace');

    await database.db.update(campaigns).set({ status: 'finished' }).where(eq(campaigns.id, `${h.tenantId}-camp`));
    await database.db.insert(campaignSends).values({
      id: `${h.tenantId}-send`, tenantId: h.tenantId, campaignId: `${h.tenantId}-camp`, source: 'broadcast',
      email: 'member@studio.example.test', subject: 'Hello', status: 'pending', createdAt: at,
    });
    await database.db.insert(marketingOutbox).values({
      id: `${h.tenantId}-outbox`, tenantId: h.tenantId, campaignSendId: `${h.tenantId}-send`,
      status: 'pending', nextAttemptAt: at, createdAt: at, updatedAt: at,
    });
    for (const status of ['pending', 'dispatching', 'retry'] as const) {
      await database.db.update(marketingOutbox).set({ status }).where(eq(marketingOutbox.id, `${h.tenantId}-outbox`));
      expect(await switchOrganizationWorkspaceEmailSource(h.octx, { organizationId: h.organizationId, tenantId: h.tenantId, source: 'organization' }, h.deps))
        .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'email_delivery_in_progress' } } });
    }

    await database.db.update(marketingOutbox).set({ status: 'sent' }).where(eq(marketingOutbox.id, `${h.tenantId}-outbox`));
    expect(await switchOrganizationWorkspaceEmailSource(h.octx, { organizationId: h.organizationId, tenantId: h.tenantId, source: 'organization' }, h.deps))
      .toMatchObject({ ok: true, value: { changed: true, transport: { source: 'organization' } } });

    await database.db.update(marketingOutbox).set({ status: 'retry' }).where(eq(marketingOutbox.id, `${h.tenantId}-outbox`));
    expect(await restoreWorkspaceEmailSource(h.ctx, { source: 'workspace' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'email_delivery_in_progress' } } });
    expect(await sourceOf(h.tenantId)).toBe('organization');

    await database.db.update(marketingOutbox).set({ status: 'failed' }).where(eq(marketingOutbox.id, `${h.tenantId}-outbox`));
    expect(await restoreWorkspaceEmailSource(h.ctx, { source: 'workspace' }, h.deps))
      .toMatchObject({ ok: true, value: { changed: true, transport: { source: 'workspace' } } });
  });

  it('serializes concurrent campaign start and outbox enqueue against email_transport switches on the workspace row lock', async () => {
    const h = await fixture();
    await database.db.insert(consentDefinitions).values({
      id: `${h.tenantId}-consent`, tenantId: h.tenantId, key: 'newsletter', kind: 'optional_marketing',
      channel: 'email', documentRef: { mode: 'url', url: 'https://studio.example.test/privacy' },
      status: 'active', createdAt: at, updatedAt: at,
    });
    await database.db.insert(campaigns).values({
      id: `${h.tenantId}-camp-race`, tenantId: h.tenantId, name: 'Race', subject: 'Hello', bodyHtml: '<p>Hi</p>',
      bodySource: '<p>Hi</p>', consentDefinitionId: `${h.tenantId}-consent`, status: 'scheduled', sendAt: at, createdAt: at,
    });
    const campaignRepo = createCampaignRepository(database.db);
    const scheduled = await campaignRepo.findById(h.tenantId, `${h.tenantId}-camp-race`);
    if (scheduled === null) throw new Error('Expected scheduled campaign');

    const createDeferred = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((res) => { resolve = res; });
      return { promise, resolve };
    };
    const lockAcquired = createDeferred();
    const lockReleased = createDeferred();
    const holdLock = database.db.transaction(async (tx) => {
      await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, h.tenantId)).for('no key update');
      lockAcquired.resolve();
      await lockReleased.promise;
    });
    await lockAcquired.promise;

    let campaignStarted = false;
    const startPromise = campaignRepo.transition(h.tenantId, scheduled.id, { ...scheduled, runNumber: 0 }, { status: 'running', startedAt: at })
      .then((updated) => { campaignStarted = true; return updated; });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(campaignStarted).toBe(false);
    lockReleased.resolve();
    await Promise.all([holdLock, startPromise]);
    expect(campaignStarted).toBe(true);
    expect(await switchOrganizationWorkspaceEmailSource(h.octx, { organizationId: h.organizationId, tenantId: h.tenantId, source: 'organization' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'email_delivery_in_progress' } } });

    await database.db.update(campaigns).set({ status: 'finished' }).where(eq(campaigns.id, `${h.tenantId}-camp-race`));
    const delivery = createMarketingDeliveryTransaction(database.db, crypto);
    const deliveryLockAcquired = createDeferred();
    const deliveryLockReleased = createDeferred();
    const holdDeliveryLock = database.db.transaction(async (tx) => {
      await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, h.tenantId)).for('no key update');
      deliveryLockAcquired.resolve();
      await deliveryLockReleased.promise;
    });
    await deliveryLockAcquired.promise;

    let deliveryEntered = false;
    const deliveryPromise = delivery.run(h.tenantId, async () => {
      deliveryEntered = true;
      return { ok: true as const, value: undefined };
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(deliveryEntered).toBe(false);
    deliveryLockReleased.resolve();
    await holdDeliveryLock;
    expect(await deliveryPromise).toEqual({ ok: true, value: undefined });
    expect(deliveryEntered).toBe(true);
  });
});
