import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { ok } from '#core/domain/index.js';

import { createTenantRepository } from './repositories.js';
import { tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const { readFileSync } = process.getBuiltinModule('node:fs');
const { join } = process.getBuiltinModule('node:path');

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const migration = readFileSync(join(process.cwd(), 'drizzle/0212_tenant_storefront_mode.sql'), 'utf8');
const at = '2026-12-23T00:00:00.000Z';
const constraintNamesOf = (result: unknown): unknown[] => {
  if (typeof result !== 'object' || result === null || !('rows' in result) || !Array.isArray(result.rows)) throw new Error('Missing constraint rows');
  return result.rows.map((row: unknown) => (typeof row === 'object' && row !== null && 'conname' in row ? row.conname : undefined));
};

const withDatabase = async (test: (db: Awaited<ReturnType<typeof createTestDatabase>>['db']) => Promise<void>) => {
  const database = await createTestDatabase('together_storefront_mode', databaseUrl);
  try {
    await test(database.db);
  } finally {
    await database.close();
  }
};

const applyMigration = async (db: Awaited<ReturnType<typeof createTestDatabase>>['db']) => {
  for (const statement of migration.split('--> statement-breakpoint')) await db.execute(sql.raw(statement));
};

const modeOf = async (db: Awaited<ReturnType<typeof createTestDatabase>>['db'], id: string) => {
  const [row] = await db.select({ mode: tenants.storefrontMode, externalOrigin: tenants.storefrontExternalOrigin })
    .from(tenants).where(eq(tenants.id, id));
  return row;
};

describe('tenant storefront mode migration', () => {
  it('only adds columns and constraints to tenants and sets external where return origins exist', () => {
    const withoutConstraintGuards = migration.replaceAll(/\bDROP\s+CONSTRAINT\s+IF\s+EXISTS\s+"tenants_storefront_\w+_check"/gu, '');
    expect(withoutConstraintGuards).not.toMatch(/\b(?:DROP|DELETE\s+FROM|TRUNCATE|CREATE\s+TABLE)\b/u);
    expect(migration.match(/\bUPDATE\s+"(\w+)"/gu)).toEqual(['UPDATE "tenants"']);
  });

  it('marks external only the workspaces that list return origins and leaves the others builtin', async () => withDatabase(async (db) => {
    await db.execute(sql`ALTER TABLE tenants DROP CONSTRAINT tenants_storefront_external_origin_check`);
    await db.execute(sql`ALTER TABLE tenants DROP CONSTRAINT tenants_storefront_mode_check`);
    await db.execute(sql`ALTER TABLE tenants DROP COLUMN storefront_external_origin`);
    await db.execute(sql`ALTER TABLE tenants DROP COLUMN storefront_mode`);
    await db.execute(sql`
      INSERT INTO tenants (id, slug, name, created_at, checkout_return_origins) VALUES
        ('tenant-acme', 'acme', 'Acme', ${at}, '["https://shop.acme.example.com"]'::jsonb),
        ('tenant-studio', 'studio', 'Studio', ${at}, '[]'::jsonb),
        ('tenant-akademia', 'akademia', 'Akademia', ${at}, '["https://a.example.org","https://b.example.org"]'::jsonb)
    `);

    await applyMigration(db);

    expect(await modeOf(db, 'tenant-acme')).toEqual({ mode: 'external', externalOrigin: null });
    expect(await modeOf(db, 'tenant-studio')).toEqual({ mode: 'builtin', externalOrigin: null });
    expect(await modeOf(db, 'tenant-akademia')).toEqual({ mode: 'external', externalOrigin: null });
    const repository = createTenantRepository(db);
    expect((await repository.findSettings('tenant-studio'))?.storefront).toEqual({ mode: 'builtin', externalOrigin: null });
    expect((await repository.findSettings('tenant-acme'))?.storefront).toEqual({ mode: 'external', externalOrigin: null });
  }));

  it('runs a second time without failing and keeps both constraints', async () => withDatabase(async (db) => {
    await db.insert(tenants).values({ id: 'tenant-acme', slug: 'acme', name: 'Acme', createdAt: at });

    await applyMigration(db);

    const constraints = constraintNamesOf(await db.execute(sql`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'tenants'::regclass AND conname LIKE 'tenants_storefront_%_check'
      ORDER BY conname
    `));
    expect(constraints).toEqual(['tenants_storefront_external_origin_check', 'tenants_storefront_mode_check']);
    await expect(db.execute(sql`UPDATE tenants SET storefront_mode = 'hosted' WHERE id = 'tenant-acme'`)).rejects.toThrow();
  }));

  it('refuses an unknown mode and an external address on a builtin workspace', async () => withDatabase(async (db) => {
    await db.insert(tenants).values({ id: 'tenant-acme', slug: 'acme', name: 'Acme', createdAt: at });
    await expect(db.execute(sql`UPDATE tenants SET storefront_mode = 'hosted' WHERE id = 'tenant-acme'`)).rejects.toThrow();
    await expect(db.execute(sql`UPDATE tenants SET storefront_external_origin = 'https://shop.example.com' WHERE id = 'tenant-acme'`)).rejects.toThrow();
    expect(await modeOf(db, 'tenant-acme')).toEqual({ mode: 'builtin', externalOrigin: null });
  }));

  it('stores, reads back and clears the setting through the tenant repository', async () => withDatabase(async (db) => {
    await db.insert(tenants).values([
      { id: 'tenant-acme', slug: 'acme', name: 'Acme', createdAt: at },
      { id: 'tenant-studio', slug: 'studio', name: 'Studio', createdAt: at },
    ]);
    const repository = createTenantRepository(db);

    const external = await repository.changeSettings('tenant-acme', async () =>
      ok({ storefront: { mode: 'external' as const, externalOrigin: 'https://shop.acme.example.com' } }));
    expect(external).toMatchObject({ ok: true });
    expect((await repository.findSettings('tenant-acme'))?.storefront).toEqual({ mode: 'external', externalOrigin: 'https://shop.acme.example.com' });
    expect((await repository.findSettings('tenant-studio'))?.storefront).toEqual({ mode: 'builtin', externalOrigin: null });

    await repository.changeSettings('tenant-acme', async () => ok({ supportEmail: 'help@acme.example.com' }));
    expect((await repository.findSettings('tenant-acme'))?.storefront).toEqual({ mode: 'external', externalOrigin: 'https://shop.acme.example.com' });

    await repository.changeSettings('tenant-acme', async () => ok({ storefront: { mode: 'builtin' as const, externalOrigin: null } }));
    expect(await modeOf(db, 'tenant-acme')).toEqual({ mode: 'builtin', externalOrigin: null });
  }));
});
