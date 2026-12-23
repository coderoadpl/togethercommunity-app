import { readFileSync } from 'node:fs';

import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { canonicalTenantDomain, customDomainOrigin, resolveTenantOrigin, tenantOriginUrl } from '#core/server/tenant-url.js';

import { createTenantDomainRepository } from './repositories.js';
import { createSurfaceAssignmentRepository, lockSurfaceWorkspace } from './surface-assignment-repository.js';
import { surfaceAssignmentEvents, surfaceAssignments, tenantDomainEvents, tenantDomains, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const migration = readFileSync(new URL('../../drizzle/0206_surface_assignments.sql', import.meta.url), 'utf8');
const at = '2026-12-22T00:00:00.000Z';
const primaryTenant = 'example-com';
const secondaryTenant = 'example-org';
const emptyTenant = 'example-net';
const routing = { appBaseUrl: 'https://example.com', baseDomain: 'example.com', singleTenantMode: false };
const change = (id: string) => ({ id, actorUserId: 'fixture-user', at });

const withDatabase = async (test: (db: Awaited<ReturnType<typeof createTestDatabase>>['db']) => Promise<void>) => {
  const database = await createTestDatabase('together_surface_assignments', databaseUrl);
  try {
    await database.db.insert(tenants).values([
      { id: primaryTenant, slug: primaryTenant, name: 'Example Com', createdAt: at },
      { id: secondaryTenant, slug: secondaryTenant, name: 'Example Org', createdAt: at },
      { id: emptyTenant, slug: emptyTenant, name: 'Example Net', createdAt: at },
    ]);
    await test(database.db);
  } finally {
    await database.close();
  }
};

const domain = (
  id: string,
  tenantId = primaryTenant,
  verified = true,
  values: { domain?: string; createdAt?: string; verifiedAt?: string | null } = {},
) => ({
  id,
  tenantId,
  domain: values.domain ?? `${id}.example.net`,
  kind: 'custom' as const,
  verified,
  createdAt: values.createdAt ?? at,
  verifiedAt: values.verifiedAt === undefined ? (verified ? at : null) : values.verifiedAt,
});

const applyMigration = async (db: Awaited<ReturnType<typeof createTestDatabase>>['db']) => {
  for (const statement of migration.split('--> statement-breakpoint')) await db.execute(sql.raw(statement));
};

describe('surface assignment migration', () => {
  it('only creates new tables, indexes and rows', () => {
    expect(migration).not.toMatch(/\b(?:ALTER\s+TABLE|DROP\s+TABLE|UPDATE\s+\w+\s+SET|DELETE\s+FROM|TRUNCATE)\b/u);
    expect(migration).not.toMatch(/\b(?:email_outbox|notification_fanout_jobs|pg_notify)\b/u);
  });

  it('backfills the application canonical domain choice, including byte-order ties, timestamp precision and legacy rows, and is idempotent', async () => withDatabase(async (db) => {
    await db.execute(sql`DROP TABLE surface_assignments, surface_assignment_events`);
    await db.insert(tenantDomains).values([
      domain('precision-early', primaryTenant, true, {
        domain: 'z-precision.example.net',
        verifiedAt: '2026-12-21T00:00:00.000100Z',
      }),
      domain('precision-late', primaryTenant, true, {
        domain: '0-precision.example.net',
        verifiedAt: '2026-12-21 02:00:00.000900+02',
      }),
      { ...domain('legacy', secondaryTenant), verifiedAt: null, createdAt: '2026-01-01T00:00:00.000Z' },
      domain('newer', secondaryTenant, true, { verifiedAt: '2026-01-02T00:00:00.000Z' }),
      domain('pending', emptyTenant, false),
      { ...domain('platform', emptyTenant), kind: 'subdomain' },
    ]);
    const ties = [
      { name: 'case', hosts: ['a.case.example.net', 'A.case.example.net'], winner: 1 },
      { name: 'digits', hosts: ['a2.digits.example.net', 'a10.digits.example.net'], winner: 1 },
      { name: 'hyphen', hosts: ['a.b.hyphen.example.net', 'a-b.hyphen.example.net'], winner: 1 },
      { name: 'dot', hosts: ['a0.dot.example.net', 'a.dot.example.net'], winner: 1 },
      { name: 'prefix', hosts: ['a.prefix.example.net.a.example.net', 'a.prefix.example.net'], winner: 1 },
      { name: 'punycode', hosts: ['z.punycode.example.net', 'xn--bcher-kva.punycode.example.net'], winner: 1 },
      { name: 'unicode', hosts: ['\u00e9.unicode.example.net', 'z.unicode.example.net'], winner: 1 },
      { name: 'codepoints', hosts: ['\u{10000}.codepoints.example.net', '\ue000.codepoints.example.net'], winner: 1 },
    ];
    for (const tie of ties) {
      const tenantId = `fixture-${tie.name}`;
      await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: `Example ${tie.name}`, createdAt: at });
      await db.insert(tenantDomains).values(tie.hosts.map((host, index) =>
        domain(`${tie.name}-${String(index)}`, tenantId, true, { domain: host })));
    }
    const domains = createTenantDomainRepository(db);
    const workspaceRows = await db.select().from(tenants).where(sql`${tenants.id} IN (${primaryTenant}, ${secondaryTenant}, ${emptyTenant})`).orderBy(tenants.id);
    const previousDomains = await db.select().from(tenantDomains).orderBy(tenantDomains.id);
    const canonicalDomains = await Promise.all(workspaceRows.map(async (tenant) =>
      canonicalTenantDomain(await domains.listByTenant(tenant.id))));
    const previousOrigins = await Promise.all(workspaceRows.map((tenant) =>
      resolveTenantOrigin(tenant, { ...routing, tenantDomains: domains })));
    await applyMigration(db);
    const repository = createSurfaceAssignmentRepository(db);
    for (const [index, tenant] of workspaceRows.entries()) {
      const assignments = await repository.listByTenant(tenant.id);
      const main = assignments.find((assignment) => assignment.role === 'main');
      const mainDomain = (await domains.listByTenant(tenant.id)).find((candidate) => candidate.id === main?.domainId);
      expect(main?.domainId ?? null).toBe(canonicalDomains[index]?.id ?? null);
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
    for (const tie of ties) {
      const tenantId = `fixture-${tie.name}`;
      const rows = await domains.listByTenant(tenantId);
      const canonical = canonicalTenantDomain(rows);
      expect(canonical?.id).toBe(`${tie.name}-${String(tie.winner)}`);
      expect(await repository.listByTenant(tenantId)).toEqual([{ role: 'main', domainId: canonical?.id }]);
      expect(canonicalTenantDomain(rows.toReversed())?.id).toBe(canonical?.id);
    }
    expect(await repository.listByTenant(primaryTenant)).toEqual([{ role: 'main', domainId: 'precision-late' }]);
    expect(await repository.listByTenant(secondaryTenant)).toEqual([{ role: 'main', domainId: 'legacy' }]);
    const projected = await db.select().from(surfaceAssignments).orderBy(surfaceAssignments.tenantId);
    const events = await db.select().from(surfaceAssignmentEvents).orderBy(surfaceAssignmentEvents.sequence);
    await applyMigration(db);
    expect(await db.select().from(surfaceAssignments).orderBy(surfaceAssignments.tenantId)).toEqual(projected);
    expect(await db.select().from(surfaceAssignmentEvents).orderBy(surfaceAssignmentEvents.sequence)).toEqual(events);
    expect(await db.select().from(tenantDomains).orderBy(tenantDomains.id)).toEqual(previousDomains);
    expect(customDomainOrigin('0-precision.example.net', routing)).toBe(previousOrigins[0]);
  }));
});

