import { orderedEmailTransports } from '#core/server/testing/email-transport-fake.js';
import { and, eq, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { DELETED_MEMBER_DISPLAY, capabilitiesForApiKey, emailEventSchema, memberTombstone, ok, type TenantApiKey } from '#core/domain/index.js';
import { marketingSnsJsonValue, parseMarketingSesEvents, storedSnsEnvelopeSchema, type VerifiedSesEvent } from '#core/domain/marketing-sns-inbox.js';
import { readStoredMarketingSesEvents } from '#core/domain/marketing-sns-erasure.js';
import { processMarketingSnsInbox, recordVerifiedMarketingSnsEnvelope, retryMarketingSnsInbox } from '#core/server/usecases/marketing-sns-inbox.js';
import { updateMarketingContact } from '#core/server/usecases/marketing-contacts.js';
import { applyVerifiedSesEvent, liftMarketingSuppression } from '#core/server/usecases/marketing-email.js';
import { sendM2mTransactionalMessage } from '#core/server/usecases/m2m-transactional-email.js';
import { createMarketingSignupForm, submitMarketingSignupForm } from '#core/server/usecases/marketing-signup-forms.js';

import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createSignedSnsNotification } from '../crypto/sns-test-fixture.js';
import { createContentHash } from '../crypto/content-hash.js';
import { createEmailHmac } from '../crypto/email-hmac.js';
import { repairErasedEmailEvents, lockEmailEventErasure, scrubMemberEmailEvents } from './email-event-erasure.js';
import { createLockWaitWatch, SESSION_DEFAULTS } from './lock-wait-test-helpers.js';
import { createMarketingDeliveryRepos, createMarketingDeliveryTransaction } from './marketing-delivery-transactions.js';
import { createMemberErasureRepository } from './repositories.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { createEmailEventRepository } from './email-events.js';
import { createEmailSendRepository } from './email-sends.js';
import { createAutomationIdempotencyRepository, createCampaignSendRepository, createConsentDefinitionRepository, createMarketingConsentRepository, createSuppressionRepository } from './marketing-repositories.js';
import { createMarketingImportTransaction, createMarketingImportTransactionRepos } from './marketing-contact-transactions.js';
import { directoryCtx, directoryValue } from './marketing-contact-test-fixture.js';
import { createMarketingSignupFormRepository, createMarketingSignupTransaction } from './marketing-signup-forms.js';
import { deliveryCtx, deliveryWebhookCtx } from './marketing-delivery-test-fixture.js';
import * as dbSchema from './schema.js';
import { campaignSends, emailEvents, emailOutbox, erasedMemberImports, marketingContacts, marketingDirectoryEvents, marketingOutbox, marketingSnsInbox, members, suppressions, tenants, tenantSesSettings, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const secretCrypto = createSecretCrypto(Buffer.alloc(32, 1).toString('base64'));
const now = '2026-11-01T12:00:00.000Z';
const address = 'private@example.test';
const hmac = createEmailHmac(Buffer.alloc(32, 7).toString('base64'));
let database: Awaited<ReturnType<typeof createTestDatabase>>;
const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);
const types = ['delivered', 'bounced', 'complained', 'opened', 'clicked', 'failed', 'uncertain'] as const;
const meta = {
  classification: 'hard', error: 'Private Person <private@example.test>',
  linkUrl: 'https://example.test/news?email=private%40example.test#person',
  rawProviderPayload: { mail: { messageId: 'provider-id', destination: ['PRIVATE%40EXAMPLE.TEST'], commonHeaders: { to: ['Private Person'] } },
    bounce: { bounceType: 'Permanent', bounceSubType: 'General', bouncedRecipients: [{ emailAddress: 'PRIVATE%40EXAMPLE.TEST' }] },
    complaint: { complaintFeedbackType: 'abuse', complainedRecipients: [{ emailAddress: 'PRIVATE%40EXAMPLE.TEST' }] },
    click: { ipAddress: '192.0.2.1', userAgent: 'Private client', link: 'https://example.test/?private%40example.test' } },
};

beforeAll(async () => {
  database = await createTestDatabase('together_event_erasure', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres');
}, 60000);
afterAll(async () => { await database?.close(); });

const seed = async (tenantId: string) => {
  const db = database.db;
  await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Example', createdAt: now });
  await db.insert(user).values({ id: `${tenantId}-user`, email: `${tenantId}@example.test`, name: 'Private Person' });
  await db.insert(members).values({ id: `${tenantId}-member`, tenantId, userId: `${tenantId}-user`, email: address, createdAt: now });
  await db.insert(tenantSesSettings).values({ tenantId, fromAddress: 'sender@example.test', fromName: 'Example', identity: 'example.test', webhookToken: `${tenantId}-webhook-token-123456`, snsTopicArn: 'topic', trackingEnabled: true });
  await db.insert(campaignSends).values({ id: `${tenantId}-send`, tenantId, memberId: `${tenantId}-member`, source: 'api', email: address, subject: 'News', status: 'sent', sesMessageId: `${tenantId}-marketing`, sentAt: now, createdAt: now });
  await db.insert(emailOutbox).values({ id: `${tenantId}-outbox`, tenantId, kind: 'verify-email', to: address, payload: { kind: 'verify-email', language: 'en', actionUrl: 'https://example.test/verify' }, status: 'sent', sesMessageId: `${tenantId}-transactional`, nextAttemptAt: now, createdAt: now });
  for (const mailKind of ['marketing', 'transactional'] as const) {
    for (const type of types) await db.insert(emailEvents).values(emailEventSchema.parse({
      id: `${tenantId}-${mailKind}-${type}`, tenantId, mailKind, refId: `${tenantId}-${mailKind === 'marketing' ? 'send' : 'outbox'}`,
      type, meta, occurredAt: now, createdAt: now,
    }));
  }
};
const erase = (tenantId: string) => {
  const memberId = `${tenantId}-member`;
  const tombstone = memberTombstone(memberId);
  return createMemberErasureRepository(database.db, hmac).pseudonymize(tenantId, {
    memberId, deletedAt: now, tombstoneEmail: tombstone.email, severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
  });
};
const rows = (tenantId: string) => database.db.select().from(emailEvents).where(eq(emailEvents.tenantId, tenantId));
const assertScrubbed = (events: Array<typeof emailEvents.$inferSelect>) => {
  expect(events.length).toBeGreaterThan(0);
  const serialized = JSON.stringify(events.map((event) => event.meta));
  for (const value of ['private', 'PRIVATE', 'Private', '192.0.2.1', 'userAgent', 'commonHeaders', 'emailAddress', '?', '#']) expect(serialized).not.toContain(value);
  for (const row of events) expect(emailEventSchema.safeParse({ ...row, occurredAt: new Date(row.occurredAt).toISOString(), createdAt: new Date(row.createdAt).toISOString() }).success).toBe(true);
};
const feedback = (tenantId: string, mailKind: 'marketing' | 'transactional', kind: VerifiedSesEvent['kind']): VerifiedSesEvent => {
  const base = { topicArn: 'topic', messageId: `${tenantId}-${mailKind}`, occurredAt: now, raw: meta.rawProviderPayload, recipient: address };
  if (kind === 'bounce') return { ...base, kind, bounceType: 'Permanent', bounceSubType: 'General', status: '5.1.1', diagnosticCode: null, action: null };
  if (kind === 'click') return { ...base, kind, linkUrl: meta.linkUrl };
  return { ...base, kind };
};
const apply = (tenantId: string, event: VerifiedSesEvent) => createMarketingDeliveryTransaction(database.db, secretCrypto).run(tenantId, (repos) =>
  applyVerifiedSesEvent(deliveryWebhookCtx(tenantId), event, { ...repos, hmac, ids: { nextId: () => crypto.randomUUID() }, clock: { nowIso: () => now } }));

it('scrubs linked provider payloads without a literal address and preserves another tenant', async () => {
  await seed('erased');
  await seed('untouched');
  expect(await erase('erased')).not.toBeNull();
  assertScrubbed(await rows('erased'));
  expect(JSON.stringify(await rows('untouched'))).toContain('Private Person');
  const bounce = (await rows('erased')).find((row) => row.type === 'bounced');
  expect(bounce?.meta).toMatchObject({ classification: 'hard', rawProviderPayload: { bounce: { bounceType: 'Permanent', bounceSubType: 'General' } } });
});

it.each(SESSION_DEFAULTS)('repairs the events of a member erased while the repair waited, with %s as the session default', async (sessionDefault) => {
  const tenantId = `repair-${sessionDefault.replace(' ', '-')}`;
  await seed(tenantId);
  const repaired = await takeAfterHolderCommits({
    databaseUrl: database.url,
    sessionDefault,
    hold: async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      await tx.update(members).set({ deletedAt: now }).where(eq(members.id, `${tenantId}-member`));
    },
    take: (db) => repairErasedEmailEvents(db, tenantId, hmac, false),
  });
  expect(repaired.matched).toEqual(Object.fromEntries(types.map((type) => [type, 1])));
});

it('scrubs events with more marked send IDs than PostgreSQL bind parameters', async () => {
  const tenantId = 'large-scrub';
  const sendId = `${tenantId}-send`;
  const { db } = database;
  await seed(tenantId);
  await db.update(campaignSends).set({ memberId: null, email: 'other@example.test' }).where(eq(campaignSends.id, sendId));
  const markedCampaignSends = Array.from({ length: 70_000 }, (_, index) => ({ id: `send-${index}`, sesMessageId: `provider-${index}` }));
  markedCampaignSends.push({ id: sendId, sesMessageId: `${tenantId}-marketing` });

  await db.transaction((tx) => scrubMemberEmailEvents(tx, tenantId, {
    memberId: `${tenantId}-member`, email: address, emailHmac: hmac.compute(tenantId, address), markedCampaignSends,
  }, hmac));

  assertScrubbed(await rows(tenantId));
});

