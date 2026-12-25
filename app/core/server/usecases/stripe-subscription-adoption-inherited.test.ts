import { describe, expect, it, vi } from 'vitest';

import { err, ok, validation, type Identity, type StripeMode } from '#core/domain/index.js';

import type { PaymentProvider, PaymentSource, PaymentSourceReader, SubscriptionAdoptionTransaction } from '../ports.js';
import {
  adoptStripeSubscription,
  listStripeSubscriptions,
  m2mAdoptStripeSubscription,
  m2mListStripeSubscriptions,
  type StripeSubscriptionAdoptionDeps,
} from './stripe-subscription-adoption.js';

const tenantId = 'workspace-1';
const input = { subscriptionId: 'sub_shared', memberId: 'member-1', productId: 'product-1' };
const organization: PaymentSource = { source: 'organization', keyPresent: true, webhookReady: true, keyMode: 'live' };
const staff: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null,
  tenantAccess: 'staff', tenantId, tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner', staffGrantSource: 'direct',
  memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: null,
};
const inheritedRefusal = { ok: false, error: { code: 'conflict', message: expect.any(String), details: { reason: 'config_inherited' } } };

const harness = (sources: Array<PaymentSource['source']>) => {
  const reads: Array<[string, StripeMode]> = [];
  const paymentSource: PaymentSourceReader = {
    read: async (tenant, mode) => {
      reads.push([tenant, mode]);
      return (sources.shift() ?? 'workspace') === 'organization' ? organization : { source: 'workspace' };
    },
  };
  const retrieveStripeSubscription = vi.fn<NonNullable<PaymentProvider['retrieveStripeSubscription']>>(async () => ok({
    id: input.subscriptionId, status: 'active', currentPeriodEnd: '2026-12-25T12:00:00.000Z', cancelAtPeriodEnd: false,
    customerId: 'cus_shared', customerEmail: 'buyer@example.test', metadataTenantId: null,
    price: { id: 'price_shared', amountCents: 1000, currency: 'EUR', interval: 'month' as const, intervalCount: 1 },
  }));
  const listAccount = vi.fn<NonNullable<PaymentProvider['listStripeSubscriptions']>>(async () => ok({ subscriptions: [{ id: 'sub_shared', status: 'active', providerPriceId: 'price_shared', customerId: 'cus_shared', metadataTenantId: null }], nextCursor: 'sub_shared' }));
  const transactions = { started: 0 };
  const subscriptionAdoptionTransaction: SubscriptionAdoptionTransaction = {
    run: async () => { transactions.started++; throw new Error('The adoption transaction must not run'); },
  };
  const hasForeignOwner = vi.fn(async () => false);
  const adoption: StripeSubscriptionAdoptionDeps = {
    payment: { retrieveStripeSubscription }, paymentSource, stripeWebhookOwnership: { hasForeignOwner },
    subscriptions: { findByProviderSubscriptionId: async () => null }, subscriptionAdoptionTransaction, clock: { nowIso: () => '2026-11-25T12:00:00.000Z' }, ids: { nextId: () => 'id-1' },
  };
  const listing = {
    payment: { listStripeSubscriptions: listAccount }, paymentSource, stripeWebhookOwnership: { hasForeignOwner },
    subscriptions: { listKnownProviderSubscriptionIds: vi.fn(async () => []) },
  };
  return { reads, adoption, listing, retrieveStripeSubscription, listAccount, transactions };
};

describe('subscription adoption for a workspace whose live mode is inherited', () => {
  it.each([
    ['the staff claim', (h: ReturnType<typeof harness>) => adoptStripeSubscription({ identity: staff }, input, h.adoption)],
    ['the key claim', (h: ReturnType<typeof harness>) => m2mAdoptStripeSubscription(tenantId, input, h.adoption)],
  ])('refuses %s before the provider call', async (_name, claim) => {
    const h = harness(['organization']);
    expect(await claim(h)).toEqual(inheritedRefusal);
    expect(h.reads).toEqual([[tenantId, 'live']]);
    expect(h.retrieveStripeSubscription).not.toHaveBeenCalled();
    expect(h.transactions.started).toBe(0);
  });

  it.each([
    ['the staff listing', (h: ReturnType<typeof harness>) => listStripeSubscriptions({ identity: staff }, {}, h.listing)],
    ['the key listing', (h: ReturnType<typeof harness>) => m2mListStripeSubscriptions(tenantId, {}, h.listing)],
  ])('refuses %s before the provider call', async (_name, list) => {
    const h = harness(['organization']);
    expect(await list(h)).toEqual(inheritedRefusal);
    expect(h.listAccount).not.toHaveBeenCalled();
  });

  it('refuses a claim and a listing whose source switched while the provider answered', async () => {
    const claim = harness(['workspace', 'organization']);
    expect(await m2mAdoptStripeSubscription(tenantId, input, claim.adoption)).toEqual(inheritedRefusal);
    expect(claim.retrieveStripeSubscription).toHaveBeenCalledOnce();
    expect(claim.transactions.started).toBe(0);
    const list = harness(['workspace', 'organization']);
    const listed = await m2mListStripeSubscriptions(tenantId, {}, list.listing);
    expect(listed).toEqual(inheritedRefusal);
    expect(JSON.stringify(listed)).not.toContain('sub_shared');
  });

  it('refuses a claim and a listing whose source switched while the provider failed, without its error', async () => {
    const failure = err(validation('Stripe rejected the lookup'));
    const claim = harness(['workspace', 'organization']);
    claim.retrieveStripeSubscription.mockResolvedValueOnce(failure);
    expect(await m2mAdoptStripeSubscription(tenantId, input, claim.adoption)).toEqual(inheritedRefusal);
    const list = harness(['workspace', 'organization']);
    list.listAccount.mockResolvedValueOnce(failure);
    expect(await m2mListStripeSubscriptions(tenantId, {}, list.listing)).toEqual(inheritedRefusal);
  });

  it('keeps the listing of a workspace using its own configuration', async () => {
    const h = harness(['workspace', 'workspace']);
    expect(await m2mListStripeSubscriptions(tenantId, {}, h.listing)).toEqual(ok({
      subscriptions: [{ id: 'sub_shared', status: 'active', providerPriceId: 'price_shared', adopted: false }], nextCursor: 'sub_shared',
    }));
  });
});
