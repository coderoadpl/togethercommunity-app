import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  capabilitiesForPrincipal,
  CROSS_BORDER_VAT_DISABLED,
  err,
  ok,
  orderSchema,
  shopManagementCapabilities,
  tenantSesSettingsSchema,
  type Identity,
  type Order,
  type TenantSesSettings,
  type UpdateTenantSettingsInput,
} from '#core/domain/index.js';
import type { OrderVatDecision } from '#core/domain/cross-border-vat.js';
import { SURFACE_ASSIGNMENT_REFUSALS } from '#core/domain/surface-domain.js';
import type { Ctx } from '#core/server/context.js';
import type { CampaignRepository, TenantRepository } from '#core/server/ports.js';
import { createObjectStorageFake, fakeStorageSecrets } from '#core/server/testing/object-storage-fake.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';
import { dispatchMarketingOutbox } from '#core/server/usecases/marketing-dispatch.js';
import { campaignTick, cancelCampaign, pauseCampaign, sendMarketingMessages } from '#core/server/usecases/marketing-email.js';
import { processMarketingSnsInbox, recordVerifiedMarketingSnsEnvelope } from '#core/server/usecases/marketing-sns-inbox.js';
import { removeTenantDomain, type TenantDomainDeps } from '#core/server/usecases/tenant-domains.js';
import { updateTenantSettings, type TenantSettingsDeps } from '#core/server/usecases/tenant-settings.js';