it('keeps late feedback scrubbed for both transports and never writes new personal suppressions', async () => {
  await seed('late');
  await erase('late');
  const count = (await rows('late')).length;
  for (const mailKind of ['marketing', 'transactional'] as const) {
    for (const kind of ['delivery', 'bounce', 'complaint', 'open', 'click'] as const) {
      const result = await apply('late', feedback('late', mailKind, kind));
      expect(result).toEqual({ ok: true, value: { kind: mailKind === 'transactional' && (kind === 'open' || kind === 'click') ? 'awaiting_correlation' : 'applied' } });
    }
  }
  const events = await rows('late');
  expect(events).toHaveLength(count + 10);
  assertScrubbed(events);
  const emailHmac = hmac.compute('late', address);
  const blocks = await database.db.select().from(suppressions).where(eq(suppressions.tenantId, 'late'));
  expect(blocks).toHaveLength(2);
  expect(blocks).toEqual(expect.arrayContaining([
    expect.objectContaining({ reason: 'erasure', email: null, meta: null, emailHmac, liftedBy: 'system:erasure' }),
    expect.objectContaining({ reason: 'complaint', email: null, meta: null, emailHmac, liftedAt: null }),
  ]));
});

it.each(['marketing', 'transactional'] as const)('stores only an address HMAC for late %s complaints after an address change', async (mailKind) => {
  const tenantId = `late-changed-${mailKind}`;
  const memberId = `${tenantId}-member`;
  await seed(tenantId);
  await database.db.update(members).set({ email: 'new@example.test' }).where(eq(members.id, memberId));
  await database.db.update(campaignSends).set({ memberId: null, ownerMemberId: memberId, ownerRecordedAt: now }).where(eq(campaignSends.tenantId, tenantId));
  await database.db.update(emailOutbox).set({ ownerMemberId: memberId, ownerRecordedAt: now }).where(eq(emailOutbox.tenantId, tenantId));
  await erase(tenantId);
  const existing = new Set((await rows(tenantId)).map((row) => row.id));
  const deps = inboxDeps();
  expect(await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), receipt(tenantId, mailKind, 'complaint', { includeComplaintRecipient: false }), deps))
    .toMatchObject({ ok: true, value: { status: 'pending' } });
  await assertInboxScrubbed(tenantId);
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(tenantId), worker, deps)).toEqual(ok({ processed: 1, retried: 0 }));
  assertScrubbed((await rows(tenantId)).filter((row) => !existing.has(row.id)));
  const repository = createSuppressionRepository(database.db);
  const emailHmac = hmac.compute(tenantId, address);
  expect(await repository.isSuppressed(tenantId, emailHmac)).toBe(true);
  expect(await repository.list(tenantId, { emailHmac, limit: 10 })).toMatchObject({ suppressions: [{ reason: 'complaint', email: null, meta: null }] });
});

it('scrubs feedback for an address tombstone without proof of a send-time recipient', async () => {
  await seed('tombstone');
  await database.db.update(campaignSends).set({ memberId: null }).where(eq(campaignSends.tenantId, 'tombstone'));
  await database.db.insert(suppressions).values({
    id: 'address-tombstone', tenantId: 'tombstone', email: null,
    emailHmac: hmac.compute('tombstone', address), reason: 'erasure', createdAt: now,
  });
  const existing = new Set((await rows('tombstone')).map((row) => row.id));
  for (const mailKind of ['marketing', 'transactional'] as const) {
    expect(await apply('tombstone', feedback('tombstone', mailKind, 'complaint')))
      .toEqual({ ok: true, value: { kind: 'applied' } });
  }
  assertScrubbed((await rows('tombstone')).filter((row) => !existing.has(row.id)));
  const preview = await repairErasedEmailEvents(database.db, 'tombstone', hmac, false);
  expect(preview.changed).toEqual(Object.fromEntries(types.map((type) => [type, 2])));
});

it.each([
  { mailKind: 'marketing', recipient: 'explicit' },
  { mailKind: 'marketing', recipient: 'destination' },
  { mailKind: 'marketing', recipient: 'ambiguous' },
  { mailKind: 'transactional', recipient: 'destination' },
] as const)('applies $mailKind feedback directly to the live send without storing an erased $recipient block address in plaintext', async ({ mailKind, recipient }) => {
  const tenantId = `live-feedback-${mailKind}-${recipient}`;
  const emailHmac = hmac.compute(tenantId, address);
  const sendId = `${tenantId}-${mailKind === 'marketing' ? 'send' : 'outbox'}`;
  await seed(tenantId);
  if (mailKind === 'transactional') {
    await database.db.update(emailOutbox).set({ ownerRecordedAt: now, ownerMemberId: `${tenantId}-member` }).where(eq(emailOutbox.id, sendId));
  }
  await database.db.insert(suppressions).values({
    id: `${tenantId}-erasure`, tenantId, email: null, emailHmac, reason: 'erasure', createdAt: now, liftedAt: now,
  });
  const destinations = recipient === 'destination' ? [address] : [address, 'other@example.test'];
  const raw = { mail: { messageId: `${tenantId}-${mailKind}`, destination: destinations, commonHeaders: { to: ['Private Person'] } },
    ...(mailKind === 'marketing' ? { eventType: 'Complaint', complaint: { timestamp: now,
      complainedRecipients: recipient === 'explicit' ? [{ emailAddress: address }] : [{}],
    } } : { eventType: 'Bounce', bounce: { timestamp: now, bounceType: 'Permanent', bouncedRecipients: [{}] } }),
  };
  const [event] = parseMarketingSesEvents(raw, 'topic');
  if (event === undefined) throw new Error('Missing verified feedback event');
  const existing = new Set((await rows(tenantId)).map((row) => row.id));
  expect(await apply(tenantId, event)).toEqual(ok({ kind: 'applied' }));
  const detail = await createEmailSendRepository(database.db, hmac).findById(tenantId, mailKind, sendId);
  if (mailKind === 'marketing') expect(detail).toMatchObject({ subject: 'News', recipient: address });
  expect(detail).not.toBeNull();
  expect(detail?.subjectRedacted).not.toBe(true);
  const feedbackType = mailKind === 'marketing' ? 'complained' : 'bounced';
  expect((await rows(tenantId)).filter((row) => !existing.has(row.id) && row.type === feedbackType)).toMatchObject([
    { refId: sendId, meta: { rawProviderPayload: raw } },
  ]);
  const repository = createSuppressionRepository(database.db);
  if (recipient === 'ambiguous') {
    expect(await repository.list(tenantId, { limit: 10 })).toMatchObject({ suppressions: [{ id: `${tenantId}-erasure` }] });
  } else {
    expect(await repository.findActive(tenantId, emailHmac)).toMatchObject({
      reason: mailKind === 'marketing' ? 'complaint' : 'hard_bounce', email: null, meta: null, sourceRef: sendId,
    });
  }
});

it('recognizes a deleted transactional recipient independent of address casing', async () => {
  await seed('deleted-marker');
  await database.db.update(members).set({ deletedAt: now, email: ' PRIVATE@EXAMPLE.TEST ' })
    .where(eq(members.id, 'deleted-marker-member'));
  const existing = new Set((await rows('deleted-marker')).map((row) => row.id));
  expect(await apply('deleted-marker', feedback('deleted-marker', 'transactional', 'delivery')))
    .toEqual({ ok: true, value: { kind: 'applied' } });
  assertScrubbed((await rows('deleted-marker')).filter((row) => !existing.has(row.id)));
});

it('repairs historical metadata by retained HMACs, defaults to no writes and is idempotent and tenant scoped', async () => {
  await seed('history');
  await erase('history');
  await database.db.update(emailEvents).set({ meta }).where(eq(emailEvents.tenantId, 'history'));
  const before = await rows('history');
  const preview = await repairErasedEmailEvents(database.db, 'history', hmac, false);
  expect(preview.matched).toEqual(Object.fromEntries(types.map((type) => [type, 2])));
  expect(preview.changed).toEqual(preview.matched);
  expect(await rows('history')).toEqual(before);
  expect(await repairErasedEmailEvents(database.db, 'history', hmac, true)).toEqual(preview);
  assertScrubbed(await rows('history'));
  expect((await repairErasedEmailEvents(database.db, 'history', hmac, true)).changed).toEqual({});
  expect(JSON.stringify(await rows('untouched'))).toContain('Private Person');
});

it('serializes a concurrent erasure with feedback, including a pre-existing hard bounce suppression', async () => {
  await seed('race');
  await database.db.insert(suppressions).values({ id: 'race-bounce', tenantId: 'race', email: address, emailHmac: hmac.compute('race', address), reason: 'hard_bounce', createdAt: now });
  let unlock: (() => void) | undefined;
  let locked: (() => void) | undefined;
  const held = new Promise<void>((resolve) => { locked = resolve; });
  const release = new Promise<void>((resolve) => { unlock = resolve; });
  const gate = database.db.transaction(async (tx) => {
    await lockEmailEventErasure(tx, 'race');
    locked?.();
    await release;
  });
  await held;
  const erasure = erase('race');
  const receipt = apply('race', feedback('race', 'transactional', 'complaint'));
  unlock?.();
  const [, , complaint] = await Promise.all([gate, erasure, receipt]);
  expect(complaint).toEqual(ok({ kind: 'applied' }));
  const activeBlocks = () => database.db.select().from(suppressions)
    .where(and(eq(suppressions.tenantId, 'race'), isNull(suppressions.liftedAt)));
  const complaintBlock = [{ id: 'race-bounce', reason: 'complaint', email: null, meta: null, emailHmac: hmac.compute('race', address), liftedAt: null }];
  expect(await activeBlocks()).toMatchObject(complaintBlock);
  assertScrubbed(await rows('race'));
  const late = await apply('race', feedback('race', 'transactional', 'bounce'));
  expect(late).toEqual(ok({ kind: 'applied' }));
  assertScrubbed(await rows('race'));
  expect(await activeBlocks()).toMatchObject(complaintBlock);
});

