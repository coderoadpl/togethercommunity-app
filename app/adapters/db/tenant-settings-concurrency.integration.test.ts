import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import { createWorkspaceFurgonetkaSourceRepository } from './workspace-furgonetka-source.js';
import { createWorkspaceEmailSourceRepository } from './workspace-email-source.js';
import { user } from './schema.js';
import { tenantSecrets } from './schema.js';
import { tenantConfigSources } from './schema.js';
import { organizationSecrets } from './schema.js';
import { organizations } from './schema.js';
import { organizationMembers } from './schema.js';
import { organizationFurgonetkaSlots } from './schema.js';
import { marketingSnsInbox } from './schema.js';
import { furgonetkaSlots } from './schema.js';
import { createTenantSecretScan } from './repositories.js';
import { createTenantSecretRepository } from './repositories.js';
import { createOrganizationSecretRepository } from './organizations.js';
import { createEffectiveTenantConfigReader } from './organizations.js';
import { sesStateFingerprintOf } from './marketing-repositories.js';
import { createTenantSesSettingsRepository } from './marketing-repositories.js';
import { createMarketingDeliveryTransaction } from './marketing-delivery-transactions.js';
import { createFurgonetkaTrackingRepository } from './furgonetka-tracking.js';
import { createOrganizationFurgonetkaSettingsStore } from './furgonetka-settings.js';
import { createFurgonetkaSettingsStore } from './furgonetka-settings.js';
import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createEmailHmac } from '../crypto/email-hmac.js';
import { createContentHash } from '../crypto/content-hash.js';
import { recordVerifiedMarketingSnsEnvelope } from '#core/server/usecases/marketing-sns-inbox.js';
import { type TenantSesSettings } from '#core/domain/index.js';
import { tenantSesSettingsSchema } from '#core/domain/index.js';
import { ok } from '#core/domain/index.js';
import { sql } from 'drizzle-orm';
import { createSurfaceAssignmentRepository } from './surface-assignment-repository.js';
import { createTenantDomainRepository } from './repositories.js';
import { createSpaceRepository } from './repositories.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  capabilitiesForPrincipal,
  shopManagementCapabilities,
  type Identity,
  type UpdateTenantSettingsInput,
} from '#core/domain/index.js';
import type { Ctx } from '#core/server/context.js';
import type { TenantRepository } from '#core/server/ports.js';
import { updateTenantSettings, type TenantSettingsDeps } from '#core/server/usecases/tenant-settings.js';

import type { Db } from './client.js';
import { createTenantRepository } from './repositories.js';
import * as schema from './schema.js';
import { tenants } from './schema.js';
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
  config?: PgTransactionConfig,
): Promise<{ second: 'settled' | 'blocked'; results: [First, Second] }> => {
  const gate = createGate();
  const uncommitted = db.transaction(async (tx) => {
    const result = await first(tx);
    await gate.pause();
    return result;
  }, config);
  await gate.reached;
  const waiting = second();
  const secondState = await settledOrBlocked(waiting);
  gate.release();
  return { second: secondState, results: await Promise.all([uncommitted, waiting]) };
};

const interleave = async (
  paused: (repository: TenantRepository) => Promise<unknown>,
  between: (repository: TenantRepository) => Promise<unknown>,
): Promise<{ second: 'settled' | 'blocked'; results: [unknown, unknown] }> => {
  const gate = createGate();
  const first = paused(pausedBetweenReadAndWrite(createTenantRepository(database.db), gate));
  await gate.reached;
  const second = between(createTenantRepository(database.db));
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
});