import { createContentHash } from '../crypto/content-hash.js';
import { createEmailHmac } from '../crypto/email-hmac.js';
import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createManualDomainProvisioner } from '../domains/manual.js';
import { createCronMarketingScheduler } from '../scheduler/marketing.js';
import type { Db } from './client.js';
import { createCouponRedemptionRepository } from './coupon-repositories.js';
import { createFurgonetkaSettingsStore, createOrganizationFurgonetkaSettingsStore } from './furgonetka-settings.js';
import { createFurgonetkaTrackingRepository } from './furgonetka-tracking.js';
import { createDeliveryFixture, deliveryCtx, deliveryWebhookCtx, deliveryWorkerCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import { createMarketingDeliveryRepos, createMarketingDeliveryTransaction } from './marketing-delivery-transactions.js';
import {
  createCampaignRepository,
  createCampaignSendRepository,
  createMarketingAudienceRepository,
  createTenantSesSettingsRepository,
  sesStateFingerprintOf,
} from './marketing-repositories.js';
import { createOrderVatDecisionRepository } from './order-vat-decisions.js';
import {
  createEffectiveTenantConfigReader,
  createOrganizationMemberRepository,
  createOrganizationRepository,
  createOrganizationSecretRepository,
} from './organizations.js';
import {
  createNotificationRepository,
  createPublicRateLimitRepository,
  createSpaceRepository,
  createTenantAccessReader,
  createTenantDomainEventRepository,
  createTenantDomainRepository,
  createTenantRepository,
  createTenantSecretRepository,
  createTenantSecretScan,
} from './repositories.js';
import { createSchedulerRunRepository } from './scheduler-runs.js';
import * as schema from './schema.js';
import {
  campaigns,
  campaignSends,
  couponRedemptions,
  coupons,
  furgonetkaSlots,
  marketingOutbox,
  marketingSnsInbox,
  members,
  orders,
  orderVatDecisions,
  organizationFurgonetkaSlots,
  organizationMembers,
  organizations,
  organizationSecrets,
  products,
  tenantConfigSources,
  tenantDomainEvents,
  tenants,
  tenantSecrets,
  tenantSesSettings,
  user,
} from './schema.js';
import { createStudioReachabilityRepository, createSurfaceAssignmentRepository } from './surface-assignment-repository.js';
import { createTestDatabase } from './test-database-name.js';
import { createWorkspaceEmailSourceRepository } from './workspace-email-source.js';
import { createWorkspaceFurgonetkaSourceRepository } from './workspace-furgonetka-source.js';
import { createWorkspaceShippingSourceRepository } from './workspace-shipping-source.js';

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

const sessionsWaitingOnLock = async (observer: Db): Promise<number> => {
  const [activity] = await observer.select({ waiting: sql<number>`count(*)::int` })
    .from(sql`pg_stat_activity`).where(sql`datname = current_database() and wait_event_type = 'Lock'`);
  return activity?.waiting ?? 0;
};

const settledOrBlocked = async (observer: Db, write: Promise<unknown>): Promise<'settled' | 'blocked'> => {
  let settled = false;
  const settledWrite = write.finally(() => { settled = true; }).then(() => 'settled' as const);
  const blocked = (async () => {
    while (!settled) {
      if (await sessionsWaitingOnLock(observer) > 0) return 'blocked' as const;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return 'settled' as const;
  })();
  return Promise.race([settledWrite, blocked]);
};

const runWhilePaused = async <First, Second>(
  observer: Db,
  gate: ReturnType<typeof createGate>,
  first: Promise<First>,
  second: () => Promise<Second>,
): Promise<{ second: 'settled' | 'blocked'; results: [First, Second] }> => {
  const finishedEarly = first.then(() => { throw new Error('The first operation finished without reaching the gate'); });
  const overlap = async () => {
    try {
      await Promise.race([gate.reached, finishedEarly]);
      const waiting = second();
      return { waiting, state: await settledOrBlocked(observer, waiting) };
    } finally {
      gate.release();
    }
  };
  const { waiting, state } = await overlap();
  return { second: state, results: await Promise.all([first, waiting]) };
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
  return runWhilePaused(db, gate, uncommitted, second);
};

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

const auditBy = (userId: string, id: string) => ({
  id, actorUserId: userId, actorEmail: `${userId}@example.org`, actorKeyId: null, subjectTenantId: null, subjectUserId: null, at: '2026-11-01T09:00:00.000Z',
});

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

const interleave = async (
  paused: (repository: TenantRepository) => Promise<unknown>,
  between: (repository: TenantRepository) => Promise<unknown>,
  db: Db = database.db,
): Promise<{ second: 'settled' | 'blocked'; results: [unknown, unknown] }> => {
  const gate = createGate();
  const first = paused(pausedBetweenReadAndWrite(createTenantRepository(db), gate));
  return runWhilePaused(db, gate, first, () => between(createTenantRepository(db)));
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

    const { second, results } = await waitingBehindUncommitted(
      db,
      (tx) => createSurfaceAssignmentRepository(tx).assign(TENANT, 'storefront', 'd-shop', assignment),
      () => updateTenantSettings(ownerSession, { storefront: { mode: 'external' } }, depsFor(createTenantRepository(db))),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ ok: true }, { ok: false, error: { message: SURFACE_ASSIGNMENT_REFUSALS.assignedStorefront } }]);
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

describe.each(['read committed', 'repeatable read'])('concurrent organization writes, threshold decisions and coupon claims with %s as the session default', (isolation) => {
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

  beforeEach(insertOrganizationWithWorkspace);

  const insertVerifiedUser = (id: string) => database.db.insert(user)
    .values({ id, email: `${id}@example.org`, name: id, emailVerified: true }).onConflictDoNothing();

  const insertSecondOwner = async () => {
    await insertVerifiedUser('org-partner');
    await database.db.insert(organizationMembers).values({
      id: 'org-partner-member', organizationId: 'org', userId: 'org-partner', role: 'owner', createdAt: at, createdByUserId: 'org-owner',
    });
  };

  const removeMember = (target: Db, actorUserId: string, userId: string) => createOrganizationMemberRepository(target).remove('org', {
    actorUserId, userId, audit: { ...auditBy(actorUserId, `remove-${userId}`), kind: 'member.removed' },
  });

  const storedMembers = () => database.db.select({ userId: organizationMembers.userId, role: organizationMembers.role })
    .from(organizationMembers).orderBy(organizationMembers.userId);

  const shippingSender = {
    name: 'Warehouse', company: null, email: 'dispatch@example.org', phone: '500000000',
    street: 'Example Road', buildingNumber: '1', city: 'Example City', postCode: '00-001',
  };

  const insertOrganizationShipping = async () => {
    await database.db.update(organizations).set({ shipxEnvironment: 'sandbox', shipxSender: shippingSender }).where(eq(organizations.id, 'org'));
    await database.db.insert(organizationSecrets).values([
      { id: 'org-shipx-id', organizationId: 'org', key: 'shipx.sandbox.organizationId', ciphertext: '1234', iv: 'iv', authTag: 'tag', maskedPreview: '***', updatedAt: at },
      { id: 'org-shipx-token', organizationId: 'org', key: 'shipx.sandbox.token', ciphertext: 'token', iv: 'iv', authTag: 'tag', maskedPreview: '***', updatedAt: at },
    ]);
  };

  const switchShippingToOrganization = (operation: string) => (target: Db) =>
    createWorkspaceShippingSourceRepository(target, { decrypt: ({ ciphertext }) => ok(ciphertext) })
      .change(TENANT, switchToOrganizationBy(`tenant-audit-${operation}-${isolation}`));

  const insertBuyer = async () => {
    await insertVerifiedUser('shop-buyer');
    await database.db.insert(members).values({
      id: 'member', tenantId: TENANT, userId: 'shop-buyer', email: 'shop-buyer@example.org', displayName: 'Buyer', createdAt: at,
    });
    await database.db.insert(products).values({
      id: 'product', tenantId: TENANT, type: 'course', description: '', slug: 'course', title: 'Course', priceCents: 10_000, currency: 'EUR', createdAt: at,
    });
  };

  const paidOrder = (id: string, overrides: Partial<Order> = {}) => orderSchema.parse({
    id, tenantId: TENANT, memberId: 'member', productId: 'product', priceId: null, kind: 'one_time', status: 'paid', amountCents: 10_000, currency: 'EUR',
    provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0, createdAt: at, paidAt: at, mode: 'live', ...overrides,
  });

  it('keeps the last owner when two owners remove themselves at the same time', async () => {
    await insertSecondOwner();

    const { second, results } = await waitingBehindUncommitted(
      db,
      (tx) => removeMember(tx, 'org-owner', 'org-owner'),
      () => removeMember(db, 'org-partner', 'org-partner'),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ status: 'removed' }, { status: 'last_owner' }]);
    expect(await storedMembers()).toEqual([{ userId: 'org-partner', role: 'owner' }]);
  });

  it('keeps the last owner when two owners give up the owner role at the same time', async () => {
    await insertSecondOwner();
    const stepDown = (target: Db, userId: string) => createOrganizationMemberRepository(target).changeRole('org', {
      actorUserId: userId, userId, role: 'admin', audit: { ...auditBy(userId, `step-down-${userId}`), kind: 'member.role_changed' },
    });

    const { second, results } = await waitingBehindUncommitted(db, (tx) => stepDown(tx, 'org-owner'), () => stepDown(db, 'org-partner'));

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ status: 'changed' }, { status: 'last_owner' }]);
    expect(await storedMembers()).toEqual([{ userId: 'org-owner', role: 'admin' }, { userId: 'org-partner', role: 'owner' }]);
  });

  it('refuses a new member from an owner whose removal the addition waited for', async () => {
    await insertSecondOwner();
    await insertVerifiedUser('org-candidate');

    const { second, results } = await waitingBehindUncommitted(
      db,
      (tx) => removeMember(tx, 'org-owner', 'org-partner'),
      () => createOrganizationMemberRepository(db).addAccount('org', {
        actorUserId: 'org-partner',
        member: { id: 'org-candidate-member', userId: 'org-candidate', role: 'admin', createdAt: at, createdByUserId: 'org-partner' },
        audit: { ...auditBy('org-partner', 'add-candidate'), kind: 'member.added' },
      }),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ status: 'removed' }, { status: 'organization_owner_required' }]);
    expect(await storedMembers()).toEqual([{ userId: 'org-owner', role: 'owner' }]);
  });

  it('keeps the organization shipping sender when clearing it waits behind a workspace switch to it', async () => {
    await insertOrganizationShipping();

    const { second, results } = await waitingBehindUncommitted(
      db,
      switchShippingToOrganization('sender'),
      () => createOrganizationRepository(db).updateSettings('org', {
        update: { shipxSender: null }, updatedAt: at, audit: { ...auditBy('org-owner', 'clear-sender'), kind: 'organization.updated' },
      }),
    );

    expect(second).toBe('blocked');
    expect(results).toEqual([{ status: 'changed' }, { status: 'config_inherited' }]);
    expect(await createOrganizationRepository(database.db).findSettings('org')).toMatchObject({ shipxSender: shippingSender });
  });

  it('keeps an organization shipping secret when deleting it waits behind a workspace switch to it', async () => {
    await insertOrganizationShipping();

    const { second, results } = await waitingBehindUncommitted(
      db,
      switchShippingToOrganization('secret'),
      () => createOrganizationSecretRepository(db).delete('org', {
        key: 'shipx.sandbox.token', group: 'shipping_carrier', audit: { ...auditBy('org-owner', 'delete-token'), kind: 'secret.deleted' },
      }),
    );

    expect(second).toBe('blocked');
    expect(results).toEqual([{ status: 'changed' }, { status: 'config_inherited' }]);
    expect((await createOrganizationSecretRepository(database.db).listByOrganization('org')).map((secret) => secret.key))
      .toEqual(['shipx.sandbox.organizationId', 'shipx.sandbox.token']);
  });

  it('counts the earlier sale a one-stop-shop threshold decision waited for', async () => {
    await insertBuyer();
    await database.db.insert(orders).values([paidOrder('order-1'), paidOrder('order-2')]);
    const decided = (orderId: string): OrderVatDecision => ({
      orderId, mode: 'live', status: 'decided', decidedAt: at, taxYear: 2026, taxPointDate: '2026-11-01', buyerCountry: 'DE', deliveryCountry: null,
      currency: 'EUR', exchangeRate: null, lines: [], thresholdNetPlnCents: 1_000_000, thresholdExceeded: false, destinationTaxation: false,
      settings: { ...CROSS_BORDER_VAT_DISABLED, enabled: true }, sellerVatExempt: false, pendingReason: null,
      vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null },
      evidence: [], flags: [], manualReasons: [], legalBasis: [],
    });
    const salesCountedFor = async (target: Db, orderId: string) => {
      const counted: number[] = [];
      await createOrderVatDecisionRepository(target).decide(TENANT, { orderId, mode: 'live', taxYear: 2026, taxPointDate: '2026-11-01' }, ({ totals }) => {
        counted.push(totals.currentYearNetPlnCents);
        return ok(decided(orderId));
      });
      return counted;
    };

    const { second, results } = await waitingBehindUncommitted(db, (tx) => salesCountedFor(tx, 'order-1'), () => salesCountedFor(db, 'order-2'));

    expect(second).toBe('blocked');
    expect(results).toEqual([[0], [1_000_000]]);
  });

  it('refuses the coupon claim that waits behind the claim of the last use', async () => {
    await insertBuyer();
    await database.db.insert(coupons).values({
      id: 'coupon', tenantId: TENANT, code: 'ONCE', kind: 'amount', value: 500, currency: 'EUR', scope: { kind: 'all' }, appliesTo: 'one_time',
      recurringDuration: 'first_invoice', maxRedemptions: 1, maxRedemptionsPerMember: null, startsAt: null, endsAt: null, status: 'active',
      partnerLabel: null, stripeCouponId: null, stripePromotionCodeId: null, createdAt: at,
    });
    const claim = (target: Db, orderId: string) => createCouponRedemptionRepository(target).createOrderAndClaim(TENANT, {
      order: paidOrder(orderId, { couponId: 'coupon', discountCents: 500 }),
      redemption: {
        id: `redemption-${orderId}`, tenantId: TENANT, couponId: 'coupon', orderId, memberId: 'member', email: 'shop-buyer@example.org', discountCents: 500, createdAt: at,
      },
      event: { id: `redeemed-${orderId}`, tenantId: TENANT, redemptionId: `redemption-${orderId}`, couponId: 'coupon', orderId, type: 'redeemed', occurredAt: at },
      maxRedemptions: 1,
      maxRedemptionsPerMember: null,
    });

    const { second, results } = await waitingBehindUncommitted(db, (tx) => claim(tx, 'order-1'), () => claim(db, 'order-2'));

    expect(second).toBe('blocked');
    expect(results).toEqual([true, false]);
    expect(await database.db.select({ orderId: couponRedemptions.orderId }).from(couponRedemptions)).toEqual([{ orderId: 'order-1' }]);
  });
});

