import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createEmailHmac } from '../crypto/email-hmac.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { campaignSends, emailOutbox, erasedMemberImports, marketingContacts, memberEvents, members, orders, products, suppressions, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const at = '2026-11-28T00:00:00.000Z';
const hmac = createEmailHmac(Buffer.alloc(32, 7).toString('base64'));
const tenantId = 'workspace-a';
const otherTenantId = 'workspace-b';
const supportEmail = 'support@example.org';
const payload = { kind: 'm2m-transactional', subject: 'Your receipt', text: 'Receipt details' } as const;
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_send_ownership', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values([
    { id: tenantId, slug: tenantId, name: 'Workspace', createdAt: at, supportEmail: ` ${supportEmail.toUpperCase()} ` },
    { id: otherTenantId, slug: otherTenantId, name: 'Workspace', createdAt: at },
  ]);
  await database.db.insert(members).values([
    { id: 'alice', tenantId, userId: 'u1', email: 'Alice@example.org', createdAt: at },
    { id: 'bob', tenantId, userId: 'u4', email: 'bob@example.org', createdAt: at },
    { id: 'duplicate-1', tenantId, userId: 'u2', email: 'shared@example.org', createdAt: at },
    { id: 'duplicate-2', tenantId, userId: 'u3', email: 'shared@example.org', createdAt: at },
  ]);
  await database.db.insert(marketingContacts).values([
    { id: 'contact-alice', tenantId, memberId: 'alice', email: 'alice@example.org', emailHmac: 'one', createdAt: at, updatedAt: at },
    { id: 'contact-conflict', tenantId, memberId: 'duplicate-1', email: 'bob@example.org', emailHmac: 'three', createdAt: at, updatedAt: at },
    { id: 'contact-only', tenantId, email: 'contact@example.org', emailHmac: 'two', createdAt: at, updatedAt: at },
  ]);
});

afterAll(async () => { await database?.close(); });

describe('transactional send ownership at enqueue', () => {
  it.each([
    ['alice@example.org', 'alice', 'contact-alice'],
    ['bob@example.org', 'bob', null],
    ['shared@example.org', null, null],
    ['contact@example.org', null, 'contact-only'],
    ['unknown@example.org', null, null],
  ])('resolves %s to the unambiguous member and the address contact', async (to, ownerMemberId, ownerContactId) => {
    const { db } = database;
    expect(await createEmailOutboxRepository(db).enqueue({ id: to, tenantId, to, payload, now: at, owner: { addressHmac: hmac.compute(tenantId, to) } })).toEqual({ ok: true, value: { id: to } });
    const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, to));
    expect(row).toMatchObject({ ownerMemberId, ownerContactId, ownerRecordedAt: expect.any(String), payload });
  });

  it.each([
    [null, 'contact@example.org', null, 'contact-only'],
    ['alice', 'alice@example.org', 'alice', 'contact-alice'],
    ['alice', 'bob@example.org', null, null],
  ])('verifies the consent confirmation owner %s against %s', async (memberId, to, ownerMemberId, ownerContactId) => {
    const { db } = database;
    const id = `consent-confirmation:${to}`;
    expect(await createEmailOutboxRepository(db).enqueue({ id, tenantId, to, now: at, owner: { memberId, contactId: null },
      payload: { kind: 'marketing-consent-confirmation', language: 'en', wording: 'Updates', confirmationUrl: 'https://example.org/confirm' },
    })).toEqual({ ok: true, value: { id } });
    const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, id));
    expect(row).toMatchObject({ ownerMemberId, ownerContactId, ownerRecordedAt: expect.any(String) });
  });

  it('does not infer an owner for operator mail or global mail', async () => {
    const { db } = database;
    const outbox = createEmailOutboxRepository(db);
    const to = 'alice@example.org';
    for (const scope of [tenantId, null]) {
      const id = scope ?? 'global';
      expect((await outbox.enqueue({ id, tenantId: scope, to, payload, now: at, owner: { memberId: null, contactId: null } })).ok).toBe(true);
      const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, id));
      expect(row).toMatchObject({ ownerMemberId: null, ownerContactId: null, ownerRecordedAt: scope === null ? null : expect.any(String) });
    }
  });
});

