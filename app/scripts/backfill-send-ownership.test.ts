import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z } from 'zod';

import { createEmailHmac } from '#adapters/crypto/email-hmac.js';
import { createEmailSendRepository } from '#adapters/db/email-sends.js';
import { campaignSends, consentDefinitions, emailOutbox, erasedMemberImports, marketingConsents, marketingContacts, members, notifications, orders, orderStaffRefunds, products, suppressions, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';

const execute = promisify(execFile);
const key = Buffer.alloc(32, 5).toString('base64');
const hmac = createEmailHmac(key);
const at = '2026-11-04T12:00:00.000Z';
const tenantId = 'workspace-one';
const anotherTenant = 'workspace-two';
const formerAddress = 'former@example.test';
const suppressedAddress = 'suppressed-address@example.test';
const erasedAddress = 'erased@example.test';
const privatePayload = { kind: 'm2m-transactional', subject: 'Private subject', text: 'Private text' } as const;
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_send_ownership_cli', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const { db } = database;
  await db.insert(tenants).values([tenantId, anotherTenant].map((id) => ({ id, slug: id, name: 'Workspace', createdAt: at })));
  await db.insert(members).values([
    { id: 'buyer', tenantId, userId: 'buyer-user', email: formerAddress, createdAt: at },
    { id: 'successor', tenantId, userId: 'successor-user', email: erasedAddress, createdAt: at },
    { id: 'erased', tenantId, userId: 'erased-user', email: 'deleted-erased@anonymized.invalid', createdAt: at, deletedAt: at },
    { id: 'buyer', tenantId: anotherTenant, userId: 'separate-user', email: formerAddress, createdAt: at },
  ]);
  await db.insert(suppressions).values({ id: 'erasure-tombstone', tenantId, email: null, emailHmac: hmac.compute(tenantId, suppressedAddress), reason: 'erasure', createdAt: at });
  await db.insert(erasedMemberImports).values({ tenantId, memberId: 'erased', emailHmac: hmac.compute(tenantId, erasedAddress), erasedAt: at });
  await db.insert(marketingContacts).values([
    { id: 'erased-contact', tenantId, source: 'import', email: 'deleted-erased@anonymized.invalid', emailHmac: hmac.compute(tenantId, formerAddress), createdAt: at, updatedAt: at },
    { id: 'successor-contact', tenantId, memberId: 'successor', source: 'api', email: erasedAddress, emailHmac: hmac.compute(tenantId, erasedAddress), createdAt: at, updatedAt: at },
  ]);
  const offer = { type: 'physical', slug: 'print', title: 'Print', description: '', priceCents: 1000, currency: 'PLN', published: true, accessItems: [], createdAt: at } as const;
  await db.insert(products).values([{ ...offer, id: 'print', tenantId, accessItems: [] }, { ...offer, id: 'other-print', tenantId: anotherTenant, accessItems: [] }]);
  const purchase = { kind: 'one_time', status: 'paid', amountCents: 1000, currency: 'PLN', provider: 'simulated', createdAt: at } as const;
  await db.insert(orders).values([
    { ...purchase, id: 'purchase', tenantId, memberId: 'buyer', productId: 'print' },
    { ...purchase, id: 'successor-purchase', tenantId, memberId: 'successor', productId: 'print' },
    { ...purchase, id: 'erased-order', tenantId, memberId: 'erased', productId: 'print' },
    { ...purchase, id: 'different-order', tenantId: anotherTenant, memberId: 'buyer', productId: 'other-print' },
  ]);
  await db.insert(orderStaffRefunds).values({ id: 'refund', tenantId, orderId: 'purchase', amountCents: 1000, currency: 'PLN', paymentIntentId: 'intent',
    kind: 'remainder', requestKey: 'request', idempotencyKey: 'once', requestedByUserId: 'staff', requestedByEmail: 'staff@example.test', createdAt: at, updatedAt: at });
  await db.insert(notifications).values([
    { id: 'notice', tenantId, recipientUserId: 'buyer-user', kind: 'dm-message', payload: {}, createdAt: at },
    { id: 'other-notice', tenantId, recipientUserId: 'buyer-user', kind: 'space-post', payload: {}, createdAt: at },
    { id: 'before-membership', tenantId, recipientUserId: 'buyer-user', kind: 'dm-message', payload: {}, createdAt: '2026-11-03T12:00:00.000Z' },
  ]);
  const outbox = { tenantId, to: formerAddress, createdAt: at, nextAttemptAt: at, status: 'sent' } as const;
  const receipt = { kind: 'welcome-sign-in', purchase: { orderNumber: 'purchase' } };
  const soldOut = { kind: 'order-sold-out-refund', orderId: 'purchase' };
  await db.insert(emailOutbox).values([
    { ...outbox, id: '01-welcome', kind: receipt.kind, payload: receipt },
    { ...outbox, id: '02-shipped', kind: 'order-shipped', payload: { kind: 'order-shipped', shipment: { orderNumber: 'erased-order' } } },
    { ...outbox, id: '03-sold-out', kind: soldOut.kind, payload: soldOut },
    { ...outbox, id: '04-unlinked', kind: privatePayload.kind, payload: privatePayload },
    { ...outbox, id: '05-hmac', to: erasedAddress, kind: privatePayload.kind, payload: privatePayload },
    { ...outbox, id: '05-suppressed', to: suppressedAddress, kind: privatePayload.kind, payload: privatePayload },
    { ...outbox, id: '06-cross-tenant', kind: receipt.kind, payload: { ...receipt, purchase: { orderNumber: 'different-order' } } },
    { ...outbox, id: '07-recorded-address', to: erasedAddress, kind: privatePayload.kind, payload: privatePayload, ownerRecordedAt: at },
    { ...outbox, id: '08-inconsistent-kind', kind: privatePayload.kind, payload: receipt },
    { ...outbox, id: '09-successor-receipt', to: erasedAddress, kind: receipt.kind, payload: { ...receipt, purchase: { orderNumber: 'successor-purchase' } } },
    { ...outbox, id: 'notification:notice', kind: 'direct-message', payload: { kind: 'direct-message' } },
    { ...outbox, id: 'notification:other-notice', kind: 'direct-message', payload: { kind: 'direct-message' } },
    { ...outbox, id: 'notification:before-membership', kind: 'direct-message', payload: { kind: 'direct-message' } },
    { ...outbox, id: 'order-refund-issued:refund', kind: privatePayload.kind, payload: privatePayload, sourceApp: 'staff-refunds' },
    { ...outbox, id: 'other-workspace', tenantId: anotherTenant, kind: receipt.kind, payload: { ...receipt, purchase: { orderNumber: 'different-order' } } },
  ]);
  const documentRef = { mode: 'url', url: 'https://example.test/consent' } as const;
  await db.insert(consentDefinitions).values({ id: 'consent', tenantId, key: 'consent', kind: 'optional_marketing',
    channel: 'email', documentRef, createdAt: at, updatedAt: at });
  await db.insert(marketingConsents).values({ id: 'consent-evidence', tenantId, memberId: 'erased', email: formerAddress, definitionId: 'consent',
    definitionVersion: 1, wordingSnapshot: 'Product updates', documentRefSnapshot: documentRef, status: 'granted',
    source: 'api', evidence: { collectedAt: at }, occurredAt: at });
  const campaign = { tenantId, source: 'api', status: 'sent', email: formerAddress, subject: 'Campaign subject', createdAt: at, sentAt: at } as const;
  await db.insert(campaignSends).values([
    { ...campaign, id: 'campaign-member', memberId: 'buyer', consentRowId: 'consent-evidence' },
    { ...campaign, id: 'campaign-successor-member', email: erasedAddress, memberId: 'successor' },
    { ...campaign, id: 'campaign-successor-contact', email: erasedAddress, contactId: 'successor-contact' },
    { ...campaign, id: 'campaign-contact', contactId: 'erased-contact' },
    { ...campaign, id: 'campaign-hmac', email: erasedAddress },
    { ...campaign, id: 'campaign-consent', consentRowId: 'consent-evidence', ownerRecordedAt: at },
    { ...campaign, id: 'campaign-legacy-consent', consentRowId: 'consent-evidence' },
    { ...campaign, id: 'campaign-unlinked' },
  ]);
}, 60000);
afterAll(async () => { await database?.close(); });

