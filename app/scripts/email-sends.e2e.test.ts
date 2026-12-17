import { orderedEmailTransports } from '#core/server/testing/email-transport-fake.js';
import { withWorkspaceEmailTransport } from '#core/server/testing/email-transport-fake.js';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createEmailNotificationChannel } from '#adapters/notifications/email.js';
import { createEmailEventRepository } from '#adapters/db/email-events.js';
import { createEmailOutboxRepository } from '#adapters/db/email-outbox.js';
import { createContactCampaignFixture } from '#adapters/db/marketing-contact-campaign-test-fixture.js';
import { directoryCtx, directoryValue } from '#adapters/db/marketing-contact-test-fixture.js';
import { deliveryCtx, deliveryWebhookCtx, DELIVERY_NOW } from '#adapters/db/marketing-delivery-test-fixture.js';
import { appendEmailSentMemberEvents } from '#adapters/db/member-events.js';
import { createMemberRepository } from '#adapters/db/repositories.js';
import { campaignSends, emailEvents, emailOutbox, erasedMemberImports, marketingCampaignAudienceSnapshots, marketingContacts, marketingOutbox, memberSubscriptions, members, orders, orderStaffRefunds, productPrices, products, suppressions, tenantAdmins, user } from '#adapters/db/schema.js';
import { createApiClient } from '#core/client/index.js';
import { capabilitiesForPrincipal, MARKETING_IMPORT_ATTESTATION_VERSION, memberTombstone, ok, tenantSettingsSchema, type EmailOutboxPayload } from '#core/domain/index.js';
import { applyVerifiedSesEvent, dispatchEmailBatch, fulfillStripeWebhook, liftMarketingSuppression, processMarketingContactImport, processMarketingSnsInbox, queueEnrollmentWelcome, recordVerifiedMarketingSnsEnvelope, sendMarketingMessages, sendSupportMessage } from '#core/server/index.js';

import { buildApp } from '../apps/server/src/app.js';
import { createDeps } from '../apps/server/src/composition.js';
import { envSchema } from '../apps/server/src/env.js';

const tenantId = 'delivery-a';
const owner = { userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null };
let fixture: Awaited<ReturnType<typeof createContactCampaignFixture>>;
let api: ReturnType<typeof createApiClient>;
let configured: ReturnType<typeof createDeps>;
let requestM2m: (path: string, init?: RequestInit) => Promise<Response>;
let app: ReturnType<typeof buildApp>;
const host = `${tenantId}.example.org`;

beforeAll(async () => {
  fixture = await createContactCampaignFixture();
  await fixture.db.insert(user).values({ id: owner.userId, email: owner.email, name: owner.name, emailVerified: true });
  await fixture.db.insert(tenantAdmins).values({ id: 'owner-grant', tenantId, userId: owner.userId, role: 'owner' });
  const env = envSchema.parse({ NODE_ENV: 'test', DATABASE_URL: fixture.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_DOMAIN: 'example.org', APP_BASE_URL: 'https://platform.example.org', SECRETS_MASTER_KEY: Buffer.alloc(32, 1).toString('base64') });
  configured = createDeps(env, { db: fixture.db, clock: fixture.deps.clock });
  const key = configured.apiKeyCrypto.generateSecret();
  await configured.tenantApiKeys.create(tenantId, { id: 'mail-key', tenantId, keyHash: configured.apiKeyCrypto.hash(key), name: 'orders-app', scopes: ['marketing', 'transactional'], createdAt: DELIVERY_NOW, expiresAt: null, revokedAt: null });
  app = buildApp({ ...configured,
    dispatchEmail: () => undefined,
    emailTransports: orderedEmailTransports({ resolve: async () => ({
      send: async () => ok({ messageId: 'provider' }), healthcheck: async () => ok({ healthy: true }),
      test: async () => ok({ code: 'email.available', message: 'Email is available.' }),
    }) }),
    authPort: { ...configured.authPort, getAuthenticatedUser: async () => ({ sessionId: 'session', ...owner }) },
  });
  requestM2m = async (path, init) => {
    const headers = new Headers(init?.headers);
    headers.set('host', host);
    headers.set('x-api-key', key);
    return app.request(new Request(`https://${host}${path}`, { ...init, headers }));
  };
  api = createApiClient({ baseUrl: `https://${host}`, fetchImpl: async (url, init) => {
    const headers = new Headers(init?.headers);
    headers.set('host', host);
    return app.request(new Request(url, { ...init, headers }));
  } });
});

afterAll(async () => { await fixture?.close(); });

const addMember = async (id: string, email: string, accountEmail = email) => {
  await fixture.db.insert(user).values({ id, email: accountEmail, name: 'Member' });
  await fixture.db.insert(members).values({ id, tenantId, userId: id, email, createdAt: DELIVERY_NOW });
};

const addOutboxSend = async (id: string, to: string, payload: EmailOutboxPayload, sourceApp: string | null = null, status: 'sent' | 'queued' = 'sent', ownerMemberId: string | null = null) => {
  await fixture.db.insert(emailOutbox).values({
    id, to, tenantId, kind: payload.kind, payload, sourceApp, status, ownerMemberId, ownerRecordedAt: ownerMemberId === null ? null : DELIVERY_NOW,
    nextAttemptAt: DELIVERY_NOW, createdAt: DELIVERY_NOW, sentAt: status === 'sent' ? DELIVERY_NOW : null,
  });
};

const addOrder = async (id: string, memberId: string) => {
  const productId = `product-${id}`;
  await fixture.db.insert(products).values({
    id: productId, tenantId, type: 'physical', title: 'Printed item', description: '', slug: productId,
    priceCents: 1000, currency: 'PLN', published: true, createdAt: DELIVERY_NOW,
  });
  await fixture.db.insert(orders).values({
    id, tenantId, memberId, productId, kind: 'one_time', status: 'paid', amountCents: 1000,
    currency: 'PLN', provider: 'simulated', createdAt: DELIVERY_NOW,
  });
};

const addRefundNotice = async (id: string, orderId: string, to: string, subject: string, status?: 'queued') => {
  await fixture.db.insert(orderStaffRefunds).values({
    id, tenantId, orderId, amountCents: 1000, currency: 'PLN', paymentIntentId: `intent-${id}`,
    kind: 'remainder', requestKey: `request-${id}`, idempotencyKey: `once-${id}`,
    requestedByUserId: owner.userId, requestedByEmail: owner.email, createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW,
  });
  const order = await fixture.db.query.orders.findFirst({ where: (row, { and, eq }) => and(eq(row.tenantId, tenantId), eq(row.id, orderId)) });
  if (order === undefined) throw new Error('Missing fixture order');
  await addOutboxSend(`order-refund-issued:${id}`, to, { kind: 'm2m-transactional', subject, text: 'Refund notice' }, 'staff-refunds', status, order.memberId);
};

const addDeliveryEvent = async (refId: string, mailKind: 'transactional' | 'marketing', recipient: string, subject: string) => {
  await fixture.db.insert(emailEvents).values({
    id: `delivered:${refId}`, refId, tenantId, mailKind, type: 'delivered', occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW,
    meta: { recipient, rawProviderPayload: { mail: { messageId: 'provider-delivery', destination: [recipient], commonHeaders: { to: [recipient], subject } } } },
  });
};

const expectNeutralDeliveryEvent = (events: unknown) => {
  expect(events).toEqual(expect.arrayContaining([expect.objectContaining({
    type: 'delivered', occurredAt: DELIVERY_NOW, meta: { rawProviderPayload: { mail: { messageId: 'provider-delivery' } } },
  })]));
};

