import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterEach, expect, it } from 'vitest';

import { readStoredMarketingSesEvents } from '#core/domain/marketing-sns-erasure.js';
import { runErasureBackfillChunk, type BackfillPageMode } from '#core/server/index.js';
import { operatorCtx } from '#core/server/testing/operator-tenant-fakes.js';
import { processMarketingSnsInbox } from '#core/server/usecases/marketing-sns-inbox.js';

import { createContentHash } from '../crypto/content-hash.js';
import { createEmailHmac } from '../crypto/email-hmac.js';
import { createErasedAddressBackfillRepository } from './backfill-erased-addresses.js';
import { backfillAllChunks, backfillChunk, backfillDeps } from './backfill-erased-addresses-test-fixture.js';
import { createMarketingContactRepository } from './marketing-contact-repositories.js';
import { createDeliveryFixture, deliveryWebhookCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import * as schema from './schema.js';
import { campaignSends, emailEvents, erasedMemberImports, marketingContacts, marketingSnsInbox, members, tenants } from './schema.js';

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
  const sample = 'key-sample@example.test';
  await db.insert(marketingContacts).values({ id: 'key-sample', tenantId, email: sample, emailHmac: deps.hmac.compute(tenantId, sample),
    createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
  await db.insert(erasedMemberImports).values(Array.from({ length: 201 }, (_, index) => ({
    tenantId, memberId: `erased-${index}`, emailHmac: deps.hmac.compute(tenantId, `erased-${index}@example.test`), erasedAt: DELIVERY_NOW,
  })));
  await db.insert(campaignSends).values({ id: 'scan-send', tenantId, email: 'erased-200@example.test', sesMessageId: 'ses-1',
    source: 'api', subject: 'News', status: 'sent', createdAt: DELIVERY_NOW });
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
  const starts = queries.flatMap((query, index) => query.startsWith('begin isolation level repeatable read') ? [index] : []);
  expect(starts).toHaveLength(1);
  const [start] = starts;
  if (start === undefined) throw new Error('Expected snapshot transaction');
  const snapshot = queries.slice(start + 1, queries.indexOf('commit', start));
  for (const table of ['campaign_sends', 'email_outbox']) expect(snapshot.filter((query) => query.includes(`from "${table}"`))).toHaveLength(1);
  expect(queries.filter((query) => query.includes('from "marketing_sns_inbox"'))).toHaveLength(1);
}, 60000);

it('seeks to the next event with a stable ref and event id and counts replayed updates as zero', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const rows = Array.from({ length: 501 }, (_, index) => ({ id: `event-${String(index).padStart(3, '0')}`, tenantId,
    mailKind: 'marketing' as const, refId: index === 0 ? 'ref-a' : 'ref-b', type: 'delivered' as const,
    meta: { rawProviderPayload: { delivery: { recipients: ['formerly@example.test'] } } }, occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW }));
  await db.insert(emailEvents).values(rows);
  const repository = createErasedAddressBackfillRepository(db);
  const refs = ['ref-a', 'ref-b'];
  const addresses = { hmac: deps.hmac, erasedKeys: new Set<string>() };
  const write: BackfillPageMode = { apply: true, audit: (changed) => ({ id: crypto.randomUUID(), action: 'erasure-backfill',
    actorUserId: 'operator-secret', actorEmail: 'operator@example.test', environment: 'test', status: 'succeeded',
    detail: `events=${String(changed)}`, durationMs: 0, createdAt: DELIVERY_NOW }) };
  const first = await repository.scrubEventPage(tenantId, 'marketing', refs, null, { apply: false }, addresses);
  expect(first).toEqual({ changed: 500, suppressions: 0, next: { refId: 'ref-b', eventId: 'event-499' } });
  const failure = new Error('Audit unavailable');
  await expect(repository.scrubEventPage(tenantId, 'marketing', refs, first.next, {
    apply: true, audit: () => { throw failure; },
  }, addresses)).rejects.toBe(failure);
  expect(await repository.scrubEventPage(tenantId, 'marketing', refs, first.next, write, addresses)).toEqual({ changed: 1, suppressions: 0, next: null });
  expect(await repository.scrubEventPage(tenantId, 'marketing', refs, first.next, write, addresses)).toEqual({ changed: 0, suppressions: 0, next: null });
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

it('excludes a backdated workspace committed on another connection after the verification list read', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps, url } = fixture;
  const backfill = backfillDeps(db, deps.hmac, DELIVERY_NOW);
  const second = new pg.Pool({ connectionString: url });
  try {
    const writer = await second.connect();
    try {
      await writer.query('begin');
      const writerDb = drizzle(writer, { schema });
      const lateId = 'delivery-late';
      const earlier = new Date(Date.parse(DELIVERY_NOW) - 1).toISOString();
      await writerDb.insert(tenants).values({ id: lateId, slug: lateId, name: 'Late workspace', createdAt: earlier });
      await writerDb.insert(erasedMemberImports).values({ tenantId: lateId, memberId: 'late-member', emailHmac: 'late-key', erasedAt: earlier });
      await writerDb.insert(schema.suppressions).values({ id: 'late-block', tenantId: lateId, emailHmac: 'late-key',
        email: 'late@example.test', reason: 'manual', createdAt: earlier });
      const list = backfill.repository.listTenantIds;
      let commitPending = true;
      backfill.repository.listTenantIds = async (input) => {
        const ids = await list(input);
        if (commitPending) {
          expect(ids).toEqual(['delivery-a', 'delivery-b']);
          await writer.query('commit');
          commitPending = false;
        }
        return ids;
      };
      expect(await backfillAllChunks(backfill, true)).toMatchObject({ tenants: 2, addressKeys: 0, written: 0 });
      expect(await writerDb.query.suppressions.findFirst({ where: eq(schema.suppressions.id, 'late-block') })).toMatchObject({ email: 'late@example.test' });
    } finally {
      await writer.query('rollback');
      writer.release();
    }
  } finally {
    await second.end();
  }
}, 60000);

