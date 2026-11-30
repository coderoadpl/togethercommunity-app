import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterEach, expect, it } from 'vitest';

import { runErasureBackfillChunk, type BackfillPageMode } from '#core/server/index.js';
import { operatorCtx } from '#core/server/testing/operator-tenant-fakes.js';

import { createEmailHmac } from '../crypto/email-hmac.js';
import { createErasedAddressBackfillRepository } from './backfill-erased-addresses.js';
import { backfillAllChunks, backfillChunk, backfillDeps } from './backfill-erased-addresses-test-fixture.js';
import { createDeliveryFixture, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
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
  const write: BackfillPageMode = { apply: true, audit: (changed) => ({ id: crypto.randomUUID(), action: 'erasure-backfill',
    actorUserId: 'operator-secret', actorEmail: 'operator@example.test', environment: 'test', status: 'succeeded',
    detail: `events=${String(changed)}`, durationMs: 0, createdAt: DELIVERY_NOW }) };
  const first = await repository.scrubEventPage(tenantId, 'marketing', refs, null, { apply: false });
  expect(first).toEqual({ changed: 500, next: { refId: 'ref-b', eventId: 'event-499' } });
  const failure = new Error('Audit unavailable');
  await expect(repository.scrubEventPage(tenantId, 'marketing', refs, first.next, {
    apply: true, audit: () => { throw failure; },
  })).rejects.toBe(failure);
  expect(await repository.scrubEventPage(tenantId, 'marketing', refs, first.next, write)).toEqual({ changed: 1, next: null });
  expect(await repository.scrubEventPage(tenantId, 'marketing', refs, first.next, write)).toEqual({ changed: 0, next: null });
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

it('does not scrub an event if its contact gained a live member after the candidate snapshot', async () => {
  fixture = await createDeliveryFixture();
  const { db, deps } = fixture;
  const email = 'former@example.test';
  const emailHmac = deps.hmac.compute(tenantId, email);
  const meta = { rawProviderPayload: { delivery: { recipients: [email] } } };
  await db.insert(members).values({ id: 'live-member', tenantId, userId: 'live-user', email: 'live@example.test', createdAt: DELIVERY_NOW });
  await db.insert(erasedMemberImports).values({ tenantId, memberId: 'erased-member', emailHmac, erasedAt: DELIVERY_NOW });
  await db.insert(marketingContacts).values({ id: 'late-link', tenantId, email, emailHmac, createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
  await db.insert(campaignSends).values({ id: 'late-linked-send', tenantId, contactId: 'late-link', email, source: 'api', subject: 'News', status: 'sent', createdAt: DELIVERY_NOW });
  await db.insert(emailEvents).values({ id: 'late-linked-event', tenantId, mailKind: 'marketing', refId: 'late-linked-send', type: 'delivered', meta,
    occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW });
  const backfill = backfillDeps(db, deps.hmac, DELIVERY_NOW);
  const scrubPage = backfill.repository.scrubEventPage;
  backfill.repository.scrubEventPage = async (...args) => {
    expect(args[2]).toEqual(['late-linked-send']);
    await db.update(marketingContacts).set({ memberId: 'live-member' }).where(eq(marketingContacts.id, 'late-link'));
    return scrubPage(...args);
  };
  expect(await backfillAllChunks(backfill, true, tenantId)).toMatchObject({ eventsToScrub: 0 });
  expect(await db.query.emailEvents.findFirst({ where: eq(emailEvents.id, 'late-linked-event') })).toMatchObject({ meta });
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
    const { cursor } = await backfillChunk(backfill, apply, tenantId);
    if (cursor === null) throw new Error('Expected continuation');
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