describe('send subjects after member erasure', () => {
  it('stores campaign labels for the erased member and keeps another member’s subject', async () => {
    const address = 'campaign-buyer@example.test';
    const nextAddress = 'campaign-current@example.test';
    const oldAddress = 'old-address@example.test';
    await addMember('campaign-buyer', address);
    await addMember('campaign-current', nextAddress);
    const campaign = directoryValue(await api.createMarketingCampaign({
      name: 'Monthly newsletter', subject: 'News', bodyHtml: '<p>News</p>', consentDefinitionId: 'consent',
    })).campaign;
    await fixture.db.insert(marketingContacts).values({
      id: 'campaign-contact', tenantId, memberId: 'campaign-current', email: nextAddress,
      emailHmac: fixture.deps.hmac.compute(tenantId, nextAddress), createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW,
    });
    const send = { tenantId, contactId: 'campaign-contact', ownerContactId: 'campaign-contact', ownerRecordedAt: DELIVERY_NOW, source: 'api', status: 'sent', createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW } as const;
    await fixture.db.insert(campaignSends).values([
      { ...send, id: 'named-send', campaignId: campaign.id, memberId: 'campaign-buyer', ownerMemberId: 'campaign-buyer', email: address, subject: 'Buyer update' },
      { ...send, id: 'old-address-send', memberId: 'campaign-buyer', ownerMemberId: 'campaign-buyer', email: oldAddress, subject: 'Historical buyer update' },
      { ...send, id: 'current-send', campaignId: campaign.id, memberId: 'campaign-current', ownerMemberId: 'campaign-current', email: address, subject: 'Current update' },
    ]);

    await fixture.db.insert(marketingOutbox).values(['old-address-send', 'current-send'].map((id) => ({
      id, tenantId, campaignSendId: id, status: 'sent' as const, nextAttemptAt: DELIVERY_NOW, createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW,
      payload: {
        campaignSendId: id, consentDefinitionId: 'consent', to: id === 'old-address-send' ? oldAddress : address,
        subject: 'Rendered update', html: '<p>News</p>', text: 'News', headers: {},
        from: { address: 'sender@example.test', name: 'Example' }, replyTo: 'reply@example.test', configurationSet: null,
      },
    })));

    directoryValue(await api.removeMember({ memberId: 'campaign-buyer' }));

    const { email: erasedAddress } = memberTombstone('campaign-buyer');
    const { send: detail } = directoryValue(await api.getEmailSend('marketing', 'named-send'));
    expect(detail).toMatchObject({ subject: 'api-campaign', campaignName: null, recipient: erasedAddress });
    expect(directoryValue(await api.getEmailSend('marketing', 'old-address-send')).send).toMatchObject({
      subject: 'api-campaign', recipient: oldAddress,
    });
    expect(directoryValue(await api.listEmailSends({ contactId: 'campaign-contact' })).sends).toMatchObject([
      { id: 'old-address-send', subject: 'api-campaign', subjectRedacted: true, recipient: 'redacted@anonymized.invalid' },
      { id: 'named-send', subject: 'api-campaign', subjectRedacted: true, recipient: 'redacted@anonymized.invalid' },
      { id: 'current-send', subject: 'Current update' },
    ]);
    const rows = await fixture.db.query.campaignSends.findMany({
      columns: { id: true, subject: true },
      where: (send, { and, eq, inArray }) => and(eq(send.tenantId, tenantId), inArray(send.id, ['named-send', 'old-address-send'])),
      orderBy: (send, { asc }) => asc(send.id),
    });
    expect(rows).toEqual([{ id: 'named-send', subject: 'marketing-campaign' }, { id: 'old-address-send', subject: 'marketing-campaign' }]);
    const outbox = await fixture.db.query.marketingOutbox.findMany({
      where: (row, { and, eq, inArray }) => and(eq(row.tenantId, tenantId), inArray(row.id, ['old-address-send', 'current-send'])),
      orderBy: (row, { asc }) => asc(row.id),
    });
    expect(outbox).toMatchObject([
      { id: 'current-send', payload: { subject: 'Rendered update' } },
      { id: 'old-address-send', payload: null },
    ]);
  });

  it('projects a neutral label when a send retains its subject at a placeholder address', async () => {
    const address = memberTombstone('detached-buyer').email;
    await fixture.db.insert(campaignSends).values({
      id: 'placeholder-send', tenantId, source: 'api', email: address, memberId: null,
      subject: 'Private campaign subject', status: 'sent', createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW,
    });
    await addDeliveryEvent('placeholder-send', 'marketing', address, 'Private campaign subject');

    const detail = directoryValue(await api.getEmailSend('marketing', 'placeholder-send'));
    expect(detail.send).toMatchObject({ subject: 'api-campaign', subjectRedacted: true });
    expectNeutralDeliveryEvent(detail.events);
    expect(directoryValue(await api.listEmailSends({ recipient: address })).sends).toMatchObject([
      { id: 'placeholder-send', subject: 'api-campaign', subjectRedacted: true },
    ]);
  });

  it('projects a neutral label for a guest send linked to an erased contact', async () => {
    const address = 'guest-era@example.test';
    await addMember('guest-era-buyer', address);
    await fixture.db.insert(marketingContacts).values({
      id: 'guest-era-contact', tenantId, memberId: 'guest-era-buyer', email: address,
      emailHmac: fixture.deps.hmac.compute(tenantId, address), createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW,
    });
    await fixture.db.insert(campaignSends).values({
      id: 'guest-era-send', tenantId, source: 'api', email: address, memberId: null, contactId: 'guest-era-contact',
      subject: 'Guest delivery subject', status: 'sent', createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW,
    });
    directoryValue(await api.removeMember({ memberId: 'guest-era-buyer' }));

    expect(directoryValue(await api.getEmailSend('marketing', 'guest-era-send')).send).toMatchObject({
      subject: 'api-campaign', subjectRedacted: true,
    });
    expect(directoryValue(await api.listEmailSends({ recipient: address })).sends).toMatchObject([
      { id: 'guest-era-send', subject: 'api-campaign', subjectRedacted: true },
    ]);
  });

  it('cancels an erased buyer’s queued refund notice and projects a neutral label', async () => {
    const address = 'queued-refund-buyer@example.test';
    const subject = 'Your refund has been issued';
    await addMember('queued-refund-buyer', address);
    await addOrder('queued-refund-order', 'queued-refund-buyer');
    await addRefundNotice('queued-refund', 'queued-refund-order', address, subject, 'queued');
    directoryValue(await api.removeMember({ memberId: 'queued-refund-buyer' }));

    const subjects: string[] = [];
    const db = fixture.db;
    const dispatched = await dispatchEmailBatch({
      emailOutbox: createEmailOutboxRepository(db), events: createEmailEventRepository(db),
      email: { send: async (message) => {
        subjects.push(message.subject);
        return ok({ messageId: 'queued-refund-provider', transport: 'platform' });
      } },
      clock: fixture.deps.clock, ids: fixture.deps.ids, runs: fixture.deps.runs, logger: console,
      batchSize: 10, attemptsCap: 3, backoffBaseMs: 1000, backoffCapMs: 10000, trigger: 'manual',
    });
    expect(dispatched).toEqual(ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    expect(subjects).toEqual([]);
    const detail = directoryValue(await api.getEmailSend('transactional', 'order-refund-issued:queued-refund'));
    expect(detail.send).toMatchObject({ subject: 'm2m-transactional', subjectRedacted: true, status: 'failed', failureCode: 'suppressed' });
    expect(detail.events).toContainEqual(expect.objectContaining({ id: 'order-refund-issued:queued-refund:skipped:erasure', type: 'skipped' }));
  });

  it('stores a neutral refund notice subject only for the erased order buyer', async () => {
    const address = 'refund-buyer@example.test';
    await addMember('refund-buyer', address);
    await addMember('refund-current', 'refund-current@example.test');
    await addOrder('erased-order', 'refund-buyer');
    await addOrder('other-order', 'refund-current');
    await addRefundNotice('erased-refund', 'erased-order', address, 'Buyer refund');
    await addRefundNotice('other-refund', 'other-order', address, 'Other refund');
    await addOutboxSend('erased-order-dispatch', address, {
      kind: 'order-shipped', language: 'en', tenantName: 'Example', shipment: {
        orderNumber: 'erased-order', items: ['Printed item'],
        delivery: { method: 'ship', pickupPoint: null, address: null }, carrier: 'other',
        trackingNumber: 'tracking-number', trackingUrl: null,
      },
    });

    await addDeliveryEvent('erased-order-dispatch', 'transactional', address, 'Personal shipment subject');
    expect(await createMemberRepository(fixture.db).updateEmail(tenantId, 'refund-buyer', 'refund-buyer-new@example.test')).not.toBeNull();
    directoryValue(await api.removeMember({ memberId: 'refund-buyer' }));

    expect(directoryValue(await api.getEmailSend('transactional', 'order-refund-issued:erased-refund')).send.subject).toBe('m2m-transactional');
    const shipment = directoryValue(await api.getEmailSend('transactional', 'erased-order-dispatch'));
    expect(shipment.send).toMatchObject({ subject: 'order-shipped', subjectRedacted: true });
    expectNeutralDeliveryEvent(shipment.events);
    expect(directoryValue(await api.listEmailSends({ recipient: address })).sends).toMatchObject([
      { id: 'order-refund-issued:other-refund', subject: 'Other refund' },
      { id: 'order-refund-issued:erased-refund', subject: 'm2m-transactional' },
      { id: 'erased-order-dispatch', subject: 'order-shipped' },
    ]);
    const row = await fixture.db.query.emailOutbox.findFirst({
      columns: { payload: true },
      where: (send, { and, eq }) => and(eq(send.tenantId, tenantId), eq(send.id, 'order-refund-issued:erased-refund')),
    });
    expect(row?.payload).toMatchObject({ kind: 'm2m-transactional', subject: 'm2m-transactional' });
  });
});

describe('member email history', () => {
  it('projects message kinds in the member overview after erasure', async () => {
    const memberId = 'timeline-member';
    const address = 'timeline@example.test';
    await addMember(memberId, address);
    await addMember('timeline-other-owner', 'timeline-other@example.test');
    await addOutboxSend('timeline-other-send', address, { kind: 'm2m-transactional', subject: 'Other member subject', text: 'Update' }, null, 'sent', 'timeline-other-owner');
    await addOutboxSend('timeline-transactional', 'timeline-former@example.test', { kind: 'm2m-transactional', subject: 'Personal shipment subject', text: 'Shipment update' });
    await fixture.db.insert(campaignSends).values({ id: 'timeline-marketing', tenantId, email: address, source: 'broadcast', status: 'sent',
      memberId, ownerMemberId: memberId, ownerRecordedAt: DELIVERY_NOW, subject: 'Personal campaign subject', createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW,
    });
    await fixture.db.insert(campaignSends).values({ id: 'timeline-address-only', tenantId, email: address, source: 'api', status: 'sent',
      ownerRecordedAt: DELIVERY_NOW, subject: 'Address-only subject', createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW,
    });
    await appendEmailSentMemberEvents(fixture.db, {
      tenantId, ownerMemberId: memberId, sendId: 'timeline-address-only', mailKind: 'marketing', source: 'api',
      subject: 'Address-only subject', transport: 'tenant-ses', occurredAt: DELIVERY_NOW,
    });
    await appendEmailSentMemberEvents(fixture.db, {
      tenantId, ownerMemberId: memberId, sendId: 'timeline-other-send', mailKind: 'transactional', source: 'm2m-transactional',
      subject: 'Other member subject', transport: 'platform', occurredAt: DELIVERY_NOW,
    });
    await appendEmailSentMemberEvents(fixture.db, {
      tenantId, ownerMemberId: memberId, sendId: 'timeline-transactional', mailKind: 'transactional', source: 'order-shipped',
      subject: 'Personal shipment subject', transport: 'platform', occurredAt: DELIVERY_NOW,
    });
    await appendEmailSentMemberEvents(fixture.db, {
      tenantId, ownerMemberId: memberId, sendId: 'timeline-marketing', mailKind: 'marketing', source: 'broadcast',
      subject: 'Personal campaign subject', transport: 'tenant-ses', occurredAt: DELIVERY_NOW,
    });
    expect(directoryValue(await api.memberTimeline(memberId)).events).toMatchObject([
      { type: 'email-sent', payload: { subject: 'Personal campaign subject' } },
      { type: 'email-sent', payload: { subject: 'order-shipped', subjectRedacted: true } },
    ]);

    directoryValue(await api.removeMember({ memberId }));

    expect(directoryValue(await api.memberTimeline(memberId)).events).toMatchObject([
      { type: 'email-sent', payload: { subject: 'marketing-campaign', subjectRedacted: true } },
      { type: 'email-sent', payload: { subject: 'order-shipped', subjectRedacted: true } },
    ]);
  });

  it('shows only the current owner’s rendered subjects after an address changes owners', async () => {
    const address = 'reassigned@example.test';
    await addMember('previous-owner', address, 'previous-account@example.test');
    await addOrder('previous-order', 'previous-owner');
    await addRefundNotice('previous-refund', 'previous-order', address, 'Previous refund');
    const campaign = directoryValue(await api.createMarketingCampaign({
      name: 'Newsletter', subject: 'News', bodyHtml: '<p>News</p>', consentDefinitionId: 'consent',
    })).campaign;
    const send = { tenantId, email: address, campaignId: campaign.id, source: 'api', status: 'sent', createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW } as const;
    await fixture.db.insert(campaignSends).values([
      { ...send, id: 'previous-campaign', memberId: 'previous-owner', ownerMemberId: 'previous-owner', ownerRecordedAt: DELIVERY_NOW, subject: 'Previous campaign' },
      { ...send, id: 'unattributed-campaign', memberId: null, subject: 'Guest campaign' },
    ]);
    await addOutboxSend('unattributed-notice', address, { kind: 'm2m-transactional', subject: 'Guest notice', text: 'Notice' });
    expect(directoryValue(await api.listMemberEmailSends('previous-owner')).sends.map(({ id, subject }) => ({ id, subject }))).toContainEqual({
      id: 'previous-campaign', subject: 'Previous campaign',
    });

    expect(await createMemberRepository(fixture.db).updateEmail(tenantId, 'previous-owner', 'previous@example.test')).not.toBeNull();
    await addMember('current-owner', address, 'current-account@example.test');
    expect(directoryValue(await api.getEmailSend('marketing', 'previous-campaign', { memberId: 'previous-owner' })).send.subject).toBe('Previous campaign');
    expect(await api.getEmailSend('marketing', 'previous-campaign', { memberId: 'current-owner' })).toMatchObject({
      ok: false, error: { code: 'not_found' },
    });
    expect(directoryValue(await api.getEmailSend('marketing', 'previous-campaign')).send.subject).toBe('Previous campaign');
    await addOrder('current-order', 'current-owner');
    await addRefundNotice('current-refund', 'current-order', address, 'Current refund');
    await fixture.db.insert(campaignSends).values({ ...send, id: 'current-campaign', memberId: 'current-owner', ownerMemberId: 'current-owner', ownerRecordedAt: DELIVERY_NOW, subject: 'Current campaign' });

    const { sends } = directoryValue(await api.listMemberEmailSends('current-owner'));
    expect(sends).toMatchObject([
      { id: 'unattributed-notice', subject: 'm2m-transactional', subjectRedacted: true },
      { id: 'order-refund-issued:current-refund', subject: 'Current refund' },
      { id: 'unattributed-campaign', subject: 'api-campaign', subjectRedacted: true },
      { id: 'current-campaign', subject: 'Current campaign' },
    ]);
    expect(sends.filter(({ subjectRedacted }) => subjectRedacted !== true).map(({ id }) => id)).toEqual([
      'order-refund-issued:current-refund', 'current-campaign',
    ]);
    expect(directoryValue(await api.listEmailSends({ recipient: address })).sends.map(({ subject }) => subject)).toEqual([
      'Guest notice', 'Previous refund', 'Current refund', 'Guest campaign', 'Previous campaign', 'Current campaign',
    ]);
    const { content } = directoryValue(await api.exportEmailSends({ recipient: address, format: 'csv' }));
    expect(content).toContain('"Previous refund"');
    expect(content).toContain('"Previous campaign"');
  });
});


describe('machine email read models', () => {
  const address = 'm2m-former@example.test';
  const memberId = 'm2m-send-owner';
  const privateSubject = 'Private update';
  const hiddenColumns = /ownerMemberId|ownerContactId|ownerRecordedAt|redactedAt|owner_member_id|owner_contact_id|owner_recorded_at|redacted_at/;

  it('redacts machine marketing list and detail for the consent-proved owner', async () => {
    await addMember(memberId, address);
    await fixture.db.insert(marketingContacts).values({ id: 'm2m-contact', tenantId, memberId, email: address,
      emailHmac: fixture.deps.hmac.compute(tenantId, address), createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
    await fixture.consent(address, memberId);
    const campaign = directoryValue(await api.createMarketingCampaign({ name: `API: ${address}`, subject: 'Update', bodyHtml: '<p>Update</p>', consentDefinitionId: 'consent' })).campaign;
    const snapshotId = 'm2m-masked-audience';
    await fixture.db.insert(marketingCampaignAudienceSnapshots).values({ id: snapshotId, tenantId, campaignId: campaign.id,
      revision: 1, audienceJson: { version: 2, includeLists: [], excludeLists: [], excludeProductIds: [], includeMembersWithConsent: true },
      listRevisionSnapshots: [], consentDefinitionId: 'consent', definitionVersion: 1, candidateCount: 1, eligibleCount: 1,
      skippedCounts: { suppressed: 0, withdrawn: 0, pendingConfirmation: 0, noConsent: 0 }, createdAt: DELIVERY_NOW,
    });
    const [marketingSend] = directoryValue(await sendMarketingMessages(deliveryCtx(), [{ to: address, memberId: null, campaignId: campaign.id, source: 'api', consentDefinitionId: 'consent', subject: privateSubject, bodyHtml: '<p>Update</p>', data: {}, idempotencySource: 'private-request-key', audienceSnapshotId: snapshotId }], withWorkspaceEmailTransport(fixture.deps)));
    if (marketingSend?.sendId == null) throw new Error('Missing marketing send');
    const marketingPath = `/api/m2m/marketing/messages/${marketingSend.sendId}`;
    const listPath = `/api/m2m/marketing/messages?campaignKey=${encodeURIComponent(address)}`;
    expect(await fixture.db.query.campaignSends.findFirst({ where: (row, { eq }) => eq(row.id, marketingSend.sendId ?? '') })).toMatchObject({ ownerMemberId: memberId, ownerContactId: 'm2m-contact' });

    const live = await requestM2m(marketingPath);
    expect(live.status).toBe(200);
    const liveBody = await live.json();
    expect(liveBody).toMatchObject({ ok: true, data: { subject: privateSubject, email: address, idempotencySource: 'private-request-key', audienceSnapshotId: snapshotId } });

    await createMemberRepository(fixture.db).updateEmail(tenantId, memberId, 'm2m-current@example.test');
    directoryValue(await api.removeMember({ memberId }));
    await addDeliveryEvent(marketingSend.sendId, 'marketing', address, privateSubject);

    const list = await requestM2m(listPath);
    expect(list.status).toBe(200);
    const listBody = await list.json();
    const marketingProjection = {
      id: marketingSend.sendId, tenantId, campaignId: campaign.id, runId: null, source: 'api',
      email: 'redacted@anonymized.invalid', subject: 'api-campaign', subjectRedacted: true,
      memberId: null, contactId: null, audienceSnapshotId: null, consentRowId: null, unsubscribeTokenId: null, idempotencySource: null,
      status: 'pending', skipReason: null, sesMessageId: null, deliveryStatus: null, deliveryOccurredAt: null,
      renderedBodyPurgedAt: null, createdAt: expect.any(String), sentAt: null,
    };
    expect.soft(listBody).toEqual({ ok: true, data: { sends: [marketingProjection], nextCursor: null } });
    const filtered = await requestM2m(`${listPath}&email=${encodeURIComponent(address)}`);
    expect.soft(await filtered.json()).toEqual({ ok: true, data: { sends: [], nextCursor: null } });
    const detail = await requestM2m(marketingPath);
    expect(detail.status).toBe(200);
    const detailBody = await detail.json();
    expect(detailBody).toEqual({ ok: true, data: { ...marketingProjection, events: expect.arrayContaining([expect.objectContaining({ type: 'delivered', meta: { rawProviderPayload: { mail: { messageId: 'provider-delivery' } } } })]) } });
    const marketingBody = JSON.stringify([listBody, detailBody]);
    expect(marketingBody).not.toContain(address);
    expect(marketingBody).not.toContain(privateSubject);
    expect(marketingBody).not.toMatch(hiddenColumns);
    expect(JSON.stringify(liveBody)).not.toMatch(hiddenColumns);
  });

  it('does not expose the old recipient or raw metadata from a late SES complaint in the suppression API', async () => {
    const id = 'late-suppression-api-send';
    const memberId = 'late-suppression-api-member';
    const email = 'late-suppression-old@example.test';
    const sesMessageId = 'late-suppression-api-ses';
    await addMember(memberId, email);
    await fixture.db.insert(campaignSends).values({ id, tenantId, email, source: 'api', subject: privateSubject, status: 'sent',
      ownerMemberId: memberId, ownerRecordedAt: DELIVERY_NOW, sesMessageId, createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW });
    await createMemberRepository(fixture.db).updateEmail(tenantId, memberId, 'late-suppression-new@example.test');
    directoryValue(await api.removeMember({ memberId }));
    directoryValue(await fixture.deps.delivery.run(tenantId, (repos) => applyVerifiedSesEvent(deliveryWebhookCtx(), {
      kind: 'complaint', messageId: sesMessageId, topicArn: 'topic-a', occurredAt: DELIVERY_NOW, recipient: email,
      raw: { mail: { messageId: sesMessageId, destination: [email], commonHeaders: { subject: privateSubject } } },
    }, { ...fixture.deps, ...repos })));
    const response = await requestM2m('/api/m2m/marketing/suppressions');
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, data: { suppressions: expect.arrayContaining([
      expect.objectContaining({ sourceRef: id, reason: 'complaint', email: null, meta: null }),
    ]) } });
    expect(JSON.stringify(body)).not.toContain(email);
    expect(JSON.stringify(body)).not.toContain(privateSubject);
  });

  it('masks address-only marketing sends after erasure without assigning an owner', async () => {
    const address = 'address-only-marketing@example.test';
    const memberId = 'address-only-marketing-member';
    await addMember(memberId, address);
    await fixture.consent(address, memberId);
    const campaign = directoryValue(await api.createMarketingCampaign({ name: 'API: address-updates', subject: 'Update', bodyHtml: '<p>Update</p>', consentDefinitionId: 'consent' })).campaign;
    const message = { to: address, memberId: null, campaignId: campaign.id, source: 'api', consentDefinitionId: 'consent', subject: privateSubject, bodyHtml: '<p>Update</p>', data: {} } as const;
    const [queued] = directoryValue(await sendMarketingMessages(deliveryCtx(), [message], withWorkspaceEmailTransport(fixture.deps)));
    if (queued?.sendId == null) throw new Error('Missing marketing send');
    const queuedId = queued.sendId;
    expect(queued.status).toBe('queued');
    expect(await fixture.db.query.campaignSends.findFirst({ where: (row, { eq }) => eq(row.id, queuedId) })).toMatchObject({
      ownerMemberId: null, ownerContactId: null, ownerRecordedAt: expect.any(String),
    });
    directoryValue(await api.removeMember({ memberId }));

    const detail = await requestM2m(`/api/m2m/marketing/messages/${queuedId}`);
    expect.soft(await detail.json()).toMatchObject({ ok: true, data: {
      id: queuedId, email: 'redacted@anonymized.invalid', subject: 'api-campaign', subjectRedacted: true,
    } });
    const [skipped] = directoryValue(await sendMarketingMessages(deliveryCtx(), [message], withWorkspaceEmailTransport(fixture.deps)));
    expect(skipped).toMatchObject({ status: 'skipped', reason: 'suppressed', sendId: expect.any(String) });
    if (skipped?.sendId == null) throw new Error('Missing skipped marketing send');
    const skippedId = skipped.sendId;
    expect.soft(await fixture.db.query.campaignSends.findFirst({ where: (row, { eq }) => eq(row.id, skippedId) })).toMatchObject({
      subject: 'marketing-campaign', ownerMemberId: null, ownerContactId: null, ownerRecordedAt: expect.any(String),
    });

    await addMember('new-marketing-member', address, 'new-marketing-account@example.test');
    await fixture.db.insert(marketingContacts).values({ id: 'new-marketing-contact', tenantId, memberId: 'new-marketing-member', email: address,
      emailHmac: fixture.deps.hmac.compute(tenantId, address), createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
    const seeded = { tenantId, email: address, campaignId: campaign.id, source: 'api', status: 'sent', createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW } as const;
    await fixture.db.insert(campaignSends).values([
      { ...seeded, id: 'aaa-legacy-marketing', subject: 'Historical update' },
      { ...seeded, id: 'legacy-without-campaign', campaignId: null, subject: 'Other historical update', contactId: 'new-marketing-contact' },
      { ...seeded, id: 'legacy-with-send-time-member', campaignId: null, subject: 'Member update', memberId: 'new-marketing-member', contactId: 'new-marketing-contact' },
      { ...seeded, id: 'unaffected-legacy-marketing', email: 'other-legacy@example.test', subject: 'Other update' },
      { ...seeded, id: 'zzz-current-marketing', subject: 'Current update', ownerMemberId: 'new-marketing-member', ownerRecordedAt: DELIVERY_NOW },
    ]);
    const legacyDetail = await requestM2m('/api/m2m/marketing/messages/legacy-without-campaign');
    expect(await legacyDetail.json()).toMatchObject({ ok: true, data: {
      email: 'redacted@anonymized.invalid', subject: 'api-campaign', subjectRedacted: true, memberId: null, contactId: null,
    } });
    const legacyMember = await requestM2m('/api/m2m/marketing/messages/legacy-with-send-time-member');
    expect(await legacyMember.json()).toMatchObject({ ok: true, data: {
      email: address, subject: 'Member update', memberId: 'new-marketing-member', contactId: 'new-marketing-contact',
    } });
    const path = '/api/m2m/marketing/messages?campaignKey=address-updates';
    const all = await requestM2m(path);
    expect.soft(await all.json()).toMatchObject({ ok: true, data: { sends: expect.arrayContaining([
      expect.objectContaining({ id: 'aaa-legacy-marketing', email: 'redacted@anonymized.invalid', subject: 'api-campaign', subjectRedacted: true }),
      expect.objectContaining({ id: 'unaffected-legacy-marketing', email: 'other-legacy@example.test', subject: 'Other update' }),
      expect.objectContaining({ id: queuedId, email: 'redacted@anonymized.invalid', subjectRedacted: true }),
    ]) } });
    const filtered = await requestM2m(`${path}&limit=1&email=${encodeURIComponent(address)}`);
    expect(await filtered.json()).toMatchObject({ ok: true, data: {
      sends: [{ id: 'zzz-current-marketing', email: address, subject: 'Current update' }], nextCursor: null,
    } });
  });

  it('returns HTTP 422 for a transactional send after staff lifts the erasure suppression', async () => {
    const address = 'lifted-erasure@example.test';
    const memberId = 'lifted-erasure-member';
    await addMember(memberId, address);
    directoryValue(await api.removeMember({ memberId }));
    const send = () => requestM2m('/api/m2m/transactional/messages', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: address, subject: 'Receipt', text: 'Receipt', idempotencyKey: 'lifted-erasure' }),
    });
    const blocked = await send();
    expect(await blocked.json()).toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: 'erasure' } } });
    const suppression = await fixture.deps.suppressions.findActive(tenantId, fixture.deps.hmac.compute(tenantId, address));
    if (suppression === null) throw new Error('Missing erasure suppression');
    expect(directoryValue(await liftMarketingSuppression(deliveryCtx(), { suppressionId: suppression.id, actorId: owner.userId }, fixture.deps)))
      .toMatchObject({ reason: 'erasure', liftedBy: owner.userId });
    const refused = await send();
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: 'erasure' } } });
  });

  it('masks provider details for a machine transactional send to an erased owner’s previous address', async () => {
    const address = 'm2m-former-order@example.test';
    const memberId = 'm2m-order-owner';
    await addMember(memberId, address);
    await fixture.db.insert(marketingContacts).values({ id: 'm2m-order-contact', tenantId, memberId, email: address,
      emailHmac: fixture.deps.hmac.compute(tenantId, address), createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
    const queued = await requestM2m('/api/m2m/transactional/messages', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: address, subject: privateSubject, text: 'Receipt', idempotencyKey: 'm2m-receipt' }),
    });
    expect(queued.status).toBe(202);
    const { data: { statusUrl, messageId } } = z.object({ data: z.object({ statusUrl: z.string(), messageId: z.string() }) }).parse(await queued.json());
    expect(await fixture.db.query.emailOutbox.findFirst({ where: (row, { eq }) => eq(row.id, messageId) })).toMatchObject({ ownerMemberId: memberId, ownerContactId: 'm2m-order-contact', ownerRecordedAt: expect.any(String) });
    await createMemberRepository(fixture.db).updateEmail(tenantId, memberId, 'm2m-current-order@example.test');
    directoryValue(await api.removeMember({ memberId }));
    await addDeliveryEvent(messageId, 'transactional', address, privateSubject);
    await fixture.db.insert(emailEvents).values({ id: 'm2m-diagnostic', tenantId, refId: messageId, mailKind: 'transactional', type: 'failed', occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW, meta: { error: 'Recipient-specific diagnostic' } });
    const transactional = await requestM2m(statusUrl);
    expect(transactional.status).toBe(200);
    const { data } = z.object({ data: z.object({ send: z.unknown(), events: z.array(z.unknown()) }) }).parse(await transactional.json());
    expect(data.send).toMatchObject({ subjectRedacted: true, subject: 'm2m-transactional', recipient: 'redacted@anonymized.invalid' });
    expect(JSON.stringify(data.send)).not.toContain(address);
    expectNeutralDeliveryEvent(data.events);
    expect(JSON.stringify(data.events)).not.toContain('Recipient-specific diagnostic');
    expect(JSON.stringify(data.events)).not.toContain(address);
  });
});


