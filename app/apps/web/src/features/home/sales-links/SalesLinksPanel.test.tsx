import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, it } from 'vitest';

import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { sampleBundleProducts } from '../../../test/sales-link-fixtures.js';
import { server } from '../../../test/server.js';
import { PanelContextProvider } from '../panel-context.js';
import { SalesLinksPanel } from './SalesLinksPanel.js';

it('opens the sales-link editor from the URL and removes the flag on cancel', async () => {
  server.use(
    http.get('/api/sales-links', () => HttpResponse.json({ ok: true, data: { salesLinks: [] } })),
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: sampleBundleProducts } })),
    http.get('/api/tenant/routing', () => HttpResponse.json({ ok: true, data: { routing: { tenantHost: 'acme.example.test', storageCorsOrigins: [], canonicalOrigin: 'https://acme.example.test', customDomains: [], customDomainTarget: 'example.test', apexDomainsSupported: false, canAddCustomDomain: true } } })),
  );
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: '/panel/products/sales-links',
    component: SalesLinksPanel,
  });
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/panel/products/sales-links?new=1'] }) });
  renderWithProviders(<PanelContextProvider value={{ tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: null }, email: 'staff@example.org', emailVerified: true }}><RouterProvider router={router} /></PanelContextProvider>);
  expect(await screen.findByRole('textbox', { name: en.salesLinks.internalTitle })).toHaveValue('');
  await userEvent.click(screen.getByRole('button', { name: en.common.cancel }));
  await waitFor(() => expect(router.state.location.searchStr).toBe(''));
  expect(screen.queryByRole('textbox', { name: en.salesLinks.internalTitle })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: en.salesLinks.create })).toBeInTheDocument();
});
