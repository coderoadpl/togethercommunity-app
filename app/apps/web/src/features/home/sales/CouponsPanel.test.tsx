import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { CouponCreatePage, CouponDetailPage, CouponsPanel } from './CouponsPanel.js';

const coupon = {
  id: 'coupon-1',
  tenantId: 'tenant-1',
  code: 'PARTNER20',
  kind: 'percent',
  value: 20,
  scope: { kind: 'all' },
  appliesTo: 'both',
  recurringDuration: 'forever',
  startsAt: null,
  endsAt: null,
  maxRedemptions: null,
  maxRedemptionsPerMember: null,
  status: 'active',
  partnerLabel: 'Partner A',
  stripeCouponId: null,
  stripePromotionCodeId: null,
  createdAt: '2026-07-01T00:00:00.000Z',
};

const item = {
  coupon,
  redemptions: 2,
  sessionsWithCode: 4,
  conversionRate: 0.5,
  grossAttributed: [{ currency: 'PLN', amountCents: 8000 }],
  discountGiven: [{ currency: 'PLN', amountCents: 2000 }],
  timeSeries: [{
    date: '2026-07-27',
    currency: 'PLN',
    redemptions: 2,
    grossAttributedCents: 8000,
    discountGivenCents: 2000,
  }],
};

