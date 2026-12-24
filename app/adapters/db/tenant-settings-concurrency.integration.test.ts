import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  capabilitiesForPrincipal,
  orderSchema,
  shopManagementCapabilities,
  type Identity,
  type UpdateTenantSettingsInput,
} from '#core/domain/index.js';
import { SURFACE_ASSIGNMENT_REFUSALS } from '#core/domain/surface-domain.js';
import type { Ctx } from '#core/server/context.js';
import type { TenantRepository } from '#core/server/ports.js';
import { createObjectStorageFake, fakeStorageSecrets } from '#core/server/testing/object-storage-fake.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';
import { removeTenantDomain, type TenantDomainDeps } from '#core/server/usecases/tenant-domains.js';
import { updateTenantSettings, type TenantSettingsDeps } from '#core/server/usecases/tenant-settings.js';

import { createManualDomainProvisioner } from '../domains/manual.js';
import type { Db } from './client.js';
import {
  createNotificationRepository,
  createPublicRateLimitRepository,
  createSpaceRepository,
  createTenantAccessReader,
  createTenantDomainEventRepository,
  createTenantDomainRepository,
  createTenantRepository,
} from './repositories.js';
import * as schema from './schema.js';
import { members, orders, orderVatDecisions, products, tenantDomainEvents, tenants, user } from './schema.js';
import { createStudioReachabilityRepository, createSurfaceAssignmentRepository } from './surface-assignment-repository.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let loggingPool: pg.Pool;
let loggingDb: Db;
const loggedQueries: string[] = [];

const TENANT = 'acme';

const owner: Identity = {
  userId: 'owner-1',
  email: 'owner@acme.example.test',
  name: 'Owner',
  emailVerified: true,
  image: null,
  tenantAccess: 'staff',
  tenantId: TENANT,
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole: 'owner',
  memberId: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
};

const ownerCapabilities = capabilitiesForPrincipal('owner');
const ownerSession: Ctx = { identity: owner };
const keyCtx: Ctx = {
  identity: owner,
  capabilities: shopManagementCapabilities(['shop:settings:read', 'shop:settings:write'], 'direct')
    .filter((capability) => ownerCapabilities.includes(capability)),
  machineActor: { kind: 'shop_management_key', apiKeyId: 'key-1', mode: 'direct' },
};

const depsFor = (tenantRepository: TenantRepository): TenantSettingsDeps => ({
  tenants: tenantRepository,
  products: { bumpContentVersion: async () => undefined },
  personalisationMaxBytes: 1024,
});

const keyWrite = (patch: UpdateTenantSettingsInput, deps: TenantSettingsDeps) =>
  updateTenantSettings(keyCtx, patch, deps, {
    shopManagementKeyGrant: { operation: 'shop-settings:update', fields: Object.keys(patch) },
  });

const domainDepsFor = (db: Db): TenantDomainDeps => {
  const tenantDomains = createTenantDomainRepository(db);
  const routing = { appBaseUrl: 'https://start.example.org', baseDomain: 'example.org', singleTenantMode: false };
  return {
    tenantDomains,
    routing,
    customDomainTarget: 'edge.example.org',
    domainEvents: createTenantDomainEventRepository(db),
    provisioner: createManualDomainProvisioner(),
    rateLimit: createPublicRateLimitRepository(db),
    notifications: createNotificationRepository(db),
    tenantAccess: createTenantAccessReader(db),
    realtimeBus: { publish: () => undefined, subscribe: () => () => undefined },
    ids: { nextId: () => crypto.randomUUID() },
    clock: { nowIso: () => '2026-11-01T10:00:00.000Z' },
    storage: createObjectStorageFake().storage,
    secretResolver: fakeStorageSecrets,
    surfaceOrigins: { ...routing, tenantDomains, surfaceAssignments: createSurfaceAssignmentRepository(db) },
  };
};

const createGate = () => {
  let markReached = (): void => undefined;
  let release = (): void => undefined;
  const reached = new Promise<void>((resolve) => { markReached = resolve; });
  const released = new Promise<void>((resolve) => { release = resolve; });
  return {
    reached,
    release,
    pause: async (): Promise<void> => {
      markReached();
      await released;
    },
  };
};

