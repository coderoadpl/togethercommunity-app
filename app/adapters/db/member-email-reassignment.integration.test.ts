import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  emailChangedNotice, maskEmailAddress, ok, orderSchema, prerenderedTransactionalPayload, type StripeSubscriptionSnapshot,
} from '#core/domain/index.js';

import {
  changeMemberEmail,
  createOrRenewGrant,
  fulfillStripeWebhook,
  grantProductToMember,
  m2mAdoptStripeSubscription,
  transferMemberAccess,
  type Ctx,
  type EmailChangeNotice,
  type ImportUsersMutation,
  type MemberEmailReassignmentDeps,
} from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';
import { workspaceOnlyPaymentSource } from '#core/server/testing/payment-source-fake.js';

import { createAccountEmailChangeRepository } from './account-email-change.js';
import { createEntitlementSubjectReader } from './entitlement-subjects.js';
import { captureMemberSignInBinding, recordMemberSignIn } from './member-events.js';
import { createMemberEmailReassignmentTransaction } from './member-email-reassignment.js';
import { createPaymentTransactionPort } from './payment-transaction.js';
import {
  createMemberRepository,
  createMemberSubscriptionRepository,
  createOrderRepository,
  createPaymentRefundRepository,
  createProcessedPaymentEventRepository,
  createProductGrantRepository,
  createProductRepository,
  createTenantRepository,
} from './repositories.js';
import * as dbSchema from './schema.js';
import { createStripeWebhookOwnershipReader } from './stripe-webhook-ownership.js';
import { createSubscriptionAdoptionTransaction } from './subscription-adoption.js';
import { createTestDatabase } from './test-database-name.js';
import { createImportUsersRepository } from './users-import.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const NOW = '2026-12-20T12:00:00.000Z';
const PAST = '2026-01-01T00:00:00.000Z';
const SOON = '2027-01-20T00:00:00.000Z';
const LATER = '2027-06-01T00:00:00.000Z';
const TENANT = 'tenant-reassign';
const NEIGHBOUR = 'tenant-reassign-neighbour';
const OWNER = 'user-reassign-owner';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;

const ctxFor = (tenantId: string): Ctx => ({
  identity: {
    userId: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null,
    tenantAccess: 'staff', tenantId, tenantSlug: tenantId, tenantName: 'Workspace', staffRole: 'owner',
    memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null,
    memberVideoAutoplay: false,
  },
  capabilities: ['member:email:reassign'],
});

const depsOf = (afterAccountLookup: () => Promise<void> = async () => undefined): MemberEmailReassignmentDeps => ({
  memberEmailReassignment: createMemberEmailReassignmentTransaction(database.db, (tx) => ({
    ensureUser: async (email) => {
      const [existing] = await tx.select({ id: dbSchema.user.id }).from(dbSchema.user).where(eq(dbSchema.user.email, email));
      await afterAccountLookup();
      if (existing !== undefined) return { userId: existing.id, created: false };
      const userId = `user-created-${++sequence}`;
      await tx.insert(dbSchema.user).values({ id: userId, name: '', email, emailVerified: false });
      return { userId, created: true };
    },
  })),
  tenants: createTenantRepository(database.db),
  dispatchEmail: () => undefined,
  clock: { nowIso: () => NOW },
  ids: { nextId: () => `id-${++sequence}` },
});

const seedMember = async (key: string, options: { tenantId?: string; emailVerified?: boolean } = {}) => {
  const tenantId = options.tenantId ?? TENANT;
  const userId = `user-${key}`;
  const email = `${key}@example.test`;
  await database.db.insert(dbSchema.user).values({ id: userId, name: key, email, emailVerified: options.emailVerified ?? true })
    .onConflictDoNothing();
  await database.db.insert(dbSchema.members).values({ id: `member-${key}`, tenantId, userId, email, createdAt: NOW });
  return { userId, email, memberId: `member-${key}` };
};

const grant = async (memberId: string, productId: string, window: { mode?: 'live' | 'test'; startsAt?: string; expiresAt?: string | null; tenantId?: string }) => {
  const id = `grant-${memberId}-${productId}-${window.mode ?? 'live'}`;
  await database.db.insert(dbSchema.productGrants).values({
    id, tenantId: window.tenantId ?? TENANT, memberId, productId, mode: window.mode ?? 'live', source: 'stripe',
    startsAt: window.startsAt ?? PAST, expiresAt: window.expiresAt ?? null, createdAt: PAST,
  });
  return id;
};

const grantsOf = async (memberId: string) => database.db
  .select({ productId: dbSchema.productGrants.productId, mode: dbSchema.productGrants.mode, startsAt: dbSchema.productGrants.startsAt, expiresAt: dbSchema.productGrants.expiresAt })
  .from(dbSchema.productGrants)
  .where(and(eq(dbSchema.productGrants.tenantId, TENANT), eq(dbSchema.productGrants.memberId, memberId)))
  .orderBy(dbSchema.productGrants.productId);

const originsOf = async (memberId: string) => database.db
  .select({ productId: dbSchema.productGrants.productId, source: dbSchema.productGrants.source, origin: dbSchema.productGrants.transferredFromMemberId })
  .from(dbSchema.productGrants)
  .where(and(eq(dbSchema.productGrants.tenantId, TENANT), eq(dbSchema.productGrants.memberId, memberId)))
  .orderBy(dbSchema.productGrants.productId);

const grantEventsOf = async (memberId: string) => {
  const rows = await database.db
    .select({ id: dbSchema.productGrants.id, productId: dbSchema.productGrants.productId, revision: dbSchema.productGrants.eventRevision })
    .from(dbSchema.productGrants)
    .where(and(eq(dbSchema.productGrants.tenantId, TENANT), eq(dbSchema.productGrants.memberId, memberId)))
    .orderBy(dbSchema.productGrants.productId);
  const events = await database.db.select({ id: dbSchema.memberEvents.id, payload: dbSchema.memberEvents.payload })
    .from(dbSchema.memberEvents)
    .where(and(eq(dbSchema.memberEvents.tenantId, TENANT), eq(dbSchema.memberEvents.memberId, memberId), eq(dbSchema.memberEvents.type, 'grant')));
  return rows.map(({ id, productId, revision }) => ({
    productId,
    revision,
    events: events.filter((event) => event.payload['grantId'] === id).map((event) => ({
      atRowRevision: event.id === `grant-transition:${JSON.stringify([TENANT, id, revision])}`,
      source: event.payload['source'],
    })),
  }));
};

const memberRow = async (memberId: string, tenantId = TENANT) => (await database.db
  .select({
    userId: dbSchema.members.userId,
    email: dbSchema.members.email,
    incarnation: sql<string>`${dbSchema.members}."sign_in_incarnation"::text`,
  })
  .from(dbSchema.members)
  .where(and(eq(dbSchema.members.tenantId, tenantId), eq(dbSchema.members.id, memberId))))[0];

const auditRows = async () => database.db.select().from(dbSchema.tenantAuditEvents).where(eq(dbSchema.tenantAuditEvents.tenantId, TENANT));

const queuedNotices = async (addresses: readonly string[]) => {
  const rows = await database.db
    .select({ to: dbSchema.emailOutbox.to, memberId: dbSchema.emailOutbox.ownerMemberId, status: dbSchema.emailOutbox.status })
    .from(dbSchema.emailOutbox)
    .where(and(eq(dbSchema.emailOutbox.tenantId, TENANT), inArray(dbSchema.emailOutbox.to, [...addresses])));
  return rows.sort((a, b) => addresses.indexOf(a.to) - addresses.indexOf(b.to));
};

