import { describe, expect, it } from 'vitest';

import type { CouponReviewSentence } from '#core/domain/index.js';

import { expectedCouponReviewPl } from '../../../i18n/coupon-review-copy.expected.pl.js';
import { en } from '../../../i18n/en.js';
import { pl } from '../../../i18n/pl.js';
import { couponMessageText, type CouponFormat } from './coupon-message.js';

const FORMAT: CouponFormat = {
  instant: (value) => `<${value}>`,
  amount: (amountMinor, currency) => `${String(amountMinor)} ${currency}`,
  example: (amountMinor) => `#${String(amountMinor)}`,
};

const english = (sentence: CouponReviewSentence): string => couponMessageText(en.changeProposals, FORMAT, sentence);

const polish = (sentence: CouponReviewSentence): string => couponMessageText(pl.changeProposals, FORMAT, sentence);

const polishRaw = (sentence: CouponReviewSentence): string => couponMessageText(pl.changeProposals, { ...FORMAT, instant: (value) => value }, sentence);

const products = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `product-${String(index)}`, title: `Item ${String(index)}` }));

describe('the coupon sentences', () => {
  it('words each sentence with its values in place', () => {
    expect(english({ kind: 'coupon-created', code: 'SPRING60' })).toBe('Approving creates the coupon code “SPRING60”. Buyers can type it in any letter case.');
    expect(english({ kind: 'percent-off', percent: 60 })).toBe('The discount is 60% of the products\' total, rounded to the smallest currency unit; the code is not applied when the discount rounds to zero.');
    expect(english({ kind: 'amount-off', amountMinor: 5000, currency: 'PLN' })).toBe('The discount is 5000 PLN, or the products\' total when that is lower; it applies only to prices in PLN.');
    expect(english({ kind: 'window', startsAt: null, endsAt: null })).toBe('New checkouts accept the code from approval on, with no end date.');
    expect(english({ kind: 'window', startsAt: null, endsAt: 'E' })).toBe('New checkouts accept the code from approval until <E>.');
    expect(english({ kind: 'window', startsAt: 'S', endsAt: null })).toBe('New checkouts accept the code from <S>, or from approval if that is later, with no end date.');
    expect(english({ kind: 'window', startsAt: 'S', endsAt: 'E' })).toBe('New checkouts accept the code from <S>, or from approval if that is later, until <E>.');
    expect(english({ kind: 'page-opened', endsAt: 'E', limited: false })).toBe('A payment page opened before <E> can still be paid with the discount.');
    expect(english({ kind: 'page-opened', endsAt: 'E', limited: true })).toBe('A payment page opened before <E> and before a limit is reached can still be paid with the discount; if one is reached in the meantime, the collected payment keeps the discount and no use is recorded.');
    expect(english({ kind: 'page-opened', endsAt: null, limited: true })).toBe('A payment page opened before a limit is reached can still be paid with the discount; if one is reached in the meantime, the collected payment keeps the discount and no use is recorded.');
    expect(english({ kind: 'coupon-where', salesLink: false })).toBe('It works when a buyer enters it at checkout. It changes no listed price and is shown on no page by itself.');
    expect(english({ kind: 'renewals-not-counted' })).toBe('Renewals keep the discount and are not counted against the limits.');
    expect(english({ kind: 'never-works', endsAt: 'E' })).toBe('If this is approved at or after <E>, the code never works.');
    expect(english({ kind: 'free-amount', amountMinor: 500, currency: 'EUR' })).toMatch(/^An order whose products' total is 500 EUR or less is fully discounted:/u);
    expect(english({ kind: 'free-rounding', threshold: 50 })).toMatch(/^A products' total of 50 smallest currency units or less rounds to a full discount \(for example, #50 in a currency/u);
    expect(english({ kind: 'free-rounding', threshold: 1 })).toMatch(/^A products' total of 1 smallest currency unit or less .*for example, #1 in/u);
  });

  it('names every scope product with its current title and its id, and a removed one by its id', () => {
    const sentence: CouponReviewSentence = {
      kind: 'scope-products',
      products: [{ id: 'product-studio-bowl', title: 'Glazed bowl' }, { id: 'product-studio-mug', title: 'Glazed bowl' }, { id: 'product-studio-old', title: null }],
    };
    expect(english(sentence)).toBe('It works only on orders whose products are all among these 3 products (names as they are now): '
      + '“Glazed bowl” (id product-studio-bowl), “Glazed bowl” (id product-studio-mug), a product that no longer exists (id product-studio-old).');
    expect(english({ kind: 'scope-products', products: products(1) })).toBe('It works only on orders of this one product (name as it is now): “Item 0” (id product-0).');
    expect(polish({ kind: 'scope-products', products: [{ id: 'ID', title: 'TITLE' }] }))
      .toBe(expectedCouponReviewPl.scopeProductsOne.replace('PRODUCTS', expectedCouponReviewPl.scopeProduct));
    expect(polish({ kind: 'scope-products', products: [{ id: 'ID', title: null }] })).toContain(expectedCouponReviewPl.scopeProductGone);
  });

  it('counts uses, buyers and products in the singular and the plural', () => {
    expect(english({ kind: 'total-limit', count: 1 })).toBe('Once 1 use is recorded, new checkouts no longer accept the code.');
    expect(english({ kind: 'total-limit', count: 22 })).toBe('Once 22 uses are recorded, new checkouts no longer accept the code.');
    expect(english({ kind: 'buyer-limit', count: 1 })).toBe('Once 1 use with one email address is recorded, new checkouts with that address no longer accept the code; the buyer enters the email before the code is accepted.');
    expect(english({ kind: 'buyer-limit', count: 5 })).toBe('Once 5 uses with one email address are recorded, new checkouts with that address no longer accept the code; the buyer enters the email before the code is accepted.');
    expect(english({ kind: 'buyer-limit-email' })).toBe('The per-buyer limit is counted per email address given at checkout; a different address has its own count.');
    expect(english({ kind: 'total-limit', count: null })).toBe('No total limit.');
    expect(english({ kind: 'buyer-limit', count: null })).toBe('No limit per buyer.');
  });

  it.each([1, 2, 5, 22] as const)('states the Polish count %i', (count) => {
    expect(polish({ kind: 'buyer-limit', count })).toMatch(expectedCouponReviewPl.buyerLimit[count]);
    expect(polish({ kind: 'free-rounding', threshold: count })).toMatch(expectedCouponReviewPl.freeRounding[count]);
  });

  it.each([2, 4, 5, 22] as const)('counts %i scope products in Polish', (count) => {
    expect(polish({ kind: 'scope-products', products: products(count) })).toMatch(expectedCouponReviewPl.scopeProductsCount[count]);
  });

  it('states each claim in Polish in the words that carry it', () => {
    const claims = expectedCouponReviewPl.claims;
    expect(polish({ kind: 'coupon-created', code: 'CODE' })).toBe(expectedCouponReviewPl.created);
    expect(polish({ kind: 'percent-off', percent: 60 })).toMatch(claims.percentOff);
    expect(polish({ kind: 'amount-off', amountMinor: 1, currency: 'CUR' })).toMatch(claims.amountOff);
    expect(polish({ kind: 'products-total' })).toMatch(claims.productsTotal);
    expect(polish({ kind: 'coupon-where', salesLink: true })).toMatch(claims.where);
    expect(polish({ kind: 'coupon-where', salesLink: false })).toMatch(claims.whereNoSalesLink);
    expect(polishRaw({ kind: 'page-opened', endsAt: 'END', limited: false })).toMatch(claims.pageOpened);
    expect(polishRaw({ kind: 'page-opened', endsAt: null, limited: true })).toMatch(claims.pageOpenedLimit);
    expect(polishRaw({ kind: 'page-opened', endsAt: 'END', limited: true })).toMatch(claims.pageOpenedEndAndLimit);
    expect(polish({ kind: 'buyer-limit-email' })).toMatch(claims.buyerLimitEmail);
    expect(polish({ kind: 'renewals-not-counted' })).toMatch(claims.renewalsNotCounted);
    expect(polishRaw({ kind: 'never-works', endsAt: 'END' })).toMatch(claims.neverWorks);
    expect(polishRaw({ kind: 'window', startsAt: 'START', endsAt: 'END' })).toMatch(claims.windowFromApproval);
    expect(polish({ kind: 'free-full' })).toMatch(claims.freeFull);
    expect(polish({ kind: 'free-shipped' })).toMatch(claims.freeShipped);
    expect(polish({ kind: 'uses-kept' })).toMatch(claims.usesKept);
    expect(pl.changeProposals.couponUnreadable).toMatch(claims.unreadable);
    expect(pl.changeProposals.couponUnreadableEmpty).toMatch(claims.unreadable);
  });

  it('words what an archive does in English and in Polish', () => {
    const archive = expectedCouponReviewPl.archive;
    expect(english({ kind: 'archive-code', code: 'SPRING60' })).toBe('Approving archives the coupon with the code “SPRING60”: new checkouts no longer accept it.');
    expect(english({ kind: 'archive-page-opened' })).toBe('A checkout that already accepted the code can still be paid at the discounted price.');
    expect(english({ kind: 'archive-free-first-invoice' })).toBe('A subscription checkout whose first invoice the discount makes free is refused if it completes after the approval: no order and no access, although the payment provider has already started the subscription.');
    expect(english({ kind: 'archive-subscription-started' })).toBe('The payment provider keeps the discount on every invoice of a subscription started from a checkout that accepted the code before the approval.');
    expect(english({ kind: 'archive-renewals' })).toBe('Subscriptions that already have its discount keep it on their renewals.');
    expect(english({ kind: 'archive-final' })).toBe('An archived coupon cannot be made active again, and its code stays taken: no new coupon of this workspace can use it.');
    expect(polish({ kind: 'archive-code', code: 'CODE' })).toBe(archive.code);
    expect(polish({ kind: 'archive-page-opened' })).toMatch(archive.pageOpened);
    expect(polish({ kind: 'archive-free-first-invoice' })).toMatch(archive.freeFirstInvoice);
    expect(polish({ kind: 'archive-subscription-started' })).toMatch(archive.subscriptionStarted);
    expect(polish({ kind: 'archive-renewals' })).toMatch(archive.renewals);
    expect(polish({ kind: 'archive-final' })).toMatch(archive.final);
    expect(pl.changeProposals.couponArchiveUnreadable).toMatch(archive.unreadable);
    expect(pl.changeProposals.couponArchiveUnreadableEmpty).toMatch(archive.unreadable);
    expect(en.changeProposals.couponArchiveUnreadable).toBe('This change could not be read as a coupon archive, so its fields are listed below as they were stored.');
  });
});
