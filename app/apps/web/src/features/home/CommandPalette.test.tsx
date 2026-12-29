import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { sampleBundleOrder, sampleBundleProducts } from '../../test/sales-link-fixtures.js';
import { CommandPalette } from './CommandPalette.js';
import { PanelContextProvider } from './panel-context.js';
import { PanelCourseDetailRoute, PanelMemberDetailRoute } from './panel-routes.js';

const member = { id: 'm1', email: 'alex@example.org', displayName: 'Alex Reader', tags: [], marketingConsents: {}, externalCustomerIds: {}, createdAt: '2026-10-08T10:00:00.000Z', deletedAt: null, productIds: [], activeProductIds: [] };
const createdAt = '2026-10-08T10:00:00.000Z';

const courses = ['c1', 'c2'].map((id, index) => ({ id, tenantId: 't1', name: `Reader course ${String(index + 1)}`, description: `Description ${id}`, imageUrl: null, moduleOrder: [], legacyId: null, createdAt }));
const secondMember = { ...member, id: 'm2', email: 'jordan@example.org', displayName: 'Jordan Reader' };

const renderPalette = async (role: 'owner' | 'admin' = 'owner', initialEntry = '/', realDetails = false) => {
  const searches: string[] = [];
  server.use(
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: sampleBundleProducts } })),
    http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: realDetails ? courses : [{ ...courses[0], name: 'Reader course' }] } })),
    http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [] } })),
    http.get('/api/download-copies', () => HttpResponse.json({ ok: true, data: { copies: [] } })),
    http.get('/api/members/:id/grants', () => HttpResponse.json({ ok: true, data: { grants: [] } })),
    http.get('/api/members/:id/commerce', () => HttpResponse.json({ ok: true, data: { purchases: [], activeSubscriptions: [] } })),
    http.get('/api/members/:id/timeline', () => HttpResponse.json({ ok: true, data: { events: [] } })),
    http.get('/api/members/:id/learning-summary', () => HttpResponse.json({ ok: true, data: { summary: { lastActivityAt: null, courses: [] } } })),
    http.get('/api/members/:id/emails', () => HttpResponse.json({ ok: true, data: { sends: [] } })),
    http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [{ id: 'l1', tenantId: 't1', name: 'Reader lesson', contents: [], legacyId: null, createdAt }] } })),
    http.get('/api/members', () => HttpResponse.json({ ok: true, data: { members: realDetails ? [member, secondMember] : [member] } })),
    http.get('/api/orders', ({ request }) => {
      searches.push(new URL(request.url).searchParams.get('search') ?? '');
      return HttpResponse.json({ ok: true, data: { orders: [sampleBundleOrder], total: 1, page: 1, pageSize: 5 } });
    }),
  );
  const root = createRootRoute({ component: () => <PanelContextProvider value={{ tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: role, memberId: null }, email: 'staff@example.org', emailVerified: true }}><CommandPalette /><Outlet /></PanelContextProvider> });
  const paths = ['/', '/panel/products/new', '/panel/orders/verify/$token', '/panel/courses/$courseId', '/panel/lessons/$id', '/panel/products/$id', '/panel/members/$memberId', '/panel/sales/$id', '/panel/products/sales-links', '/panel/settings/redirects'];
  const router = createRouter({ routeTree: root.addChildren(paths.map((path) => createRoute({ getParentRoute: () => root, path, component: realDetails && path === '/panel/courses/$courseId' ? PanelCourseDetailRoute : realDetails && path === '/panel/members/$memberId' ? PanelMemberDetailRoute : () => null }))), history: createMemoryHistory({ initialEntries: [initialEntry] }) });
  await router.load();
  renderWithProviders(<RouterProvider router={router} />);
  return { router, searches };
};

const openPalette = async () => {
  await userEvent.click(await screen.findByTestId('command-palette-trigger'));
  return screen.findByRole('combobox', { name: en.commandPalette.trigger });
};

