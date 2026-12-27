import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import type { MemberWithProductIds, OrderListItem } from '#core/domain/index.js';

import { actions } from '../../api.js';
import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { DashboardPanel } from './DashboardPanel.js';
import { PanelContextProvider } from './panel-context.js';
import { activeSubsection, studioSubsections } from './studio-navigation.js';
import { heldInvoice } from './sales/sales-test-fixtures.js';

const heldOrder = (id: string): OrderListItem => ({
  id, tenantId: 't1', memberId: 'm1', productId: 'p1', priceId: null,
  kind: 'one_time', status: 'paid', amountCents: 12300, currency: 'PLN',
  provider: 'stripe', providerObjectIds: {}, couponId: null, discountCents: 0,
  billing: null, createdAt: '2026-07-28T09:00:00.000Z', memberEmail: 'member@example.com',
  memberName: 'Ada', productTitle: 'Workshop', couponCode: null, mode: 'test',
  invoiceRequested: true, invoice: heldInvoice(id),
});

const member = (id: string, deletedAt: string | null = null): MemberWithProductIds => ({
  id, email: `${id}@example.test`, displayName: null, tags: [], marketingConsents: {}, externalCustomerIds: {},
  createdAt: `2026-07-0${id.slice(1)}T10:00:00.000Z`, deletedAt, bannedAt: null, bannedReason: null,
  productIds: ['p1'], activeProductIds: deletedAt === null ? ['p1'] : [],
});
const entries = [member('m1'), member('m2'), member('m3'), member('m4'), member('m5'), member('m6'), member('m7', '2026-07-10T00:00:00.000Z')];
const setup = (manual = false) => {
  const pages: number[] = [];
  server.use(
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
    http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [] } })),
    http.get('/api/members', () => HttpResponse.json({ ok: true, data: { members: entries } })),
    http.get('/api/sales/summary', () => HttpResponse.json({ ok: true, data: { summary: { revenueLast30Days: [{ currency: 'PLN', amountCents: 14700 }, { currency: 'EUR', amountCents: 1200 }], activeSubscriptions: 2, ordersLast30Days: 4 } } })),
    http.get('/api/orders', ({ request }) => {
      const url = new URL(request.url);
      if (url.searchParams.get('invoice') === 'with') pages.push(Number(url.searchParams.get('page')));
      return HttpResponse.json({ ok: true, data: { orders: [], total: url.searchParams.get('invoice') === 'with' ? 501 : 3, page: Number(url.searchParams.get('page') ?? 1), pageSize: Number(url.searchParams.get('pageSize') ?? 1) } });
    }),
    http.get('/api/reports', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null, openCount: 2 } })),
    http.get('/api/spaces/staff', () => HttpResponse.json({ ok: true, data: { spaces: [] } })),
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings: { name: 'Workspace', billingPortalUrl: null, bunnyStreamLibraryId: null, invoicingProvider: manual ? 'ksef' : null, ksefSubmissionMode: 'manual' } } })),
  );
  return pages;
};
const renderDashboard = async (role: 'owner' | 'admin' = 'owner', aside = false, access: { emailVerified?: boolean; impersonating?: boolean } = {}) => {
  const root = createRootRoute();
  const route = createRoute({ getParentRoute: () => root, path: '/panel', component: () => <PanelContextProvider value={{ tenant: { id: 't1', slug: 'studio', name: 'Workspace', staffRole: role, memberId: null }, email: 'creator@example.test', emailVerified: true, ...access }}><DashboardPanel {...(aside ? { setup: <div data-testid="provided-setup" />, gettingStarted: <div data-testid="provided-started" /> } : {})} /></PanelContextProvider> });
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/panel'] }) });
  await router.load();
  return renderWithProviders(<RouterProvider router={router} />);
};

