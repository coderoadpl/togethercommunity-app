import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { describe, expect, it } from 'vitest';

import type {
  EmailSendProjection,
  GrantSource,
  MemberGrant,
  MemberWithProductIds,
  Product,
} from '#core/domain/index.js';

import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { MemberDetail } from './MemberDetail.js';
import { PanelContextProvider } from '../panel-context.js';

const member: MemberWithProductIds = {
  id: 'member-1',
  email: 'student@together.dev',
  displayName: 'Student One',
  tags: [],
  marketingConsents: {},
  externalCustomerIds: {},
  createdAt: '1998-07-01T10:00:00.000Z',
  deletedAt: null,
  bannedAt: null,
  bannedReason: null,
  productIds: ['p1'],
  activeProductIds: ['p1'],
};

const grants: MemberGrant[] = [
  {
    mode: 'live',
    id: 'grant-active',
    productId: 'p1',
    productName: 'Full Course',
    startsAt: '1998-01-01T00:00:00.000Z',
    expiresAt: '1999-01-01T00:00:00.000Z',
    source: 'manual',
    active: true,
  },
  {
    mode: 'live',
    id: 'grant-expired',
    productId: 'p2',
    productName: 'Old Bundle',
    startsAt: '1997-01-01T00:00:00.000Z',
    expiresAt: '1997-06-01T00:00:00.000Z',
    source: 'simulated',
    active: false,
  },
];

const products: Product[] = [
  {
    id: 'p3',
    tenantId: 't1',
    type: 'course',
    slug: 'new-workshop',
    title: 'New Workshop',
    description: '',
    coverUrl: null,
    priceCents: 0,
    currency: 'PLN',
    visibility: 'listed',
    salesChannel: 'any',
    deliveryMethod: 'pickup',
    published: true,
    accessItems: [],
    legacyId: null,
    createdAt: '1998-07-01T10:00:00.000Z',
  },
];

const emailSends: EmailSendProjection[] = [
  {
    id: 'marketing-send',
    tenantId: 't1',
    kind: 'marketing',
    recipient: member.email,
    sourceKind: 'marketing-campaign',
    subject: 'July news',
    source: 'broadcast',
    sourceApp: null,
    status: 'sent',
    skipReason: null,
    failureCode: null,
    failureMessage: null,
    deliveryStatus: 'delivered',
    deliveryOccurredAt: '1998-07-10T10:01:00.000Z',
    campaignId: 'campaign-1',
    campaignName: 'July',
    sesMessageId: 'ses-marketing',
    transport: 'tenant-ses',
    createdAt: '1998-07-10T10:00:00.000Z',
    sentAt: '1998-07-10T10:00:30.000Z',
  },
  {
    id: 'transactional-send',
    tenantId: 't1',
    kind: 'transactional',
    recipient: member.email,
    sourceKind: 'welcome-sign-in',
    subject: 'Welcome',
    source: 'welcome-sign-in',
    sourceApp: null,
    status: 'sent',
    skipReason: null,
    failureCode: null,
    failureMessage: null,
    deliveryStatus: null,
    deliveryOccurredAt: null,
    transport: 'platform',
    campaignId: null,
    campaignName: null,
    sesMessageId: 'ses-transactional',
    createdAt: '1998-07-09T10:00:00.000Z',
    sentAt: '1998-07-09T10:00:30.000Z',
  },
];

