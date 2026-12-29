import { describe, expect, it } from 'vitest';

import { orderSchema } from '#core/domain/index.js';
import { cancellationExampleAttempt } from '#core/domain/subscription-cancellation.fixture.js';
import type { Invoice, Member, Post } from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { exportMyData, type MemberDataExportDeps } from './member-data-export.js';

const now = '2026-07-29T10:00:00.000Z';
const member: Member = {
  id: 'member-1',
  tenantId: 'tenant-1',
  userId: 'user-1',
  email: 'member@example.com',
  displayName: 'Member',
  language: 'en',
  tags: ['customer'],
  marketingConsents: { newsletter: true },
  externalCustomerIds: { stripe: 'cus_1' },
  createdAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
  bannedAt: null,
  bannedReason: null,
  bannedByUserId: null,
  dmOptOutAt: null,
};
const post: Post = {
  id: 'post-1',
  tenantId: 'tenant-1',
  contextKind: 'space',
  contextId: 'space-1',
  rootPostId: 'post-1',
  parentPostId: null,
  authorUserId: 'user-1',
  authorDisplay: 'Member',
  authorIsStaff: false,
  body: 'My post',
  bodyFormat: 'plain',
  createdAt: now,
  editedAt: null,
  deletedAt: null,
  pinnedAt: null,
};
const invoice: Invoice = {
  id: 'invoice-1',
  tenantId: 'tenant-1',
  orderId: 'order-1',
  status: 'issued',
  provider: 'ksef',
  providerInvoiceId: 'provider-invoice-1',
  invoiceNumber: 'FV/1/2026',
  pdfUrl: 'https://invoices.example.com/invoice-1.pdf',
  error: null,
  issuedAt: now,
  createdAt: now,
  ksef: null,
};

const context = (role: 'member' | 'staff' | 'none'): Ctx => ({
  identity: {
    userId: 'user-1',
    email: 'member@example.com',
    name: 'Member',
    emailVerified: true,
    tenantAccess: role,
    tenantId: role === 'none' ? null : 'tenant-1',
    tenantSlug: role === 'none' ? null : 'acme',
    tenantName: role === 'none' ? null : 'Acme',
    staffRole: role === 'staff' ? 'admin' : null,
    memberId: role === 'member' ? 'member-1' : null,
    image: null,
    memberDisplayName: null,
    memberBannedAt: null,
    memberDmOptOutAt: null,
    memberLanguage: null,
    memberVideoAutoplay: false,
  },
});

const deps = (
  selectedMember: Member | null = member,
  authoredPosts: Post[] = [post],
): MemberDataExportDeps => ({
  members: {
    findById: async () => selectedMember,
    findByEmail: async () => null,
    listWithProductIds: async () => [],
    create: async () => undefined,
    updateEmail: async () => null,
    updateLanguage: async () => null,
    updateVideoAutoplay: async () => null,
    updateDisplayName: async () => null,
    updateDmOptOut: async () => null,
    setBanned: async () => null,
  },
  grants: {
    findById: async () => null,
    findGrant: async () => null,
    createGrant: async () => false,
    setGrantWindow: async () => null,
    revokeGrant: async () => null,
    listForMemberWithProductNames: async () => [],
    listActiveForMember: async () => [],
    listGrantedProducts: async () => [],
  },
  subscriptions: {
    findById: async () => null,
    findByProviderSubscriptionId: async () => null,
    listKnownProviderSubscriptionIds: async () => [],
    listForMember: async () => [],
    create: async () => undefined,
    update: async () => null,
    countActive: async () => 0,
  },
  orders: {
    completeTestCheckout: async () => null,
    create: async () => undefined,
    list: async () => ({ orders: [], total: 0 }),
    listForMember: async () => [],
    revenueSince: async () => [],
    countSince: async () => 0,
    listPaidWithoutGrant: async () => [],
  },
  invoices: {
    findById: async () => null,
    findByIdForMember: async () => null,
    listForMember: async () => [invoice],
    findCurrentByOrder: async () => null,
    findLatestRequestedEvent: async () => null,
    create: async () => false,
    claimRetry: async () => false,
    update: async () => null,
    appendEvent: async () => undefined,
  },
  progress: {
    findByMemberAndCourse: async () => null,
    listByMember: async () => [],
    addCompletedLesson: async () => {
      throw new Error('not used');
    },
    removeCompletedLesson: async () => [],
    setLastViewed: async () => {
      throw new Error('not used');
    },
    update: async () => null,
    countReferencingLesson: async () => 0,
  },
  posts: {
    createPost: async (_tenantId, value) => value,
    findById: async () => null,
    findByIds: async () => [],
    countByAuthorSince: async () => 0,
    listRecentBodiesByAuthor: async () => [],
    listByAuthor: async (_tenantId, authorUserId) =>
      authoredPosts.filter((value) => value.authorUserId === authorUserId),
    listThreadsForContext: async () => ({ threads: [], nextCursor: null }),
    listThreadsForSpaces: async () => ({ threads: [], nextCursor: null }),
    listRepliesForRoots: async () => new Map(),
    countRepliesIncludingDeleted: async () => new Map(),
    listReplies: async () => [],
    updateBody: async () => null,
    softDelete: async () => null,
    purge: async () => false,
    setPinned: async () => null,
    listPinnedForContext: async () => [],
    countPinnedForContext: async () => 0,
    latestRootPostAt: async () => new Map(),
    search: async () => [],
  },
  consents: {
    record: async () => undefined,
    listByEmail: async () => [],
  },
  marketingConsents: {
    record: async () => undefined,
    listByEmail: async () => [],
    latestByEmail: async () => null,
    findById: async () => null,
    purgeStalePending: async () => 0,
  },
  clock: { nowIso: () => now },
});

