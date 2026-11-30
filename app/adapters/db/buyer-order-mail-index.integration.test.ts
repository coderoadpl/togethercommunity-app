import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { expect, it, vi } from 'vitest';

import { buyerOrderReference } from './buyer-order-reference.js';
import { createTestDatabase } from './test-database-name.js';

const seed = `
  insert into tenants (id, slug, name, created_at) values ('index-test', 'index-test', 'Workspace', now());
  insert into members (id, tenant_id, user_id, email, created_at)
    values ('buyer', 'index-test', 'buyer', 'buyer@example.test', now());
  insert into products (id, tenant_id, type, slug, title, description, price_cents, currency, published, created_at)
    values ('product', 'index-test', 'physical', 'product', 'Product', '', 1000, 'PLN', true, now());
  insert into orders (id, tenant_id, member_id, product_id, created_at, kind, status, amount_cents, currency, provider)
    values ('buyer-order', 'index-test', 'buyer', 'product', now(), 'one_time', 'paid', 1000, 'PLN', 'simulated');
  insert into email_outbox (id, tenant_id, kind, "to", payload, status, next_attempt_at, created_at)
    select 'mail-' || n, 'index-test', 'order-shipped', 'buyer@example.test',
      jsonb_build_object('kind', 'order-shipped', 'shipment', jsonb_build_object('orderNumber', 'order-' || n)),
      'sent', now(), now()
    from generate_series(1, 10000) as seq(n);
`;

it('commits the outbox index before a transaction writing both the order and the outbox can finish', async () => {
  const base = process.env['DATABASE_URL'];
  if (base === undefined) throw new Error('A base database is required');
  const fixture = await createTestDatabase('together_buyer_index_stage', base);
  const pool = new pg.Pool({ connectionString: fixture.url });
  const blocker = await pool.connect();
  const migrator = await pool.connect();
  const writer = await pool.connect();
  const waitForLock = (mode: string) => vi.waitFor(async () => {
    const { rows } = await blocker.query<{ waiting: boolean }>(`
      select exists (select from pg_locks
        where database = (select oid from pg_database where datname = current_database())
          and relation = 'email_outbox'::regclass and mode = $1 and not granted) as waiting
    `, [mode]);
    expect(rows[0]?.waiting).toBe(true);
  }, { timeout: 5000 });
  try {
    const migrationStep = readMigrationFiles({ migrationsFolder: 'drizzle' }).find((step) => step.sql.some((statement) =>
      statement.includes('CREATE INDEX email_outbox_buyer_order_timeline_idx')));
    if (migrationStep === undefined) throw new Error('Expected the outbox index migration');
    await writer.query(seed);
    await writer.query('drop index email_outbox_buyer_order_timeline_idx');
    await blocker.query('begin; lock table email_outbox in row exclusive mode');
    const migration = (async () => {
      await migrator.query("begin; set local lock_timeout = '7s'");
      for (const statement of migrationStep.sql) await migrator.query(statement);
      await migrator.query('commit');
    })().then(() => 'committed', (error: unknown) => error);
    let write: Promise<unknown> | undefined;
    try {
      await waitForLock('ShareLock');
      await writer.query("begin; set local lock_timeout = '7s'");
      const order = await writer.query("update orders set status = status where tenant_id = 'index-test' and id = 'buyer-order'");
      expect(order.rowCount).toBe(1);
      write = (async () => {
        await writer.query(`
          insert into email_outbox (id, tenant_id, kind, "to", payload, status, next_attempt_at, created_at)
          values ('transaction-mail', 'index-test', 'order-shipped', 'buyer@example.test',
            '{"kind":"order-shipped","shipment":{"orderNumber":"buyer-order"}}', 'sent', now(), now())
        `);
        await writer.query('commit');
      })().then(() => 'committed', (error: unknown) => error);
      await waitForLock('RowExclusiveLock');
    } finally {
      await blocker.query('rollback');
      const outcomes = await Promise.all([migration, write]);
      await migrator.query('rollback');
      await writer.query('rollback');
      expect(outcomes).toEqual(['committed', 'committed']);
    }
    await writer.query('analyze email_outbox');
    const reference = buyerOrderReference(sql.identifier('payload'));
    const plan = await drizzle(writer).execute<{ 'QUERY PLAN': string }>(sql`
      explain select id from email_outbox
      where tenant_id = 'index-test' and (${reference}) = 'buyer-order'
      order by created_at desc, id desc limit 51
    `);
    expect(plan.rows.map((row) => row['QUERY PLAN']).join('\n')).toContain('email_outbox_buyer_order_timeline_idx');
  } finally {
    blocker.release();
    migrator.release();
    writer.release();
    await pool.end();
    await fixture.close();
  }
}, 30_000);