describe('CommandPalette', () => {
  it.each(['owner', 'admin'] as const)('offers redirect creation only to an owner, keeping redirect browsing for %s', async (role) => {
    const { router } = await renderPalette(role);
    await userEvent.type(await openPalette(), 'redirect');
    const list = within(screen.getByRole('listbox'));
    expect(list.getByRole('option', { name: en.redirects.title })).toBeInTheDocument();
    if (role === 'owner') expect(list.getByRole('option', { name: en.commandPalette.createRedirect })).toBeInTheDocument();
    else expect(list.queryByRole('option', { name: en.commandPalette.createRedirect })).toBeNull();
    await userEvent.click(list.getByRole('option', { name: en.redirects.title }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/panel/settings/redirects'));
  });

  it('discards the previous course draft when the palette changes the course', async () => {
    const saved: unknown[] = [];
    await renderPalette('owner', '/panel/courses/c1', true);
    server.use(http.post('/api/courses/update', async ({ request }) => {
      saved.push(await request.json());
      return HttpResponse.json({ ok: true, data: { course: courses[1] } });
    }));
    const description = await screen.findByLabelText(en.common.description);
    await userEvent.clear(description);
    await userEvent.type(description, 'Unsaved course one');
    await userEvent.type(await openPalette(), 'Reader course 2');
    await userEvent.click(await screen.findByRole('option', { name: /Reader course 2/ }));
    const navigationDialog = await screen.findByRole('dialog', { name: en.common.unsavedChanges });
    await userEvent.click(within(navigationDialog).getByRole('button', { name: en.studioEditor.discard }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByLabelText(en.common.description)).toHaveValue('Description c2'));
    await userEvent.type(screen.getByLabelText(en.common.description), ' edited');
    await userEvent.click(within(screen.getByTestId('editor-save-bar')).getByRole('button', { name: en.studioEditor.save }));
    await waitFor(() => expect(saved).toEqual([{ id: 'c2', description: 'Description c2 edited' }]));
  });

  it('clears the previous member grant draft when the palette changes the member', async () => {
    const saved: unknown[] = [];
    const { router } = await renderPalette('owner', '/panel/members/m1?grant=1', true);
    server.use(http.post('/api/grants', async ({ request }) => {
      saved.push(await request.json());
      return HttpResponse.json({ ok: true, data: { memberId: 'm2', grantId: 'g2', renewed: false } });
    }));
    await userEvent.click(await screen.findByRole('combobox', { name: en.members.productLabel }));
    await userEvent.click(await screen.findByRole('option', { name: 'Printed workbook' }));
    fireEvent.change(screen.getByLabelText(en.members.expiresOptional), { target: { value: '2027-01-01T12:00' } });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await screen.findByRole('combobox', { name: en.commandPalette.trigger });
    await userEvent.click(screen.getByRole('option', { name: en.members.grantProduct }));
    await userEvent.click(await screen.findByRole('option', { name: /Jordan Reader/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/panel/members/m2'));
    expect(new URLSearchParams(router.state.location.searchStr).get('grant')).toBe('1');
    const product = await screen.findByRole('combobox', { name: en.members.productLabel });
    expect(product).not.toHaveTextContent('Printed workbook');
    expect(screen.getByLabelText(en.members.expiresOptional)).toHaveValue('');
    expect(screen.getByRole('button', { name: en.members.grant })).toBeDisabled();
    await userEvent.click(product);
    await userEvent.click(await screen.findByRole('option', { name: 'Printed workbook' }));
    await userEvent.click(screen.getByRole('button', { name: en.members.grant }));
    await waitFor(() => expect(saved).toEqual([{ memberId: 'm2', productId: 'product-1', expiresAt: null }]));
  });

  it.each(['ctrlKey', 'metaKey'] as const)('opens using %s+K, closes with Escape and restores trigger focus', async (modifier) => {
    await renderPalette();
    const trigger = await screen.findByTestId('command-palette-trigger');
    fireEvent.keyDown(window, { key: 'k', [modifier]: true });
    const input = await screen.findByRole('combobox');
    await waitFor(() => expect(input).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it('ignores Mod+K when another editor already handled the shortcut', async () => {
    await renderPalette();
    const handled = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true });
    handled.preventDefault();
    window.dispatchEvent(handled);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('supports ArrowUp, ArrowDown and Enter without moving focus out of the input', async () => {
    const { router } = await renderPalette();
    const input = await openPalette();
    const first = screen.getAllByRole('option')[0];
    expect(first).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    expect(input).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/panel/products/new'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('command-palette-trigger')).not.toHaveFocus();
  });

  it('wraps selection at both ends of the result list', async () => {
    await renderPalette();
    await openPalette();
    await userEvent.keyboard('{ArrowUp}');
    const options = screen.getAllByRole('option');
    expect(options.at(-1)).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{ArrowDown}');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
  });

  it.each([
    ['Printed', 'Printed workbook', '/panel/products/product-1'],
    ['Reader course', 'Reader course', '/panel/courses/c1'],
    ['Reader lesson', 'Reader lesson', '/panel/lessons/l1'],
    ['alex@', 'Alex Reader', '/panel/members/m1'],
    ['Alex Smith', 'Alex Smith · Printed workbook', '/panel/sales/order-2026-001'],
  ])('searches live resources for %s and navigates to the result', async (query, label, path) => {
    const { router, searches } = await renderPalette();
    const input = await openPalette();
    await userEvent.type(input, query);
    const result = await screen.findByText(label, { exact: true });
    await userEvent.click(result);
    await waitFor(() => expect(router.state.location.pathname).toBe(path));
    expect(searches).toContain(query);
  });

  it.each(['f47ac10b-58cc-4372-a567-0e02b2c3d479', 'a'.repeat(64), `https://example.test/verify/${'b'.repeat(64)}`])('recognizes an order reference or verification token: %s', async (reference) => {
    const { router } = await renderPalette();
    const input = await openPalette();
    await userEvent.type(input, reference);
    const first = screen.getAllByRole('option')[0];
    expect(first).toHaveTextContent(en.orderVerification.title);
    await userEvent.keyboard('{Enter}');
    expect(router.state.location.pathname).toBe(`/panel/orders/verify/${reference.split('/').at(-1)}`);
  });

  it.each(['owner', 'admin'] as const)('gates proposals for %s', async (role) => {
    await renderPalette(role);
    const input = await openPalette();
    await userEvent.type(input, en.sections.proposals);
    const proposals = within(screen.getByRole('listbox')).queryByText(en.sections.proposals);
    if (role === 'owner') expect(proposals).toBeInTheDocument();
    else expect(proposals).toBeNull();
  });

  it('lets staff choose a member before granting access', async () => {
    const { router } = await renderPalette();
    await openPalette();
    await userEvent.click(screen.getByRole('option', { name: en.members.grantProduct }));
    await userEvent.click(await screen.findByRole('option', { name: /Alex Reader/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/panel/members/m1'));
    expect(new URLSearchParams(router.state.location.searchStr).get('grant')).toBe('1');
  });

  it.each([
    [en.salesLinks.create, '/panel/products/sales-links'],
    [en.commandPalette.createRedirect, '/panel/settings/redirects'],
  ])('opens the existing short form for %s', async (label, path) => {
    const { router } = await renderPalette();
    const input = await openPalette();
    await userEvent.type(input, label);
    await userEvent.click(screen.getByRole('option', { name: label }));
    await waitFor(() => expect(router.state.location.pathname).toBe(path));
    expect(new URLSearchParams(router.state.location.searchStr).get('new')).toBe('1');
  });

  it('keeps instant navigation available when a resource search fails', async () => {
    await renderPalette();
    server.use(http.get('/api/products', () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Unavailable' } }, { status: 500 })));
    const input = await openPalette();
    await userEvent.type(input, 'Products');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: en.sections.products })).toBeInTheDocument();
  });
});