const pausedBetweenReadAndWrite = (
  repository: TenantRepository,
  gate: ReturnType<typeof createGate>,
): TenantRepository => ({
  ...repository,
  findSettings: async (tenantId) => {
    const settings = await repository.findSettings(tenantId);
    await gate.pause();
    return settings;
  },
  changeSettings: async (tenantId, change) => repository.changeSettings(tenantId, async (current, locked) => {
    await gate.pause();
    return change(current, locked);
  }),
});

const sessionsWaitingOnLock = async (): Promise<number> => {
  const result = await loggingPool.query<{ waiting: number }>(
    "select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
  );
  return result.rows[0]?.waiting ?? 0;
};

const settledOrBlocked = async (write: Promise<unknown>): Promise<'settled' | 'blocked'> => {
  let settled = false;
  const settledWrite = write.then(() => {
    settled = true;
    return 'settled' as const;
  });
  const blocked = (async () => {
    while (!settled) {
      if (await sessionsWaitingOnLock() > 0) return 'blocked' as const;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return 'settled' as const;
  })();
  return Promise.race([settledWrite, blocked]);
};

const waitingBehindUncommitted = async <First, Second>(
  db: Db,
  first: (tx: Db) => Promise<First>,
  second: () => Promise<Second>,
): Promise<{ second: 'settled' | 'blocked'; results: [First, Second] }> => {
  const gate = createGate();
  const uncommitted = db.transaction(async (tx) => {
    const result = await first(tx);
    await gate.pause();
    return result;
  });
  await gate.reached;
  const waiting = second();
  const secondState = await settledOrBlocked(waiting);
  gate.release();
  return { second: secondState, results: await Promise.all([uncommitted, waiting]) };
};

const interleave = async (
  paused: (repository: TenantRepository) => Promise<unknown>,
  between: (repository: TenantRepository) => Promise<unknown>,
  db: Db = database.db,
): Promise<{ second: 'settled' | 'blocked'; results: [unknown, unknown] }> => {
  const gate = createGate();
  const first = paused(pausedBetweenReadAndWrite(createTenantRepository(db), gate));
  await gate.reached;
  const second = between(createTenantRepository(db));
  const secondState = await settledOrBlocked(second);
  gate.release();
  return { second: secondState, results: await Promise.all([first, second]) };
};

const storedSettings = async () => {
  const settings = await createTenantRepository(database.db).findSettings(TENANT);
  if (settings === null) throw new Error('The workspace has no settings');
  return settings;
};

const tenantUpdateColumns = (): string[][] => loggedQueries
  .filter((query) => query.startsWith('update "tenants" set '))
  .map((query) => {
    const assignments = query.slice('update "tenants" set '.length, query.indexOf(' where '));
    return [...assignments.matchAll(/(?:^|, )"([a-z0-9_]+)" = /g)].map((match) => match[1] ?? '').sort();
  });

beforeAll(async () => {
  database = await createTestDatabase('together_tenant_settings_concurrency', baseDatabaseUrl);
  loggingPool = new pg.Pool({ connectionString: database.url });
  loggingDb = drizzle(loggingPool, {
    schema,
    logger: { logQuery: (query) => { loggedQueries.push(query); } },
  });
}, 60_000);

afterAll(async () => {
  await loggingPool?.end();
  await database?.close();
});

beforeEach(async () => {
  loggedQueries.length = 0;
  await database.db.delete(tenants);
  await database.db.insert(tenants).values({
    id: TENANT,
    slug: 'acme',
    name: 'Acme',
    createdAt: '2026-11-01T09:00:00.000Z',
    supportUrl: 'https://acme.example.test/old-help',
    directMessagesEnabled: true,
    checkoutReturnOrigins: [],
    invoiceVatMode: 'rate',
    invoiceVatRatePercent: 23,
  });
});

describe.each(['read committed', 'repeatable read'])('concurrent storefront mode and storefront assignment with %s as the session default', (isolation) => {
  const at = '2026-11-01T09:00:00.000Z';
  const assignment = { id: 'assign-shop', actorUserId: null, at };
  let pool: pg.Pool;
  let db: Db;

  beforeAll(() => {
    pool = new pg.Pool({
      connectionString: database.url,
      options: `-c default_transaction_isolation=${isolation.replace(' ', '\\ ')}`,
    });
    db = drizzle(pool, { schema });
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    await createTenantDomainRepository(database.db).insert(TENANT, tenantDomainFixture({
      id: 'd-shop', tenantId: TENANT, domain: 'shop.example.net', verified: true, providerVerified: true, verifiedAt: at, createdAt: at,
    }));
  });

  it('refuses an assignment that waits while the workspace switches to an external storefront', async () => {
    const surfaceAssignments = createSurfaceAssignmentRepository(db);

    const { second, results } = await interleave(
      (repository) => updateTenantSettings(ownerSession, { storefront: { mode: 'external' } }, depsFor(repository)),
      () => surfaceAssignments.assign(TENANT, 'storefront', 'd-shop', assignment),
      db,
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ ok: true }, { ok: false, error: { message: SURFACE_ASSIGNMENT_REFUSALS.externalStorefront } }]);
    expect(await surfaceAssignments.listByTenant(TENANT)).toEqual([]);
  });

  it('refuses a switch to an external storefront that waits behind an uncommitted storefront assignment', async () => {
    const surfaceAssignments = createSurfaceAssignmentRepository(db);
    const gate = createGate();
    const assigned = db.transaction(async (tx) => {
      const result = await createSurfaceAssignmentRepository(tx).assign(TENANT, 'storefront', 'd-shop', assignment);
      await gate.pause();
      return result;
    });
    await gate.reached;
    const switched = updateTenantSettings(ownerSession, { storefront: { mode: 'external' } }, depsFor(createTenantRepository(db)));
    const switchedState = await settledOrBlocked(switched);
    gate.release();

    expect(switchedState).toBe('blocked');
    expect(await assigned).toMatchObject({ ok: true });
    expect(await switched).toMatchObject({ ok: false, error: { message: SURFACE_ASSIGNMENT_REFUSALS.assignedStorefront } });
    expect((await storedSettings()).storefront).toMatchObject({ mode: 'builtin' });
    expect(await surfaceAssignments.listByTenant(TENANT)).toMatchObject([{ role: 'storefront', domainId: 'd-shop' }]);
  });
});