const setup = (sends = emailSends, modes: ('live' | 'test')[] = ['live'], subscriptionStatuses: Partial<Record<'live' | 'test', 'active' | 'past_due' | 'canceled'>> = {}): { banBodies: unknown[]; grantBodies: unknown[]; revoked: string[] } => {
  const banBodies: unknown[] = [];
  const grantBodies: unknown[] = [];
  const revoked: string[] = [];
  server.use(
    http.get('/api/subscriptions/:subscriptionId/cancellations', () => HttpResponse.json({ ok: true, data: { attempts: [], nextCursor: null, currentGrant: { id: null, startsAt: null, expiresAt: null, state: 'missing' }, effectiveAttempt: null } })),
    http.get('/api/download-copies', () => HttpResponse.json({ ok: true, data: { copies: [] } })),
    http.get('/api/members/:memberId/grants', () => HttpResponse.json({ ok: true, data: { grants } })),
    http.get('/api/members/:memberId/commerce', () => HttpResponse.json({
      ok: true,
      data: {
        purchases: [{
          id: 'order-1',
          tenantId: 't1',
          memberId: member.id,
          productId: 'p1',
          priceId: 'price-1',
          kind: 'recurring',
          status: 'paid',
          amountCents: 4900,
          currency: 'PLN',
          provider: 'stripe',
          providerObjectIds: { subscription: 'sub_stripe_1' },
          couponId: null,
          discountCents: 0,
          createdAt: '1998-07-08T10:00:00.000Z',
          memberEmail: member.email,
          memberName: member.displayName,
          productTitle: 'Full Course',
          couponCode: null,
        }].flatMap((item) => modes.map((mode, index) => ({ ...item, id: index === 0 ? item.id : `${item.id}-${mode}`, mode }))),
        activeSubscriptions: [{
          id: 'subscription-1',
          tenantId: 't1',
          memberId: member.id,
          productId: 'p1',
          priceId: 'price-1',
          provider: 'stripe',
          providerSubscriptionId: 'sub_stripe_1',
          status: 'active',
          currentPeriodEnd: '1998-08-08T10:00:00.000Z',
          cancelAtPeriodEnd: false,
          couponId: null,
          couponDiscountCents: 0,
          couponRecurringDuration: null,
          createdAt: '1998-07-08T10:00:00.000Z',
          updatedAt: '1998-07-08T10:00:00.000Z',
          productTitle: 'Full Course',
        }].flatMap((item) => modes.map((mode, index) => ({ ...item, id: index === 0 ? item.id : `${item.id}-${mode}`, mode, status: subscriptionStatuses[mode] ?? item.status }))),
      },
    })),
    http.get('/api/members/:memberId/timeline', () => HttpResponse.json({
      ok: true,
      data: {
        events: [{
          id: 'purchase:order-1',
          tenantId: 't1',
          memberId: member.id,
          type: 'purchase',
          payload: {
            orderId: 'order-1',
            productId: 'p1',
            kind: 'recurring',
            status: 'paid',
            amountCents: 4900,
            currency: 'PLN',
            provider: 'stripe',
            productTitle: 'Full Course',
          },
          occurredAt: '1998-07-08T10:00:00.000Z',
        }],
      },
    })),
    http.get('/api/members/:memberId/learning-summary', () => HttpResponse.json({
      ok: true,
      data: {
        summary: {
          lastActivityAt: '1998-07-09T10:00:00.000Z',
          courses: [{
            courseId: 'course-1',
            courseName: 'JavaScript Foundations',
            completedLessonCount: 1,
            accessibleLessonCount: 4,
            lastActivityAt: '1998-07-09T10:00:00.000Z',
            latestCompletedLesson: { lessonId: 'lesson-1', name: 'Variables' },
          }],
        },
      },
    })),
    http.get('/api/members/:memberId/emails', () => HttpResponse.json({
      ok: true,
      data: { sends },
    })),
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products } })),
    http.post('/api/grants', async ({ request }) => {
      grantBodies.push(await request.json());
      return HttpResponse.json({ ok: true, data: { memberId: member.id, grantId: 'grant-new', renewed: false } });
    }),
    http.delete('/api/grants/:grantId', ({ params }) => {
      revoked.push(String(params.grantId));
      return HttpResponse.json({ ok: true, data: { grantId: String(params.grantId), expiresAt: '1998-07-13T00:00:00.000Z' } });
    }),
    http.post('/api/members/ban', async ({ request }) => {
      banBodies.push(await request.json());
      return HttpResponse.json({
        ok: true,
        data: {
          member: {
            ...member,
            bannedAt: '1998-07-14T10:00:00.000Z',
            bannedReason: 'Repeated abuse',
            bannedByUserId: 'staff-1',
          },
        },
      });
    }),
  );
  return { banBodies, grantBodies, revoked };
};

