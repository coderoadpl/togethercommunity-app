import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PENDING_CUSTOM_DOMAIN_TTL_MS, pendingCustomDomainExpiresAt } from '#core/domain/custom-domain.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';

import type { Db } from './client.js';
import { createTenantDomainRepository } from './repositories.js';
import * as schema from './schema.js';
import { surfaceAssignmentEvents, surfaceAssignments, tenantDomainEvents, tenantDomains, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const createdAt = '2026-09-01T00:00:00.000Z';
const boundary = new Date(Date.parse(createdAt) + PENDING_CUSTOM_DOMAIN_TTL_MS).toISOString();
const oldTenant = 'tenant-acme';
const newTenant = 'tenant-studio';
const hostname = 'courses.example.net';
const pending = (id = 'old') => tenantDomainFixture({
  id, tenantId: oldTenant, domain: hostname, provider: 'dns', ownershipToken: `token-${id}`, createdAt,
});
const replacement = () => tenantDomainFixture({
  id: 'new', tenantId: newTenant, domain: hostname, provider: 'dns', ownershipToken: 'fresh-token', createdAt: boundary,
});
const change = { at: boundary, eventId: 'expiry' };
const proof = {
  verification: [], records: [], providerVerified: true, verifiedAt: boundary,
  ownershipVerifiedAt: boundary, routingVerifiedAt: boundary, lastCheckedAt: boundary, lastError: null,
} as const;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let pool: pg.Pool;
let db: Db;

beforeAll(async () => {
  database = await createTestDatabase('together_pending_domain_expiry', process.env['DATABASE_URL'] ?? '');
  pool = new pg.Pool({ connectionString: database.url, options: '-c default_transaction_isolation=repeatable\\ read' });
  db = drizzle(pool, { schema });
}, 60_000);

afterAll(async () => {
  await pool?.end();
  await database?.close();
});

beforeEach(async () => {
  await db.delete(tenants);
  await db.insert(tenants).values([
    { id: oldTenant, slug: 'acme', name: 'Acme', createdAt },
    { id: newTenant, slug: 'studio', name: 'Studio', createdAt },
  ]);
  await createTenantDomainRepository(db).insert(oldTenant, pending());
});

const verify = (target: Db, verifiedAt = boundary) => createTenantDomainRepository(target).markVerified(oldTenant, 'old', {
  ...proof, verification: [], records: [], verifiedAt,
}, { id: 'verified', actorUserId: null }, { provider: 'dns', ownershipToken: 'token-old' });
const replace = (target: Db, at = boundary) => createTenantDomainRepository(target).insert(newTenant, replacement(), { ...change, at });

const gate = () => {
  let arrive = (): void => undefined;
  let release = (): void => undefined;
  const arrived = new Promise<void>((resolve) => { arrive = resolve; });
  const released = new Promise<void>((resolve) => { release = resolve; });
  return { arrive, release, arrived, released };
};

const waitForLock = async (target: Db): Promise<void> => {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const [activity] = await target.select({ waiting: sql<number>`count(*)::int` }).from(sql`pg_stat_activity`)
      .where(sql`datname = current_database() and wait_event_type = 'Lock'`);
    if ((activity?.waiting ?? 0) > 0) return;
  }
  throw new Error('The competing operation did not reach its lock barrier');
};

const raceInOrder = async <First, Second>(first: (tx: Db) => Promise<First>, second: () => Promise<Second>) => {
  const barrier = gate();
  const holding = db.transaction(async (tx) => {
    const result = await first(tx);
    barrier.arrive();
    await barrier.released;
    return result;
  }, { isolationLevel: 'read committed' });
  const failedBeforeBarrier = holding.then(() => { throw new Error('The first transaction missed its barrier'); });
  await Promise.race([barrier.arrived, failedBeforeBarrier]);
  const waiting = second();
  try {
    await waitForLock(database.db);
  } finally {
    barrier.release();
  }
  return Promise.all([holding, waiting]);
};

