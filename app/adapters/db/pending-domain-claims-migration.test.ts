import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { createTestDatabase } from './test-database-name.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const migration = readFileSync(join(process.cwd(), 'drizzle/0215_pending_domain_claims.sql'), 'utf8');
const statements = migration.split('--> statement-breakpoint').map((statement) => statement.trim()).filter(Boolean);
const createdIndexes = statements.flatMap((statement) =>
  [...statement.matchAll(/CREATE (?:UNIQUE )?INDEX (?:IF NOT EXISTS )?"?([a-z_]+)"?/giu)].map((match) => match[1] ?? ''));

describe('pending domain claims migration', () => {
  it('keeps every previous-release tenant_domains write working on the migrated schema', async () => {
    const { db, close } = await createTestDatabase('together_pending_domain_claims_migration', databaseUrl);
    try {
      for (const index of createdIndexes) await db.execute(sql.raw(`DROP INDEX IF EXISTS "${index}"`));
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS tenant_domains_domain_uidx ON tenant_domains (domain)`);
      for (const statement of statements) await db.execute(sql.raw(statement));

      await db.execute(sql`INSERT INTO tenants (id, slug, name, created_at) VALUES
        ('tenant-acme', 'acme', 'Acme', '2026-09-01T00:00:00.000Z'),
        ('tenant-studio', 'studio', 'Studio', '2026-09-01T00:00:00.000Z')`);

      const claim = (id: string, tenantId: string) => db.execute(sql`
        INSERT INTO tenant_domains (id, tenant_id, domain, kind, provider, verified, created_at)
        VALUES (${id}, ${tenantId}, 'claims.example.net', 'custom', 'manual', false, '2026-09-01T00:00:00.000Z')
        ON CONFLICT (domain) DO NOTHING RETURNING id`);
      expect(await claim('claim-acme', 'tenant-acme')).toMatchObject({ rows: [{ id: 'claim-acme' }] });
      expect(await claim('claim-studio', 'tenant-studio')).toMatchObject({ rows: [] });
      expect(await db.execute(sql`UPDATE tenant_domains SET last_error = 'checked'
        WHERE tenant_id = 'tenant-acme' AND id = 'claim-acme' RETURNING id`)).toMatchObject({ rows: [{ id: 'claim-acme' }] });
      expect(await db.execute(sql`UPDATE tenant_domains SET verified = true, verified_at = '2026-09-02T00:00:00.000Z'
        WHERE tenant_id = 'tenant-acme' AND id = 'claim-acme' AND verified = false RETURNING id`))
        .toMatchObject({ rows: [{ id: 'claim-acme' }] });
      expect(await db.execute(sql`DELETE FROM tenant_domains
        WHERE tenant_id = 'tenant-acme' AND id = 'claim-acme' RETURNING id`)).toMatchObject({ rows: [{ id: 'claim-acme' }] });

      for (const [id, tenantId, domain] of [
        ['domain-acme-custom', 'tenant-acme', 'course.example.net'],
        ['domain-studio-custom', 'tenant-studio', 'studio-course.example.net'],
        ['domain-acme-custom', 'tenant-acme', 'course.example.net'],
      ]) {
        await db.execute(sql`INSERT INTO tenant_domains (id, tenant_id, domain, kind, verified)
          VALUES (${id}, ${tenantId}, ${domain}, 'custom', true)
          ON CONFLICT (domain) DO UPDATE SET verified = true`);
      }
      expect(await db.execute(sql`UPDATE tenant_domains SET verified = true, verified_at = now()
        WHERE domain = 'course.example.net' RETURNING id`)).toMatchObject({ rows: [{ id: 'domain-acme-custom' }] });

      for (let pass = 0; pass < 2; pass += 1) {
        await db.execute(sql`INSERT INTO tenant_domains (id, tenant_id, domain, kind, verified)
          VALUES ('domain-acme', 'tenant-acme', 'acme.localhost', 'subdomain', true) ON CONFLICT DO NOTHING`);
      }
      expect(await db.execute(sql`DELETE FROM tenant_domains
        WHERE id = 'domain-acme' AND tenant_id = 'tenant-acme' AND domain = 'acme.localhost' AND kind = 'subdomain'
          AND verified = true AND (SELECT count(*) FROM tenant_domains WHERE domain = 'acme.localhost') = 1
        RETURNING id`)).toMatchObject({ rows: [{ id: 'domain-acme' }] });
    } finally {
      await close();
    }
  });
});
