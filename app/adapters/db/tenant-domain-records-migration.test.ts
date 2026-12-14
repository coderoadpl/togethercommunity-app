import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { resolveTenant } from '#core/server/usecases/resolve-tenant.js';

import { createTenantDomainRepository, createTenantRepository } from './repositories.js';
import { tenantDomains, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const migration = readFileSync(join(process.cwd(), 'drizzle/0103_tenant_domain_records.sql'), 'utf8');
const dnsMigration = readFileSync(join(process.cwd(), 'drizzle/0196_dns_domain_verification.sql'), 'utf8');
const proofTime = '2026-09-10T00:00:00.000Z';

describe('domain records migration', () => {
  it('preserves existing ownership challenges and defaults empty records safely', async () => {
    const { db, close } = await createTestDatabase('together_domain_records_migration', databaseUrl);
    try {
      await db.insert(tenants).values({
        id: 'tenant-records', slug: 'records', name: 'Records', createdAt: '2026-09-01T00:00:00.000Z',
      });
      const ownership = { type: 'TXT' as const, name: '_vercel.courses.example.org', value: 'challenge' };
      await db.insert(tenantDomains).values([
        { id: 'custom-records', tenantId: 'tenant-records', domain: 'courses.example.org', kind: 'custom', verification: [ownership] },
        { id: 'empty-records', tenantId: 'tenant-records', domain: 'workspace.example.org', kind: 'subdomain' },
      ]);
      await db.execute(sql`ALTER TABLE tenant_domains DROP COLUMN records, DROP COLUMN provider_verified`);
      for (const statement of migration.split('--> statement-breakpoint')) {
        await db.execute(sql.raw(statement));
      }
      const rows = await db.select().from(tenantDomains).where(eq(tenantDomains.tenantId, 'tenant-records'));
      expect(rows.find((row) => row.id === 'custom-records')).toMatchObject({
        verification: [ownership], records: [{ ...ownership, purpose: 'ownership' }], providerVerified: false,
      });
      expect(rows.find((row) => row.id === 'empty-records')?.records).toEqual([]);
    } finally {
      await close();
    }
  });
});

describe('DNS domain verification migration', () => {
  it('preserves verified legacy domains and leaves proof columns null without rewriting the table', async () => {
    const { db, close } = await createTestDatabase('together_dns_proofs_migration', databaseUrl);
    try {
      await db.execute(sql`
        ALTER TABLE tenant_domains
          DROP CONSTRAINT tenant_domains_dns_proofs_check,
          DROP COLUMN ownership_token,
          DROP COLUMN ownership_verified_at,
          DROP COLUMN routing_verified_at
      `);
      await db.execute(sql`
        INSERT INTO tenants (id, slug, name, created_at)
        VALUES ('tenant-records', 'records', 'Records', ${proofTime})
      `);
      await db.execute(sql`
        INSERT INTO tenant_domains (id, tenant_id, domain, kind, provider, verified, verified_at)
        VALUES
          ('manual-domain', 'tenant-records', 'manual.example.net', 'custom', 'manual', true, NULL),
          ('vercel-domain', 'tenant-records', 'vercel.example.net', 'custom', 'vercel', true, ${proofTime})
      `);
      const readFilenode = () => db.select({ filenode: sql`pg_relation_filenode('tenant_domains')` })
        .from(tenantDomains).limit(1);
      const before = await readFilenode();
      expect(before).toEqual([{ filenode: expect.any(Number) }]);
      await db.execute(sql.raw(dnsMigration));
      expect(await readFilenode()).toEqual(before);
      const constraints = await db.execute(sql`
        SELECT convalidated FROM pg_constraint
        WHERE conrelid = 'tenant_domains'::regclass AND conname = 'tenant_domains_dns_proofs_check'
      `);
      expect(constraints).toMatchObject({ rows: [{ convalidated: false }] });

      const deps = {
        tenantDomains: createTenantDomainRepository(db),
        tenants: createTenantRepository(db),
        baseDomain: 'edge.example.org',
        platformHost: 'edge.example.org',
        singleTenantMode: false,
      };
      for (const [provider, verifiedAt] of [['manual', null], ['vercel', proofTime]] as const) {
        const host = `${provider}.example.net`;
        await expect(resolveTenant(host, null, deps)).resolves.toMatchObject({
          ok: true,
          value: {
            source: 'custom-domain',
            tenant: { id: 'tenant-records' },
            domain: { provider, verified: true, verifiedAt, ownershipToken: null, ownershipVerifiedAt: null, routingVerifiedAt: null },
          },
        });
      }
    } finally {
      await close();
    }
  });

  it('requires a token and both ordered proofs before DNS admission', async () => {
    const { db, close } = await createTestDatabase('together_dns_proofs_constraint', databaseUrl);
    try {
      await db.insert(tenants).values({ id: 'tenant-records', slug: 'records', name: 'Records', createdAt: proofTime });
      const domain = {
        id: 'dns-domain', tenantId: 'tenant-records', domain: 'shop.example.net', kind: 'custom', provider: 'dns',
        ownershipToken: 'example-ownership-token',
      } as const;
      const violation = { cause: { code: '23514', constraint: 'tenant_domains_dns_proofs_check' } };
      for (const invalid of [
        { ownershipToken: null },
        { kind: 'subdomain' },
        { routingVerifiedAt: proofTime },
        { verified: true, verifiedAt: proofTime, ownershipVerifiedAt: proofTime },
        { verified: true, ownershipVerifiedAt: proofTime, routingVerifiedAt: proofTime },
      ] satisfies Partial<typeof tenantDomains.$inferInsert>[]) {
        await expect(db.insert(tenantDomains).values({ ...domain, ...invalid })).rejects.toMatchObject(violation);
      }

      await db.insert(tenantDomains).values({ ...domain, ownershipVerifiedAt: proofTime });
      const repository = createTenantDomainRepository(db);
      await expect(repository.findAnyByDomain(domain.domain)).resolves.toMatchObject({
        ownershipToken: domain.ownershipToken, ownershipVerifiedAt: proofTime, routingVerifiedAt: null, verified: false,
      });
      await expect(repository.findByDomain(domain.domain)).resolves.toBeNull();
      await expect(db.update(tenantDomains).set({ verified: true, verifiedAt: proofTime })
        .where(eq(tenantDomains.id, domain.id))).rejects.toMatchObject(violation);
      await db.update(tenantDomains).set({ routingVerifiedAt: proofTime, verified: true, verifiedAt: proofTime })
        .where(eq(tenantDomains.id, domain.id));
      await expect(repository.findByDomain(domain.domain)).resolves.toMatchObject({
        ownershipToken: domain.ownershipToken, ownershipVerifiedAt: proofTime, routingVerifiedAt: proofTime, verified: true,
      });
    } finally {
      await close();
    }
  });
});
