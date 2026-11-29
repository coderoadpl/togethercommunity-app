// Literal copies of the key schema, capability mapping and creation schema of release 6befddc8, the release this one
// follows. They prove what that release does with a key this release issues, so they must stay as that release shipped
// them and never follow the live schema.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { tenantAdmins, tenants, user } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { capabilitiesForPrincipal, type Identity, type ShopManagementKeyMode, type ShopManagementScope } from '#core/domain/index.js';
import {
  createShopManagementKey,
  listOwnChangeProposals,
  listShopManagementKeys,
  revokeShopManagementKey,
  type Ctx,
} from '#core/server/index.js';

import { createDeps } from '../apps/server/src/composition.js';
import { envSchema } from '../apps/server/src/env.js';

const shopManagementScopeSchema = z.enum([
  'shop:catalog:read',
  'shop:catalog:write',
  'shop:orders:read',
  'shop:fulfilment:write',
  'shop:settings:read',
  'shop:settings:write',
  'shop:integrations:read',
  'shop:integrations:write',
]);

type BaseShopManagementScope = z.output<typeof shopManagementScopeSchema>;

const isKnownShopManagementScope = (scope: string): scope is BaseShopManagementScope =>
  shopManagementScopeSchema.safeParse(scope).success;

const storedShopManagementScopeSchema = z.string().min(1);

const shopManagementKeyModeSchema = z.enum(['direct', 'propose']);

type BaseShopManagementKeyMode = z.output<typeof shopManagementKeyModeSchema>;

const SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE = [
  'shop:fulfilment:write',
  'shop:integrations:write',
] as const satisfies readonly BaseShopManagementScope[];

const scopeRefusedInProposeMode = (scope: BaseShopManagementScope): boolean =>
  SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE.some((refused) => refused === scope);

const readScopeRequiredInProposeMode: Partial<Record<BaseShopManagementScope, BaseShopManagementScope>> = {
  'shop:catalog:write': 'shop:catalog:read',
  'shop:settings:write': 'shop:settings:read',
};

const shopManagementKeySchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  name: z.string(),
  keyHash: z.string().min(1),
  scopes: z.array(storedShopManagementScopeSchema).min(1),
  mode: shopManagementKeyModeSchema,
  issuedByUserId: z.string().min(1),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable(),
});

const shopManagementKeyPublicSchema = shopManagementKeySchema.omit({ keyHash: true });

const createShopManagementKeyInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(shopManagementScopeSchema).min(1),
  expiresAt: z.string().datetime(),
  mode: shopManagementKeyModeSchema.default('direct'),
}).strict().superRefine((input, context) => {
  if (input.mode !== 'propose') return;
  input.scopes.forEach((scope, index) => {
    if (scopeRefusedInProposeMode(scope)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scopes', index],
        message: `${scope} cannot be granted to a propose-mode key`,
      });
    }
    const readScope = readScopeRequiredInProposeMode[scope];
    if (readScope !== undefined && !input.scopes.includes(readScope)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scopes', index],
        message: `${scope} on a propose-mode key needs ${readScope} as well`,
      });
    }
  });
});

const capabilitiesByShopManagementScope: Record<BaseShopManagementScope, readonly string[]> = {
  'shop:catalog:read': ['product:read', 'product:price:read'],
  'shop:catalog:write': ['product:write', 'product:price:write', 'product:publish'],
  'shop:orders:read': ['order:read', 'order:export'],
  'shop:fulfilment:write': ['order:write'],
  'shop:settings:read': ['tenant:settings:read'],
  'shop:settings:write': ['tenant:settings:write'],
  'shop:integrations:read': ['tenant:secret:read'],
  'shop:integrations:write': ['tenant:secret:write'],
};

const proposeModeCapabilitiesByShopManagementScope: Record<BaseShopManagementScope, readonly string[]> = {
  'shop:catalog:read': ['product:read', 'product:price:read'],
  'shop:catalog:write': ['proposal:submit:catalog', 'proposal:asset:upload'],
  'shop:orders:read': ['order:read', 'order:export'],
  'shop:fulfilment:write': [],
  'shop:settings:read': ['tenant:settings:read'],
  'shop:settings:write': ['proposal:submit:settings', 'proposal:asset:upload'],
  'shop:integrations:read': ['tenant:secret:read'],
  'shop:integrations:write': [],
};

const capabilitiesByShopManagementKeyMode: Record<BaseShopManagementKeyMode, Record<BaseShopManagementScope, readonly string[]>> = {
  direct: capabilitiesByShopManagementScope,
  propose: proposeModeCapabilitiesByShopManagementScope,
};

const scopeIndependentCapabilitiesByMode: Record<BaseShopManagementKeyMode, readonly string[]> = {
  direct: [],
  propose: ['proposal:own:manage'],
};

const shopManagementCapabilities = (
  scopes: readonly string[],
  mode: BaseShopManagementKeyMode,
): readonly string[] =>
  [...new Set([
    ...scopes.filter(isKnownShopManagementScope).flatMap((scope) => capabilitiesByShopManagementKeyMode[mode][scope]),
    ...scopeIndependentCapabilitiesByMode[mode],
  ])];

const scopeRefused = (scopes: readonly string[], requiredScope: BaseShopManagementScope | null): boolean =>
  requiredScope !== null && !scopes.includes(requiredScope);

const OWNER = 'user-c1-rollback-owner';
const T0 = '2026-11-15T10:00:00.000Z';
const EXPIRES_AT = '2026-11-20T00:00:00.000Z';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
const keyIds: Record<string, string> = {};

