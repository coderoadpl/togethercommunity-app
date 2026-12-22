import { readFileSync } from 'node:fs';

import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { customDomainOrigin, resolveTenantOrigin, tenantOriginUrl } from '#core/server/tenant-url.js';

import { createTenantDomainRepository } from './repositories.js';
import { createSurfaceAssignmentRepository } from './surface-assignment-repository.js';
import { surfaceAssignmentEvents, surfaceAssignments, tenantDomains, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const migration = readFileSync(new URL('../../drizzle/0204_surface_assignments.sql', import.meta.url), 'utf8');
const at = '2026-12-22T00:00:00.000Z';
const routing = { appBaseUrl: 'https://togethercommunity.app', baseDomain: 'togethercommunity.app', singleTenantMode: false };
const change = (id: string) => ({ id, actorUserId: 'owner', at });

const withDatabase = async (test: (db: Awaited<ReturnType<typeof createTestDatabase>>['db']) => Promise<void>) => {
  const database = await createTestDatabase('together_surface_assignments', databaseUrl);
  try {
    await database.db.insert(tenants).values([
      { id: 'acme', slug: 'acme', name: 'Acme', createdAt: at },
      { id: 'studio', slug: 'studio', name: 'Studio', createdAt: at },
      { id: 'empty', slug: 'empty', name: 'Empty', createdAt: at },
    ]);
    await test(database.db);
  } finally {
    await database.close();
  }
};

const domain = (id: string, tenantId = 'acme', verified = true) => ({
  id, tenantId, domain: `${id}.example.net`, kind: 'custom' as const, verified, createdAt: at, verifiedAt: verified ? at : null,
});

const applyMigration = async (db: Awaited<ReturnType<typeof createTestDatabase>>['db']) => {
  for (const statement of migration.split('--> statement-breakpoint')) await db.execute(sql.raw(statement));
};

describe('surface assignment migration', () => {
  it('only creates new tables, indexes and rows', () => {
    expect(migration).not.toMatch(/\b(?:ALTER\s+TABLE|DROP\s+TABLE|UPDATE\s+\w+\s+SET|DELETE\s+FROM|TRUNCATE)\b/u);
    expect(migration).not.toMatch(/\b(?:email_outbox|notification_fanout_jobs|pg_notify)\b/u);
  });

  it('preserves every existing canonical origin, including ties and legacy verification timestamps, and is idempotent', async () => withDatabase(async (db) => {
    await db.execute(sql`DROP TABLE surface_assignments, surface_assignment_events`);
    await db.insert(tenantDomains).values([
      { ...domain('later'), verifiedAt: '2026-12-23T00:00:00.000Z' },
      domain('z-first'), domain('a-first'),
      { ...domain('legacy', 'studio'), verifiedAt: null, createdAt: '2026-01-01T00:00:00.000Z' },
      domain('newer', 'studio'), domain('pending', 'empty', false),
      { ...domain('platform', 'empty'), kind: 'subdomain' },
    ]);
    const domains = createTenantDomainRepository(db);
    const workspaceRows = await db.select().from(tenants).orderBy(tenants.id);
    const previousOrigins = await Promise.all(workspaceRows.map((tenant) => resolveTenantOrigin(tenant, { ...routing, tenantDomains: domains })));
    const previousDomains = await db.select().from(tenantDomains).orderBy(tenantDomains.id);
    await applyMigration(db);
    const repository = createSurfaceAssignmentRepository(db);
    for (const [index, tenant] of workspaceRows.entries()) {
      const assignments = await repository.listByTenant(tenant.id);
      const main = assignments.find((assignment) => assignment.role === 'main');
      const mainDomain = (await domains.listByTenant(tenant.id)).find((candidate) => candidate.id === main?.domainId);
      expect(tenantOriginUrl({ slug: tenant.slug, customDomain: mainDomain?.domain ?? null }, routing)).toBe(previousOrigins[index]);
      if (mainDomain !== undefined) {
        expect(await repository.listEvents(tenant.id)).toEqual([expect.objectContaining({
          role: 'main', previousDomainId: null, newDomainId: mainDomain.id, actorUserId: null,
        })]);
      } else {
        expect(assignments).toEqual([]);
        expect(await repository.listEvents(tenant.id)).toEqual([]);
      }
    }
    expect(await repository.listByTenant('acme')).toEqual([{ role: 'main', domainId: 'a-first' }]);
    expect(await repository.listByTenant('studio')).toEqual([{ role: 'main', domainId: 'legacy' }]);
    const projected = await db.select().from(surfaceAssignments).orderBy(surfaceAssignments.tenantId);
    const events = await db.select().from(surfaceAssignmentEvents).orderBy(surfaceAssignmentEvents.sequence);
    await applyMigration(db);
    expect(await db.select().from(surfaceAssignments).orderBy(surfaceAssignments.tenantId)).toEqual(projected);
    expect(await db.select().from(surfaceAssignmentEvents).orderBy(surfaceAssignmentEvents.sequence)).toEqual(events);
    expect(await db.select().from(tenantDomains).orderBy(tenantDomains.id)).toEqual(previousDomains);
    expect(customDomainOrigin('a-first.example.net', routing)).toBe(previousOrigins[0]);
  }));
});

describe('surface assignment repository', () => {
  it('writes one ordered event per changed role, retains history and isolates tenants', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([domain('main'), domain('shop'), domain('other', 'studio')]);
    const repository = createSurfaceAssignmentRepository(db);
    const initial = [{ role: 'main', domainId: 'main' }, { role: 'storefront', domainId: 'shop' }] as const;
    expect(await repository.replace('acme', initial, change('initial'))).toEqual({ ok: true, value: undefined });
    expect(await repository.replace('acme', initial, change('no-op'))).toEqual({ ok: true, value: undefined });
    expect(await repository.listEvents('acme')).toHaveLength(2);
    expect(await repository.listByTenant('studio')).toEqual([]);
    expect(await repository.listEvents('studio')).toEqual([]);
    expect((await repository.replace('studio', [{ role: 'main', domainId: 'other' }], change('other'))).ok).toBe(true);
    expect((await repository.replace('acme', [{ role: 'main', domainId: 'shop' }], change('replace'))).ok).toBe(true);
    expect((await repository.replace('acme', [], change('clear'))).ok).toBe(true);
    const events = await repository.listEvents('acme');
    expect(events.map(({ role, previousDomainId, newDomainId, actorUserId }) => ({ role, previousDomainId, newDomainId, actorUserId }))).toEqual([
      { role: 'main', previousDomainId: null, newDomainId: 'main', actorUserId: 'owner' },
      { role: 'storefront', previousDomainId: null, newDomainId: 'shop', actorUserId: 'owner' },
      { role: 'main', previousDomainId: 'main', newDomainId: 'shop', actorUserId: 'owner' },
      { role: 'storefront', previousDomainId: 'shop', newDomainId: null, actorUserId: 'owner' },
      { role: 'main', previousDomainId: 'shop', newDomainId: null, actorUserId: 'owner' },
    ]);
    expect(events.map((event) => event.sequence)).toEqual(events.map((event) => event.sequence).toSorted((left, right) => left - right));
    expect(await repository.listByTenant('acme')).toEqual([]);
    expect(await repository.listByTenant('studio')).toEqual([{ role: 'main', domainId: 'other' }]);
  }));

  it('rejects invalid ownership, verification, kind, duplicate roles and mixed overrides without writes', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([domain('main'), domain('pending', 'acme', false), domain('other', 'studio'), { ...domain('platform'), kind: 'subdomain' }]);
    const repository = createSurfaceAssignmentRepository(db);
    for (const assignments of [
      [{ role: 'main', domainId: 'missing' }],
      [{ role: 'main', domainId: 'other' }],
      [{ role: 'main', domainId: 'pending' }],
      [{ role: 'main', domainId: 'platform' }],
      [{ role: 'main', domainId: 'main' }, { role: 'main', domainId: 'main' }],
      [{ role: 'studio', domainId: 'main' }, { role: 'checkout', domainId: 'main' }],
    ] as const) {
      expect(await repository.replace('acme', assignments, change('invalid'))).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(await repository.listByTenant('acme')).toEqual([]);
    expect(await repository.listEvents('acme')).toEqual([]);
    expect(await repository.replace('absent', [], change('missing'))).toMatchObject({ ok: false, error: { code: 'not_found' } });
  }));

  it('rolls back a projection write when its audit insert fails', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([domain('main'), domain('next')]);
    const repository = createSurfaceAssignmentRepository(db);
    await repository.replace('acme', [{ role: 'main', domainId: 'main' }], change('same-id'));
    await expect(repository.replace('acme', [{ role: 'main', domainId: 'next' }], change('same-id'))).rejects.toThrow();
    expect(await repository.listByTenant('acme')).toEqual([{ role: 'main', domainId: 'main' }]);
    expect(await repository.listEvents('acme')).toHaveLength(1);
  }));

  it('removes all roles of a domain and appends their events in the removal transaction', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([domain('main'), domain('shop'), domain('other', 'studio')]);
    const repository = createSurfaceAssignmentRepository(db);
    const domains = createTenantDomainRepository(db);
    await repository.replace('acme', [
      { role: 'main', domainId: 'main' }, { role: 'storefront', domainId: 'shop' }, { role: 'checkout', domainId: 'shop' },
    ], change('initial'));
    expect(await domains.remove('studio', 'shop', change('foreign'))).toBe(false);
    expect(await repository.listEvents('acme')).toHaveLength(3);
    await expect(domains.remove('acme', 'shop', change('initial'))).rejects.toThrow();
    expect(await domains.findByDomain('shop.example.net')).not.toBeNull();
    expect(await repository.listByTenant('acme')).toHaveLength(3);
    expect(await domains.remove('acme', 'shop', change('removed'))).toBe(true);
    expect(await repository.listByTenant('acme')).toEqual([{ role: 'main', domainId: 'main' }]);
    expect((await repository.listEvents('acme')).slice(-2)).toEqual([
      expect.objectContaining({ role: 'storefront', previousDomainId: 'shop', newDomainId: null, actorUserId: 'owner' }),
      expect.objectContaining({ role: 'checkout', previousDomainId: 'shop', newDomainId: null, actorUserId: 'owner' }),
    ]);
    expect(await db.select().from(tenantDomains).where(eq(tenantDomains.id, 'shop'))).toEqual([]);
  }));

  it('serializes assignment changes with domain removal without leaving a stale reference', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values(domain('main'));
    const repository = createSurfaceAssignmentRepository(db);
    const domains = createTenantDomainRepository(db);
    await Promise.all([
      repository.replace('acme', [{ role: 'main', domainId: 'main' }], change('assign')),
      domains.remove('acme', 'main', change('remove')),
    ]);
    expect(await repository.listByTenant('acme')).toEqual([]);
    expect(await domains.listByTenant('acme')).toEqual([]);
    const events = await repository.listEvents('acme');
    expect(events.length === 0 || (events.length === 2 && events[1]?.newDomainId === null)).toBe(true);
  }));
});