describe('coupon sales surfaces', () => {
  it.each([false, true])('lists attribution, filters by partner, and opens settlement export (per-unit %s)', async (perUnit) => {
    const queries: string[] = [];
    server.use(
      http.get('/api/coupons', ({ request }) => {
        const search = new URL(request.url).search;
        queries.push(search);
        return HttpResponse.json({
          ok: true,
          data: {
            items: [{ ...item, coupon: perUnit ? { ...coupon, kind: 'amount', value: 1000, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'all', mode: 'per_unit' } } : coupon }],
            nextCursor: search.includes('cursorId=')
              ? null
              : { createdAt: coupon.createdAt, id: coupon.id },
          },
        });
      }),
      http.get('/api/coupons/export', () =>
        HttpResponse.json({
          ok: true,
          data: {
            filename: 'coupon-attribution.csv',
            mimeType: 'text/csv',
            content: 'code,redemptions\nPARTNER20,2',
          },
        }),
      ),
    );

    const root = createRootRoute();
    const listPage = createRoute({
      getParentRoute: () => root,
      path: '/panel/sales/coupons',
      component: CouponsPanel,
    });
    const createPage = createRoute({
      getParentRoute: () => root,
      path: '/panel/sales/coupons/new',
      component: () => <div>create</div>,
    });
    const detailPage = createRoute({
      getParentRoute: () => root,
      path: '/panel/sales/coupons/$couponId',
      component: () => <div>detail</div>,
    });
    const router = createRouter({
      routeTree: root.addChildren([listPage, createPage, detailPage]),
      history: createMemoryHistory({ initialEntries: ['/panel/sales/coupons'] }),
    });
    await router.load();
    renderWithProviders(<RouterProvider router={router} />);

    expect(await screen.findByTestId('coupon-row')).toHaveTextContent('PARTNER20');
    expect(screen.getByTestId('coupon-row')).toHaveTextContent('80.00');
    if (perUnit) expect(screen.getByTestId('coupon-row')).toHaveTextContent(en.coupons.everyUnit);
    else expect(screen.getByTestId('coupon-row')).not.toHaveTextContent(en.coupons.everyUnit);
    await userEvent.click(screen.getByRole('button', { name: en.coupons.nextPage }));
    await waitFor(() =>
      expect(queries.some((query) => query.includes('cursorId=coupon-1'))).toBe(true),
    );
    await userEvent.type(screen.getByTestId('coupon-partner-filter'), 'Partner A');
    await waitFor(() =>
      expect(queries.some((query) => query.includes('partnerLabel=Partner+A'))).toBe(true),
    );
    await userEvent.click(screen.getByTestId('coupons-export-csv'));
  });

  it('creates a coupon with the contract defaults', async () => {
    const payloads: unknown[] = [];
    server.use(
      http.get('/api/products', () =>
        HttpResponse.json({ ok: true, data: { products: [] } }),
      ),
      http.post('/api/coupons', async ({ request }) => {
        payloads.push(await request.json());
        return HttpResponse.json({ ok: true, data: { coupon } });
      }),
    );
    const root = createRootRoute();
    const createPage = createRoute({
      getParentRoute: () => root,
      path: '/panel/sales/coupons/new',
      component: CouponCreatePage,
    });
    const detailPage = createRoute({
      getParentRoute: () => root,
      path: '/panel/sales/coupons/$couponId',
      component: () => <div>detail</div>,
    });
    const router = createRouter({
      routeTree: root.addChildren([createPage, detailPage]),
      history: createMemoryHistory({ initialEntries: ['/panel/sales/coupons/new'] }),
    });
    await router.load();
    renderWithProviders(<RouterProvider router={router} />);

    await userEvent.type(await screen.findByLabelText(en.coupons.code), 'partner20');
    await userEvent.type(screen.getByLabelText(en.coupons.valuePercent), '20');
    await userEvent.type(screen.getByLabelText('Partner'), 'Partner A');
    await userEvent.click(screen.getByRole('button', { name: en.coupons.create }));

    await screen.findByText('detail');
    expect(payloads).toMatchObject([{
      code: 'partner20',
      kind: 'percent',
      value: 20,
      scope: { kind: 'all' },
      appliesTo: 'both',
      recurringDuration: 'first_invoice',
      partnerLabel: 'Partner A',
    }]);
  });

  it('creates a per-unit fixed coupon with one-time defaults and an explanation', async () => {
    const payloads: unknown[] = [];
    server.use(
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
      http.post('/api/coupons', async ({ request }) => {
        payloads.push(await request.json());
        return HttpResponse.json({ ok: true, data: { coupon: { ...coupon, kind: 'amount', currency: 'PLN', appliesTo: 'one_time', recurringDuration: 'first_invoice', scope: { kind: 'all', mode: 'per_unit' } } } });
      }),
    );
    const root = createRootRoute();
    const createPage = createRoute({ getParentRoute: () => root, path: '/panel/sales/coupons/new', component: CouponCreatePage });
    const detailPage = createRoute({ getParentRoute: () => root, path: '/panel/sales/coupons/$couponId', component: () => <div>detail</div> });
    const router = createRouter({ routeTree: root.addChildren([createPage, detailPage]), history: createMemoryHistory({ initialEntries: ['/panel/sales/coupons/new'] }) });
    await router.load();
    renderWithProviders(<RouterProvider router={router} />);
    await userEvent.type(await screen.findByLabelText(en.coupons.code), 'PERUNIT');
    expect(screen.queryByLabelText(en.coupons.mode)).not.toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(en.coupons.kindValue));
    await userEvent.click(screen.getByRole('option', { name: en.coupons.amount }));
    await userEvent.type(screen.getByLabelText(en.coupons.valueCents), '1000');
    await userEvent.click(screen.getByLabelText(en.coupons.mode));
    await userEvent.click(screen.getByRole('option', { name: en.coupons.everyUnit }));
    expect(screen.getByText(`${en.coupons.perUnitHelp} ${en.coupons.perUnitExample}`)).toBeVisible();
    expect(screen.getByLabelText(en.coupons.appliesTo)).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(screen.getByRole('button', { name: en.coupons.create }));
    await screen.findByText('detail');
    expect(payloads).toMatchObject([{ kind: 'amount', value: 1000, currency: 'PLN', scope: { kind: 'all', mode: 'per_unit' }, appliesTo: 'one_time', recurringDuration: 'first_invoice' }]);
  });

  it('shows coupon conversion and archives from detail', async () => {
    let archived = false;
    server.use(
      http.get('/api/coupons/coupon-1', () =>
        HttpResponse.json({
          ok: true,
          data: { item: { ...item, coupon: { ...coupon, status: archived ? 'archived' : 'active' } } },
        }),
      ),
      http.post('/api/coupons/archive', () => {
        archived = true;
        return HttpResponse.json({
          ok: true,
          data: { coupon: { ...coupon, status: 'archived' } },
        });
      }),
    );

    const root = createRootRoute();
    const detailPage = createRoute({
      getParentRoute: () => root,
      path: '/panel/sales/coupons/$couponId',
      component: () => <CouponDetailPage couponId="coupon-1" />,
    });
    const router = createRouter({
      routeTree: root.addChildren([detailPage]),
      history: createMemoryHistory({ initialEntries: ['/panel/sales/coupons/coupon-1'] }),
    });
    await router.load();
    renderWithProviders(<RouterProvider router={router} />);

    expect(await screen.findByText('50%')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.coupons.archive }));
    expect(archived).toBe(false);
    expect(await screen.findByText(en.coupons.archiveConfirmTitle)).toBeInTheDocument();
    expect(screen.getByText(en.coupons.archiveConfirmBody({ code: coupon.code }))).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('coupon-archive-confirm'));
    await waitFor(() => expect(archived).toBe(true));
  });
});