describe('pending custom domain expiry in PostgreSQL', () => {
  it.each([-1, 0, 1])('reclaims a foreign reservation at boundary offset %i ms', async (offset) => {
    const at = new Date(Date.parse(boundary) + offset).toISOString();
    const row = await replace(db, at);
    expect(row?.tenantId ?? null).toBe(offset < 0 ? null : newTenant);
    expect((await createTenantDomainRepository(db).findAnyByDomain(hostname))?.tenantId).toBe(offset < 0 ? oldTenant : newTenant);
    expect(await db.select().from(tenantDomainEvents)).toMatchObject(offset < 0 ? [] : [{
      tenantId: oldTenant, domain: hostname, kind: 'domain_removed', detail: 'pending_expired', actorUserId: null,
    }]);
    if (offset >= 0) {
      expect(row?.ownershipToken).toBe('fresh-token');
      expect(row?.createdAt).toBe(boundary);
      expect(await createTenantDomainRepository(db).findByDomain(hostname)).toBeNull();
      expect(await createTenantDomainRepository(db).listExpiredDomains(oldTenant, 6)).toEqual([hostname]);
      expect(await createTenantDomainRepository(db).listExpiredDomains(newTenant, 6)).toEqual([]);
    }
  });

  it('lets verification committed first win the expiry race as one unit', async () => {
    const [verified, claimed] = await raceInOrder((tx) => verify(tx), () => replace(db));
    expect(verified?.verified).toBe(true);
    expect(claimed).toBeNull();
    expect((await createTenantDomainRepository(db).findByDomain(hostname))?.tenantId).toBe(oldTenant);
    expect(await db.select().from(surfaceAssignments)).toMatchObject([{ tenantId: oldTenant, domainId: 'old', role: 'main' }]);
    expect(await db.select().from(tenantDomainEvents)).toMatchObject([{ kind: 'domain_verified' }]);
  });

  it('lets expiry committed first refuse the old verification without an event or assignment', async () => {
    const [claimed, verified] = await raceInOrder((tx) => replace(tx), () => verify(db));
    expect(claimed?.tenantId).toBe(newTenant);
    expect(verified).toBeNull();
    expect(await db.select().from(surfaceAssignments)).toEqual([]);
    expect(await db.select().from(tenantDomainEvents)).toMatchObject([{ kind: 'domain_removed', tenantId: oldTenant }]);
    expect(await createTenantDomainRepository(db).findByDomain(hostname)).toBeNull();
  });

  it('protects a domain verified one millisecond before expiry, even after routing breaks', async () => {
    await verify(db, new Date(Date.parse(boundary) - 1).toISOString());
    await db.update(tenantDomains).set({ lastError: 'Routing no longer reaches the platform' })
      .where(and(eq(tenantDomains.tenantId, oldTenant), eq(tenantDomains.id, 'old')));
    expect(await replace(db)).toBeNull();
    expect(await createTenantDomainRepository(db).expirePending(oldTenant, 'old', change)).toBe(false);
    expect((await createTenantDomainRepository(db).findByDomain(hostname))?.tenantId).toBe(oldTenant);
  });

  it('retains partial ownership proof when an old server clears its latest DNS observation', async () => {
    const repository = createTenantDomainRepository(db);
    const ownershipVerifiedAt = new Date(Date.parse(boundary) - 1).toISOString();
    await repository.patch(oldTenant, 'old', { ownershipVerifiedAt }, { provider: 'dns', ownershipToken: 'token-old' });
    await db.update(tenantDomains).set({ ownershipVerifiedAt: null, providerVerified: false })
      .where(and(eq(tenantDomains.tenantId, oldTenant), eq(tenantDomains.id, 'old')));
    expect(await replace(db)).toBeNull();
    expect(await repository.listExpiredPending(boundary, 25)).toEqual([]);
    const row = await repository.findAnyByDomain(hostname);
    expect(row?.ownershipVerifiedAt).toBe(ownershipVerifiedAt);
    expect(row === null ? null : pendingCustomDomainExpiresAt(row)).toBeNull();
  });

  it.each(['manual', 'vercel'] as const)('protects legacy %s ownership and prior verification', async (provider) => {
    await db.update(tenantDomains).set({ provider, providerVerified: true, ownershipToken: null })
      .where(and(eq(tenantDomains.tenantId, oldTenant), eq(tenantDomains.id, 'old')));
    expect(await replace(db)).toBeNull();
    await db.update(tenantDomains).set({ providerVerified: false, verifiedAt: createdAt })
      .where(and(eq(tenantDomains.tenantId, oldTenant), eq(tenantDomains.id, 'old')));
    expect(await replace(db)).toBeNull();
  });

  it('removes stale surface assignments and appends their events with the expiry', async () => {
    await db.insert(surfaceAssignments).values({ tenantId: oldTenant, role: 'studio', domainId: 'old', updatedAt: createdAt });
    expect(await replace(db)).not.toBeNull();
    expect(await db.select().from(surfaceAssignments)).toEqual([]);
    expect(await db.select().from(surfaceAssignmentEvents)).toMatchObject([{
      tenantId: oldTenant, role: 'studio', previousDomainId: 'old', newDomainId: null,
    }]);
  });

  it('rolls back deletion, assignment events and the new claim when the expiry audit fails', async () => {
    await db.insert(surfaceAssignments).values({ tenantId: oldTenant, role: 'studio', domainId: 'old', updatedAt: createdAt });
    await db.insert(tenantDomainEvents).values({ id: 'expiry', tenantId: oldTenant, domain: hostname,
      kind: 'domain_added', actorUserId: null, detail: null, at: createdAt });
    await expect(replace(db)).rejects.toThrow();
    expect((await createTenantDomainRepository(db).findAnyByDomain(hostname))?.id).toBe('old');
    expect(await db.select().from(surfaceAssignments)).toMatchObject([{ domainId: 'old' }]);
    expect(await db.select().from(surfaceAssignmentEvents)).toEqual([]);
  });

  it('keeps hand removal available and gives a re-added domain a fresh identity and token', async () => {
    const repository = createTenantDomainRepository(db);
    await verify(db);
    expect(await repository.remove(oldTenant, 'old', { id: 'hand-removal', actorUserId: null, at: boundary })).toBe(true);
    expect(await repository.insert(newTenant, replacement())).toMatchObject({ id: 'new', verified: false, ownershipToken: 'fresh-token' });
    expect(await db.select().from(surfaceAssignments)).toEqual([]);
    expect(await repository.markVerified(oldTenant, 'old', { ...proof, records: [], verification: [] },
      { id: 'stale-verification', actorUserId: null }, { provider: 'dns', ownershipToken: 'token-old' })).toBeNull();
  });

  it('bounds the oldest-expired scan and preserves rows outside the selected batch', async () => {
    const repository = createTenantDomainRepository(db);
    for (let index = 0; index < 27; index += 1) {
      await repository.insert(index % 2 === 0 ? oldTenant : newTenant, {
        ...pending(`pending-${String(index)}`), domain: `pending-${String(index)}.example.net`,
      });
    }
    const selected = await repository.listExpiredPending(boundary, 25);
    expect(selected).toHaveLength(25);
    for (const row of selected) await repository.expirePending(row.tenantId, row.id, { at: boundary, eventId: `expiry-${row.id}` });
    expect(await db.select().from(tenantDomains)).toHaveLength(3);
    expect(await db.select().from(tenantDomainEvents)).toHaveLength(25);
  });

  it('keeps an old-server insert safe and does not change the global uniqueness index', async () => {
    const repository = createTenantDomainRepository(db);
    expect(await repository.insert(newTenant, replacement())).toBeNull();
    expect(await replace(db)).not.toBeNull();
    expect(await repository.insert(oldTenant, pending('old-server'))).toBeNull();
    expect(await db.select().from(tenantDomains)).toHaveLength(1);
  });
});