it.each(['member', 'address'] as const)('follows the contact %s linkage before and after erasure', async (linkage) => {
  const tenantId = `contact-${linkage}`;
  await seed(tenantId);
  await database.db.insert(marketingContacts).values({
    id: `${tenantId}-contact`, tenantId, email: address, emailHmac: hmac.compute(tenantId, address),
    memberId: linkage === 'member' ? `${tenantId}-member` : null, createdAt: now, updatedAt: now,
  });
  await database.db.update(campaignSends).set({
    memberId: null, contactId: `${tenantId}-contact`, email: 'previous@example.test',
  }).where(eq(campaignSends.id, `${tenantId}-send`));
  await erase(tenantId);
  assertScrubbed(await rows(tenantId));
  expect(await apply(tenantId, { ...feedback(tenantId, 'marketing', 'delivery'), recipient: 'previous@example.test' }))
    .toEqual({ ok: true, value: { kind: 'applied' } });
  assertScrubbed(await rows(tenantId));
  await database.db.update(emailEvents).set({ meta }).where(eq(emailEvents.tenantId, tenantId));
  expect((await repairErasedEmailEvents(database.db, tenantId, hmac, true)).matched.delivered).toBe(3);
  assertScrubbed(await rows(tenantId));
});

it('scrubs send linkage even when its email differs from the erased member address', async () => {
  await seed('changed-address');
  await database.db.update(campaignSends).set({ email: 'previous@example.test' }).where(eq(campaignSends.id, 'changed-address-send'));
  await erase('changed-address');
  const event = { ...feedback('changed-address', 'marketing', 'delivery'), recipient: 'previous@example.test' };
  expect(await apply('changed-address', event)).toEqual({ ok: true, value: { kind: 'applied' } });
  assertScrubbed(await rows('changed-address'));
});

const inboxDeps = () => ({
  ...createMarketingDeliveryRepos(database.db, secretCrypto), hash: createContentHash(), delivery: createMarketingDeliveryTransaction(database.db, secretCrypto),
  hmac, ids: { nextId: () => crypto.randomUUID() }, clock: { nowIso: () => now },
  credentials: { resolve: async () => ok({ accessKeyId: 'test', secretAccessKey: 'test', region: 'eu-central-1' }) },
  sns: { verify: async () => { throw new Error('Already verified'); }, confirmSubscription: async () => ok(undefined) },
});
const receipt = (
  tenantId: string,
  mailKind: 'marketing' | 'transactional',
  kind: Exclude<VerifiedSesEvent['kind'], 'send'>,
  { permanentBounce = false, includeComplaintRecipient = true }: { permanentBounce?: boolean; includeComplaintRecipient?: boolean } = {},
) => {
  const eventType = { delivery: 'Delivery', bounce: 'Bounce', complaint: 'Complaint', open: 'Open', click: 'Click' }[kind];
  const message = JSON.stringify({ eventType,
    mail: { messageId: `${tenantId}-${mailKind}`, destination: [address], commonHeaders: { to: ['Private Person'] },
      ...(mailKind === 'marketing' ? { tags: { 'together-send-id': [`${tenantId}-send`] } } : {}) },
    delivery: { timestamp: now, recipients: [address] },
    bounce: { timestamp: now, bounceType: permanentBounce ? 'Permanent' : 'Transient', bounceSubType: 'General',
      bouncedRecipients: [{ emailAddress: address, status: permanentBounce ? '5.1.1' : '5.4.4', diagnosticCode: 'Private Person' }] },
    complaint: { timestamp: now, complaintFeedbackType: 'abuse', complainedRecipients: includeComplaintRecipient ? [{ emailAddress: address }] : [{}] },
    open: { timestamp: now, ipAddress: '192.0.2.1', userAgent: 'Private client' },
    click: { timestamp: now, ipAddress: '192.0.2.1', userAgent: 'Private client', link: meta.linkUrl },
  });
  const rawBody = JSON.stringify({ Message: message, Subject: 'Private Person' });
  return { rawBody, bodySha256: `${tenantId}-${mailKind}-${kind}`,
    envelope: { type: 'Notification' as const, messageId: `${mailKind}-${kind}`, topicArn: 'topic', timestamp: now, message, subscribeUrl: null } };
};
const inboxRows = (tenantId: string) => database.db.select().from(marketingSnsInbox).where(eq(marketingSnsInbox.tenantId, tenantId));
const assertInboxScrubbed = async (tenantId: string) => {
  const receipts = await inboxRows(tenantId);
  expect(receipts.length).toBeGreaterThan(0);
  const serialized = JSON.stringify(receipts.map((row) => row.rawBody));
  for (const value of ['private', 'PRIVATE', 'Private', '192.0.2.1', 'userAgent', 'commonHeaders', 'emailAddress', '?', '#']) expect(serialized).not.toContain(value);
};
const worker = { workerId: 'worker', deadlineAt: '2026-11-01T12:01:00.000Z', maxEvents: 20 };

it.each([
  { match: 'message', confirmedOwner: false },
  { match: 'tag', confirmedOwner: false },
  { match: 'message', confirmedOwner: true },
] as const)('scrubs erased-contact $match feedback and writes a key-only complaint block with confirmed owner=$confirmedOwner', async ({ match, confirmedOwner }) => {
  const tenantId = `contact-proof-${match}-${String(confirmedOwner)}`;
  const memberId = `${tenantId}-member`;
  const contactId = `${tenantId}-contact`;
  const sendId = `${tenantId}-send`;
  const messageId = `${tenantId}-marketing`;
  const emailHmac = hmac.compute(tenantId, address);
  const newAddress = 'new@example.test';
  const { db } = database;
  await seed(tenantId);
  await db.update(members).set({ email: newAddress }).where(eq(members.id, memberId));
  await db.insert(marketingContacts).values({ id: contactId, tenantId, memberId, email: address, emailHmac, createdAt: now, updatedAt: now });
  await db.update(campaignSends).set({ memberId: null, sesMessageId: match === 'tag' ? null : messageId }).where(eq(campaignSends.id, sendId));
  expect(await erase(tenantId)).not.toBeNull();
  expect(await db.query.marketingContacts.findFirst({ where: eq(marketingContacts.id, contactId) })).toMatchObject({ source: 'erasure', emailHmac });
  expect(await db.query.erasedMemberImports.findMany({ where: eq(erasedMemberImports.tenantId, tenantId) })).toMatchObject([
    { emailHmac: hmac.compute(tenantId, newAddress) },
  ]);
  expect(await db.query.campaignSends.findFirst({ where: eq(campaignSends.id, sendId) })).toMatchObject({
    memberId: null, contactId: null, ownerMemberId: null, ownerContactId: null, consentRowId: null, redactedAt: null,
  });
  const repository = createSuppressionRepository(db);
  expect((await repository.list(tenantId, { emailHmac, limit: 10 })).suppressions).toEqual([]);
  if (confirmedOwner) {
    const id = `${tenantId}-successor`;
    await db.insert(members).values({ id, tenantId, userId: id, email: address, createdAt: now });
    await db.update(campaignSends).set({ ownerMemberId: id, ownerRecordedAt: now }).where(eq(campaignSends.id, sendId));
  }
  const deps = inboxDeps();
  expect(await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), receipt(tenantId, 'marketing', 'complaint'), deps))
    .toMatchObject({ ok: true, value: { status: 'pending' } });
  await assertInboxScrubbed(tenantId);
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(tenantId), worker, deps)).toEqual(ok({ processed: 1, retried: 0 }));
  expect(await repository.list(tenantId, { emailHmac, limit: 10 })).toMatchObject({ suppressions: [{
    reason: 'complaint', email: null, sourceRef: sendId, meta: null,
  }] });
});

it.each([
  { tenantId: 'staff-source-only', email: address, source: 'erasure', erased: false },
  { tenantId: 'legacy-contact-tombstone', email: memberTombstone('legacy-contact-member').email, source: 'staff', erased: true },
])('looks for a legacy tombstone rather than trusting the contact source ($tenantId)', async ({ tenantId, email, source, erased }) => {
  await seed(tenantId);
  const emailHmac = hmac.compute(tenantId, address);
  await database.db.insert(marketingContacts).values({ id: `${tenantId}-contact`, tenantId, email, emailHmac, source, createdAt: now, updatedAt: now });
  expect(await createSuppressionRepository(database.db).isErased(tenantId, { email: address, emailHmac })).toBe(erased);
});

it('scrubs the old address from a live send complaint after staff edits an erased contact source', async () => {
  const tenantId = 'live-send-erased-contact';
  const memberId = `${tenantId}-member`;
  const successorId = `${tenantId}-successor`;
  const contactId = `${tenantId}-contact`;
  const sendId = `${tenantId}-live-send`;
  const messageId = `${tenantId}-live`;
  const emailHmac = hmac.compute(tenantId, address);
  const { db } = database;
  await seed(tenantId);
  await db.update(members).set({ email: 'new@example.test' }).where(eq(members.id, memberId));
  await db.insert(marketingContacts).values({ id: contactId, tenantId, memberId, email: address, emailHmac, createdAt: now, updatedAt: now });
  await erase(tenantId);
  await db.update(marketingContacts).set({ email: address }).where(eq(marketingContacts.id, contactId));
  const deps = inboxDeps();
  const infrastructure = { hmac, clock: deps.clock, ids: deps.ids, contentHash: deps.hash };
  expect(await updateMarketingContact(directoryCtx(tenantId), { contactId, source: 'staff' }, {
    ...infrastructure, ...createMarketingImportTransactionRepos(db, infrastructure), transaction: createMarketingImportTransaction(db, infrastructure),
  })).toMatchObject(ok({ contact: { source: 'staff' } }));
  await db.insert(members).values({ id: successorId, tenantId, userId: successorId, email: address, createdAt: now });
  await db.insert(campaignSends).values({ id: sendId, tenantId, ownerMemberId: successorId, ownerRecordedAt: now,
    memberId: successorId, source: 'api', email: address, subject: 'Live subject', status: 'sent', sesMessageId: messageId, sentAt: now, createdAt: now,
  });
  const { envelope } = receipt(tenantId, 'marketing', 'complaint');
  const message = JSON.stringify({ eventType: 'Complaint', mail: { messageId, destination: [address], commonHeaders: { to: ['Private Person'] } },
    complaint: { timestamp: now, complaintFeedbackType: 'abuse', complainedRecipients: [{ emailAddress: address }] },
  });
  const repository = createSuppressionRepository(db);
  expect(await repository.findActive(tenantId, emailHmac)).toBeNull();
  expect(await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), { envelope: { ...envelope, message } }, deps)).toMatchObject({ ok: true, value: { status: 'pending' } });
  await assertInboxScrubbed(tenantId);
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(tenantId), worker, deps)).toEqual(ok({ processed: 1, retried: 0 }));
  await assertInboxScrubbed(tenantId);
  expect(await createEmailSendRepository(db, hmac).findById(tenantId, 'marketing', sendId))
    .toMatchObject({ subject: 'Live subject', recipient: address });
  const events = (await rows(tenantId)).filter((row) => row.refId === sendId && row.type === 'complained');
  expect(events.map((event) => event.meta)).toEqual([{ rawProviderPayload: {
    eventType: 'Complaint', mail: { messageId }, complaint: { timestamp: now, complaintFeedbackType: 'abuse' },
  } }]);
  expect(await repository.findActive(tenantId, emailHmac)).toMatchObject({ emailHmac, reason: 'complaint', email: null, meta: null, sourceRef: sendId });
});