describe('seller edits from an outdated copy', () => {
  const loadedSeller = {
    invoiceVatMode: 'rate', invoiceVatRatePercent: 23, invoiceExemptionBasisKind: null, invoiceExemptionBasis: null,
    invoiceSellerName: 'Example Seller', invoiceSellerAddress: 'Example Street 1',
  } as const;
  const exempt = {
    invoiceVatMode: 'exempt', invoiceVatRatePercent: null, invoiceExemptionBasisKind: 'other_statute', invoiceExemptionBasis: 'Example Act, section 1',
  } as const;
  const newerSeller = { ...exempt, invoiceSellerName: 'Renamed Seller' };
  const store = (values: Partial<typeof tenants.$inferInsert>) => database.db.update(tenants).set(values).where(eq(tenants.id, TENANT));
  const save = (patch: UpdateTenantSettingsInput) => updateTenantSettings(ownerSession, patch, depsFor(createTenantRepository(database.db)));

  beforeEach(() => store(loadedSeller));

  it('keeps the newer VAT treatment, exemption basis and name when only the address is saved', async () => {
    const outdatedCopy = await storedSettings();
    expect(await save(newerSeller)).toMatchObject({ ok: true });
    expect(outdatedCopy).toMatchObject(loadedSeller);

    expect(await save({ invoiceSellerAddress: 'Example Street 2' })).toMatchObject({ ok: true });
    expect(await storedSettings()).toMatchObject({ ...newerSeller, invoiceSellerAddress: 'Example Street 2' });
  });

  it('keeps a newer VAT rate when only the address is saved', async () => {
    expect(await save({ ...loadedSeller, invoiceVatRatePercent: 8 })).toMatchObject({ ok: true });

    expect(await save({ invoiceSellerAddress: 'Example Street 2' })).toMatchObject({ ok: true });
    expect(await storedSettings()).toMatchObject({ ...loadedSeller, invoiceVatRatePercent: 8, invoiceSellerAddress: 'Example Street 2' });
  });

  it('keeps both edits when the VAT group and the address are saved at the same time', async () => {
    const { second, results } = await interleave(
      (repository) => updateTenantSettings(ownerSession, exempt, depsFor(repository)),
      (repository) => updateTenantSettings(ownerSession, { invoiceSellerAddress: 'Example Street 2' }, depsFor(repository)),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ ok: true }, { ok: true }]);
    expect(await storedSettings()).toMatchObject({ ...loadedSeller, ...exempt, invoiceSellerAddress: 'Example Street 2' });
  });

  it('replaces every field when the complete set is sent', async () => {
    await store(newerSeller);

    expect(await save(loadedSeller)).toMatchObject({ ok: true });
    expect(await storedSettings()).toMatchObject(loadedSeller);
  });
});

