import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { expect, it } from 'vitest';

import { createBuyerTimelineRepository } from './buyer-timeline.js';
import * as schema from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const seed = `
  insert into tenants (id, slug, name, created_at) values ('benchmark', 'benchmark', 'Benchmark', '2026-01-01T00:00:00Z');
  insert into members (id, tenant_id, user_id, email, created_at) values
    ('buyer','benchmark','buyer','buyer@example.test','2026-01-01T00:00:00Z'),
    ('other','benchmark','other','other@example.test','2026-01-01T00:00:00Z');
  insert into marketing_contacts (id, tenant_id, email, email_hmac, member_id, created_at, updated_at)
    values ('contact','benchmark','buyer@example.test','hash','buyer','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  insert into products (id, tenant_id, type, slug, title, description, price_cents, currency, published, created_at)
    values ('product','benchmark','physical','product','Product','',1000,'PLN',true,'2026-01-01T00:00:00Z');
  insert into orders (id, tenant_id, member_id, product_id, created_at, kind, status, amount_cents, currency, provider)
    select 'order-' || n, 'benchmark', case when n % 10 = 0 then 'buyer' else 'other' end, 'product',
      '2026-01-01T00:00:00Z', 'one_time', 'paid', 1000, 'PLN', 'simulated'
    from generate_series(1,1000) as seq(n);
  insert into email_outbox (id, tenant_id, kind, "to", payload, status, next_attempt_at, created_at, owner_recorded_at, owner_member_id)
    select 'mail-' || n, 'benchmark', 'order-shipped', 'former@example.test', jsonb_build_object('kind', 'order-shipped',
      'shipment', jsonb_build_object('orderNumber', 'order-' || case when n % 89 = 0 then 10 else n % 1000 / 10 * 10 + 1 end)),
      'sent', now(), timestamp with time zone '2026-01-01T00:00:00Z' + n * interval '1 second',
      case when n % 2 = 0 then now() end, case when n % 2 = 0 then case when n % 89 = 0 then 'buyer' else 'other' end end
    from generate_series(1,20000) as seq(n);
  insert into buyer_conversations (id, tenant_id, scope, order_id, owner_member_id, owner_epoch, reply_token, created_at, last_entry_at, redacted_at, redaction_reason)
    select 'conversation-' || n, 'benchmark', 'order', 'order-' || n, case when n % 10 = 0 then 'buyer' else 'other' end,
      0, 'reply-' || n, now(), now(), now(), 'retention'
    from generate_series(1,1000) as seq(n);
  analyze buyer_conversations;
  analyze orders;
  analyze email_outbox;
  analyze order_staff_refunds;
`;

type Plan = { 'Plans'?: Plan[]; 'Actual Loops'?: number; 'Actual Rows'?: number; 'Node Type'?: string; 'Index Name'?: string; 'Relation Name'?: string };
const plansOf = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(plansOf)];

it('seeks each owned order in the outbox index and reads no more than one page per seek', async () => {
  const base = process.env['DATABASE_URL'];
  if (base === undefined) throw new Error('A base database is required');
  const database = await createTestDatabase('together_buyer_mail_plan', base);
  const pool = new pg.Pool({ connectionString: database.url });
  try {
    await pool.query(seed);
    const plans: { query: string; params: unknown[] }[] = [];
    const repo = createBuyerTimelineRepository(drizzle(pool, { schema, logger: {
      logQuery(query, params) { if (query.includes('timeline\n')) plans.push({ query, params }); },
    } }));
    const order = await repo.forOrder('benchmark', 'order-10', { limit: 50 });
    const contact = await repo.forContact('benchmark', 'contact', { limit: 50 });
    expect(order).toMatchObject({ ok: true, value: { entries: expect.arrayContaining([expect.objectContaining({ id: 'mail-19936' })]) } });
    if (!order.ok || !contact.ok) throw new Error('Could not read timelines');
    expect(contact.value.entries).toHaveLength(50);
    expect(contact.value.entries).toEqual(order.value.entries);
    expect(plans).toHaveLength(2);
    for (const [{ query, params }, ownedOrders] of plans.map((plan, i) => [plan, i === 0 ? 1 : 100] as const)) {
      const result = await pool.query<{ 'QUERY PLAN': [{ Plan: Plan }] }>(`explain (analyze, timing off, format json) ${query}`, params);
      const plan = result.rows[0]?.['QUERY PLAN'][0].Plan;
      if (plan === undefined) throw new Error('Expected a query plan');
      const nodes = plansOf(plan);
      const index = nodes.find((node) => node['Index Name'] === 'email_outbox_buyer_order_timeline_idx');
      expect(index?.['Actual Loops']).toBe(ownedOrders);
      expect(index?.['Actual Rows']).toBeLessThanOrEqual(51);
      expect(nodes.some((node) => node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'email_outbox')).toBe(false);
      if (ownedOrders === 1) expect(nodes.some((node) => node['Index Name'] === 'buyer_conversations_order_idx')).toBe(true);
    }
  } finally {
    await pool.end();
    await database.close();
  }
}, 30_000);
