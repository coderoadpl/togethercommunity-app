import { afterAll, describe, expect, it } from 'vitest';

import { generateOidcSigningKey, loadOidcSigningKeys } from '#adapters/auth/oauth2-signing.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSecretRepository } from '#adapters/db/repositories.js';
import { changeProposalDownloadDeletions, changeProposalImages, memberSubscriptions, members, productPrices, products, tenantAdmins, tenants, user } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { err, integrationUnavailable, ok } from '#core/domain/index.js';
import type { StorageProvider } from '#core/server/index.js';
import { createObjectStorageFake } from '#core/server/testing/object-storage-fake.js';

import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const baseDatabaseUrl =
  process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';

let database: Awaited<ReturnType<typeof createTestDatabase>> | undefined;

afterAll(async () => {
  await database?.close();
});

describe('createDeps', () => {
  it('builds without a keepAlive hook', async () => {
    database = await createTestDatabase('together_composition_test', baseDatabaseUrl);
    const env = envSchema.parse({
      NODE_ENV: 'test',
      DATABASE_URL: database.url,
      REALTIME_TRANSPORT: 'in-process',
      APP_BASE_URL: 'http://localhost:48730',
      BETTER_AUTH_SECRET: 'composition-secret-at-least-32-characters',
    });

    const deps = createDeps(env, { db: database.db });

    expect(deps.auth.flushAuthEmails).toEqual(expect.any(Function));
    expect(deps.developmentCustomDomainPort).toBe(env.PORT);
    for (const appEnv of ['preview', 'staging', 'production']) {
      expect(createDeps({ ...env, APP_ENV: appEnv }, { db: database.db }).developmentCustomDomainPort).toBeUndefined();
    }
    expect(createDeps({ ...env, NODE_ENV: 'production' }, { db: database.db }).developmentCustomDomainPort).toBeUndefined();
    expect(createDeps({ ...env, APP_BASE_DOMAIN: 'together.test' }, { db: database.db }).developmentCustomDomainPort).toBeUndefined();
  });

  it('freezes cancellation repository time only for the explicit non-production visual clock, never the process clock', async () => {
    database ??= await createTestDatabase('together_composition_test', baseDatabaseUrl);
    const at = '2026-07-01T12:00:00.000Z'; const tenantId = 'visual-clock-workspace'; const memberId = 'visual-clock-member'; const subscriptionId = 'visual-clock-subscription';
    const env = envSchema.parse({ NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: 'http://localhost:48730', BETTER_AUTH_SECRET: 'composition-secret-at-least-32-characters' });
    await database.db.insert(tenants).values({ id: tenantId, slug: 'visual-clock', name: 'Example', createdAt: at });
    await database.db.insert(user).values({ id: 'visual-clock-owner', email: 'clock-owner@example.test', name: 'Owner', emailVerified: true });
    await database.db.insert(tenantAdmins).values({ id: 'visual-clock-staff', tenantId, userId: 'visual-clock-owner', role: 'owner' });
    await database.db.insert(members).values({ id: memberId, tenantId, userId: 'visual-clock-owner', email: 'clock-owner@example.test', createdAt: at });
    await database.db.insert(products).values({ id: 'visual-clock-product', tenantId, slug: 'example', title: 'Example', type: 'course', description: '', published: true, priceCents: 1000, currency: 'PLN', createdAt: at });
    await database.db.insert(productPrices).values({ id: 'visual-clock-price', tenantId, productId: 'visual-clock-product', kind: 'recurring', interval: 'month', amountCents: 1000, currency: 'PLN', createdAt: at });
    await database.db.insert(memberSubscriptions).values({ id: subscriptionId, tenantId, memberId, productId: 'visual-clock-product', priceId: 'visual-clock-price', provider: 'stripe', providerSubscriptionId: 'sub_visual_clock', status: 'active', mode: 'live', currentPeriodEnd: '2026-08-01T00:00:00.000Z', cancelAtPeriodEnd: false, createdAt: at, updatedAt: at });
    for (const variant of ['database', 'visual', 'production'] as const) {
      const configured = variant === 'database' ? env : { ...env, TOGETHER_VISUAL_CLOCK: at, NODE_ENV: variant === 'production' ? 'production' as const : 'test' as const };
      const deps = createDeps(configured, { db: database.db, clock: { nowIso: () => '2099-01-01T00:00:00.000Z' } });
      try {
        const repository = deps.subscriptionCancellations; if (repository === undefined) throw new Error('Missing cancellation repository');
        const state = await repository.read(tenantId, subscriptionId, 'visual-clock-owner');
        const admitted = await repository.change(tenantId, subscriptionId, 'visual-clock-owner', (_state, now) => ok({ value: now }));
        if (variant === 'visual') { expect(state?.databaseNow).toBe(at); expect(admitted).toEqual(ok(at)); }
        else { expect(state?.databaseNow).not.toBe(at); expect(state?.databaseNow).not.toBe('2099-01-01T00:00:00.000Z'); expect(admitted).toMatchObject({ ok: true }); if (admitted.ok) expect(admitted.value).not.toBe(at); }
      } finally { await deps.close(); }
    }
  });

  it('builds the OIDC routes and the activation surface only together, from one enabled switch with a loaded signer', async () => {
    database ??= await createTestDatabase('together_composition_test', baseDatabaseUrl);
    const env = envSchema.parse({
      NODE_ENV: 'test',
      DATABASE_URL: database.url,
      REALTIME_TRANSPORT: 'in-process',
      APP_BASE_URL: 'http://localhost:48730',
      BETTER_AUTH_SECRET: 'composition-secret-at-least-32-characters',
    });
    const { db } = database;
    const oidcSigning = await loadOidcSigningKeys(JSON.stringify([await generateOidcSigningKey()]));
    const surfaces = (overrides: Partial<typeof env> & { oidcSigning?: typeof oidcSigning }) => {
      const deps = createDeps({ ...env, ...overrides }, { db });
      return { routes: deps.oauth2 !== undefined, activation: deps.signInClientActivation.providerEnabled };
    };
    expect(surfaces({})).toEqual({ routes: false, activation: false });
    expect(surfaces({ OIDC_PROVIDER: 'enabled' })).toEqual({ routes: false, activation: false });
    expect(surfaces({ oidcSigning })).toEqual({ routes: false, activation: false });
    expect(surfaces({ OIDC_PROVIDER: 'enabled', oidcSigning })).toEqual({ routes: true, activation: true });
  }, 15_000);

  it('closes only the connections it opened itself', async () => {
    database ??= await createTestDatabase('together_composition_test', baseDatabaseUrl);
    const env = envSchema.parse({
      NODE_ENV: 'test',
      DATABASE_URL: database.url,
      DATABASE_POOL_MAX: '2',
      REALTIME_TRANSPORT: 'pg',
      APP_BASE_URL: 'http://localhost:48730',
      BETTER_AUTH_SECRET: 'composition-secret-at-least-32-characters',
    });

    const injected = createDeps(env, { db: database.db });
    await injected.close();
    expect(await injected.health.pingDatabase()).toBe(true);

    const owned = createDeps(env);
    expect(await owned.health.pingDatabase()).toBe(true);
    await owned.close();
    expect(await owned.health.pingDatabase()).toBe(false);
  });

  it('isolates certificate admission in a bounded pool and closes both owned pools', async () => {
    database ??= await createTestDatabase('together_composition_test', baseDatabaseUrl);
    const env = envSchema.parse({
      NODE_ENV: 'test', DATABASE_URL: database.url, DATABASE_POOL_MAX: '2', INTERNAL_PORT: '48732',
      REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: 'http://localhost:48730',
      BETTER_AUTH_SECRET: 'composition-secret-at-least-32-characters',
    });
    const owned = createDeps(env);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let entered: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => { entered = resolve; });
    const lock = database.db.transaction(async (tx) => {
      await tx.execute('lock table tenants in access exclusive mode');
      entered();
      await held;
    });
    await ready;
    try {
      await expect(owned.certificateAdmission.directory.readSnapshot()).rejects.toMatchObject({ cause: { code: '57014' } });
      expect(await owned.health.pingDatabase()).toBe(true);
    } finally {
      release();
      await lock;
      await owned.close();
    }
    await expect(owned.certificateAdmission.directory.readSnapshot()).rejects.toThrow();
    expect(await owned.health.pingDatabase()).toBe(false);
  });

  it('gives the image sweep and the file sweep of a tick each its own time budget, so deletes that use up one leave the other its own', async () => {
    database ??= await createTestDatabase('together_composition_test', baseDatabaseUrl);
    const env = envSchema.parse({
      NODE_ENV: 'test',
      DATABASE_URL: database.url,
      REALTIME_TRANSPORT: 'in-process',
      APP_BASE_URL: 'http://localhost:48730',
      BETTER_AUTH_SECRET: 'composition-secret-at-least-32-characters',
    });
    const now = '2026-03-01T10:00:00.000Z';
    const clock = { now };
    await database.db.insert(tenants).values({ id: 'acme', slug: 'acme', name: 'Acme', createdAt: now });
    await createTenantSecretRepository(database.db).upsert('acme', {
      id: 'acme-storage', tenantId: 'acme', key: 's3.configuration', maskedPreview: 'configured', updatedAt: now,
      ...createSecretCrypto(env.SECRETS_MASTER_KEY).encrypt(JSON.stringify({
        provider: 'aws_s3', endpoint: 'https://storage.example.test', region: 'auto', bucket: 'assets', accessKeyId: 'a', secretAccessKey: 's',
      })),
    });
    await database.db.insert(changeProposalImages).values([1, 2, 3, 4, 5].map((index) => ({
      tenantId: 'acme', apiKeyId: 'key-acme', kind: 'product-cover' as const, digest: index.toString(16).padStart(64, '0'), extension: 'png' as const,
      sizeBytes: 10, createdAt: now, releasedAt: now,
    })));
    await database.db.insert(changeProposalDownloadDeletions).values([1, 2, 3, 4, 5].map((index) => ({
      tenantId: 'acme', objectKey: `acme/product-downloads/key-files/key-acme/owed-${String(index)}/f.pdf`, apiKeyId: 'key-acme', sizeBytes: 10, createdAt: now,
    })));
    const objects = createObjectStorageFake();
    const deadlines: Record<'images' | 'files', number[]> = { images: [], files: [] };
    const storage: StorageProvider = {
      ...objects.storage,
      delete: async (input) => {
        deadlines[input.url.includes('/key-files/') ? 'files' : 'images'].push(input.deadlineMs ?? 0);
        clock.now = new Date(Date.parse(clock.now) + 4_000).toISOString();
        return err(integrationUnavailable('Could not reach S3.: the storage request deadline passed'));
      },
    };
    const deps = createDeps(env, { db: database.db, clock: { nowIso: () => clock.now }, storage });
    const tick = { deadlineAt: Date.parse(now) + 55_000 };

    expect(await deps.sweepQuarantinedImages(tick)).toEqual({ ok: true, value: { tenants: 1, removed: 0, failed: 0 } });
    expect(await deps.sweepKeyDownloadFiles(tick)).toEqual({ ok: true, value: { tenants: 1, removed: 0, failed: 0 } });
    expect(deadlines).toEqual({ images: [5_000, 5_000, 2_000], files: [10_000, 6_000, 2_000] });
    expect(Date.parse(clock.now) - Date.parse(now)).toBe(24_000);

    await deps.sweepQuarantinedImages(tick);
    await deps.sweepKeyDownloadFiles(tick);
    expect(deadlines.images.length + deadlines.files.length).toBe(6);
    await deps.close();
  });
});