it('scrubs a contact-only send delivery event and receipt using the erased member consent', async () => {
  const tenantId = 'consent-delivery';
  const memberId = `${tenantId}-member`;
  const contactId = `${tenantId}-contact`;
  const consentId = `${tenantId}-evidence`;
  const definitionId = `${tenantId}-definition`;
  const sendId = `${tenantId}-contact-send`;
  const messageId = `${tenantId}-provider`;
  const { db } = database;
  await seed(tenantId);
  await db.insert(marketingContacts).values({ id: contactId, tenantId, email: address, emailHmac: hmac.compute(tenantId, address), createdAt: now, updatedAt: now });
  const documentRef = { mode: 'url' as const, url: 'https://example.test/terms' };
  await createConsentDefinitionRepository(db).create(tenantId,
    { id: definitionId, tenantId, key: 'newsletter', channel: 'email', kind: 'optional_marketing', doubleOptIn: false, documentRef, status: 'active', createdAt: now, updatedAt: now },
    { id: `${definitionId}-v1`, tenantId, definitionId, version: 1, label: 'Newsletter consent', documentVersionRef: documentRef, createdAt: now, createdBy: 'owner' });
  await createMarketingConsentRepository(db).record(tenantId, {
    id: consentId, tenantId, memberId, email: address, definitionId, definitionVersion: 1, wordingSnapshot: 'Newsletter consent',
    documentRefSnapshot: documentRef, status: 'granted', previousId: null, source: 'api', evidence: { collectedAt: now }, occurredAt: now,
  });
  const deps = inboxDeps();
  const ctx = deliveryWebhookCtx(tenantId);
  expect(await deps.sends.claimRecipient(tenantId, {
    id: sendId, tenantId, email: address, subject: 'Contact topic', source: 'broadcast', status: 'sent', createdAt: now, sentAt: now,
    memberId: null, contactId, consentRowId: consentId, campaignId: null, unsubscribeTokenId: null, skipReason: null,
    sesMessageId: messageId, deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null, renderedBodyPurgedAt: null,
  }, [], hmac)).toBe(true);
  const { envelope } = receipt(tenantId, 'marketing', 'delivery');
  const message = JSON.stringify({ eventType: 'Delivery', mail: { messageId, destination: [address], commonHeaders: { to: ['Private Person'] } },
    delivery: { timestamp: now, recipients: [address] },
  });
  expect(await recordVerifiedMarketingSnsEnvelope(ctx, { envelope: { ...envelope, message } }, deps)).toMatchObject({ ok: true, value: { status: 'pending' } });
  expect(await processMarketingSnsInbox(ctx, worker, deps)).toEqual(ok({ processed: 1, retried: 0 }));
  const events = async () => (await rows(tenantId)).filter((row) => row.refId === sendId && row.type === 'delivered');
  expect(JSON.stringify(await events())).toContain(address);
  expect((await inboxRows(tenantId))[0]?.rawBody).toContain(address);
  await db.update(members).set({ email: 'new@example.test' }).where(eq(members.id, memberId));
  const successorId = `${tenantId}-successor`;
  await db.insert(members).values({ id: successorId, tenantId, userId: successorId, email: address, createdAt: now });
  await db.update(marketingContacts).set({ memberId: successorId }).where(eq(marketingContacts.id, contactId));
  await erase(tenantId);
  expect(await db.query.campaignSends.findFirst({ where: eq(campaignSends.id, sendId) })).toMatchObject({
    ownerMemberId: null, ownerContactId: contactId, redactedAt: expect.any(String),
  });
  assertScrubbed(await events());
  await assertInboxScrubbed(tenantId);
  expect((await events()).map((event) => event.meta)).toEqual([{ rawProviderPayload: {
    eventType: 'Delivery', mail: { messageId }, delivery: { timestamp: now },
  } }]);
});

it.each([
  { destinations: [address], status: 'pending', processed: 1 },
  { destinations: [address, 'other@example.test'], status: 'ignored', processed: 0 },
])('blocks only a single verified destination on a permanent bounce with no named recipients ($status)', async ({ destinations, status, processed }) => {
  const tenantId = `bounce-empty-${status}`;
  const emailHmac = hmac.compute(tenantId, address);
  const { db } = database;
  await seed(tenantId);
  await db.insert(suppressions).values({ id: `${tenantId}-erasure`, tenantId, email: null, emailHmac, reason: 'erasure', createdAt: now, liftedAt: now });
  const deps = inboxDeps();
  const ctx = deliveryWebhookCtx(tenantId);
  const { envelope } = receipt(tenantId, 'marketing', 'bounce');
  const message = JSON.stringify({ eventType: 'Bounce', mail: { messageId: `${tenantId}-marketing`, destination: destinations },
    bounce: { timestamp: now, bounceType: 'Permanent', bouncedRecipients: [] },
  });
  expect(await recordVerifiedMarketingSnsEnvelope(ctx, { envelope: { ...envelope, message } }, deps)).toMatchObject({ ok: true, value: { status } });
  await assertInboxScrubbed(tenantId);
  expect(await processMarketingSnsInbox(ctx, worker, deps)).toEqual(ok({ processed, retried: 0 }));
  const repository = createSuppressionRepository(db);
  if (processed === 1) {
    expect(await repository.findActive(tenantId, emailHmac)).toMatchObject({ emailHmac, reason: 'hard_bounce', email: null, meta: null });
  } else {
    expect((await repository.list(tenantId, { limit: 10 })).suppressions).toMatchObject([{ id: `${tenantId}-erasure`, liftedAt: now }]);
  }
});

it.each([
  { name: 'single', destination: [address], createsBlock: true },
  { name: 'multiple', destination: [address, 'other@example.test'], createsBlock: false },
  { name: 'missing', destination: undefined, createsBlock: false },
])('processes a complaint without named recipients and a $name destination after erasure', async ({ name, destination, createsBlock }) => {
  const tenantId = `inbox-destination-${name}`;
  await seed(tenantId);
  await erase(tenantId);
  const deps = inboxDeps();
  const tombstone = memberTombstone(`${tenantId}-member`).email;
  expect(await deps.sends.findById(tenantId, `${tenantId}-send`)).toMatchObject({ email: tombstone });
  const ctx = deliveryWebhookCtx(tenantId);
  const { envelope } = receipt(tenantId, 'marketing', 'complaint');
  const message = JSON.stringify({ eventType: 'Complaint', mail: { messageId: `${tenantId}-marketing`, destination }, complaint: { timestamp: now } });
  expect(await recordVerifiedMarketingSnsEnvelope(ctx, { envelope: { ...envelope, message } }, deps))
    .toMatchObject({ ok: true, value: { status: 'pending' } });
  await assertInboxScrubbed(tenantId);
  expect(await processMarketingSnsInbox(ctx, worker, deps)).toEqual(ok({ processed: 1, retried: 0 }));
  expect(await inboxRows(tenantId)).toMatchObject([{ status: 'processed' }]);
  const emailHmac = hmac.compute(tenantId, address);
  expect(await deps.suppressions.findActive(tenantId, emailHmac)).toMatchObject({
    reason: createsBlock ? 'complaint' : 'erasure', emailHmac, email: null, meta: null,
  });
  expect(await deps.suppressions.findActive(tenantId, hmac.compute(tenantId, tombstone))).toBeNull();
  expect((await rows(tenantId)).filter((event) => event.type === 'suppressed_written')).toHaveLength(createsBlock ? 1 : 0);
  await assertInboxScrubbed(tenantId);
  assertScrubbed(await rows(tenantId));
});

it('keeps the erasure block active when a replacement cannot be inserted', async () => {
  const tenantId = 'erasure-replacement-conflict';
  await seed(tenantId);
  await erase(tenantId);
  const deps = inboxDeps();
  const emailHmac = hmac.compute(tenantId, address);
  const erasure = await deps.suppressions.findActive(tenantId, emailHmac);
  if (erasure === null) throw new Error('Expected an active erasure suppression');

  await expect(deps.suppressions.record(tenantId, { ...erasure, reason: 'complaint' })).rejects.toThrow('Erasure suppression has no active replacement');

  expect(await deps.suppressions.findActive(tenantId, emailHmac)).toEqual(erasure);
});

it('records a complaint when a concurrent staff lift of the erasure block wins', async () => {
  const tenantId = 'staff-lift-erasure';
  await seed(tenantId);
  await erase(tenantId);
  const emailHmac = hmac.compute(tenantId, address);
  const erasure = await inboxDeps().suppressions.findActive(tenantId, emailHmac);
  if (erasure === null) throw new Error('Expected an active erasure suppression');
  const staff = new pg.Client({ connectionString: database.url });
  const feedbackPool = new pg.Pool({ connectionString: database.url });
  const queries: string[] = [];
  let notifyUpdate: (() => void) | undefined;
  const updateStarted = new Promise<void>((resolve) => { notifyUpdate = resolve; });
  const feedbackDb = drizzle(feedbackPool, { schema: dbSchema, logger: { logQuery: (query) => {
    queries.push(query);
    if (query.startsWith('update "suppressions"')) notifyUpdate?.();
  } } });
  await staff.connect();
  try {
    await staff.query('begin');
    const staffRepos = createMarketingDeliveryRepos(drizzle(staff, { schema: dbSchema }), secretCrypto);
    expect(await staffRepos.suppressions.lift(tenantId, { ...erasure, liftedAt: now, liftedBy: 'staff' }))
      .toMatchObject({ id: erasure.id, liftedBy: 'staff' });
    const feedbackRepos = createMarketingDeliveryRepos(feedbackDb, secretCrypto);
    const complaint = feedbackRepos.suppressions.record(tenantId, { ...erasure, id: `${tenantId}-complaint`, reason: 'complaint' });
    await Promise.race([updateStarted, complaint]);
    await staff.query('commit');
    expect(await complaint).toBe(true);
    expect(await feedbackRepos.suppressions.findActive(tenantId, emailHmac))
      .toMatchObject({ reason: 'complaint', liftedAt: null, email: null, meta: null });
    expect(await feedbackRepos.suppressions.findById(tenantId, erasure.id)).toMatchObject({ reason: 'erasure', liftedBy: 'staff' });
    const erasureLift = queries.findIndex((query) => query.startsWith('update "suppressions" set "lifted_at"'));
    const inserts = queries.filter((query) => query.startsWith('insert into "suppressions"'));
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toContain('on conflict do nothing');
    expect(erasureLift).toBeGreaterThanOrEqual(0);
    expect(erasureLift).toBeLessThan(queries.findIndex((query) => query.startsWith('insert into "suppressions"')));
  } finally {
    await staff.end();
    await feedbackPool.end();
  }
});