it('persists member owners for welcome, notification and subscription notices and keeps operator mail address-only', async () => {
  const email = 'notice-owner@example.test';
  const memberId = 'notice-owner';
  const contactId = 'notice-contact';
  const productId = 'notice-course';
  await addMember(memberId, email);
  await fixture.db.insert(marketingContacts).values({ id: contactId, tenantId, memberId, email, emailHmac: fixture.deps.hmac.compute(tenantId, email), createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
  await fixture.db.insert(products).values({ id: productId, tenantId, type: 'course', slug: 'notice-course', title: 'Course', description: '', priceCents: 1000, currency: 'PLN', published: true, createdAt: DELIVERY_NOW });
  await fixture.db.insert(productPrices).values({ id: 'notice-price', tenantId, productId, kind: 'recurring', interval: 'month', amountCents: 1000, currency: 'PLN', providerPriceId: 'price_notice', createdAt: DELIVERY_NOW });
  await fixture.db.insert(memberSubscriptions).values({ id: 'notice-subscription', tenantId, memberId, productId, priceId: 'notice-price', provider: 'stripe', providerSubscriptionId: 'sub_notice', status: 'active', currentPeriodEnd: '2026-10-09T10:00:00.000Z', createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW });
  const tenant = await configured.tenants.findById(tenantId);
  const member = await configured.members.findById(tenantId, memberId);
  const product = await configured.products.findById(tenantId, productId);
  if (tenant === null || member === null || product === null) throw new Error('Missing notice fixtures');
  const deps = { ...configured, exposeMagicLinks: false, dispatchEmail: () => undefined };
  directoryValue(await queueEnrollmentWelcome(tenant, member, product, 'en', deps.emailOutbox, { ...deps,
    authPort: { ...deps.authPort, createEnrollmentMagicLink: async () => ({ url: 'https://example.test/sign-in' }) },
  }));
  directoryValue(await createEmailNotificationChannel(deps.emailOutbox, deps.clock, deps.dispatchEmail).deliver({
    id: 'notice-delivery', tenantId, recipientUserId: member.userId, kind: 'thread-reply',
    payload: { rootPostId: 'post-root', postId: 'post-reply', contextKind: 'lesson', contextId: 'lesson', courseId: productId, eventId: null, domain: null, lessonName: 'Example lesson', authorDisplay: 'Reader', authorAvatarUrl: null, snippet: 'Reply' },
    sourceKey: null, readAt: null, createdAt: DELIVERY_NOW,
  }, { recipientMemberId: memberId, recipientEmail: email, tenantName: tenant.name, contextName: 'Example lesson', contextUrl: 'https://example.test/lesson', language: 'en' }));
  expect(directoryValue(await fulfillStripeWebhook(tenant, {
    id: 'notice-payment-failed', type: 'invoice.payment_failed', objectId: 'in_notice', checkoutSession: null,
    invoice: { subscriptionId: 'sub_notice', amountCents: 1000, currency: 'PLN', periodEnd: null },
  }, deps))).toMatchObject({ processed: true });
  expect(directoryValue(await fulfillStripeWebhook(tenant, {
    id: 'notice-subscription-deleted', type: 'customer.subscription.deleted', objectId: 'sub_notice', checkoutSession: null,
  }, deps))).toMatchObject({ processed: true });
  directoryValue(await sendSupportMessage(deliveryCtx(), { subject: 'Question', body: 'Can you help with the course?' }, {
    ...deps, tenants: { ...deps.tenants, findSettings: async () => tenantSettingsSchema.parse({ name: tenant.name, billingPortalUrl: null, bunnyStreamLibraryId: null, supportEmail: email }) },
  }));
  const rows = await fixture.db.query.emailOutbox.findMany({ where: (row, { and, eq }) => and(eq(row.tenantId, tenantId), eq(row.to, email)) });
  expect(rows).toHaveLength(5);
  const byKind = new Map(rows.map((row) => [row.kind, row]));
  for (const kind of ['welcome-sign-in', 'thread-reply', 'subscription-payment-failed', 'subscription-ended'] as const) {
    expect(byKind.get(kind)).toMatchObject({ ownerMemberId: memberId, ownerContactId: contactId, ownerRecordedAt: expect.any(String) });
  }
  expect(byKind.get('support-message')).toMatchObject({ ownerMemberId: null, ownerContactId: null, ownerRecordedAt: expect.any(String) });
});

const importMarketingCsv = async (kind: 'contacts' | 'suppressions', idempotencyKey: string, csv: string) => {
  const preview = directoryValue(await api.uploadMarketingContactImport({ csv, metadata: {
    datasetVersion: 'together-marketing-contacts/v1', kind, fileName: `${kind}.csv`, idempotencyKey,
  } }));
  const { id: importId, validationHash } = preview.import;
  if (validationHash === null) throw new Error('Expected a validated import');
  directoryValue(await api.commitMarketingContactImport({ importId, validationHash,
    attestation: { accepted: true, version: MARKETING_IMPORT_ATTESTATION_VERSION, locale: 'en', note: 'Synthetic addresses for suppression tests.' },
  }));
  const ctx = { ...directoryCtx(tenantId), capabilities: capabilitiesForPrincipal('operator-secret') };
  const result = directoryValue(await processMarketingContactImport(ctx, {
    importId, workerId: 'test-import-worker', maxRows: 10, deadlineAt: new Date(Date.parse(DELIVERY_NOW) + 60_000).toISOString(),
  }, fixture.directory));
  expect(result.import.status).toBe('completed');
};

it.each(['staff-update', 'contact-import'] as const)('does not treat a live contact source as erasure: %s', async (sourcePath) => {
  const unsubscribeEmail = `unsubscribe-${sourcePath}@example.test`;
  const manualEmail = `manual-${sourcePath}@example.test`;
  if (sourcePath === 'staff-update') {
    for (const email of [unsubscribeEmail, manualEmail]) {
      const { contact } = directoryValue(await api.upsertMarketingContact({ email }));
      directoryValue(await api.updateMarketingContact({ contactId: contact.id, source: 'erasure' }));
    }
  } else {
    await importMarketingCsv('contacts', sourcePath, `email,source\n${unsubscribeEmail},erasure\n${manualEmail},erasure`);
  }

  for (const email of [unsubscribeEmail, manualEmail]) {
    const contact = await fixture.directory.contacts.findByEmail(tenantId, email);
    if (contact === null) throw new Error('Expected a live contact');
    expect(contact).toMatchObject({ email, source: 'erasure', archivedAt: null });
    const sendId = `live-send:${email}`;
    await fixture.db.insert(campaignSends).values({ id: sendId, tenantId, contactId: contact.id, email, subject: 'News', source: 'api', status: 'sent',
      sesMessageId: sendId, sentAt: DELIVERY_NOW, createdAt: DELIVERY_NOW });
    if (email === unsubscribeEmail) {
      const token = `live-source-${sourcePath}-token`;
      await fixture.deps.unsubscribes.create(tenantId, {
        id: token, tenantId, token, email, memberId: null, campaignSendId: sendId, scope: 'all_marketing', createdAt: DELIVERY_NOW, usedAt: null,
      });
      expect((await app.request(`/u/${token}`, { method: 'POST', headers: { host, origin: `https://${host}` } })).status).toBe(200);
      expect(await fixture.deps.suppressions.findActive(tenantId, contact.emailHmac)).toMatchObject({ email, reason: 'unsubscribe_global', sourceRef: token });
    } else {
      expect(directoryValue(await api.addMarketingSuppression({ email, sourceRef: '123456789' })).suppression)
        .toMatchObject({ email, reason: 'manual', sourceRef: '123456789' });
    }
    const raw = { mail: { destination: [email] } };
    expect(directoryValue(await fixture.deps.delivery.run(tenantId, (repos) => applyVerifiedSesEvent(deliveryWebhookCtx(), {
      kind: 'complaint', topicArn: 'topic-a', messageId: sendId, recipient: email, occurredAt: DELIVERY_NOW, raw,
    }, { ...fixture.deps, ...repos })))).toEqual({ kind: 'applied' });
    expect(await fixture.deps.suppressions.findActive(tenantId, contact.emailHmac)).toMatchObject({ email, reason: 'complaint', meta: raw, sourceRef: sendId });
  }
});

it('clears suppression details for the erased member and linked addresses in both lists', async () => {
  const memberId = 'suppression-buyer';
  const address = 'suppression-buyer@example.test';
  const linkedAddress = 'suppression-contact@example.test';
  const emailHmac = fixture.deps.hmac.compute(tenantId, address);
  const linkedHmac = fixture.deps.hmac.compute(tenantId, linkedAddress);
  const raw = { mail: { destination: [address] }, complaint: { complainedRecipients: [{ emailAddress: address }] } };
  await addMember(memberId, address);
  await fixture.db.insert(marketingContacts).values({
    id: 'suppression-contact', tenantId, memberId, email: linkedAddress, emailHmac: linkedHmac,
    createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW,
  });
  await fixture.db.insert(campaignSends).values({
    id: 'suppression-send', tenantId, memberId, email: address, subject: 'News', source: 'api', status: 'sent',
    sesMessageId: 'suppression-provider', sentAt: DELIVERY_NOW, createdAt: DELIVERY_NOW,
  });
  expect(directoryValue(await fixture.deps.delivery.run(tenantId, (repos) => applyVerifiedSesEvent(deliveryWebhookCtx(), {
    kind: 'complaint', topicArn: 'topic-a', messageId: 'suppression-provider', recipient: address, occurredAt: DELIVERY_NOW, raw,
  }, { ...fixture.deps, ...repos })))).toEqual({ kind: 'applied' });
  const complaint = await fixture.deps.suppressions.findActive(tenantId, emailHmac);
  if (complaint === null) throw new Error('Expected a complaint suppression');
  expect(complaint).toMatchObject({ email: address, meta: raw });
  const unrelatedAddress = 'unrelated-live@example.test';
  const unrelated = { id: 'unrelated-live', tenantId, email: unrelatedAddress, emailHmac: fixture.deps.hmac.compute(tenantId, unrelatedAddress),
    reason: 'hard_bounce' as const, meta: { recipient: unrelatedAddress }, createdAt: DELIVERY_NOW };
  await fixture.db.insert(suppressions).values([
    unrelated,
    { id: 'lifted-bounce', tenantId, email: address, emailHmac, reason: 'hard_bounce', sourceRef: 'earlier-send', meta: raw,
      createdAt: DELIVERY_NOW, liftedAt: DELIVERY_NOW, liftedBy: owner.userId },
    { id: 'linked-manual', tenantId, email: linkedAddress, emailHmac: linkedHmac, reason: 'manual', sourceRef: '123456789',
      meta: { recipient: linkedAddress }, createdAt: DELIVERY_NOW },
    { id: 'unrelated-workspace', tenantId: 'delivery-b', email: address, emailHmac, reason: 'manual', meta: raw, createdAt: DELIVERY_NOW },
  ]);
  const { secret } = directoryValue(await api.createApiKey({ name: 'Suppression reader', scopes: ['marketing'] }));

  directoryValue(await api.removeMember({ memberId }));

  const expected = [
    { ...complaint, email: null, meta: null },
    expect.objectContaining({ id: 'lifted-bounce', email: null, meta: null, emailHmac, reason: 'hard_bounce', sourceRef: 'earlier-send',
      createdAt: DELIVERY_NOW, liftedAt: DELIVERY_NOW, liftedBy: owner.userId }),
    expect.objectContaining({ id: 'linked-manual', email: null, meta: null, emailHmac: linkedHmac, reason: 'manual', sourceRef: null }),
    expect.objectContaining(unrelated),
  ];
  const m2m = await app.request('/api/m2m/marketing/suppressions', { headers: { host, 'x-api-key': secret } });
  expect(m2m.status).toBe(200);
  expect(await m2m.json()).toMatchObject({ ok: true, data: { suppressions: expect.arrayContaining(expected) } });
  expect(directoryValue(await api.listMarketingSuppressions()).suppressions).toEqual(expect.arrayContaining(expected));
  expect(await fixture.deps.suppressions.isSuppressed(tenantId, emailHmac)).toBe(true);
  expect(await fixture.deps.suppressions.isSuppressed(tenantId, linkedHmac)).toBe(true);
  expect(await fixture.deps.suppressions.findActive('delivery-b', emailHmac)).toMatchObject({ email: address, meta: raw });
});

it.each([
  { marker: 'member', scope: 'all_marketing', pathSuffix: '' },
  { marker: 'suppression', scope: 'consent:consent', pathSuffix: '/all' },
  { marker: 'contact', scope: 'consent:consent', pathSuffix: '/all' },
  { marker: 'contact-one-click', scope: 'all_marketing', pathSuffix: '' },
  { marker: 'contact-one-click-lifted', scope: 'all_marketing', pathSuffix: '' },
  { marker: 'contact-one-click-conflict', scope: 'all_marketing', pathSuffix: '' },
  { marker: 'other-workspace', scope: 'all_marketing', pathSuffix: '' },
] as const)('applies workspace erasure markers to global unsubscribe: $marker', async ({ marker, scope, pathSuffix }) => {
  const address = `unsubscribe-${marker}@example.test`;
  const emailHmac = fixture.deps.hmac.compute(tenantId, address);
  const tokenId = `token-${marker}`;
  const token = `unsubscribe-${marker}-preexisting-token`;
  const contactId = `contact-${marker}`;
  const sendId = `send-${marker}`;
  const contactAddress = `current-${marker}@example.test`;
  await fixture.db.insert(marketingContacts).values({
    id: contactId, tenantId, email: contactAddress, emailHmac: fixture.deps.hmac.compute(tenantId, contactAddress),
    createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW,
  });
  await fixture.db.insert(campaignSends).values({
    id: sendId, tenantId, contactId, email: address, subject: 'News', source: 'api', status: 'sent', createdAt: DELIVERY_NOW,
  });
  await fixture.deps.unsubscribes.create(tenantId, {
    id: tokenId, tenantId, token, email: address, memberId: null, campaignSendId: sendId, scope, createdAt: DELIVERY_NOW, usedAt: null,
  });
  const oldSend = { id: 'feedback-old-address', to: address };
  const liveSend = { id: 'feedback-live-address', to: 'live-transactional-feedback@example.test' };
  const feedbackSends = [oldSend, liveSend];
  if (marker === 'contact-one-click-lifted') {
    for (const send of feedbackSends) {
      await fixture.db.insert(emailOutbox).values({
        ...send, tenantId, kind: 'm2m-transactional', payload: { kind: 'm2m-transactional', subject: 'Notice', text: 'Notice' },
        status: 'sent', sesMessageId: send.id, nextAttemptAt: DELIVERY_NOW, createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW,
      });
    }
  }
  if (marker === 'member') {
    await fixture.db.insert(erasedMemberImports).values({ tenantId, memberId: 'previous-member', emailHmac, erasedAt: DELIVERY_NOW });
  } else if (marker === 'suppression') {
    await fixture.db.insert(suppressions).values({ id: 'lifted-erasure-marker', tenantId, emailHmac, reason: 'erasure', createdAt: DELIVERY_NOW,
      liftedAt: DELIVERY_NOW, liftedBy: owner.userId });
  } else {
    const markerTenant = marker === 'other-workspace' ? 'delivery-b' : tenantId;
    await fixture.directory.directoryEvents.append(markerTenant, {
      id: `erasure-${marker}`, tenantId: markerTenant, subjectKind: 'contact', subjectId: contactId, type: 'contact_erased', actor: 'member_erasure',
      importId: null, payload: {}, occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW,
    });
  }

  const conflictingId = 'preexisting-complaint';
  if (marker === 'contact-one-click-conflict') {
    await fixture.db.insert(suppressions).values({ id: conflictingId, tenantId, email: address, emailHmac, reason: 'complaint',
      meta: { recipient: address }, sourceRef: sendId, createdAt: DELIVERY_NOW });
  }

  const path = `/u/${token}${pathSuffix}`;
  const headers = { host, origin: `https://${host}` };
  expect((await app.request(path, { method: 'POST', headers })).status).toBe(200);
  expect((await app.request(path, { method: 'POST', headers })).status).toBe(200);
  const active = await fixture.deps.suppressions.findActive(tenantId, emailHmac);
  if (active === null) throw new Error('Expected an active suppression');
  const conflicted = marker === 'contact-one-click-conflict';
  expect(active).toMatchObject({ email: marker === 'other-workspace' ? address : null, emailHmac, meta: null,
    reason: conflicted ? 'complaint' : 'unsubscribe_global', sourceRef: conflicted ? sendId : tokenId });
  expect(await fixture.deps.suppressions.isSuppressed(tenantId, emailHmac)).toBe(true);
  if (conflicted) expect(active.id).toBe(conflictingId);

  if (marker === 'contact-one-click' || marker === 'contact-one-click-lifted') {
    if (marker === 'contact-one-click-lifted') {
      expect(await fixture.deps.suppressions.lift(tenantId, { ...active, liftedAt: DELIVERY_NOW, liftedBy: owner.userId })).not.toBeNull();
      const ctx = deliveryWebhookCtx(tenantId);
      const complaints = feedbackSends.map(({ id, to }) => ({
        eventType: 'Complaint',
        mail: { messageId: id, destination: [to] },
        complaint: { timestamp: DELIVERY_NOW, complainedRecipients: [{ emailAddress: to }] },
      }));
      for (const complaint of complaints) {
        const messageId = `notification-${complaint.mail.messageId}`;
        directoryValue(await recordVerifiedMarketingSnsEnvelope(ctx, { envelope: {
          type: 'Notification', messageId, topicArn: 'topic-a', timestamp: DELIVERY_NOW, message: JSON.stringify(complaint), subscribeUrl: null,
        } }, fixture.deps));
      }
      const receipts = await fixture.deps.snsInbox.list(tenantId);
      const oldReceipt = receipts.find((receipt) => receipt.snsMessageId === `notification-${oldSend.id}`);
      const liveReceipt = receipts.find((receipt) => receipt.snsMessageId === `notification-${liveSend.id}`);
      expect(oldReceipt).toMatchObject({ status: 'pending', rawBody: expect.any(String) });
      expect(oldReceipt?.rawBody).not.toContain(address);
      expect(liveReceipt?.rawBody).toContain(liveSend.to);

      expect(directoryValue(await processMarketingSnsInbox(ctx, {
        workerId: 'feedback-worker', deadlineAt: new Date(Date.parse(DELIVERY_NOW) + 60_000).toISOString(), maxEvents: 2,
      }, fixture.deps))).toEqual({ processed: 2, retried: 0 });
      const oldEvents = await fixture.deps.events.listByRef(tenantId, 'transactional', oldSend.id);
      expect(oldEvents).toMatchObject([
        { type: 'complained', meta: { rawProviderPayload: { mail: { messageId: oldSend.id } } } },
        { type: 'suppressed_written', meta: {} },
      ]);
      expect(JSON.stringify(oldEvents.map((event) => event.meta))).not.toContain(address);
      const liveEvents = await fixture.deps.events.listByRef(tenantId, 'transactional', liveSend.id);
      expect(liveEvents.find((event) => event.type === 'complained')?.meta).toEqual({ rawProviderPayload: complaints[1] });
      expect(await fixture.deps.suppressions.findById(tenantId, active.id))
        .toMatchObject({ email: null, reason: 'unsubscribe_global', liftedBy: owner.userId });
      expect(await fixture.deps.suppressions.findActive(tenantId, emailHmac))
        .toMatchObject({ email: null, reason: 'complaint', meta: null, sourceRef: oldSend.id });
      expect(await fixture.deps.suppressions.findActive(tenantId, fixture.deps.hmac.compute(tenantId, liveSend.to)))
        .toMatchObject({ email: liveSend.to, reason: 'complaint', meta: complaints[1] });
    }
    await importMarketingCsv('suppressions', marker, `email,reason,at\n${address},complaint,${DELIVERY_NOW}`);
    const expected = { email: null, emailHmac, meta: null, reason: 'complaint', liftedAt: null };
    expect(await fixture.deps.suppressions.findActive(tenantId, emailHmac)).toMatchObject(expected);
    expect(directoryValue(await api.listMarketingSuppressions()).suppressions).toEqual(expect.arrayContaining([expect.objectContaining(expected)]));
    const { secret } = directoryValue(await api.createApiKey({ name: `Suppression reader ${marker}`, scopes: ['marketing'] }));
    const m2m = await app.request('/api/m2m/marketing/suppressions', { headers: { host, 'x-api-key': secret } });
    expect(m2m.status).toBe(200);
    expect(await m2m.json()).toMatchObject({ ok: true, data: { suppressions: expect.arrayContaining([expect.objectContaining(expected)]) } });
  }
});

it('stores and returns a key-only manual block for a previously erased address', async () => {
  const address = 'manual-erased@example.test';
  const emailHmac = fixture.deps.hmac.compute(tenantId, address);
  await fixture.db.insert(erasedMemberImports).values({ tenantId, memberId: 'manual-erased', emailHmac, erasedAt: DELIVERY_NOW });

  const saved = directoryValue(await api.addMarketingSuppression({ email: address, sourceRef: '987654321' })).suppression;

  expect(saved).toMatchObject({ email: null, emailHmac, reason: 'manual', meta: null, sourceRef: null });
  expect(await fixture.deps.suppressions.findActive(tenantId, emailHmac)).toEqual(saved);
});