describe.each(['read committed', 'repeatable read'])('concurrent domain and Studio reachability writes with %s as the session default', (isolation) => {
  const at = '2026-11-01T09:00:00.000Z';
  let pool: pg.Pool;
  let db: Db;

  beforeAll(() => {
    pool = new pg.Pool({
      connectionString: database.url,
      options: `-c default_transaction_isolation=${isolation.replace(' ', '\\ ')}`,
    });
    db = drizzle(pool, { schema });
  });

  afterAll(async () => {
    await pool?.end();
  });

  const insertDomain = (id: string, verifiedAt: string | null) =>
    createTenantDomainRepository(database.db).insert(TENANT, tenantDomainFixture({
      id, tenantId: TENANT, domain: `${id}.example.net`, verified: verifiedAt !== null, providerVerified: verifiedAt !== null, verifiedAt, createdAt: at,
    }));

  const storedAssignments = () => createSurfaceAssignmentRepository(database.db).listByTenant(TENANT);

  it('keeps main on the first verified domain when a second verification waits behind it', async () => {
    await insertDomain('first', null);
    await insertDomain('second', null);
    const verify = (target: Db, id: string) => createTenantDomainRepository(target).markVerified(TENANT, id, {
      verification: [], records: [], providerVerified: true, verifiedAt: at, lastCheckedAt: at, lastError: null,
    }, { id: `verified-${id}`, actorUserId: null });

    const { second, results } = await waitingBehindUncommitted(db, (tx) => verify(tx, 'first'), () => verify(db, 'second'));

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ id: 'first', verified: true }, { id: 'second', verified: true }]);
    expect(await storedAssignments()).toEqual([{ role: 'main', domainId: 'first' }]);
  });

  it('moves main to a domain that still exists when a removal waits behind another removal', async () => {
    await insertDomain('first', '2026-11-01T09:00:00.000Z');
    await insertDomain('second', '2026-11-02T09:00:00.000Z');
    await insertDomain('third', '2026-11-03T09:00:00.000Z');
    await createSurfaceAssignmentRepository(database.db).assign(TENANT, 'main', 'first', { id: 'assign-main', actorUserId: null, at });
    const remove = (target: Db, id: string) => createTenantDomainRepository(target).remove(TENANT, id, { id: `removed-${id}`, actorUserId: null, at });

    const { second, results } = await waitingBehindUncommitted(db, (tx) => remove(tx, 'second'), () => remove(db, 'first'));

    expect(second).toBe('blocked');
    expect(results).toEqual([true, true]);
    expect(await storedAssignments()).toEqual([{ role: 'main', domainId: 'third' }]);
  });

  it('records one removal when a second removal of the same domain waits behind it', async () => {
    await insertDomain('shop', at);
    const remove = (target: Db) => removeTenantDomain(ownerSession, { domain: 'shop.example.net' }, domainDepsFor(target));

    const { second, results } = await waitingBehindUncommitted(db, remove, () => remove(db));

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ ok: true }, { ok: false, error: { code: 'not_found' } }]);
    expect(await database.db.select({ kind: tenantDomainEvents.kind, domain: tenantDomainEvents.domain }).from(tenantDomainEvents))
      .toEqual([{ kind: 'domain_removed', domain: 'shop.example.net' }]);
  });

  it('drops a Studio reachability result that waits while Studio moves to another domain', async () => {
    await insertDomain('first', at);
    await insertDomain('second', at);
    const assignStudio = (target: Db, domainId: string) =>
      createSurfaceAssignmentRepository(target).assign(TENANT, 'studio', domainId, { id: `assign-${domainId}`, actorUserId: null, at });
    await assignStudio(database.db, 'first');

    const { second, results } = await waitingBehindUncommitted(
      db,
      (tx) => assignStudio(tx, 'second'),
      () => createStudioReachabilityRepository(db).record(TENANT, { domainId: 'first', assignmentId: 'assign-first:studio' }, { reachable: false, checkedAt: at }),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ ok: true }, false]);
    expect(await storedAssignments()).toEqual([{ role: 'studio', domainId: 'second' }]);
  });
});

