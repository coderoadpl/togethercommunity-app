import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { production779b7198Audit, production779b7198Secret } from '#core/domain/organization-stripe-rollback-fixture.js';

import { ok, type StripeMode } from '#core/domain/index.js';
import type { OrganizationCtx } from '#core/server/context.js';
import type { PaymentProvider, SecretCrypto, TenantSecretRepository } from '#core/server/ports.js';
import { configureOrganizationStripe } from '#core/server/usecases/organization-stripe.js';

import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createOrganizationStripeRepository } from './organization-stripe.js';
import { createTenantSecretRepository } from './repositories.js';
import * as schema from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const production779b7198PaymentConfig = async (
  tenantId: string, deps: { tenantSecrets: TenantSecretRepository; secretCrypto?: SecretCrypto }, mode: StripeMode = 'live',
) => {
  const [key, webhookSecret] = await Promise.all([
    deps.tenantSecrets.findByKey(tenantId, mode === 'test' ? 'stripe.testRestrictedKey' : 'stripe.restrictedKey'),
    deps.tenantSecrets.findByKey(tenantId, mode === 'test' ? 'stripe.testWebhookSecret' : 'stripe.webhookSecret'),
  ]);
  if (key === null || webhookSecret === null) return ok({ stripeConfigured: false });
  const decrypted = deps.secretCrypto?.decrypt(key);
  const stripeModeFromKey = (value: string) => value.startsWith('rk_test_') ? 'test' : value.startsWith('rk_live_') ? 'live' : null;
  const stripeKeyModeConflicts = (value: string) => { const detected = stripeModeFromKey(value); return detected !== null && detected !== mode; };
  const conflicts = decrypted !== undefined && decrypted.ok && stripeKeyModeConflicts(decrypted.value);
  return ok({ stripeConfigured: !conflicts });
};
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

  it('reads the real configuration producer with the production validators, ignores endpoint storage and fails closed for an inheriting workspace without own rows', async () => {
    let next = 0;
    const payment: PaymentProvider = {
      probeOrganizationStripePermissions: async () => ok([{ resource: 'Webhook Endpoints', permission: 'write', status: 'ok' }]),
      configureOrganizationWebhook: async ({ mode }) => ok({ webhookEndpointId: `we_${mode}`, webhookSecret: `whsec_${mode}`, apiVersion: '2025-09-30.clover' }),
      checkOrganizationWebhookEndpoint: async () => ok({ accessible: true }), deleteOrganizationWebhookEndpoint: async () => ok({ deleted: true }),
      createCheckoutSession: async () => { throw new Error('unused'); }, expireCheckoutSession: async () => { throw new Error('unused'); },
      cancelSubscription: async () => { throw new Error('unused'); }, verifyWebhookEvent: async () => { throw new Error('unused'); }, test: async () => { throw new Error('unused'); },
    };
    const ctx: OrganizationCtx = { identity: { userId: 'owner', email: 'owner@example.test', emailVerified: true }, membership: { organizationId: 'org-1', role: 'owner', organizationStatus: 'active' } };
    for (const mode of ['live', 'test'] as const) {
      expect(await configureOrganizationStripe(ctx, { organizationId: 'org-1', mode, restrictedKey: `rk_${mode}_private_value` }, {
        organizationStripe: createOrganizationStripeRepository(database.db), payment, secretCrypto: crypto,
        clock: { nowIso: () => at }, ids: { nextId: () => `id-${++next}` }, appBaseUrl: 'https://platform.example.test', logger: { error: () => undefined },
      })).toMatchObject({ ok: true });
      await database.db.insert(schema.tenantConfigSources).values({ tenantId: 'acme', configGroup: `payments_${mode}`, source: 'organization', updatedAt: at, updatedByUserId: 'owner' });
    }
    expect(await database.db.select().from(schema.organizationStripeEndpoints)).toHaveLength(2);
    const queries: { sql: string; params: unknown[] }[] = [];
    const pool = new pg.Pool({ connectionString: database.url });
    try {
      const db = drizzle(pool, { schema, logger: { logQuery: (sql, params) => { queries.push({ sql, params }); } } });
      const secrets = await db.select().from(schema.organizationSecrets).where(eq(schema.organizationSecrets.organizationId, 'org-1'));
      const audits = await db.select().from(schema.organizationAuditEvents).where(eq(schema.organizationAuditEvents.organizationId, 'org-1'));
      expect(secrets).toHaveLength(2);
      expect(audits).toHaveLength(2);
      for (const row of secrets) expect(production779b7198Secret.safeParse(row).success).toBe(true);
      for (const row of audits) expect(production779b7198Audit.safeParse(row).success).toBe(true);
      expect(secrets.map((row) => row.key).sort()).toEqual(['stripe.restrictedKey', 'stripe.testRestrictedKey']);
      expect(audits.every((row) => row.kind === 'stripe.credential_configured')).toBe(true);
      for (const mode of ['live', 'test'] as const) {
        queries.length = 0;
        expect(await production779b7198PaymentConfig('acme', {
          tenantSecrets: createTenantSecretRepository(db), secretCrypto: crypto,
        }, mode)).toEqual(ok({ stripeConfigured: false }));
        const keys = mode === 'live' ? ['stripe.restrictedKey', 'stripe.webhookSecret'] : ['stripe.testRestrictedKey', 'stripe.testWebhookSecret'];
        expect(queries).toHaveLength(2);
        expect(queries.map((query) => query.params)).toEqual(keys.map((key) => ['acme', key, 1]));
        for (const query of queries) {
          expect(query.sql).toContain('from "tenant_secrets"');
          expect(query.sql).toContain('"tenant_id" = $1');
          expect(query.sql).toContain('"key" = $2');
          expect(query.sql).not.toContain('organization_stripe_endpoints');
        }
      }
    } finally { await pool.end(); }
  });
});