describe('sign-in notice edits from an outdated copy', () => {
  const save = (signInNotice: UpdateTenantSettingsInput['signInNotice']) =>
    updateTenantSettings(ownerSession, { signInNotice }, depsFor(createTenantRepository(database.db)));

  beforeEach(() => database.db.update(tenants).set({ signInNotice: { enabled: false, text: 'Welcome' } }).where(eq(tenants.id, TENANT)));

  it('keeps the switch turned on after the outdated copy was read', async () => {
    const outdatedCopy = await storedSettings();
    expect(await save({ enabled: true })).toMatchObject({ ok: true });
    expect(outdatedCopy.signInNotice).toEqual({ enabled: false, text: 'Welcome' });

    expect(await save({ text: 'Welcome back' })).toMatchObject({ ok: true, value: { signInNotice: { enabled: true, text: 'Welcome back' } } });
    expect((await storedSettings()).signInNotice).toEqual({ enabled: true, text: 'Welcome back' });
  });

  it('keeps both edits when two sessions edit different fields at the same time', async () => {
    const { second, results } = await interleave(
      (repository) => updateTenantSettings(ownerSession, { signInNotice: { enabled: true } }, depsFor(repository)),
      (repository) => updateTenantSettings(ownerSession, { signInNotice: { text: 'Welcome back' } }, depsFor(repository)),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ ok: true }, { ok: true }]);
    expect((await storedSettings()).signInNotice).toEqual({ enabled: true, text: 'Welcome back' });
  });

  it('replaces both fields when the complete object is sent', async () => {
    expect(await save({ enabled: true, text: '' })).toMatchObject({ ok: true });
    expect((await storedSettings()).signInNotice).toEqual({ enabled: true, text: '' });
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

describe('settings replaced as a whole from an outdated copy', () => {
  type WholeSettings = Pick<UpdateTenantSettingsInput, 'checkoutAppearance' | 'checkoutReturnOrigins' | 'shippingRates'>;
  const locker = {
    id: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true,
  } as const;
  const courier = { ...locker, id: 'courier', label: 'Courier', carrier: 'other', pickupPoint: 'none' } as const;
  const copies: { field: string; read: WholeSettings; newer: WholeSettings; edited: WholeSettings }[] = [
    {
      field: 'checkoutReturnOrigins',
      read: { checkoutReturnOrigins: ['https://shop.example.test', 'https://old.example.test'] },
      newer: { checkoutReturnOrigins: ['https://shop.example.test'] },
      edited: { checkoutReturnOrigins: ['https://shop.example.test', 'https://old.example.test', 'https://extra.example.test'] },
    },
    {
      field: 'shippingRates',
      read: { shippingRates: [locker, courier] },
      newer: { shippingRates: [{ ...locker, amountCents: 1799 }, courier] },
      edited: { shippingRates: [locker, { ...courier, active: false }] },
    },
    {
      field: 'checkoutAppearance',
      read: { checkoutAppearance: { displayName: 'Studio' } },
      newer: { checkoutAppearance: { displayName: 'Studio', buttonColor: '#123456' } },
      edited: { checkoutAppearance: { displayName: 'Renamed studio' } },
    },
  ];
  const save = (patch: UpdateTenantSettingsInput, repository = createTenantRepository(database.db)) =>
    updateTenantSettings(ownerSession, patch, depsFor(repository));

  describe.each(copies)('$field', ({ field, read, newer, edited }) => {
    const refusal = { ok: false, error: { code: 'conflict', message: `Settings changed since they were read: ${field}` } };

    beforeEach(async () => {
      expect(await save(read)).toMatchObject({ ok: true });
    });

    it('refuses the outdated copy, writes nothing and accepts the edit from the newer value', async () => {
      expect(await save({ ...newer, startedFrom: read })).toMatchObject({ ok: true });
      const beforeRefusal = await storedSettings();

      expect(await save({ ...edited, directMessagesEnabled: false, startedFrom: read })).toMatchObject(refusal);
      expect(await storedSettings()).toEqual(beforeRefusal);
      expect(beforeRefusal).toMatchObject(newer);

      expect(await save({ ...edited, startedFrom: newer })).toMatchObject({ ok: true, value: edited });
      expect(await storedSettings()).toMatchObject(edited);
    });

    it('refuses the second of two overlapping sessions that started from the same copy', async () => {
      const { second, results } = await interleave(
        (repository) => save({ ...newer, startedFrom: read }, { ...repository, findSettings: createTenantRepository(database.db).findSettings }),
        (repository) => save({ ...edited, startedFrom: read }, repository),
      );

      expect(second).toBe('blocked');
      expect(results).toMatchObject([{ ok: true }, refusal]);
      expect(await storedSettings()).toMatchObject(newer);
    });

    it('replaces the stored value for a caller that sends only the complete value', async () => {
      expect(await save(newer)).toMatchObject({ ok: true });
      expect(await save(edited)).toMatchObject({ ok: true });
      expect((await storedSettings())).toMatchObject(edited);
    });
  });

  it('accepts a copy that differs from the stored lists only where the order does not count', async () => {
    const abroad = { ...courier, shipsTo: ['PL', 'DE'] } satisfies NonNullable<WholeSettings['shippingRates']>[number];
    expect(await save({ checkoutReturnOrigins: ['https://a.example.test', 'https://b.example.test'], shippingRates: [locker, abroad] })).toMatchObject({ ok: true });

    expect(await save({
      checkoutReturnOrigins: ['https://a.example.test'],
      startedFrom: { checkoutReturnOrigins: ['https://B.example.test/', 'https://a.example.test'], shippingRates: [locker, { ...abroad, shipsTo: ['DE', 'PL'] }] },
    })).toMatchObject({ ok: true });
    expect(await storedSettings()).toMatchObject({ checkoutReturnOrigins: ['https://a.example.test'], shippingRates: [locker, abroad] });
  });

  it('keeps the order of delivery options and refuses a copy from before a reorder', async () => {
    expect(await save({ shippingRates: [locker, courier] })).toMatchObject({ ok: true });
    expect((await storedSettings()).shippingRates?.map((rate) => rate.id)).toEqual(['locker', 'courier']);

    expect(await save({ shippingRates: [courier, locker], startedFrom: { shippingRates: [locker, courier] } })).toMatchObject({ ok: true });
    expect((await storedSettings()).shippingRates?.map((rate) => rate.id)).toEqual(['courier', 'locker']);

    expect(await save({ shippingRates: [{ ...locker, amountCents: 1799 }, courier], startedFrom: { shippingRates: [locker, courier] } }))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect((await storedSettings()).shippingRates?.map((rate) => rate.id)).toEqual(['courier', 'locker']);
  });

  it('refuses a starting point sent with a shop management key', async () => {
    expect(await updateTenantSettings(keyCtx, { shippingRates: [locker], startedFrom: { shippingRates: [] } }, depsFor(createTenantRepository(database.db)), {
      shopManagementKeyGrant: { operation: 'shop-settings:update', fields: ['shippingRates'] },
    })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});

describe.each(['read committed', 'repeatable read'])('concurrent SES settings and Furgonetka webhook operations with %s as the session default', (isolation) => {
  const at = '2026-11-01T09:00:00.000Z';
  const binding = { slot: 'sandbox' as const, companyId: 42, generation: 'generation-1' };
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

  beforeEach(insertOrganizationWithWorkspace);

  const sesSettings = (overrides: Partial<TenantSesSettings> = {}) => tenantSesSettingsSchema.parse({
    tenantId: TENANT, fromAddress: 'news@mail.example.net', fromName: 'Acme', identity: 'mail.example.net', identityVerifiedAt: null,
    identityCheckedAt: null, identityCheckError: null, configurationSet: null, snsTopicArn: null, snsSubscriptionEndpoint: null,
    snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: true, webhookToken: 'example-webhook-token-0001',
    quotaRatePerSec: 0, quotaDaily: 0, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: true, webhookVerifiedAt: null,
    footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null,
    ...overrides,
  });

  const insertConnectedFurgonetkaSlots = async () => {
    const grant = { ciphertext: JSON.stringify({ accessToken: 'access', refreshToken: 'refresh' }), iv: 'iv', authTag: 'tag' };
    await database.db.insert(furgonetkaSlots).values({ tenantId: TENANT, ...binding, grant });
    await database.db.insert(organizationFurgonetkaSlots).values({
      organizationId: 'org', slot: 'sandbox', companyId: 77, generation: 'org-generation', grant,
      defaults: {
        sender: { name: 'Warehouse', email: 'dispatch@example.org', phone: '+48500000000', street: 'Example Road 1', city: 'Example City', postcode: '00-001' },
        sendingPoints: {}, parcel: { lengthCm: 20, widthCm: 15, heightCm: 10, weightKg: 1 }, labelMode: 'printed', printFormat: 'pdf_a6',
      },
    });
    await database.db.insert(organizationSecrets).values((['clientId', 'clientSecret'] as const).map((field) => ({
      id: `org-${field}`, organizationId: 'org', key: `furgonetka.sandbox.${field}` as const, ciphertext: field, iv: 'iv', authTag: 'tag', maskedPreview: '***', updatedAt: at,
    })));
  };

  const switchFurgonetkaToOrganization = (target: Db) =>
    createWorkspaceFurgonetkaSourceRepository(target, { decrypt: ({ ciphertext }) => ok(ciphertext) }, { nowIso: () => at })
      .change(TENANT, switchToOrganizationBy(`tenant-audit-${isolation}`));

  it('refuses a sender that waits while the workspace removes the domain that covers it', async () => {
    await createTenantDomainRepository(database.db).insert(TENANT, tenantDomainFixture({
      id: 'd-mail', tenantId: TENANT, domain: 'mail.example.net', verified: true, providerVerified: true, verifiedAt: at, createdAt: at,
    }));
    const settings = sesSettings();
    const save = (fromName: string, stored: { identity: string | null; fromAddress: string | null }) =>
      createTenantSesSettingsRepository(db).upsertIfSesStateMatches?.(TENANT, { ...settings, fromName }, {
        source: 'workspace', sesStateFingerprint: sesStateFingerprintOf('workspace', null, []), requireOrganizationOwnerUserId: 'org-owner', ...stored,
      });
    expect(await save('Acme', { identity: null, fromAddress: null })).toMatchObject({ fromName: 'Acme' });

    const { second, results } = await waitingBehindUncommitted(
      db,
      (tx) => createTenantDomainRepository(tx).remove(TENANT, 'd-mail', { id: 'removed-mail', actorUserId: null, at }),
      async () => save('Renamed', settings),
    );

    expect(second).toBe('blocked');
    expect(results).toEqual([true, null]);
    expect(await createTenantSesSettingsRepository(database.db).findByTenant(TENANT)).toMatchObject({ fromName: 'Acme' });
  });

  it('refuses a quota refresh that waits while the workspace changes its sender identity', async () => {
    const settings = sesSettings();
    await createTenantSesSettingsRepository(database.db).upsert(TENANT, settings);
    const expected = {
      source: 'workspace' as const, sesStateFingerprint: sesStateFingerprintOf('workspace', null, []), identity: settings.identity, fromAddress: settings.fromAddress,
    };
    const quota = { quotaRatePerSec: 14, quotaDaily: 50_000, quotaSentLast24Hours: 12, quotaRefreshedAt: at, inSandbox: false };

    const { second, results } = await waitingBehindUncommitted(
      db,
      async (tx) => createTenantSesSettingsRepository(tx).upsertIfSesStateMatches?.(TENANT, {
        ...settings, identity: 'example.net', fromAddress: 'news@example.net',
      }, expected),
      () => createTenantSesSettingsRepository(db).updateQuotaIfSesStateMatches(TENANT, quota, expected),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ identity: 'example.net' }, false]);
    expect(await createTenantSesSettingsRepository(database.db).findByTenant(TENANT)).toMatchObject({ identity: 'example.net', quotaDaily: 0, inSandbox: true });
  });

  const quota = { quotaRatePerSec: 14, quotaDaily: 50_000, quotaSentLast24Hours: 12, quotaRefreshedAt: at, inSandbox: false };

  const quotaExpectationFor = async (source: 'workspace' | 'organization') => {
    const settings = sesSettings();
    await createTenantSesSettingsRepository(database.db).upsert(TENANT, settings);
    if (source === 'organization') {
      await database.db.insert(tenantConfigSources).values({
        tenantId: TENANT, configGroup: 'email_transport', source, updatedAt: at, updatedByUserId: 'org-owner',
      });
    }
    const { sesStateFingerprint } = await createEffectiveTenantConfigReader(database.db).readEmailTransport(TENANT);
    return { source, sesStateFingerprint, identity: settings.identity, fromAddress: settings.fromAddress };
  };

  const regionRow = (region: string) => ({
    id: `region-${region}`, key: 'ses.region' as const, ciphertext: region, iv: 'iv', authTag: 'tag', maskedPreview: '***', updatedAt: at,
  });

  const organizationSecretInput = { group: 'email_transport' as const, audit: {
    id: `secret-audit-${isolation}`, actorUserId: 'org-owner', actorEmail: 'org-owner@example.org', actorKeyId: null, at, kind: 'secret.set' as const, subjectTenantId: null, subjectUserId: null,
  } };

  const replaceOrganizationCredential = (target: Db): Promise<unknown> => target.transaction(async (tx) => {
    expect(await tx.execute(sql`show transaction_isolation`)).toMatchObject({ rows: [{ transaction_isolation: 'read committed' }] });
    await createOrganizationSecretRepository(tx).set('org', { secret: regionRow('second'), ...organizationSecretInput });
  }, { isolationLevel: 'read committed' });

  const credentialWrites = {
    'the first insertion of a workspace credential': {
      source: 'workspace', stored: false, transaction: undefined,
      write: (target: Db): Promise<unknown> => createTenantSecretRepository(target).upsert(TENANT, { ...regionRow('second'), tenantId: TENANT }),
    },
    'the replacement of a workspace credential': {
      source: 'workspace', stored: true, transaction: undefined,
      write: (target: Db): Promise<unknown> => createTenantSecretRepository(target).upsert(TENANT, { ...regionRow('second'), tenantId: TENANT }),
    },
    'a batch write of workspace credentials': {
      source: 'workspace', stored: true, transaction: undefined,
      write: (target: Db): Promise<unknown> => createTenantSecretRepository(target).upsertMany(TENANT, [{ ...regionRow('second'), tenantId: TENANT }]),
    },
    'the deletion of a workspace credential': {
      source: 'workspace', stored: true, transaction: undefined,
      write: (target: Db): Promise<unknown> => createTenantSecretRepository(target).delete(TENANT, 'ses.region'),
    },
    'the deletion of a workspace credential row': {
      source: 'workspace', stored: true, transaction: undefined,
      write: (target: Db): Promise<unknown> => createTenantSecretScan(target).deleteById('region-first'),
    },
    'the first insertion of an inherited organization credential': {
      source: 'organization', stored: false, transaction: { isolationLevel: 'read committed' },
      write: replaceOrganizationCredential,
    },
    'the replacement of an inherited organization credential': {
      source: 'organization', stored: true, transaction: { isolationLevel: 'read committed' },
      write: replaceOrganizationCredential,
    },
    'the suspension of the organization that owns the inherited credentials': {
      source: 'organization', stored: true, transaction: undefined,
      write: async (target: Db): Promise<unknown> => target.update(organizations).set({ status: 'suspended' }).where(eq(organizations.id, 'org')),
    },
    'a batch removal of a workspace credential': {
      source: 'workspace', stored: true, transaction: undefined,
      write: (target: Db): Promise<unknown> => createTenantSecretRepository(target).upsertMany(
        TENANT, [{ ...regionRow('second'), id: 'sender', key: 'smtp.host', tenantId: TENANT }], { remove: ['ses.region'] },
      ),
    },
  } as const;
  const credentialWriteNames = ['the first insertion of a workspace credential', 'the replacement of a workspace credential',
    'a batch write of workspace credentials', 'the deletion of a workspace credential', 'the deletion of a workspace credential row',
    'a batch removal of a workspace credential', 'the first insertion of an inherited organization credential',
    'the replacement of an inherited organization credential', 'the suspension of the organization that owns the inherited credentials'] as const;

  const prepareCredentials = async ({ source, stored }: { source: 'workspace' | 'organization'; stored: boolean }) => {
    if (stored) {
      await (source === 'workspace'
        ? database.db.insert(tenantSecrets).values({ ...regionRow('first'), tenantId: TENANT })
        : database.db.insert(organizationSecrets).values({ ...regionRow('first'), organizationId: 'org' }));
    }
    return quotaExpectationFor(source);
  };

  it.each(credentialWriteNames)('makes %s wait until a compared quota refresh has committed', async (name) => {
    const { write, ...credentials } = credentialWrites[name];
    const expected = await prepareCredentials(credentials);

    const { second, results } = await waitingBehindUncommitted(
      db,
      (tx) => createTenantSesSettingsRepository(tx).updateQuotaIfSesStateMatches(TENANT, quota, expected),
      () => write(db),
    );

    expect(second).toBe('blocked');
    expect(results[0]).toBe(true);
    expect(await createTenantSesSettingsRepository(database.db).findByTenant(TENANT)).toMatchObject(quota);
    expect((await createEffectiveTenantConfigReader(database.db).readEmailTransport(TENANT)).sesStateFingerprint).not.toBe(expected.sesStateFingerprint);
  });

  it.each(credentialWriteNames)('refuses a quota refresh that waits behind %s', async (name) => {
    const { write, transaction, ...credentials } = credentialWrites[name];
    const expected = await prepareCredentials(credentials);

    const { second, results } = await waitingBehindUncommitted(
      db,
      write,
      () => createTenantSesSettingsRepository(db).updateQuotaIfSesStateMatches(TENANT, quota, expected),
      transaction,
    );

    expect(second).toBe('blocked');
    expect(results[1]).toBe(false);
    expect(await createTenantSesSettingsRepository(database.db).findByTenant(TENANT)).toMatchObject({ quotaDaily: 0, inSandbox: true });
  });

  it('reads the Furgonetka webhook as inherited when the read waits behind a switch to the organization connection', async () => {
    await insertConnectedFurgonetkaSlots();
    expect(await createFurgonetkaTrackingRepository(db).readWebhook(TENANT, 'sandbox')).toMatchObject(binding);

    const { second, results } = await waitingBehindUncommitted(
      db,
      switchFurgonetkaToOrganization,
      () => createFurgonetkaTrackingRepository(db).readWebhook(TENANT, 'sandbox'),
    );

    expect(second).toBe('blocked');
    expect(results).toEqual([{ status: 'changed' }, 'inherited']);
  });

  it('keeps the workspace Furgonetka webhook when a rotation waits behind a switch to the organization connection', async () => {
    await insertConnectedFurgonetkaSlots();
    const rotate = (current: string | null, hash: string) =>
      createFurgonetkaTrackingRepository(db).rotateWebhook(TENANT, { ...binding, nonce: current }, `nonce-${hash}`, hash);
    expect(await rotate(null, 'first')).toBe('rotated');

    const { second, results } = await waitingBehindUncommitted(db, switchFurgonetkaToOrganization, () => rotate('nonce-first', 'second'));

    expect(second).toBe('blocked');
    expect(results).toEqual([{ status: 'changed' }, 'inherited']);
    expect(await database.db.select({ nonce: furgonetkaSlots.webhookNonce, hash: furgonetkaSlots.webhookHash }).from(furgonetkaSlots))
      .toEqual([{ nonce: 'nonce-first', hash: 'first' }]);
  });

  it('refuses an organization Furgonetka webhook rotation that waits behind another rotation of the same link', async () => {
    await insertConnectedFurgonetkaSlots();
    const current = { slot: 'sandbox' as const, companyId: 77, generation: 'org-generation', nonce: null };
    const rotate = async (target: Db, hash: string) =>
      createFurgonetkaTrackingRepository(target).rotateOrganizationWebhook?.('org', current, `nonce-${hash}`, hash);

    const { second, results } = await waitingBehindUncommitted(db, (tx) => rotate(tx, 'first'), () => rotate(db, 'second'));

    expect(second).toBe('blocked');
    expect(results).toEqual([true, false]);
    expect(await database.db.select({ nonce: organizationFurgonetkaSlots.webhookNonce, hash: organizationFurgonetkaSlots.webhookHash })
      .from(organizationFurgonetkaSlots)).toEqual([{ nonce: 'nonce-first', hash: 'first' }]);
  });

  it.each([
    { stored: 'the first link', previous: null },
    { stored: 'a replacement of the current link', previous: 'nonce-previous' },
  ])('refuses a Furgonetka webhook rotation that waits behind another one storing $stored', async ({ previous }) => {
    await insertConnectedFurgonetkaSlots();
    if (previous !== null) {
      await database.db.update(furgonetkaSlots).set({ webhookNonce: previous, webhookHash: 'previous', webhookGeneration: binding.generation });
    }
    const read = await createFurgonetkaTrackingRepository(db).readWebhook(TENANT, 'sandbox');
    if (read === null || read === 'inherited') throw new Error('Expected a connected workspace slot');
    expect(read.nonce).toBe(previous);
    const rotate = (target: Db, hash: string) => createFurgonetkaTrackingRepository(target).rotateWebhook(TENANT, read, `nonce-${hash}`, hash);

    const { second, results } = await waitingBehindUncommitted(db, (tx) => rotate(tx, 'first'), () => rotate(db, 'second'));

    expect(second).toBe('blocked');
    expect(await database.db.select({ nonce: furgonetkaSlots.webhookNonce, hash: furgonetkaSlots.webhookHash }).from(furgonetkaSlots))
      .toEqual([{ nonce: 'nonce-first', hash: 'first' }]);
    expect(results).toEqual(['rotated', 'conflict']);
  });

  it('refuses a Furgonetka connection change that waits behind a switch to the organization connection', async () => {
    await insertConnectedFurgonetkaSlots();
    const connectCompany = (companyId: number) => createFurgonetkaSettingsStore(db, { nextId: () => 'unused-generation' })
      .change(TENANT, 'sandbox', (connection) => {
        connection.companyId = companyId;
        return ok({ value: companyId });
      });
    expect(await connectCompany(43)).toEqual(ok(43));

    const { second, results } = await waitingBehindUncommitted(db, switchFurgonetkaToOrganization, () => connectCompany(44));

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ status: 'changed' }, { ok: false, error: { code: 'conflict' } }]);
    expect(await database.db.select({ companyId: furgonetkaSlots.companyId }).from(furgonetkaSlots)).toEqual([{ companyId: 43 }]);
  });

  it('checks a Furgonetka map change against the organization connection when it waits behind the switch to it', async () => {
    await insertConnectedFurgonetkaSlots();
    const effectiveConnection = async () => createFurgonetkaSettingsStore(db, { nextId: () => 'unused-generation' })
      .changeMap?.(TENANT, 'sandbox', (_connection, effective) => ok({ value: effective }));
    expect(await effectiveConnection()).toMatchObject({ ok: true, value: { source: 'workspace', companyId: 42, generation: 'generation-1' } });

    const { second, results } = await waitingBehindUncommitted(db, switchFurgonetkaToOrganization, effectiveConnection);

    expect(second).toBe('blocked');
    expect(results).toMatchObject([
      { status: 'changed' },
      { ok: true, value: { source: 'organization', organizationId: 'org', companyId: 77, generation: 'org-generation' } },
    ]);
  });

  it('counts the workspace as inheriting when an organization Furgonetka change waits behind its switch', async () => {
    await insertConnectedFurgonetkaSlots();
    const readInherited = () => createOrganizationFurgonetkaSettingsStore(db, { nextId: () => 'unused-generation' })
      .change('org', 'sandbox', (_connection, _credentials, _state, { inherited }) => ok({ value: inherited }));
    expect(await readInherited()).toEqual(ok(false));

    const { second, results } = await waitingBehindUncommitted(db, switchFurgonetkaToOrganization, readInherited);

    expect(second).toBe('blocked');
    expect(results).toEqual([{ status: 'changed' }, ok(true)]);
  });

  it('clears the sender verification of a workspace whose switch to the organization a new SES key waited for', async () => {
    await createTenantDomainRepository(database.db).insert(TENANT, tenantDomainFixture({
      id: 'd-mail', tenantId: TENANT, domain: 'mail.example.net', verified: true, providerVerified: true, verifiedAt: at, createdAt: at,
    }));
    const settings = sesSettings();
    await createTenantSesSettingsRepository(database.db).upsert(TENANT, settings);
    const switchAndVerifySender = async (tx: Db) => {
      const change = await createWorkspaceEmailSourceRepository(tx).change(TENANT, {
        ...switchToOrganizationBy(`tenant-audit-ses-${isolation}`), expectedSource: 'workspace', expectedOrganizationSecrets: {}, expectedSender: settings,
      });
      const verified = await createTenantSesSettingsRepository(tx).upsert(TENANT, { ...settings, identityVerifiedAt: at, broadcastsEnabled: true });
      return { change: change.status, broadcastsEnabled: verified.broadcastsEnabled };
    };

    const { second, results } = await waitingBehindUncommitted(
      db,
      switchAndVerifySender,
      () => createOrganizationSecretRepository(db).set('org', {
        secret: { id: 'org-ses-key', key: 'ses.accessKeyId', ciphertext: 'replaced', iv: 'iv', authTag: 'tag', maskedPreview: '***', updatedAt: at },
        group: 'email_transport',
        audit: { ...auditBy('org-owner', 'secret-audit'), kind: 'secret.set' },
      }),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ change: 'changed', broadcastsEnabled: true }, { status: 'set' }]);
    expect(await createTenantSesSettingsRepository(database.db).findByTenant(TENANT))
      .toMatchObject({ identityVerifiedAt: null, broadcastsEnabled: false });
  });

  it('refuses a delivery notification for a topic that a sender settings change it waited for replaced', async () => {
    const settings = sesSettings({ snsTopicArn: 'topic-a' });
    await createTenantSesSettingsRepository(database.db).upsert(TENANT, settings);
    const encryptionKey = Buffer.alloc(32, 1).toString('base64');
    const receive = (messageId: string) => recordVerifiedMarketingSnsEnvelope(
      { identity: owner, capabilities: capabilitiesForPrincipal('webhook') },
      { envelope: { type: 'Notification', messageId, topicArn: 'topic-a', timestamp: at, message: '{}', subscribeUrl: null } },
      {
        delivery: createMarketingDeliveryTransaction(db, createSecretCrypto(encryptionKey)),
        hash: createContentHash(), hmac: createEmailHmac(encryptionKey), clock: { nowIso: () => at }, ids: { nextId: () => `receipt-${messageId}` },
      },
    );
    expect(await receive('first')).toMatchObject({ ok: true, value: { snsMessageId: 'first' } });

    const { second, results } = await waitingBehindUncommitted(
      db,
      async (tx) => createTenantSesSettingsRepository(tx).upsertIfSesStateMatches?.(TENANT, { ...settings, snsTopicArn: 'topic-b' }, {
        source: 'workspace', sesStateFingerprint: sesStateFingerprintOf('workspace', null, []), identity: settings.identity, fromAddress: settings.fromAddress,
      }),
      () => receive('second'),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ snsTopicArn: 'topic-b' }, { ok: false, error: { code: 'forbidden' } }]);
    expect(await database.db.select({ messageId: marketingSnsInbox.snsMessageId }).from(marketingSnsInbox)).toEqual([{ messageId: 'first' }]);
  });
});


