import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import type { MemberWithProductIds } from '#core/domain/index.js';

import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { DashboardPanel } from './DashboardPanel.js';

const product = (id: string, published: boolean) => ({
  id,
  tenantId: 't1',
  type: 'course',
  slug: id,
  title: `Product ${id}`,
  description: '',
  coverUrl: null,
  priceCents: 9900,
  currency: 'PLN',
  visibility: 'listed',
  published,
  accessItems: [],
  legacyId: null,
  createdAt: '2026-07-01T10:00:00.000Z',
});

const course = (id: string) => ({
  id,
  tenantId: 't1',
  name: `Course ${id}`,
  description: '',
  imageUrl: null,
  moduleOrder: [],
  legacyId: null,
  createdAt: '2026-07-01T10:00:00.000Z',
});

const member = (id: string, createdAt: string, activeProductIds: string[]): MemberWithProductIds => ({
  id,
  email: `${id}@together.dev`,
  displayName: null,
  tags: [],
  marketingConsents: {},
  externalCustomerIds: {},
  createdAt,
  deletedAt: null,
    bannedAt: null,
    bannedReason: null,
  productIds: activeProductIds,
  activeProductIds,
});

const members: MemberWithProductIds[] = [
  member('m1', '2026-07-01T10:00:00.000Z', ['p1']),
  member('m2', '2026-07-02T10:00:00.000Z', []),
  member('m3', '2026-07-03T10:00:00.000Z', ['p1', 'p2']),
  member('m4', '2026-07-04T10:00:00.000Z', []),
  member('m5', '2026-07-05T10:00:00.000Z', []),
  member('m6', '2026-07-06T10:00:00.000Z', []),
];

describe('DashboardPanel', () => {
  it('counts active members and reports removed accounts separately', async () => {
    const activeAndRemoved = [
      member('active-1', '2026-07-01T10:00:00.000Z', []),
      member('active-2', '2026-07-02T10:00:00.000Z', []),
      {
        ...member('removed', '2026-07-03T10:00:00.000Z', []),
        deletedAt: '2026-07-20T10:00:00.000Z',
      },
    ];
    server.use(
      http.get('/api/products', () =>
        HttpResponse.json({ ok: true, data: { products: [] } }),
      ),
      http.get('/api/courses', () =>
        HttpResponse.json({ ok: true, data: { courses: [] } }),
      ),
      http.get('/api/members', () =>
        HttpResponse.json({ ok: true, data: { members: activeAndRemoved } }),
      ),
      http.get('/api/sales/summary', () =>
        HttpResponse.json({
          ok: true,
          data: {
            summary: {
              revenueLast30Days: [],
              activeSubscriptions: 0,
              ordersLast30Days: 0,
            },
          },
        }),
      ),
    );

    renderWithProviders(<DashboardPanel />);

    const tile = await screen.findByTestId('dashboard-tile-members');
    expect(tile).toHaveTextContent('2');
    expect(tile).toHaveTextContent(en.dashboard.membersRemoved({ count: 1 }));
  });

  it('opens the page body with the KPI tiles', async () => {
    server.use(
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [] } })),
      http.get('/api/members', () => HttpResponse.json({ ok: true, data: { members } })),
      http.get('/api/sales/summary', () =>
        HttpResponse.json({
          ok: true,
          data: {
            summary: { revenueLast30Days: [], activeSubscriptions: 0, ordersLast30Days: 0 },
          },
        }),
      ),
    );

    renderWithProviders(<DashboardPanel />);

    const tiles = await screen.findByTestId('dashboard-tiles');
    const grid = screen.getByTestId('dashboard-grid');
    const column = grid.firstElementChild;
    expect(grid.children).toHaveLength(1);
    expect(Array.from(column?.children ?? [])).toEqual([tiles, screen.getByTestId('dashboard-recent-members')]);
    expect(screen.queryByTestId('tenant-setup-checklist')).not.toBeInTheDocument();
    expect(screen.queryByTestId('onboarding-checklist')).not.toBeInTheDocument();
  });

  it('places the provided aside beside a column containing the tiles and recent members', async () => {
    server.use(
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [] } })),
      http.get('/api/members', () => HttpResponse.json({ ok: true, data: { members } })),
      http.get('/api/sales/summary', () =>
        HttpResponse.json({
          ok: true,
          data: {
            summary: { revenueLast30Days: [], activeSubscriptions: 0, ordersLast30Days: 0 },
          },
        }),
      ),
    );

    renderWithProviders(<DashboardPanel aside={<div data-testid="dashboard-provided-aside" />} />);

    const grid = await screen.findByTestId('dashboard-grid');
    const tiles = screen.getByTestId('dashboard-tiles');
    const aside = screen.getByTestId('dashboard-aside');
    const column = grid.firstElementChild;
    expect([...grid.children]).toEqual([column, aside]);
    expect(Array.from(column?.children ?? [])).toEqual([tiles, screen.getByTestId('dashboard-recent-members')]);
    expect(aside).toContainElement(screen.getByTestId('dashboard-provided-aside'));
  });

  it('shows counts for products, courses, members and active grants plus recent members', async () => {
    server.use(
      http.get('/api/products', () =>
        HttpResponse.json({ ok: true, data: { products: [product('p1', true), product('p2', false)] } }),
      ),
      http.get('/api/courses', () =>
        HttpResponse.json({ ok: true, data: { courses: [course('c1')] } }),
      ),
      http.get('/api/members', () => HttpResponse.json({ ok: true, data: { members } })),
      http.get('/api/sales/summary', () =>
        HttpResponse.json({
          ok: true,
          data: {
            summary: {
              revenueLast30Days: [{ currency: 'PLN', amountCents: 14700 }],
              activeSubscriptions: 2,
              ordersLast30Days: 4,
            },
          },
        }),
      ),
    );

    renderWithProviders(<DashboardPanel />);

    expect(await screen.findByTestId('dashboard-tiles')).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-tile-products')).toHaveTextContent('2');
    expect(screen.getByTestId('dashboard-tile-products')).toHaveTextContent(
      en.dashboard.publishedDraft({ published: 1, draft: 1 }),
    );
    expect(screen.getByTestId('dashboard-tile-courses')).toHaveTextContent('1');
    expect(screen.getByTestId('dashboard-tile-members')).toHaveTextContent('6');
    expect(screen.getByTestId('dashboard-tile-grants')).toHaveTextContent('3');
    expect(screen.getByTestId('dashboard-tile-revenue')).toHaveTextContent('147');
    expect(screen.getByTestId('dashboard-tile-subscriptions')).toHaveTextContent('2');
    expect(screen.getByTestId('dashboard-tile-orders')).toHaveTextContent('4');
    expect(screen.getByTestId('dashboard-tile-products-headline')).toHaveTextContent('2');
    expect(screen.getByTestId('dashboard-tile-products-label')).toHaveTextContent(en.sections.products);
    expect(screen.getByTestId('dashboard-tile-products-detail')).toHaveTextContent(
      en.dashboard.publishedDraft({ published: 1, draft: 1 }),
    );
    expect(screen.getByTestId('dashboard-tile-revenue')).toHaveTextContent('PLN');
    expect(screen.getByTestId('dashboard-tile-subscriptions')).not.toHaveTextContent('PLN');

    const recent = screen.getAllByTestId('dashboard-member-row');
    expect(recent).toHaveLength(5);
    expect(recent[0]).toHaveTextContent('m6@together.dev');
    expect(recent[4]).toHaveTextContent('m2@together.dev');
  });
});
