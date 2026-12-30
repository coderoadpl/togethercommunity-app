import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ok, orderSchema, tenantAuditEventSchema } from '#core/domain/index.js';
import {
  changeMemberEmail,
  createOrRenewGrant,
  fulfillStripeWebhook,
  transferMemberAccess,
  type Ctx,
  type MemberEmailReassignmentDeps,
  type ProductGrantRepository,
} from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';

import { createMemberEmailReassignmentTransaction } from './member-email-reassignment.js';
import { createPaymentTransactionPort } from './payment-transaction.js';
import {
  createOrderRepository,
  createPaymentRefundRepository,
  createProcessedPaymentEventRepository,
  createProductGrantRepository,
  createTenantRepository,
} from './repositories.js';
import { members, productGrants, products, tenantAdmins, tenantAuditEvents, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const NOW = '2026-12-20T12:00:00.000Z';
const PAST = '2026-01-01T00:00:00.000Z';
const REFUNDED = '2026-12-22T00:00:00.000Z';
const SOON = '2027-01-20T00:00:00.000Z';
const LATER = '2027-06-01T00:00:00.000Z';
const TENANT = 'tenant-previous-release';
const OWNER = 'user-previous-release-owner';

// Literal copies of the release before 0211 (400f53c67): the current kind list and repository would hide the incompatibility.
const previousAuditEventSchema = tenantAuditEventSchema.extend({
  kind: tenantAuditEventSchema.shape.kind.extract([
    'impersonation_started',
    'impersonation_ended',
    'content_version_restored',
    'redirect_created',
    'redirect_updated',
    'redirect_deleted',
    'post_purged',
    'tenant_provisioned',
    'member.created',
    'team.admin_added',
    'team.admin_invited',
    'team.admin_activated',
    'team.invitation_revoked',
    'team.admin_removed',
    'organization.linked',
    'organization.unlinked',
    'config_source.changed',
  ]),
});

const previousSetGrantWindow: ProductGrantRepository['setGrantWindow'] = async (tenantId, grantId, window) => {
  const grants = createProductGrantRepository(database.db);
  const ofGrant = and(eq(productGrants.tenantId, tenantId), eq(productGrants.id, grantId));
  const [current] = await database.db.select().from(productGrants).where(ofGrant);
  if (current === undefined) return null;
  if (current.startsAt !== window.startsAt || current.expiresAt !== window.expiresAt) {
    await database.db.update(productGrants)
      .set({ startsAt: window.startsAt, expiresAt: window.expiresAt, eventRevision: current.eventRevision + 1 })
      .where(ofGrant);
  }
  return grants.findGrant(tenantId, current.memberId, current.productId, current.mode);
};

const previousImportUpdate = (memberId: string, expiresAt: string) => database.db.update(productGrants)
  .set({ startsAt: PAST, expiresAt, legacyId: null })
  .where(and(eq(productGrants.tenantId, TENANT), eq(productGrants.memberId, memberId)));

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
const ids = { nextId: () => `id-${++sequence}` };
const clock = { nowIso: () => NOW };

const ctx: Ctx = {
  identity: {
    userId: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null,
    tenantAccess: 'staff', tenantId: TENANT, tenantSlug: TENANT, tenantName: 'Workspace', staffRole: 'owner',
    memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null,
    memberVideoAutoplay: false,
  },
  capabilities: ['member:email:reassign'],
};

const reassignmentDeps = (): MemberEmailReassignmentDeps => ({
  memberEmailReassignment: createMemberEmailReassignmentTransaction(database.db, (tx) => ({
    ensureUser: async (email) => {
      const [existing] = await tx.select({ id: user.id }).from(user).where(eq(user.email, email));
      if (existing !== undefined) return { userId: existing.id, created: false };
      const userId = ids.nextId();
      await tx.insert(user).values({ id: userId, name: '', email, emailVerified: false });
      return { userId, created: true };
    },
  })),
  tenants: createTenantRepository(database.db),
  dispatchEmail: () => undefined,
  clock,
  ids,
});

const seedMember = async (key: string) => {
  const member = { memberId: `member-${key}`, email: `${key}@example.test` };
  await database.db.insert(user).values({ id: `user-${key}`, name: key, email: member.email, emailVerified: true });
  await database.db.insert(members).values({ id: member.memberId, tenantId: TENANT, userId: `user-${key}`, email: member.email, createdAt: NOW });
  return member;
};

const transferPaidAccess = async (key: string, expiresAt: string | null) => {
  const buyer = await seedMember(`${key}-buyer`);
  const receiver = await seedMember(`${key}-receiver`);
  const orderId = `order-${key}`;
  await createOrderRepository(database.db).create(TENANT, orderSchema.parse({
    id: orderId, tenantId: TENANT, memberId: buyer.memberId, productId: 'course', priceId: null, kind: 'one_time', status: 'paid',
    mode: 'live', amountCents: 2900, currency: 'PLN', provider: 'stripe', providerObjectIds: { paymentIntent: `pi_${orderId}` },
    couponId: null, discountCents: 0, createdAt: PAST, paidAt: PAST,
  }));
  await database.db.insert(productGrants).values({
    id: `grant-${key}`, tenantId: TENANT, memberId: buyer.memberId, productId: 'course', source: 'stripe', startsAt: PAST, expiresAt, createdAt: PAST,
  });
  expect(await transferMemberAccess(ctx, { memberId: buyer.memberId, email: receiver.email }, reassignmentDeps())).toMatchObject({ ok: true });
  return { buyer, receiver, orderId };
};

const acquire = (memberId: string, expiresAt: string | null, setGrantWindow?: ProductGrantRepository['setGrantWindow']) => {
  const current = createProductGrantRepository(database.db);
  return createOrRenewGrant(TENANT, { memberId, productId: 'course', expiresAt, source: 'stripe' }, {
    grants: setGrantWindow === undefined ? current : { ...current, setGrantWindow }, ids, clock,
  });
};

const refund = async (orderId: string) => {
  const { webhookDeps, setNow } = createLegacyCheckoutHarness();
  setNow(REFUNDED);
  expect(await fulfillStripeWebhook({ ...legacyTenant, id: TENANT, slug: TENANT }, {
    id: `evt_refund_${orderId}`, type: 'charge.refunded', objectId: `ch_${orderId}`, mode: 'live', livemode: true, checkoutSession: null,
    adjustment: { invoiceId: null, chargeId: `ch_${orderId}`, paymentIntentId: `pi_${orderId}`, refund: { full: true, amountRefundedCents: 2900, amountCents: 2900 } },
  }, {
    ...webhookDeps,
    grants: createProductGrantRepository(database.db),
    paymentRefunds: createPaymentRefundRepository(database.db),
    paymentTransaction: createPaymentTransactionPort(database.db),
    processedPaymentEvents: createProcessedPaymentEventRepository(database.db),
  })).toEqual(ok({ processed: true }));
};

const accessOf = async (memberId: string) => database.db
  .select({ origin: productGrants.transferredFromMemberId, expiresAt: productGrants.expiresAt })
  .from(productGrants)
  .where(and(eq(productGrants.tenantId, TENANT), eq(productGrants.memberId, memberId)));

const auditEventAbout = async (memberId: string) => {
  const [row] = await database.db.select().from(tenantAuditEvents)
    .where(and(eq(tenantAuditEvents.tenantId, TENANT), eq(tenantAuditEvents.subjectMemberId, memberId)));
  return { ...row, subjectLabel: null };
};

beforeAll(async () => {
  database = await createTestDatabase(
    'together_member_transfer_previous_release',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
  );
  await database.db.insert(tenants).values({ id: TENANT, slug: TENANT, name: 'Previous release', createdAt: NOW });
  await database.db.insert(user).values({ id: OWNER, name: 'Owner', email: 'owner@example.test', emailVerified: true });
  await database.db.insert(tenantAdmins).values({ id: 'admin-previous-release', tenantId: TENANT, userId: OWNER, role: 'owner' });
  await database.db.insert(products).values({
    id: 'course', tenantId: TENANT, slug: 'course', title: 'Course', description: '', priceCents: 2900, currency: 'PLN', createdAt: NOW,
  });
});

afterAll(async () => { await database?.close(); });

describe('the release before 0211 on rows of the release that adds it', () => {
  it('refuses both new audit event kinds', async () => {
    const changed = await seedMember('changed');
    expect(await changeMemberEmail(ctx, { memberId: changed.memberId, email: 'changed.next@example.test' }, reassignmentDeps())).toMatchObject({ ok: true });
    const { buyer } = await transferPaidAccess('audited', null);

    const events = [await auditEventAbout(changed.memberId), await auditEventAbout(buyer.memberId)];

    expect(events).toMatchObject([{ kind: 'member.email_changed' }, { kind: 'member.access_transferred' }]);
    for (const event of events) {
      expect(previousAuditEventSchema.safeParse(event).error?.issues.map(({ path }) => path)).toEqual([['kind']]);
      expect(previousAuditEventSchema.safeParse({ ...event, kind: 'member.created' }).success).toBe(true);
    }
  });

  it.each([
    { path: 'a purchase for the same window', key: 'same', expiresAt: null, write: (memberId: string) => acquire(memberId, null, previousSetGrantWindow) },
    { path: 'a purchase for a new window', key: 'renewed', expiresAt: LATER, write: (memberId: string) => acquire(memberId, LATER, previousSetGrantWindow) },
    { path: 'an import', key: 'imported', expiresAt: LATER, write: (memberId: string) => previousImportUpdate(memberId, LATER) },
  ])('keeps the transfer origin on $path, so a later refund of the origin order revokes it', async ({ key, expiresAt, write }) => {
    const { buyer, receiver, orderId } = await transferPaidAccess(key, expiresAt === null ? null : SOON);

    await write(receiver.memberId);
    expect(await accessOf(receiver.memberId)).toEqual([{ origin: buyer.memberId, expiresAt }]);

    await refund(orderId);
    expect(await accessOf(receiver.memberId)).toEqual([{ origin: buyer.memberId, expiresAt: REFUNDED }]);
  });

  it('is repaired by granting the same window again with the current release before the refund', async () => {
    const { receiver, orderId } = await transferPaidAccess('repaired', SOON);
    await acquire(receiver.memberId, LATER, previousSetGrantWindow);

    await acquire(receiver.memberId, LATER);
    await refund(orderId);

    expect(await accessOf(receiver.memberId)).toEqual([{ origin: null, expiresAt: LATER }]);
  });
});
