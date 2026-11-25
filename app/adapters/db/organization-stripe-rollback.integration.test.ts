import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ok } from '#core/domain/index.js';
import type { OrganizationCtx } from '#core/server/context.js';
import type { PaymentProvider } from '#core/server/ports.js';
import { configureOrganizationStripe, removeOrganizationStripeMode } from '#core/server/usecases/organization-stripe.js';

import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createOrganizationStripeRepository } from './organization-stripe.js';
import { createTenantSecretRepository } from './repositories.js';
import * as schema from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const production779b7198SecretKeys = [
  'stripe.restrictedKey', 'stripe.testRestrictedKey', 'ifirma.invoiceApiKey', 'ifirma.username',
  'ksef.token', 'ksef.contextNip', 'ksef.test.token', 'ksef.test.contextNip', 'ses.accessKeyId',
  'ses.secretAccessKey', 'ses.region', 'smtp.host', 'smtp.port', 'smtp.user', 'smtp.password',
  'smtp.secure', 'resend.apiKey', 'shipx.organizationId', 'shipx.token', 'telemetry.mongodb',
] as const;
const production779b7198AuditKinds = [
  'organization.created', 'organization.updated', 'member.added', 'member.role_changed', 'member.removed',
  'workspace.created', 'workspace.linked', 'workspace.unlinked', 'config_source.changed', 'secret.set', 'secret.deleted',
  'stripe.credential_configured', 'invoicing.series_cutover', 'api_key.created', 'api_key.revoked',
] as const;

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string';
const nonEmpty = (value: unknown): boolean => text(value) && value.length > 0;
const nullableId = (value: unknown): boolean => value === null || nonEmpty(value);
const listed = (values: readonly string[], value: unknown): boolean => values.some((item) => item === value);
const utcDateTime = (value: unknown): boolean => {
  if (!text(value) || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?Z$/.test(value)) return false;
  const time = new Date(value);
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === value.slice(0, 10);
};
const auditValue = (value: unknown): boolean => value === null || text(value) || typeof value === 'boolean' ||
  (typeof value === 'number' && !Number.isNaN(value)) || (Array.isArray(value) && value.every(text));

const production779b7198SecretParses = (row: unknown): boolean => record(row) && nonEmpty(row['id']) && nonEmpty(row['organizationId']) &&
  listed(production779b7198SecretKeys, row['key']) && [row['ciphertext'], row['iv'], row['authTag'], row['maskedPreview']].every(text) &&
  utcDateTime(row['updatedAt']);
const production779b7198AuditParses = (row: unknown): boolean => record(row) && nonEmpty(row['id']) && nonEmpty(row['organizationId']) &&
  listed(production779b7198AuditKinds, row['kind']) && nonEmpty(row['actorUserId']) && nonEmpty(row['actorEmail']) &&
  [row['actorKeyId'], row['subjectTenantId'], row['subjectUserId']].every(nullableId) &&
  record(row['data']) && Object.values(row['data']).every(auditValue) && utcDateTime(row['at']);
const at = '2026-11-25T12:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 26).toString('base64'));

describe('organization Stripe rollback to production 779b7198', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  beforeAll(async () => {
    database = await createTestDatabase('together_orgstripe_rollback_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
    await database.db.insert(schema.organizations).values({ id: 'org-1', slug: 'holding', name: 'Holding', createdAt: at, updatedAt: at });
    await database.db.insert(schema.organizationMembers).values({ id: 'owner-membership', organizationId: 'org-1', userId: 'owner', role: 'owner', createdAt: at, createdByUserId: 'operator' });
    await database.db.insert(schema.tenants).values({ id: 'acme', slug: 'acme', name: 'Acme', organizationId: 'org-1', createdAt: at });
  });
  afterAll(async () => { await database?.close(); });

  it('produces compatible organization secret and audit rows without storing workspace payment credentials', async () => {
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
      await db.insert(schema.tenantConfigSources).values({ tenantId: 'acme', configGroup: `payments_${mode}`, source: 'organization', updatedAt: at, updatedByUserId: 'owner' });
    }
    expect(await db.select().from(schema.organizationStripeEndpoints)).toHaveLength(2);
    const secrets = await db.select().from(schema.organizationSecrets).where(eq(schema.organizationSecrets.organizationId, 'org-1'));
    const orgAudits = () => db.select().from(schema.organizationAuditEvents).where(eq(schema.organizationAuditEvents.organizationId, 'org-1'));
    const audits = await orgAudits();
    expect(secrets).toHaveLength(2);
    expect(audits).toHaveLength(2);
    for (const row of secrets) expect(production779b7198SecretParses(row)).toBe(true);
    for (const row of audits) expect(production779b7198AuditParses(row)).toBe(true);
    expect(secrets.map((row) => row.key).sort()).toEqual(['stripe.restrictedKey', 'stripe.testRestrictedKey']);
    expect(audits.every((row) => row.kind === 'stripe.credential_configured')).toBe(true);
    const sources = await db.select().from(schema.tenantConfigSources).where(eq(schema.tenantConfigSources.tenantId, 'acme'));
    expect(sources).toHaveLength(2);
    const tenantSecrets = createTenantSecretRepository(db);
    for (const { tenantId, source, configGroup } of sources) {
      expect(source).toBe('organization');
      const keys = configGroup === 'payments_live' ? ['stripe.restrictedKey', 'stripe.webhookSecret'] as const : ['stripe.testRestrictedKey', 'stripe.testWebhookSecret'] as const;
      for (const key of keys) expect(await tenantSecrets.findByKey(tenantId, key)).toBeNull();
    }

    await db.delete(schema.tenantConfigSources).where(and(eq(schema.tenantConfigSources.tenantId, 'acme'), eq(schema.tenantConfigSources.configGroup, 'payments_test')));
    expect(await removeOrganizationStripeMode(ctx, { organizationId: 'org-1', mode: 'test' }, deps)).toEqual(ok({ removed: true }));
    const deletions = (await orgAudits()).filter((row) => row.kind === 'secret.deleted');
    expect(deletions).toHaveLength(1);
    expect(production779b7198AuditParses(deletions[0])).toBe(true);
    expect(deletions[0]?.data).toEqual({ key: 'stripe.testRestrictedKey', group: 'payments_test' });
  });
});