const linkedRecipient = 'former@example.test';
const linkedSendId = 'late-linked-send';
const linkedContactId = 'late-link';
const linkedMessageId = 'late-linked-ses';
const linkedMeta = { rawProviderPayload: { delivery: { recipients: [linkedRecipient] } } };
const complaintReceipt = (id: string, messageId: string, email: string, campaignSendId?: string): typeof marketingSnsInbox.$inferInsert => {
  const Message = JSON.stringify({ eventType: 'Complaint', mail: { messageId, destination: [email],
    ...(campaignSendId === undefined ? {} : { tags: { 'together-send-id': [campaignSendId] } }) },
  complaint: { timestamp: DELIVERY_NOW, complaintFeedbackType: 'abuse', complainedRecipients: [{ emailAddress: email }] } });
  const rawBody = JSON.stringify({ Message });
  return { id, tenantId, topicArn: 'topic-a', snsMessageId: id, messageType: 'Notification', rawBody,
    bodySha256: createContentHash().sha256(rawBody), verifiedAt: DELIVERY_NOW, receivedAt: DELIVERY_NOW, status: 'pending', nextAttemptAt: DELIVERY_NOW };
};

it.each([
  { phase: 'events', link: 'before-page' },
  { phase: 'events', link: 'during-page' },
  { phase: 'events', link: 'locked-before-page' },
  { phase: 'inbox-by-message', link: 'before-page' },
  { phase: 'inbox-by-message', link: 'during-page' },
  { phase: 'inbox-by-message', link: 'locked-before-page' },
  { phase: 'inbox-by-tag', link: 'before-page' },
] as const)('serializes a contact upsert $link for $phase', async ({ phase, link }) => {
  fixture = await createDeliveryFixture();
  const { db, deps, url } = fixture;
  const emailHmac = deps.hmac.compute(tenantId, linkedRecipient);
  await db.insert(members).values({ id: 'live-member', tenantId, userId: 'live-user', email: linkedRecipient, createdAt: DELIVERY_NOW });
  await db.insert(erasedMemberImports).values({ tenantId, memberId: 'erased-member', emailHmac, erasedAt: DELIVERY_NOW });
  await db.insert(marketingContacts).values({ id: linkedContactId, tenantId, email: linkedRecipient, emailHmac, createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
  await db.insert(campaignSends).values({ id: linkedSendId, tenantId, contactId: linkedContactId, email: linkedRecipient,
    sesMessageId: phase === 'inbox-by-tag' ? null : linkedMessageId, source: 'api', subject: 'News', status: 'sent', createdAt: DELIVERY_NOW });
  const receipt = complaintReceipt('late-linked-receipt', phase === 'inbox-by-tag' ? 'unattributed-ses' : linkedMessageId, linkedRecipient,
    phase === 'inbox-by-tag' ? linkedSendId : undefined);
  if (phase === 'events') {
    await db.insert(emailEvents).values({ id: 'late-linked-event', tenantId, mailKind: 'marketing', refId: linkedSendId, type: 'delivered',
      meta: linkedMeta, occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW });
  } else {
    await db.insert(marketingSnsInbox).values(receipt);
  }
  const readBody = () => phase === 'events'
    ? db.query.emailEvents.findFirst({ where: eq(emailEvents.id, 'late-linked-event') }).then((row) => row?.meta)
    : db.query.marketingSnsInbox.findFirst({ where: eq(marketingSnsInbox.id, receipt.id) }).then((row) => row?.rawBody);
  const original = phase === 'events' ? linkedMeta : receipt.rawBody;
  const backfill = backfillDeps(db, deps.hmac, DELIVERY_NOW);
  const { cursor: inboxCursor } = await backfillChunk(backfill, true, tenantId);
  if (inboxCursor === null) throw new Error('Expected inbox cursor');
  const cursor = phase === 'events' ? (await backfillChunk(backfill, true, tenantId, inboxCursor)).cursor : inboxCursor;
  if (cursor === null) throw new Error('Expected page cursor');
  const writer = new pg.Client({ connectionString: url });
  await writer.connect();
  try {
    if (link === 'locked-before-page') {
      const reader = new pg.Pool({ connectionString: url, statement_timeout: 2000 });
      try {
        const boundedBackfill = backfillDeps(drizzle(reader, { schema }), deps.hmac, DELIVERY_NOW);
        await writer.query('begin');
        await writer.query('select id from marketing_contacts where tenant_id = $1 and id = $2 for no key update', [tenantId, linkedContactId]);
        const page = { apply: true, tenantId, cursor };
        await expect(runErasureBackfillChunk(operatorCtx, page, boundedBackfill)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
        expect(await readBody()).toEqual(original);
        const lock = await writer.query<{ acquired: boolean }>('select pg_try_advisory_xact_lock(hashtextextended($1, 814)) as acquired', [tenantId]);
        expect(lock.rows).toEqual([{ acquired: true }]);
        await writer.query('rollback');
        expect(await backfillChunk(boundedBackfill, true, tenantId, cursor)).toMatchObject({ written: 1 });
        expect(await readBody()).not.toEqual(original);
      } finally {
        await writer.query('rollback');
        await reader.end();
      }
      return;
    }
    const contacts = createMarketingContactRepository(drizzle(writer, { schema }), { ...deps, contentHash: deps.hash });
    const upsert = () => contacts.upsertByEmail(tenantId, { email: linkedRecipient });
    if (link === 'before-page') {
      const read = backfill.repository.readSnapshot;
      backfill.repository.readSnapshot = async (...[id, snapshot]) => {
        const result = await read(id, snapshot);
        expect(await upsert()).toMatchObject({ contact: { memberId: 'live-member' } });
        return result;
      };
      expect(await backfillChunk(backfill, true, tenantId, cursor)).toMatchObject({ written: 0 });
      expect(await readBody()).toEqual(original);
      return;
    }
    await writer.query("set lock_timeout = '150ms'");
    await db.transaction(async (tx) => {
      expect(await backfillChunk(backfillDeps(tx, deps.hmac, DELIVERY_NOW), true, tenantId, cursor)).toMatchObject({ written: 1 });
      await expect(upsert()).rejects.toMatchObject({ cause: { code: '55P03' } });
    });
    expect(await upsert()).toMatchObject({ contact: { memberId: 'live-member' } });
    expect(await readBody()).not.toEqual(original);
  } finally {
    await writer.end();
  }
}, 60000);

it.each([
  { description: 'erased send by message ID and live send by tag', messageId: 'former-ses', tag: 'holder-send', changed: 1 },
  { description: 'live send by message ID and erased send by tag', messageId: 'holder-ses', tag: 'former-send', changed: 0 },
  { description: 'live send by message ID matched only by address', messageId: 'holder-ses', tag: undefined, changed: 0 },
  { description: 'unassigned message ID with no tag', messageId: 'unassigned-ses', tag: undefined, changed: 0, deferred: 1 },
  { description: 'unassigned message ID with a valid erased send tag', messageId: 'unassigned-ses', tag: 'pending-send', changed: 1 },
  { description: 'unassigned message ID with a conflicting erased send tag', messageId: 'unassigned-ses', tag: 'former-send', changed: 0, deferred: 1 },
])('scrubs $changed receipts for $description', async ({ messageId, tag, changed, deferred = 0 }) => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const email = 'reused@example.test';
  const emailHmac = deps.hmac.compute(tenantId, email);
  const formerAddress = 'deleted-former@anonymized.invalid';
  await db.insert(members).values([
    { id: 'former', tenantId, userId: 'deleted:former', email: formerAddress, deletedAt: DELIVERY_NOW, createdAt: DELIVERY_NOW },
    { id: 'holder', tenantId, userId: 'holder-user', email, createdAt: DELIVERY_NOW },
  ]);
  await db.insert(erasedMemberImports).values({ tenantId, memberId: 'former', emailHmac, erasedAt: DELIVERY_NOW });
  await db.insert(marketingContacts).values({ id: 'holder-contact', tenantId, email, emailHmac, createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
  await db.insert(campaignSends).values([
    { id: 'former-send', tenantId, memberId: 'former', email: formerAddress, sesMessageId: 'former-ses', source: 'api', subject: 'News', status: 'sent', createdAt: DELIVERY_NOW },
    { id: 'holder-send', tenantId, memberId: 'holder', email, sesMessageId: 'holder-ses', source: 'api', subject: 'News', status: 'sent', createdAt: DELIVERY_NOW },
    { id: 'pending-send', tenantId, memberId: 'former', email: formerAddress, source: 'api', subject: 'News', status: 'pending', createdAt: DELIVERY_NOW },
  ]);
  const receipt = complaintReceipt('receipt', messageId, email, tag);
  await db.insert(marketingSnsInbox).values(receipt);
  const readReceipt = () => db.query.marketingSnsInbox.findFirst({ where: eq(marketingSnsInbox.id, receipt.id) });
  const original = await readReceipt();
  const backfill = backfillDeps(db, deps.hmac, DELIVERY_NOW);
  expect(await backfillAllChunks(backfill, true, tenantId)).toMatchObject({ receiptsToScrub: changed, written: changed, receiptsDeferred: deferred });
  if (changed === 0) expect(await readReceipt()).toEqual(original);
  else expect(readStoredMarketingSesEvents((await readReceipt())?.rawBody ?? null, receipt.topicArn)).toMatchObject([{ kind: 'complaint', recipientHmac: emailHmac }]);

  if (messageId === 'unassigned-ses' && tag === undefined) {
    await db.update(campaignSends).set({ sesMessageId: messageId }).where(eq(campaignSends.id, 'pending-send'));
    expect(await backfillAllChunks(backfill, true, tenantId)).toMatchObject({ receiptsToScrub: 1, written: 1, receiptsDeferred: 0 });
  }
}, 60000);

it('counts and canonicalizes a dead-letter complaint without redacting it', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const email = 'erased@example.test';
  const sample = 'key-sample@example.test';
  await db.insert(marketingContacts).values({ id: 'key-sample', tenantId, email: sample, emailHmac: deps.hmac.compute(tenantId, sample),
    createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
  await db.insert(erasedMemberImports).values({ tenantId, memberId: 'erased', emailHmac: deps.hmac.compute(tenantId, email), erasedAt: DELIVERY_NOW });
  const id = 'dead-letter-complaint';
  const Message = JSON.stringify({ eventType: 'Complaint', mail: { messageId: 'unmatched-ses' },
    complaint: { timestamp: DELIVERY_NOW, complainedRecipients: [{ emailAddress: email }] } });
  const envelope = { Type: 'Notification', MessageId: id, TopicArn: 'topic-a', Timestamp: DELIVERY_NOW, Message };
  const rawBody = JSON.stringify(envelope, null, 2);
  await db.insert(marketingSnsInbox).values({ id, tenantId, topicArn: 'topic-a', snsMessageId: id, messageType: 'Notification',
    rawBody, bodySha256: deps.hash.sha256(rawBody), verifiedAt: DELIVERY_NOW, receivedAt: DELIVERY_NOW, status: 'dead_letter', nextAttemptAt: DELIVERY_NOW });

  const backfill = backfillDeps(db, deps.hmac, DELIVERY_NOW);
  for (const apply of [false, true]) {
    expect(await backfillAllChunks(backfill, apply, tenantId)).toMatchObject({ receiptsDeferred: 1, receiptsToScrub: 0, written: 0 });
    const expectedBody = apply ? JSON.stringify(envelope) : rawBody;
    expect(await db.query.marketingSnsInbox.findFirst({ where: eq(marketingSnsInbox.id, id) }))
      .toMatchObject({ rawBody: expectedBody, bodySha256: deps.hash.sha256(expectedBody), status: 'dead_letter' });
  }
}, 60000);

it('redacts an ambiguous complaint as a whole just like the live worker', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const email = 'erased@example.test';
  const other = 'other@example.test';
  const placeholder = 'deleted-former@anonymized.invalid';
  const messageId = 'former-ses';
  const memberId = 'former';
  await db.insert(members).values({ id: memberId, tenantId, userId: 'deleted:former', email: placeholder, deletedAt: DELIVERY_NOW, createdAt: DELIVERY_NOW });
  await db.insert(erasedMemberImports).values({ tenantId, memberId, emailHmac: deps.hmac.compute(tenantId, email), erasedAt: DELIVERY_NOW });
  await db.insert(marketingContacts).values({ id: 'key-sample', tenantId, email: other, emailHmac: deps.hmac.compute(tenantId, other),
    createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
  await db.insert(campaignSends).values({ id: 'former-send', tenantId, memberId, email: placeholder, sesMessageId: messageId,
    source: 'api', subject: 'News', status: 'sent', sentAt: DELIVERY_NOW, createdAt: DELIVERY_NOW });
  const Message = JSON.stringify({ eventType: 'Complaint', mail: { messageId, destination: [email, other] },
    complaint: { timestamp: DELIVERY_NOW } });
  const rawBody = JSON.stringify({ Message });
  const receipt = { tenantId, topicArn: 'topic-a', messageType: 'Notification' as const, rawBody, bodySha256: deps.hash.sha256(rawBody),
    verifiedAt: DELIVERY_NOW, receivedAt: DELIVERY_NOW, nextAttemptAt: DELIVERY_NOW };
  await db.insert(marketingSnsInbox).values({ ...receipt, id: 'historical', snsMessageId: 'historical', status: 'ignored' });

  const backfill = backfillDeps(db, deps.hmac, DELIVERY_NOW);
  expect(await backfillAllChunks(backfill, false, tenantId)).toMatchObject({ receiptsToScrub: 1, receiptsDeferred: 0, written: 0 });
  expect(await backfillAllChunks(backfill, true, tenantId)).toMatchObject({ receiptsToScrub: 1, receiptsDeferred: 0, written: 1 });
  const readBody = async (id: string) =>
    (await db.query.marketingSnsInbox.findFirst({ where: eq(marketingSnsInbox.id, id) }))?.rawBody ?? null;
  const redacted = await readBody('historical');
  expect(redacted).not.toContain(email);
  expect(redacted).not.toContain(other);
  expect(readStoredMarketingSesEvents(redacted, receipt.topicArn)).toMatchObject([{ kind: 'complaint', messageId, recipientHmac: undefined }]);

  await db.insert(marketingSnsInbox).values({ ...receipt, id: 'live', snsMessageId: 'live', status: 'pending' });
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(), {
    workerId: 'worker', deadlineAt: '2026-09-09T10:00:50.000Z', maxEvents: 1,
  }, deps)).toEqual({ ok: true, value: { processed: 1, retried: 0 } });
  expect(await readBody('live')).toBe(redacted);
  expect(await db.select().from(schema.suppressions)).toEqual([]);
}, 60000);

const wrongKey = createEmailHmac(Buffer.alloc(32, 8).toString('base64'));

it('leaves an imported placeholder and its send untouched when the server key cannot be confirmed', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const email = 'deleted-imported@anonymized.invalid';
  const emailHmac = deps.hmac.compute(tenantId, email);
  const meta = { rawProviderPayload: { delivery: { recipients: [email] } } };
  await db.insert(marketingContacts).values({ id: 'placeholder', tenantId, email, emailHmac, createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
  await db.insert(campaignSends).values({ id: 'placeholder-send', tenantId, contactId: 'placeholder', email, source: 'api', subject: 'News', status: 'sent', createdAt: DELIVERY_NOW });
  await db.insert(emailEvents).values({ id: 'placeholder-event', tenantId, mailKind: 'marketing', refId: 'placeholder-send', type: 'delivered', meta,
    occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW });
  await db.insert(schema.suppressions).values({ id: 'placeholder-block', tenantId, emailHmac, email, reason: 'manual', createdAt: DELIVERY_NOW });

  expect(await backfillAllChunks(backfillDeps(db, wrongKey, DELIVERY_NOW), true, tenantId)).toMatchObject({ unverifiedTenantIds: [tenantId], addressKeys: 0, written: 0 });
  expect(await db.query.emailEvents.findFirst({ where: eq(emailEvents.id, 'placeholder-event') })).toMatchObject({ meta });
  expect(await db.query.suppressions.findFirst({ where: eq(schema.suppressions.id, 'placeholder-block') })).toMatchObject({ email });
}, 60000);

it('does not rewrite a pending complaint using an unconfirmed key and preserves the later block', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const email = 'complaint@example.test';
  const emailHmac = deps.hmac.compute(tenantId, email);
  const contactId = 'complaint-contact';
  const sendId = 'complaint-send';
  const messageId = 'complaint-ses';
  await db.insert(marketingContacts).values({ id: contactId, tenantId, email, emailHmac, createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
  await db.insert(schema.marketingDirectoryEvents).values({ id: 'erased-contact-event', tenantId, subjectKind: 'contact', subjectId: contactId,
    sequence: 1, type: 'contact_erased', actor: 'member_erasure', payload: {}, occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW });
  await db.insert(campaignSends).values({ id: sendId, tenantId, contactId, email, sesMessageId: messageId, sentAt: DELIVERY_NOW,
    source: 'api', subject: 'News', status: 'sent', createdAt: DELIVERY_NOW });
  const receipt = complaintReceipt('pending-complaint', messageId, email);
  await db.insert(marketingSnsInbox).values(receipt);
  const readReceipt = () => db.query.marketingSnsInbox.findFirst({ where: eq(marketingSnsInbox.id, receipt.id) });
  expect(await backfillAllChunks(backfillDeps(db, wrongKey, DELIVERY_NOW), true, tenantId)).toMatchObject({
    unverifiedTenantIds: [tenantId], addressKeys: 1, receiptsToScrub: 0,
  });
  expect(await readReceipt()).toMatchObject({ status: 'pending', rawBody: receipt.rawBody, bodySha256: receipt.bodySha256 });

  const sample = 'key-sample@example.test';
  await db.insert(marketingContacts).values({ id: 'key-sample', tenantId, email: sample, emailHmac: deps.hmac.compute(tenantId, sample),
    createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
  expect(await backfillAllChunks(backfillDeps(db, deps.hmac, DELIVERY_NOW), true, tenantId)).toMatchObject({ unverifiedTenantIds: [], receiptsToScrub: 1 });
  expect(readStoredMarketingSesEvents((await readReceipt())?.rawBody ?? null, receipt.topicArn)).toMatchObject([{ kind: 'complaint', recipientHmac: emailHmac }]);
  const deadlineAt = new Date(Date.parse(DELIVERY_NOW) + 1000).toISOString();
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(), { workerId: 'worker', deadlineAt, maxEvents: 1 }, deps))
    .toEqual({ ok: true, value: { processed: 1, retried: 0 } });
  expect(await db.select().from(schema.suppressions)).toMatchObject([{ reason: 'complaint', sourceRef: sendId, emailHmac, email: null }]);
  expect(await readReceipt()).toMatchObject({ status: 'processed' });
}, 60000);

it('refuses dry-run and apply with a mismatched server key before writing anything', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const email = 'erased@example.test';
  const emailHmac = deps.hmac.compute(tenantId, email);
  const live = 'key-sample@example.test';
  await db.insert(marketingContacts).values({ id: 'live-contact', tenantId, email: live, emailHmac: deps.hmac.compute(tenantId, live), createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
  await db.insert(schema.suppressions).values({ id: 'erasure-block', tenantId, emailHmac, email, reason: 'erasure', createdAt: DELIVERY_NOW });
  const onlyBlock = { where: eq(schema.suppressions.id, 'erasure-block') };
  const before = await db.query.suppressions.findFirst(onlyBlock);
  const backfill = backfillDeps(db, wrongKey, DELIVERY_NOW);

  for (const apply of [false, true]) {
    expect(await runErasureBackfillChunk(operatorCtx, { apply, tenantId }, backfill)).toMatchObject({ ok: false, error: { code: 'erasure_key_mismatch' } });
    expect(await db.query.suppressions.findFirst(onlyBlock)).toEqual(before);
  }
}, 60000);

it('refuses to scrub on an invalid stored erasure timestamp', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const email = 'erased@example.test';
  const emailHmac = deps.hmac.compute(tenantId, email);
  await db.insert(erasedMemberImports).values({ tenantId, memberId: 'invalid-record', emailHmac, erasedAt: 'invalid date' });
  await db.insert(schema.suppressions).values({ id: 'erasure-block', tenantId, emailHmac, email, reason: 'erasure', createdAt: DELIVERY_NOW });
  const onlyBlock = { where: eq(schema.suppressions.id, 'erasure-block') };
  const before = await db.query.suppressions.findFirst(onlyBlock);
  const backfill = backfillDeps(db, deps.hmac, DELIVERY_NOW);

  for (const apply of [false, true]) {
    const { cursor: inbox } = await backfillChunk(backfill, apply, tenantId);
    if (inbox === null) throw new Error('Expected inbox continuation');
    const { cursor } = await backfillChunk(backfill, apply, tenantId, inbox);
    if (cursor === null) throw new Error('Expected marketing events continuation');
    expect(await runErasureBackfillChunk(operatorCtx, { apply, tenantId, cursor }, backfill)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await db.query.suppressions.findFirst(onlyBlock)).toEqual(before);
  }
}, 60000);

it('audits committed pages when a later page fails, without double counting a retry', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const rows = Array.from({ length: 101 }, (_, index) => {
    const id = `erasure-${String(index).padStart(3, '0')}`;
    const email = `${id}@example.test`;
    return { id, tenantId, emailHmac: deps.hmac.compute(tenantId, email), email, reason: 'erasure' as const, createdAt: DELIVERY_NOW };
  });
  await db.insert(schema.suppressions).values(rows);
  const backfill = backfillDeps(db, deps.hmac, DELIVERY_NOW);
  let cursor: string | undefined;
  for (let index = 0; index < 4; index += 1) {
    const data = await backfillChunk(backfill, true, tenantId, cursor);
    if (data.cursor === null) throw new Error('Expected continuation');
    cursor = data.cursor;
  }
  if (cursor === undefined) throw new Error('Expected continuation');
  const input = { apply: true, tenantId, cursor };
  const scrub = backfill.repository.scrubSuppressionKeys;
  const failure = new Error('Page unavailable');
  let shouldFail = true;
  let pages = 0;
  backfill.repository.scrubSuppressionKeys = async (...args) => {
    pages += 1;
    if (shouldFail && pages === 2) throw failure;
    return scrub(...args);
  };
  const audited = async () => {
    const events = await db.query.platformAuditEvents.findMany();
    return events.reduce((total, { detail }) => total + Number(detail?.match(/\bsuppressions=(\d+)/)?.[1] ?? 0), 0);
  };
  await expect(runErasureBackfillChunk(operatorCtx, input, backfill)).rejects.toBe(failure);
  expect(await audited()).toBe(100);
  expect((await db.query.suppressions.findMany()).filter(({ email }) => email === null)).toHaveLength(100);

  shouldFail = false;
  expect(await runErasureBackfillChunk(operatorCtx, input, backfill)).toMatchObject({ ok: true, value: { written: 1, cursor: null } });
  const changed = (await db.query.suppressions.findMany()).filter(({ email }) => email === null);
  expect(changed).toHaveLength(rows.length);
  expect(await audited()).toBe(changed.length);
}, 60000);

const SENT_AT = '2026-09-01T10:00:00.000Z';
const ERASED_AT = '2026-09-05T10:00:00.000Z';
const deliveredTo = (email: string) => ({ rawProviderPayload: { delivery: { recipients: [email] } } });
const verifyOutbox = (id: string, to: string, overrides: Partial<typeof schema.emailOutbox.$inferInsert>): typeof schema.emailOutbox.$inferInsert => ({
  id, tenantId, kind: 'verify-email', to, payload: { kind: 'verify-email', language: 'en', actionUrl: 'https://example.test/verify' },
  status: 'sent', sesMessageId: `${id}-ses`, nextAttemptAt: SENT_AT, createdAt: SENT_AT, ...overrides,
});
const deliveryEvent = (refId: string, mailKind: 'marketing' | 'transactional', email: string): typeof emailEvents.$inferInsert => ({
  id: `${refId}-event`, tenantId, mailKind, refId, type: 'delivered', meta: deliveredTo(email), occurredAt: SENT_AT, createdAt: SENT_AT,
});
const seedKeySample = async (db: NonNullable<typeof fixture>['db'], hmac: NonNullable<typeof fixture>['deps']['hmac']) => {
  const sample = 'key-sample@example.test';
  await db.insert(marketingContacts).values({ id: 'key-sample', tenantId, email: sample, emailHmac: hmac.compute(tenantId, sample),
    createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
};

it('scrubs the delivery history and feedback blocks of sends owned by an erased member at a former address', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const former = 'former-address@example.test';
  const formerHmac = deps.hmac.compute(tenantId, former);
  await seedKeySample(db, deps.hmac);
  await db.insert(members).values({ id: 'erased-owner', tenantId, userId: 'deleted:erased-owner', email: 'deleted-erased-owner@anonymized.invalid',
    deletedAt: ERASED_AT, createdAt: SENT_AT });
  await db.insert(schema.suppressions).values({ id: 'owner-erasure', tenantId, emailHmac: deps.hmac.compute(tenantId, 'current@example.test'),
    reason: 'erasure', sourceRef: 'erased-owner', createdAt: ERASED_AT });
  await db.insert(schema.emailOutbox).values(verifyOutbox('notice-outbox', former, { ownerMemberId: 'erased-owner', ownerRecordedAt: SENT_AT, redactedAt: ERASED_AT }));
  await db.insert(campaignSends).values({ id: 'owned-send', tenantId, email: former, sesMessageId: 'owned-send-ses', source: 'api', subject: 'News',
    status: 'sent', createdAt: SENT_AT, ownerMemberId: 'erased-owner', ownerRecordedAt: SENT_AT });
  await db.insert(emailEvents).values([deliveryEvent('notice-outbox', 'transactional', former), deliveryEvent('owned-send', 'marketing', former)]);
  await db.insert(marketingSnsInbox).values([complaintReceipt('notice-receipt', 'notice-outbox-ses', former),
    complaintReceipt('owned-receipt', 'owned-send-ses', former)]);
  const feedback = (id: string, sourceRef: string, reason: 'complaint' | 'hard_bounce') => ({ id, tenantId, email: former, emailHmac: formerHmac,
    reason, sourceRef, meta: { recipient: former }, createdAt: SENT_AT, liftedAt: id === 'owned-bounce' ? ERASED_AT : null, liftedBy: id === 'owned-bounce' ? 'staff' : null });
  await db.insert(schema.suppressions).values([feedback('notice-complaint', 'notice-outbox', 'complaint'), feedback('owned-bounce', 'owned-send', 'hard_bounce')]);
  await db.insert(schema.suppressions).values({ ...feedback('unrelated-bounce', 'unrelated-send', 'hard_bounce'), id: 'unrelated-bounce',
    tenantId: 'delivery-b', emailHmac: deps.hmac.compute('delivery-b', former) });

  const backfill = backfillDeps(db, deps.hmac, DELIVERY_NOW);
  expect(await backfillAllChunks(backfill, false, tenantId)).toMatchObject({ eventsToScrub: 2, receiptsToScrub: 2, suppressionsToScrub: 2, written: 0 });
  expect(await backfillAllChunks(backfill, true, tenantId)).toMatchObject({ eventsToScrub: 2, receiptsToScrub: 2, suppressionsToScrub: 2, written: 6 });
  for (const event of await db.select().from(emailEvents)) expect(JSON.stringify(event.meta)).not.toContain(former);
  for (const receipt of await db.select().from(marketingSnsInbox)) expect(receipt.rawBody).not.toContain(former);
  const blocks = await db.select().from(schema.suppressions);
  expect(blocks.find(({ id }) => id === 'notice-complaint')).toMatchObject({ email: null, meta: null, emailHmac: formerHmac, reason: 'complaint', sourceRef: 'notice-outbox', liftedAt: null });
  expect(blocks.find(({ id }) => id === 'owned-bounce')).toMatchObject({ email: null, meta: null, emailHmac: formerHmac, reason: 'hard_bounce', liftedAt: expect.any(String), liftedBy: 'staff' });
  expect(blocks.find(({ id }) => id === 'unrelated-bounce')).toMatchObject({ email: former, meta: { recipient: former } });
  expect(await backfillAllChunks(backfill, true, tenantId)).toMatchObject({ written: 0 });
}, 60000);

it('keeps the history of a live recorded owner who shares an address with an erased member', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const shared = 'shared@example.test';
  await seedKeySample(db, deps.hmac);
  await db.insert(members).values([
    { id: 'live-owner', tenantId, userId: 'live-user', email: shared, createdAt: SENT_AT },
    { id: 'erased-sharer', tenantId, userId: 'deleted:erased-sharer', email: 'deleted-erased-sharer@anonymized.invalid', deletedAt: ERASED_AT, createdAt: SENT_AT },
  ]);
  await db.insert(schema.suppressions).values({ id: 'sharer-erasure', tenantId, emailHmac: deps.hmac.compute(tenantId, shared),
    reason: 'erasure', sourceRef: 'erased-sharer', createdAt: ERASED_AT });
  await db.insert(schema.emailOutbox).values([
    verifyOutbox('auth-outbox', shared, { ownerMemberId: 'live-owner', ownerRecordedAt: SENT_AT }),
    verifyOutbox('ownerless-outbox', shared, {}),
  ]);
  await db.insert(campaignSends).values({ id: 'address-only-send', tenantId, email: shared, sesMessageId: 'address-only-ses', source: 'api', subject: 'News',
    status: 'sent', createdAt: SENT_AT, ownerMemberId: 'live-owner', ownerRecordedAt: SENT_AT });
  await db.insert(emailEvents).values([deliveryEvent('auth-outbox', 'transactional', shared), deliveryEvent('ownerless-outbox', 'transactional', shared),
    deliveryEvent('address-only-send', 'marketing', shared)]);
  await db.insert(marketingSnsInbox).values(complaintReceipt('live-receipt', 'address-only-ses', shared));
  const receipt = await db.query.marketingSnsInbox.findFirst({ where: eq(marketingSnsInbox.id, 'live-receipt') });

  expect(await backfillAllChunks(backfillDeps(db, deps.hmac, DELIVERY_NOW), true, tenantId)).toMatchObject({ eventsToScrub: 1, receiptsToScrub: 0 });
  const meta = async (refId: string) => (await db.query.emailEvents.findFirst({ where: eq(emailEvents.refId, refId) }))?.meta;
  expect(await meta('auth-outbox')).toEqual(deliveredTo(shared));
  expect(await meta('address-only-send')).toEqual(deliveredTo(shared));
  expect(JSON.stringify(await meta('ownerless-outbox'))).not.toContain(shared);
  expect(await db.query.marketingSnsInbox.findFirst({ where: eq(marketingSnsInbox.id, 'live-receipt') })).toEqual(receipt);
}, 60000);

const erasedOwner = async (db: NonNullable<typeof fixture>['db'], hmac: NonNullable<typeof fixture>['deps']['hmac'], id: string) => {
  await db.insert(members).values({ id, tenantId, userId: `deleted:${id}`, email: `deleted-${id}@anonymized.invalid`, deletedAt: ERASED_AT, createdAt: SENT_AT });
  await db.insert(schema.suppressions).values({ id: `${id}-erasure`, tenantId, emailHmac: hmac.compute(tenantId, `${id}-current@example.test`),
    reason: 'erasure', sourceRef: id, createdAt: ERASED_AT });
};
const ownedSend = (id: string, email: string, ownerMemberId: string): typeof campaignSends.$inferInsert => ({ id, tenantId, email, sesMessageId: `${id}-ses`,
  source: 'api', subject: 'News', status: 'sent', createdAt: SENT_AT, ownerMemberId, ownerRecordedAt: SENT_AT });
const feedbackBlock = (id: string, sourceRef: string, email: string, hmac: NonNullable<typeof fixture>['deps']['hmac'], lifted = false) => ({
  id, tenantId, email, emailHmac: hmac.compute(tenantId, email), reason: 'hard_bounce' as const, sourceRef, meta: { recipient: email },
  createdAt: SENT_AT, liftedAt: lifted ? ERASED_AT : null, liftedBy: lifted ? 'staff' : null });

it('scrubs feedback blocks of erased sends first reached on a continuation page', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const former = 'paged-former@example.test';
  await seedKeySample(db, deps.hmac);
  await erasedOwner(db, deps.hmac, 'paged-owner');
  const sendIds = Array.from({ length: 600 }, (_, index) => `paged-${String(index).padStart(3, '0')}`);
  await db.insert(campaignSends).values(sendIds.map((id) => ownedSend(id, former, 'paged-owner')));
  await db.insert(emailEvents).values(sendIds.flatMap((refId) => ['a', 'b'].map((suffix) => ({ ...deliveryEvent(refId, 'marketing', former), id: `${refId}-${suffix}` }))));
  await db.insert(schema.suppressions).values(feedbackBlock('late-ref-bounce', 'paged-550', former, deps.hmac));

  const backfill = backfillDeps(db, deps.hmac, DELIVERY_NOW);
  expect(await backfillAllChunks(backfill, false, tenantId)).toMatchObject({ eventsToScrub: 1200, suppressionsToScrub: 1 });
  expect(await backfillAllChunks(backfill, true, tenantId)).toMatchObject({ eventsToScrub: 1200, suppressionsToScrub: 1 });
  expect(await db.query.suppressions.findFirst({ where: eq(schema.suppressions.id, 'late-ref-bounce') }))
    .toMatchObject({ email: null, meta: null, reason: 'hard_bounce', sourceRef: 'paged-550' });
}, 120000);

const liftedErasedSendBlock = async (db: NonNullable<typeof fixture>['db'], hmac: NonNullable<typeof fixture>['deps']['hmac'], shared: string) => {
  await seedKeySample(db, hmac);
  await erasedOwner(db, hmac, 'former-holder');
  await db.insert(members).values({ id: 'new-holder', tenantId, userId: 'new-holder-user', email: shared, createdAt: SENT_AT });
  await db.insert(campaignSends).values([ownedSend('former-send', shared, 'former-holder'), { ...ownedSend('new-send', shared, 'new-holder'), createdAt: DELIVERY_NOW }]);
  await db.insert(schema.suppressions).values(feedbackBlock('former-bounce', 'former-send', shared, hmac, true));
  expect(await backfillAllChunks(backfillDeps(db, hmac, DELIVERY_NOW), true, tenantId)).toMatchObject({ suppressionsToScrub: 1 });
  expect(await db.query.suppressions.findFirst({ where: eq(schema.suppressions.id, 'former-bounce') })).toMatchObject({ email: null, meta: null });
};

it('stores later feedback at an address without the address once a lifted block for an erased send was scrubbed', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const shared = 'reassigned@example.test';
  await liftedErasedSendBlock(db, deps.hmac, shared);

  const receipt = complaintReceipt('new-holder-receipt', 'new-send-ses', shared);
  await db.insert(marketingSnsInbox).values(receipt);
  const deadlineAt = new Date(Date.parse(DELIVERY_NOW) + 1000).toISOString();
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(), { workerId: 'worker', deadlineAt, maxEvents: 1 }, deps))
    .toEqual({ ok: true, value: { processed: 1, retried: 0 } });
  expect(await db.query.suppressions.findFirst({ where: eq(schema.suppressions.sourceRef, 'new-send') }))
    .toMatchObject({ reason: 'complaint', email: null, meta: null });
  expect(JSON.stringify(await db.query.suppressions.findMany())).not.toContain(shared);
}, 60000);

it('keeps a later unsubscribe at an address without the address once a lifted block for an erased send was scrubbed', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const shared = 'unsubscribed-former@example.test';
  await liftedErasedSendBlock(db, deps.hmac, shared);

  expect(await deps.suppressions.record(tenantId, { id: 'later-unsubscribe', tenantId, email: shared, emailHmac: deps.hmac.compute(tenantId, shared),
    reason: 'unsubscribe_global', sourceRef: 'new-send', meta: null, createdAt: DELIVERY_NOW, liftedAt: null, liftedBy: null }, undefined, { memberId: 'new-holder' }))
    .toBe(true);
  expect(await db.query.suppressions.findFirst({ where: eq(schema.suppressions.id, 'later-unsubscribe') }))
    .toMatchObject({ reason: 'unsubscribe_global', email: null, meta: null });
  expect(JSON.stringify(await db.query.suppressions.findMany())).not.toContain(shared);
}, 60000);