const accountEmail = async (userId: string) =>
  (await database.db.select({ email: dbSchema.user.email }).from(dbSchema.user).where(eq(dbSchema.user.id, userId)))[0]?.email;

beforeAll(async () => {
  database = await createTestDatabase('together_member_email_reassignment', baseDatabaseUrl);
  await database.db.insert(dbSchema.tenants).values([
    { id: TENANT, slug: 'reassign', name: 'Reassign', createdAt: NOW },
    { id: NEIGHBOUR, slug: 'reassign-neighbour', name: 'Neighbour', createdAt: NOW },
  ]);
  await database.db.insert(dbSchema.user).values({ id: OWNER, name: 'Owner', email: 'owner@example.test', emailVerified: true });
  await database.db.insert(dbSchema.tenantAdmins).values({ id: 'admin-owner', tenantId: TENANT, userId: OWNER, role: 'owner' });
  await database.db.insert(dbSchema.products).values(['course', 'club', 'guide'].flatMap((id) => [TENANT, NEIGHBOUR].map((tenantId) => ({
    id, tenantId, slug: id, title: id, description: '', priceCents: 1000, currency: 'EUR', createdAt: NOW,
  }))));
  await database.db.insert(dbSchema.productPrices).values({
    id: 'price-club', tenantId: TENANT, productId: 'club', kind: 'recurring', interval: 'month', amountCents: 900, currency: 'EUR', active: true, createdAt: NOW,
  });
}, 60_000);

afterAll(async () => {
  await database?.close();
});

describe('changeMemberEmail', () => {
  it('re-points the membership to the new account, locks the old account out and leaves the global address alone', async () => {
    const ada = await seedMember('ada');
    await database.db.insert(dbSchema.members).values({ id: 'member-ada-n', tenantId: NEIGHBOUR, userId: ada.userId, email: ada.email, createdAt: NOW });
    await database.db.insert(dbSchema.user).values({ id: 'user-ada-next', name: '', email: 'ada.next@example.test', emailVerified: true });
    await database.db.insert(dbSchema.session).values({ id: 'session-ada', token: 'token-ada', userId: ada.userId, expiresAt: new Date(LATER), updatedAt: new Date(NOW) });
    const binding = await captureMemberSignInBinding(database.db, TENANT, ada.userId);
    if (binding === null) throw new Error('Missing fixture sign-in binding');
    await recordMemberSignIn(database.db, TENANT, { userId: ada.userId, emailVerified: true, sessionId: 'session-ada', occurredAt: NOW, proof: { sessionId: 'session-ada', binding } });
    const courseGrant = await grant(ada.memberId, 'course', {});
    const before = await memberRow(ada.memberId);

    const result = await changeMemberEmail(ctxFor(TENANT), { memberId: ada.memberId, email: ' ADA.NEXT@example.test ', reason: 'Typo at checkout' }, depsOf());

    expect(result).toEqual({ ok: true, value: { memberId: ada.memberId } });
    const after = await memberRow(ada.memberId);
    expect(after).toMatchObject({ userId: 'user-ada-next', email: 'ada.next@example.test' });
    expect(after?.incarnation).not.toBe(before?.incarnation);
    expect(await database.db.select().from(dbSchema.memberSignInProofs).where(eq(dbSchema.memberSignInProofs.memberId, ada.memberId))).toEqual([]);
    expect(await captureMemberSignInBinding(database.db, TENANT, ada.userId)).toBeNull();
    expect(await captureMemberSignInBinding(database.db, TENANT, 'user-ada-next')).toMatchObject({ memberId: ada.memberId, userId: 'user-ada-next' });
    const entitlement = await createEntitlementSubjectReader(database.db).readInSnapshot(async (reads) => ({
      oldMember: await reads.findMemberByUser(TENANT, ada.userId),
      oldSignedIn: await reads.hasSignedIn(TENANT, ada.memberId, ada.userId),
      newMember: await reads.findMemberByUser(TENANT, 'user-ada-next'),
    }));
    expect(entitlement).toMatchObject({ oldMember: null, oldSignedIn: false, newMember: { id: ada.memberId } });
    expect(await accountEmail(ada.userId)).toBe(ada.email);
    expect(await memberRow('member-ada-n', NEIGHBOUR)).toMatchObject({ userId: ada.userId, email: ada.email });
    expect((await grantsOf(ada.memberId)).map(({ productId }) => productId)).toEqual(['course']);
    expect(await database.db.select({ id: dbSchema.productGrants.id }).from(dbSchema.productGrants).where(eq(dbSchema.productGrants.id, courseGrant))).toHaveLength(1);

    const audit = (await auditRows()).filter((row) => row.subjectMemberId === ada.memberId);
    expect(audit).toMatchObject([{ kind: 'member.email_changed', actorUserId: OWNER, reason: 'Typo at checkout', relatedMemberId: null }]);
    expect(JSON.stringify(audit)).not.toContain('ada@example.test');
    expect(JSON.stringify(audit)).not.toContain('ada.next@example.test');
    expect(await queuedNotices([ada.email, 'ada.next@example.test'])).toEqual([
      { to: ada.email, memberId: ada.memberId, status: 'queued' },
      { to: 'ada.next@example.test', memberId: ada.memberId, status: 'queued' },
    ]);
  });

  it('creates the account when the address is new to the platform', async () => {
    const bea = await seedMember('bea');

    const result = await changeMemberEmail(ctxFor(TENANT), { memberId: bea.memberId, email: 'bea.fresh@example.test' }, depsOf());

    expect(result).toEqual({ ok: true, value: { memberId: bea.memberId } });
    const after = await memberRow(bea.memberId);
    expect(after?.email).toBe('bea.fresh@example.test');
    expect(after?.userId).not.toBe(bea.userId);
  });

  it('refuses an address that already has a membership here and an account that holds a staff seat', async () => {
    const cyd = await seedMember('cyd');
    const dee = await seedMember('dee');
    await database.db.insert(dbSchema.user).values({ id: 'user-staff', name: '', email: 'staff@example.test', emailVerified: true });
    await database.db.insert(dbSchema.tenantAdmins).values({ id: 'admin-staff', tenantId: TENANT, userId: 'user-staff', role: 'admin' });
    const before = await memberRow(cyd.memberId);
    const auditBefore = (await auditRows()).length;

    const taken = await changeMemberEmail(ctxFor(TENANT), { memberId: cyd.memberId, email: dee.email }, depsOf());
    const staff = await changeMemberEmail(ctxFor(TENANT), { memberId: cyd.memberId, email: 'staff@example.test' }, depsOf());
    const owner = await changeMemberEmail(ctxFor(TENANT), { memberId: cyd.memberId, email: 'owner@example.test' }, depsOf());

    expect(taken).toMatchObject({ ok: false, error: { code: 'member_email_exists' } });
    expect(staff).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'staff' } } });
    expect(owner).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'self' } } });
    expect(await memberRow(cyd.memberId)).toEqual(before);
    expect(await auditRows()).toHaveLength(auditBefore);
  });

  it('refuses a member of another workspace and an erased member', async () => {
    const eve = await seedMember('eve', { tenantId: NEIGHBOUR });
    await database.db.insert(dbSchema.members).values({ id: 'member-gone', tenantId: TENANT, userId: 'deleted:member-gone', email: 'deleted-member@anonymized.invalid', createdAt: NOW, deletedAt: NOW });

    const foreign = await changeMemberEmail(ctxFor(TENANT), { memberId: eve.memberId, email: 'eve.next@example.test' }, depsOf());
    const erased = await changeMemberEmail(ctxFor(TENANT), { memberId: 'member-gone', email: 'gone.next@example.test' }, depsOf());

    expect(foreign).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(erased).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'erased' } } });
    expect(await memberRow(eve.memberId, NEIGHBOUR)).toMatchObject({ email: eve.email });
    expect(await database.db.select().from(dbSchema.user).where(eq(dbSchema.user.email, 'eve.next@example.test'))).toEqual([]);
  });
});