it('rejects a stale staff lift after the same row is upgraded to a complaint', async () => {
  const tenantId = 'staff-lift-bounce';
  await seed(tenantId);
  const deps = inboxDeps();
  const emailHmac = hmac.compute(tenantId, address);
  const id = `${tenantId}-bounce`;
  await database.db.insert(suppressions).values({ id, tenantId, email: address, emailHmac, reason: 'hard_bounce', createdAt: now });
  const lifted = await liftMarketingSuppression(deliveryCtx(tenantId), { suppressionId: id, actorId: 'staff' }, {
    ...deps,
    suppressions: { ...deps.suppressions, findById: async (requestedTenant, requestedId) => {
      const before = await deps.suppressions.findById(requestedTenant, requestedId);
      expect(before).toMatchObject({ id, reason: 'hard_bounce', liftedAt: null });
      expect(await apply(tenantId, feedback(tenantId, 'marketing', 'complaint'))).toEqual(ok({ kind: 'applied' }));
      return before;
    } },
  });
  expect(lifted).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(await deps.suppressions.findActive(tenantId, emailHmac)).toMatchObject({ id, reason: 'complaint', liftedAt: null });
});

const feedbackMatrix = (['member-import', 'erasure-active', 'erasure-lifted', 'erased-contact', 'anonymous-row', 'none'] as const).flatMap((evidence) =>
  (['marketing', 'transactional'] as const).flatMap((mailKind) =>
    (['complaint', 'hard_bounce'] as const).map((reason) => ({ evidence, mailKind, reason }))));

it.each([
  ...feedbackMatrix,
  { evidence: 'other-tenant-erasure', mailKind: 'marketing', reason: 'complaint' } as const,
  { evidence: 'lifted-unsubscribe', mailKind: 'marketing', reason: 'complaint' } as const,
  { evidence: 'tombstoned-send', mailKind: 'marketing', reason: 'hard_bounce' } as const,
])('records $reason for $mailKind feedback with $evidence', async ({ evidence, mailKind, reason }) => {
  const tenantId = `feedback-${evidence}-${mailKind}-${reason.replace('_', '-')}`;
  const db = database.db;
  const emailHmac = hmac.compute(tenantId, address);
  const earlier = '2026-10-01T12:00:00.000Z';
  await seed(tenantId);
  if (evidence === 'member-import' || evidence === 'lifted-unsubscribe') {
    await db.insert(erasedMemberImports).values({ tenantId, memberId: `${tenantId}-former-member`, emailHmac, erasedAt: earlier });
  }
  const activeErasure = evidence === 'erasure-active' || evidence === 'other-tenant-erasure';
  const erasureEvidence = activeErasure || evidence === 'erasure-lifted';
  if (erasureEvidence || evidence === 'anonymous-row' || evidence === 'lifted-unsubscribe') {
    await db.insert(suppressions).values({ id: `${tenantId}-prior`, tenantId, emailHmac, email: null, meta: null,
      reason: erasureEvidence ? 'erasure' : evidence === 'anonymous-row' ? 'manual' : 'unsubscribe_global',
      createdAt: earlier, liftedAt: activeErasure ? null : earlier, liftedBy: activeErasure ? null : 'staff' });
  }
  const otherTenantId = `${tenantId}-other`;
  const otherBlock = { id: `${otherTenantId}-prior`, tenantId: otherTenantId, emailHmac, email: null, meta: null,
    reason: 'erasure' as const, createdAt: earlier, liftedAt: null, liftedBy: null, sourceRef: null };
  if (evidence === 'other-tenant-erasure') {
    await seed(otherTenantId);
    await db.insert(suppressions).values(otherBlock);
  }
  if (evidence === 'erased-contact') {
    const contactId = `${tenantId}-former-contact`;
    await db.insert(marketingContacts).values({ id: contactId, tenantId, email: `${contactId}@example.invalid`, emailHmac,
      archivedAt: earlier, createdAt: earlier, updatedAt: earlier });
    await db.insert(marketingDirectoryEvents).values({ id: `${contactId}-erased`, tenantId, subjectKind: 'contact', subjectId: contactId,
      sequence: 1, type: 'contact_erased', actor: 'member_erasure', payload: {}, occurredAt: earlier, createdAt: earlier });
  }
  const deps = inboxDeps();
  if (evidence === 'tombstoned-send') {
    await erase(tenantId);
    const send = await deps.sends.findById(tenantId, `${tenantId}-send`);
    expect(send).toMatchObject({ email: memberTombstone(`${tenantId}-member`).email });
    const erasure = await deps.suppressions.findActive(tenantId, emailHmac);
    if (erasure === null) throw new Error('Expected an active erasure suppression');
    expect(await deps.suppressions.lift(tenantId, { ...erasure, liftedAt: now, liftedBy: 'staff' })).not.toBeNull();
  }
  const existing = new Set((await rows(tenantId)).map((row) => row.id));
  const ctx = deliveryWebhookCtx(tenantId);
  const input = receipt(tenantId, mailKind, reason === 'complaint' ? 'complaint' : 'bounce', { permanentBounce: true });
  expect(await recordVerifiedMarketingSnsEnvelope(ctx, input, deps)).toMatchObject({ ok: true, value: { status: 'pending' } });
  if (evidence !== 'none') await assertInboxScrubbed(tenantId);
  expect(await processMarketingSnsInbox(ctx, worker, deps)).toEqual(ok({ processed: 1, retried: 0 }));
  const [storedReceipt] = await inboxRows(tenantId);
  expect(storedReceipt).toMatchObject({ status: 'processed' });
  const block = await deps.suppressions.findActive(tenantId, emailHmac);
  expect(block).toMatchObject({ reason, emailHmac, sourceRef: `${tenantId}-${mailKind === 'marketing' ? 'send' : 'outbox'}`,
    email: evidence === 'none' ? address : null,
    meta: evidence === 'none' ? expect.objectContaining({ mail: expect.objectContaining({ destination: [address] }) }) : null });
  const written = (await rows(tenantId)).filter((row) => !existing.has(row.id));
  expect(written).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: reason === 'complaint' ? 'complained' : 'bounced' }),
    expect.objectContaining({ type: 'suppressed_written', meta: evidence === 'none' ? { reason } : {} }),
  ]));
  if (evidence === 'none') {
    expect(storedReceipt?.rawBody).toContain(address);
    expect(JSON.stringify(written)).toContain(address);
  } else {
    await assertInboxScrubbed(tenantId);
    assertScrubbed(written);
  }
  if (evidence === 'tombstoned-send') {
    expect(await deps.suppressions.findActive(tenantId, hmac.compute(tenantId, memberTombstone(`${tenantId}-member`).email))).toBeNull();
  }
  if (evidence === 'other-tenant-erasure') {
    expect(await deps.suppressions.list(otherTenantId, { emailHmac, limit: 10 }))
      .toEqual({ suppressions: [otherBlock], nextCursor: null });
  }
  if (activeErasure) {
    if (block === null) throw new Error('Expected a feedback suppression');
    const staffCtx = deliveryCtx(tenantId);
    const lift = await liftMarketingSuppression(staffCtx, { suppressionId: block.id, actorId: 'staff' }, deps);
    if (reason === 'complaint') {
      expect(lift).toMatchObject({ ok: false, error: { code: 'validation', message: 'Complaint suppressions are permanent' } });
      expect(await deps.suppressions.findActive(tenantId, emailHmac)).toEqual(block);
      expect(await deps.suppressions.lift(tenantId, { ...block, liftedAt: now, liftedBy: 'staff' })).toBeNull();
    } else {
      expect(lift).toMatchObject({ ok: true, value: { liftedBy: 'staff' } });
      expect(await deps.suppressions.findActive(tenantId, emailHmac)).toBeNull();
    }
    expect(await deps.suppressions.findById(tenantId, `${tenantId}-prior`)).toMatchObject({
      reason: 'erasure', emailHmac, email: null, meta: null, createdAt: earlier, liftedAt: now, liftedBy: 'system:erasure',
    });
    expect(await deps.suppressions.isErased(tenantId, { email: address, emailHmac })).toBe(true);
  }
});

it('scrubs late signed receipts at ingestion and through processed, retry and dead-letter saves', async () => {
  const tenantId = 'inbox-late';
  await seed(tenantId);
  await erase(tenantId);
  const deps = inboxDeps();
  for (const mailKind of ['marketing', 'transactional'] as const) {
    for (const kind of ['delivery', 'bounce', 'complaint', 'open', 'click'] as const) {
      expect((await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), receipt(tenantId, mailKind, kind), deps)).ok).toBe(true);
    }
  }
  await assertInboxScrubbed(tenantId);
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(tenantId), worker, deps)).toEqual(ok({ processed: 8, retried: 2 }));
  await assertInboxScrubbed(tenantId);
  assertScrubbed(await rows(tenantId));
  const nextDay = '2026-11-02T12:00:00.000Z';
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(tenantId), { ...worker, deadlineAt: '2026-11-02T12:01:00.000Z' },
    { ...deps, clock: { nowIso: () => nextDay } })).toEqual(ok({ processed: 0, retried: 2 }));
  expect((await inboxRows(tenantId)).filter((row) => row.status === 'dead_letter')).toHaveLength(2);
  await assertInboxScrubbed(tenantId);
  expect((await rows(tenantId)).filter((row) => row.type === 'bounced').every((row) => row.meta?.['classification'] === 'hard')).toBe(true);
});