it('rejects a recorded owner contact from another tenant for both send tables', async () => {
  const { db } = database;
  const owner = { tenantId: 'workspace-b', ownerContactId: 'contact-alice', ownerRecordedAt: at, createdAt: at };
  await expect(db.insert(emailOutbox).values({ ...owner, id: 'foreign-transactional', to: 'alice@example.org', kind: payload.kind, payload, nextAttemptAt: at })).rejects.toMatchObject({ cause: { code: '23503', constraint: 'email_outbox_tenant_owner_contact_fk' } });
  await expect(db.insert(campaignSends).values({ ...owner, id: 'foreign-marketing', email: 'alice@example.org', source: 'api', subject: 'News', status: 'sent' })).rejects.toMatchObject({ cause: { code: '23503', constraint: 'campaign_sends_tenant_owner_contact_fk' } });
});

const beforeErasure = '2026-11-27T00:00:00.000Z';
const afterErasure = '2026-11-29T00:00:00.000Z';
const sendAt = '2026-11-30T00:00:00.000Z';
const refused = { ok: false, error: { code: 'suppressed', details: { reason: 'erasure' } } };

const enqueueM2m = (id: string, to: string, scope = tenantId) => createEmailOutboxRepository(database.db).enqueue({
  id, tenantId: scope, to, payload, now: sendAt, owner: { addressHmac: hmac.compute(scope, to) },
});

const recordErasure = (email: string, erasedAt = at) => database.db.insert(erasedMemberImports).values({
  memberId: `erased:${email}`, tenantId, emailHmac: hmac.compute(tenantId, email), erasedAt,
});

const recordLiftedErasure = (email: string, createdAt = at) => database.db.insert(suppressions).values({
  id: `lifted:${email}`, tenantId, reason: 'erasure', emailHmac: hmac.compute(tenantId, email),
  createdAt, liftedAt: afterErasure, liftedBy: 'staff',
});

const addLiveHolder = (id: string, email: string, scope = tenantId) => database.db.insert(members).values({
  id, tenantId: scope, userId: id, email: ` ${email.toUpperCase()} `, createdAt: at,
});

