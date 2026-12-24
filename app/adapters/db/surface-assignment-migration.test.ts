import { readFileSync } from 'node:fs';

import { eq, sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

import { canonicalTenantDomain, type SurfaceReachability } from '#core/domain/surface-domain.js';
import { surfaceOriginsOf } from '#core/server/surface-origin.js';
import { customDomainOrigin, tenantOriginUrl } from '#core/server/tenant-url.js';

import { createTenantDomainRepository } from './repositories.js';
import { createStudioReachabilityRepository, createSurfaceAssignmentRepository, lockSurfaceWorkspace } from './surface-assignment-repository.js';
import { surfaceAssignmentEvents, surfaceAssignments, tenantDomainEvents, tenantDomains, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const migration = readFileSync(new URL('../../drizzle/0206_surface_assignments.sql', import.meta.url), 'utf8');
const mainMigration = readFileSync(new URL('../../drizzle/0209_surface_main_first_verified.sql', import.meta.url), 'utf8');
const reachabilityMigration = readFileSync(new URL('../../drizzle/0215_studio_reachability.sql', import.meta.url), 'utf8');
const at = '2026-12-22T00:00:00.000Z';
const primaryTenant = 'example-com';
const secondaryTenant = 'example-org';
const emptyTenant = 'example-net';
const routing = { appBaseUrl: 'https://example.com', baseDomain: 'example.com', singleTenantMode: false };
const change = (id: string) => ({ id, actorUserId: 'fixture-user', at });
const canonicalOrigin = async (tenant: { id: string; slug: string | null }, domains: ReturnType<typeof createTenantDomainRepository>) =>
  tenantOriginUrl({ slug: tenant.slug, customDomain: canonicalTenantDomain(await domains.listByTenant(tenant.id))?.domain ?? null }, routing);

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

const applyMigration = async (db: Awaited<ReturnType<typeof createTestDatabase>>['db'], source = migration) => {
  for (const statement of source.split('--> statement-breakpoint')) await db.execute(sql.raw(statement));
};

const verify = (id: string, verifiedAt: string, actorUserId: string | null = 'fixture-user') => ({
  patch: { verifiedAt, lastCheckedAt: verifiedAt, lastError: null, verification: [], records: [], providerVerified: true },
  event: { id, actorUserId },
});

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
    const previousOrigins = await Promise.all(workspaceRows.map(async (tenant) => canonicalOrigin(tenant, domains)));
    await applyMigration(db);
    await applyMigration(db, reachabilityMigration);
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

describe('surface main-domain policy', () => {
  it('only inserts rows in the first-verification backfill', () => {
    expect(mainMigration).not.toMatch(/\b(?:ALTER\s+TABLE|DROP\s+TABLE|UPDATE\s+\w+\s+SET|DELETE\s+FROM|TRUNCATE)\b/u);
    expect(mainMigration).not.toMatch(/\b(?:email_outbox|notification_fanout_jobs|pg_notify)\b/u);
  });

  it('keeps every surface of every workspace on its previous canonical origin when the backfill replaces the fallback', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([
      domain('precision-early', primaryTenant, true, { domain: 'z-precision.example.net', verifiedAt: '2026-12-21T00:00:00.000100Z' }),
      domain('precision-late', primaryTenant, true, { domain: '0-precision.example.net', verifiedAt: '2026-12-21 02:00:00.000900+02' }),
      { ...domain('legacy', secondaryTenant), verifiedAt: null, createdAt: '2026-01-01T00:00:00.000Z' },
      domain('newer', secondaryTenant, true, { verifiedAt: '2026-01-02T00:00:00.000Z' }),
      domain('pending', emptyTenant, false),
      { ...domain('platform', emptyTenant), kind: 'subdomain' },
    ]);
    const ties = [
      ['case', 'a.case.example.net', 'A.case.example.net'],
      ['digits', 'a2.digits.example.net', 'a10.digits.example.net'],
      ['hyphen', 'a.b.hyphen.example.net', 'a-b.hyphen.example.net'],
      ['dot', 'a0.dot.example.net', 'a.dot.example.net'],
      ['prefix', 'a.prefix.example.net.a.example.net', 'a.prefix.example.net'],
      ['punycode', 'z.punycode.example.net', 'xn--bcher-kva.punycode.example.net'],
      ['unicode', '\u00e9.unicode.example.net', 'z.unicode.example.net'],
      ['codepoints', '\u{10000}.codepoints.example.net', '\ue000.codepoints.example.net'],
    ] as const;
    for (const [name, ...hosts] of ties) {
      await db.insert(tenants).values({ id: `fixture-${name}`, slug: `fixture-${name}`, name: `Example ${name}`, createdAt: at });
      await db.insert(tenantDomains).values(hosts.map((host, index) => domain(`${name}-${String(index)}`, `fixture-${name}`, true, { domain: host })));
    }
    await db.insert(tenants).values({ id: 'fixture-assigned', slug: 'fixture-assigned', name: 'Example assigned', createdAt: at });
    await db.insert(tenantDomains).values([
      domain('assigned-early', 'fixture-assigned', true, { verifiedAt: '2026-01-01T00:00:00.000Z' }),
      domain('assigned-main', 'fixture-assigned', true, { verifiedAt: '2026-02-01T00:00:00.000Z' }),
    ]);
    const repository = createSurfaceAssignmentRepository(db);
    await repository.replace('fixture-assigned', [{ role: 'main', domainId: 'assigned-main' }], change('assigned'));
    const domains = createTenantDomainRepository(db);
    const workspaces = (await db.select().from(tenants).orderBy(tenants.id)).filter((tenant) => tenant.id !== 'fixture-assigned');
    const previousCanonical = await Promise.all(workspaces.map(async (tenant) => canonicalTenantDomain(await domains.listByTenant(tenant.id))));
    const routable = workspaces.filter((_, index) => {
      const canonical = previousCanonical[index] ?? null;
      return canonical === null || URL.canParse(`https://${canonical.domain}`);
    });
    const previous = await Promise.all(routable.map(async (tenant) => canonicalOrigin(tenant, domains)));
    const assignedEvents = await repository.listEvents('fixture-assigned');
    const originsAfter = async () => Promise.all(routable.map(async (tenant) =>
      surfaceOriginsOf(tenant, await domains.listByTenant(tenant.id), await repository.listByTenant(tenant.id), routing)));
    await applyMigration(db, mainMigration);
    for (const [index, tenant] of workspaces.entries()) {
      const main = (await repository.listByTenant(tenant.id)).find((assignment) => assignment.role === 'main');
      expect(main?.domainId ?? null).toBe(previousCanonical[index]?.id ?? null);
    }
    const after = await originsAfter();
    expect(routable.length).toBeGreaterThan(3);
    for (const [index, origins] of after.entries()) {
      expect(origins.map(({ origin }) => origin)).toEqual(Array.from({ length: 4 }, () => previous[index]));
    }
    expect(await repository.listByTenant(primaryTenant)).toEqual([{ role: 'main', domainId: 'precision-late' }]);
    expect(await repository.listByTenant(secondaryTenant)).toEqual([{ role: 'main', domainId: 'legacy' }]);
    expect(await repository.listByTenant(emptyTenant)).toEqual([]);
    expect(await repository.listEvents(primaryTenant)).toEqual([expect.objectContaining({
      id: `surface-main-first-verified:${primaryTenant}`, role: 'main', previousDomainId: null, newDomainId: 'precision-late', actorUserId: null,
    })]);
    expect(await repository.listByTenant('fixture-assigned')).toEqual([{ role: 'main', domainId: 'assigned-main' }]);
    expect(await repository.listEvents('fixture-assigned')).toEqual(assignedEvents);
    const projected = await db.select().from(surfaceAssignments).orderBy(surfaceAssignments.tenantId);
    const events = await db.select().from(surfaceAssignmentEvents).orderBy(surfaceAssignmentEvents.sequence);
    await applyMigration(db, mainMigration);
    expect(await db.select().from(surfaceAssignments).orderBy(surfaceAssignments.tenantId)).toEqual(projected);
    expect(await db.select().from(surfaceAssignmentEvents).orderBy(surfaceAssignmentEvents.sequence)).toEqual(events);
    expect(await originsAfter()).toEqual(after);
  }));

  it('leaves a workspace that already has assignment rows but no main unchanged', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([
      domain('guard-alias', primaryTenant, true, { verifiedAt: '2026-01-01T00:00:00.000Z' }),
      domain('guard-shop', primaryTenant, true, { verifiedAt: '2026-02-01T00:00:00.000Z' }),
    ]);
    const repository = createSurfaceAssignmentRepository(db);
    await repository.replace(primaryTenant, [{ role: 'checkout', domainId: 'guard-shop' }], change('guard'));
    const projected = await db.select().from(surfaceAssignments).orderBy(surfaceAssignments.role);
    const events = await db.select().from(surfaceAssignmentEvents).orderBy(surfaceAssignmentEvents.sequence);

    await applyMigration(db, mainMigration);

    expect(projected).toEqual([expect.objectContaining({ tenantId: primaryTenant, role: 'checkout', domainId: 'guard-shop' })]);
    expect(await db.select().from(surfaceAssignments).orderBy(surfaceAssignments.role)).toEqual(projected);
    expect(await db.select().from(surfaceAssignmentEvents).orderBy(surfaceAssignmentEvents.sequence)).toEqual(events);
  }));

  it('makes the first verified custom domain main in the verification transaction and leaves later verifications alone', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([
      domain('first', primaryTenant, false), domain('second', primaryTenant, false), domain('foreign', secondaryTenant),
    ]);
    const domains = createTenantDomainRepository(db);
    const repository = createSurfaceAssignmentRepository(db);
    const first = verify('first-verified', '2026-12-22T01:00:00.000Z', null);
    expect(await domains.markVerified(primaryTenant, 'first', first.patch, first.event)).toMatchObject({ verified: true });
    expect(await repository.listByTenant(primaryTenant)).toEqual([{ role: 'main', domainId: 'first' }]);
    expect(await repository.listEvents(primaryTenant)).toEqual([expect.objectContaining({
      id: 'first-verified:main', role: 'main', previousDomainId: null, newDomainId: 'first', actorUserId: null,
    })]);
    const second = verify('second-verified', '2026-12-22T02:00:00.000Z');
    expect(await domains.markVerified(primaryTenant, 'second', second.patch, second.event)).toMatchObject({ verified: true });
    expect(await repository.listByTenant(primaryTenant)).toEqual([{ role: 'main', domainId: 'first' }]);
    expect(await repository.listEvents(primaryTenant)).toHaveLength(1);
    expect(await repository.listByTenant(secondaryTenant)).toEqual([]);
  }));

  it('does not assign main when the workspace already serves through other verified domains', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([domain('shop'), domain('alias'), domain('late', primaryTenant, false)]);
    const domains = createTenantDomainRepository(db);
    const repository = createSurfaceAssignmentRepository(db);
    await repository.replace(primaryTenant, [{ role: 'checkout', domainId: 'shop' }], change('override'));
    const late = verify('late-verified', '2026-12-22T03:00:00.000Z');
    expect(await domains.markVerified(primaryTenant, 'late', late.patch, late.event)).toMatchObject({ verified: true });
    expect(await repository.listByTenant(primaryTenant)).toEqual([{ role: 'checkout', domainId: 'shop' }]);
  }));

  it.each([
    {
      name: 'an alias remains',
      overrides: [] as const,
      expected: [{ role: 'main', domainId: 'alias' }],
    },
    {
      name: 'only override hosts remain',
      overrides: [{ role: 'checkout', domainId: 'alias' }] as const,
      expected: [{ role: 'checkout', domainId: 'alias' }],
    },
  ])('moves main on removal when $name and keeps overrides', async ({ overrides, expected }) => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([
      domain('main', primaryTenant, true, { verifiedAt: '2026-01-01T00:00:00.000Z' }),
      domain('alias', primaryTenant, true, { verifiedAt: '2026-02-01T00:00:00.000Z' }),
    ]);
    const domains = createTenantDomainRepository(db);
    const repository = createSurfaceAssignmentRepository(db);
    await repository.replace(primaryTenant, [{ role: 'main', domainId: 'main' }, ...overrides], change('initial'));
    expect(await domains.remove(primaryTenant, 'main', change('removed'))).toBe(true);
    expect(await repository.listByTenant(primaryTenant)).toEqual(expected);
    expect((await repository.listEvents(primaryTenant)).at(-1)).toEqual(expect.objectContaining({
      id: 'removed:main', role: 'main', previousDomainId: 'main', newDomainId: expected[0]?.role === 'main' ? 'alias' : null,
    }));
  }));

  it('assigns one role atomically and rejects invalid targets without writes', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([domain('main'), domain('shop'), domain('pending', primaryTenant, false), domain('other', secondaryTenant)]);
    const repository = createSurfaceAssignmentRepository(db);
    expect(await repository.assign(primaryTenant, 'main', 'main', change('main'))).toEqual({ ok: true, value: undefined });
    expect(await repository.assign(primaryTenant, 'storefront', 'shop', change('storefront'))).toEqual({ ok: true, value: undefined });
    for (const [role, domainId] of [['studio', 'shop'], ['checkout', 'pending'], ['checkout', 'other'], ['checkout', 'missing']] as const) {
      expect(await repository.assign(primaryTenant, role, domainId, change(`invalid-${role}-${domainId}`))).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(await repository.assign(primaryTenant, 'storefront', null, change('clear'))).toEqual({ ok: true, value: undefined });
    expect(await repository.listByTenant(primaryTenant)).toEqual([{ role: 'main', domainId: 'main' }]);
    expect((await repository.listEvents(primaryTenant)).map((event) => event.id)).toEqual(['main:main', 'storefront:storefront', 'clear:storefront']);
    expect(await repository.assign('absent', 'main', null, change('absent'))).toMatchObject({ ok: false, error: { code: 'not_found' } });
  }));
});

