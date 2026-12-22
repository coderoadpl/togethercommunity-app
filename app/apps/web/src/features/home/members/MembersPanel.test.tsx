import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { grantProductToMemberInputSchema, type MemberWithProductIds } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { AddMemberDialog } from './AddMemberDialog.js';
import { MembersPanel } from './MembersPanel.js';
import { TenantAuditLogSection } from './TenantAuditLogSection.js';

const members: MemberWithProductIds[] = [
  {
    id: 'member-1',
    email: 'student1@together.dev',
    displayName: 'Student One',
    tags: [],
    marketingConsents: {},
    externalCustomerIds: {},
    createdAt: '2026-07-12T10:00:00.000Z',
    deletedAt: null,
    bannedAt: null,
    bannedReason: null,
    productIds: ['p1', 'p2'],
    activeProductIds: ['p1'],
  },
  {
    id: 'member-2',
    email: 'student2@together.dev',
    displayName: null,
    tags: [],
    marketingConsents: {},
    externalCustomerIds: {},
    createdAt: '2026-07-12T11:00:00.000Z',
    deletedAt: null,
    bannedAt: null,
    bannedReason: null,
    productIds: [],
    activeProductIds: [],
  },
  {
    id: 'member-3',
    email: 'expired@together.dev',
    displayName: 'Expired Grants',
    tags: [],
    marketingConsents: {},
    externalCustomerIds: {},
    createdAt: '2026-07-12T12:00:00.000Z',
    deletedAt: null,
    bannedAt: null,
    bannedReason: null,
    productIds: ['p3'],
    activeProductIds: [],
  },
];

const useMembers = () =>
  server.use(http.get('/api/members', () => HttpResponse.json({ ok: true, data: { members } })));

const products = ['Guide', 'Course'].map((title, index) => ({
  id: `product-${index}`, tenantId: 'tenant', type: 'digital_download', title, slug: title.toLowerCase(),
  description: '', coverUrl: null, priceCents: 0, currency: 'PLN', visibility: 'listed', salesChannel: 'any',
  deliveryMethod: 'pickup', published: true, accessItems: [], legacyId: null, createdAt: '2026-07-12T10:00:00.000Z',
}));

beforeEach(() => {
  server.use(http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products } })));
});

const newMember: MemberWithProductIds = {
  id: 'new-member', email: 'new@example.test', displayName: 'New Member', tags: [],
  marketingConsents: {}, externalCustomerIds: {}, createdAt: '2026-07-12T13:00:00.000Z',
  deletedAt: null, bannedAt: null, bannedReason: null, productIds: ['product-0', 'product-1'],
  activeProductIds: ['product-0', 'product-1'],
};
const newMemberPath = '/panel/members/new-member';
const listResponse = (entries: MemberWithProductIds[]) => HttpResponse.json({ ok: true, data: { members: entries } });

const holdResponse = () => {
  let release = (): void => undefined;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  return { pending, release };
};

const mockMemberCreation = () => {
  const received: unknown[] = [];
  server.use(
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products } })),
    http.post('/api/members', async ({ request }) => {
      received.push(await request.json());
      return HttpResponse.json({ ok: true, data: { memberId: newMember.id } });
    }),
  );
  return received;
};

const memberDialog = () => within(screen.getByRole('dialog', { name: en.members.add }));

const enterNewMemberEmail = (user: ReturnType<typeof userEvent.setup>) =>
  user.type(memberDialog().getByRole('textbox', { name: en.members.colEmail }), newMember.email);

const submitNewMember = async () => {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: en.members.add }));
  await enterNewMemberEmail(user);
  await user.click(memberDialog().getByRole('button', { name: en.members.add }));
};