describe('exportMyData', () => {
  it('does not query or disclose staff cancellation audit payloads in member data exports', async () => {
    const audit = cancellationExampleAttempt(); let queried = false;
    const harness = { ...deps(), memberEvents: { listForMember: async () => { queried = true; return [audit.request, audit.result]; } } };
    const result = await exportMyData(context('member'), harness);
    expect(result.ok).toBe(true); expect(queried).toBe(false);
    if (!result.ok) throw new Error('Missing export');
    for (const field of ['requestKey', 'actorUserId', 'attemptReference', 'subscription-cancel-request', 'subscription-cancellation-requested', 'subscription-cancellation-result']) expect(result.value.content).not.toContain(field);
  });
  it('exports current delivery details without the staff correction audit', async () => {
    const harness = deps();
    harness.orders.listForMember = async () => [orderSchema.parse({
      id: 'order', tenantId: 'tenant-1', memberId: 'member-1', productId: 'book', priceId: null, kind: 'one_time', status: 'paid',
      mode: 'live', amountCents: 1200, currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0, createdAt: now,
      shipping: { rateId: 'courier', label: 'Courier', amountCents: 1200, vatRatePercent: 23, carrier: 'other', pickupPoint: null,
        phone: '+48500000000', address: { name: 'Example Buyer', line1: 'Street 2', line2: null, postalCode: '00-001', city: 'Example City', country: 'PL' },
        corrections: [{ field: 'phone', from: null, to: '+48500000000', at: now, byUserId: 'staff', byEmail: 'staff@example.org' }],
      },
    })];
    const result = await exportMyData(context('member'), harness);
    if (!result.ok) throw new Error('Export failed');
    expect(JSON.parse(result.value.content)).toMatchObject({ orders: [{ shipping: { phone: '+48500000000', address: { line1: 'Street 2' } } }] });
    expect(result.value.content).not.toContain('corrections');
    expect(result.value.content).not.toContain('staff@example.org');
  });

  it('exports invoice choices only for live orders belonging to the signed-in member in this workspace', async () => {
    const harness = deps();
    const own = orderSchema.parse({
      id: 'own-order', tenantId: member.tenantId, memberId: member.id, productId: 'book', priceId: null,
      kind: 'one_time', status: 'paid', mode: 'live', amountCents: 1200, currency: 'PLN', provider: 'simulated',
      providerObjectIds: {}, couponId: null, discountCents: 0, createdAt: now, invoiceRequested: true,
    });
    const billing = { nip: '5555555555', companyName: 'Example Company', address: '', postalCode: '', city: '', country: 'PL' };
    const billingCorrection = { ...billing, address: 'New Street 2', postalCode: '00-002', city: 'Example City' };
    const orders = [
      { ...own, billing, billingCorrection, hasMultipleInvoices: true },
      { ...own, id: 'own-other-order', invoiceRequested: false },
      { ...own, id: 'another-member-order', memberId: 'member-2', invoiceRequested: false },
      { ...own, id: 'another-workspace-order', tenantId: 'tenant-2' },
      { ...own, id: 'test-order', mode: 'test' as const },
    ];
    harness.orders.listForMember = async (tenantId, memberId) =>
      orders.filter((order) => order.tenantId === tenantId && order.memberId === memberId);

    const result = await exportMyData(context('member'), harness);
    if (!result.ok) throw new Error('Export failed');
    expect(JSON.parse(result.value.content)).toMatchObject({
      orders: [{ id: 'own-order', invoiceRequested: true, billing, billingCorrection }, { id: 'own-other-order', invoiceRequested: false }],
    });
    expect(result.value.content).not.toContain('hasMultipleInvoices');
  });

  it('returns the member disclosure package', async () => {
    const result = await exportMyData(context('member'), deps());
    expect(result).toMatchObject({
      ok: true,
      value: { filename: 'my-data-acme-2026-07-29.json' },
    });
    if (!result.ok) return;
    expect(JSON.parse(result.value.content)).toMatchObject({
      formatVersion: 1,
      profile: { email: member.email, language: 'en' },
      posts: [{ id: post.id, body: post.body, bodyFormat: 'plain' }],
      invoices: [{
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        providerInvoiceId: invoice.providerInvoiceId,
      }],
    });
  });

  it.each([
    { language: 'pl', prefix: 'moje-dane' },
    { language: 'en', prefix: 'my-data' },
    { language: undefined, prefix: 'my-data' },
    { language: null, prefix: 'my-data' },
  ] as const)('names the export for member language $language', async ({ language, prefix }) => {
    const result = await exportMyData(context('member'), deps({ ...member, language }));
    expect(result).toMatchObject({
      ok: true,
      value: { filename: `${prefix}-acme-2026-07-29.json` },
    });
  });

  it('forbids staff without a member row', async () => {
    const result = await exportMyData(context('staff'), deps());
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('requires a tenant', async () => {
    const result = await exportMyData(context('none'), deps());
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('does not export a tombstoned member', async () => {
    const result = await exportMyData(
      context('member'),
      deps({ ...member, deletedAt: now }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('filters authored rows by the signed-in user', async () => {
    const otherPost = { ...post, id: 'post-2', authorUserId: 'user-2' };
    const result = await exportMyData(context('member'), deps(member, [post, otherPost]));
    if (!result.ok) return;
    expect(JSON.parse(result.value.content)).toMatchObject({
      posts: [{ id: 'post-1' }],
    });
  });
});
