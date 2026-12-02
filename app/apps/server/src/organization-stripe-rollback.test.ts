import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createOrganizationStripeRepository } from '#adapters/db/organization-stripe.js';
import { createTenantSecretRepository } from '#adapters/db/repositories.js';
import * as schema from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { createWorkspacePaymentSourceRepository } from '#adapters/db/workspace-payment-source.js';
import { ok, organizationAuditEventSchema } from '#core/domain/index.js';
import type { OrganizationCtx } from '#core/server/context.js';
import type { PaymentProvider } from '#core/server/ports.js';
import { configureOrganizationStripe, removeOrganizationStripeMode } from '#core/server/usecases/organization-stripe.js';
import { switchOrganizationWorkspacePaymentSource } from '#core/server/usecases/workspace-payment-source.js';

// Literal copies of what release d48eaaa1 parses when it reads organization secret and audit rows (unchanged in production d07834db); importing the current schemas would prove nothing.
const previousRelease = (() => {
  const organizationAuditEventKindSchema = z.enum([
    'organization.created',
    'organization.updated',
    'member.added',
    'member.role_changed',
    'member.removed',
    'workspace.created',
    'workspace.linked',
    'workspace.unlinked',
    'config_source.changed',
    'secret.set',
    'secret.deleted',
    'stripe.credential_configured',
    'invoicing.series_cutover',
    'api_key.created',
    'api_key.revoked',
  ]);
  const auditDataValueSchema = z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(z.string()),
  ]);
  const organizationAuditEventSchema = z.object({
    id: z.string().min(1),
    organizationId: z.string().min(1),
    kind: organizationAuditEventKindSchema,
    actorUserId: z.string().min(1),
    actorEmail: z.string().min(1),
    actorKeyId: z.string().min(1).nullable(),
    subjectTenantId: z.string().min(1).nullable(),
    subjectUserId: z.string().min(1).nullable(),
    data: z.record(z.string(), auditDataValueSchema),
    at: z.string().datetime(),
  });
  const tenantSecretKeySchema = z.enum([
    'analyticsMetaCapiAccessToken',
    'stripe.restrictedKey',
    'stripe.webhookSecret',
    'stripe.webhookEndpointId',
    'stripe.testRestrictedKey',
    'stripe.testWebhookSecret',
    'stripe.testWebhookEndpointId',
    'stripe.testLastEventAt',
    'bunny.apiKey',
    'bunny.securityKey',
    's3.accessKeyId',
    's3.secretAccessKey',
    's3.configuration',
    'telemetry.mongodb',
    'ses.accessKeyId',
    'ses.secretAccessKey',
    'ses.region',
    'smtp.host',
    'smtp.port',
    'smtp.user',
    'smtp.password',
    'smtp.secure',
    'resend.apiKey',
    'ifirma.invoiceApiKey',
    'ifirma.username',
    'ksef.token',
    'ksef.contextNip',
    'ksef.test.token',
    'ksef.test.contextNip',
    'shipx.organizationId',
    'shipx.token',
    'shipx.sandbox.organizationId',
    'shipx.sandbox.token',
    'shipx.production.organizationId',
    'shipx.production.token',
  ]);
  const organizationSecretKeySchema = tenantSecretKeySchema.extract([
    'stripe.restrictedKey',
    'stripe.testRestrictedKey',
    'ifirma.invoiceApiKey',
    'ifirma.username',
    'ksef.token',
    'ksef.contextNip',
    'ksef.test.token',
    'ksef.test.contextNip',
    'ses.accessKeyId',
    'ses.secretAccessKey',
    'ses.region',
    'smtp.host',
    'smtp.port',
    'smtp.user',
    'smtp.password',
    'smtp.secure',
    'resend.apiKey',
    'shipx.organizationId',
    'shipx.token',
    'telemetry.mongodb',
  ]);
  const organizationSecretSchema = z.object({
    id: z.string().min(1),
    organizationId: z.string().min(1),
    key: organizationSecretKeySchema,
    ciphertext: z.string(),
    iv: z.string(),
    authTag: z.string(),
    maskedPreview: z.string(),
    updatedAt: z.string().datetime(),
  });
  return { organizationAuditEventSchema, organizationSecretSchema };
})();

const at = '2026-11-25T12:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 26).toString('base64'));