const counts = z.object({ linked: z.number(), redacted: z.number() });
const run = async (apply: boolean, tenant = tenantId) => {
  const { stdout } = await execute(process.execPath, ['--import', 'tsx', 'scripts/backfill-send-ownership.ts', '--tenant', tenant, '--batch-size', '2', ...(apply ? ['--apply'] : [])], {
    env: { ...process.env, DATABASE_URL: database.url, SECRETS_MASTER_KEY: key },
  });
  return z.object({ tenantId: z.string(), mode: z.string(), transactional: counts, marketing: counts }).parse(JSON.parse(stdout));
};

it('previews and applies only tenant-scoped, proved links and erasure markers, then does no work on replay', async () => {
  const { db } = database;
  const sends = createEmailSendRepository(db, hmac);
  expect(await sends.findById(tenantId, 'transactional', '05-hmac')).toMatchObject({ subject: privatePayload.kind, subjectRedacted: true });
  expect(await sends.findById(tenantId, 'transactional', '07-recorded-address')).toMatchObject({ subject: privatePayload.kind, subjectRedacted: true });
  const originalOutbox = await db.query.emailOutbox.findMany();
  const originalCampaigns = await db.query.campaignSends.findMany();
  const expected = { tenantId, transactional: { linked: 6, redacted: 3 }, marketing: { linked: 4, redacted: 5 } };
  expect(await run(false)).toEqual({ ...expected, mode: 'dry-run' });
  expect(await db.query.emailOutbox.findMany()).toEqual(originalOutbox);
  expect(await db.query.campaignSends.findMany()).toEqual(originalCampaigns);
  expect(await run(true)).toEqual({ ...expected, mode: 'apply' });

  const outbox = await db.query.emailOutbox.findMany();
  const byId = new Map(outbox.map((row) => [row.id, row]));
  for (const id of ['01-welcome', '03-sold-out', 'notification:notice', 'order-refund-issued:refund']) {
    expect(byId.get(id)).toMatchObject({ ownerMemberId: 'buyer', ownerContactId: null, ownerRecordedAt: expect.any(String), redactedAt: null });
  }
  expect(byId.get('02-shipped')).toMatchObject({ ownerMemberId: 'erased', ownerRecordedAt: expect.any(String), redactedAt: expect.any(String) });
  expect(byId.get('09-successor-receipt')).toMatchObject({ ownerMemberId: 'successor', ownerContactId: null, ownerRecordedAt: expect.any(String), redactedAt: null });
  for (const id of ['05-hmac', '05-suppressed']) {
    expect(byId.get(id)).toMatchObject({
      ownerMemberId: null, ownerContactId: null, ownerRecordedAt: null, redactedAt: expect.any(String),
      payload: { ...privatePayload, subject: privatePayload.kind },
    });
  }
  for (const id of ['04-unlinked', '06-cross-tenant', '07-recorded-address', '08-inconsistent-kind', 'notification:other-notice', 'notification:before-membership', 'other-workspace']) {
    expect(byId.get(id)).toEqual(originalOutbox.find((row) => row.id === id));
  }
  const marketing = await db.query.campaignSends.findMany();
  expect(marketing).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'campaign-member', ownerMemberId: 'buyer', ownerRecordedAt: expect.any(String), redactedAt: null, subject: 'Campaign subject' }),
    expect.objectContaining({ id: 'campaign-successor-member', ownerMemberId: 'successor', ownerRecordedAt: expect.any(String), redactedAt: null, subject: 'Campaign subject' }),
    expect.objectContaining({ id: 'campaign-successor-contact', ownerContactId: 'successor-contact', ownerRecordedAt: expect.any(String), redactedAt: expect.any(String), subject: 'marketing-campaign' }),
    expect.objectContaining({ id: 'campaign-contact', ownerContactId: 'erased-contact', ownerRecordedAt: expect.any(String), redactedAt: expect.any(String) }),
    expect.objectContaining({ id: 'campaign-hmac', ownerMemberId: null, ownerContactId: null, ownerRecordedAt: null, redactedAt: expect.any(String), subject: 'marketing-campaign' }),
    expect.objectContaining({ id: 'campaign-consent', ownerMemberId: null, ownerContactId: null, ownerRecordedAt: expect.any(String), redactedAt: expect.any(String) }),
    expect.objectContaining({ id: 'campaign-legacy-consent', ownerMemberId: null, ownerContactId: null, ownerRecordedAt: null, redactedAt: expect.any(String), subject: 'marketing-campaign' }),
    expect.objectContaining({ id: 'campaign-unlinked', ownerMemberId: null, ownerContactId: null, ownerRecordedAt: null, redactedAt: null }),
  ]));
  expect(await run(true)).toEqual({ tenantId, mode: 'apply', transactional: { linked: 0, redacted: 0 }, marketing: { linked: 0, redacted: 0 } });
  expect(await db.query.emailOutbox.findMany()).toEqual(outbox);
  expect(await db.query.campaignSends.findMany()).toEqual(marketing);
}, 60000);

it('refuses to apply for an unknown tenant without writing rows', async () => {
  const { db } = database;
  const before = await db.query.emailOutbox.findMany();
  await expect(run(true, 'unknown-workspace')).rejects.toThrow('Tenant id was not found');
  expect(await db.query.emailOutbox.findMany()).toEqual(before);
});


it.each([
  { args: [], field: 'tenant' },
  ...['0', '1001', '1.5'].map((value) => ({ args: ['--tenant', tenantId, '--batch-size', value], field: 'batch-size' })),
])('refuses invalid --apply arguments $args without writing to either send table', async ({ args, field }) => {
  const { db } = database;
  const [transactional, marketing] = await Promise.all([db.query.emailOutbox.findMany(), db.query.campaignSends.findMany()]);
  await expect(execute(process.execPath, ['--import', 'tsx', 'scripts/backfill-send-ownership.ts', '--apply', ...args], {
    env: { ...process.env, DATABASE_URL: database.url, SECRETS_MASTER_KEY: key },
  })).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(`"${field}"`) });
  expect(await db.query.emailOutbox.findMany()).toEqual(transactional);
  expect(await db.query.campaignSends.findMany()).toEqual(marketing);
});