describe('transferMemberAccess', () => {
  it('moves every current grant to the receiving member, reuses an expired receiving row and leaves the source a member', async () => {
    const fay = await seedMember('fay');
    const gil = await seedMember('gil');
    await grant(fay.memberId, 'course', { expiresAt: LATER });
    await grant(fay.memberId, 'club', { mode: 'test', startsAt: NOW, expiresAt: SOON });
    await grant(fay.memberId, 'guide', { expiresAt: PAST });
    await grant(gil.memberId, 'course', { expiresAt: PAST });

    const result = await transferMemberAccess(ctxFor(TENANT), { memberId: fay.memberId, email: gil.email, reason: 'Gift to a colleague' }, depsOf());

    expect(result).toEqual({ ok: true, value: { fromMemberId: fay.memberId, toMemberId: gil.memberId, createdMember: false, movedGrants: 2 } });
    expect(await grantsOf(gil.memberId)).toEqual([
      { productId: 'club', mode: 'test', startsAt: NOW, expiresAt: SOON },
      { productId: 'course', mode: 'live', startsAt: PAST, expiresAt: LATER },
    ]);
    expect(await originsOf(gil.memberId)).toEqual([
      { productId: 'club', source: 'manual', origin: fay.memberId },
      { productId: 'course', source: 'manual', origin: fay.memberId },
    ]);
    expect(await database.db.select({ id: dbSchema.productGrants.id }).from(dbSchema.productGrants)
      .where(and(eq(dbSchema.productGrants.memberId, gil.memberId), eq(dbSchema.productGrants.productId, 'course'))))
      .toEqual([{ id: `grant-${gil.memberId}-course-live` }]);
    expect(await grantsOf(fay.memberId)).toEqual([
      { productId: 'club', mode: 'test', startsAt: NOW, expiresAt: NOW },
      { productId: 'course', mode: 'live', startsAt: PAST, expiresAt: NOW },
      { productId: 'guide', mode: 'live', startsAt: PAST, expiresAt: PAST },
    ]);
    expect(await memberRow(fay.memberId)).toMatchObject({ userId: fay.userId, email: fay.email });
    const audit = (await auditRows()).filter((row) => row.subjectMemberId === fay.memberId);
    expect(audit).toMatchObject([{ kind: 'member.access_transferred', relatedMemberId: gil.memberId, reason: 'Gift to a colleague' }]);
    expect(JSON.stringify(audit)).not.toContain(gil.email);
    const events = await database.db.select({ memberId: dbSchema.memberEvents.memberId, type: dbSchema.memberEvents.type })
      .from(dbSchema.memberEvents)
      .where(and(eq(dbSchema.memberEvents.tenantId, TENANT), sql`${dbSchema.memberEvents.memberId} in (${fay.memberId}, ${gil.memberId})`));
    expect(events.filter(({ memberId }) => memberId === fay.memberId).map(({ type }) => type).sort()).toEqual(['revoke', 'revoke']);
    expect(events.filter(({ memberId }) => memberId === gil.memberId).map(({ type }) => type)).toEqual(['grant', 'grant']);
    expect(await grantEventsOf(gil.memberId)).toEqual([
      { productId: 'club', revision: 0, events: [{ atRowRevision: true, source: 'manual' }] },
      { productId: 'course', revision: 1, events: [{ atRowRevision: true, source: 'manual' }] },
    ]);
  });

  it.each([
    ['a manual grant', { source: 'manual', mode: 'live', expiresAt: null }],
    ['a payment-backed grant', { source: 'stripe', mode: 'live', expiresAt: SOON }],
    ['a grant in the other mode', { source: 'stripe', mode: 'test', expiresAt: null }],
  ] as const)('refuses the whole transfer when the receiving member holds %s for a moved product', async (_case, held) => {
    const key = `${held.source}-${held.mode}`;
    const giver = await seedMember(`giver-${key}`);
    const taker = await seedMember(`taker-${key}`);
    await grant(giver.memberId, 'guide', {});
    await grant(giver.memberId, 'course', { expiresAt: LATER });
    await database.db.insert(dbSchema.productGrants).values({
      id: `held-${key}`, tenantId: TENANT, memberId: taker.memberId, productId: 'course', mode: held.mode, source: held.source,
      startsAt: PAST, expiresAt: held.expiresAt, createdAt: PAST,
    });
    const giverBefore = await grantsOf(giver.memberId);
    const takerBefore = await grantsOf(taker.memberId);
    const auditBefore = (await auditRows()).length;

    const result = await transferMemberAccess(ctxFor(TENANT), { memberId: giver.memberId, email: taker.email }, depsOf());

    expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'recipient_access' } } });
    expect(await grantsOf(giver.memberId)).toEqual(giverBefore);
    expect(await grantsOf(taker.memberId)).toEqual(takerBefore);
    expect(await originsOf(taker.memberId)).toEqual([{ productId: 'course', source: held.source, origin: null }]);
    expect(await auditRows()).toHaveLength(auditBefore);
  });

  it('refuses the whole transfer when the receiving member has an open subscription for a moved product', async () => {
    const hal = await seedMember('hal');
    const ivy = await seedMember('ivy');
    await grant(hal.memberId, 'club', {});
    await database.db.insert(dbSchema.memberSubscriptions).values({
      id: 'sub-ivy', tenantId: TENANT, memberId: ivy.memberId, productId: 'club', priceId: 'price-club', provider: 'stripe',
      providerSubscriptionId: 'sub_ivy', status: 'past_due', currentPeriodEnd: SOON, createdAt: NOW, updatedAt: NOW,
    });
    const auditBefore = (await auditRows()).length;

    const result = await transferMemberAccess(ctxFor(TENANT), { memberId: hal.memberId, email: ivy.email }, depsOf());

    expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'recipient_subscription' } } });
    expect(await grantsOf(hal.memberId)).toEqual([{ productId: 'club', mode: 'live', startsAt: PAST, expiresAt: null }]);
    expect(await grantsOf(ivy.memberId)).toEqual([]);
    expect(await auditRows()).toHaveLength(auditBefore);
  });

  it('refuses to move a test grant onto an expired live row of the receiving member', async () => {
    const oda = await seedMember('oda');
    const pia = await seedMember('pia');
    await grant(oda.memberId, 'course', { mode: 'test' });
    await grant(pia.memberId, 'course', { expiresAt: PAST });

    expect(await transferMemberAccess(ctxFor(TENANT), { memberId: oda.memberId, email: pia.email }, depsOf()))
      .toMatchObject({ ok: false, error: { details: { reason: 'recipient_live_record' } } });
    expect(await grantsOf(oda.memberId)).toEqual([{ productId: 'course', mode: 'test', startsAt: PAST, expiresAt: null }]);
    expect(await originsOf(pia.memberId)).toEqual([{ productId: 'course', source: 'stripe', origin: null }]);
  });

  it('keeps the first holder as the origin along a chain of transfers', async () => {
    const quin = await seedMember('quin');
    const ross = await seedMember('ross');
    const sam = await seedMember('sam');
    await grant(quin.memberId, 'course', {});

    expect(await transferMemberAccess(ctxFor(TENANT), { memberId: quin.memberId, email: ross.email }, depsOf())).toMatchObject({ ok: true });
    expect(await transferMemberAccess(ctxFor(TENANT), { memberId: ross.memberId, email: sam.email }, depsOf())).toMatchObject({ ok: true });

    expect(await originsOf(ross.memberId)).toEqual([{ productId: 'course', source: 'manual', origin: quin.memberId }]);
    expect(await originsOf(sam.memberId)).toEqual([{ productId: 'course', source: 'manual', origin: quin.memberId }]);
    expect((await grantsOf(sam.memberId)).map(({ expiresAt }) => expiresAt)).toEqual([null]);
  });

  it('adds the receiving address as a new member when nobody here uses it', async () => {
    const jon = await seedMember('jon');
    await grant(jon.memberId, 'guide', {});

    const result = await transferMemberAccess(ctxFor(TENANT), { memberId: jon.memberId, email: 'jon.partner@example.test' }, depsOf());

    if (!result.ok) throw new Error(result.error.message);
    expect(result.value).toMatchObject({ fromMemberId: jon.memberId, createdMember: true, movedGrants: 1 });
    expect(await memberRow(result.value.toMemberId)).toMatchObject({ email: 'jon.partner@example.test' });
    expect(await grantsOf(result.value.toMemberId)).toEqual([{ productId: 'guide', mode: 'live', startsAt: PAST, expiresAt: null }]);
  });

  it('refuses access backed by an open subscription and rolls everything back', async () => {
    const kim = await seedMember('kim');
    await grant(kim.memberId, 'course', {});
    await grant(kim.memberId, 'club', {});
    await database.db.insert(dbSchema.memberSubscriptions).values({
      id: 'sub-kim', tenantId: TENANT, memberId: kim.memberId, productId: 'club', priceId: 'price-club', provider: 'stripe',
      providerSubscriptionId: 'sub_kim', status: 'canceled', currentPeriodEnd: SOON, createdAt: NOW, updatedAt: NOW,
    });
    const auditBefore = (await auditRows()).length;

    const result = await transferMemberAccess(ctxFor(TENANT), { memberId: kim.memberId, email: 'kim.partner@example.test' }, depsOf());

    expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'subscription' } } });
    expect((await grantsOf(kim.memberId)).map(({ expiresAt }) => expiresAt)).toEqual([null, null]);
    expect(await database.db.select().from(dbSchema.members).where(eq(dbSchema.members.email, 'kim.partner@example.test'))).toEqual([]);
    expect(await auditRows()).toHaveLength(auditBefore);
  });

  it('refuses a source without current access and a receiving staff account', async () => {
    const lou = await seedMember('lou');
    const max = await seedMember('max');
    await grant(max.memberId, 'course', {});

    expect(await transferMemberAccess(ctxFor(TENANT), { memberId: lou.memberId, email: 'lou.partner@example.test' }, depsOf()))
      .toMatchObject({ ok: false, error: { details: { reason: 'nothing_to_transfer' } } });
    expect(await transferMemberAccess(ctxFor(TENANT), { memberId: max.memberId, email: 'owner@example.test' }, depsOf()))
      .toMatchObject({ ok: false, error: { details: { reason: 'self' } } });
    expect(await grantsOf(max.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: null }]);
  });

  it('does not reach a member of another workspace', async () => {
    const ned = await seedMember('ned', { tenantId: NEIGHBOUR });
    await grant(ned.memberId, 'course', { tenantId: NEIGHBOUR });

    expect(await transferMemberAccess(ctxFor(TENANT), { memberId: ned.memberId, email: 'ned.partner@example.test' }, depsOf()))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });
    const neighbourGrants = await database.db.select({ expiresAt: dbSchema.productGrants.expiresAt }).from(dbSchema.productGrants)
      .where(and(eq(dbSchema.productGrants.tenantId, NEIGHBOUR), eq(dbSchema.productGrants.memberId, ned.memberId)));
    expect(neighbourGrants).toEqual([{ expiresAt: null }]);
  });
});