const renderMemberDetail = (value: MemberWithProductIds = member, search = '') => {
  const rootRoute = createRootRoute();
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/members/$memberId',
    component: () => <PanelContextProvider value={{ tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: null }, email: 'owner@example.test', emailVerified: true }}><MemberDetail member={value} onBack={() => undefined} /></PanelContextProvider>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([detailRoute]),
    history: createMemoryHistory({ initialEntries: [`/panel/members/${value.id}${search}`] }),
  });
  return { router, ...renderWithProviders(<RouterProvider router={router} />) };
};

const expectSubscriptionHeadings = async (label: string) => {
  expect(await screen.findByRole('table', { name: label, exact: true })).toBeInTheDocument();
  const rail = screen.getByRole('complementary');
  expect(within(rail).getByRole('heading', { name: label, exact: true })).toBeInTheDocument();
  const tableHeadings = screen.getAllByRole('heading', { name: label, exact: true }).filter((heading) => !rail.contains(heading));
  expect(tableHeadings).toHaveLength(1);
};

describe('MemberDetail', () => {
  it.each(['active', 'canceled', 'past_due'] as const)('uses the correct table heading, accessible name and rail heading with a second %s subscription', async (status) => {
    setup(emailSends, ['live', 'test'], { test: status });
    renderMemberDetail();
    await expectSubscriptionHeadings(status === 'active' ? 'Active subscriptions' : 'Subscriptions');
    expect(screen.getAllByTestId('member-subscription-row')).toHaveLength(2);
    expect(screen.getAllByTestId('member-subscription-row')[1]).toHaveTextContent(en.members.subscriptionStatuses[status]);
    expect(await screen.findAllByText(/Product access shared with other purchases/u)).toHaveLength(2);
  });

  it.each(['canceled', 'past_due'] as const)('derives all three subscription headings only from payment-mode-visible rows (%s)', async (status) => {
    setup(emailSends, ['live', 'test'], { test: status });
    const user = userEvent.setup(); renderMemberDetail();
    await expectSubscriptionHeadings('Subscriptions');
    await user.click(screen.getByLabelText(en.sales.mode));
    await user.click(await screen.findByRole('option', { name: en.integrations.stripeLiveMode }));
    await expectSubscriptionHeadings('Active subscriptions');
    expect(screen.getAllByTestId('member-subscription-row')).toHaveLength(1);
    expect(screen.getByTestId('member-subscription-row')).toHaveTextContent(en.members.subscriptionStatuses.active);
    await user.click(screen.getByLabelText(en.sales.mode));
    await user.click(await screen.findByRole('option', { name: en.integrations.stripeTestMode }));
    await expectSubscriptionHeadings('Subscriptions');
    expect(screen.getAllByTestId('member-subscription-row')).toHaveLength(1);
    expect(screen.getByTestId('member-subscription-row')).toHaveTextContent(en.members.subscriptionStatuses[status]);
    expect(await screen.findByText(/Product access shared with other purchases/u)).toBeInTheDocument();
  });

  it('opens the grant drawer from the grant URL flag and keeps the other search parameters and the hash', async () => {
    setup();
    const { router } = renderMemberDetail(member, '?grant=1&source=palette#grant-access');
    const drawer = await screen.findByRole('presentation');
    expect(await within(drawer).findByRole('combobox', { name: en.members.productLabel })).toBeInTheDocument();
    expect(within(drawer).getByText(member.email)).toBeInTheDocument();
    expect(router.state.location.searchStr).toBe('?grant=1&source=palette');
    expect(router.state.location.hash).toBe('grant-access');
  });

  it('removes only the grant flag when the grant drawer is closed', async () => {
    setup();
    const { router } = renderMemberDetail(member, '?grant=1&source=palette#grant-access');
    const drawer = await screen.findByRole('presentation');
    await userEvent.click(await within(drawer).findByRole('button', { name: en.common.cancel }));
    await waitFor(() => expect(router.state.location.searchStr).toBe('?source=palette'));
    expect(router.state.location.hash).toBe('grant-access');
    expect(router.history.length).toBe(1);
    await waitFor(() => expect(screen.queryByRole('combobox', { name: en.members.productLabel })).not.toBeInTheDocument());
  });

  it('keeps the grant drawer closed for a removed member', async () => {
    setup();
    renderMemberDetail({ ...member, deletedAt: '1998-07-10T10:00:00.000Z' }, '?grant=1');
    expect(await screen.findByText(en.members.deletedBadge)).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: en.members.productLabel })).not.toBeInTheDocument();
  });

  it('opens the grant drawer again for a second invocation from Emails', async () => {
    setup();
    const { router } = renderMemberDetail();
    for (let invocation = 0; invocation < 2; invocation += 1) {
      await userEvent.click(await screen.findByRole('tab', { name: en.members.emailsTab }));
      await router.navigate({ to: '/panel/members/$memberId', params: { memberId: member.id }, search: { grant: 1 } });
      const drawer = await screen.findByRole('presentation');
      expect(await within(drawer).findByRole('combobox', { name: en.members.productLabel })).toBeInTheDocument();
      await userEvent.click(within(drawer).getByRole('button', { name: en.common.cancel }));
      await waitFor(() => expect(screen.queryByRole('combobox', { name: en.members.productLabel })).not.toBeInTheDocument());
    }
  });

  it('localizes a redacted auth send in the timeline and leaves look-alike subjects alone', async () => {
    setup();
    const emailEvent = (id: string, source: string, subject: string, subjectRedacted?: true) => ({
      id,
      tenantId: 't1',
      memberId: member.id,
      type: 'email-sent',
      payload: { sendId: id, mailKind: 'transactional', subject, source, transport: 'platform', subjectRedacted },
      occurredAt: '1998-07-08T10:00:00.000Z',
    });
    server.use(
      http.get('/api/members/:memberId/timeline', () => HttpResponse.json({
        ok: true,
        data: {
          events: [
            emailEvent('redacted', 'auth-magic-link', 'auth-magic-link'),
            emailEvent('campaign', 'broadcast', 'auth-magic-link'),
            emailEvent('erased', 'order-shipped', 'order-shipped', true),
          ],
        },
      })),
    );
    renderMemberDetail();

    await userEvent.click(await screen.findByRole('tab', { name: en.members.timelineHeading }));
    const rows = await screen.findAllByTestId('member-timeline-row');
    expect(rows[0]).toHaveTextContent(
      en.members.timelineEmail({ subject: en.marketing.sourceKindLabels.authMagicLink }),
    );
    expect(rows[1]).toHaveTextContent(en.members.timelineEmail({ subject: 'auth-magic-link' }));
    expect(rows[2]).toHaveTextContent(en.members.timelineEmail({ subject: en.marketing.sourceKindLabels.orderShipped }));
  });

  it('labels test purchases and subscriptions in the mixed-mode rail', async () => {
    setup(emailSends, ['live', 'test']);
    renderMemberDetail();
    const rail = await screen.findByRole('complementary');
    await waitFor(() => expect(within(rail).getAllByText(en.sales.testChip)).toHaveLength(2));
    expect(within(rail).getByRole('link', { name: (name) => name.includes(en.sales.testChip) })).toHaveAttribute('href', '/panel/sales/order-1-test');
    expect(within(rail).getAllByRole('link').find((link) => link.getAttribute('href') === '/panel/sales/order-1')).not.toHaveTextContent(en.sales.testChip);
  });

  it('shows the complete 360 overview from account through commerce and domain events', async () => {
    setup();
    renderMemberDetail();

    expect(await screen.findByText(`${en.members.accountName}: ${member.displayName ?? '—'}`))
      .toBeInTheDocument();
    expect(screen.getByText(`${en.members.accountEmail}: ${member.email}`)).toBeInTheDocument();
    expect(await screen.findByTestId('member-purchase-row')).toHaveTextContent('Full Course');
    expect(screen.getByTestId('member-purchase-row')).toHaveTextContent(/PLN\s49\.00/u);
    expect(within(screen.getByTestId('member-purchase-row')).getByRole('link'))
      .toHaveAttribute('href', '/panel/sales/order-1');
    expect(await screen.findByTestId('member-subscription-row')).toHaveTextContent('Stripe');
    expect(screen.getByTestId('member-subscription-row')).toHaveTextContent(
      en.members.subscriptionStatuses.active,
    );
    expect(await screen.findAllByTestId('grant-row')).toHaveLength(2);
    await userEvent.click(screen.getByRole('tab', { name: en.members.timelineHeading }));
    expect(await screen.findByTestId('member-timeline-row')).toHaveTextContent(
      en.members.timelineEventLabels.purchase,
    );
    expect(screen.getByTestId('member-timeline-row')).toHaveTextContent('Full Course');
    await userEvent.click(screen.getByRole('tab', { name: en.members.progressTab }));
    const learningRow = await screen.findByTestId('learning-summary-row');
    expect(learningRow).toHaveTextContent('JavaScript Foundations');
    expect(learningRow).toHaveTextContent(en.members.lessonsProgress({ completed: 1, total: 4 }));
    expect(learningRow).toHaveTextContent('25%');
    expect(learningRow).toHaveTextContent('Variables');
    expect(learningRow.querySelector('time'))
      .toHaveAttribute('datetime', '1998-07-09T10:00:00.000Z');
    expect(screen.queryByTestId('grant-row')).not.toBeInTheDocument();
  });

  it('keeps grant and renew controls available for an active member', async () => {
    setup();
    renderMemberDetail();

    expect(await screen.findByText(en.members.grantProduct)).toBeInTheDocument();
    expect(await screen.findAllByRole('button', { name: en.members.renew })).toHaveLength(2);
    expect(screen.queryByTestId('member-tombstone-notice')).not.toBeInTheDocument();
  });

  it('shows the tombstone while keeping grant history and revoke controls', async () => {
    setup();
    renderMemberDetail({ ...member, deletedAt: '1998-07-20T10:00:00.000Z' });

    expect(await screen.findByTestId('member-tombstone-notice')).toHaveTextContent(
      en.members.tombstoneNotice,
    );
    expect(screen.queryByText(en.members.grantProduct)).not.toBeInTheDocument();
    expect(screen.queryByText(en.members.renew)).not.toBeInTheDocument();
    expect(screen.queryByText(en.members.moderationHeading)).not.toBeInTheDocument();
    expect(await screen.findAllByTestId('grant-row')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: en.members.revoke })).toHaveLength(2);
  });

  it('renders active vs expired grants', async () => {
    setup();
    renderMemberDetail();

    expect(await screen.findAllByTestId('grant-row')).toHaveLength(2);
    expect(screen.getAllByTestId('grant-row')).toHaveLength(2);
    const [activeGrant, expiredGrant] = screen.getAllByTestId('grant-row');
    expect(activeGrant).toHaveTextContent(en.members.active);
    expect(expiredGrant).toHaveTextContent(en.members.expired);
    expect(screen.getByText(/1999/)).toBeInTheDocument();
  });

  it('chips the sandbox grant, drops its renewal and filters by payment mode', async () => {
    const user = userEvent.setup();
    setup();
    server.use(
      http.get('/api/members/:memberId/grants', () => HttpResponse.json({
        ok: true,
        data: {
          grants: [
            grants[0],
            { ...grants[0], id: 'grant-sandbox', mode: 'test', productName: 'Sandbox Course' },
          ],
        },
      })),
    );
    renderMemberDetail();

    expect(await screen.findAllByTestId('grant-row')).toHaveLength(2);
    const sandbox = screen.getAllByTestId('grant-row')[1];
    expect(sandbox).toHaveTextContent(en.sales.testChip);
    expect(within(sandbox ?? document.body).queryByRole('button', { name: en.members.renew }))
      .not.toBeInTheDocument();

    await user.click(screen.getByLabelText(en.sales.mode));
    await user.click(await screen.findByRole('option', { name: en.integrations.stripeTestMode }));

    await waitFor(() => expect(screen.getAllByTestId('grant-row')).toHaveLength(1));
    expect(screen.getByTestId('grant-row')).toHaveTextContent('Sandbox Course');
    expect(screen.queryByTestId('member-purchase-row')).not.toBeInTheDocument();
  });

  it('labels every grant source', async () => {
    setup();
    const sources: GrantSource[] = ['manual', 'simulated', 'stripe', 'import'];
    server.use(
      http.get('/api/members/:memberId/grants', () => HttpResponse.json({
        ok: true,
        data: {
          grants: sources.map((source, index): MemberGrant => ({
            mode: 'live',
            id: `grant-${source}`,
            productId: `p-${source}`,
            productName: `Product ${index}`,
            startsAt: '1998-01-01T00:00:00.000Z',
            expiresAt: null,
            source,
            active: true,
          })),
        },
      })),
    );
    renderMemberDetail();

    const rows = await screen.findAllByTestId('grant-row');
    expect(rows.map((row) => within(row).getAllByRole('cell')[2]?.textContent)).toEqual([
      en.members.sourceManual,
      en.members.sourceSimulated,
      'Stripe',
      en.members.sourceImport,
    ]);
  });

  it('grants a product with the right mutation payload and offers granting another', async () => {
    const { grantBodies } = setup();
    renderMemberDetail();

    await userEvent.click(await screen.findByRole('button', { name: en.members.grantProduct }));
    await userEvent.click(await screen.findByRole('combobox', { name: en.members.productLabel }));
    await userEvent.click(await screen.findByRole('option', { name: 'New Workshop' }));
    await userEvent.click(screen.getByRole('button', { name: en.members.grant }));

    await waitFor(() => expect(grantBodies).toHaveLength(1));
    expect(grantBodies[0]).toEqual({ memberId: 'member-1', productId: 'p3', expiresAt: null });
    expect(await screen.findByText(en.members.grantComplete)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.members.grantAnother })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.common.close }));
    await waitFor(() => expect(screen.queryByText(en.members.grantComplete)).not.toBeInTheDocument());
  });

  it('revokes a grant through the confirmation dialog', async () => {
    const { revoked } = setup();
    renderMemberDetail();

    const [firstRevoke] = await screen.findAllByRole('button', { name: en.members.revoke });
    if (firstRevoke) await userEvent.click(firstRevoke);

    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: en.members.revoke }));

    await waitFor(() => expect(revoked).toEqual(['grant-active']));
  });

  it('bans a member with the staff-only reason from the confirmation dialog', async () => {
    const { banBodies } = setup();
    renderMemberDetail();

    await userEvent.click(await screen.findByRole('button', { name: en.members.colActions }));
    await userEvent.click(await screen.findByRole('menuitem', { name: en.members.ban }));
    const dialog = await screen.findByRole('dialog', { name: en.members.ban });
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: en.members.banReasonLabel }),
      'Repeated abuse',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: en.members.ban }));

    await waitFor(() => expect(banBodies).toEqual([
      { memberId: 'member-1', banned: true, reason: 'Repeated abuse' },
    ]));
  });

  it('shows the message type with no details link for an unattributed send', async () => {
    const send = emailSends[1];
    if (send === undefined) throw new Error('Missing transactional test send');
    setup([{ ...send, subject: send.sourceKind, subjectRedacted: true }]);
    renderMemberDetail();

    await userEvent.click(await screen.findByRole('tab', { name: en.members.emailsTab }));

    const row = await screen.findByTestId('member-email-send');
    expect(within(row).queryByRole('link', { name: en.marketing.sendDetails })).not.toBeInTheDocument();
    expect(within(row).queryByText(send.sourceKind)).not.toBeInTheDocument();
    expect(within(row).getAllByText(en.marketing.sourceKindLabels.welcomeSignIn).length).toBeGreaterThan(0);
  });

  it('shows all email kinds newest-first in the email tab and links to send history', async () => {
    setup();
    renderMemberDetail();

    await userEvent.click(await screen.findByRole('tab', { name: en.members.emailsTab }));

    const rows = await screen.findAllByTestId('member-email-send');
    expect(rows).toHaveLength(2);
    const marketingRow = rows[0];
    const transactionalRow = rows[1];
    if (marketingRow === undefined || transactionalRow === undefined) return;
    expect(within(marketingRow).getByText('July news')).toBeInTheDocument();
    expect(within(transactionalRow).getAllByText(en.marketing.sourceKindLabels.welcomeSignIn).length).toBeGreaterThan(0);
    expect(within(marketingRow).getByRole('link', { name: en.marketing.sendDetails }))
      .toHaveAttribute('href', '/panel/marketing/sends/marketing/marketing-send?memberId=member-1');
  });
});