it('counts a feedback block for an erased send at an erased address once in dry run and apply', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const current = 'overlap-owner-current@example.test';
  await seedKeySample(db, deps.hmac);
  await erasedOwner(db, deps.hmac, 'overlap-owner');
  await db.insert(campaignSends).values(ownedSend('overlap-send', current, 'overlap-owner'));
  await db.insert(schema.suppressions).values(feedbackBlock('overlap-bounce', 'overlap-send', current, deps.hmac, true));

  const backfill = backfillDeps(db, deps.hmac, DELIVERY_NOW);
  expect(await backfillAllChunks(backfill, false, tenantId)).toMatchObject({ suppressionsToScrub: 1 });
  expect(await backfillAllChunks(backfill, true, tenantId)).toMatchObject({ suppressionsToScrub: 1, written: 1 });
  expect(await db.query.suppressions.findFirst({ where: eq(schema.suppressions.id, 'overlap-bounce') })).toMatchObject({ email: null, meta: null });
}, 60000);

it('audits a delivery page that only scrubs a feedback block as a suppression change', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  await seedKeySample(db, deps.hmac);
  await erasedOwner(db, deps.hmac, 'quiet-owner');
  await db.insert(campaignSends).values(ownedSend('quiet-send', 'quiet-former@example.test', 'quiet-owner'));
  await db.insert(schema.suppressions).values(feedbackBlock('quiet-bounce', 'quiet-send', 'quiet-former@example.test', deps.hmac));

  expect(await backfillAllChunks(backfillDeps(db, deps.hmac, DELIVERY_NOW), true, tenantId)).toMatchObject({ eventsToScrub: 0, suppressionsToScrub: 1 });
  const details = (await db.query.platformAuditEvents.findMany()).flatMap(({ detail }) => detail?.includes('page=true') === true ? [detail] : []);
  expect(details).toEqual([expect.stringMatching(/phase=events-marketing page=true events=0 suppressions=1$/)]);
}, 60000);