describe('notices of a staff reassignment', () => {
  const UNQUEUEABLE = 'unqueueable';

  beforeAll(async () => {
    await database.db.execute(sql`
      alter table ${dbSchema.emailOutbox} add constraint "refuse_unqueueable" check ("to" not like ${sql.raw(`'%${UNQUEUEABLE}%'`)}) not valid
    `);
  });

  afterAll(async () => {
    await database.db.execute(sql`alter table ${dbSchema.emailOutbox} drop constraint "refuse_unqueueable"`);
  });

  const actions = [
    ['an email change', 'change', changeMemberEmail],
    ['an access transfer', 'transfer', transferMemberAccess],
  ] as const;

  const storedStateAround = async (memberId: string, key: string) => ({
    member: await memberRow(memberId),
    grants: await grantsOf(memberId),
    accounts: await database.db.select({ email: dbSchema.user.email }).from(dbSchema.user).where(like(dbSchema.user.email, `${key}%`)),
    memberships: await database.db.select({ email: dbSchema.members.email }).from(dbSchema.members).where(like(dbSchema.members.email, `${key}%`)),
    memberEvents: await database.db.select({ type: dbSchema.memberEvents.type }).from(dbSchema.memberEvents).where(eq(dbSchema.memberEvents.memberId, memberId)),
    audit: (await auditRows()).filter((row) => row.subjectMemberId === memberId),
    outbox: await database.db.select({ to: dbSchema.emailOutbox.to }).from(dbSchema.emailOutbox).where(like(dbSchema.emailOutbox.to, `${key}%`)),
  });

  describe.each(actions)('%s', (_name, key, action) => {
    it.each([
      ['old', `${key}-old-${UNQUEUEABLE}`, `${key}-old-next@example.test`],
      ['new', `${key}-new`, `${key}-new-${UNQUEUEABLE}@example.test`],
    ])('stores nothing when the notice to the %s address cannot be queued', async (side, memberKey, email) => {
      const source = await seedMember(memberKey);
      await grant(source.memberId, 'course', { expiresAt: LATER });
      const before = await storedStateAround(source.memberId, `${key}-${side}`);
      const dispatchEmail = vi.fn();

      const result = await action(ctxFor(TENANT), { memberId: source.memberId, email }, { ...depsOf(), dispatchEmail });

      expect(await storedStateAround(source.memberId, `${key}-${side}`)).toEqual(before);
      expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
      expect(dispatchEmail).not.toHaveBeenCalled();
    });

    it('has both notices queued once the change is stored, even when the process stops right after the commit', async () => {
      const source = await seedMember(`${key}-stopped`);
      await grant(source.memberId, 'course', { expiresAt: LATER });
      const email = `${key}-stopped-next@example.test`;
      const deps = depsOf();
      const stoppingAfterCommit: MemberEmailReassignmentDeps = {
        ...deps,
        memberEmailReassignment: {
          run: async (tenantId, operation) => {
            const committed = await deps.memberEmailReassignment.run(tenantId, operation);
            throw new Error(`stopped after commit: ${committed.ok}`);
          },
        },
      };

      await expect(action(ctxFor(TENANT), { memberId: source.memberId, email }, stoppingAfterCommit)).rejects.toThrow('stopped after commit: true');

      const [receiver] = await database.db.select({ id: dbSchema.members.id }).from(dbSchema.members)
        .where(and(eq(dbSchema.members.tenantId, TENANT), eq(dbSchema.members.email, email)));
      expect(receiver).toBeDefined();
      expect(await queuedNotices([source.email, email])).toEqual([
        { to: source.email, memberId: source.memberId, status: 'queued' },
        { to: email, memberId: receiver?.id, status: 'queued' },
      ]);
    });
  });
});

