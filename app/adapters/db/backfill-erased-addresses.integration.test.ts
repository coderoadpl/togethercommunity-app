import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterEach, expect, it } from 'vitest';

import { backfillErasedAddresses, checkBackfillAddressKey } from './backfill-erased-addresses.js';
import { createDeliveryFixture, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import * as schema from './schema.js';
import { erasedMemberImports, marketingContacts, marketingSnsInbox } from './schema.js';

const tenantId = 'delivery-a';
let fixture: Awaited<ReturnType<typeof createDeliveryFixture>> | undefined;
afterEach(async () => { await fixture?.close(); });

it('verifies the key using an archived contact that was never erased', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const email = 'archived@example.test';
  await db.insert(marketingContacts).values({ id: 'archived-contact', tenantId, email,
    emailHmac: deps.hmac.compute(tenantId, email), source: 'import', archivedAt: DELIVERY_NOW, createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });

  expect(await checkBackfillAddressKey(db, tenantId, deps.hmac)).toBe('matches');
}, 60000);

it('scans sends and inbox bodies once across multiple address-key pages', async () => {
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
    expect(await backfillErasedAddresses(logged, tenantId, deps.hmac, false)).toMatchObject({ addressKeys: 201, receiptsToScrub: 1 });
  } finally {
    await pool.end();
  }
  for (const table of ['campaign_sends', 'email_outbox', 'marketing_sns_inbox']) {
    expect(queries.filter((query) => query.includes(`from "${table}"`))).toHaveLength(1);
  }
}, 60000);