const insertOrganizationWithWorkspace = async (): Promise<void> => {
  const at = '2026-11-01T09:00:00.000Z';
  await database.db.delete(organizations);
  await database.db.insert(organizations).values({ id: 'org', slug: 'holding', name: 'Holding', createdAt: at, updatedAt: at });
  await database.db.insert(user).values({ id: 'org-owner', email: 'org-owner@example.org', name: 'Owner' }).onConflictDoNothing();
  await database.db.insert(organizationMembers).values({
    id: 'org-member', organizationId: 'org', userId: 'org-owner', role: 'owner', createdAt: at, createdByUserId: 'org-owner',
  });
  await database.db.update(tenants).set({ organizationId: 'org' }).where(eq(tenants.id, TENANT));
};


const switchToOrganizationBy = (tenantAuditId: string) => {
  const audit = { actorUserId: 'org-owner', actorEmail: 'org-owner@example.org', at: '2026-11-01T09:00:00.000Z', kind: 'config_source.changed' as const };
  return {
    organizationId: 'org',
    source: 'organization' as const,
    actor: { side: 'organization' as const, userId: 'org-owner' },
    organizationAudit: { ...audit, id: 'organization-audit', actorKeyId: null, subjectTenantId: TENANT, subjectUserId: null },
    tenantAudit: { ...audit, id: tenantAuditId, subjectMemberId: null },
  };
};


const auditBy = (userId: string, id: string) => ({
  id, actorUserId: userId, actorEmail: `${userId}@example.org`, actorKeyId: null, subjectTenantId: null, subjectUserId: null, at: '2026-11-01T09:00:00.000Z',
});
