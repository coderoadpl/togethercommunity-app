import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterEach, expect, it } from 'vitest';

import { createErasedAddressBackfillRepository } from './backfill-erased-addresses.js';
import { backfillChunk, backfillDeps } from './backfill-erased-addresses-test-fixture.js';
import { createDeliveryFixture, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import * as schema from './schema.js';
import { emailEvents, erasedMemberImports, marketingContacts, marketingSnsInbox, tenants } from './schema.js';

const tenantId = 'delivery-a';
let fixture: Awaited<ReturnType<typeof createDeliveryFixture>> | undefined;
afterEach(async () => { await fixture?.close(); });

it('verifies the key using an archived contact that was never erased', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const email = 'archived@example.test';
  await db.insert(marketingContacts).values({ id: 'archived-contact', tenantId, email,
    emailHmac: deps.hmac.compute(tenantId, email), source: 'import', archivedAt: DELIVERY_NOW, createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });

  expect(await createErasedAddressBackfillRepository(db).checkAddressKey(tenantId, deps.hmac)).toBe('matches');
}, 60000);

it('reads one sends and evidence snapshot in an inbox chunk', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  await db.insert(erasedMemberImports).values(Array.from({ length: 201 }, (_, index) => ({
    tenantId, memberId: `erased-${index}`, emailHmac: deps.hmac.compute(tenantId, `erased-${index}@example.test`), erasedAt: DELIVERY_NOW,
  })));
  const message = JSON.stringify({ eventType: 'Complaint', mail: { messageId: 'ses-1' },
    complaint: { timestamp: DELIVERY_NOW, complainedRecipients: [{ emailAddress: 'erased-200@example.test' }] } });
  const rawBody = JSON.stringify({ Message: message });
  await db.insert(marketingSnsInbox).values({ id: 'scan-budget', tenantId, topicArn: 'topic-a', snsMessageId: 'scan-budget',
    messageType: 'Notification', rawBody, bodySha256: deps.hash.sha256(rawBody), verifiedAt: DELIVERY_NOW,
    receivedAt: DELIVERY_NOW, status: 'pending', nextAttemptAt: DELIVERY_NOW });

  const queries: string[] = [];
  const pool = new pg.Pool({ connectionString: fixture.url });
  try {
    const logged = drizzle(pool, { schema, logger: { logQuery: (query) => { queries.push(query); } } });
    const backfill = backfillDeps(logged, deps.hmac, DELIVERY_NOW);
    const verify = await backfillChunk(backfill, false, tenantId);
    if (verify.cursor === null) throw new Error('Expected continuation');
    expect(await backfillChunk(backfill, false, tenantId, verify.cursor)).toMatchObject({ addressKeys: 201, receiptsToScrub: 1 });
  } finally {
    await pool.end();
  }
  for (const table of ['campaign_sends', 'email_outbox', 'marketing_sns_inbox']) {
    expect(queries.filter((query) => query.includes(`from "${table}"`))).toHaveLength(1);
  }
}, 60000);

it('seeks to the next event with a stable ref and event id and counts replayed updates as zero', async () => {
  fixture = await createDeliveryFixture();
  const { db } = fixture;
  const rows = Array.from({ length: 501 }, (_, index) => ({ id: `event-${String(index).padStart(3, '0')}`, tenantId,
    mailKind: 'marketing' as const, refId: index === 0 ? 'ref-a' : 'ref-b', type: 'delivered' as const,
    meta: { rawProviderPayload: { delivery: { recipients: ['formerly@example.test'] } } }, occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW }));
  await db.insert(emailEvents).values(rows);
  const repository = createErasedAddressBackfillRepository(db);
  const refs = ['ref-a', 'ref-b'];
  const first = await repository.scrubEventPage(tenantId, 'marketing', refs, null, false);
  expect(first).toEqual({ changed: 500, next: { refId: 'ref-b', eventId: 'event-499' } });
  expect(await repository.scrubEventPage(tenantId, 'marketing', refs, first.next, true)).toEqual({ changed: 1, next: null });
  expect(await repository.scrubEventPage(tenantId, 'marketing', refs, first.next, true)).toEqual({ changed: 0, next: null });
}, 60000);

it('does not scrub a workspace created after verification started', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const backfill = backfillDeps(db, deps.hmac, DELIVERY_NOW);
  const first = await backfillChunk(backfill, false);
  expect(first.tenants).toBe(2);
  const lateId = 'delivery-late';
  const later = new Date(Date.parse(DELIVERY_NOW) + 1).toISOString();
  await db.insert(tenants).values({ id: lateId, slug: lateId, name: 'Late workspace', createdAt: later });
  await db.insert(erasedMemberImports).values({ tenantId: lateId, memberId: 'late-member', emailHmac: 'late-key', erasedAt: later });
  let cursor = first.cursor;
  for (let index = 0; index < 8; index += 1) {
    if (cursor === null) throw new Error('Expected both verified workspaces');
    const data = await backfillChunk(backfill, false, undefined, cursor);
    expect(data.addressKeys).toBe(0);
    cursor = data.cursor;
  }
  expect(cursor).toBeNull();
}, 60000);
