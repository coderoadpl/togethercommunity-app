import { describe, expect, it, vi } from 'vitest';

import { orderLineSchema, orderSchema, type Identity } from '#core/domain/index.js';

import { consumerSalesToCsv, summarizeUninvoicedConsumerSales } from './consumer-sales.js';

const identity: Identity = { userId: 'staff', email: 'staff@example.org', name: 'Staff', emailVerified: true, image: null, tenantAccess: 'staff', tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner', memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false };
const query = { from: '2026-09-01', to: '2026-09-30' };
const line = (rate: 5 | 8 | 23 | 'exempt' | null, netCents: number, vatCents: number) => orderLineSchema.parse({ productId: 'product', name: 'Material', productType: 'digital_download', grossCents: netCents + vatCents, netCents, vatRate: rate, vatCents, vatExemptionBasis: null, issuedCount: null });
const order = (id: string, lines: ReturnType<typeof line>[]) => orderSchema.parse({ id, tenantId: 'workspace', memberId: 'member', productId: 'product', priceId: null, kind: 'one_time', status: 'paid', amountCents: lines.reduce((sum, item) => sum + item.grossCents, 0), currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0, lines, createdAt: '2026-09-01T22:00:00.000Z' });
const rows = [order('order-a', [line(5, 1000, 50), line(5, 2000, 100), line(8, 10000, 800)]), order('order-b', [line(23, 10000, 2300), line('exempt', 5000, 0)])];

describe('summarizeUninvoicedConsumerSales', () => {
  it('exports the recorded per-unit discount only at the eligible line rate', async () => {
    const paid = { ...order('per-unit', [
      { ...line(8, 6944, 556), productId: 'eligible', quantity: 3, discountCents: 3000 },
      { ...line(23, 2846, 654), productId: 'other' },
    ]), amountCents: 8000, couponId: 'coupon', discountCents: 3000 };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [paid] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.orders[0]?.rates.filter((row) => row.lineCount > 0)).toEqual([
      { rate: 8, orderCount: 1, lineCount: 1, grossCents: 4500, netCents: 4167, vatCents: 333, orderIds: ['per-unit'] },
      { rate: 23, orderCount: 1, lineCount: 1, grossCents: 3500, netCents: 2846, vatCents: 654, orderIds: ['per-unit'] },
    ]);
    expect(result.value.totals).toEqual({ orderCount: 1, lineCount: 2, grossCents: 8000, netCents: 7013, vatCents: 987 });
    const csv = consumerSalesToCsv(result.value);
    expect(csv).toContain('"8","1","1","4167","333","4500"');
    expect(csv).toContain('"23","1","1","2846","654","3500"');
  });

  it('sums stored values and counts each order once per rate and once in totals', async () => {
    const listUninvoicedConsumers = vi.fn(async () => rows);
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers } });
    expect(listUninvoicedConsumers).toHaveBeenCalledWith('workspace', query);
    expect(result).toMatchObject({ ok: true, value: {
      ...query, timezone: 'Europe/Warsaw', currency: 'PLN', orderIds: ['order-a', 'order-b'],
      rates: [
        { rate: 5, orderCount: 1, lineCount: 2, netCents: 3000, vatCents: 150, grossCents: 3150, orderIds: ['order-a'] },
        { rate: 8, orderCount: 1, lineCount: 1, netCents: 10000, vatCents: 800, grossCents: 10800, orderIds: ['order-a'] },
        { rate: 23, orderCount: 1, lineCount: 1, netCents: 10000, vatCents: 2300, grossCents: 12300, orderIds: ['order-b'] },
        { rate: 'exempt', orderCount: 1, lineCount: 1, netCents: 5000, vatCents: 0, grossCents: 5000, orderIds: ['order-b'] },
      ],
      totals: { orderCount: 2, lineCount: 5, netCents: 28000, vatCents: 3250, grossCents: 31250 },
      orders: [expect.objectContaining({ id: 'order-a', date: '2026-09-02', grossCents: 13950 }), expect.objectContaining({ id: 'order-b', date: '2026-09-02', grossCents: 17300 })],
      details: expect.any(Array),
      refundsNeedingManualAllocation: { count: 0, grossCents: 0, rows: [] },
      foreignOrders: [],
    } });
  });

  it('emits four rate rows, a distinct-order TOTAL and a second order section in cents', async () => {
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => rows } });
    if (!result.ok) throw new Error('Summary failed');
    const csv = consumerSalesToCsv(result.value).split('\n');
    expect(csv[0]).toBe('"summary","rate","order_count","line_count","net_cents","vat_cents","gross_cents","order_numbers","currency","from","to","timezone","generated_at"');
    expect(csv[1]).toContain('"summary","5","1","2","3000","150","3150","order-a"');
    expect(csv[5]).toContain('"summary","TOTAL","2","5","28000","3250","31250","order-a|order-b"');
    expect(csv).toContain('"details","order_number","paid_date","paid_date_source","refund_date","product","quantity","vat_rate","net_cents","vat_cents","gross_cents","currency","kind"');
    expect(csv).toContain('"refunds_needing_manual_allocation","order_number","refund_date","refunded_gross_cents","rates"');
    expect(csv).toContain('"foreign_currency_or_non_polish_vat","order_number","paid_date","paid_date_source","gross_cents","currency","reasons"');
    expect(consumerSalesToCsv({ ...result.value, orderIds: ['=formula'] })).toContain('"\'=formula"');
  });

  it('matches the four-section CSV snapshot with manual and foreign records', async () => {
    const manual = { ...order('manual', [line(5, 100, 5), line(23, 100, 23)]), refunds: [{ id: 'manual-part', amountCents: 50, currency: 'PLN', recordedAt: '2026-09-10T12:00:00.000Z' }] };
    const foreign = { ...order('euro', [line(5, 100, 5)]), currency: 'EUR' };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [manual, foreign] } });
    if (!result.ok) throw new Error('Summary failed');
    await expect(consumerSalesToCsv({ ...result.value, generatedAt: '2026-10-01T10:00:00.000Z' })).toMatchFileSnapshot('__snapshots__/consumer-sales.csv');
  });

  it('allocates the paid amount across discounted mixed-rate lines and CSV totals', async () => {
    const discounted = { ...order('discounted', [line(5, 100, 5), line(8, 100, 8), line(23, 100, 23), line('exempt', 100, 0)]), amountCents: 218, couponId: 'coupon', discountCents: 218 };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [discounted] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.rates.map((row) => row.grossCents)).toEqual([53, 54, 61, 50]);
    expect(result.value.rates.map((row) => row.netCents)).toEqual([50, 50, 50, 50]);
    expect(result.value.rates.map((row) => row.vatCents)).toEqual([3, 4, 11, 0]);
    expect(result.value.totals).toEqual({ orderCount: 1, lineCount: 4, netCents: 200, vatCents: 18, grossCents: 218 });
    expect(result.value.orders[0]?.grossCents).toBe(218);
    expect(consumerSalesToCsv(result.value)).toContain('"discounted"');
  });

  it('excludes zero-value orders from every section', async () => {
    const free = { ...order('free', [line(23, 0, 0)]), amountCents: 0 };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [free] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.orderIds).toEqual([]);
    expect(result.value.totals).toEqual({ orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 });
  });

  it('allocates mismatched stored gross even without a recorded discount', async () => {
    const paid = { ...order('adjusted', [line(23, 100, 23)]), amountCents: 61 };
    expect(await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [paid] } })).toMatchObject({ ok: true, value: { totals: { netCents: 50, vatCents: 11, grossCents: 61 } } });
  });

  it('refuses positive payments whose stored line gross cannot provide allocation weights', async () => {
    const paid = { ...order('unallocatable', [line(5, 0, 0)]), amountCents: 105 };
    expect(await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [paid] } })).toMatchObject({ ok: false, error: { code: 'validation', details: { orderIds: ['unallocatable'] } } });
  });

  it('requires order:export before reading the repository', async () => {
    const listUninvoicedConsumers = vi.fn(async () => rows);
    const deps = { consumerSales: { listUninvoicedConsumers } };
    expect(await summarizeUninvoicedConsumerSales({ identity, capabilities: ['order:read'] }, query, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(listUninvoicedConsumers).not.toHaveBeenCalled();
    expect(await summarizeUninvoicedConsumerSales({ identity, capabilities: ['order:export'] }, query, deps)).toMatchObject({ ok: true });
  });

  it.each([
    { from: '2026-09-31', to: '2026-10-01' },
    { from: '2026-10-01', to: '2026-09-01' },
    { from: '2026-09-01T00:00:00Z', to: '2026-09-30' },
  ])('rejects invalid calendar ranges without reading storage: %j', async (input) => {
    const listUninvoicedConsumers = vi.fn(async () => rows);
    expect(await summarizeUninvoicedConsumerSales({ identity }, input, { consumerSales: { listUninvoicedConsumers } })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(listUninvoicedConsumers).not.toHaveBeenCalled();
  });

  it('returns all four zero rows for an empty period', async () => {
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [] } });
    expect(result).toMatchObject({ ok: true, value: { rates: [ { grossCents: 0 }, { grossCents: 0 }, { grossCents: 0 }, { grossCents: 0 } ], orderIds: [], totals: { orderCount: 0, lineCount: 0, grossCents: 0 } } });
  });

  it('mirrors a full refund at each stored line rate', async () => {
    const paid = { ...order('full-refund', [line(5, 100, 5), line(23, 100, 23)]), status: 'refunded' as const, amountCents: 228, refunds: [{ id: 'refund-full', amountCents: 228, currency: 'PLN', recordedAt: '2026-09-10T12:00:00.000Z' }] };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [paid] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.details.filter((detail) => detail.kind === 'refund')).toHaveLength(2);
    expect(result.value.details.filter((detail) => detail.kind === 'refund').map((detail) => detail.rate)).toEqual([5, 23]);
    expect(result.value.totals).toEqual({ orderCount: 1, lineCount: 4, netCents: 0, vatCents: 0, grossCents: 0 });
    expect(result.value.refundsNeedingManualAllocation).toEqual({ count: 0, grossCents: 0, rows: [] });
  });

  it('reports a single-rate partial refund as a negative VAT row', async () => {
    const paid = { ...order('single-rate-refund', [line(23, 100, 23)]), status: 'partially_refunded' as const, refunds: [{ id: 'refund-single', amountCents: 50, currency: 'PLN', recordedAt: '2026-09-10T12:00:00.000Z' }] };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [paid] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.details.find((detail) => detail.kind === 'refund')).toMatchObject({ rate: 23, grossCents: -50, netCents: -41, vatCents: -9 });
    expect(result.value.refundsNeedingManualAllocation.count).toBe(0);
  });

  it('does not split a multi-rate partial refund and lists it for manual allocation', async () => {
    const paid = { ...order('manual-refund', [line(5, 100, 5), line(23, 100, 23)]), status: 'partially_refunded' as const, amountCents: 228, refunds: [{ id: 'refund-manual', amountCents: 50, currency: 'PLN', recordedAt: '2026-09-10T12:00:00.000Z' }] };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [paid] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.details.some((detail) => detail.kind === 'refund')).toBe(false);
    expect(result.value.refundsNeedingManualAllocation).toEqual({ count: 1, grossCents: 50, rows: [{ orderId: 'manual-refund', refundDate: '2026-09-10', refundedGrossCents: 50, rates: [5, 23] }] });
  });

  it('mirrors all lines once for multiple refunds completing a full refund on the same local day', async () => {
    const paid = { ...order('split-full-refund', [line(5, 100, 5), line(23, 100, 23)]), status: 'partially_refunded' as const, amountCents: 228, refunds: [
      { id: 'refund-one', amountCents: 100, currency: 'PLN', recordedAt: '2026-09-10T12:00:00.000Z' },
      { id: 'refund-two', amountCents: 128, currency: 'PLN', recordedAt: '2026-09-10T20:00:00.000Z' },
    ] };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [paid] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.details.filter((detail) => detail.kind === 'refund')).toHaveLength(2);
    expect(result.value.refundsNeedingManualAllocation.count).toBe(0);
    expect(result.value.totals.grossCents).toBe(0);
  });

  it('keeps multi-rate partial refunds manual across local days even when their sum becomes a full refund', async () => {
    const paid = { ...order('cross-period-full', [line(5, 100, 5), line(23, 100, 23)]), refunds: [
      { id: 'september', amountCents: 100, currency: 'PLN', recordedAt: '2026-09-30T21:59:59.000Z' },
      { id: 'october', amountCents: 128, currency: 'PLN', recordedAt: '2026-09-30T22:00:00.000Z' },
    ] };
    for (const [range, amount] of [[query, 100], [{ from: '2026-10-01', to: '2026-10-31' }, 128]] as const) {
      const result = await summarizeUninvoicedConsumerSales({ identity }, range, { consumerSales: { listUninvoicedConsumers: async () => [paid] } });
      if (!result.ok) throw new Error('Summary failed');
      expect(result.value.details.filter((detail) => detail.kind === 'refund')).toEqual([]);
      expect(result.value.refundsNeedingManualAllocation).toMatchObject({ count: 1, grossCents: amount });
    }
  });

  it('negates rounded net and VAT exactly for a small full refund', async () => {
    const paid = { ...order('rounding-tie', [line(8, 13, 1)]), refunds: [{ id: 'rounding', amountCents: 14, currency: 'PLN', recordedAt: '2026-09-10T12:00:00.000Z' }] };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [paid] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.details[1]).toMatchObject({ netCents: -13, vatCents: -1, grossCents: -14 });
    expect(result.value.totals).toMatchObject({ netCents: 0, vatCents: 0, grossCents: 0 });
  });

  it.each(['refunded', 'partially_refunded'] as const)('refuses %s orders without a dated refund ledger rather than inventing a refund date', async (status) => {
    const paid = { ...order('missing-ledger', [line(23, 100, 23)]), status };
    expect(await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [paid] } })).toMatchObject({ ok: false, error: { code: 'validation', details: { orderIds: ['missing-ledger'] } } });
  });

  it.each([{ amountCents: 200, currency: 'PLN' }, { amountCents: 50, currency: 'EUR' }, { amountCents: 0, currency: 'PLN' }])('refuses inconsistent refund ledger data: %j', async (refund) => {
    const paid = { ...order('invalid-refund', [line(23, 100, 23)]), refunds: [{ id: 'invalid', ...refund, recordedAt: '2026-09-10T12:00:00.000Z' }] };
    expect(await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [paid] } })).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('assigns a refund to its recording period even when the sale was earlier', async () => {
    const paid = { ...order('period-refund', [line(23, 100, 23)]), createdAt: '2026-08-31T22:00:00.000Z', status: 'partially_refunded' as const, refunds: [{ id: 'refund-period', amountCents: 50, currency: 'PLN', recordedAt: '2026-10-01T00:00:00.000Z' }] };
    const result = await summarizeUninvoicedConsumerSales({ identity }, { from: '2026-10-01', to: '2026-10-01' }, { consumerSales: { listUninvoicedConsumers: async () => [paid] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.details).toHaveLength(1);
    expect(result.value.details[0]).toMatchObject({ kind: 'refund', refundDate: '2026-10-01', grossCents: -50 });
  });

  it('keeps foreign-currency orders outside PLN totals', async () => {
    const foreign = { ...order('foreign-currency', [line(5, 100, 5)]), currency: 'EUR' };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [foreign] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.totals).toEqual({ orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 });
    expect(result.value.foreignOrders).toMatchObject([{ orderId: 'foreign-currency', currency: 'EUR', grossCents: 105, reasons: ['foreign_currency'] }]);
  });

  it('keeps a discounted bundle and shipping at their own stored rates on sale and full reversal', async () => {
    const paid = { ...order('shipped-bundle', [
      { ...line(5, 100, 5), name: 'Bundle print', productType: 'physical' as const, issuedCount: 0 },
      { ...line(8, 100, 8), name: 'Bundle download' },
      { ...line(23, 100, 23), name: 'Delivery', productType: 'shipping' as const, productId: 'shipping' },
    ]), amountCents: 230, discountCents: 106, refunds: [{ id: 'shipped-full', amountCents: 230, currency: 'PLN', recordedAt: '2026-09-10T12:00:00.000Z' }] };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [paid] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.details).toHaveLength(6);
    expect(result.value.details.filter((detail) => detail.product === 'Delivery')).toMatchObject([{ rate: 23, grossCents: 123 }, { rate: 23, grossCents: -123 }]);
    expect(result.value.rates.every((row) => row.grossCents === 0 && row.netCents === 0 && row.vatCents === 0)).toBe(true);
  });

  it('keeps a foreign billing country in PLN outside domestic totals without requiring a historical rate', async () => {
    const foreign = { ...order('non-polish', [line(null, 100, 5)]), billing: { nip: null, companyName: 'Buyer', address: 'Main Street 1', postalCode: '10115', city: 'Berlin', country: 'DE' } };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [foreign] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.totals.grossCents).toBe(0);
    expect(result.value.foreignOrders).toMatchObject([{ orderId: 'non-polish', currency: 'PLN', grossCents: 105, reasons: ['non_polish_vat'] }]);
  });

  it('prefers paidAt and exposes historical createdAt fallback in details and CSV', async () => {
    const paid = { ...order('payment-date', [line(5, 100, 5)]), createdAt: '2026-08-01T10:00:00.000Z', paidAt: '2026-08-31T22:00:00.000Z' };
    const result = await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => [paid, order('fallback', [line(5, 100, 5)])] } });
    if (!result.ok) throw new Error('Summary failed');
    expect(result.value.details).toMatchObject([{ paidDate: '2026-09-01', paidDateSource: 'paidAt' }, { paidDate: '2026-09-02', paidDateSource: 'createdAt' }]);
    expect(consumerSalesToCsv(result.value)).toContain('"2026-09-01","paidAt"');
    expect(consumerSalesToCsv(result.value)).toContain('"2026-09-02","createdAt"');
  });

  it('refuses unresolved stored rates and missing lines', async () => {
    for (const invalid of [[order('missing-rate', [line(null, 100, 0)])], [{ ...order('missing-lines', []), amountCents: 105 }]]) {
      expect(await summarizeUninvoicedConsumerSales({ identity }, query, { consumerSales: { listUninvoicedConsumers: async () => invalid } })).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
  });
});