describe('refund follow-through for transferred access', () => {
  it('revokes the moved grant at every later holder and nothing else', async () => {
    const tia = await seedMember('tia');
    const uma = await seedMember('uma');
    const val = await seedMember('val');
    const wes = await seedMember('wes');
    await grant(tia.memberId, 'course', {});
    await grant(tia.memberId, 'guide', {});
    await grant(wes.memberId, 'course', {});
    expect(await transferMemberAccess(ctxFor(TENANT), { memberId: tia.memberId, email: uma.email }, depsOf())).toMatchObject({ ok: true });
    await grant(uma.memberId, 'club', {});
    expect(await transferMemberAccess(ctxFor(TENANT), { memberId: uma.memberId, email: val.email }, depsOf())).toMatchObject({ ok: true });
    const refunds = createPaymentRefundRepository(database.db);

    const revoked = await refunds.revokeTransferredAccess(TENANT, { originMemberId: tia.memberId, productId: 'course', mode: 'live', at: SOON, keep: 0 });

    expect(revoked).toBe(1);
    expect(await grantsOf(val.memberId)).toEqual([
      { productId: 'club', mode: 'live', startsAt: PAST, expiresAt: null },
      { productId: 'course', mode: 'live', startsAt: PAST, expiresAt: SOON },
      { productId: 'guide', mode: 'live', startsAt: PAST, expiresAt: null },
    ]);
    expect(await grantsOf(wes.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: null }]);
    expect(await refunds.revokeTransferredAccess(TENANT, { originMemberId: tia.memberId, productId: 'course', mode: 'test', at: SOON, keep: 0 })).toBe(0);
    expect(await refunds.revokeTransferredAccess(TENANT, { originMemberId: tia.memberId, productId: 'course', mode: 'live', at: SOON, keep: 0 })).toBe(0);
  });

  it('leaves a grant held by the origin member untouched even when it names that member as its origin', async () => {
    const yul = await seedMember('yul');
    await database.db.insert(dbSchema.productGrants).values({
      id: 'grant-yul-own', tenantId: TENANT, memberId: yul.memberId, productId: 'course', mode: 'live', source: 'manual',
      startsAt: PAST, expiresAt: null, transferredFromMemberId: yul.memberId, createdAt: PAST,
    });

    expect(await createPaymentRefundRepository(database.db)
      .revokeTransferredAccess(TENANT, { originMemberId: yul.memberId, productId: 'course', mode: 'live', at: SOON, keep: 0 })).toBe(0);
    expect(await grantsOf(yul.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: null }]);
  });

  it('leaves grants of another workspace with the same origin member and product untouched', async () => {
    const yara = await seedMember('yara');
    await seedMember('yara', { tenantId: NEIGHBOUR });
    const zed = await seedMember('zed');
    const zoe = await seedMember('zoe', { tenantId: NEIGHBOUR });
    const moved = (tenantId: string, memberId: string) => ({
      id: 'grant-moved-from-yara', tenantId, memberId, productId: 'course', mode: 'live' as const, source: 'manual' as const,
      startsAt: PAST, expiresAt: null, transferredFromMemberId: yara.memberId, createdAt: PAST,
    });
    await database.db.insert(dbSchema.productGrants).values([moved(TENANT, zed.memberId), moved(NEIGHBOUR, zoe.memberId)]);

    expect(await createPaymentRefundRepository(database.db)
      .revokeTransferredAccess(TENANT, { originMemberId: yara.memberId, productId: 'course', mode: 'live', at: SOON, keep: 0 })).toBe(1);

    expect(await database.db
      .select({ tenantId: dbSchema.productGrants.tenantId, expiresAt: dbSchema.productGrants.expiresAt, origin: dbSchema.productGrants.transferredFromMemberId })
      .from(dbSchema.productGrants)
      .where(eq(dbSchema.productGrants.id, 'grant-moved-from-yara'))
      .orderBy(dbSchema.productGrants.tenantId)).toEqual([
      { tenantId: TENANT, expiresAt: SOON, origin: yara.memberId },
      { tenantId: NEIGHBOUR, expiresAt: null, origin: yara.memberId },
    ]);
  });
});

