import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { OrganizationStripeWebhookReader } from '#core/server/ports.js';
import { checkStripeWebhookSource } from '#core/server/usecases/stripe-webhook-source.js';

import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createOrganizationStripeWebhookReader } from './organization-stripe-webhook.js';
import { createPaymentSourceReader } from './payment-source.js';
import { members, memberSubscriptions, orders, organizationSecrets, organizations, organizationStripeEndpoints, products, productPrices, providerCustomerOwners, tenantConfigSources, tenants } from './schema.js';
import { createStripeWebhookSourcePort } from './stripe-webhook-source.js';
import { createTestDatabase } from './test-database-name.js';

const at = '2026-11-25T12:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 21).toString('base64'));
const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';

describe('organization webhook ownership and endpoint readiness', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  beforeAll(async () => {
    database = await createTestDatabase('together_orgstripe_routing_test', databaseUrl);
    await database.db.insert(organizations).values(['org-a', 'org-b', 'org-corrupt'].map((id) => ({ id, slug: id, name: id, createdAt: at, updatedAt: at })));
    const workspaces = [
      { id: 'a', organizationId: 'org-a', inherit: true }, { id: 'a2', organizationId: 'org-a', inherit: true },
      { id: 'own', organizationId: 'org-a', inherit: false }, { id: 'b', organizationId: 'org-b', inherit: true },
      { id: 'corrupt', organizationId: 'org-corrupt', inherit: true }, { id: 'unlinked', organizationId: null, inherit: true },
    ];
    for (const workspace of workspaces) {
      const tenantId = workspace.id;
      await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: tenantId, organizationId: workspace.organizationId, createdAt: at });
      if (workspace.inherit) for (const mode of ['live', 'test'] as const) await database.db.insert(tenantConfigSources).values({ tenantId, configGroup: `payments_${mode}`, source: 'organization', updatedAt: at, updatedByUserId: 'owner' });
      await database.db.insert(members).values({ id: 'member', tenantId, userId: `user-${tenantId}`, email: `${tenantId}@example.test`, externalCustomerIds: { stripe: `cus_legacy_${tenantId}` }, createdAt: at });
      await database.db.insert(products).values({ id: 'product', tenantId, slug: 'product', title: 'Product', description: '', priceCents: 4900, currency: 'PLN', createdAt: at });
      await database.db.insert(productPrices).values({ id: `price-${tenantId}`, tenantId, productId: 'product', kind: 'recurring', interval: 'month', amountCents: 4900, currency: 'PLN', createdAt: at });
      await database.db.insert(providerCustomerOwners).values({ tenantId, provider: 'stripe', customerId: `cus_${tenantId}`, memberId: 'member', createdAt: at });
      for (const mode of ['live', 'test'] as const) {
        await database.db.insert(orders).values({ id: `order-${tenantId}-${mode}`, tenantId, memberId: 'member', productId: 'product', kind: 'one_time', status: 'paid', amountCents: 4900, currency: 'PLN', provider: 'stripe', mode, providerObjectIds: { paymentIntent: `pi_${tenantId}_${mode}`, charge: `ch_shared_${mode}` }, createdAt: at });
        await database.db.insert(memberSubscriptions).values({ id: `sub-${tenantId}-${mode}`, tenantId, memberId: 'member', productId: 'product', priceId: `price-${tenantId}`, provider: 'stripe', providerSubscriptionId: `sub_${tenantId}_${mode}`, mode, status: 'active', currentPeriodEnd: at, createdAt: at, updatedAt: at });
      }
    }
    for (const organizationId of ['org-a', 'org-b', 'org-corrupt']) await database.db.insert(organizationSecrets).values({
      id: `${organizationId}-key`, organizationId, key: 'stripe.restrictedKey', ...crypto.encrypt('rk_live_organization'), maskedPreview: '••••tion', updatedAt: at,
    });
    await database.db.insert(organizationStripeEndpoints).values(['org-a', 'org-corrupt'].map((organizationId) => ({
      organizationId, mode: 'live' as const, endpointId: `we_${organizationId}`, ...crypto.encrypt('whsec_current'),
      apiVersion: '2025-09-30.clover', updatedAt: at, updatedByUserId: 'owner',
    })));
    await database.db.update(organizationStripeEndpoints).set({ authTag: Buffer.alloc(16).toString('base64') }).where(eq(organizationStripeEndpoints.organizationId, 'org-corrupt'));
  });
  afterAll(async () => { await database?.close(); });

  const admission = (tenantId: string, organizationId: string, mode: 'live' | 'test') => checkStripeWebhookSource(tenantId, {
    endpoint: { kind: 'organization', organizationId }, mode, stripeWebhookSource: createStripeWebhookSourcePort(database.db), secretCrypto: crypto,
  }, { nowIso: () => at });
  const findOwners = (organizationId: string, mode: 'live' | 'test', ids: Parameters<OrganizationStripeWebhookReader['findOwners']>[2]) =>
    createOrganizationStripeWebhookReader(database.db).findOwners(organizationId, mode, ids, (tenantId) => admission(tenantId, organizationId, mode));

  it('requires the workspace link and the inherited group on the requested organization and mode', async () => {
    expect(await admission('a', 'org-a', 'live')).toBe(true);
    for (const tenantId of ['b', 'own', 'unlinked', 'missing']) expect(await admission(tenantId, 'org-a', 'live')).toBe(false);
    expect(await admission('a', 'org-b', 'live')).toBe(false);
  });

  it.each(['paymentIntent', 'subscription', 'customer', 'legacy-customer'])('bounds %s ownership to this organization and inheriting workspaces', async (kind) => {
    const ids = (id: string) => kind === 'paymentIntent' ? { paymentIntent: `pi_${id}_live` }
      : kind === 'subscription' ? { subscription: `sub_${id}_live` }
      : { customer: `cus_${kind === 'legacy-customer' ? 'legacy_' : ''}${id}` };
    expect(await findOwners('org-a', 'live', ids('a'))).toEqual(['a']);
    for (const tenantId of ['b', 'own', 'unlinked', 'missing']) expect(await findOwners('org-a', 'live', ids(tenantId))).toEqual([]);
    expect(await findOwners('org-b', 'live', ids('a'))).toEqual([]);
  });

  it('uses the stored subscription before other references when selecting eligible owners', async () => {
    const ids = { customer: 'cus_a', charge: 'ch_shared_live' };
    expect(await findOwners('org-a', 'live', { ...ids, subscription: 'sub_a2_live' })).toEqual(['a2']);
    expect((await findOwners('org-a', 'live', ids)).sort()).toEqual(['a', 'a2']);
  });

  it('returns both eligible workspaces with the same stored subscription', async () => {
    const providerSubscriptionId = 'sub_shared_live';
    await database.db.insert(memberSubscriptions).values(['a', 'a2'].map((tenantId) => ({
      id: `sub-shared-${tenantId}`, tenantId, memberId: 'member', productId: 'product', priceId: `price-${tenantId}`,
      provider: 'stripe' as const, providerSubscriptionId, mode: 'live' as const, status: 'active' as const,
      currentPeriodEnd: at, createdAt: at, updatedAt: at,
    })));
    expect((await findOwners('org-a', 'live', { subscription: providerSubscriptionId })).sort()).toEqual(['a', 'a2']);
  });

  it('returns both eligible owners rather than choosing one and keeps stored payment modes separate', async () => {
    expect((await findOwners('org-a', 'live', { charge: 'ch_shared_live' })).sort()).toEqual(['a', 'a2']);
    expect(await findOwners('org-a', 'test', { paymentIntent: 'pi_a_live', subscription: 'sub_a_live' })).toEqual([]);
    expect(await findOwners('org-a', 'test', { paymentIntent: 'pi_a_test', subscription: 'sub_a_test' })).toEqual(['a']);
    expect(await findOwners('org-a', 'live', {})).toEqual([]);
  });

  it('requires a usable key before reporting endpoint readiness in the same mode', async () => {
    await database.db.insert(organizationStripeEndpoints).values({
      organizationId: 'org-b', mode: 'test', endpointId: 'we_org_b_test', ...crypto.encrypt('whsec_test'),
      apiVersion: '2025-09-30.clover', updatedAt: at, updatedByUserId: 'owner',
    });
    expect(await createPaymentSourceReader(database.db, crypto).read('b', 'test'))
      .toEqual({ source: 'organization', keyPresent: false, keyMode: null, webhookReady: false });
  });

  it.each(['unreadable', 'wrong-mode', 'invalid-prefix'])('refuses readiness for a %s key even with a readable endpoint', async (failure) => {
    const organizationId = `org-${failure}`;
    const tenantId = `tenant-${failure}`;
    await database.db.insert(organizations).values({ id: organizationId, slug: organizationId, name: organizationId, createdAt: at, updatedAt: at });
    await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: tenantId, organizationId, createdAt: at });
    await database.db.insert(tenantConfigSources).values({ tenantId, configGroup: 'payments_live', source: 'organization', updatedAt: at, updatedByUserId: 'owner' });
    const key = crypto.encrypt(failure === 'wrong-mode' ? 'rk_test_wrong_mode' : 'invalid-key');
    if (failure === 'unreadable') key.ciphertext = 'unreadable';
    await database.db.insert(organizationSecrets).values({ id: `${organizationId}-key`, organizationId, key: 'stripe.restrictedKey', ...key, maskedPreview: '••••', updatedAt: at });
    await database.db.insert(organizationStripeEndpoints).values({ organizationId, mode: 'live', endpointId: `we_${failure}`, ...crypto.encrypt('whsec_current'), apiVersion: '2025-09-30.clover', updatedAt: at, updatedByUserId: 'owner' });
    expect(await createPaymentSourceReader(database.db, crypto).read(tenantId, 'live')).toMatchObject({ source: 'organization', keyPresent: true, webhookReady: false });
  });

  it('reports readiness only for a readable current endpoint of this organization and mode', async () => {
    const reader = createPaymentSourceReader(database.db, crypto);
    expect(await reader.read('a', 'live')).toEqual({ source: 'organization', keyPresent: true, keyMode: 'live', webhookReady: true });
    expect(await reader.read('a', 'test')).toEqual({ source: 'organization', keyPresent: false, keyMode: null, webhookReady: false });
    expect(await reader.read('b', 'live')).toMatchObject({ source: 'organization', webhookReady: false });
    expect(await reader.read('corrupt', 'live')).toMatchObject({ source: 'organization', webhookReady: false });
    expect(await reader.read('unlinked', 'live')).toMatchObject({ source: 'organization', webhookReady: false });
    expect(await reader.read('own', 'live')).toEqual({ source: 'workspace' });
    const [before] = await database.db.select().from(organizationStripeEndpoints).where(and(eq(organizationStripeEndpoints.organizationId, 'org-a'), eq(organizationStripeEndpoints.mode, 'live')));
    expect(before?.endpointId).toBe('we_org-a');
  });
});