it.each(['processed', 'retry', 'dead_letter'] as const)('does not restore a claimed raw body after concurrent erasure on a %s save', async (status) => {
  const tenantId = `inbox-stale-${status.replace('_', '-')}`;
  await seed(tenantId);
  const deps = inboxDeps();
  const input = receipt(tenantId, status === 'processed' ? 'marketing' : 'transactional', status === 'processed' ? 'delivery' : 'open');
  await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), input, deps);
  const time = status === 'dead_letter' ? '2026-11-02T12:00:00.000Z' : now;
  let claimed = false;
  const result = await processMarketingSnsInbox(deliveryWebhookCtx(tenantId), { ...worker, deadlineAt: '2026-11-02T12:01:00.000Z' }, {
    ...deps, clock: { nowIso: () => time }, snsInbox: { ...deps.snsInbox, claim: async (id, lease) => {
      if (claimed) return null;
      claimed = true;
      const row = await deps.snsInbox.claim(id, lease);
      await erase(tenantId);
      return row;
    } },
  });
  expect(result.ok).toBe(true);
  expect((await inboxRows(tenantId))[0]?.status).toBe(status);
  await assertInboxScrubbed(tenantId);
  assertScrubbed(await rows(tenantId));
});

it('scrubs existing inbox receipts during erasure and historical repair, including dead letters', async () => {
  const tenantId = 'inbox-history';
  await seed(tenantId);
  const deps = inboxDeps();
  const input = receipt(tenantId, 'marketing', 'click');
  await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), input, deps);
  await database.db.update(marketingSnsInbox).set({ status: 'dead_letter' }).where(eq(marketingSnsInbox.tenantId, tenantId));
  await erase(tenantId);
  await assertInboxScrubbed(tenantId);
  await database.db.update(marketingSnsInbox).set({ rawBody: input.rawBody }).where(eq(marketingSnsInbox.tenantId, tenantId));
  expect((await repairErasedEmailEvents(database.db, tenantId, hmac, false)).inbox).toEqual({ matched: 1, changed: 1 });
  expect((await inboxRows(tenantId))[0]?.rawBody).toBe(input.rawBody);
  expect((await repairErasedEmailEvents(database.db, tenantId, hmac, true)).inbox).toEqual({ matched: 1, changed: 1 });
  await assertInboxScrubbed(tenantId);
  expect((await repairErasedEmailEvents(database.db, tenantId, hmac, true)).inbox).toEqual({ matched: 1, changed: 0 });
});

it('repairs an erased contact receipt without changing delivery events for its new owner', async () => {
  const tenantId = 'repair-erased-contact';
  const memberId = `${tenantId}-member`;
  const liveId = `${tenantId}-live`;
  const liveSendId = `${liveId}-send`;
  const erasedSendId = `${tenantId}-send`;
  const { db } = database;
  await seed(tenantId);
  await db.update(members).set({ email: 'new@example.test' }).where(eq(members.id, memberId));
  await db.insert(marketingContacts).values({ id: `${tenantId}-contact`, tenantId, memberId, email: address,
    emailHmac: hmac.compute(tenantId, address), createdAt: now, updatedAt: now });
  await db.update(campaignSends).set({ ownerMemberId: memberId, ownerRecordedAt: now }).where(eq(campaignSends.id, erasedSendId));
  await erase(tenantId);
  await db.insert(members).values({ id: liveId, tenantId, userId: liveId, email: address, createdAt: now });
  await db.insert(campaignSends).values({ id: liveSendId, tenantId, memberId: liveId, ownerMemberId: liveId, ownerRecordedAt: now,
    email: address, source: 'api', subject: 'Live subject', status: 'sent', sesMessageId: `${liveId}-marketing`, sentAt: now, createdAt: now });
  await db.update(emailOutbox).set({ ownerMemberId: liveId, ownerRecordedAt: now }).where(eq(emailOutbox.id, `${tenantId}-outbox`));
  await db.insert(emailEvents).values({ id: `${liveId}-event`, tenantId, mailKind: 'marketing', refId: liveSendId,
    type: 'delivered', meta, occurredAt: now, createdAt: now });
  await db.update(emailEvents).set({ meta }).where(eq(emailEvents.tenantId, tenantId));
  const input = receipt(liveId, 'marketing', 'delivery');
  await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), input, inboxDeps());
  await db.update(marketingSnsInbox).set({ rawBody: input.rawBody }).where(eq(marketingSnsInbox.tenantId, tenantId));
  expect((await inboxRows(tenantId))[0]?.rawBody).toContain(address);
  const liveEventsBefore = (await rows(tenantId)).filter((row) => row.refId !== erasedSendId);

  expect((await repairErasedEmailEvents(db, tenantId, hmac, true)).inbox).toEqual({ matched: 1, changed: 1 });

  await assertInboxScrubbed(tenantId);
  const events = await rows(tenantId);
  const liveEventsAfter = events.filter((row) => row.refId !== erasedSendId);
  expect(liveEventsAfter).toHaveLength(types.length + 1);
  expect(liveEventsAfter).toEqual(expect.arrayContaining(liveEventsBefore));
  expect(events.find((row) => row.refId === erasedSendId && row.type === 'delivered')?.meta).not.toEqual(meta);
  assertScrubbed(events.filter((row) => row.refId === erasedSendId));
});

it('repairs ownerless send events and receipts when an erased contact address HMAC is the only evidence', async () => {
  const tenantId = 'repair-contact-address-only';
  const { db } = database;
  await seed(tenantId);
  await db.update(members).set({ email: 'new@example.test' }).where(eq(members.tenantId, tenantId));
  await db.update(campaignSends).set({ memberId: null }).where(eq(campaignSends.tenantId, tenantId));
  await db.insert(marketingContacts).values({ id: `${tenantId}-contact`, tenantId, email: memberTombstone(`${tenantId}-contact-member`).email,
    emailHmac: hmac.compute(tenantId, address), createdAt: now, updatedAt: now });
  const input = receipt(tenantId, 'marketing', 'delivery');
  await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), input, inboxDeps());
  await db.update(marketingSnsInbox).set({ rawBody: input.rawBody }).where(eq(marketingSnsInbox.tenantId, tenantId));
  expect((await inboxRows(tenantId))[0]?.rawBody).toContain(address);

  const result = await repairErasedEmailEvents(db, tenantId, hmac, true);

  expect(result.inbox).toEqual({ matched: 1, changed: 1 });
  await assertInboxScrubbed(tenantId);
  assertScrubbed((await rows(tenantId)).filter((row) => row.refId === `${tenantId}-send`));
});

it.each(['sending', 'uncertain'] as const)('reconciles an erased %s send from a verified tag before provider-id persistence', async (status) => {
  const tenantId = `tag-${status}`;
  await seed(tenantId);
  await erase(tenantId);
  await database.db.update(campaignSends).set({ status: 'sending', sesMessageId: null }).where(eq(campaignSends.id, `${tenantId}-send`));
  await database.db.insert(marketingOutbox).values({ id: `${tenantId}-dispatch`, tenantId, campaignSendId: `${tenantId}-send`,
    status: status === 'sending' ? 'dispatching' : 'uncertain', nextAttemptAt: now, createdAt: now, updatedAt: now });
  expect(await apply(tenantId, { ...feedback(tenantId, 'marketing', 'delivery'), campaignSendId: `${tenantId}-send` }))
    .toEqual(ok({ kind: 'applied' }));
  const [send] = await database.db.select().from(campaignSends).where(eq(campaignSends.id, `${tenantId}-send`));
  expect(send).toMatchObject({ status: 'sent', sesMessageId: `${tenantId}-marketing`, deliveryStatus: 'delivered' });
  const [outbox] = await database.db.select().from(marketingOutbox).where(eq(marketingOutbox.tenantId, tenantId));
  expect(outbox).toMatchObject({ status: 'sent', sesMessageId: `${tenantId}-marketing` });
  assertScrubbed(await rows(tenantId));
  expect(await apply(tenantId, { ...feedback(tenantId, 'marketing', 'delivery'), campaignSendId: `${tenantId}-send`, messageId: 'conflicting' }))
    .toMatchObject({ ok: true, value: { kind: 'ignored' } });
});

it('scrubs destination-only address tombstones before send correlation exists', async () => {
  const tenantId = 'inbox-address';
  await seed(tenantId);
  await database.db.insert(suppressions).values({ id: `${tenantId}-tombstone`, tenantId, email: null,
    emailHmac: hmac.compute(tenantId, address), reason: 'erasure', createdAt: now });
  await database.db.update(campaignSends).set({ sesMessageId: 'other-provider-id' }).where(eq(campaignSends.tenantId, tenantId));
  const input = receipt(tenantId, 'transactional', 'open');
  await database.db.update(emailOutbox).set({ sesMessageId: null }).where(eq(emailOutbox.tenantId, tenantId));
  expect((await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), input, inboxDeps())).ok).toBe(true);
  await assertInboxScrubbed(tenantId);
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(tenantId), worker, inboxDeps())).toEqual(ok({ processed: 0, retried: 1 }));
  await assertInboxScrubbed(tenantId);
});

it('retains recipient validation after normalizing an erased send receipt', async () => {
  const tenantId = 'inbox-mismatch';
  await seed(tenantId);
  await erase(tenantId);
  await database.db.update(campaignSends).set({ status: 'sending', sesMessageId: null }).where(eq(campaignSends.tenantId, tenantId));
  const input = receipt(tenantId, 'marketing', 'delivery');
  await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), { envelope: { ...input.envelope, message: input.envelope.message.replaceAll(address, 'unrelated@example.test') } }, inboxDeps());
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(tenantId), worker, inboxDeps())).toEqual(ok({ processed: 1, retried: 0 }));
  expect((await inboxRows(tenantId))[0]).toMatchObject({ status: 'ignored', ignoreReason: 'No applicable recipients' });
  const [send] = await database.db.select().from(campaignSends).where(eq(campaignSends.tenantId, tenantId));
  expect(send).toMatchObject({ status: 'sending', sesMessageId: null, deliveryStatus: null });
  await assertInboxScrubbed(tenantId);
});