describe('surface assignment repository', () => {
  it('writes one ordered event per changed role, retains history and isolates tenants', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([domain('main'), domain('shop'), domain('other', secondaryTenant)]);
    const repository = createSurfaceAssignmentRepository(db);
    const initial = [{ role: 'main', domainId: 'main' }, { role: 'storefront', domainId: 'shop' }] as const;
    expect(await repository.replace(primaryTenant, initial, change('initial'))).toEqual({ ok: true, value: undefined });
    expect(await repository.replace(primaryTenant, initial, change('no-op'))).toEqual({ ok: true, value: undefined });
    expect(await repository.listEvents(primaryTenant)).toHaveLength(2);
    expect(await repository.listByTenant(secondaryTenant)).toEqual([]);
    expect(await repository.listEvents(secondaryTenant)).toEqual([]);
    expect((await repository.replace(secondaryTenant, [{ role: 'main', domainId: 'other' }], change('other'))).ok).toBe(true);
    expect((await repository.replace(primaryTenant, [{ role: 'main', domainId: 'shop' }], change('replace'))).ok).toBe(true);
    expect((await repository.replace(primaryTenant, [], change('clear'))).ok).toBe(true);
    const events = await repository.listEvents(primaryTenant);
    expect(events.map(({ role, previousDomainId, newDomainId, actorUserId }) => ({ role, previousDomainId, newDomainId, actorUserId }))).toEqual([
      { role: 'main', previousDomainId: null, newDomainId: 'main', actorUserId: 'fixture-user' },
      { role: 'storefront', previousDomainId: null, newDomainId: 'shop', actorUserId: 'fixture-user' },
      { role: 'main', previousDomainId: 'main', newDomainId: 'shop', actorUserId: 'fixture-user' },
      { role: 'storefront', previousDomainId: 'shop', newDomainId: null, actorUserId: 'fixture-user' },
      { role: 'main', previousDomainId: 'shop', newDomainId: null, actorUserId: 'fixture-user' },
    ]);
    expect(events.map((event) => event.sequence)).toEqual(events.map((event) => event.sequence).toSorted((left, right) => left - right));
    expect(await repository.listByTenant(primaryTenant)).toEqual([]);
    expect(await repository.listByTenant(secondaryTenant)).toEqual([{ role: 'main', domainId: 'other' }]);
  }));

  it('rejects invalid ownership, verification, kind, duplicate roles and mixed overrides without writes', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([domain('main'), domain('pending', primaryTenant, false), domain('other', secondaryTenant), { ...domain('platform'), kind: 'subdomain' }]);
    const repository = createSurfaceAssignmentRepository(db);
    for (const assignments of [
      [{ role: 'main', domainId: 'missing' }],
      [{ role: 'main', domainId: 'other' }],
      [{ role: 'main', domainId: 'pending' }],
      [{ role: 'main', domainId: 'platform' }],
      [{ role: 'main', domainId: 'main' }, { role: 'main', domainId: 'main' }],
      [{ role: 'studio', domainId: 'main' }, { role: 'checkout', domainId: 'main' }],
    ] as const) {
      expect(await repository.replace(primaryTenant, assignments, change('invalid'))).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(await repository.listByTenant(primaryTenant)).toEqual([]);
    expect(await repository.listEvents(primaryTenant)).toEqual([]);
    expect(await repository.replace('absent', [], change('missing'))).toMatchObject({ ok: false, error: { code: 'not_found' } });
  }));

  it('rolls back a projection write when its audit insert fails', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([domain('main'), domain('next')]);
    const repository = createSurfaceAssignmentRepository(db);
    await repository.replace(primaryTenant, [{ role: 'main', domainId: 'main' }], change('same-id'));
    await expect(repository.replace(primaryTenant, [{ role: 'main', domainId: 'next' }], change('same-id'))).rejects.toThrow();
    expect(await repository.listByTenant(primaryTenant)).toEqual([{ role: 'main', domainId: 'main' }]);
    expect(await repository.listEvents(primaryTenant)).toHaveLength(1);
  }));

  it('removes all roles of a domain and appends their events in the removal transaction', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([domain('main'), domain('shop'), domain('other', secondaryTenant)]);
    const repository = createSurfaceAssignmentRepository(db);
    const domains = createTenantDomainRepository(db);
    await repository.replace(primaryTenant, [
      { role: 'main', domainId: 'main' }, { role: 'storefront', domainId: 'shop' }, { role: 'checkout', domainId: 'shop' },
    ], change('initial'));
    expect(await domains.remove(secondaryTenant, 'shop', change('foreign'))).toBe(false);
    expect(await repository.listEvents(primaryTenant)).toHaveLength(3);
    await expect(domains.remove(primaryTenant, 'shop', change('initial'))).rejects.toThrow();
    expect(await domains.findByDomain('shop.example.net')).not.toBeNull();
    expect(await repository.listByTenant(primaryTenant)).toHaveLength(3);
    expect(await domains.remove(primaryTenant, 'shop', change('removed'))).toBe(true);
    expect(await repository.listByTenant(primaryTenant)).toEqual([{ role: 'main', domainId: 'main' }]);
    expect((await repository.listEvents(primaryTenant)).slice(-2)).toEqual([
      expect.objectContaining({ role: 'storefront', previousDomainId: 'shop', newDomainId: null, actorUserId: 'fixture-user' }),
      expect.objectContaining({ role: 'checkout', previousDomainId: 'shop', newDomainId: null, actorUserId: 'fixture-user' }),
    ]);
    expect(await db.select().from(tenantDomains).where(eq(tenantDomains.id, 'shop'))).toEqual([]);
  }));

  it('allows workspace foreign-key inserts while holding the surface lock', async () => withDatabase(async (db) => {
    await db.transaction(async (holder) => {
      expect(await lockSurfaceWorkspace(holder, primaryTenant)).toBe(true);
      await db.transaction(async (writer) => {
        await writer.execute(sql`SET LOCAL lock_timeout = '2s'`);
        await writer.insert(tenantDomainEvents).values({
          id: 'verified', tenantId: primaryTenant, domain: 'main.example.net', kind: 'domain_verified', at,
        });
      });
      expect(await holder.select({ id: tenantDomainEvents.id }).from(tenantDomainEvents)).toEqual([{ id: 'verified' }]);
    });
  }));

  it.each(['assignment', 'removal'] as const)('serializes assignment changes with domain removal when %s holds the lock first', async (first) => withDatabase(async (db) => {
    await db.insert(tenantDomains).values(domain('main'));
    const repository = createSurfaceAssignmentRepository(db);
    const domains = createTenantDomainRepository(db);
    const assign = [{ role: 'main', domainId: 'main' }] as const;
    const { pending } = await db.transaction(async (holder) => {
      if (first === 'assignment') {
        expect(await createSurfaceAssignmentRepository(holder).replace(primaryTenant, assign, change('assign'))).toEqual({ ok: true, value: undefined });
      } else {
        expect(await createTenantDomainRepository(holder).remove(primaryTenant, 'main', change('remove'))).toBe(true);
      }
      const pending = first === 'assignment'
        ? domains.remove(primaryTenant, 'main', change('remove'))
        : repository.replace(primaryTenant, assign, change('assign'));
      await expect.poll(async () => db.select({ pid: sql<number>`pid` }).from(sql`pg_stat_activity`)
        .where(sql`datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`)).toHaveLength(1);
      return { pending };
    });
    if (first === 'assignment') {
      expect(await pending).toBe(true);
    } else {
      expect(await pending).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(await repository.listByTenant(primaryTenant)).toEqual([]);
    expect(await domains.listByTenant(primaryTenant)).toEqual([]);
    expect((await repository.listEvents(primaryTenant)).map(({ previousDomainId, newDomainId }) => ({ previousDomainId, newDomainId })))
      .toEqual(first === 'assignment' ? [
        { previousDomainId: null, newDomainId: 'main' },
        { previousDomainId: 'main', newDomainId: null },
      ] : []);
  }));
});