describe('Studio reachability', () => {
  const checkedAt = '2026-12-24T00:00:00.000Z';
  const later = '2026-12-24T00:15:00.000Z';
  const dnsDomain = (id: string, tenantId = primaryTenant) => ({
    ...domain(id, tenantId), provider: 'dns' as const, providerVerified: true, ownershipToken: `token-${id}`, ownershipVerifiedAt: at, routingVerifiedAt: at,
  });
  const assigned = (domainId: string, changeId: string) => ({ domainId, assignmentId: `${changeId}:studio` });
  const startProbe = async (reachability: ReturnType<typeof createStudioReachabilityRepository>) => {
    const [override] = await reachability.listLeastRecentlyChecked(1);
    if (override === undefined) throw new Error('No Studio override to probe');
    return (result: SurfaceReachability) => reachability.record(override.tenantId, override, result);
  };

  it('stores the latest result with the assignment and leaves the domain and its events alone', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values(dnsDomain('studio'));
    const assignments = createSurfaceAssignmentRepository(db);
    const reachability = createStudioReachabilityRepository(db);
    await assignments.replace(primaryTenant, [{ role: 'studio', domainId: 'studio' }], change('assign'));
    const domainsBefore = await db.select().from(tenantDomains);
    const eventsBefore = await assignments.listEvents(primaryTenant);

    expect(await reachability.record(primaryTenant, assigned('studio', 'assign'), { reachable: false, checkedAt })).toBe(true);
    expect(await assignments.listByTenant(primaryTenant)).toEqual([{ role: 'studio', domainId: 'studio', reachability: { reachable: false, checkedAt } }]);
    expect(await reachability.record(primaryTenant, assigned('studio', 'assign'), { reachable: true, checkedAt: later })).toBe(true);
    expect(await reachability.record(primaryTenant, assigned('studio', 'assign'), { reachable: false, checkedAt })).toBe(false);
    expect(await assignments.listByTenant(primaryTenant)).toEqual([{ role: 'studio', domainId: 'studio', reachability: { reachable: true, checkedAt: later } }]);

    expect(await db.select().from(tenantDomains)).toEqual(domainsBefore);
    expect(await db.select().from(tenantDomainEvents)).toEqual([]);
    expect(await assignments.listEvents(primaryTenant)).toEqual(eventsBefore);
  }));

  it('forgets the result when Studio moves and refuses a late result for the previous domain or another workspace', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([dnsDomain('studio'), dnsDomain('next')]);
    const assignments = createSurfaceAssignmentRepository(db);
    const reachability = createStudioReachabilityRepository(db);
    await assignments.replace(primaryTenant, [{ role: 'studio', domainId: 'studio' }], change('assign'));
    await reachability.record(primaryTenant, assigned('studio', 'assign'), { reachable: false, checkedAt });

    await assignments.replace(primaryTenant, [{ role: 'studio', domainId: 'studio' }, { role: 'member', domainId: 'studio' }], change('member'));
    expect(await assignments.listByTenant(primaryTenant)).toContainEqual({ role: 'studio', domainId: 'studio', reachability: { reachable: false, checkedAt } });
    await assignments.replace(primaryTenant, [{ role: 'studio', domainId: 'next' }], change('move'));

    expect(await assignments.listByTenant(primaryTenant)).toEqual([{ role: 'studio', domainId: 'next' }]);
    expect(await reachability.record(primaryTenant, assigned('studio', 'assign'), { reachable: false, checkedAt: later })).toBe(false);
    expect(await reachability.record(secondaryTenant, assigned('next', 'move'), { reachable: false, checkedAt: later })).toBe(false);
    expect(await assignments.listByTenant(primaryTenant)).toEqual([{ role: 'studio', domainId: 'next' }]);
  }));

  it.each([
    { state: 'unchecked', stored: undefined },
    { state: 'reached', stored: { reachable: true, checkedAt } },
  ])('refuses a probe result of an earlier assignment when the same domain is assigned again and is $state', async ({ stored }) => withDatabase(async (db) => {
    await db.insert(tenantDomains).values(dnsDomain('studio'));
    const assignments = createSurfaceAssignmentRepository(db);
    const reachability = createStudioReachabilityRepository(db);
    const assign = (domainId: string | null, assignedAt: string) =>
      assignments.assign(primaryTenant, 'studio', domainId, { ...change(assignedAt), at: assignedAt });
    await assign('studio', '2026-12-23T00:00:00.000Z');
    const finishEarlierProbe = await startProbe(reachability);
    await assign(null, '2026-12-23T00:00:00.001Z');
    await assign('studio', '2026-12-23T00:00:00.002Z');
    if (stored !== undefined) expect(await (await startProbe(reachability))(stored)).toBe(true);
    const before = await db.select().from(surfaceAssignments);

    expect(await finishEarlierProbe({ reachable: false, checkedAt: later })).toBe(false);

    expect(await db.select().from(surfaceAssignments)).toEqual(before);
    expect(await assignments.listByTenant(primaryTenant)).toEqual([
      { role: 'studio', domainId: 'studio', ...(stored === undefined ? {} : { reachability: stored }) },
    ]);
  }));

  it.each([
    { trip: 'A, clear, A', between: null },
    { trip: 'A, B, A', between: 'next' },
  ])('refuses the first result after $trip at one time and stores the newer result of the current assignment', async ({ between }) => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([dnsDomain('studio'), dnsDomain('next')]);
    const assignments = createSurfaceAssignmentRepository(db);
    const reachability = createStudioReachabilityRepository(db);
    await assignments.assign(primaryTenant, 'studio', 'studio', change('first'));
    const finishEarlierProbe = await startProbe(reachability);
    await assignments.assign(primaryTenant, 'studio', between, change('second'));
    await assignments.assign(primaryTenant, 'studio', 'studio', change('third'));
    expect((await assignments.listEvents(primaryTenant)).map((event) => event.at)).toEqual([at, at, at]);
    const finishCurrentProbe = await startProbe(reachability);

    expect(await finishEarlierProbe({ reachable: false, checkedAt })).toBe(false);
    expect(await assignments.listByTenant(primaryTenant)).toEqual([{ role: 'studio', domainId: 'studio' }]);

    expect(await finishCurrentProbe({ reachable: true, checkedAt: later })).toBe(true);
    expect(await assignments.listByTenant(primaryTenant)).toEqual([{ role: 'studio', domainId: 'studio', reachability: { reachable: true, checkedAt: later } }]);
  }));

  it('refuses an earlier result that waits while Studio moves away and back', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values([dnsDomain('studio'), dnsDomain('next')]);
    const reachability = createStudioReachabilityRepository(db);
    await createSurfaceAssignmentRepository(db).assign(primaryTenant, 'studio', 'studio', change('first'));
    const finishEarlierProbe = await startProbe(reachability);
    const waitingSessions = async () => (await db.execute(sql`
      select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows.length;

    const late = await db.transaction(async (tx) => {
      const assignments = createSurfaceAssignmentRepository(tx);
      await assignments.assign(primaryTenant, 'studio', 'next', change('second'));
      await assignments.assign(primaryTenant, 'studio', 'studio', change('third'));
      const pending = finishEarlierProbe({ reachable: false, checkedAt });
      await vi.waitFor(async () => expect(await waitingSessions()).toBe(1), { timeout: 10_000 });
      return { pending };
    });

    expect(await late.pending).toBe(false);
    expect(await createSurfaceAssignmentRepository(db).listByTenant(primaryTenant)).toEqual([{ role: 'studio', domainId: 'studio' }]);
  }));

  it('stores a result that started before the same assignment was repeated or another role changed', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values(dnsDomain('studio'));
    const assignments = createSurfaceAssignmentRepository(db);
    const reachability = createStudioReachabilityRepository(db);
    await assignments.assign(primaryTenant, 'studio', 'studio', change('first'));
    const finishProbe = await startProbe(reachability);
    await assignments.assign(primaryTenant, 'studio', 'studio', change('repeated'));
    await assignments.assign(primaryTenant, 'member', 'studio', change('member'));

    expect(await finishProbe({ reachable: false, checkedAt })).toBe(true);
  }));

  it('stores a result for an assignment without a recorded event until Studio changes, in any session time zone', async () => withDatabase(async (db) => {
    await db.insert(tenantDomains).values(dnsDomain('studio'));
    await db.insert(surfaceAssignments).values({ tenantId: primaryTenant, role: 'studio', domainId: 'studio', updatedAt: '2026-12-23T00:00:00.123456Z' });

    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL TIME ZONE 'Asia/Kathmandu'`);
      const reachability = createStudioReachabilityRepository(tx);
      const finishProbe = await startProbe(reachability);
      expect(await finishProbe({ reachable: false, checkedAt })).toBe(true);

      const assignments = createSurfaceAssignmentRepository(tx);
      await assignments.assign(primaryTenant, 'studio', null, change('clear'));
      await assignments.assign(primaryTenant, 'studio', 'studio', change('again'));
      expect(await finishProbe({ reachable: false, checkedAt: later })).toBe(false);
    });
  }));

  it('lists only verified DNS hosts that hold a Studio override, least recently checked first', async () => withDatabase(async (db) => {
    await db.insert(tenants).values({ id: 'fixture-manual', slug: 'fixture-manual', name: 'Example manual', createdAt: at });
    await db.insert(tenantDomains).values([
      dnsDomain('checked'), dnsDomain('unchecked', secondaryTenant), dnsDomain('storefront', emptyTenant), domain('manual', 'fixture-manual'),
    ]);
    const assignments = createSurfaceAssignmentRepository(db);
    const reachability = createStudioReachabilityRepository(db);
    await assignments.replace(primaryTenant, [{ role: 'studio', domainId: 'checked' }], change('checked'));
    await assignments.replace(secondaryTenant, [{ role: 'studio', domainId: 'unchecked' }], change('unchecked'));
    await assignments.replace(emptyTenant, [{ role: 'storefront', domainId: 'storefront' }], change('storefront'));
    await assignments.replace('fixture-manual', [{ role: 'studio', domainId: 'manual' }], change('manual'));
    await reachability.record(primaryTenant, assigned('checked', 'checked'), { reachable: true, checkedAt });

    const unchecked = { tenantId: secondaryTenant, domainId: 'unchecked', domain: 'unchecked.example.net', assignmentId: 'unchecked:studio' };
    expect(await reachability.listLeastRecentlyChecked(10)).toEqual([unchecked, { tenantId: primaryTenant, domainId: 'checked', domain: 'checked.example.net', assignmentId: 'checked:studio' }]);
    expect(await reachability.listLeastRecentlyChecked(1)).toEqual([unchecked]);

    await db.update(tenantDomains).set({ verified: false, ownershipVerifiedAt: null, routingVerifiedAt: null, providerVerified: false, verifiedAt: null })
      .where(eq(tenantDomains.id, 'unchecked'));
    expect((await reachability.listLeastRecentlyChecked(10)).map(({ domainId }) => domainId)).toEqual(['checked']);
  }));
});