describe.each(['read committed', 'repeatable read'])('marketing delivery overlapping committed changes with %s as the session default', (isolation) => {
  const tenantId = 'delivery-a';
  const campaignId = 'campaign-a';
  let fixture: Awaited<ReturnType<typeof createDeliveryFixture>>;
  let pool: pg.Pool;
  let db: Db;

  beforeEach(async () => {
    fixture = await createDeliveryFixture();
    pool = new pg.Pool({
      connectionString: fixture.url,
      options: `-c default_transaction_isolation=${isolation.replace(' ', '\\ ')}`,
    });
    db = drizzle(pool, { schema });
    await fixture.db.insert(campaigns).values({
      id: campaignId, tenantId, name: 'News', subject: 'News', bodyHtml: '<p>News</p>', bodySource: '<p>News</p>',
      consentDefinitionId: 'consent', status: 'running', toSend: 1, createdAt: DELIVERY_NOW,
    });
    await fixture.consent('member@example.test');
  }, 60_000);

  afterEach(async () => {
    await pool?.end();
    await fixture?.close();
  });

  const deliveryDeps = () => {
    const secretCrypto = createSecretCrypto(Buffer.alloc(32, 1).toString('base64'));
    return { ...fixture.deps, ...createMarketingDeliveryRepos(db, secretCrypto), delivery: createMarketingDeliveryTransaction(db, secretCrypto) };
  };

  const send = (deps: Parameters<typeof sendMarketingMessages>[2]) => sendMarketingMessages(deliveryCtx(), [{
    to: 'member@example.test', memberId: null, campaignId, source: 'broadcast', consentDefinitionId: 'consent',
    subject: 'News', bodyHtml: '<p>News</p>', data: {},
  }], deps);

  const dispatch = (deps: Parameters<typeof dispatchMarketingOutbox>[2]) => dispatchMarketingOutbox(
    deliveryWorkerCtx(), { workerId: 'worker', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 1 }, deps,
  );

  it('keeps a cancellation committed between the read and the write of an automatic pause', async () => {
    const deps = deliveryDeps();
    expect(await send(deps)).toMatchObject({ ok: true, value: [{ status: 'queued' }] });
    const gate = createGate();
    const blockedDispatch = dispatch({
      ...deps,
      ses: { send: async () => err({ kind: 'blocked', cause: 'account_paused', detail: 'Sending paused' }) },
      delivery: {
        run: (tenant, operation) => deps.delivery.run(tenant, (repos) => operation({
          ...repos,
          campaigns: {
            ...repos.campaigns,
            findById: async (...input) => {
              const read = await repos.campaigns.findById(...input);
              await gate.pause();
              return read;
            },
          },
        })),
      },
    });

    const { second, results } = await runWhilePaused(fixture.db, gate, blockedDispatch, async () => {
      const operator = createCampaignRepository(fixture.db);
      const running = await operator.findById(tenantId, campaignId);
      return running === null ? null : operator.transition(tenantId, campaignId, { ...running, runNumber: 0 }, { status: 'cancelled' });
    });

    expect(second).toBe('settled');
    expect(results).toMatchObject([{ ok: true }, { status: 'cancelled' }]);
    expect(await createCampaignRepository(fixture.db).findById(tenantId, campaignId)).toMatchObject({ status: 'cancelled', pausedReason: null });
  });

  it('keeps a sender name committed between the read and the write of a quota refresh', async () => {
    fixture.setNow('2026-09-09T10:30:00.000Z');
    const deps = deliveryDeps();
    const gate = createGate();
    let quotaRead = false;
    const refreshingSend = send({
      ...deps,
      quotaReader: {
        read: async () => {
          quotaRead = true;
          return ok({ ratePerSecond: 14, daily: 50_000, sentLast24Hours: 12, inSandbox: false });
        },
      },
      emailTransport: {
        ...deps.emailTransport,
        read: async (tenant) => {
          const bundle = await deps.emailTransport.read(tenant);
          if (quotaRead) await gate.pause();
          return bundle;
        },
      },
    });

    const { second, results } = await runWhilePaused(fixture.db, gate, refreshingSend, async () => {
      const operator = createTenantSesSettingsRepository(fixture.db);
      const stored = await operator.findByTenant(tenantId);
      return stored === null ? null : operator.upsert(tenantId, { ...stored, fromName: 'Renamed' });
    });

    expect(second).toBe('settled');
    expect(results).toMatchObject([{ ok: true, value: [{ status: 'queued' }] }, { fromName: 'Renamed' }]);
    expect(await createTenantSesSettingsRepository(fixture.db).findByTenant(tenantId)).toMatchObject({
      fromName: 'Renamed', quotaRatePerSec: 14, quotaDaily: 50_000, quotaSentLast24Hours: 12, quotaRefreshedAt: '2026-09-09T10:30:00.000Z', inSandbox: false,
    });
  });

  it('queues nothing when the credentials change while the quota refresh of a send waits for them', async () => {
    fixture.setNow('2026-09-09T10:30:00.000Z');
    const deps = deliveryDeps();
    const region = (value: string) => ({
      id: 'region', tenantId, key: 'ses.region' as const, ciphertext: value, iv: 'iv', authTag: 'tag', maskedPreview: '***', updatedAt: DELIVERY_NOW,
    });
    await createTenantSecretRepository(fixture.db).upsert(tenantId, region('first'));

    const { second, results } = await waitingBehindUncommitted(
      db,
      (tx) => createTenantSecretRepository(tx).upsert(tenantId, region('second')),
      () => send({
        ...deps, quotaReader: { read: async () => ok({ ratePerSecond: 14, daily: 50_000, sentLast24Hours: 12, inSandbox: false }) },
      }),
    );

    expect(second).toBe('blocked');
    expect(results[1]).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'configuration_changed' } } });
    expect(await fixture.db.select().from(campaignSends)).toEqual([]);
    expect(await createTenantSesSettingsRepository(fixture.db).findByTenant(tenantId)).toMatchObject({ quotaRatePerSec: 5, quotaDaily: 10_000 });
  });

  const staffDecisions = {
    cancellation: { decide: cancelCampaign, outcome: { status: 'cancelled', pausedReason: null } },
    'staff pause': { decide: pauseCampaign, outcome: { status: 'paused', pausedReason: 'Paused by staff' } },
  } as const;

  const decideAsStaff = (target: Db, decision: keyof typeof staffDecisions, wrap: (repository: CampaignRepository) => CampaignRepository = (repository) => repository) =>
    staffDecisions[decision].decide(deliveryCtx(), { campaignId }, { ...tickDeps(), campaigns: wrap(createCampaignRepository(target)) });

  const tickDeps = () => ({
    ...deliveryDeps(), audience: createMarketingAudienceRepository(db), scheduler: createCronMarketingScheduler(), runs: createSchedulerRunRepository(db),
  });

  const tickWithCriticalReputation = async (beforeVerdict: () => Promise<void> = async () => undefined) => {
    await fixture.db.update(tenantSesSettings).set({ autoPauseOnCritical: true }).where(eq(tenantSesSettings.tenantId, tenantId));
    const deps = tickDeps();
    return campaignTick(deliveryWorkerCtx(), { campaignId, workerId: 'worker', tickSeconds: 50 }, {
      ...deps,
      events: {
        ...deps.events,
        reputationCounts: async () => {
          await beforeVerdict();
          return { sends: 1_000, hardBounces: 500, complaints: 0 };
        },
      },
    });
  };

  it.each(['cancellation', 'staff pause'] as const)('keeps a %s that the reputation pause of a campaign tick waited for', async (decision) => {
    const verdict = createGate();
    const ticking = tickWithCriticalReputation(verdict.pause);
    await Promise.race([verdict.reached, ticking]);

    const { second, results } = await waitingBehindUncommitted(db, (tx) => decideAsStaff(tx, decision), () => {
      verdict.release();
      return ticking;
    });

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ ok: true }, { ok: true, value: { leased: true, sent: 0 } }]);
    expect(await createCampaignRepository(fixture.db).findById(tenantId, campaignId))
      .toMatchObject({ ...staffDecisions[decision].outcome, lockedBy: null, lockedUntil: null });
  });

  it.each(['cancellation', 'staff pause'] as const)('refuses a %s that read the campaign before the reputation pause of a campaign tick and keeps that pause', async (decision) => {
    const gate = createGate();
    const deciding = decideAsStaff(db, decision, (repository) => ({
      ...repository,
      findById: async (...input) => {
        const read = await repository.findById(...input);
        await gate.pause();
        return read;
      },
    }));

    const { second, results } = await runWhilePaused(fixture.db, gate, deciding, () => tickWithCriticalReputation());

    expect(second).toBe('settled');
    expect(results).toMatchObject([{ ok: false, error: { code: 'conflict' } }, { ok: true, value: { leased: true, sent: 0 } }]);
    expect(await createCampaignRepository(fixture.db).findById(tenantId, campaignId))
      .toMatchObject({ status: 'paused', pausedReason: expect.stringContaining('critical email reputation'), lockedBy: null, lockedUntil: null });
  });

  const OTHER_LEASE = { lockedBy: 'worker-b', lockedUntil: '2026-09-09T10:05:00.000Z' };

  const resumeAsStaff = async (target: Db) => {
    const resumed = await pauseCampaign(deliveryCtx(), { campaignId, resume: true }, { ...tickDeps(), campaigns: createCampaignRepository(target) });
    expect(resumed).toMatchObject({ ok: true, value: { status: 'running' } });
  };

  const leaseToOtherWorker = async (target: Db) => {
    const { lockedBy, lockedUntil } = OTHER_LEASE;
    expect(await createCampaignRepository(target).acquireLease(tenantId, campaignId, { workerId: lockedBy, now: DELIVERY_NOW, lockedUntil })).toBe(true);
  };

  const restartAndLeaseToOtherWorker = async (target: Db) => {
    expect(await decideAsStaff(target, 'staff pause')).toMatchObject({ ok: true });
    await resumeAsStaff(target);
    await leaseToOtherWorker(target);
  };

  const storedCampaign = () => createCampaignRepository(fixture.db).findById(tenantId, campaignId);

  it('leaves a campaign that staff restarted and another worker leased when the reputation pause was decided for the earlier run', async () => {
    const verdict = createGate();
    const ticking = tickWithCriticalReputation(verdict.pause);
    await Promise.race([verdict.reached, ticking]);

    const { second, results } = await waitingBehindUncommitted(db, restartAndLeaseToOtherWorker, () => {
      verdict.release();
      return ticking;
    });

    expect(second).toBe('blocked');
    expect(results[1]).toMatchObject({ ok: true, value: { leased: true, sent: 0 } });
    expect(await storedCampaign()).toMatchObject({ status: 'running', pausedReason: null, ...OTHER_LEASE });
  });

  const pausingAnswers = {
    'a blocked account': { answer: { kind: 'blocked', cause: 'account_paused', detail: 'Sending paused' }, pausedReason: 'ses_blocked:account_paused' },
    'a rejection at the error threshold': { answer: { kind: 'rejected', detail: 'Message rejected' }, pausedReason: 'Message rejected' },
  } as const;
  const pausingAnswerNames = ['a blocked account', 'a rejection at the error threshold'] as const;

  type TickOverrides = Partial<Pick<Parameters<typeof campaignTick>[2], 'ses' | 'campaigns' | 'sends'>>;

  const tickThatSends = async (overrides: TickOverrides): Promise<{ ok: boolean }> => {
    await fixture.db.update(campaigns).set({ snapshotMaxMemberId: 'member-9' }).where(eq(campaigns.id, campaignId));
    expect(await send(deliveryDeps())).toMatchObject({ ok: true, value: [{ status: 'queued' }] });
    return campaignTick(deliveryWorkerCtx(), { campaignId, workerId: 'worker', tickSeconds: 50, errorThreshold: 1 }, { ...tickDeps(), ...overrides });
  };

  const dispatchOutsideTheTick = async (overrides: TickOverrides): Promise<{ ok: boolean }> => {
    expect(await send(deliveryDeps())).toMatchObject({ ok: true, value: [{ status: 'queued' }] });
    return dispatchMarketingOutbox(
      deliveryWorkerCtx(), { workerId: 'worker', deadlineAt: '2026-09-09T10:00:50.000Z', maxSends: 1, errorThreshold: 1 }, { ...tickDeps(), ...overrides },
    );
  };

  it.each(pausingAnswerNames.flatMap((answer) => [
    { answer, caller: 'a campaign tick', run: tickThatSends }, { answer, caller: 'the scheduled dispatch', run: dispatchOutsideTheTick },
  ]))('leaves a restarted campaign running when $answer answers a send that $caller made in the earlier run', async ({ answer, run }) => {
    const sending = createGate();
    const running = run({ ses: { send: async () => {
      await sending.pause();
      return err(pausingAnswers[answer].answer);
    } } });
    await Promise.race([sending.reached, running]);

    const { second, results } = await waitingBehindUncommitted(db, restartAndLeaseToOtherWorker, () => {
      sending.release();
      return running;
    });

    expect(second).toBe('blocked');
    expect(results[1]).toMatchObject({ ok: true });
    expect(await storedCampaign()).toMatchObject({ status: 'running', pausedReason: null, ...OTHER_LEASE });
  });

  it.each(pausingAnswerNames)('leaves no lease on a campaign that %s paused during its own tick', async (answer) => {
    const ticked = await tickThatSends({ ses: { send: async () => err(pausingAnswers[answer].answer) } });

    expect(ticked).toMatchObject({ ok: true, value: { leased: true, sent: 0 } });
    expect(await storedCampaign())
      .toMatchObject({ status: 'paused', pausedReason: pausingAnswers[answer].pausedReason, lockedBy: null, lockedUntil: null });
  });

  it.each([
    { holder: 'another worker', lockedBy: 'worker-b', status: 'paused' as const },
    { holder: 'the same worker', lockedBy: 'worker', status: 'running' as const },
  ])('keeps the lease of $holder on a $status campaign when a worker releases a stopped lease', async ({ lockedBy, status }) => {
    const stored = { ...OTHER_LEASE, lockedBy, status };
    await fixture.db.update(campaigns).set(stored).where(eq(campaigns.id, campaignId));

    await createCampaignRepository(db).releaseStoppedLease(tenantId, campaignId, 'worker');

    expect(await storedCampaign()).toMatchObject(stored);
  });

  it.each(pausingAnswerNames)('keeps the lease that another worker took after staff resumed a campaign that %s had paused', async (answer) => {
    const repository = createCampaignRepository(db);
    let answered = false;
    const ticked = await tickThatSends({
      ses: { send: async () => {
        answered = true;
        return err(pausingAnswers[answer].answer);
      } },
      campaigns: {
        ...repository,
        findById: async (...input) => {
          if (answered) {
            await resumeAsStaff(fixture.db);
            await leaseToOtherWorker(fixture.db);
          }
          return repository.findById(...input);
        },
      },
    });

    expect(ticked).toMatchObject({ ok: true, value: { leased: true, sent: 0 } });
    expect(await storedCampaign()).toMatchObject({ status: 'running', finishedAt: null, ...OTHER_LEASE });
  });

  it.each((['cancellation', 'staff pause'] as const).flatMap((decision) => [
    { decision, end: 'finishes the campaign', pending: false }, { decision, end: 'releases the lease', pending: true },
  ]))('keeps a $decision that the end of a tick waited for when the tick $end', async ({ decision, pending }) => {
    const ending = createGate();
    const deps = tickDeps();
    const ticking = tickThatSends({ sends: { ...deps.sends, hasPendingByCampaign: async () => {
      await ending.pause();
      return pending;
    } } });
    await Promise.race([ending.reached, ticking]);

    const { second, results } = await waitingBehindUncommitted(db, (tx) => decideAsStaff(tx, decision), () => {
      ending.release();
      return ticking;
    });

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ ok: true }, { ok: true, value: { leased: true, sent: 1 } }]);
    expect(await storedCampaign())
      .toMatchObject({ ...staffDecisions[decision].outcome, finishedAt: null, sent: 1, lockedBy: null, lockedUntil: null });
  });

  it('lets feedback that holds the send finish while the expiry of the same uncertain send waits', async () => {
    const deps = deliveryDeps();
    expect(await send(deps)).toMatchObject({ ok: true, value: [{ status: 'queued' }] });
    expect(await dispatch({
      ...deps, ses: { send: async () => err({ kind: 'ambiguous', cause: 'timeout', detail: 'Request timed out' }) },
    })).toMatchObject({ ok: true, value: { uncertain: 1 } });
    const [uncertain] = await fixture.db.select({ id: campaignSends.id }).from(campaignSends);
    if (uncertain === undefined) throw new Error('The uncertain send is missing');
    expect(await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(), { envelope: {
      type: 'Notification', messageId: 'feedback', topicArn: 'topic-a', timestamp: DELIVERY_NOW, subscribeUrl: null,
      message: JSON.stringify({
        eventType: 'Delivery', mail: { messageId: 'ses-late', tags: { 'together-send-id': [uncertain.id] } },
        delivery: { timestamp: DELIVERY_NOW, recipients: ['member@example.test'] },
      }),
    } }, deps)).toMatchObject({ ok: true });

    const gate = createGate();
    const feedback = processMarketingSnsInbox(deliveryWebhookCtx(), { workerId: 'feedback', deadlineAt: '2026-09-09T10:00:50.000Z', maxEvents: 1 }, {
      ...deps,
      delivery: {
        run: (tenant, operation) => deps.delivery.run(tenant, (repos) => operation({
          ...repos,
          sends: {
            ...repos.sends,
            findById: async (...input) => {
              const held = await repos.sends.findById(...input);
              await gate.pause();
              return held;
            },
          },
        })),
      },
    });

    const { second, results } = await runWhilePaused(fixture.db, gate, feedback, () => deps.marketingOutbox.expireUncertain(tenantId, {
      now: '2026-09-09T11:00:00.000Z', cutoff: '2026-09-09T11:00:00.000Z', limit: 100,
    }));

    expect(second).toBe('blocked');
    expect(results).toEqual([ok({ processed: 1, retried: 0 }), 0]);
    expect(await fixture.db.select({ status: campaignSends.status, delivery: campaignSends.deliveryStatus }).from(campaignSends))
      .toEqual([{ status: 'sent', delivery: 'delivered' }]);
    expect(await fixture.db.select({ status: marketingOutbox.status, resolution: marketingOutbox.resolution }).from(marketingOutbox))
      .toEqual([{ status: 'sent', resolution: 'feedback' }]);
  });

  it('keeps a body purge committed between the read and the write of a dispatched send', async () => {
    const deps = deliveryDeps();
    expect(await send(deps)).toMatchObject({ ok: true, value: [{ status: 'queued' }] });
    const purgedAt = '2026-09-09T10:00:10.000Z';

    expect(await dispatch({
      ...deps,
      ses: {
        send: async () => {
          await createCampaignSendRepository(fixture.db).ageOutRenderedBodies(tenantId, '2026-09-10T10:00:00.000Z', purgedAt);
          return ok({ messageId: 'ses-1' });
        },
      },
    })).toMatchObject({ ok: true, value: { sent: 1 } });

    const [stored] = await fixture.db.select({ status: campaignSends.status, purgedAt: campaignSends.renderedBodyPurgedAt }).from(campaignSends);
    expect(stored?.status).toBe('sent');
    expect(stored?.purgedAt).not.toBeNull();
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

  it('checks the storefront assignment on the connection that holds the workspace row lock', async () => {
    const at = '2026-11-01T09:00:00.000Z';
    expect(await updateTenantSettings(ownerSession, { storefront: { mode: 'external' } }, singleConnectionDeps()))
      .toMatchObject({ ok: true, value: { storefront: { mode: 'external' } } });
    expect(await updateTenantSettings(ownerSession, { storefront: { mode: 'builtin' } }, singleConnectionDeps())).toMatchObject({ ok: true });
    await createTenantDomainRepository(database.db).insert(TENANT, tenantDomainFixture({
      id: 'd-shop', tenantId: TENANT, domain: 'shop.example.net', verified: true, providerVerified: true, verifiedAt: at, createdAt: at,
    }));
    expect(await createSurfaceAssignmentRepository(database.db).assign(TENANT, 'storefront', 'd-shop', { id: 'assign-shop', actorUserId: null, at }))
      .toMatchObject({ ok: true });

    expect(await updateTenantSettings(ownerSession, { storefront: { mode: 'external' } }, singleConnectionDeps()))
      .toMatchObject({ ok: false, error: { message: SURFACE_ASSIGNMENT_REFUSALS.assignedStorefront } });
    expect((await storedSettings()).storefront).toMatchObject({ mode: 'builtin' });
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

describe('cross-border VAT edits from an outdated copy', () => {
  const beforeRegistration = {
    enabled: true, destinationTaxationChosen: false, ossRegistered: false, courseSupplyClassification: 'electronic_service', vatUeRegistered: false,
  } as const;
  const registered = { ...beforeRegistration, ossRegistered: true };
  const store = (values: Partial<typeof tenants.$inferInsert>) => database.db.update(tenants).set(values).where(eq(tenants.id, TENANT));
  const settingsDeps = () => ({ ...depsFor(createTenantRepository(database.db)), clock: { nowIso: () => '2027-03-01T10:00:00.000Z' } });
  const save = (patch: UpdateTenantSettingsInput) => updateTenantSettings(ownerSession, patch, settingsDeps());

  beforeEach(() => store({ crossBorderVat: beforeRegistration }));

  it('keeps a registration recorded after the outdated copy was read', async () => {
    const outdatedCopy = await storedSettings();
    expect(await save({ crossBorderVat: { ossRegistered: true } })).toMatchObject({ ok: true });
    expect(outdatedCopy.crossBorderVat).toEqual(beforeRegistration);

    expect(await save({ crossBorderVat: { vatUeRegistered: true } }))
      .toMatchObject({ ok: true, value: { crossBorderVat: { ...registered, vatUeRegistered: true } } });
    expect((await storedSettings()).crossBorderVat).toEqual({ ...registered, vatUeRegistered: true });
  });

  it('keeps both edits when two sessions edit different fields at the same time', async () => {
    const { second, results } = await interleave(
      (repository) => updateTenantSettings(ownerSession, { crossBorderVat: { ossRegistered: true } }, depsFor(repository)),
      (repository) => updateTenantSettings(ownerSession, { crossBorderVat: { vatUeRegistered: true } }, depsFor(repository)),
    );

    expect(second).toBe('blocked');
    expect(results).toMatchObject([{ ok: true }, { ok: true }]);
    expect((await storedSettings()).crossBorderVat).toEqual({ ...registered, vatUeRegistered: true });
  });

  it('replaces every field when the complete object is sent', async () => {
    await store({ crossBorderVat: { ...registered, vatUeRegistered: true } });
    const replacement = { ...beforeRegistration, enabled: false, courseSupplyClassification: 'virtual_education' } as const;

    expect(await save({ crossBorderVat: replacement })).toMatchObject({ ok: true });
    expect((await storedSettings()).crossBorderVat).toEqual(replacement);
  });

  it('refuses an edit that is harmless alone but not together with the stored settings', async () => {
    await store({
      crossBorderVat: registered, invoiceVatMode: 'exempt', invoiceVatRatePercent: null,
      invoiceExemptionBasisKind: 'art_113_1', invoiceExemptionBasis: 'Art. 113 ust. 1',
    });
    const before = await storedSettings();

    expect(await save({ crossBorderVat: { vatUeRegistered: true } }))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'Cross-border VAT cannot be enabled for a VAT-exempt seller' } });
    expect(await storedSettings()).toEqual(before);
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

  beforeEach(() => store({ ...loadedSeller, crossBorderVat: null }));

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

  it.each([
    ['a basis kind that the stored basis does not support', newerSeller, { invoiceExemptionBasisKind: 'art_43_1' }, 'invoice_exemption_basis_missing'],
    ['an exemption without a stored basis', loadedSeller, { invoiceVatMode: 'exempt' }, 'invoice_exemption_basis_missing'],
    ['an exemption while cross-border VAT is stored as enabled', { crossBorderVat: { ...CROSS_BORDER_VAT_DISABLED, enabled: true } }, exempt, 'validation'],
  ] as const)('refuses %s and changes nothing', async (_label, stored, edit, code) => {
    await store(stored);
    const before = await storedSettings();

    expect(await save({ ...edit, invoiceSellerAddress: 'Example Street 2' })).toMatchObject({ ok: false, error: { code } });
    expect(await storedSettings()).toEqual(before);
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