describe('transactional enqueue after address erasure', () => {
  it.each(['manual', 'unsubscribe_global'] as const)('refuses erasure evidence alongside active %s suppression', async (reason) => {
    const email = `${reason}@example.org`;
    const id = `refused-${reason}`;
    await recordErasure(email);
    await database.db.insert(suppressions).values({
      id: `active-${reason}`, tenantId, email, emailHmac: hmac.compute(tenantId, email), reason, createdAt: beforeErasure,
    });

    expect(await enqueueM2m(id, email)).toMatchObject(refused);
    expect(await database.db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, id) })).toBeUndefined();
  });

  it('refuses an address with only a lifted erasure suppression', async () => {
    const email = 'lifted-erasure@example.org';
    await recordLiftedErasure(email);
    expect(await enqueueM2m('refused-lifted', email)).toMatchObject(refused);
  });

  it('requires a live order paid strictly after the latest erasure to accept a purchase as proof', async () => {
    const email = 'purchase-address@example.org';
    const memberId = 'purchase-holder';
    const productId = 'purchase-item';
    const { db } = database;
    await recordErasure(email, beforeErasure);
    await recordLiftedErasure(email);
    await addLiveHolder(memberId, email);
    await db.insert(products).values({
      id: productId, tenantId, type: 'physical', slug: productId, title: 'Printed item', description: '',
      priceCents: 2000, currency: 'PLN', createdAt: beforeErasure,
    });
    const order = { tenantId, memberId, productId, kind: 'one_time', provider: 'simulated', amountCents: 2000,
      currency: 'PLN', createdAt: beforeErasure, status: 'paid' } as const;
    await db.insert(orders).values([
      { ...order, id: 'earlier-live-order', mode: 'live', paidAt: beforeErasure },
      { ...order, id: 'test-order', mode: 'test', paidAt: afterErasure },
      { ...order, id: 'simultaneous-live-order', mode: 'live', paidAt: at },
      { ...order, id: 'unpaid-live-order', mode: 'live', status: 'pending', createdAt: afterErasure },
    ]);
    expect.soft(await enqueueM2m('refused-purchase', email)).toMatchObject(refused);

    await db.insert(orders).values({ ...order, id: 'newer-live-order', mode: 'live', paidAt: afterErasure });
    expect(await enqueueM2m('accepted-purchase', email)).toEqual({ ok: true, value: { id: 'accepted-purchase' } });
  });

  it('requires a workspace sign-in strictly after the latest erasure to accept a sign-in as proof', async () => {
    const email = 'signin-address@example.org';
    const memberId = 'signin-holder';
    const { db } = database;
    await recordErasure(email);
    await recordLiftedErasure(email, beforeErasure);
    await addLiveHolder(memberId, email);
    const event = { tenantId, memberId, type: 'sign-in', payload: {} };
    await db.insert(memberEvents).values([
      { ...event, id: 'sign-in:earlier-session', occurredAt: beforeErasure },
      { ...event, id: 'sign-in:simultaneous-session', occurredAt: at },
      { ...event, id: 'non-sign-in', type: 'joined', occurredAt: afterErasure },
    ]);
    expect.soft(await enqueueM2m('refused-signin', email)).toMatchObject(refused);

    await db.insert(memberEvents).values({ ...event, id: 'sign-in:newer-session', occurredAt: afterErasure });
    expect(await enqueueM2m('accepted-signin', email)).toEqual({ ok: true, value: { id: 'accepted-signin' } });
  });

  it('refuses the address only in the workspace that has erasure evidence', async () => {
    const email = 'tenant-scoped-address@example.org';
    await recordErasure(email);
    expect.soft(await enqueueM2m('refused-same-workspace', email)).toMatchObject(refused);
    expect(await enqueueM2m('accepted-foreign-workspace', email, otherTenantId))
      .toEqual({ ok: true, value: { id: 'accepted-foreign-workspace' } });
  });

  it.each(['purchase', 'sign-in'] as const)('refuses %s proof from another workspace with the same member ID', async (proof) => {
    const email = `foreign-${proof}@example.org`;
    const memberId = `shared-${proof}-holder`;
    const id = `foreign-proof-${proof}`;
    const { db } = database;
    await recordErasure(email);
    await addLiveHolder(memberId, email);
    await addLiveHolder(memberId, email, otherTenantId);

    if (proof === 'purchase') {
      const productId = 'foreign-product';
      await db.insert(products).values({
        id: productId, tenantId: otherTenantId, type: 'physical', slug: productId, title: 'Printed item', description: '',
        priceCents: 2000, currency: 'PLN', createdAt: beforeErasure,
      });
      await db.insert(orders).values({
        id: 'foreign-paid-order', tenantId: otherTenantId, memberId, productId, kind: 'one_time', provider: 'simulated',
        amountCents: 2000, currency: 'PLN', createdAt: afterErasure, status: 'paid', mode: 'live', paidAt: afterErasure,
      });
    } else {
      await db.insert(memberEvents).values({
        id: 'sign-in:foreign-session', tenantId: otherTenantId, memberId, type: 'sign-in', occurredAt: afterErasure, payload: {},
      });
    }

    expect(await enqueueM2m(id, email)).toMatchObject(refused);
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, id) })).toBeUndefined();
  });

  it('accepts the workspace support address but refuses other addresses with erasure evidence', async () => {
    const email = 'non-support@example.org';
    await recordErasure(email);
    await recordErasure(supportEmail);
    expect.soft(await enqueueM2m('refused-non-support', email)).toMatchObject(refused);
    expect(await enqueueM2m('accepted-support', supportEmail)).toEqual({ ok: true, value: { id: 'accepted-support' } });
  });
});