describe('organization Stripe rollback to d48eaaa1 and production d07834db', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  beforeAll(async () => {
    database = await createTestDatabase('together_orgstripe_rollback_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
    await database.db.insert(schema.organizations).values({ id: 'org-1', slug: 'holding', name: 'Holding', createdAt: at, updatedAt: at });
    await database.db.insert(schema.organizationMembers).values({ id: 'owner-membership', organizationId: 'org-1', userId: 'owner', role: 'owner', createdAt: at, createdByUserId: 'operator' });
    await database.db.insert(schema.tenants).values({ id: 'acme', slug: 'acme', name: 'Acme', organizationId: 'org-1', createdAt: at });
  });
  afterAll(async () => { await database?.close(); });

  it('rejects a row the previous release cannot read, so the comparison below can fail', () => {
    expect(previousRelease.organizationSecretSchema.safeParse({
      id: 'secret', organizationId: 'org-1', key: 'stripe.webhookSecret', ciphertext: '', iv: '', authTag: '', maskedPreview: '', updatedAt: at,
    }).success).toBe(false);
    expect(previousRelease.organizationAuditEventSchema.safeParse({
      id: 'audit', organizationId: 'org-1', kind: 'stripe.endpoint_configured', actorUserId: 'owner', actorEmail: 'owner@example.test',
      actorKeyId: null, subjectTenantId: null, subjectUserId: null, data: {}, at,
    }).success).toBe(false);
  });

  it('keeps organization credentials and payment switch audits readable on rollback', async () => {
    let next = 0;
    const payment: PaymentProvider = {
      probeOrganizationStripePermissions: async () => ok([{ resource: 'Webhook Endpoints', permission: 'write', status: 'ok' }]),
      configureOrganizationWebhook: async ({ mode }) => ok({ webhookEndpointId: `we_${mode}`, webhookSecret: `whsec_${mode}`, apiVersion: '2025-09-30.clover' }),
      checkOrganizationWebhookEndpoint: async () => ok({ accessible: true }), deleteOrganizationWebhookEndpoint: async () => ok({ deleted: true }),
      createCheckoutSession: async () => { throw new Error('unused'); }, expireCheckoutSession: async () => { throw new Error('unused'); },
      cancelSubscription: async () => { throw new Error('unused'); }, verifyWebhookEvent: async () => { throw new Error('unused'); }, test: async () => { throw new Error('unused'); },
    };
    const ctx: OrganizationCtx = { identity: { userId: 'owner', email: 'owner@example.test', emailVerified: true }, membership: { organizationId: 'org-1', role: 'owner', organizationStatus: 'active' } };
    const db = database.db;
    const deps = {
      organizationStripe: createOrganizationStripeRepository(db), payment, secretCrypto: crypto,
      clock: { nowIso: () => at }, ids: { nextId: () => `id-${++next}` }, appBaseUrl: 'https://platform.example.test', logger: { error: () => undefined },
    };
    for (const mode of ['live', 'test'] as const) {
      expect(await configureOrganizationStripe(ctx, { organizationId: 'org-1', mode, restrictedKey: `rk_${mode}_private_value` }, deps)).toMatchObject({ ok: true });
      expect(await switchOrganizationWorkspacePaymentSource(ctx, { organizationId: 'org-1', tenantId: 'acme', group: `payments_${mode}`, source: 'organization' }, {
        ...deps, workspacePaymentSources: createWorkspacePaymentSourceRepository(db), baseDomain: 'example.test', singleTenantMode: false,
      })).toEqual(ok({ changed: true }));
    }
    expect(await db.select().from(schema.organizationStripeEndpoints)).toHaveLength(2);
    const secrets = (await db.select().from(schema.organizationSecrets)).filter((row) => row.organizationId === 'org-1');
    const orgAudits = async () => (await db.select().from(schema.organizationAuditEvents)).filter((row) => row.organizationId === 'org-1');
    const audits = await orgAudits();
    expect(secrets).toHaveLength(2);
    expect(audits.filter((row) => row.kind === 'stripe.credential_configured')).toHaveLength(2);
    for (const row of secrets) expect(previousRelease.organizationSecretSchema.safeParse(row).success).toBe(true);
    for (const row of audits) expect(previousRelease.organizationAuditEventSchema.safeParse(row).success).toBe(true);
    expect(secrets.map((row) => row.key).sort()).toEqual(['stripe.restrictedKey', 'stripe.testRestrictedKey']);
    const switches = audits.filter((row) => row.kind === 'config_source.changed');
    expect(switches.map((row) => row.data['group']).sort()).toEqual(['payments_live', 'payments_test']);
    for (const row of switches) {
      const credentialDigest = row.data['credentialDigest'];
      expect(credentialDigest).toEqual(expect.stringMatching(/^[a-f0-9]{64}$/));
      const publicData = { group: row.data['group'], from: 'workspace', to: 'organization', sameAccountProof: false };
      expect(organizationAuditEventSchema.parse(row).data).toEqual(publicData);
      expect(previousRelease.organizationAuditEventSchema.parse(row)).toEqual({
        ...row, subjectTenantId: 'acme', data: { ...publicData, credentialDigest },
      });
    }
    const sources = (await db.select().from(schema.tenantConfigSources)).filter((row) => row.tenantId === 'acme');
    expect(sources).toHaveLength(2);
    const tenantSecrets = createTenantSecretRepository(db);
    for (const { tenantId, source, configGroup } of sources) {
      expect(source).toBe('organization');
      const keys = configGroup === 'payments_live' ? ['stripe.restrictedKey', 'stripe.webhookSecret'] as const : ['stripe.testRestrictedKey', 'stripe.testWebhookSecret'] as const;
      for (const key of keys) expect(await tenantSecrets.findByKey(tenantId, key)).toBeNull();
    }

    await db.delete(schema.tenantConfigSources);
    expect(await removeOrganizationStripeMode(ctx, { organizationId: 'org-1', mode: 'test' }, deps)).toEqual(ok({ removed: true }));
    const deletions = (await orgAudits()).filter((row) => row.kind === 'secret.deleted');
    expect(deletions).toHaveLength(1);
    expect(previousRelease.organizationAuditEventSchema.safeParse(deletions[0]).success).toBe(true);
    expect(deletions[0]?.data).toEqual({ key: 'stripe.testRestrictedKey', group: 'payments_test' });
  });
});
