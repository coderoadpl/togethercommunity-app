import type { CouponReviewSentence, CouponScopeProduct } from '#core/domain/index.js';

import type { Messages } from '../../../i18n/index.js';

type Translations = Messages['changeProposals'];

type InstantFormat = (value: string) => string;
type AmountFormat = (amountMinor: number, currency: string) => string;
type ExampleFormat = (amountMinor: number) => string;

export interface CouponFormat {
  instant: InstantFormat;
  amount: AmountFormat;
  example: ExampleFormat;
}

type CouponPart = { kind: 'code'; value: string } | { kind: 'products'; products: readonly CouponScopeProduct[] };

type CouponTemplate = (...slots: string[]) => string;

export interface CouponMessage {
  text: CouponTemplate;
  parts: CouponPart[];
}

export const COUPON_PRODUCT_SEPARATOR = ', ';

const plain = (message: string): CouponMessage => ({ text: () => message, parts: [] });

export const couponMessage = (t: Translations, format: CouponFormat, sentence: CouponReviewSentence): CouponMessage => {
  switch (sentence.kind) {
    case 'coupon-created':
      return { text: (code = '') => t.couponCreated({ code }), parts: [{ kind: 'code', value: sentence.code }] };
    case 'coupon-where':
      return plain(sentence.salesLink ? t.couponWhere : t.couponWhereNoSalesLink);
    case 'percent-off':
      return plain(t.couponPercentOff({ percent: sentence.percent }));
    case 'amount-off':
      return plain(t.couponAmountOff({ amount: format.amount(sentence.amountMinor, sentence.currency), currency: sentence.currency }));
    case 'per-unit-off':
      return plain(t.couponPerUnitOff({ amount: format.amount(sentence.amountMinor, sentence.currency), currency: sentence.currency }));
    case 'free-per-unit':
      return plain(t.couponFreePerUnit);
    case 'products-total':
      return plain(t.couponProductsTotal);
    case 'purchase-kinds':
      return plain({ one_time: t.couponOneTimeOnly, recurring: t.couponSubscriptionsOnly, both: t.couponBothPurchaseKinds }[sentence.appliesTo]);
    case 'subscription-invoices':
      return plain(sentence.duration === 'forever' ? t.couponEveryInvoice : t.couponFirstInvoice);
    case 'subscription-created':
      return plain(t.couponSubscriptionCreated);
    case 'scope-all':
      return plain(t.couponScopeAll);
    case 'scope-products':
      return {
        text: (products = '') => sentence.perUnit === true ? t.couponScopePerUnitProducts({ products }) : t.couponScopeProducts({ products, count: sentence.products.length }),
        parts: [{ kind: 'products', products: sentence.products }],
      };
    case 'total-limit':
      return plain(sentence.count === null ? t.couponNoTotalLimit : t.couponTotalLimit({ count: sentence.count }));
    case 'buyer-limit':
      return plain(sentence.count === null ? t.couponNoBuyerLimit : t.couponBuyerLimit({ count: sentence.count }));
    case 'buyer-limit-email':
      return plain(t.couponBuyerLimitEmail);
    case 'uses-kept':
      return plain(t.couponUsesKept);
    case 'renewals-not-counted':
      return plain(t.couponRenewalsNotCounted);
    case 'window': {
      const { startsAt, endsAt } = sentence;
      return plain(t.couponWindow({ start: startsAt === null ? null : format.instant(startsAt), end: endsAt === null ? null : format.instant(endsAt) }));
    }
    case 'page-opened': {
      if (sentence.endsAt === null) return plain(t.couponPageOpenedLimit);
      const end = format.instant(sentence.endsAt);
      return plain(sentence.limited ? t.couponPageOpenedEndAndLimit({ end }) : t.couponPageOpened({ end }));
    }
    case 'never-works':
      return plain(t.couponNeverWorks({ end: format.instant(sentence.endsAt) }));
    case 'free-full':
      return plain(t.couponFreeFull);
    case 'free-amount':
      return plain(t.couponFreeAmount({ amount: format.amount(sentence.amountMinor, sentence.currency) }));
    case 'free-rounding':
      return plain(t.couponFreeRounding({ threshold: sentence.threshold, example: format.example(sentence.threshold) }));
    case 'free-shipped':
      return plain(t.couponFreeShipped);
    case 'archive-code':
      return { text: (code = '') => t.couponArchive({ code }), parts: [{ kind: 'code', value: sentence.code }] };
    case 'archive-page-opened':
      return plain(t.couponArchivePageOpened);
    case 'archive-free-first-invoice':
      return plain(t.couponArchiveFreeFirstInvoice);
    case 'archive-subscription-started':
      return plain(t.couponArchiveSubscriptionStarted);
    case 'archive-renewals':
      return plain(t.couponArchiveRenewals);
    case 'archive-final':
      return plain(t.couponArchiveFinal);
  }
};

export const couponProductMessage = (t: Translations, product: CouponScopeProduct): { text: (title: string, id: string) => string; title: string | null } =>
  product.title === null
    ? { text: (_title, id) => t.couponScopeProductGone({ id }), title: null }
    : { text: (title, id) => t.couponScopeProduct({ title, id }), title: product.title };

const plainPart = (t: Translations, part: CouponPart): string =>
  part.kind === 'code'
    ? part.value
    : part.products.map((product) => {
      const message = couponProductMessage(t, product);
      return message.text(message.title ?? '', product.id);
    }).join(COUPON_PRODUCT_SEPARATOR);

export const couponMessageText = (t: Translations, format: CouponFormat, sentence: CouponReviewSentence): string => {
  const message = couponMessage(t, format, sentence);
  return message.text(...message.parts.map((part) => plainPart(t, part)));
};
