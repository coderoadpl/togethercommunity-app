import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSignInClientCrypto } from '#adapters/auth/sign-in-client-crypto.js';
import { SMOKE_TENANT_ID, SMOKE_TENANT_SLUG } from '#core/domain/index.js';
import type { OAuth2Scope } from '#core/domain/oauth2.js';

import {
  createSignInClientRepository4850db01, runDemoReseed4850db01, runSmokeReseed4850db01,
} from './oidc-rollback-4850db01.fixture.js';
import { reseedMarkers } from './reseed-guard.js';
import {
  oauthAccessTokens, oauthAuthorizationCodes, oauthAuthorizationRequests, oauthGrants, oauthSubjects,
  session, signInClientEvents, signInClients, tenants, user,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const now = '2026-12-11T12:00:00.000Z';
const later = '2026-12-11T12:01:00.000Z';
const expiresAt = '2026-12-11T12:10:00.000Z';
const unaffected = 'unaffected-workspace';
const targetHost = 'rollback.example.test';
const unaffectedHost = 'unaffected.example.test';
const userId = 'oidc-rollback-user';
const sessionId = 'oidc-rollback-session';
const crypto = createSignInClientCrypto();
const registryError = 'Sign-in client registry database operation failed';
let database: Awaited<ReturnType<typeof createTestDatabase>>;

const registry = () => createSignInClientRepository4850db01(database.db, 'platform.example.test');
const mutation = (at = later) => ({ at, eventId: globalThis.crypto.randomUUID() });
const credential = () => ({ secretHash: crypto.hash(crypto.generateSecret()), secretExpiresAt: '2027-03-11T12:00:00.000Z' });

const seedWorkspace = async (id: string, slug = id) => {
  await database.db.insert(tenants).values({ id, slug, name: 'Workspace', createdAt: now });
};

const seedClient = async (tenantId: string, host: string) => {
  const client = {
    id: crypto.generateId(), name: 'Rollback client', redirectHost: host, redirectUris: [`https://${host}/return`],
    ...mutation(now), ...credential(),
  };
  expect(await registry().create(tenantId, client)).toMatchObject({ ok: true });
  return client.id;
};

const seedIdentity = async () => {
  await database.db.insert(user).values({ id: userId, name: 'Test user', email: 'oidc-user@example.test' });
  await database.db.insert(session).values({
    id: sessionId, userId, token: 'oidc-session-fixture', updatedAt: new Date(now), expiresAt: new Date(expiresAt),
  });
};

const seedOAuthRows = async (tenantId: string, clientId: string, host: string) => {
  const subject = { tenantId, userId, subject: `subject-${tenantId}`, createdAt: now };
  const client = { tenantId, clientId, userId, scopes: ['openid'] satisfies OAuth2Scope[] };
  const grant = { ...client, grantedAt: now, updatedAt: now };
  const authorization = {
    ...client, sessionId, redirectUri: `https://${host}/return`, nonce: 'nonce', codeChallenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    createdAt: now, expiresAt,
  };
  const request = { ...authorization, id: `request-${tenantId}`, state: 'state', prompt: [] };
  const code = { ...authorization, codeHash: `code-${tenantId}`, authTime: now };
  const token = { ...client, tokenHash: `token-${tenantId}`, authorizationCodeHash: code.codeHash, createdAt: now, expiresAt };
  await database.db.insert(oauthSubjects).values(subject);
  await database.db.insert(oauthGrants).values(grant);
  await database.db.insert(oauthAuthorizationRequests).values(request);
  await database.db.insert(oauthAuthorizationCodes).values(code);
  await database.db.insert(oauthAccessTokens).values(token);
};

const readOAuthTenants = async () => (await Promise.all([
  database.db.query.oauthAccessTokens.findMany(),
  database.db.query.oauthAuthorizationCodes.findMany(),
  database.db.query.oauthAuthorizationRequests.findMany(),
  database.db.query.oauthGrants.findMany(),
  database.db.query.oauthSubjects.findMany(),
])).map((rows) => rows.map(({ tenantId }) => tenantId).toSorted());

const hostProof = {
  hostProofMethod: 'dns_txt', hostChallengeHash: 'challenge-digest', hostChallengeExpiresAt: expiresAt,
} satisfies Partial<typeof signInClients.$inferInsert>;

const activate = (clientId: string) => database.db.update(signInClients).set({
  ...hostProof, state: 'active', hostVerifiedAt: now, activatedAt: now, activatedByUserId: userId,
}).where(eq(signInClients.clientId, clientId));

const readRegistry = () => Promise.all([
  database.db.query.signInClients.findMany(),
  database.db.query.signInClientEvents.findMany(),
  database.db.query.signInClientHostReservations.findMany(),
]);

beforeEach(async () => {
  const databaseUrl = process.env['DATABASE_URL'];
  if (databaseUrl === undefined) throw new Error('DATABASE_URL is required');
  database = await createTestDatabase('together_oidc_rollback', databaseUrl);
  await seedWorkspace(unaffected);
}, 120_000);

afterEach(async () => { await database?.close(); });

describe('OIDC schema with the 4850db01 registry and reseed', () => {
  it.each([
    { name: 'demo', tenantId: 'tenant-studio', slug: 'studio', reseed: () => runDemoReseed4850db01(database.db, reseedMarkers({ DATABASE_URL: database.url })) },
    { name: 'smoke', tenantId: SMOKE_TENANT_ID, slug: SMOKE_TENANT_SLUG, reseed: () => runSmokeReseed4850db01(database.db, {
      passwords: { member: 'rollback-member-test-password', creator: 'rollback-creator-test-password' }, nowIso: () => now,
    }) },
  ])('cascades all five OAuth tables during the frozen $name reseed', async ({ tenantId, slug, reseed }) => {
    await seedWorkspace(tenantId, slug);
    await seedIdentity();
    const targetId = await seedClient(tenantId, targetHost);
    const preservedId = await seedClient(unaffected, unaffectedHost);
    await seedOAuthRows(tenantId, targetId, targetHost);
    await seedOAuthRows(unaffected, preservedId, unaffectedHost);
    expect(await readOAuthTenants()).toEqual(Array.from({ length: 5 }, () => [tenantId, unaffected].toSorted()));

    const result = await reseed();

    expect(result.wiped).toContainEqual({ table: 'tenants', rows: 1 });
    expect(result.wiped.map(({ table }) => table).filter((table) => table.startsWith('oauth_'))).toEqual([]);
    expect(await database.db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) })).toMatchObject({ slug });
    expect(await readOAuthTenants()).toEqual(Array.from({ length: 5 }, () => [unaffected]));
    expect(await database.db.query.signInClients.findMany()).toMatchObject([{ clientId: preservedId }]);
    expect(await database.db.query.signInClientEvents.findMany()).toMatchObject([{ clientId: preservedId }]);
    expect(await database.db.query.signInClientHostReservations.findMany()).toEqual(expect.arrayContaining([
      expect.objectContaining({ hostname: targetHost, clientId: targetId }),
      expect.objectContaining({ hostname: unaffectedHost, clientId: preservedId }),
    ]));
  });

  it('lets the frozen binary create, list, rotate and disable an unverified pending client', async () => {
    const id = await seedClient(unaffected, targetHost);
    expect(await registry().list(unaffected, { limit: 10 })).toMatchObject({
      clients: [{ id, state: 'pending_activation', credentialVersion: 1 }], nextCursor: null,
    });
    const rotated = credential();
    expect(await registry().rotate(unaffected, id, { ...mutation(), ...rotated, expectedCredentialVersion: 1 }))
      .toMatchObject({ ok: true });
    const row = () => database.db.query.signInClients.findFirst({ where: eq(signInClients.clientId, id) });
    expect(await row()).toMatchObject({ state: 'pending_activation', credentialVersion: 2, secretHash: rotated.secretHash });
    expect(await registry().disable(unaffected, id, mutation())).toMatchObject({ ok: true });
    expect(await row()).toMatchObject({ state: 'retired', credentialVersion: 3, name: null, redirectUris: [], secretHash: null, secretExpiresAt: null });
    expect((await database.db.query.signInClientEvents.findMany({
      orderBy: (table, { asc }) => asc(table.credentialVersion),
    })).map(({ kind }) => kind)).toEqual(['created', 'secret_rotated', 'retired']);
  });

  it('rejects a frozen list with an active client without a write', async () => {
    await seedIdentity();
    await activate(await seedClient(unaffected, targetHost));
    const before = await readRegistry();

    await expect(registry().list(unaffected, { limit: 10 })).rejects.toThrow(registryError);
    expect(await readRegistry()).toEqual(before);
  });

  it('commits frozen retirement of a verified pending client with tolerated proof columns', async () => {
    const id = await seedClient(unaffected, targetHost);
    const match = eq(signInClients.clientId, id);
    await database.db.update(signInClients).set({ ...hostProof, pendingHostVerifiedAt: now }).where(match);

    expect(await registry().disable(unaffected, id, mutation())).toMatchObject({ ok: true, value: { state: 'retired' } });
    const row = await database.db.query.signInClients.findFirst({ where: match });
    expect(row).toMatchObject({
      hostProofMethod: hostProof.hostProofMethod, hostChallengeHash: hostProof.hostChallengeHash,
      hostVerifiedAt: null, state: 'retired', name: null,
      redirectUris: [], secretHash: null, secretExpiresAt: null, credentialVersion: 2,
    });
    expect(Date.parse(row?.pendingHostVerifiedAt ?? '')).toBe(Date.parse(now));
    expect(Date.parse(row?.hostChallengeExpiresAt ?? '')).toBe(Date.parse(expiresAt));
    expect(await database.db.query.signInClientEvents.findMany({ where: eq(signInClientEvents.clientId, id) })).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'retired', credentialVersion: 2 })]),
    );
  });

  it('accepts the old retirement write for an active client but the frozen parser rolls it back', async () => {
    await seedIdentity();
    const id = await seedClient(unaffected, targetHost);
    const match = eq(signInClients.clientId, id);
    await activate(id);
    const before = await readRegistry();

    await expect(registry().disable(unaffected, id, mutation())).rejects.toThrow(registryError);
    expect(await readRegistry()).toEqual(before);

    const [retired] = await database.db.update(signInClients).set({
      state: 'retired', name: null, redirectUris: [], secretHash: null, secretExpiresAt: null,
      credentialVersion: 2, retiredAt: later, updatedAt: later,
    }).where(match).returning();
    expect(retired).toMatchObject({ state: 'retired', hostProofMethod: 'dns_txt', hostChallengeHash: hostProof.hostChallengeHash });
    expect(retired?.hostVerifiedAt).not.toBeNull();
    expect(retired).toMatchObject({ activatedByUserId: userId });
    expect(Date.parse(retired?.activatedAt ?? '')).toBe(Date.parse(now));
  });

  it('cascades all OAuth rows when the user is erased', async () => {
    await seedIdentity();
    const clientId = await seedClient(unaffected, targetHost);
    await seedOAuthRows(unaffected, clientId, targetHost);
    expect(await readOAuthTenants()).toEqual(Array.from({ length: 5 }, () => [unaffected]));

    await database.db.delete(user).where(eq(user.id, userId));

    expect(await readOAuthTenants()).toEqual([[], [], [], [], []]);
    expect(await database.db.query.signInClients.findFirst({ where: eq(signInClients.clientId, clientId) })).toBeDefined();
  });
});
