import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { orderLineSchema, orderSchema, type Identity } from '#core/domain/index.js';
import type { ConsumerSalesOrder } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { registerConsumerSalesRoutes } from './consumer-sales-routes.js';

const identity: Identity = { userId: 'staff', email: 'staff@example.org', name: 'Staff', emailVerified: true, image: null, tenantAccess: 'staff', tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner', memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false };
const query = { from: '2026-09-01', to: '2026-09-30' };
const paidLine = orderLineSchema.parse({ productId: 'product', name: 'Material', productType: 'digital_download', grossCents: 123, netCents: 100, vatRate: 23, vatCents: 23, vatExemptionBasis: null, issuedCount: null });
const paidOrder = orderSchema.parse({ id: 'order-1', tenantId: 'workspace', memberId: 'member', productId: 'product', priceId: null, kind: 'one_time', status: 'paid', amountCents: 123, currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0, lines: [paidLine], createdAt: '2026-09-01T22:00:00.000Z' });
const harness = (actor = identity, rows: ConsumerSalesOrder[] = []) => {
  const app = new Hono<AppVars>();
  const listUninvoicedConsumers = vi.fn(async () => rows);
  app.use('*', async (c, next) => { c.set('identity', actor); await next(); });
  registerConsumerSalesRoutes(app, { consumerSales: { listUninvoicedConsumers } });
  return { app, listUninvoicedConsumers };
};

describe('consumer sales HTTP contracts', () => {
  it.each(['3&reportVersion=2', '2&reportVersion=3', '2&reportVersion=2'])('rejects repeated report versions %s before reading orders', async (versions) => {
    for (const format of ['json', 'csv']) {
      const h = harness();
      const response = await h.app.request(`/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30&format=${format}&reportVersion=${versions}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
      expect(response.headers.has('x-consumer-sales-version')).toBe(false);
      expect(h.listUninvoicedConsumers).not.toHaveBeenCalled();
    }
  });
  it.each(['json', 'csv'])('refuses a release 2 client when %s would hide cross-border exclusions', async (format) => {
    const response = await harness(identity, [{ ...paidOrder, crossBorderVatDecision: true }]).app.request(`/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30&format=${format}&reportVersion=2`);
    expect(response.status).toBe(503);
    expect(response.headers.has('x-consumer-sales-version')).toBe(false);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'unavailable', details: { reason: 'report_version_unavailable' } } });
  });
  it('serves the release 2 JSON and CSV shapes only when no cross-border exclusions are hidden', async () => {
    const h = harness(identity, [{ ...paidOrder, currency: 'EUR' }]);
    const path = '/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30&reportVersion=2';
    const json = await h.app.request(path);
    expect(json.headers.get('x-consumer-sales-version')).toBe('2');
    const body = await json.json();
    expect(body).toMatchObject({ ok: true, data: { foreignOrders: [{ orderId: 'order-1' }] } });
    expect(body.data).not.toHaveProperty('crossBorderOrders');
    const csv = await h.app.request(`${path}&format=csv`);
    expect(csv.headers.get('x-consumer-sales-version')).toBe('2');
    const text = await csv.text();
    expect(text).toContain('foreign_currency_or_billing_outside_poland');
    expect(text).not.toContain('cross_border_vat_decision');
    const current = await h.app.request(`${path.replace('reportVersion=2', 'reportVersion=3')}&format=csv`);
    expect(current.headers.get('x-consumer-sales-version')).toBe('3');
    expect(await current.text()).toContain('cross_border_vat_decision');
  });
  it.each(['2', '3', '1000'])('answers later clients requesting version %s with its own version', async (version) => {
    for (const format of ['json', 'csv']) {
      const response = await harness(identity, [{ ...paidOrder, currency: 'EUR' }]).app.request(`/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30&format=${format}&reportVersion=${version}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('x-consumer-sales-version')).toBe(version === '2' ? '2' : '3');
    }
  });
  it.each(['', '1', '2.5', '-2', '1001', 'Infinity', '2e0', '02', 'abc'])('rejects nonsensical report version %s', async (version) => {
    const response = await harness().app.request(`/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30&reportVersion=${version}`);
    expect(response.status).toBe(400);
    expect(response.headers.has('x-consumer-sales-version')).toBe(false);
  });
  it.each(['json', 'csv'])('refuses unmarked %s reports that hide exclusions, refunds or manual work', async (format) => {
    const cases: ConsumerSalesOrder[][] = [
      [{ ...paidOrder, currency: 'EUR' }],
      [{ ...paidOrder, crossBorderVatDecision: true }],
      [{ ...paidOrder, status: 'refunded' }],
      [{ ...paidOrder, status: 'partially_refunded', lines: [paidLine, orderLineSchema.parse({ productId: 'second', name: 'Second material', productType: 'digital_download', grossCents: 123, netCents: 117, vatRate: 5, vatCents: 6, vatExemptionBasis: null, issuedCount: null })], refunds: [{ id: 'refund-mixed', amountCents: 23, currency: 'PLN', recordedAt: '2026-09-10T12:00:00.000Z' }] }],
      [{ ...paidOrder, createdAt: '2026-08-01T12:00:00.000Z', status: 'refunded', refunds: [{ id: 'refund-1', amountCents: 123, currency: 'PLN', recordedAt: '2026-09-10T12:00:00.000Z' }] }],
      [{ ...paidOrder, status: 'partially_refunded', refunds: [{ id: 'refund-1', amountCents: 23, currency: 'PLN', recordedAt: '2026-09-10T12:00:00.000Z' }] }],
    ];
    for (const rows of cases) {
      const h = harness(identity, rows);
      const path = `/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30&format=${format}`;
      const legacy = await h.app.request(path);
      expect(legacy.status, JSON.stringify(rows)).toBe(503);
      expect(await legacy.json()).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('Reload'), details: { reason: 'report_version_unavailable' } } });
      const current = await h.app.request(`${path}&reportVersion=3`);
      expect(current.status).toBe(200);
      expect(current.headers.get('x-consumer-sales-version')).toBe('3');
      expect(current.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('still serves an unmarked plain-sale report with complete totals', async () => {
    const h = harness(identity, [paidOrder]);
    const response = await h.app.request('/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { totals: { grossCents: 123 }, orderIds: ['order-1'] } });
  });
  it('returns JSON and a raw downloadable CSV through the registered route', async () => {
    const h = harness();
    const json = await h.app.request('/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30');
    expect(json.status).toBe(200);
    expect(await json.json()).toMatchObject({ ok: true, data: { ...query, orderIds: [] } });
    expect(h.listUninvoicedConsumers).toHaveBeenCalledWith('workspace', query);
    const response = await h.app.request('/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30&format=csv');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="consumer-sales-2026-09-01-2026-09-30.csv"');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toContain('"TOTAL","0","0","0","0","0"');
  });
  it('preserves error envelopes for forbidden CSV requests without touching storage', async () => {
    const h = harness({ ...identity, staffRole: null, tenantAccess: 'member', memberId: 'member' });
    expect((await h.app.request('/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30&format=csv')).status).toBe(403);
    expect((await h.app.request('/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30')).status).toBe(403);
    expect(h.listUninvoicedConsumers).not.toHaveBeenCalled();
  });
  it.each(['', '?from=2026-09-01&to=2026-09-31', '?from=2026-09-30&to=2026-09-01', '?from=2026-09-01&to=2026-09-30&format=pdf'])('rejects an invalid query %s', async (search) => {
    const h = harness();
    expect((await h.app.request(`/api/orders/consumer-sales-summary${search}`)).status).toBe(400);
    expect(h.listUninvoicedConsumers).not.toHaveBeenCalled();
  });
  it.each([
    { from: '2026-09-30', to: '2026-09-01', details: { formErrors: ['Date range is reversed'], fieldErrors: {} } },
    { from: '2026-09-31', to: '2026-10-01', details: { formErrors: [], fieldErrors: { from: ['Invalid calendar day'] } } },
  ])('returns the same flattened date issues as the CLI for $from to $to', async ({ from, to, details }) => {
    const h = harness();
    const response = await h.app.request(`/api/orders/consumer-sales-summary?from=${from}&to=${to}`);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid consumer sales query', details } });
    expect(h.listUninvoicedConsumers).not.toHaveBeenCalled();
  });
});
