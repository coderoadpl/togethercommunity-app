import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { products, shopManagementKeyEvents, shopManagementKeys, tenantAdmins, tenants, user } from '#adapters/db/schema.js';
import {
  apiKeysShopManagementListOutputSchema,
  apiKeysShopManagementRevokeOutputSchema,
  changeProposalApproveOutputSchema,
  changeProposalProposedOutputSchema,
  changeProposalRejectOutputSchema,
  changeProposalShowOutputSchema,
  changeProposalsListOutputSchema,
  SHOP_CATALOG_ROUTES,
  SHOP_PROPOSAL_ROUTES,
} from '#core/contract/index.js';
import type { Identity, ShopManagementKeyMode } from '#core/domain/index.js';
import {
  approveChangeProposal,
  getChangeProposal,
  listChangeProposals,
  listShopManagementKeys,
  rejectChangeProposal,
  revokeShopManagementKey,
  shopManagementKeyHash,
  type Ctx,
} from '#core/server/index.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const baseUrl = 'http://localhost:48730';
const CREATED_AT = '2026-11-01T00:00:00.000Z';
const EXPIRES_AT = '2026-11-20T00:00:00.000Z';
const OWNER = 'user-unknown-scope-owner';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;
let minute = 0;
const now = (): string => new Date(Date.parse('2026-11-15T10:00:00.000Z') + minute * 60_000).toISOString();

const ownerOf = (tenantId: string): Ctx => {
  const identity: Identity = {
    userId: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
    tenantId, tenantSlug: tenantId, tenantName: 'Workspace', staffRole: 'owner', memberId: null, image: null,
    memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  };
  return { identity };
};

const insertKey = async (input: { id: string; tenantId?: string; mode?: ShopManagementKeyMode; scopes: string[] }): Promise<void> => {
  const mode = input.mode ?? 'direct';
  await database.db.insert(shopManagementKeys).values({
    id: input.id, tenantId: input.tenantId ?? 'acme', name: input.id, keyHash: shopManagementKeyHash(deps.apiKeyCrypto, `${input.id}-secret`, mode),
    scopes: ['shop:catalog:read'], mode, issuedByUserId: OWNER, createdAt: CREATED_AT, expiresAt: EXPIRES_AT, revokedAt: null,
  });
  await database.db.execute(`update shop_management_keys set scopes = '${JSON.stringify(input.scopes)}'::jsonb where id = '${input.id}'`);
};

const call = (keyId: string, route: { method: string; path: string }, body?: unknown, tenantId = 'acme', headers: Record<string, string> = {}) => {
  minute += 1;
  return app.request(`${baseUrl}${route.path}`, {
    method: route.method,
    headers: { host: `${tenantId}.localhost:48730`, 'x-api-key': `${keyId}-secret`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
};

const errorOf = async (response: Response) =>
  z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }).parse(await response.json()).error;

const proposedIdOf = async (response: Response): Promise<string> =>
  z.object({ ok: z.literal(true), data: z.object({ outcome: z.literal('proposed'), proposal: z.object({ id: z.string() }) }) }).parse(await response.json()).data.proposal.id;

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const LATER_SCOPE = 'shop:courses:write';

beforeAll(async () => {
  database = await createTestDatabase('together_shop_unknown_scope_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres');
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost',
    BETTER_AUTH_SECRET: 'shop-unknown-scope-test-secret-at-least-32-characters',
  }), { db: database.db, clock: { nowIso: now } });
  await database.db.execute('alter table shop_management_keys drop constraint shop_management_keys_scopes_check');
  await database.db.execute(`alter table shop_management_keys add constraint shop_management_keys_scopes_check
    check (jsonb_typeof(scopes) = 'array' and scopes <> '[]'::jsonb)`);
  await database.db.insert(user).values({ id: OWNER, name: 'Owner', email: 'owner@example.test', emailVerified: true });
  for (const tenantId of ['acme', 'studio']) {
    await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', createdAt: CREATED_AT });
    await database.db.insert(tenantAdmins).values({ id: `grant-${tenantId}`, tenantId, userId: OWNER, role: 'owner' });
  }
  await database.db.insert(products).values({
    id: 'mug', tenantId: 'acme', slug: 'mug', title: 'Mug', type: 'physical', published: false, everPublished: false,
    description: '', priceCents: 0, currency: 'EUR', createdAt: CREATED_AT,
  });
  await insertKey({ id: 'shop-later', scopes: [LATER_SCOPE] });
  await insertKey({ id: 'shop-mixed', scopes: ['shop:catalog:read', LATER_SCOPE] });
  await insertKey({ id: 'shop-mixed-revoked', scopes: ['shop:catalog:read', LATER_SCOPE] });
  await insertKey({ id: 'shop-propose-later', mode: 'propose', scopes: [LATER_SCOPE] });
  await insertKey({ id: 'shop-agent', mode: 'propose', scopes: ['shop:catalog:read', 'shop:catalog:write'] });
  await insertKey({ id: 'shop-studio', tenantId: 'studio', scopes: ['shop:catalog:read'] });
  app = buildApp(deps);
}, 120_000);