const owner: Ctx = {
  identity: {
    userId: OWNER, email: 'c1-rollback-owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
    tenantId: 'acme', tenantSlug: 'acme', tenantName: 'Workspace', staffRole: 'owner', memberId: null, image: null,
    memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  } satisfies Identity,
};

const KEYS: Record<string, { scopes: ShopManagementScope[]; mode: ShopManagementKeyMode }> = {
  'courses-direct': { scopes: ['shop:courses:read'], mode: 'direct' },
  'courses-propose': { scopes: ['shop:courses:read'], mode: 'propose' },
  'mixed-direct': { scopes: ['shop:catalog:read', 'shop:orders:read', 'shop:courses:read'], mode: 'direct' },
  'mixed-propose': { scopes: ['shop:catalog:read', 'shop:catalog:write', 'shop:courses:read'], mode: 'propose' },
};

const storedRows = async () => database.db.query.shopManagementKeys.findMany();

beforeAll(async () => {
  database = await createTestDatabase(
    'together_c1_rollback_6befddc8_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres',
  );
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: 'http://localhost:48730', APP_BASE_DOMAIN: 'localhost',
    BETTER_AUTH_SECRET: 'c1-rollback-test-secret-at-least-32-characters',
  }), { db: database.db, clock: { nowIso: () => T0 } });
  await database.db.insert(user).values({ id: OWNER, name: 'Owner', email: 'c1-rollback-owner@example.test', emailVerified: true });
  await database.db.insert(tenants).values({ id: 'acme', slug: 'acme', name: 'Workspace', createdAt: T0 });
  await database.db.insert(tenantAdmins).values({ id: 'grant-acme', tenantId: 'acme', userId: OWNER, role: 'owner' });
  for (const [name, key] of Object.entries(KEYS)) {
    const created = await createShopManagementKey(owner, { name, scopes: key.scopes, expiresAt: EXPIRES_AT, mode: key.mode }, deps);
    if (!created.ok) throw new Error(created.error.message);
    keyIds[name] = created.value.apiKey.id;
  }
}, 120_000);

afterAll(async () => { await database?.close(); });

describe('release 6befddc8 beside a key holding shop:courses:read', () => {
  it('reads every such key row with its key schema and lists it with its public schema, the scope kept as stored', async () => {
    const rows = await storedRows();
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      const parsed = shopManagementKeySchema.parse(row);
      expect(parsed.scopes).toContain('shop:courses:read');
      expect(parsed.scopes).toEqual(KEYS[row.name]?.scopes);
    }
    const listed = await listShopManagementKeys(owner, deps);
    if (!listed.ok) throw new Error(listed.error.message);
    expect(z.array(shopManagementKeyPublicSchema).parse(listed.value)).toHaveLength(4);
  });

  it('grants nothing for the scope in either mode, and every scoped route of that release refuses a key holding only it', () => {
    expect(isKnownShopManagementScope('shop:courses:read')).toBe(false);
    expect(shopManagementCapabilities(['shop:courses:read'], 'direct')).toEqual([]);
    expect(shopManagementCapabilities(['shop:courses:read'], 'propose')).toEqual(['proposal:own:manage']);
    for (const scope of shopManagementScopeSchema.options) expect(scopeRefused(['shop:courses:read'], scope), scope).toBe(true);
  });

  it('keeps exactly the grants of the known scopes beside it', () => {
    for (const name of ['mixed-direct', 'mixed-propose'] as const) {
      const key = KEYS[name];
      if (key === undefined) throw new Error(name);
      const known = key.scopes.filter((scope) => scope !== 'shop:courses:read');
      expect(shopManagementCapabilities(key.scopes, key.mode)).toEqual(shopManagementCapabilities(known, key.mode));
      for (const scope of known.filter(isKnownShopManagementScope)) expect(scopeRefused(key.scopes, scope), scope).toBe(false);
    }
  });

  it('lets a propose-mode key holding only the scope manage its own proposals', async () => {
    const granted = shopManagementCapabilities(['shop:courses:read'], 'propose');
    const keyId = keyIds['courses-propose'];
    if (keyId === undefined) throw new Error('missing key');
    const key: Ctx = {
      identity: owner.identity,
      capabilities: capabilitiesForPrincipal('owner').filter((held) => granted.includes(held)),
      machineActor: { kind: 'shop_management_key', apiKeyId: keyId, mode: 'propose' },
    };
    expect(await listOwnChangeProposals(key, {}, deps)).toEqual({ ok: true, value: { proposals: [], nextCursor: null } });
  });

  it('revokes such a key and answers the revocation in the shape of its public schema', async () => {
    const keyId = keyIds['mixed-direct'];
    if (keyId === undefined) throw new Error('missing key');
    const revoked = await revokeShopManagementKey(owner, { id: keyId }, deps);
    if (!revoked.ok) throw new Error(revoked.error.message);
    expect(shopManagementKeyPublicSchema.parse(revoked.value)).toMatchObject({ id: keyId, revokedAt: T0, scopes: KEYS['mixed-direct']?.scopes });
  });

  it('refuses to issue a key with the scope in either mode', () => {
    for (const mode of ['direct', 'propose'] as const) {
      for (const scopes of [['shop:courses:read'], ['shop:catalog:read', 'shop:courses:read']]) {
        expect(createShopManagementKeyInputSchema.safeParse({ name: 'Courses', scopes, expiresAt: EXPIRES_AT, mode }).success).toBe(false);
      }
    }
  });
});