describe('settings writes on a pool of one connection', () => {
  let pool: pg.Pool;
  let db: Db;

  const singleConnectionDeps = () => ({
    ...depsFor(createTenantRepository(db)),
    clock: { nowIso: () => '2027-03-01T10:00:00.000Z' },
  });

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: database.url, max: 1, connectionTimeoutMillis: 3_000 });
    db = drizzle(pool, { schema });
  });

  afterAll(async () => {
    await pool?.end();
  });

  it('checks the home space on the connection that holds the workspace row lock', async () => {
    await createSpaceRepository(database.db).create(TENANT, {
      id: 'space-open', tenantId: TENANT, slug: 'open', name: 'Open', description: null, visibility: 'members',
      productIds: [], publicReadOnly: true, position: 0, archivedAt: null, createdAt: '2026-11-01T09:00:00.000Z',
    });

    expect(await updateTenantSettings(ownerSession, { defaultHomeSpaceId: 'space-open' }, singleConnectionDeps()))
      .toMatchObject({ ok: true, value: { defaultHomeSpaceId: 'space-open' } });
    expect(await updateTenantSettings(ownerSession, { defaultHomeSpaceId: 'space-missing' }, singleConnectionDeps()))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect((await storedSettings()).defaultHomeSpaceId).toBe('space-open');
  });

  it('checks the binding period of taxation at destination on the connection that holds the workspace row lock', async () => {
    const createdAt = '2026-03-02T10:00:00.000Z';
    const chosen = {
      enabled: true, destinationTaxationChosen: true, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true,
    } as const;
    await database.db.update(tenants).set({ crossBorderVat: chosen }).where(eq(tenants.id, TENANT));
    await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.org', name: 'Buyer' });
    await database.db.insert(members).values({ id: 'member', tenantId: TENANT, userId: 'buyer', email: 'buyer@example.org', displayName: 'Buyer', createdAt });
    await database.db.insert(products).values({ id: 'product', tenantId: TENANT, type: 'course', description: '', slug: 'course', title: 'Course', priceCents: 10_000, currency: 'EUR', createdAt });
    await database.db.insert(orders).values(orderSchema.parse({
      id: 'order', tenantId: TENANT, memberId: 'member', productId: 'product', priceId: null, kind: 'one_time', status: 'paid', amountCents: 10_000, currency: 'EUR',
      provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0, createdAt, paidAt: createdAt, mode: 'live',
    }));
    await database.db.insert(orderVatDecisions).values({
      orderId: 'order', tenantId: TENANT, mode: 'live', status: 'pending', taxYear: 2026, decidedAt: createdAt, domestic: false, businessBuyer: false,
      decision: { taxPointDate: '2026-03-02', settings: chosen },
    });

    expect(await updateTenantSettings(ownerSession, { crossBorderVat: { ...chosen, enabled: false } }, singleConnectionDeps()))
      .toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining('binds until 2028-03-02') } });
    expect((await storedSettings()).crossBorderVat).toEqual(chosen);
  });
});

