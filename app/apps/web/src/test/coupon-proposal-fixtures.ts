import { single } from './course-proposal-fixtures.js';

type CouponRow = {
  code: string;
  kind: 'percent' | 'amount';
  value: number;
  currency?: string;
  scope: { kind: 'all' } | { kind: 'products'; productIds: string[] };
  appliesTo: 'one_time' | 'recurring' | 'both';
  recurringDuration?: 'first_invoice' | 'forever';
  startsAt?: string;
  endsAt?: string;
  maxRedemptions?: number;
  maxRedemptionsPerMember?: number;
};

const couponEffect = (row: CouponRow) => {
  const kept = row.scope.kind === 'products' ? [...row.scope.productIds].sort() : null;
  const stored = { ...row, recurringDuration: row.recurringDuration ?? 'first_invoice', status: 'active' };
  return {
    exists: { before: false, after: true },
    codeFree: { before: true, after: true },
    ...Object.fromEntries(Object.entries(stored).map(([field, value]) => [field, { before: null, after: value }])),
    ...(kept === null ? {} : { scopeProducts: { before: kept, after: kept } }),
  };
};

const coupon = (id: string, row: CouponRow, scopeProducts?: Array<{ id: string; title: string | null }>) =>
  single(id, '2026-11-30T09:00:00.000Z', {
    operation: 'coupon.create',
    target: { kind: 'coupon' as const, id: null },
    targetLabel: null,
    input: row,
    effect: couponEffect(row),
    ...(scopeProducts === undefined ? {} : { scopeProducts }),
  });

export const percentCouponProposal = coupon('proposal-coupon-percent', {
  code: 'SPRING60', kind: 'percent', value: 60, scope: { kind: 'all' }, appliesTo: 'one_time',
});

export const amountCouponProposal = coupon('proposal-coupon-amount', {
  code: 'STUDIO-50', kind: 'amount', value: 5_000, currency: 'PLN', scope: { kind: 'products', productIds: ['product-studio-bowl', 'product-studio-mug'] },
  appliesTo: 'both', recurringDuration: 'forever', maxRedemptions: 100, maxRedemptionsPerMember: 1,
}, [{ id: 'product-studio-bowl', title: 'Glazed bowl' }, { id: 'product-studio-mug', title: 'Glazed bowl' }]);

export const windowCouponProposal = {
  ...coupon('proposal-coupon-window', {
    code: 'AKADEMIA10', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'one_time',
    startsAt: '2030-01-01T08:00:00.000Z', endsAt: '2030-01-31T22:00:00.000Z', maxRedemptions: 22,
  }),
  status: 'applied' as const,
  decidedByUserId: 'fixture-user-studio-owner',
  decidedByEmail: 'creator@together.dev',
  decidedAt: '2026-11-30T11:00:00.000Z',
  appliedResourceId: 'coupon-akademia-10',
};

export const unreadableCouponProposal = {
  ...percentCouponProposal,
  id: 'proposal-coupon-unreadable',
  effect: { ...percentCouponProposal.effect, currency: { before: null, after: 'PLN' } },
};

export const goneProductCouponProposal = coupon('proposal-coupon-gone-product', {
  code: 'ACME-5', kind: 'amount', value: 500, currency: 'EUR', scope: { kind: 'products', productIds: ['product-acme-kit', 'product-acme-old'] },
  appliesTo: 'one_time', maxRedemptionsPerMember: 5,
}, [{ id: 'product-acme-kit', title: 'Starter kit, renamed' }, { id: 'product-acme-old', title: null }]);

export const subscriptionCouponProposal = coupon('proposal-coupon-subscription', {
  code: 'STUDIO-SUB', kind: 'percent', value: 20, scope: { kind: 'all' }, appliesTo: 'recurring', recurringDuration: 'forever', maxRedemptions: 10,
});

export const offMinuteCouponProposal = {
  ...percentCouponProposal,
  id: 'proposal-coupon-off-minute',
  effect: { ...percentCouponProposal.effect, endsAt: { before: null, after: '2030-01-31T22:00:30.000Z' } },
};

type ArchivedCoupon = { id: string; code: string; appliesTo: 'one_time' | 'recurring' | 'both'; recurringDuration: 'first_invoice' | 'forever' };

const archive = (id: string, row: ArchivedCoupon) =>
  single(id, '2026-12-01T09:00:00.000Z', {
    operation: 'coupon.archive',
    target: { kind: 'coupon' as const, id: row.id },
    targetLabel: null,
    input: { couponId: row.id },
    effect: {
      status: { before: 'active', after: 'archived' },
      code: { before: row.code, after: row.code },
      appliesTo: { before: row.appliesTo, after: row.appliesTo },
      recurringDuration: { before: row.recurringDuration, after: row.recurringDuration },
    },
  });

export const subscriptionArchiveProposal = archive('proposal-coupon-archive-subscription', {
  id: 'coupon-studio-sub', code: 'STUDIO-SUB', appliesTo: 'both', recurringDuration: 'forever',
});

export const oneTimeArchiveProposal = archive('proposal-coupon-archive-one-time', {
  id: 'coupon-acme-5', code: 'ACME-5', appliesTo: 'one_time', recurringDuration: 'first_invoice',
});

export const appliedArchiveProposal = {
  ...oneTimeArchiveProposal,
  status: 'applied' as const,
  decidedByUserId: 'fixture-user-studio-owner',
  decidedByEmail: 'creator@together.dev',
  decidedAt: '2026-12-01T11:00:00.000Z',
  appliedResourceId: 'coupon-acme-5',
};

export const staleArchiveProposal = {
  ...subscriptionArchiveProposal,
  status: 'stale' as const,
  decidedByUserId: 'fixture-user-studio-owner',
  decidedByEmail: 'creator@together.dev',
  decidedAt: '2026-12-01T11:00:00.000Z',
};

export const unreadableArchiveProposal = {
  ...oneTimeArchiveProposal,
  id: 'proposal-coupon-archive-unreadable',
  effect: { ...oneTimeArchiveProposal.effect, code: { before: 'ACME-5', after: 'ACME-6' } },
};