describe('own acquisition after a transfer', () => {
  const refundOf = (originMemberId: string) => createPaymentRefundRepository(database.db)
    .revokeTransferredAccess(TENANT, { originMemberId, productId: 'course', mode: 'live', at: SOON, keep: 0 });

  const buy = (memberId: string, expiresAt: string | null) => createOrRenewGrant(
    TENANT,
    { memberId, productId: 'course', expiresAt, source: 'stripe' },
    { grants: createProductGrantRepository(database.db), ids: { nextId: () => `id-${++sequence}` }, clock: { nowIso: () => NOW } },
  );

  const transferred = async (fromMemberId: string, email: string) =>
    expect(await transferMemberAccess(ctxFor(TENANT), { memberId: fromMemberId, email }, depsOf())).toMatchObject({ ok: true });

  it('keeps access the receiver bought for the same window after a refund of the origin order', async () => {
    const abe = await seedMember('abe');
    const bo = await seedMember('bo');
    await grant(abe.memberId, 'course', {});
    await transferred(abe.memberId, bo.email);

    await buy(bo.memberId, null);

    expect(await originsOf(bo.memberId)).toEqual([{ productId: 'course', source: 'manual', origin: null }]);
    expect(await refundOf(abe.memberId)).toBe(0);
    expect(await grantsOf(bo.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: null }]);
  });

  it('keeps access the receiver bought for a new window after a refund of the origin order', async () => {
    const cal = await seedMember('cal');
    const dot = await seedMember('dot');
    await grant(cal.memberId, 'course', { expiresAt: SOON });
    await transferred(cal.memberId, dot.email);

    await buy(dot.memberId, LATER);

    expect(await refundOf(cal.memberId)).toBe(0);
    expect(await grantsOf(dot.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: LATER }]);
  });

  it('keeps access staff granted to the receiver after a refund of the origin order', async () => {
    const eli = await seedMember('eli');
    const flo = await seedMember('flo');
    await grant(eli.memberId, 'course', { expiresAt: SOON });
    await transferred(eli.memberId, flo.email);
    const ctx: Ctx = { ...ctxFor(TENANT), capabilities: ['member:grant:write'] };

    const granted = await grantProductToMember(ctx, { memberId: flo.memberId, productId: 'course', expiresAt: LATER }, {
      members: createMemberRepository(database.db),
      products: createProductRepository(database.db),
      grants: createProductGrantRepository(database.db),
      ids: { nextId: () => `id-${++sequence}` },
      clock: { nowIso: () => NOW },
    });

    expect(granted).toMatchObject({ ok: true, value: { renewed: true } });
    expect(await refundOf(eli.memberId)).toBe(0);
    expect(await grantsOf(flo.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: LATER }]);
  });

  it('keeps access an import gave the receiver after a refund of the origin order', async () => {
    const gus = await seedMember('gus');
    const hap = await seedMember('hap');
    await database.db.insert(dbSchema.tenantApiKeys).values({
      id: 'import-key-reassign', tenantId: TENANT, name: 'Import', keyHash: 'reassign-import-key-hash', scopes: ['import:users'], createdAt: NOW,
    });
    const imports = createImportUsersRepository(database.db);
    const imported = (action: 'created' | 'updated', expiresAt: string): Extract<ImportUsersMutation, { kind: 'grant' }> => ({
      kind: 'grant',
      action,
      resource: {
        mode: 'live', id: 'grant-hap-imported', tenantId: TENANT, memberId: hap.memberId, productId: 'course',
        source: 'import', startsAt: PAST, expiresAt, legacyId: null, createdAt: PAST,
      },
      event: {
        id: `audit-hap-${action}`, tenantId: TENANT, apiKeyId: 'import-key-reassign', kind: 'grant', importKey: 'grant-hap',
        resourceId: 'grant-hap-imported', action, payloadHash: (action === 'created' ? 'a' : 'b').repeat(64), at: NOW,
      },
    });
    expect(await imports.commit(TENANT, imported('created', '2026-06-01T00:00:00.000Z'))).toBe('saved');
    await grant(gus.memberId, 'course', { expiresAt: SOON });
    await transferred(gus.memberId, hap.email);
    expect(await originsOf(hap.memberId)).toEqual([{ productId: 'course', source: 'manual', origin: gus.memberId }]);

    expect(await imports.commit(TENANT, imported('updated', LATER))).toBe('saved');

    expect(await refundOf(gus.memberId)).toBe(0);
    expect(await grantsOf(hap.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: LATER }]);
  });

  it('still revokes transferred access the receiver never acquired again', async () => {
    const iri = await seedMember('iri');
    const kai = await seedMember('kai');
    await grant(iri.memberId, 'course', {});
    await transferred(iri.memberId, kai.email);

    expect(await refundOf(iri.memberId)).toBe(1);
    expect(await grantsOf(kai.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: SOON }]);
  });

  it('records no origin on a grant that returns to the member it came from', async () => {
    const rex = await seedMember('rex');
    const sol = await seedMember('sol');
    const ted = await seedMember('ted');
    const una = await seedMember('una');
    const vic = await seedMember('vic');
    await grant(rex.memberId, 'course', {});
    await grant(ted.memberId, 'course', {});
    await transferred(rex.memberId, sol.email);
    await transferred(sol.memberId, rex.email);
    await transferred(ted.memberId, una.email);
    await transferred(una.memberId, vic.email);
    await transferred(vic.memberId, ted.email);

    expect(await originsOf(rex.memberId)).toEqual([{ productId: 'course', source: 'manual', origin: null }]);
    expect(await originsOf(ted.memberId)).toEqual([{ productId: 'course', source: 'manual', origin: null }]);
    expect(await grantsOf(rex.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: null }]);
    expect(await grantsOf(ted.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: null }]);
  });

  it('keeps access that returned to the buyer while one of their paid orders remains', async () => {
    const wyn = await seedMember('wyn');
    const xan = await seedMember('xan');
    const orders = createOrderRepository(database.db);
    for (const id of ['order-wyn-first', 'order-wyn-second']) {
      await orders.create(TENANT, orderSchema.parse({
        id, tenantId: TENANT, memberId: wyn.memberId, productId: 'course', priceId: null, kind: 'one_time', status: 'paid',
        mode: 'live', amountCents: 2900, currency: 'PLN', provider: 'stripe', providerObjectIds: { paymentIntent: `pi_${id}` },
        couponId: null, discountCents: 0, createdAt: PAST, paidAt: PAST,
      }));
    }
    await grant(wyn.memberId, 'course', {});
    await transferred(wyn.memberId, xan.email);
    await transferred(xan.memberId, wyn.email);
    const refund = (orderId: string) => {
      const { webhookDeps, setNow } = createLegacyCheckoutHarness();
      setNow(SOON);
      return fulfillStripeWebhook({ ...legacyTenant, id: TENANT, slug: TENANT }, {
        id: `evt_refund_${orderId}`, type: 'charge.refunded', objectId: `ch_${orderId}`, mode: 'live', livemode: true, checkoutSession: null,
        adjustment: { invoiceId: null, chargeId: `ch_${orderId}`, paymentIntentId: `pi_${orderId}`, refund: { full: true, amountRefundedCents: 2900, amountCents: 2900 } },
      }, {
        ...webhookDeps,
        grants: createProductGrantRepository(database.db),
        paymentRefunds: createPaymentRefundRepository(database.db),
        paymentTransaction: createPaymentTransactionPort(database.db),
        processedPaymentEvents: createProcessedPaymentEventRepository(database.db),
      });
    };

    expect(await refund('order-wyn-first')).toEqual(ok({ processed: true }));
    expect(await grantsOf(wyn.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: null }]);

    expect(await refund('order-wyn-second')).toEqual(ok({ processed: true }));
    expect(await grantsOf(wyn.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: SOON }]);
    expect(await grantsOf(xan.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: NOW }]);
  });

  describe('a reconciled subscription of the receiving member', () => {
    const ADOPTED = '2026-01-15T00:00:00.000Z';
    const ELAPSED = '2026-02-01T00:00:00.000Z';

    const adoptSeries = (memberId: string, remote: StripeSubscriptionSnapshot, at: string) => m2mAdoptStripeSubscription(
      TENANT,
      { subscriptionId: remote.id, memberId, productId: 'series' },
      {
        subscriptions: createMemberSubscriptionRepository(database.db),
        subscriptionAdoptionTransaction: createSubscriptionAdoptionTransaction(database.db),
        paymentSource: workspaceOnlyPaymentSource,
        stripeWebhookOwnership: createStripeWebhookOwnershipReader(database.db),
        payment: { retrieveStripeSubscription: async () => ok(remote) },
        clock: { nowIso: () => at },
        ids: { nextId: () => `id-${++sequence}` },
      },
    );

    const seriesOf = async (memberId: string) => database.db
      .select({ expiresAt: dbSchema.productGrants.expiresAt, origin: dbSchema.productGrants.transferredFromMemberId })
      .from(dbSchema.productGrants)
      .where(and(eq(dbSchema.productGrants.tenantId, TENANT), eq(dbSchema.productGrants.memberId, memberId), eq(dbSchema.productGrants.productId, 'series')));

    const refundSeries = (orderId: string) => {
      const { webhookDeps, setNow } = createLegacyCheckoutHarness();
      setNow(SOON);
      return fulfillStripeWebhook({ ...legacyTenant, id: TENANT, slug: TENANT }, {
        id: `evt_refund_${orderId}`, type: 'charge.refunded', objectId: `ch_${orderId}`, mode: 'live', livemode: true, checkoutSession: null,
        adjustment: { invoiceId: null, chargeId: `ch_${orderId}`, paymentIntentId: `pi_${orderId}`, refund: { full: true, amountRefundedCents: 2900, amountCents: 2900 } },
      }, {
        ...webhookDeps,
        grants: createProductGrantRepository(database.db),
        paymentRefunds: createPaymentRefundRepository(database.db),
        paymentTransaction: createPaymentTransactionPort(database.db),
        processedPaymentEvents: createProcessedPaymentEventRepository(database.db),
      });
    };

    const movedOntoElapsedSubscription = async (key: string) => {
      await database.db.insert(dbSchema.products).values({
        id: 'series', tenantId: TENANT, slug: 'series', title: 'series', description: '', priceCents: 1000, currency: 'EUR', published: true, createdAt: NOW,
      }).onConflictDoNothing();
      const giver = await seedMember(`giver-${key}`);
      const holder = await seedMember(`holder-${key}`);
      const remote: StripeSubscriptionSnapshot = {
        id: `sub_${key}`, status: 'active', currentPeriodEnd: ELAPSED, cancelAtPeriodEnd: false,
        customerId: `cus_${key}`, customerEmail: holder.email, metadataTenantId: null,
        price: { id: `price_${key}`, amountCents: 900, currency: 'EUR', interval: 'month', intervalCount: 1 },
      };
      expect(await adoptSeries(holder.memberId, remote, ADOPTED)).toMatchObject({ ok: true, value: { subscriptionCreated: true, grantCreated: true } });
      await database.db.update(dbSchema.memberSubscriptions).set({ status: 'canceled' })
        .where(and(eq(dbSchema.memberSubscriptions.tenantId, TENANT), eq(dbSchema.memberSubscriptions.providerSubscriptionId, remote.id)));
      const orderId = `order-${key}`;
      await createOrderRepository(database.db).create(TENANT, orderSchema.parse({
        id: orderId, tenantId: TENANT, memberId: giver.memberId, productId: 'series', priceId: null, kind: 'one_time', status: 'paid',
        mode: 'live', amountCents: 2900, currency: 'PLN', provider: 'stripe', providerObjectIds: { paymentIntent: `pi_${orderId}` },
        couponId: null, discountCents: 0, createdAt: PAST, paidAt: PAST,
      }));
      await grant(giver.memberId, 'series', { expiresAt: LATER });
      await transferred(giver.memberId, holder.email);
      expect(await seriesOf(holder.memberId)).toEqual([{ expiresAt: LATER, origin: giver.memberId }]);
      return { giver, holder, remote, orderId };
    };

    it('keeps the transfer origin when the subscription has ended, so a refund of the origin order still revokes the moved grant', async () => {
      const { giver, holder, remote, orderId } = await movedOntoElapsedSubscription('elapsed');

      expect(await adoptSeries(holder.memberId, { ...remote, status: 'canceled' }, NOW))
        .toMatchObject({ ok: true, value: { subscriptionCreated: false, grantCreated: false, grantExtended: false } });

      expect(await seriesOf(holder.memberId)).toEqual([{ expiresAt: LATER, origin: giver.memberId }]);
      expect(await refundSeries(orderId)).toEqual(ok({ processed: true }));
      expect(await seriesOf(holder.memberId)).toEqual([{ expiresAt: SOON, origin: giver.memberId }]);
    });

    it.each([
      ['an active subscription', 'active', false],
      ['a cancelled subscription inside its paid period', 'canceled', true],
    ] as const)('clears the transfer origin when reconciling %s', async (_case, status, insidePaidPeriod) => {
      const { holder, remote } = await movedOntoElapsedSubscription(status);
      if (insidePaidPeriod) {
        await database.db.update(dbSchema.memberSubscriptions).set({ currentPeriodEnd: SOON })
          .where(and(eq(dbSchema.memberSubscriptions.tenantId, TENANT), eq(dbSchema.memberSubscriptions.providerSubscriptionId, remote.id)));
      }

      expect(await adoptSeries(holder.memberId, { ...remote, status, currentPeriodEnd: SOON }, NOW))
        .toMatchObject({ ok: true, value: { subscriptionCreated: false, grantCreated: false } });

      expect(await seriesOf(holder.memberId)).toEqual([{ expiresAt: LATER, origin: null }]);
    });
  });

  it('follows a chain from the last own acquisition', async () => {
    const lea = await seedMember('lea');
    const mia = await seedMember('mia');
    const noa = await seedMember('noa');
    await grant(lea.memberId, 'course', { expiresAt: SOON });
    await transferred(lea.memberId, mia.email);
    await buy(mia.memberId, LATER);
    await transferred(mia.memberId, noa.email);

    expect(await originsOf(noa.memberId)).toEqual([{ productId: 'course', source: 'manual', origin: mia.memberId }]);
    expect(await refundOf(lea.memberId)).toBe(0);
    expect(await grantsOf(noa.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: LATER }]);
    expect(await refundOf(mia.memberId)).toBe(1);
    expect(await grantsOf(noa.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: SOON }]);
  });
});