describe('concurrent settings writes', () => {
  it('keeps the owner change of a field outside the key grant when a keyed write straddles it', async () => {
    const { second, results } = await interleave(
      (repository) => keyWrite({ supportUrl: 'https://acme.example.test/help' }, depsFor(repository)),
      (repository) => updateTenantSettings(ownerSession, {
        checkoutReturnOrigins: ['https://shop.example.test'],
        directMessagesEnabled: false,
      }, depsFor(repository)),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ ok: true }, { ok: true }]);
    expect(await storedSettings()).toMatchObject({
      supportUrl: 'https://acme.example.test/help',
      checkoutReturnOrigins: ['https://shop.example.test'],
      directMessagesEnabled: false,
    });
  });

  it('keeps a keyed change made between an owner read and write and the owner change of a protected field', async () => {
    const { second, results } = await interleave(
      (repository) => updateTenantSettings(ownerSession, {
        checkoutReturnOrigins: ['https://shop.example.test'],
      }, depsFor(repository)),
      (repository) => keyWrite({ supportUrl: 'https://acme.example.test/help' }, depsFor(repository)),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ ok: true }, { ok: true }]);
    expect(await storedSettings()).toMatchObject({
      supportUrl: 'https://acme.example.test/help',
      checkoutReturnOrigins: ['https://shop.example.test'],
    });
  });

  it('keeps both changes when two owner sessions write different fields concurrently', async () => {
    const { second, results } = await interleave(
      (repository) => updateTenantSettings(ownerSession, {
        checkoutReturnOrigins: ['https://shop.example.test'],
      }, depsFor(repository)),
      (repository) => updateTenantSettings(ownerSession, { directMessagesEnabled: false }, depsFor(repository)),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ ok: true }, { ok: true }]);
    expect(await storedSettings()).toMatchObject({
      checkoutReturnOrigins: ['https://shop.example.test'],
      directMessagesEnabled: false,
    });
  });
});

describe('keyed settings write columns', () => {
  it('updates only the granted column and the content version', async () => {
    expect(await keyWrite({ supportUrl: 'https://acme.example.test/help' }, depsFor(createTenantRepository(loggingDb))))
      .toMatchObject({ ok: true, value: { supportUrl: 'https://acme.example.test/help', directMessagesEnabled: true } });

    expect(tenantUpdateColumns()).toEqual([['content_version', 'support_url']]);
  });

  it('adds only the VAT field the coherence rule clears when a key switches to an exemption', async () => {
    expect(await keyWrite({
      invoiceVatMode: 'exempt',
      invoiceExemptionBasisKind: 'art_113_1',
      invoiceExemptionBasis: 'art. 113 ust. 1',
    }, depsFor(createTenantRepository(loggingDb)))).toMatchObject({
      ok: true,
      value: { invoiceVatMode: 'exempt', invoiceVatRatePercent: null, invoiceExemptionBasisKind: 'art_113_1' },
    });

    expect(tenantUpdateColumns()).toEqual([[
      'content_version',
      'invoice_exemption_basis',
      'invoice_exemption_basis_kind',
      'invoice_vat_mode',
      'invoice_vat_rate_percent',
    ]]);
    const [row] = await database.db.select({ rate: tenants.invoiceVatRatePercent }).from(tenants).where(eq(tenants.id, TENANT));
    expect(row?.rate).toBeNull();
  });
});