const renderPanel = async (initialEntry = '/panel/members', extra?: ReactNode) => {
  const rootRoute = createRootRoute();
  const listRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/members',
    component: () => <><MembersPanel />{extra}</>,
  });
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/members/$memberId',
    component: () => <div>{detailRoute.useParams().memberId}</div>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([listRoute, detailRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  await router.load();
  return { ...renderWithProviders(<RouterProvider router={router} />), router };
};

const watchNewMemberNavigation = ({ queryClient, router }: Awaited<ReturnType<typeof renderPanel>>) => {
  const cachedMemberIdsAtNavigation: string[][] = [];
  const unsubscribe = router.subscribe('onBeforeNavigate', ({ toLocation }) => {
    if (toLocation.pathname !== newMemberPath) return;
    const cached = queryClient.getQueryData<{ members: MemberWithProductIds[] }>(actions.members.queryKey);
    cachedMemberIdsAtNavigation.push(cached?.members.map(({ id }) => id) ?? []);
  });
  return { cachedMemberIdsAtNavigation, unsubscribe };
};

describe('MembersPanel', () => {
  it('opens the addressable grant picker and preserves unrelated search on close', async () => {
    useMembers();
    server.use(http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products } })));
    const { router } = await renderPanel('/panel/members?grant=1&keep=value');
    expect(await screen.findByRole('combobox', { name: en.sales.member })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.common.cancel }));
    await waitFor(() => expect(router.state.location.searchStr).toBe('?keep=value'));
    expect(screen.queryByRole('combobox', { name: en.sales.member })).not.toBeInTheDocument();
  });

  it('clears bulk selection on filter change and distinguishes no-access from expired members', async () => {
    useMembers();
    await renderPanel();
    const rows = await screen.findAllByTestId('member-row');
    expect(rows[0]).toHaveTextContent(en.members.expired);
    expect(rows[1]).toHaveTextContent(en.members.noAccess);
    expect(rows[2]).toHaveTextContent(en.members.active);
    await userEvent.click(screen.getByRole('checkbox', { name: en.members.selectMember({ email: 'student1@together.dev' }) }));
    expect(screen.getByTestId('members-bulk-bar')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('members-grant-filter-expired'));
    await waitFor(() => expect(screen.queryByTestId('members-bulk-bar')).not.toBeInTheDocument());
  });

  it('grants sequentially, stops on failure and keeps failed and unprocessed members selected', async () => {
    useMembers();
    const received: string[] = [];
    let fail = true;
    server.use(
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products } })),
      http.post('/api/grants', async ({ request }) => {
        const { memberId: id } = grantProductToMemberInputSchema.parse(await request.json());
        received.push(id);
        if (id === 'member-2' && fail) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Unavailable' } }, { status: 500 });
        return HttpResponse.json({ ok: true, data: { memberId: id, grantId: `grant-${id}`, renewed: false } });
      }),
    );
    await renderPanel();
    await screen.findAllByTestId('member-row');
    for (const id of ['student1@together.dev', 'student2@together.dev', 'expired@together.dev']) await userEvent.click(screen.getByRole('checkbox', { name: en.members.selectMember({ email: id }) }));
    await userEvent.click(within(screen.getByTestId('members-bulk-bar')).getByRole('button', { name: en.members.grantProduct }));
    await userEvent.click(await screen.findByRole('combobox', { name: en.members.productLabel }));
    await userEvent.click(await screen.findByRole('option', { name: 'Guide' }));
    await userEvent.click(screen.getByRole('button', { name: en.members.grant }));
    await screen.findByText(new RegExp(en.members.bulkStopped.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    expect(received).toEqual(['member-1', 'member-2']);
    expect(screen.getByTestId('members-bulk-bar')).toHaveTextContent(en.members.selectedCount({ count: 2 }));
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: en.common.retry }));
    await waitFor(() => expect(received).toEqual(['member-1', 'member-2', 'member-2', 'member-3']));
    await waitFor(() => expect(screen.queryByTestId('members-bulk-bar')).not.toBeInTheDocument());
  });
  it.each(['', '2026-08-01T12:00'])('skips existing product access in a mixed bulk grant with expiry %s', async (expiry) => {
    const received: unknown[] = [];
    server.use(
      http.get('/api/members', () => listResponse(members.map((member) => member.id === 'member-1' ? { ...member, activeProductIds: ['product-0'] } : member))),
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products } })),
      http.post('/api/grants', async ({ request }) => {
        const input = grantProductToMemberInputSchema.parse(await request.json());
        received.push(input);
        return HttpResponse.json({ ok: true, data: { memberId: input.memberId, grantId: `grant-${input.memberId}`, renewed: false } });
      }),
    );
    await renderPanel();
    await userEvent.click(await screen.findByRole('checkbox', { name: en.members.selectPage }));
    await userEvent.click(within(screen.getByTestId('members-bulk-bar')).getByRole('button', { name: en.members.grantProduct }));
    await userEvent.click(await screen.findByRole('combobox', { name: en.members.productLabel }));
    await userEvent.click(await screen.findByRole('option', { name: 'Guide' }));
    const drawer = within(screen.getByRole('button', { name: en.members.grant }).closest('form') ?? document.body);
    expect(drawer.queryByText(/student1@together.dev/)).not.toBeInTheDocument();
    expect(drawer.getByText(/student2@together.dev/)).toBeInTheDocument();
    expect(screen.getByText('Members who already have this product will be skipped: 1')).toBeInTheDocument();
    if (expiry) fireEvent.change(screen.getByLabelText(en.members.expiresOptional), { target: { value: expiry } });
    await userEvent.click(screen.getByRole('button', { name: en.members.grant }));
    await waitFor(() => expect(received).toHaveLength(2));
    expect(received).toEqual(['member-3', 'member-2'].map((memberId) => ({ memberId, productId: 'product-0', expiresAt: expiry ? new Date(expiry).toISOString() : null })));
  });

  it('can grant another product from a single member row after completing the first grant', async () => {
    useMembers();
    const received: unknown[] = [];
    server.use(
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products } })),
      http.post('/api/grants', async ({ request }) => {
        const input = grantProductToMemberInputSchema.parse(await request.json());
        received.push(input);
        return HttpResponse.json({ ok: true, data: { memberId: input.memberId, grantId: `grant-${received.length}`, renewed: false } });
      }),
    );
    await renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: en.members.rowActions({ email: 'student1@together.dev' }) }));
    await userEvent.click(await screen.findByRole('menuitem', { name: en.members.grantProduct }));
    for (const product of ['Guide', 'Course']) {
      await userEvent.click(await screen.findByRole('combobox', { name: en.members.productLabel }));
      await userEvent.click(await screen.findByRole('option', { name: product }));
      await userEvent.click(screen.getByRole('button', { name: en.members.grant }));
      await screen.findByText(en.members.grantComplete);
      if (product === 'Guide') await userEvent.click(screen.getByRole('button', { name: en.members.grantAnother }));
    }
    expect(received).toEqual(['product-0', 'product-1'].map((productId) => ({ memberId: 'member-1', productId, expiresAt: null })));
  });

  it('settles an in-flight grant after Back and excludes it when returning with Forward', async () => {
    useMembers();
    const response = holdResponse();
    const received: string[] = [];
    server.use(
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products } })),
      http.post('/api/grants', async ({ request }) => {
        const { memberId } = grantProductToMemberInputSchema.parse(await request.json());
        received.push(memberId);
        if (received.length === 1) await response.pending;
        return HttpResponse.json({ ok: true, data: { memberId, grantId: `grant-${memberId}`, renewed: false } });
      }),
    );
    const { router, queryClient } = await renderPanel();
    await userEvent.click(await screen.findByRole('checkbox', { name: en.members.selectPage }));
    await userEvent.click(within(screen.getByTestId('members-bulk-bar')).getByRole('button', { name: en.members.grantProduct }));
    await userEvent.click(await screen.findByRole('combobox', { name: en.members.productLabel }));
    await userEvent.click(await screen.findByRole('option', { name: 'Guide' }));
    const invalidation = vi.spyOn(queryClient, 'invalidateQueries');
    try {
      await userEvent.click(screen.getByRole('button', { name: en.members.grant }));
      await waitFor(() => expect(received).toEqual(['member-3']));
      router.history.back();
      await waitFor(() => expect(screen.queryByRole('button', { name: en.members.granting })).not.toBeInTheDocument());
      response.release();
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      await waitFor(() => expect(screen.getByTestId('members-bulk-bar')).toHaveTextContent(en.members.selectedCount({ count: 2 })));
      expect(invalidation).toHaveBeenCalledWith(actions.membersInvalidates());
      expect(invalidation).toHaveBeenCalledWith(actions.memberGrantsInvalidates('member-3'));
      router.history.forward();
      await userEvent.click(await screen.findByRole('combobox', { name: en.members.productLabel }));
      await userEvent.click(await screen.findByRole('option', { name: 'Guide' }));
      await userEvent.click(screen.getByRole('button', { name: en.members.grant }));
      await waitFor(() => expect(received).toEqual(['member-3', 'member-2', 'member-1']));
    } finally {
      response.release();
    }
  });

  beforeEach(() => {
    server.use(
      http.get('/api/members/erasure-requests', () =>
        HttpResponse.json({ ok: true, data: { requests: [] } }),
      ),
      http.get('/api/tenant/audit-events', () =>
        HttpResponse.json({ ok: true, data: { events: [], nextCursor: null } }),
      ),
    );
  });

  it('offers a dedicated checkout-link navigation action when there are no members', async () => {
    server.use(
      http.get('/api/members', () => HttpResponse.json({ ok: true, data: { members: [] } })),
    );

    await renderPanel();

    expect(await screen.findByText(en.members.empty)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.members.checkoutLinkAction })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: en.members.checkoutLinkAction })).toBeNull();
  });

  it('opens the invite anchor, submits selected products and waits for the new member before navigating', async () => {
    const received = mockMemberCreation();
    let refetchStarted = false;
    const refetch = holdResponse();
    server.use(http.get('/api/members', async () => {
      if (received.length === 0) return listResponse(members);
      refetchStarted = true;
      await refetch.pending;
      return listResponse([...members, newMember]);
    }));
    const panel = await renderPanel();
    const { cachedMemberIdsAtNavigation, unsubscribe } = watchNewMemberNavigation(panel);
    try {
      const add = screen.getByRole('button', { name: en.members.add });
      expect(add).toHaveAttribute('id', 'invite-members');
      const user = userEvent.setup();
      await user.click(add);
      const dialog = memberDialog();
      const submit = dialog.getByRole('button', { name: en.members.add });
      expect(submit).toBeDisabled();
      await enterNewMemberEmail(user);
      await user.type(dialog.getByRole('textbox', { name: en.members.addDisplayName }), 'New Member');
      await user.click(await dialog.findByRole('checkbox', { name: 'Guide' }));
      await user.click(dialog.getByRole('checkbox', { name: 'Course' }));
      await user.click(submit);
      await waitFor(() => expect(refetchStarted).toBe(true));
      expect(panel.router.state.location.pathname).toBe('/panel/members');
      expect(dialog.getByRole('button', { name: en.members.adding })).toBeDisabled();
      refetch.release();
      await waitFor(() => expect(panel.router.state.location.pathname).toBe(newMemberPath));
      expect(cachedMemberIdsAtNavigation).toEqual([[...members.map(({ id }) => id), newMember.id]]);
      expect(received).toEqual([{ email: 'new@example.test', displayName: 'New Member', productIds: ['product-0', 'product-1'] }]);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    } finally {
      refetch.release();
      unsubscribe();
    }
  });

  it('replaces an in-flight initial member list request after creating a member', async () => {
    const initialList = holdResponse();
    const refreshedList = holdResponse();
    const received = mockMemberCreation();
    let listRequests = 0;
    server.use(http.get('/api/members', async () => {
      listRequests += 1;
      if (received.length === 0) {
        await initialList.pending;
        return listResponse(members);
      }
      await refreshedList.pending;
      return listResponse([...members, newMember]);
    }));
    const panel = await renderPanel();
    const { cachedMemberIdsAtNavigation, unsubscribe } = watchNewMemberNavigation(panel);
    try {
      await waitFor(() => expect(listRequests).toBe(1));
      await submitNewMember();
      await waitFor(() => expect(panel.queryClient.getQueryState(actions.members.queryKey)?.isInvalidated).toBe(true));
      initialList.release();
      refreshedList.release();
      await waitFor(() => expect(panel.router.state.location.pathname).toBe(newMemberPath));
      expect(cachedMemberIdsAtNavigation).toEqual([[...members.map(({ id }) => id), newMember.id]]);
      expect(listRequests).toBe(2);
    } finally {
      initialList.release();
      refreshedList.release();
      unsubscribe();
    }
  });

  it('links to Settings security instead of rendering the audit log', async () => {
    const received = mockMemberCreation();
    server.use(
      http.get('/api/members', () => listResponse(received.length === 0 ? members : [...members, newMember])),
    );
    const panel = await renderPanel();
    expect(await screen.findByRole('link', { name: en.members.auditSettingsLink })).toHaveAttribute('href', '/panel/settings#team-activity');
    expect(screen.queryByText(en.members.auditLogHeading)).not.toBeInTheDocument();
    await submitNewMember();
    await waitFor(() => expect(panel.router.state.location.pathname).toBe(newMemberPath));
  });

  it('opens the created member while the panel audit refresh is still pending', async () => {
    const auditRefresh = holdResponse();
    const received = mockMemberCreation();
    let auditRefreshStarted = false;
    server.use(
      http.get('/api/members', () => listResponse(received.length === 0 ? members : [...members, newMember])),
      http.get('/api/tenant/audit-events', async () => {
        if (received.length > 0) {
          auditRefreshStarted = true;
          await auditRefresh.pending;
        }
        return HttpResponse.json({ ok: true, data: { events: [], nextCursor: null } });
      }),
    );
    const panel = await renderPanel(undefined, <TenantAuditLogSection />);
    const { cachedMemberIdsAtNavigation, unsubscribe } = watchNewMemberNavigation(panel);
    try {
      await screen.findByText(en.members.auditLogEmpty);
      await submitNewMember();
      await waitFor(() => expect(auditRefreshStarted).toBe(true));
      await waitFor(() => expect(panel.router.state.location.pathname).toBe(newMemberPath));
      expect(cachedMemberIdsAtNavigation).toEqual([[...members.map(({ id }) => id), newMember.id]]);
    } finally {
      auditRefresh.release();
      unsubscribe();
    }
  });

  it('does not notify the parent if the dialog unmounts while refreshing the member list', async () => {
    const refetch = holdResponse();
    const received = mockMemberCreation();
    const onCreated = vi.fn();
    let refetchStarted = false;
    server.use(http.get('/api/members', async () => {
      if (received.length === 0) return listResponse(members);
      refetchStarted = true;
      await refetch.pending;
      return listResponse([...members, newMember]);
    }));
    const DialogWithMemberList = () => {
      useQuery(actions.members);
      return <AddMemberDialog onClose={vi.fn()} onCreated={onCreated} />;
    };
    const { queryClient, unmount } = renderWithProviders(<DialogWithMemberList />);
    try {
      await waitFor(() => expect(queryClient.getQueryData(actions.members.queryKey)).toEqual({ members }));
      const user = userEvent.setup();
      await enterNewMemberEmail(user);
      await user.click(memberDialog().getByRole('button', { name: en.members.add }));
      await waitFor(() => expect(refetchStarted).toBe(true));
      unmount();
      refetch.release();
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(onCreated).not.toHaveBeenCalled();
    } finally {
      refetch.release();
    }
  });

  it('shows a duplicate email error inline without losing the form', async () => {
    useMembers();
    server.use(
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
      http.post('/api/members', () => HttpResponse.json({
        ok: false, error: { code: 'member_email_exists', message: 'A member with this email already exists' },
      }, { status: 409 })),
    );
    const { router } = await renderPanel();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: en.members.add }));
    const dialog = within(screen.getByRole('dialog', { name: en.members.add }));
    const email = dialog.getByRole('textbox', { name: en.members.colEmail });
    await user.type(email, 'duplicate@example.test');
    await user.click(dialog.getByRole('button', { name: en.members.add }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(en.members.addDuplicateEmail);
    expect(email).toHaveValue('duplicate@example.test');
    expect(router.state.location.pathname).toBe('/panel/members');
  });

  it('renders the members table newest-first with emails and names', async () => {
    useMembers();

    await renderPanel();

    expect(await screen.findByText('student1@together.dev')).toBeInTheDocument();
    expect(screen.getByText('Student One')).toBeInTheDocument();
    expect(screen.getByText('student2@together.dev')).toBeInTheDocument();

    const rows = screen.getAllByTestId('member-row');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('expired@together.dev');
    expect(rows[2]).toHaveTextContent('student1@together.dev');
  });

  it('filters members by email or display name through the search box', async () => {
    useMembers();

    await renderPanel();
    await screen.findByText('student1@together.dev');

    await userEvent.type(screen.getByTestId('members-search'), 'Student One');

    await waitFor(() => expect(screen.getAllByTestId('member-row')).toHaveLength(1));
    expect(screen.getByText('student1@together.dev')).toBeInTheDocument();

    await userEvent.clear(screen.getByTestId('members-search'));
    await userEvent.type(screen.getByTestId('members-search'), 'nobody-matches');

    expect(await screen.findByText(en.members.noMatches)).toBeInTheDocument();
  });

  it('filters members by active and expired grants', async () => {
    useMembers();

    await renderPanel();
    await screen.findByText('student1@together.dev');

    await userEvent.click(screen.getByTestId('members-grant-filter-active'));
    await waitFor(() => expect(screen.getAllByTestId('member-row')).toHaveLength(1));
    expect(screen.getByText('student1@together.dev')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('members-grant-filter-expired'));
    await waitFor(() => expect(screen.getAllByTestId('member-row')).toHaveLength(1));
    expect(screen.getByText('expired@together.dev')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('members-grant-filter-all'));
    await waitFor(() => expect(screen.getAllByTestId('member-row')).toHaveLength(3));
  });

  it('counts every grant filter and lists banned members, including those with active grants', async () => {
    const bannedWithAccess: MemberWithProductIds = {
      ...newMember, id: 'member-4', email: 'banned@together.dev', displayName: null,
      createdAt: '2026-07-12T13:00:00.000Z', bannedAt: '2026-07-19T09:00:00.000Z', bannedReason: 'Repeated abuse',
    };
    server.use(http.get('/api/members', () => listResponse([...members, bannedWithAccess])));

    await renderPanel();
    await screen.findByText('banned@together.dev');

    const countOf = (filter: string) => within(screen.getByTestId(`members-grant-filter-${filter}`)).getByText(/^\d+$/).textContent;
    expect(countOf('all')).toBe('4');
    expect(countOf('active')).toBe('2');
    expect(countOf('expired')).toBe('1');
    expect(countOf('banned')).toBe('1');

    await userEvent.click(screen.getByTestId('members-grant-filter-banned'));
    await waitFor(() => expect(screen.getAllByTestId('member-row')).toHaveLength(1));
    expect(screen.getByTestId('member-row')).toHaveTextContent('banned@together.dev');
  });

  it('exports members from the more-actions menu and disables both formats while one runs', async () => {
    const user = userEvent.setup();
    const formats: string[] = [];
    const hold = holdResponse();
    useMembers();
    server.use(http.get('/api/members/export', async ({ request }) => {
      formats.push(new URL(request.url).searchParams.get('format') ?? '');
      await hold.pending;
      return HttpResponse.json({ ok: true, data: { filename: 'members.csv', mimeType: 'text/csv', content: 'email' } });
    }));
    const { createObjectURL, revokeObjectURL } = URL;
    const objectUrl = vi.fn(() => 'blob:members');
    URL.createObjectURL = objectUrl;
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      await renderPanel();
      await screen.findByText('student1@together.dev');

      await user.click(screen.getByTestId('members-more-actions'));
      await user.click(screen.getByTestId('export-csv'));
      await waitFor(() => expect(formats).toEqual(['csv']));

      await user.click(screen.getByTestId('members-more-actions'));
      expect(screen.getByTestId('export-csv')).toHaveTextContent(en.members.exporting);
      expect(screen.getByTestId('export-csv')).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByTestId('export-json')).toHaveAttribute('aria-disabled', 'true');

      hold.release();
      await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
      expect(click.mock.contexts[0]).toHaveProperty('download', 'members.csv');
      expect(objectUrl).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.getByTestId('export-json')).not.toHaveAttribute('aria-disabled', 'true'));
      expect(screen.getByTestId('export-csv')).toHaveTextContent(en.members.exportCsv);
    } finally {
      click.mockRestore();
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = revokeObjectURL;
    }
  });

  it('shows two active product chips with an overflow count that includes unknown products', async () => {
    server.use(http.get('/api/members', () => listResponse([{
      ...newMember, productIds: ['product-0', 'product-1', 'gone'], activeProductIds: ['product-0', 'product-1', 'gone'],
    }])));

    await renderPanel();
    const row = await screen.findByTestId('member-row');

    await waitFor(() => expect(within(row).getAllByTitle('Guide').length).toBeGreaterThan(0));
    expect(within(row).getAllByTitle('Course').length).toBeGreaterThan(0);
    expect(within(row).getAllByText('+1').length).toBeGreaterThan(0);
  });

  it('falls back to the active product count when products cannot be loaded', async () => {
    server.use(
      http.get('/api/products', () => HttpResponse.error()),
      http.get('/api/members', () => listResponse([{ ...newMember, activeProductIds: ['product-0', 'product-1', 'gone'] }])),
    );

    await renderPanel();
    const row = await screen.findByTestId('member-row');

    expect(within(row).getAllByText('3').length).toBeGreaterThan(0);
    expect(within(row).queryByTitle('Guide')).toBeNull();
  });

  it('confirms member removal and warns about failed provider cancellations', async () => {
    const removed: string[] = [];
    useMembers();
    server.use(
      http.get('/api/members/:memberId/grants', () =>
        HttpResponse.json({
          ok: true,
          data: {
            grants: [
              {
                id: 'grant-1',
                productId: 'p1',
                productName: 'Course one',
                startsAt: '2026-01-01T00:00:00.000Z',
                expiresAt: null,
                source: 'manual',
                active: true,
              },
              {
                id: 'grant-2',
                productId: 'p2',
                productName: 'Course two',
                startsAt: '2026-01-01T00:00:00.000Z',
                expiresAt: null,
                source: 'manual',
                active: true,
              },
            ],
          },
        }),
      ),
      http.get('/api/members/:memberId/learning-summary', () =>
        HttpResponse.json({
          ok: true,
          data: {
            summary: {
              lastActivityAt: null,
              courses: [
                {
                  courseId: 'course-1',
                  courseName: 'Course one',
                  completedLessonCount: 3,
                  accessibleLessonCount: 5,
                  lastActivityAt: null,
                  latestCompletedLesson: null,
                },
                {
                  courseId: 'course-2',
                  courseName: 'Course two',
                  completedLessonCount: 2,
                  accessibleLessonCount: 4,
                  lastActivityAt: null,
                  latestCompletedLesson: null,
                },
              ],
            },
          },
        }),
      ),
      http.delete('/api/members/:memberId', ({ params }) => {
        removed.push(String(params.memberId));
        return HttpResponse.json({
          ok: true,
          data: {
            memberId: String(params.memberId),
            subscriptionCancellations: [
              {
                subscriptionId: 'subscription-1',
                providerSubscriptionId: 'sub_failed_1',
                outcome: 'failed',
                message: 'Stripe is unavailable',
              },
            ],
            deletedTeamInvitations: 0,
            erasureRequestId: null,
          },
        });
      }),
    );

    await renderPanel();
    const row = (await screen.findAllByTestId('member-row')).find((candidate) =>
      candidate.textContent?.includes('student1@together.dev'),
    );
    expect(row).toBeDefined();
    if (row === undefined) return;

    await userEvent.click(within(row).getByRole('button', { name: en.members.rowActions({ email: 'student1@together.dev' }) }));
    await userEvent.click(await screen.findByRole('menuitem', { name: en.members.remove }));

    const dialog = await screen.findByRole('dialog', { name: en.members.removeConfirmTitle });
    expect(await within(dialog).findByTestId('member-remove-impact')).toHaveTextContent(
      en.members.removeImpact({ grants: 2, completedLessons: 5 }),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: en.members.remove }));

    await waitFor(() => expect(removed).toEqual(['member-1']));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: en.members.removeConfirmTitle })).toBeNull(),
    );
    expect(await screen.findByTestId('member-remove-cancellation-warning')).toHaveTextContent(
      en.members.removeCancellationWarning({ providerSubscriptionIds: 'sub_failed_1' }),
    );
  });

  it('marks pseudonymized members and hides their remove action', async () => {
    const withDeleted: MemberWithProductIds[] = [
      ...members.slice(0, 1),
      {
        id: 'member-gone',
        email: 'deleted-member-gone@anonymized.invalid',
        displayName: null,
        tags: [],
        marketingConsents: {},
        externalCustomerIds: {},
        createdAt: '2026-07-12T13:00:00.000Z',
        deletedAt: '2026-07-19T09:00:00.000Z',
        bannedAt: null,
        bannedReason: null,
        productIds: ['p1'],
        activeProductIds: [],
      },
    ];
    server.use(http.get('/api/members', () => HttpResponse.json({ ok: true, data: { members: withDeleted } })));

    await renderPanel();
    const row = (await screen.findAllByTestId('member-row')).find((candidate) =>
      candidate.textContent?.includes('deleted-member-gone@anonymized.invalid'),
    );
    expect(row).toBeDefined();
    if (row === undefined) return;

    expect(within(row).getByTestId('member-deleted-badge')).toHaveTextContent(en.members.deletedBadge);
    expect(within(row).queryByRole('button', { name: en.members.remove })).toBeNull();
  });

  it('marks banned members in the list', async () => {
    const bannedMember = {
      ...members[0],
      bannedAt: '2026-07-19T09:00:00.000Z',
      bannedReason: 'Repeated abuse',
    };
    server.use(http.get('/api/members', () => HttpResponse.json({
      ok: true,
      data: { members: [bannedMember] },
    })));

    await renderPanel();
    const row = await screen.findByTestId('member-row');
    expect(within(row).getByTestId('member-banned-badge')).toHaveTextContent(
      en.members.bannedBadge,
    );
  });

  it('paginates long member lists and searches across all pages', async () => {
    const manyMembers: MemberWithProductIds[] = Array.from({ length: 30 }, (_, index) => ({
      id: `member-page-${index}`,
      email: `member${String(index).padStart(2, '0')}@together.dev`,
      displayName: null,
      tags: [],
      marketingConsents: {},
      externalCustomerIds: {},
      createdAt: new Date(Date.UTC(2026, 5, 1, 0, index)).toISOString(),
      deletedAt: null,
      bannedAt: null,
      bannedReason: null,
      productIds: [],
      activeProductIds: [],
    }));
    server.use(http.get('/api/members', () => HttpResponse.json({ ok: true, data: { members: manyMembers } })));

    await renderPanel();
    await screen.findByText('member29@together.dev');

    expect(screen.getAllByTestId('member-row')).toHaveLength(25);
    expect(screen.getByTestId('members-pagination')).toHaveTextContent(
      en.pagination.displayedRows({ from: 1, to: 25, count: 30 }),
    );

    await userEvent.click(
      within(screen.getByTestId('members-pagination')).getByRole('button', {
        name: en.pagination.nextPage,
      }),
    );
    expect(screen.getAllByTestId('member-row')).toHaveLength(5);
    expect(screen.getByText('member00@together.dev')).toBeInTheDocument();

    await userEvent.type(screen.getByTestId('members-search'), 'member29');
    await waitFor(() => expect(screen.getAllByTestId('member-row')).toHaveLength(1));
    expect(screen.getByText('member29@together.dev')).toBeInTheDocument();
  });
});