describe('DashboardPanel', () => {
  it('starts Studio navigation without copying array methods and preserves destination order', () => {
    const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'toSorted');
    const destinations = studioSubsections(en).products ?? [];
    const before = [...destinations];
    Object.freeze(destinations);
    try {
      Reflect.deleteProperty(Array.prototype, 'toSorted');
      expect('toSorted' in Array.prototype).toBe(false);
      expect(activeSubsection('/panel/products/sales-links/example', destinations)).toBe('/panel/products/sales-links');
      expect(activeSubsection('/other', destinations)).toBe(false);
      expect(destinations).toEqual(before);
    } finally {
      if (descriptor !== undefined) Object.defineProperty(Array.prototype, 'toSorted', descriptor);
    }
  });

  it('starts the dashboard without copying array methods and keeps newest members first', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'toSorted');
    try {
      Reflect.deleteProperty(Array.prototype, 'toSorted');
      expect('toSorted' in Array.prototype).toBe(false);
      setup();
      await renderDashboard();
      const rows = await screen.findAllByTestId('dashboard-member-row');
      expect(rows).toHaveLength(5);
      expect(rows[0]).toHaveAttribute('href', '/panel/members/m6');
      expect(entries.map(({ id }) => id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7']);
    } finally {
      if (descriptor !== undefined) Object.defineProperty(Array.prototype, 'toSorted', descriptor);
    }
  });
  it('uses four balanced KPIs and separates currencies instead of adding them', async () => {
    setup();
    await renderDashboard();
    const tiles = await screen.findByTestId('dashboard-tiles');
    expect(tiles.children).toHaveLength(4);
    expect(screen.getAllByTestId('dashboard-revenue-currency')).toHaveLength(2);
    expect(screen.getByTestId('dashboard-tile-revenue')).not.toHaveTextContent('+');
    expect(screen.getByTestId('dashboard-tile-members')).toHaveTextContent(en.dashboard.membersTotal({ count: 6 }));
    expect(screen.getByTestId('dashboard-tile-members')).toHaveTextContent(en.dashboard.membersRemoved({ count: 1 }));
    expect(screen.getByTestId('dashboard-tile-orders')).toHaveTextContent('4');
    expect(screen.getByTestId('dashboard-tile-subscriptions')).toHaveTextContent('2');
    expect(await screen.findByTestId('dashboard-tile-spaces')).toHaveTextContent(`0 ${en.dashboard.spacesNoun({ count: 0 })}`);
  });

  it('links recent participants and quick actions, placing setup above the tiles and first steps beside them', async () => {
    setup();
    await renderDashboard('owner', true);
    const rows = await screen.findAllByTestId('dashboard-member-row');
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveAttribute('href', '/panel/members/m6');
    expect(screen.getByRole('link', { name: en.members.grantProduct })).toHaveAttribute('href', '/panel/members?grant=1');
    expect(screen.getByTestId('dashboard-setup')).toContainElement(screen.getByTestId('provided-setup'));
    expect(screen.getByTestId('dashboard-grid').firstElementChild).toBe(screen.getByTestId('dashboard-setup'));
    expect(screen.getByTestId('dashboard-getting-started')).toContainElement(screen.getByTestId('provided-started'));
    expect(screen.getByTestId('dashboard-getting-started').nextElementSibling).toBe(screen.getByTestId('dashboard-recent-members'));
  });

  it('does not request owner-only decisions for an admin', async () => {
    setup();
    let requests = 0;
    server.use(http.get('/api/change-proposals/summary', () => { requests += 1; return HttpResponse.json({ ok: true, data: { pending: 9, pendingGroups: 1, hasProposals: true } }); }));
    await renderDashboard('admin');
    await screen.findByTestId('dashboard-queue-reports');
    expect(screen.queryByTestId('dashboard-queue-proposals')).not.toBeInTheDocument();
    expect(requests).toBe(0);
  });

  it.each([
    ['before email verification', { emailVerified: false }],
    ['while impersonating', { impersonating: true }],
  ])('does not request decisions for an owner %s', async (_case, access) => {
    setup();
    let requests = 0;
    server.use(http.get('/api/change-proposals/summary', () => { requests += 1; return HttpResponse.json({ ok: true, data: { pending: 9, pendingGroups: 1, hasProposals: true } }); }));
    await renderDashboard('owner', false, access);
    await screen.findByTestId('dashboard-queue-reports');
    expect(screen.queryByTestId('dashboard-queue-proposals')).not.toBeInTheDocument();
    expect(requests).toBe(0);
  });

  it('bounds the manual KSeF scan to five pages and labels the lower bound', async () => {
    const pages = setup(true);
    server.use(http.get('/api/orders', ({ request }) => {
      const url = new URL(request.url);
      const page = Number(url.searchParams.get('page'));
      if (url.searchParams.get('invoice') !== 'with') return HttpResponse.json({ ok: true, data: { orders: [], total: 0, page: 1, pageSize: 1 } });
      pages.push(page);
      const orders = Array.from({ length: 100 }, (_, index) => ({ ...heldOrder(`o${(page - 1) * 100 + index}`), invoice: null }));
      return HttpResponse.json({ ok: true, data: { orders, total: 501, page, pageSize: 100 } });
    }));
    await renderDashboard();
    const queue = await screen.findByTestId('dashboard-queue-ksef');
    await within(queue).findByText(en.dashboard.atLeast({ count: 0 }));
    expect(pages).toEqual([1, 2, 3, 4, 5]);
    expect(queue).toHaveTextContent(en.dashboard.heldDerived);
    expect(queue).toHaveTextContent(en.dashboard.scanLimited);
    expect(queue).not.toHaveTextContent('The list changed during the check.');
  });

  it.each(['overlap', 'total-change'])('marks a changing scan as incomplete without double-counting held invoices: %s', async (scenario) => {
    setup(true);
    let pageCount = 0;
    server.use(http.get('/api/orders', ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get('page'));
      if (new URL(request.url).searchParams.get('invoice') !== 'with') return HttpResponse.json({ ok: true, data: { orders: [], total: 0, page: 1, pageSize: 1 } });
      pageCount += 1;
      const first = Array.from({ length: 100 }, (_, index) => ({ ...heldOrder(`o${index}`), invoice: index === 99 ? heldInvoice('o99') : null }));
      const orders = page === 1 ? first : scenario === 'overlap' ? [heldOrder('o99'), { ...heldOrder('o100'), invoice: null }] : [];
      return HttpResponse.json({ ok: true, data: { orders, total: scenario === 'total-change' && page > 1 ? 100 : 101, page, pageSize: 100 } });
    }));
    await renderDashboard();
    const queue = await screen.findByTestId('dashboard-queue-ksef');
    expect(await within(queue).findByText(en.dashboard.atLeast({ count: 1 }))).toBeInTheDocument();
    expect(queue).toHaveTextContent('The list changed during the check. Held invoices found so far: 1.');
    expect(queue).not.toHaveTextContent(en.dashboard.scanLimited);
    expect(pageCount).toBe(2);
  });

  it('never presents a failed scan as a count', async () => {
    setup(true);
    let fail = true;
    server.use(http.get('/api/orders', ({ request }) => new URL(request.url).searchParams.get('invoice') === 'with' && fail ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Unavailable' } }, { status: 500 }) : HttpResponse.json({ ok: true, data: { orders: [], total: 0, page: 1, pageSize: 1 } })));
    await renderDashboard();
    const queue = await screen.findByTestId('dashboard-queue-ksef');
    await within(queue).findByText(en.dashboard.scanFailed);
    expect(within(queue).getByRole('button', { name: en.common.retry })).toBeInTheDocument();
    expect(queue).not.toHaveTextContent(en.dashboard.atLeast({ count: 0 }));
    fail = false;
    await userEvent.click(within(queue).getByRole('button', { name: en.common.retry }));
    await waitFor(() => expect(within(queue).queryByText(en.dashboard.scanFailed)).not.toBeInTheDocument());
    expect(within(queue).getByRole('link')).toHaveAttribute('href', '/panel/sales?invoice=with');
    expect(await within(queue).findByText('0')).toBeInTheDocument();
  });

  it('counts and links only invoice requests that have no invoice', async () => {
    setup();
    const orders = [heldOrder('invoiced'), { ...heldOrder('awaiting'), invoice: null }];
    server.use(http.get('/api/orders', ({ request }) => {
      const url = new URL(request.url);
      const filtered = orders.filter((order) => url.searchParams.get('invoiceRequested') === 'yes' && order.invoiceRequested && (url.searchParams.get('invoice') !== 'without' || order.invoice === null));
      return HttpResponse.json({ ok: true, data: { orders: filtered.slice(0, 1), total: filtered.length, page: 1, pageSize: 1 } });
    }));
    await renderDashboard();
    const queue = await screen.findByTestId('dashboard-queue-requested');
    expect(await within(queue).findByText('1')).toBeInTheDocument();
    expect(queue).toHaveAttribute('href', '/panel/sales?invoiceRequested=yes&invoice=without');
  });

  it.each(['manual', 'automatic'])('keeps held invoices visible in automatic submission starting from %s mode', async (initialMode) => {
    setup(true);
    let mode = initialMode;
    server.use(
      http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings: { name: 'Workspace', billingPortalUrl: null, bunnyStreamLibraryId: null, invoicingProvider: 'ksef', ksefSubmissionMode: mode } } })),
      http.get('/api/orders', () => HttpResponse.json({ ok: true, data: { orders: [heldOrder('held')], total: 1, page: 1, pageSize: 100 } })),
    );
    const { queryClient } = await renderDashboard();
    const queue = await screen.findByTestId('dashboard-queue-ksef');
    expect(await within(queue).findByText('1')).toBeInTheDocument();
    mode = 'automatic';
    await queryClient.invalidateQueries({ queryKey: actions.tenantSettings.queryKey });
    expect(screen.getByTestId('dashboard-queue-ksef')).toBeInTheDocument();
    expect(await within(screen.getByTestId('dashboard-queue-ksef')).findByText('1')).toBeInTheDocument();
  });

  it('does not scan invoices without a KSeF provider', async () => {
    const pages = setup();
    await renderDashboard();
    await screen.findByTestId('dashboard-queue-packing');
    await waitFor(() => expect(screen.queryByTestId('dashboard-queue-ksef')).not.toBeInTheDocument());
    expect(pages).toEqual([]);
  });
});