const sendReceipt = (tenantId: string, linkage: 'message' | 'tag' | 'address') => {
  const message = JSON.stringify({ eventType: 'Send', send: {}, mail: {
    timestamp: now, messageId: linkage === 'message' ? `${tenantId}-marketing` : 'uncorrelated-provider',
    destination: [linkage === 'address' ? address : 'previous@example.test'],
    source: 'sender@example.test', headers: [{ name: 'To', value: 'Private Person <private@example.test>' }],
    commonHeaders: { to: ['Private Person <private@example.test>'], subject: 'Private subject' },
    ...(linkage === 'tag' ? { tags: { 'together-send-id': [`${tenantId}-send`] } } : {}),
  } });
  return { rawBody: JSON.stringify({ Message: message }), bodySha256: `${tenantId}-send-receipt`,
    envelope: { type: 'Notification' as const, messageId: 'send-receipt', topicArn: 'topic', timestamp: now, message, subscribeUrl: null } };
};
const assertSendReceiptScrubbed = async (tenantId: string) => {
  await assertInboxScrubbed(tenantId);
  const [row] = await inboxRows(tenantId);
  expect(row?.rawBody).not.toContain('@');
  expect(row?.rawBody).not.toContain('headers');
  const envelope = storedSnsEnvelopeSchema.parse(marketingSnsJsonValue(row?.rawBody?.slice('together-scrubbed:v1:'.length) ?? ''));
  expect(marketingSnsJsonValue(envelope.Message)).toMatchObject({ eventType: 'Send', mail: { timestamp: now } });
  const events = readStoredMarketingSesEvents(row?.rawBody ?? null, 'topic');
  expect(events.map((event) => [event.kind, event.occurredAt])).toEqual([['send', now]]);
  expect(JSON.stringify(events)).not.toContain('@');
};

it.each(['message', 'tag', 'address'] as const)('scrubs ignored Send receipts arriving after erasure through %s correlation', async (linkage) => {
  const tenantId = `send-late-${linkage}`;
  await seed(tenantId);
  await erase(tenantId);
  const deps = inboxDeps();
  const result = await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), sendReceipt(tenantId, linkage), deps);
  expect(result).toMatchObject({ ok: true, value: { status: 'pending', ignoreReason: null } });
  await assertSendReceiptScrubbed(tenantId);
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(tenantId), worker, deps)).toEqual(ok({ processed: 1, retried: 0 }));
  await assertSendReceiptScrubbed(tenantId);
  expect((await inboxRows(tenantId))[0]?.status).not.toBe('pending');
});

it.each(['message', 'tag', 'address'] as const)('scrubs historical ignored Send receipts during erasure and repair through %s correlation', async (linkage) => {
  const tenantId = `send-history-${linkage}`;
  await seed(tenantId);
  const input = sendReceipt(tenantId, linkage);
  await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), input, inboxDeps());
  expect((await inboxRows(tenantId))[0]?.rawBody).toContain('Private Person');
  await erase(tenantId);
  await assertSendReceiptScrubbed(tenantId);
  await database.db.update(marketingSnsInbox).set({ rawBody: input.rawBody }).where(eq(marketingSnsInbox.tenantId, tenantId));
  expect((await repairErasedEmailEvents(database.db, tenantId, hmac, false)).inbox).toEqual({ matched: 1, changed: 1 });
  expect((await inboxRows(tenantId))[0]?.rawBody).toBe(input.rawBody);
  expect((await repairErasedEmailEvents(database.db, tenantId, hmac, true)).inbox).toEqual({ matched: 1, changed: 1 });
  await assertSendReceiptScrubbed(tenantId);
  expect((await repairErasedEmailEvents(database.db, tenantId, hmac, true)).inbox.changed).toBe(0);
});
it.each((['process', 'retry', 'replay', 'erase', 'repair'] as const).flatMap((stage) =>
  [null, { recipient: 'other@example.test' }].map((subscribeUrl) => ({ stage, subscribeUrl }))))('ignores unsigned fields during $stage and scrubs the signed payload with SubscribeURL=$subscribeUrl', async ({ stage, subscribeUrl }) => {
  const tenantId = `verbatim-${stage}-${subscribeUrl === null ? 'null' : 'object'}`;
  await seed(tenantId);
  await database.db.insert(campaignSends).values({ id: `${tenantId}-unrelated`, tenantId, source: 'api', email: 'other@example.test',
    subject: 'Other news', status: 'sent', sesMessageId: `${tenantId}-other-provider`, sentAt: now, createdAt: now });
  const [unrelated] = await database.db.select().from(campaignSends).where(eq(campaignSends.id, `${tenantId}-unrelated`));
  if (unrelated === undefined) throw new Error('Missing unrelated send');
  if (stage !== 'erase') await erase(tenantId);
  const deps = inboxDeps();
  const input = receipt(tenantId, stage === 'retry' ? 'transactional' : 'marketing', stage === 'retry' ? 'open' : 'delivery');
  const signed = createSignedSnsNotification(input.envelope);
  const rawBody = JSON.stringify({ ...signed.envelope, SubscribeURL: subscribeUrl, serverScrubbed: true,
    correlations: [{ messageId: unrelated.sesMessageId, campaignSendId: unrelated.id, recipients: ['other@example.test'] }],
    erasedSesEvents: ['bounce', 'complaint'].map((kind) => ({ kind, messageId: unrelated.sesMessageId,
      campaignSendId: unrelated.id, occurredAt: now, classification: 'hard', raw: {} })),
  });
  expect((await signed.verifier.verify({ rawBody, headers: {}, region: 'eu-central-1' })).ok).toBe(true);
  const id = `${tenantId}-receipt`;
  expect((await deps.snsInbox.record(tenantId, {
    id, tenantId, topicArn: 'topic', snsMessageId: input.envelope.messageId, messageType: 'Notification',
    rawBody, bodySha256: createContentHash().sha256(rawBody), verifiedAt: now, receivedAt: now,
    status: stage === 'process' || stage === 'retry' ? 'pending' : 'dead_letter', attempts: 0, nextAttemptAt: now,
    lockedBy: null, lockedUntil: null, claimVersion: 0, processedAt: null, lastError: null, ignoreReason: null,
  })).ok).toBe(true);
  expect((await inboxRows(tenantId))[0]?.rawBody).toBe(rawBody);
  if (stage === 'erase') {
    await erase(tenantId);
    await assertInboxScrubbed(tenantId);
  }
  if (stage === 'repair') {
    expect((await repairErasedEmailEvents(database.db, tenantId, hmac, false)).inbox).toEqual({ matched: 1, changed: 1 });
    expect((await inboxRows(tenantId))[0]?.rawBody).toBe(rawBody);
    expect((await repairErasedEmailEvents(database.db, tenantId, hmac, true)).inbox).toEqual({ matched: 1, changed: 1 });
    await assertInboxScrubbed(tenantId);
    expect((await repairErasedEmailEvents(database.db, tenantId, hmac, true)).inbox).toEqual({ matched: 1, changed: 0 });
  }
  if (stage === 'erase' || stage === 'repair') {
    const canonicalBody = JSON.stringify({ Type: 'Notification', MessageId: input.envelope.messageId,
      TopicArn: input.envelope.topicArn, Timestamp: input.envelope.timestamp, Message: input.envelope.message });
    expect((await inboxRows(tenantId))[0]?.bodySha256).toBe(createContentHash().sha256(canonicalBody));
    expect(await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), input, deps))
      .toMatchObject({ ok: true, value: { id, status: 'dead_letter' } });
  }
  if (stage !== 'process' && stage !== 'retry') {
    expect((await retryMarketingSnsInbox(deliveryCtx(tenantId), { inboxId: id }, deps)).ok).toBe(true);
  }
  const existing = new Set((await rows(tenantId)).map((row) => row.id));
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(tenantId), worker, deps))
    .toEqual(ok(stage === 'retry' ? { processed: 0, retried: 1 } : { processed: 1, retried: 0 }));
  await assertInboxScrubbed(tenantId);
  const [stored] = await inboxRows(tenantId);
  expect(stored?.rawBody).toMatch(/^together-scrubbed:v1:/);
  expect(stored?.rawBody).not.toContain(unrelated.id);
  expect(readStoredMarketingSesEvents(stored?.rawBody ?? null, 'topic'))
    .toMatchObject([{ kind: stage === 'retry' ? 'open' : 'delivery', messageId: `${tenantId}-${stage === 'retry' ? 'transactional' : 'marketing'}` }]);
  const added = (await rows(tenantId)).filter((row) => !existing.has(row.id));
  if (stage === 'retry') expect(added).toEqual([]);
  else expect(added).toMatchObject([{ refId: `${tenantId}-send`, type: 'delivered' }]);
  assertScrubbed(await rows(tenantId));
  expect(await database.db.select().from(campaignSends).where(eq(campaignSends.id, unrelated.id))).toEqual([unrelated]);
  expect(await database.db.select().from(suppressions).where(eq(suppressions.tenantId, tenantId)))
    .toMatchObject([{ reason: 'erasure', email: null }]);
});