it('scrubs a contact-owned campaign send at an erased address while a contact-owned outbox row stays shielded', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const shared = 'contact-owned@example.test';
  await seedKeySample(db, deps.hmac);
  await db.insert(marketingContacts).values({ id: 'live-contact', tenantId, email: shared, emailHmac: deps.hmac.compute(tenantId, shared),
    createdAt: SENT_AT, updatedAt: SENT_AT });
  await db.insert(members).values({ id: 'erased-at-address', tenantId, userId: 'deleted:erased-at-address',
    email: 'deleted-erased-at-address@anonymized.invalid', deletedAt: ERASED_AT, createdAt: SENT_AT });
  await db.insert(schema.suppressions).values({ id: 'address-erasure', tenantId, emailHmac: deps.hmac.compute(tenantId, shared),
    reason: 'erasure', sourceRef: 'erased-at-address', createdAt: ERASED_AT });
  await db.insert(campaignSends).values({ id: 'contact-send', tenantId, email: shared, sesMessageId: 'contact-send-ses', source: 'api', subject: 'News',
    status: 'sent', createdAt: SENT_AT, ownerContactId: 'live-contact', ownerRecordedAt: SENT_AT });
  await db.insert(schema.emailOutbox).values(verifyOutbox('contact-outbox', shared, { ownerContactId: 'live-contact', ownerRecordedAt: SENT_AT }));
  await db.insert(emailEvents).values([deliveryEvent('contact-send', 'marketing', shared), deliveryEvent('contact-outbox', 'transactional', shared)]);

  expect(await backfillAllChunks(backfillDeps(db, deps.hmac, DELIVERY_NOW), true, tenantId)).toMatchObject({ eventsToScrub: 1 });
  const meta = async (refId: string) => (await db.query.emailEvents.findFirst({ where: eq(emailEvents.refId, refId) }))?.meta;
  expect(JSON.stringify(await meta('contact-send'))).not.toContain(shared);
  expect(await meta('contact-outbox')).toEqual(deliveredTo(shared));
}, 60000);