it('adopts a Stripe subscription from the member access dialog and refreshes commerce', async () => {
  setup();
  const bodies: unknown[] = [];
  server.use(http.post('/api/subscriptions/adopt', async ({ request }) => {
    bodies.push(await request.json());
    return HttpResponse.json({ ok: true, data: {
      subscription: { id: 'local-sub', tenantId: 't1', memberId: member.id, productId: 'p3', priceId: 'imported-price', provider: 'stripe', providerSubscriptionId: 'sub_existing', status: 'active', currentPeriodEnd: '1998-09-01T00:00:00.000Z', cancelAtPeriodEnd: false, couponId: null, couponDiscountCents: 0, couponRecurringDuration: null, createdAt: '1998-07-01T00:00:00.000Z', updatedAt: '1998-07-01T00:00:00.000Z' },
      price: { id: 'imported-price', tenantId: 't1', productId: 'p3', kind: 'recurring', interval: 'month', amountCents: 3500, currency: 'EUR', active: false, imported: true, providerPriceId: 'price_existing', createdAt: '1998-07-01T00:00:00.000Z' },
      subscriptionCreated: true, priceCreated: true, grantId: 'grant-adopted', grantCreated: true, grantExtended: false,
    } });
  }));
  const user = userEvent.setup();
  renderMemberDetail();
  await user.click(await screen.findByRole('button', { name: en.members.adoptSubscription }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByRole('button', { name: en.members.adoptSubscription })).toBeDisabled();
  await user.type(within(dialog).getByLabelText(en.members.subscriptionIdLabel), 'sub_existing');
  await user.click(within(dialog).getByRole('combobox', { name: en.members.colProduct }));
  await user.click(await screen.findByRole('option', { name: 'New Workshop' }));
  await user.click(within(dialog).getByRole('button', { name: en.members.adoptSubscription }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(bodies).toEqual([{ memberId: member.id, subscriptionId: 'sub_existing', productId: 'p3' }]);
});

it('explains a refused Stripe adoption in the operator language', async () => {
  setup();
  server.use(http.post('/api/subscriptions/adopt', () => HttpResponse.json({ ok: false, error: {
    code: 'validation', message: 'Stripe customer email does not match the member',
    details: { adoptionRefusal: 'email-mismatch' },
  } }, { status: 400 })));
  const user = userEvent.setup();
  renderMemberDetail();
  await user.click(await screen.findByRole('button', { name: en.members.adoptSubscription }));
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByLabelText(en.members.subscriptionIdLabel), 'sub_existing');
  await user.click(within(dialog).getByRole('combobox', { name: en.members.colProduct }));
  await user.click(await screen.findByRole('option', { name: 'New Workshop' }));
  await user.click(within(dialog).getByRole('button', { name: en.members.adoptSubscription }));
  expect(await within(dialog).findByText(en.members.adoptionRefusals['email-mismatch'])).toBeInTheDocument();
});

describe('member email reassignment', () => {
  const openReassignment = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: en.members.colActions }));
    await user.click(await screen.findByRole('menuitem', { name: en.members.reassignAction }));
    return screen.findByRole('dialog', { name: en.members.reassignAction });
  };

  it('changes the address with the reason and lists what will happen first', async () => {
    setup();
    const bodies: unknown[] = [];
    server.use(http.post('/api/members/email-change', async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ ok: true, data: { memberId: member.id } });
    }));
    const user = userEvent.setup();
    renderMemberDetail();

    const dialog = await openReassignment(user);
    const confirm = within(dialog).getByRole('button', { name: en.members.reassignConfirmChange });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox', { name: en.members.reassignEmailLabel }), 'New.Student@example.test');
    await user.type(within(dialog).getByRole('textbox', { name: en.members.reassignReasonLabel }), 'Typo at checkout');
    expect(within(dialog).getByText(en.members.reassignChangeMoves({ from: member.email, to: 'new.student@example.test' }))).toBeInTheDocument();
    expect(within(dialog).getByText(en.members.reassignChangeLocksOut)).toBeInTheDocument();
    expect(within(dialog).getByText(en.members.reassignAuditNote)).toBeInTheDocument();
    await user.click(confirm);

    await waitFor(() => expect(bodies).toEqual([{ memberId: member.id, email: 'new.student@example.test', reason: 'Typo at checkout' }]));
    expect(await screen.findByText(en.members.reassignChanged({ email: 'new.student@example.test' }))).toBeInTheDocument();
  });

  it('blocks an address in the reason before anything is sent', async () => {
    setup();
    const user = userEvent.setup();
    renderMemberDetail();

    const dialog = await openReassignment(user);
    await user.type(within(dialog).getByRole('textbox', { name: en.members.reassignEmailLabel }), 'next@example.test');
    await user.type(within(dialog).getByRole('textbox', { name: en.members.reassignReasonLabel }), 'was next@example.test');

    expect(within(dialog).getByText(en.members.reassignReasonAddress)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: en.members.reassignConfirmChange })).toBeDisabled();
  });

  it('offers a transfer when the address already belongs to a member and sends it', async () => {
    setup();
    const transfers: unknown[] = [];
    server.use(
      http.post('/api/members/email-change', () => HttpResponse.json({ ok: false, error: {
        code: 'member_email_exists', message: 'A member with this email already exists in this tenant',
      } }, { status: 409 })),
      http.post('/api/members/access-transfer', async ({ request }) => {
        transfers.push(await request.json());
        return HttpResponse.json({ ok: true, data: { fromMemberId: member.id, toMemberId: 'member-2', createdMember: false, movedGrants: 1 } });
      }),
    );
    const user = userEvent.setup();
    renderMemberDetail();

    const dialog = await openReassignment(user);
    await user.type(within(dialog).getByRole('textbox', { name: en.members.reassignEmailLabel }), 'partner@example.test');
    await user.click(within(dialog).getByRole('button', { name: en.members.reassignConfirmChange }));
    expect(await within(dialog).findByText(en.members.reassignEmailTaken)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: en.members.reassignOfferTransfer }));

    expect(within(dialog).getByRole('radio', { name: en.members.reassignModeTransfer })).toBeChecked();
    expect(within(dialog).getByText(en.members.reassignTransferSubscriptions)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: en.members.reassignConfirmTransfer }));

    await waitFor(() => expect(transfers).toEqual([{ memberId: member.id, email: 'partner@example.test' }]));
    expect(await screen.findByText(en.members.reassignTransferred({ email: 'partner@example.test' }))).toBeInTheDocument();
  });

  it.each(['subscription', 'recipient_access', 'recipient_subscription', 'recipient_live_record'] as const)('names the %s refusal of a transfer', async (reason) => {
    setup();
    server.use(http.post('/api/members/access-transfer', () => HttpResponse.json({ ok: false, error: {
      code: 'conflict', message: 'The transfer was refused', details: { reason },
    } }, { status: 409 })));
    const user = userEvent.setup();
    renderMemberDetail();

    const dialog = await openReassignment(user);
    await user.click(within(dialog).getByRole('radio', { name: en.members.reassignModeTransfer }));
    await user.type(within(dialog).getByRole('textbox', { name: en.members.reassignEmailLabel }), 'partner@example.test');
    await user.click(within(dialog).getByRole('button', { name: en.members.reassignConfirmTransfer }));

    expect(await within(dialog).findByText(en.members.reassignRefusal[reason])).toBeInTheDocument();
  });
});