afterAll(async () => { await database?.close(); });

describe('a shop management key with a scope this release does not know', () => {
  it('answers the ordinary scope refusal to a key whose only scope is unknown, in either mode', async () => {
    const refused = await call('shop-later', SHOP_CATALOG_ROUTES.listProducts);
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toEqual({ code: 'forbidden', message: 'shop:catalog:read is not permitted' });
    const write = await call('shop-later', SHOP_CATALOG_ROUTES.updateProduct, { id: 'mug', title: 'Big mug' });
    expect(write.status).toBe(403);
    expect((await call('shop-propose-later', SHOP_CATALOG_ROUTES.listProducts)).status).toBe(403);
  });

  it('keeps exactly the known grants of a key with a known and an unknown scope', async () => {
    expect((await call('shop-mixed', SHOP_CATALOG_ROUTES.listProducts)).status).toBe(200);
    const write = await call('shop-mixed', SHOP_CATALOG_ROUTES.updateProduct, { id: 'mug', title: 'Big mug' });
    expect(write.status).toBe(403);
    expect(await errorOf(write)).toEqual({ code: 'forbidden', message: 'shop:catalog:write is not permitted' });
  });

  it('leaves a propose-mode key with only an unknown scope the management of its own proposals and nothing else', async () => {
    const listed = await call('shop-propose-later', SHOP_PROPOSAL_ROUTES.listProposals);
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ ok: true, data: { proposals: [], nextCursor: null } });
    expect((await call('shop-propose-later', SHOP_CATALOG_ROUTES.updateProduct, { id: 'mug', title: 'Big mug' })).status).toBe(403);
  });

  it('lets another key of the workspace propose, and the owner list, open, approve and reject its proposals', async () => {
    const first = await call('shop-agent', SHOP_CATALOG_ROUTES.updateProduct, { id: 'mug', title: 'Big mug' });
    expect(first.status).toBe(202);
    const approvedId = await proposedIdOf(first);
    const second = await call('shop-agent', SHOP_CATALOG_ROUTES.updateProduct, { id: 'mug', description: 'Glazed' });
    expect(second.status).toBe(202);
    const rejectedId = await proposedIdOf(second);

    const page = changeProposalsListOutputSchema.parse(unwrap(await listChangeProposals(ownerOf('acme'), {}, deps)));
    expect(page.proposals.map((proposal) => proposal.id).toSorted()).toEqual([approvedId, rejectedId].toSorted());
    expect(changeProposalShowOutputSchema.parse({ proposal: unwrap(await getChangeProposal(ownerOf('acme'), { id: approvedId }, deps)) }).proposal)
      .toMatchObject({ proposedBy: { keyId: 'shop-agent', keyState: 'active' } });
    expect(changeProposalApproveOutputSchema.parse({ proposal: unwrap(await approveChangeProposal(ownerOf('acme'), { id: approvedId }, deps)) }).proposal.status)
      .toBe('applied');
    expect(changeProposalRejectOutputSchema.parse({ proposal: unwrap(await rejectChangeProposal(ownerOf('acme'), { id: rejectedId }, deps)) }).proposal.status)
      .toBe('rejected');
    expect((await database.db.select({ id: products.id, title: products.title }).from(products)).find((row) => row.id === 'mug')?.title).toBe('Big mug');
  });

  it('lets another key of the workspace open a group and add an item to it', async () => {
    const opened = await call('shop-agent', SHOP_PROPOSAL_ROUTES.createGroup, { title: 'Spring launch' });
    expect(opened.status).toBe(201);
    const groupId = z.object({ ok: z.literal(true), data: z.object({ group: z.object({ id: z.string() }) }) }).parse(await opened.json()).data.group.id;

    const joined = await call('shop-agent', SHOP_CATALOG_ROUTES.updateProduct, { id: 'mug', title: 'Spring mug' }, 'acme', { 'x-proposal-group': groupId });
    expect(joined.status).toBe(202);
    const receipt = changeProposalProposedOutputSchema.parse(z.object({ ok: z.literal(true), data: z.unknown() }).parse(await joined.json()).data);
    expect(receipt.proposal).toMatchObject({ operation: 'product.update', status: 'pending', groupId });
    expect(receipt.group?.items.map((item) => item.id)).toEqual([receipt.proposal.id]);
  });

  it('refuses to create a key with a scope this release does not know at the repository, although the database would store it', async () => {
    const key = {
      id: 'shop-issued-later', tenantId: 'acme', name: 'Issued later', keyHash: 'hash-issued-later', scopes: ['shop:catalog:read', LATER_SCOPE],
      mode: 'direct' as const, issuedByUserId: OWNER, createdAt: CREATED_AT, expiresAt: EXPIRES_AT, revokedAt: null,
    };
    await expect(deps.shopManagementKeys.create('acme', key, {
      id: 'shop-issued-later-created', tenantId: 'acme', apiKeyId: key.id, kind: 'created', actorUserId: OWNER, method: null, route: null, resourceId: null, at: CREATED_AT,
    })).rejects.toThrow();
    expect((await database.db.select().from(shopManagementKeys)).filter((row) => row.id === key.id)).toEqual([]);
    expect((await database.db.select().from(shopManagementKeyEvents)).filter((row) => row.apiKeyId === key.id)).toEqual([]);
  });

  it('answers both scopes of a key with a known and an unknown scope when the owner revokes it', async () => {
    const revoked = apiKeysShopManagementRevokeOutputSchema.parse({ apiKey: unwrap(await revokeShopManagementKey(ownerOf('acme'), { id: 'shop-mixed-revoked' }, deps)) });
    expect(revoked.apiKey).toMatchObject({ id: 'shop-mixed-revoked', scopes: ['shop:catalog:read', LATER_SCOPE] });
    expect(revoked.apiKey.revokedAt).not.toBeNull();
  });

  it('lists such a key to the owner with its scopes as stored, and lets the owner revoke it', async () => {
    const listed = apiKeysShopManagementListOutputSchema.parse({ apiKeys: unwrap(await listShopManagementKeys(ownerOf('acme'), deps)) });
    expect(Object.fromEntries(listed.apiKeys.map((key) => [key.id, key.scopes]))).toMatchObject({
      'shop-later': [LATER_SCOPE],
      'shop-mixed': ['shop:catalog:read', LATER_SCOPE],
      'shop-propose-later': [LATER_SCOPE],
    });
    expect(JSON.stringify(listed)).not.toContain('keyHash');

    const revoked = apiKeysShopManagementRevokeOutputSchema.parse({ apiKey: unwrap(await revokeShopManagementKey(ownerOf('acme'), { id: 'shop-later' }, deps)) });
    expect(revoked.apiKey).toMatchObject({ id: 'shop-later', scopes: [LATER_SCOPE] });
    expect(revoked.apiKey.revokedAt).not.toBeNull();
    const afterRevoke = await call('shop-later', SHOP_CATALOG_ROUTES.listProducts);
    expect(afterRevoke.status).toBe(401);

    const proposeRevoked = unwrap(await revokeShopManagementKey(ownerOf('acme'), { id: 'shop-propose-later' }, deps));
    expect(proposeRevoked).toMatchObject({ id: 'shop-propose-later', mode: 'propose', scopes: [LATER_SCOPE] });
  });

  it('leaves another workspace alone', async () => {
    expect((await call('shop-studio', SHOP_CATALOG_ROUTES.listProducts, undefined, 'studio')).status).toBe(200);
    expect(unwrap(await listShopManagementKeys(ownerOf('studio'), deps)).map((key) => [key.id, key.scopes])).toEqual([['shop-studio', ['shop:catalog:read']]]);
    expect((await call('shop-mixed', SHOP_CATALOG_ROUTES.listProducts, undefined, 'studio')).status).toBe(401);
  });
});