describe('staff reassignment next to a self-service address change', () => {
  const latch = () => {
    let resolve: () => void = () => { throw new Error('Latch not initialized'); };
    const promise = new Promise<void>((notify) => { resolve = notify; });
    return { resolve, promise };
  };

  const pausedAtAccountLookup = () => {
    const entered = latch();
    const release = latch();
    return {
      entered: entered.promise,
      release: release.resolve,
      hook: async () => {
        entered.resolve();
        await release.promise;
      },
    };
  };

  const lockWaits = async (kind: 'advisory' | 'row') => {
    const result: unknown = await database.db.execute(kind === 'advisory'
      ? sql`select count(*)::int as waiting from pg_locks l join pg_stat_activity a on a.pid = l.pid
          where a.datname = current_database() and l.locktype = 'advisory' and l.granted = false`
      : sql`select count(*)::int as waiting from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock' and wait_event in ('transactionid', 'tuple')`);
    if (typeof result !== 'object' || result === null || !('rows' in result) || !Array.isArray(result.rows)) throw new Error('Missing lock state');
    const [row]: unknown[] = result.rows;
    if (typeof row !== 'object' || row === null || !('waiting' in row) || typeof row.waiting !== 'number') throw new Error('Missing lock state');
    return row.waiting;
  };

  const notice: EmailChangeNotice = (changed) => ({
    id: `notice-${++sequence}`,
    tenantId: changed.tenantId,
    owner: { memberId: changed.memberId, contactId: null },
    to: changed.previousEmail,
    payload: prerenderedTransactionalPayload(emailChangedNotice(changed.language, { tenantName: 'Workspace', maskedEmail: maskEmailAddress(changed.newEmail) })),
    tenantTransportRequired: false,
    now: NOW,
  });

  const selfServiceChange = async (userId: string, tenantId: string, newEmail: string) => {
    const repository = createAccountEmailChangeRepository(database.db);
    const tokenHash = (++sequence).toString(16).padStart(64, 'a');
    await repository.replacePending({
      id: `request-${userId}`, userId, tenantId, newEmail, language: 'en', tokenHash, createdAt: NOW, expiresAt: LATER,
    });
    return () => repository.apply({ tokenHash, tenantId, now: NOW, notice });
  };

  const settledValues = async <A, B>(first: Promise<A>, second: Promise<B>) => {
    const [a, b] = await Promise.allSettled([first, second]);
    if (a.status === 'rejected') throw a.reason;
    if (b.status === 'rejected') throw b.reason;
    return [a.value, b.value] as const;
  };

  it('lets a confirmation from another workspace wait for a staff change and then skip the moved membership', async () => {
    const abby = await seedMember('abby');
    await database.db.insert(dbSchema.members).values({ id: 'member-abby-n', tenantId: NEIGHBOUR, userId: abby.userId, email: abby.email, createdAt: NOW });
    const confirm = await selfServiceChange(abby.userId, NEIGHBOUR, 'abby.new@example.test');
    const paused = pausedAtAccountLookup();

    const staff = changeMemberEmail(ctxFor(TENANT), { memberId: abby.memberId, email: 'abby.desk@example.test' }, depsOf(paused.hook));
    await paused.entered;
    const selfService = confirm();
    await vi.waitFor(async () => expect(await lockWaits('row')).toBe(1));
    paused.release();
    const [staffResult, selfServiceResult] = await settledValues(staff, selfService);

    expect(staffResult).toEqual({ ok: true, value: { memberId: abby.memberId } });
    expect(selfServiceResult).toMatchObject({ status: 'changed', memberId: 'member-abby-n', newEmail: 'abby.new@example.test' });
    expect(await memberRow(abby.memberId)).toMatchObject({ email: 'abby.desk@example.test' });
    expect(await memberRow(abby.memberId).then((row) => row?.userId)).not.toBe(abby.userId);
    expect(await memberRow('member-abby-n', NEIGHBOUR)).toMatchObject({ userId: abby.userId, email: 'abby.new@example.test' });
    expect(await accountEmail(abby.userId)).toBe('abby.new@example.test');
  });

  it('serializes a confirmation from the same workspace behind a staff change', async () => {
    const bert = await seedMember('bert');
    const confirm = await selfServiceChange(bert.userId, TENANT, 'bert.new@example.test');
    const paused = pausedAtAccountLookup();

    const staff = changeMemberEmail(ctxFor(TENANT), { memberId: bert.memberId, email: 'bert.desk@example.test' }, depsOf(paused.hook));
    await paused.entered;
    const selfService = confirm();
    await vi.waitFor(async () => expect(await lockWaits('advisory')).toBe(1));
    paused.release();
    const [staffResult, selfServiceResult] = await settledValues(staff, selfService);

    expect(staffResult).toMatchObject({ ok: true });
    expect(selfServiceResult).toMatchObject({ status: 'changed', memberId: null, newEmail: 'bert.new@example.test' });
    expect(await memberRow(bert.memberId)).toMatchObject({ email: 'bert.desk@example.test' });
    expect(await accountEmail(bert.userId)).toBe('bert.new@example.test');
  });

  it('lets the source member confirm a new address after a staff transfer moved their access', async () => {
    const cleo = await seedMember('cleo');
    await database.db.insert(dbSchema.members).values({ id: 'member-cleo-n', tenantId: NEIGHBOUR, userId: cleo.userId, email: cleo.email, createdAt: NOW });
    await grant(cleo.memberId, 'course', {});
    const confirm = await selfServiceChange(cleo.userId, NEIGHBOUR, 'cleo.new@example.test');
    const paused = pausedAtAccountLookup();

    const staff = transferMemberAccess(ctxFor(TENANT), { memberId: cleo.memberId, email: 'cleo.partner@example.test' }, depsOf(paused.hook));
    await paused.entered;
    const selfService = confirm();
    await vi.waitFor(async () => expect(await lockWaits('row')).toBe(1));
    paused.release();
    const [staffResult, selfServiceResult] = await settledValues(staff, selfService);

    if (!staffResult.ok) throw new Error(staffResult.error.message);
    expect(selfServiceResult).toMatchObject({ status: 'changed', memberId: 'member-cleo-n' });
    expect(await memberRow(cleo.memberId)).toEqual(expect.objectContaining({ userId: cleo.userId, email: 'cleo.new@example.test' }));
    expect((await grantsOf(cleo.memberId)).map(({ expiresAt }) => expiresAt)).toEqual([NOW]);
    expect(await grantsOf(staffResult.value.toMemberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: null }]);
  });

  it('refuses a staff change onto an account whose holder moved it to another address meanwhile', async () => {
    const dana = await seedMember('dana');
    const ezra = await seedMember('ezra', { tenantId: NEIGHBOUR });
    const confirm = await selfServiceChange(ezra.userId, NEIGHBOUR, 'ezra.new@example.test');
    const paused = pausedAtAccountLookup();

    const staff = changeMemberEmail(ctxFor(TENANT), { memberId: dana.memberId, email: ezra.email }, depsOf(paused.hook));
    await paused.entered;
    expect(await confirm()).toMatchObject({ status: 'changed' });
    paused.release();

    expect(await staff).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await memberRow(dana.memberId)).toMatchObject({ userId: dana.userId, email: dana.email });
    expect(await accountEmail(ezra.userId)).toBe('ezra.new@example.test');
  });

  const holdAccount = async (userId: string, strength: 'share' | 'update') => {
    const held = latch();
    const release = latch();
    const transaction = database.db.transaction(async (tx) => {
      await tx.select({ id: dbSchema.user.id }).from(dbSchema.user).where(eq(dbSchema.user.id, userId)).for(strength);
      held.resolve();
      await release.promise;
    });
    await held.promise;
    return async () => {
      release.resolve();
      await transaction;
    };
  };

  const seedUnlistedReceiver = async (key: string) => {
    const receiver = await seedMember(key);
    await database.db.update(dbSchema.members).set({ email: `${key}.listed@example.test` })
      .where(and(eq(dbSchema.members.tenantId, TENANT), eq(dbSchema.members.id, receiver.memberId)));
    await database.db.insert(dbSchema.members).values({ id: `${receiver.memberId}-n`, tenantId: NEIGHBOUR, userId: receiver.userId, email: receiver.email, createdAt: NOW });
    return receiver;
  };

  it('refuses a transfer to an unlisted address whose account confirms a new address while holding its member row', async () => {
    const faye = await seedMember('faye');
    await grant(faye.memberId, 'course', {});
    const gwen = await seedUnlistedReceiver('gwen');
    const confirm = await selfServiceChange(gwen.userId, NEIGHBOUR, 'gwen.new@example.test');
    const releaseAccount = await holdAccount(gwen.userId, 'share');

    const selfService = confirm();
    await vi.waitFor(async () => expect(await lockWaits('row')).toBe(1));
    const staff = transferMemberAccess(ctxFor(TENANT), { memberId: faye.memberId, email: gwen.email }, depsOf());
    await vi.waitFor(async () => expect(await lockWaits('row')).toBe(2));
    await releaseAccount();
    const [staffResult, selfServiceResult] = await settledValues(staff, selfService);

    expect(selfServiceResult).toMatchObject({ status: 'changed', memberId: `${gwen.memberId}-n`, newEmail: 'gwen.new@example.test' });
    expect(staffResult).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await grantsOf(faye.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: null }]);
    expect(await grantsOf(gwen.memberId)).toEqual([]);
    expect(await memberRow(gwen.memberId)).toMatchObject({ userId: gwen.userId, email: 'gwen.new@example.test' });
  });

  it('transfers to an unlisted address whose account member row it locked before a confirmation of a new address', async () => {
    const hugo = await seedMember('hugo');
    await grant(hugo.memberId, 'course', {});
    const inez = await seedUnlistedReceiver('inez');
    const confirm = await selfServiceChange(inez.userId, NEIGHBOUR, 'inez.new@example.test');
    const releaseAccount = await holdAccount(inez.userId, 'update');

    const staff = transferMemberAccess(ctxFor(TENANT), { memberId: hugo.memberId, email: inez.email }, depsOf());
    await vi.waitFor(async () => expect(await lockWaits('row')).toBe(1));
    const selfService = confirm();
    await vi.waitFor(async () => expect(await lockWaits('row')).toBe(2));
    await releaseAccount();
    const [staffResult, selfServiceResult] = await settledValues(staff, selfService);

    expect(staffResult).toMatchObject({ ok: true, value: { toMemberId: inez.memberId, createdMember: false, movedGrants: 1 } });
    expect(selfServiceResult).toMatchObject({ status: 'changed', memberId: `${inez.memberId}-n`, newEmail: 'inez.new@example.test' });
    expect(await grantsOf(inez.memberId)).toEqual([{ productId: 'course', mode: 'live', startsAt: PAST, expiresAt: null }]);
    expect(await memberRow(inez.memberId)).toMatchObject({ userId: inez.userId, email: 'inez.new@example.test' });
    expect(await accountEmail(inez.userId)).toBe('inez.new@example.test');
  });
});