it.each((['erase', 'repair'] as const).flatMap((stage) =>
  (['object', 'null', 'extra'] as const).map((variant) => ({ stage, variant }))))('canonicalizes unrelated legacy receipts during $stage with $variant unsigned data without affecting processing', async ({ stage, variant }) => {
  const tenantId = `unsigned-address-${stage}-${variant}`;
  await seed(tenantId);
  if (stage === 'repair') await erase(tenantId);
  const messageId = `${tenantId}-unrelated-provider`;
  const sendId = `${tenantId}-unrelated-send`;
  await database.db.insert(campaignSends).values({ id: sendId, tenantId, source: 'api', email: 'other@example.test',
    subject: 'Other news', status: 'sent', sesMessageId: messageId, sentAt: now, createdAt: now });
  const message = JSON.stringify({ eventType: 'Delivery',
    mail: { messageId, destination: ['other@example.test'] }, delivery: { timestamp: now, recipients: ['other@example.test'] } });
  const envelope = { type: 'Notification' as const, messageId: 'unrelated-notification', topicArn: 'topic', timestamp: now, message, subscribeUrl: null };
  const signed = createSignedSnsNotification(envelope);
  const rawBody = JSON.stringify({ ...signed.envelope,
    ...(variant === 'extra' ? {} : { SubscribeURL: variant === 'null' ? null : { recipient: address } }),
    ...(variant === 'object' ? {} : { unsignedRecipient: address }),
  });
  expect((await signed.verifier.verify({ rawBody, headers: {}, region: 'eu-central-1' })).ok).toBe(true);
  const id = `${tenantId}-receipt`;
  await database.db.insert(marketingSnsInbox).values({
    id, tenantId, topicArn: 'topic', snsMessageId: envelope.messageId, messageType: 'Notification',
    rawBody, bodySha256: createContentHash().sha256(rawBody), verifiedAt: now, receivedAt: now, status: 'pending', nextAttemptAt: now,
  });
  const [before] = await inboxRows(tenantId);
  if (stage === 'erase') await erase(tenantId);
  else {
    expect((await repairErasedEmailEvents(database.db, tenantId, hmac, false)).inbox).toEqual({ matched: 1, changed: 1 });
    expect(await inboxRows(tenantId)).toEqual([before]);
    expect((await repairErasedEmailEvents(database.db, tenantId, hmac, true)).inbox).toEqual({ matched: 1, changed: 1 });
  }
  const canonicalBody = JSON.stringify({ Type: envelope.type, MessageId: envelope.messageId,
    TopicArn: envelope.topicArn, Timestamp: envelope.timestamp, Message: message });
  const [stored] = await inboxRows(tenantId);
  expect(stored).toEqual({ ...before, rawBody: canonicalBody, bodySha256: createContentHash().sha256(canonicalBody) });
  expect(stored?.rawBody).not.toContain(address);
  expect(readStoredMarketingSesEvents(stored?.rawBody ?? null, 'topic')).toMatchObject([{ kind: 'delivery', messageId, recipient: 'other@example.test' }]);
  expect((await repairErasedEmailEvents(database.db, tenantId, hmac, true)).inbox).toEqual({ matched: 0, changed: 0 });
  const deps = inboxDeps();
  const duplicate = await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), { envelope }, deps);
  expect(duplicate).toMatchObject({ ok: true, value: { id, status: 'pending', rawBody: canonicalBody } });
  const conflict = await recordVerifiedMarketingSnsEnvelope(deliveryWebhookCtx(tenantId), { envelope: { ...envelope, message: message + ' ' } }, deps);
  expect(conflict.ok).toBe(false);
  expect(await processMarketingSnsInbox(deliveryWebhookCtx(tenantId), worker, deps)).toEqual(ok({ processed: 1, retried: 0 }));
  expect((await inboxRows(tenantId))[0]).toMatchObject({ status: 'processed', rawBody: canonicalBody });
  expect((await rows(tenantId)).filter((event) => event.refId === sendId)).toMatchObject([{ type: 'delivered', meta: { rawProviderPayload: marketingSnsJsonValue(message) } }]);
});

it('pages only receipts that still hold a body while the delivery lock is held', async () => {
  const tenantId = 'purged-scan';
  await seed(tenantId);
  const input = receipt(tenantId, 'marketing', 'delivery');
  for (const [id, rawBody] of [['purged', null], ['held', input.rawBody]] as const) {
    await database.db.insert(marketingSnsInbox).values({ id: `${tenantId}-${id}`, tenantId, topicArn: 'topic', snsMessageId: id,
      messageType: 'Notification', rawBody, bodySha256: `${tenantId}-${id}`, verifiedAt: now, receivedAt: now,
      status: 'processed', nextAttemptAt: now, processedAt: now });
  }
  const before = await inboxRows(tenantId);
  const queries: string[] = [];
  const pool = new pg.Pool({ connectionString: database.url });
  try {
    const logged = drizzle(pool, { schema: dbSchema, logger: { logQuery: (query) => { queries.push(query); } } });
    expect((await repairErasedEmailEvents(logged, tenantId, hmac, true)).inbox).toEqual({ matched: 0, changed: 0 });
  } finally {
    await pool.end();
  }
  const scans = queries.filter((query) => query.includes('from "marketing_sns_inbox"'));
  expect(scans.length).toBeGreaterThan(0);
  for (const scan of scans) expect(scan).toContain('"marketing_sns_inbox"."raw_body" is not null');
  expect(await inboxRows(tenantId)).toEqual(before);
});

it('preserves scrubbed campaign identity and subject when settling an earlier send snapshot', async () => {
  const tenantId = 'campaign-settle';
  await seed(tenantId);
  const sends = createCampaignSendRepository(database.db);
  const snapshot = await sends.findById(tenantId, `${tenantId}-send`);
  if (snapshot === null) throw new Error('Missing campaign send');
  await erase(tenantId);
  await sends.update(tenantId, { ...snapshot, deliveryStatus: 'delivered', deliveryOccurredAt: now });
  expect(await sends.findById(tenantId, snapshot.id)).toMatchObject({
    email: memberTombstone(`${tenantId}-member`).email, memberId: null, subject: 'marketing-campaign', deliveryStatus: 'delivered',
  });
});

it('blocks an address erased on another connection after the transactional API pre-check', async () => {
  const tenantId = 'm2m-enqueue-race';
  await seed(tenantId);
  const db = database.db;
  const suppressions = createSuppressionRepository(db);
  const key: TenantApiKey = { id: 'key', tenantId, name: 'orders-app', keyHash: 'hash', scopes: ['transactional'], createdAt: now, revokedAt: null, expiresAt: null };
  const outbox = createEmailOutboxRepository(db);
  const result = await db.transaction((tx) => sendM2mTransactionalMessage({ ...directoryCtx(tenantId), capabilities: capabilitiesForApiKey(key) }, key,
    { to: address, subject: 'Your receipt', text: 'Test receipt', idempotencyKey: 'receipt' }, {
      hmac, outbox: { ...outbox, enqueue: (input) => createEmailOutboxRepository(tx).enqueue(input) },
      events: createEmailEventRepository(tx), idempotency: createAutomationIdempotencyRepository(tx),
      suppressions: { ...suppressions, findActive: async (scope, hash) => {
        const before = await createSuppressionRepository(tx).findActive(scope, hash);
        expect(before).toBeNull();
        expect(await erase(tenantId)).not.toBeNull();
        return before;
      } },
      rateLimits: { claim: async () => true, release: async () => undefined }, limits: { perDay: 10, perMinute: 10 },
      transports: orderedEmailTransports({ resolve: async () => ({
        send: async () => ok({ messageId: 'provider' }), healthcheck: async () => ok({ healthy: true }),
        test: async () => ok({ code: 'email.available', message: 'Email is available.' }),
      }) }),
      ids: { nextId: () => crypto.randomUUID() }, clock: { nowIso: () => now }, hash: { compute: (value) => value },
    }));
  expect(result).toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: 'erasure' } } });
  expect(await db.select().from(emailOutbox).where(eq(emailOutbox.tenantId, tenantId))).toHaveLength(1);
  expect(await rows(tenantId)).toContainEqual(expect.objectContaining({ type: 'skipped', meta: { reason: 'suppressed:erasure' } }));
});

it('holds the tenant erasure lock before a double opt-in takes the contact row lock', async () => {
  const tenantId = 'signup-erasure-order';
  await seed(tenantId);
  const db = database.db;
  const ids = { nextId: () => crypto.randomUUID() };
  const infrastructure = { hmac, ids, clock: { nowIso: () => now }, contentHash: createContentHash() };
  await db.insert(marketingContacts).values({ id: 'signup-contact', tenantId, memberId: `${tenantId}-member`, email: address, emailHmac: hmac.compute(tenantId, address), createdAt: now, updatedAt: now });
  await createConsentDefinitionRepository(db).create(tenantId,
    { id: 'newsletter', tenantId, key: 'newsletter', channel: 'email', kind: 'optional_marketing', doubleOptIn: true, documentRef: { mode: 'url', url: 'https://example.test/terms' }, status: 'active', createdAt: now, updatedAt: now },
    { id: 'newsletter-v1', tenantId, definitionId: 'newsletter', version: 1, label: 'Newsletter consent', documentVersionRef: { mode: 'url', url: 'https://example.test/terms' }, createdAt: now, createdBy: 'owner' });
  const transaction = createMarketingSignupTransaction(db, infrastructure);
  const deps = { ...infrastructure, forms: createMarketingSignupFormRepository(db, infrastructure), transaction, tokens: { nextToken: () => crypto.randomUUID() }, dispatchEmail: () => undefined };
  const { form } = directoryValue(await createMarketingSignupForm(directoryCtx(tenantId), {
    slug: 'newsletter', name: 'Newsletter', consentDefinitionId: 'newsletter', status: 'active', successText: { en: 'Thank you', pl: 'Thank you' },
  }, deps));
  let secondConnectionAcquiredTenantLock: boolean | undefined;
  let erasure: ReturnType<typeof erase> | undefined;
  const submit = await submitMarketingSignupForm(tenantId, form.slug, { email: address, token: form.token }, {
    ipHash: 'ip-hash', userAgent: 'Test client', language: 'en', confirmationBaseUrl: 'https://example.test/marketing/confirm',
  }, { ...deps, transaction: { run: (scope, operation) => transaction.run(scope, (repos) => operation({
    ...repos, contacts: { ...repos.contacts, findByEmailForUpdate: async (contactScope, email) => {
      const contact = await repos.contacts.findByEmailForUpdate(contactScope, email);
      const probe = new pg.Client({ connectionString: database.url });
      await probe.connect();
      try {
        const result = await probe.query<{ acquired: boolean }>('select pg_try_advisory_xact_lock(hashtextextended($1, 814)) as acquired', [contactScope]);
        secondConnectionAcquiredTenantLock = result.rows[0]?.acquired;
      } finally {
        await probe.end();
      }
      erasure = erase(tenantId);
      return contact;
    } },
  })) } });
  expect(submit).toMatchObject({ ok: true, value: { status: 'pending' } });
  expect(await erasure).toMatchObject({ alreadyDeleted: false });
  expect(secondConnectionAcquiredTenantLock).toBe(false);
});
