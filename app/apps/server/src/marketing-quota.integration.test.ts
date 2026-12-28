import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { createEffectiveEmailTransport } from '#adapters/crypto/effective-email-transport.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSesSettingsRepository } from '#adapters/db/marketing-repositories.js';
import { createEffectiveTenantConfigReader } from '#adapters/db/organizations.js';
import { organizations, tenantConfigSources, tenantSecrets, tenantSesSettings, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { ok } from '#core/domain/index.js';

import { refreshMarketingQuota } from './marketing-quota.js';

const NOW = '2026-06-01T10:00:00.000Z';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
const crypto = createSecretCrypto(Buffer.alloc(32, 7).toString('base64'));
const quota = { ratePerSecond: 20, daily: 10000, sentLast24Hours: 15, inSandbox: false };
const barrier = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
};

beforeAll(async () => {
  database = await createTestDatabase('together_quota_refresh', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(organizations).values({ id: 'organization', slug: 'organization', name: 'Organization', createdAt: NOW, updatedAt: NOW });
  await database.db.insert(tenants).values(['sender', 'source', 'credentials', 'other', 'fresh', 'contract', 'simultaneous', 'configuration-set', 'sns-topic'].map((id) => ({
    id, slug: id, name: id, createdAt: NOW, organizationId: 'organization',
  })));
  await database.db.insert(tenantSesSettings).values(['sender', 'source', 'credentials', 'other', 'fresh', 'contract', 'simultaneous', 'configuration-set', 'sns-topic'].map((tenantId) => ({
    tenantId, fromAddress: 'sender@example.test', fromName: 'Original name', identity: 'example.test',
    webhookToken: `example-webhook-token-${tenantId}`, quotaRefreshedAt: tenantId === 'fresh' ? NOW : null,
  })));
});

afterAll(async () => { await database.close(); });

const deps = () => ({
  sesSettings: createTenantSesSettingsRepository(database.db),
  emailTransport: createEffectiveEmailTransport(createEffectiveTenantConfigReader(database.db), crypto),
  credentials: { resolve: async () => ok({ accessKeyId: 'example-access', secretAccessKey: 'example-secret', region: 'us-east-1' }) },
  clock: { nowIso: () => NOW },
});

it('keeps sender edits made while the quota request is in flight', async () => {
  const { promise: entered, resolve: enter } = barrier();
  const { promise: released, resolve: release } = barrier();
  const refresh = refreshMarketingQuota('sender', { ...deps(), quotaReader: { read: async () => { enter(); await released; return ok(quota); } } });
  await entered;
  try {
    const settings = await deps().sesSettings.findByTenant('sender');
    if (settings === null) throw new Error('Expected sender settings');
    await deps().sesSettings.upsert('sender', { ...settings, fromName: 'Updated name', replyTo: 'reply@example.test', footerLegalName: 'Updated legal name' });
  } finally { release(); }
  await refresh;
  expect(await deps().sesSettings.findByTenant('sender')).toMatchObject({
    fromName: 'Updated name', replyTo: 'reply@example.test', footerLegalName: 'Updated legal name',
    quotaRatePerSec: 20, quotaDaily: 10000, quotaSentLast24Hours: 15, quotaRefreshedAt: NOW, inSandbox: false,
  });
  expect(await deps().sesSettings.findByTenant('other')).toMatchObject({ fromName: 'Original name', quotaRefreshedAt: null });
});

it.each(['source', 'credentials'])('skips quota persistence after the effective %s changes and continues its caller', async (tenantId) => {
  const { promise: entered, resolve: enter } = barrier();
  const { promise: released, resolve: release } = barrier();
  const continued = vi.fn();
  const refresh = refreshMarketingQuota(tenantId, { ...deps(), quotaReader: { read: async () => { enter(); await released; return ok(quota); } } }).then(continued);
  await entered;
  try {
    if (tenantId === 'source') {
      await database.db.insert(tenantConfigSources).values({ tenantId, configGroup: 'email_transport', source: 'organization', updatedAt: NOW, updatedByUserId: 'owner' });
    } else {
      await database.db.insert(tenantSecrets).values({ id: 'rotated-ses-key', tenantId, key: 'ses.accessKeyId', ...crypto.encrypt('updated-access'), maskedPreview: '***', updatedAt: NOW });
    }
  } finally { release(); }
  await refresh;
  expect(continued).toHaveBeenCalledOnce();
  expect(await deps().sesSettings.findByTenant(tenantId)).toMatchObject({ quotaRefreshedAt: null });
});

it('returns a boolean and checks the sender snapshot before saving quotas', async () => {
  const repositories = deps();
  const bundle = await repositories.emailTransport.read('contract');
  if (bundle.settings === null) throw new Error('Expected settings');
  const expected = {
    source: bundle.source, sesStateFingerprint: bundle.sesStateFingerprint,
    identity: bundle.settings.identity, fromAddress: bundle.settings.fromAddress,
    configurationSet: bundle.settings.configurationSet, snsTopicArn: bundle.settings.snsTopicArn,
  };
  const values = { quotaRatePerSec: 20, quotaDaily: 10000, quotaSentLast24Hours: 15, quotaRefreshedAt: NOW, inSandbox: false };
  expect(await repositories.sesSettings.updateQuotaIfSesStateMatches('contract', values, { ...expected, identity: 'other.example.test' })).toBe(false);
  expect(await repositories.sesSettings.findByTenant('contract')).toMatchObject({ quotaRefreshedAt: null });
  expect(await repositories.sesSettings.updateQuotaIfSesStateMatches('contract', values, expected)).toBe(true);
  expect(await repositories.sesSettings.findByTenant('contract')).toMatchObject(values);
});

it.each([
  ['configuration-set', 'configurationSet', 'example-configuration'],
  ['sns-topic', 'snsTopicArn', 'arn:aws:sns:us-east-1:123456789012:example-topic'],
] as const)('rejects a stale quota snapshot after %s changes', async (tenantId, field, value) => {
  const repositories = deps();
  const bundle = await repositories.emailTransport.read(tenantId);
  if (bundle.settings === null) throw new Error('Expected sender settings');
  const expected = {
    source: bundle.source, sesStateFingerprint: bundle.sesStateFingerprint,
    identity: bundle.settings.identity, fromAddress: bundle.settings.fromAddress,
    configurationSet: bundle.settings.configurationSet, snsTopicArn: bundle.settings.snsTopicArn,
  };
  expect(expected[field]).toBeNull();
  await repositories.sesSettings.upsert(tenantId, { ...bundle.settings, [field]: value });
  const current = await repositories.emailTransport.read(tenantId);
  expect(current).toMatchObject({
    source: expected.source, sesStateFingerprint: expected.sesStateFingerprint,
    settings: { identity: expected.identity, fromAddress: expected.fromAddress, [field]: value },
  });
  const values = { quotaRatePerSec: 20, quotaDaily: 10000, quotaSentLast24Hours: 15, quotaRefreshedAt: NOW, inSandbox: false };
  expect(await repositories.sesSettings.updateQuotaIfSesStateMatches(tenantId, values, expected)).toBe(false);
  expect(await repositories.sesSettings.findByTenant(tenantId)).toMatchObject({ [field]: value, quotaRefreshedAt: null });
});

it('allows simultaneous stale refreshes to call the provider', async () => {
  const { promise: entered, resolve: enter } = barrier();
  const { promise: released, resolve: release } = barrier();
  let calls = 0;
  const read = async () => { calls += 1; if (calls === 2) enter(); await released; return ok(quota); };
  const refreshes = Promise.all([1, 2].map(() => refreshMarketingQuota('simultaneous', { ...deps(), quotaReader: { read } })));
  await entered;
  release();
  await refreshes;
  expect(calls).toBe(2);
  expect(await deps().sesSettings.findByTenant('simultaneous')).toMatchObject({ quotaRefreshedAt: NOW });
});

it('uses a fifteen-minute freshness threshold and never reads a provider when disabled', async () => {
  const read = vi.fn(async () => ok(quota));
  await refreshMarketingQuota('fresh', { ...deps(), quotaReader: { read } });
  await refreshMarketingQuota('other', { ...deps(), quotaReader: undefined });
  expect(read).not.toHaveBeenCalled();
  await refreshMarketingQuota('fresh', { ...deps(), clock: { nowIso: () => '2026-06-01T10:15:00.000Z' }, quotaReader: { read } });
  expect(read).toHaveBeenCalledOnce();
});
