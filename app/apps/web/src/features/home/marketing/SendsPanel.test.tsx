import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { EMAIL_SEND_SOURCE_KINDS, type EmailEvent, type EmailSendProjection } from '#core/domain/index.js';

import { en } from '../../../i18n/en.js';
import { pl } from '../../../i18n/pl.js';
import { formatDateTime } from '../../../lib/format.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { sendSubjectLabel, sourceKindLabel } from './EmailSendSummary.js';
import { SendDetailPage, SendsPanel, validateSendDetailSearch, validateSendsSearch } from './SendsPanel.js';

const baseSend: EmailSendProjection = {
  id: 'send-1',
  tenantId: 'tenant-1',
  kind: 'marketing',
  recipient: 'contact@example.test',
  subject: 'Campaign update',
  sourceKind: 'marketing-campaign',
  source: 'campaign',
  sourceApp: null,
  status: 'sent',
  skipReason: null,
  failureCode: null,
  failureMessage: null,
  deliveryStatus: 'delivered',
  deliveryOccurredAt: '2026-09-09T10:05:30.000Z',
  campaignId: 'campaign-1',
  campaignName: 'September campaign',
  contactId: 'contact-1',
  audienceSnapshotId: null,
  sesMessageId: 'ses-1',
  transport: 'tenant-ses',
  createdAt: '2026-09-09T10:00:00.000Z',
  sentAt: '2026-09-09T10:01:00.000Z',
};

const bouncedEvent: EmailEvent = {
  id: 'event-1',
  tenantId: 'tenant-1',
  mailKind: 'marketing',
  refId: 'send-1',
  type: 'bounced',
  occurredAt: '2026-09-09T10:05:30.000Z',
  meta: {
    classification: 'hard',
    rawProviderPayload: { bounceType: 'Permanent', bounceSubType: 'General', diagnosticCode: 'smtp; 550 mailbox unavailable' },
  },
  createdAt: '2026-09-09T10:05:30.000Z',
};

const suppressedEvent: EmailEvent = {
  id: 'event-2',
  tenantId: 'tenant-1',
  mailKind: 'marketing',
  refId: 'send-1',
  type: 'suppressed_written',
  occurredAt: '2026-09-09T10:05:31.000Z',
  meta: { reason: 'hard_bounce' },
  createdAt: '2026-09-09T10:05:30.000Z',
};

const renderSendsPanel = async (initialEntry: string) => {
  const root = createRootRoute();
  const sendsRoute = createRoute({
    getParentRoute: () => root,
    path: '/panel/marketing/sends',
    validateSearch: validateSendsSearch,
    component: SendsPanel,
  });
  const sendDetailRoute = createRoute({
    getParentRoute: () => root,
    path: '/panel/marketing/sends/$kind/$sendId',
    validateSearch: validateSendDetailSearch,
    component: SendDetailPage,
  });
  const contactRoute = createRoute({
    getParentRoute: () => root,
    path: '/panel/marketing/contacts/$contactId',
    component: () => null,
  });
  const campaignRoute = createRoute({
    getParentRoute: () => root,
    path: '/panel/marketing/campaigns/$campaignId',
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([sendsRoute, sendDetailRoute, contactRoute, campaignRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  await router.load();
  return { router, ...renderWithProviders(<RouterProvider router={router} />) };
};

describe('sends panel scheduler run filter', () => {
  it('loads a linked run filter and can clear it', async () => {
    const requests: string[] = [];
    server.use(
      http.get('/api/marketing/campaigns', () =>
        HttpResponse.json({ ok: true, data: { campaigns: [] } })),
      http.get('/api/marketing/sends', ({ request }) => {
        requests.push(request.url);
        return HttpResponse.json({ ok: true, data: { sends: [], nextCursor: null } });
      }),
    );
    const { router } = await renderSendsPanel('/panel/marketing/sends?runId=run-linked');

    expect(await screen.findByLabelText(en.marketing.runIdFilter)).toHaveValue('run-linked');
    await waitFor(() => {
      expect(requests.some((request) => new URL(request).searchParams.get('runId') === 'run-linked')).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: en.marketing.clearRunFilter }));

    await waitFor(() => {
      expect(requests.some((request) => !new URL(request).searchParams.has('runId'))).toBe(true);
    });
    expect(router.state.location.search).toEqual({});
  });

  it('loads a linked failed status filter', async () => {
    const requests: string[] = [];
    server.use(
      http.get('/api/marketing/campaigns', () =>
        HttpResponse.json({ ok: true, data: { campaigns: [] } })),
      http.get('/api/marketing/sends', ({ request }) => {
        requests.push(request.url);
        return HttpResponse.json({ ok: true, data: { sends: [], nextCursor: null } });
      }),
    );

    await renderSendsPanel('/panel/marketing/sends?runId=run-linked&status=failed');

    expect(await screen.findByLabelText(en.marketing.runIdFilter)).toHaveValue('run-linked');
    await waitFor(() => {
      expect(requests.some((request) => {
        const params = new URL(request).searchParams;
        return params.get('runId') === 'run-linked' && params.get('status') === 'failed';
      })).toBe(true);
    });
  });
});

describe('person send detail', () => {
  it.each(['contactId', 'memberId'] as const)('requests the detail with %s', async (personKey) => {
    const requestedContext: string[] = [];
    server.use(http.get('/api/marketing/sends/:kind/:id', ({ request }) => {
      requestedContext.push(new URL(request.url).searchParams.get(personKey) ?? '');
      return HttpResponse.json({ ok: true, data: { send: baseSend, events: [] } });
    }));
    await renderSendsPanel(`/panel/marketing/sends/marketing/send-1?${personKey}=person-1`);

    expect(await screen.findByRole('heading', { name: baseSend.subject })).toBeInTheDocument();
    expect(requestedContext).toEqual(['person-1']);
  });
});

describe('sends panel delivery rendering', () => {
  it('keeps the log compact and reveals secondary columns behind a toggle', async () => {
    server.use(
      http.get('/api/marketing/campaigns', () =>
        HttpResponse.json({ ok: true, data: { campaigns: [] } })),
      http.get('/api/marketing/sends', () =>
        HttpResponse.json({ ok: true, data: { sends: [baseSend], nextCursor: null } })),
    );
    await renderSendsPanel('/panel/marketing/sends');

    const table = await screen.findByRole('table', { name: en.marketing.sendsTitle });
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      en.marketing.recipient,
      en.marketing.messageKind,
      en.marketing.subject,
      en.marketing.deliveryStatusLabel,
      en.marketing.campaignLabel,
      en.marketing.sentTime,
      '',
    ]);
    expect(within(table).queryByRole('columnheader', { name: en.marketing.transportLabel })).not.toBeInTheDocument();
    expect(within(table).queryByRole('columnheader', { name: en.marketing.kind })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: en.marketing.showSendLogDetails }));

    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      en.marketing.recipient,
      en.marketing.messageKind,
      en.marketing.subject,
      en.marketing.deliveryStatusLabel,
      en.marketing.campaignLabel,
      en.marketing.sentTime,
      en.marketing.kind,
      en.marketing.statusLabel,
      en.marketing.transportLabel,
      en.marketing.sourceApp,
      '',
    ]);
    expect(within(table).getByRole('columnheader', { name: en.marketing.transportLabel })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: en.marketing.sourceApp })).toBeInTheDocument();
    expect(within(table).getAllByText(en.marketing.sourceKindLabels.marketingCampaign).length).toBeGreaterThan(0);
    expect(within(table).getAllByText(en.marketing.kindMarketing).length).toBeGreaterThan(0);
  });

  it('uses the localized subject in an erased buyer’s log row and detail heading', async () => {
    const erasedBuyerSend: EmailSendProjection = {
      ...baseSend, id: 'erased-buyer-send', kind: 'transactional', sourceKind: 'order-shipped',
      subject: 'order-shipped', subjectRedacted: true, source: 'order-shipped',
      campaignId: null, campaignName: null, contactId: null, transport: 'platform',
    };
    server.use(
      http.get('/api/marketing/campaigns', () => HttpResponse.json({ ok: true, data: { campaigns: [] } })),
      http.get('/api/marketing/sends', () => HttpResponse.json({ ok: true, data: { sends: [erasedBuyerSend], nextCursor: null } })),
      http.get('/api/marketing/sends/:kind/:id', () => HttpResponse.json({ ok: true, data: { send: erasedBuyerSend, events: [] } })),
    );
    await renderSendsPanel('/panel/marketing/sends');

    const row = await screen.findByTestId('email-send-row');
    const label = en.marketing.sourceKindLabels.orderShipped;
    expect(within(row).getByTitle(label)).toHaveTextContent(label);
    expect(within(row).queryByTitle(erasedBuyerSend.subject)).not.toBeInTheDocument();
    fireEvent.click(within(row).getByRole('link', { name: en.marketing.sendDetails }));
    expect(await screen.findByRole('heading', { name: label })).toBeInTheDocument();
  });

  it('truncates long subjects in the log while keeping the full title', async () => {
    const longSubject = 'Quarterly campaign update with a subject long enough to require truncation in the delivery log table';
    server.use(
      http.get('/api/marketing/campaigns', () =>
        HttpResponse.json({ ok: true, data: { campaigns: [] } })),
      http.get('/api/marketing/sends', () =>
        HttpResponse.json({ ok: true, data: { sends: [{ ...baseSend, subject: longSubject }], nextCursor: null } })),
    );
    await renderSendsPanel('/panel/marketing/sends');

    const subjectCell = await screen.findByTitle(longSubject);
    expect(subjectCell).toHaveTextContent(longSubject);
    expect(subjectCell).toHaveStyle({ maxWidth: '22rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
  });

  it('surfaces bounced outcomes and localizes suppression details', async () => {
    const bouncedSend: EmailSendProjection = {
      ...baseSend,
      id: 'bounced-send',
      subject: 'Bounced campaign',
      skipReason: null,
      deliveryStatus: 'bounced',
      deliveryOccurredAt: '2026-09-09T10:05:30.000Z',
    };
    server.use(
      http.get('/api/marketing/sends/:kind/:id', () =>
        HttpResponse.json({ ok: true, data: { send: bouncedSend, events: [bouncedEvent, suppressedEvent] } })),
    );

    await renderSendsPanel('/panel/marketing/sends/marketing/bounced-send');

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(en.marketing.sendBouncedAlert({ date: formatDateTime(bouncedSend.deliveryOccurredAt ?? '', 'en') }))).toBeInTheDocument();
    expect(within(alert).getByRole('link', { name: bouncedSend.recipient })).toHaveAttribute('href', '/panel/marketing/contacts/contact-1');
    expect(screen.getAllByText(en.marketing.deliveryBounced).length).toBeGreaterThan(0);
    expect(screen.getByText(`${en.marketing.suppressionReason}:`)).toBeInTheDocument();
    expect(screen.getByText(en.marketing.suppressionReasons.hard_bounce)).toBeInTheDocument();
    expect(screen.getByText(en.marketing.bounceClassifications.hard)).toBeInTheDocument();
    expect(screen.getByText('Permanent')).toBeInTheDocument();
    expect(screen.getByText('General')).toBeInTheDocument();
    expect(screen.getByText('smtp; 550 mailbox unavailable')).toBeInTheDocument();
    expect(screen.queryByText('hard_bounce')).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: bouncedSend.recipient }).some((link) => link.getAttribute('href') === '/panel/marketing/contacts/contact-1')).toBe(true);
    expect(screen.getByRole('link', { name: bouncedSend.campaignName ?? '' })).toHaveAttribute('href', '/panel/marketing/campaigns/campaign-1');
  });

  it('renders delivered detail without an outcome alert and with a success delivery chip', async () => {
    server.use(
      http.get('/api/marketing/sends/:kind/:id', () =>
        HttpResponse.json({ ok: true, data: { send: baseSend, events: [] } })),
    );

    await renderSendsPanel('/panel/marketing/sends/marketing/send-1');

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const deliveredChip = (await screen.findAllByText(en.marketing.deliveryDelivered))[0]?.closest('.MuiChip-root');
    expect(deliveredChip).toHaveClass('MuiChip-colorSuccess');
  });

  it('renders platform auth detail as localized redacted metadata', async () => {
    const authSend: EmailSendProjection = {
      ...baseSend,
      id: 'auth-send',
      kind: 'transactional',
      sourceKind: 'auth-password-reset',
      source: 'auth-password-reset',
      subject: 'auth-password-reset',
      campaignId: null,
      campaignName: null,
      contactId: null,
      deliveryStatus: null,
      deliveryOccurredAt: null,
      transport: 'platform',
    };
    server.use(
      http.get('/api/marketing/sends/:kind/:id', () =>
        HttpResponse.json({ ok: true, data: { send: authSend, events: [] } })),
    );

    await renderSendsPanel('/panel/marketing/sends/transactional/auth-send');

    expect(await screen.findByRole('heading', { name: en.marketing.sourceKindLabels.authPasswordReset })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(en.marketing.authContentRedacted);
    expect(screen.getAllByText(en.marketing.sourceKindLabels.authPasswordReset).length).toBeGreaterThan(0);
    expect(screen.getByText(en.marketing.transportPlatform)).toBeInTheDocument();
  });

  it.each([['pl', pl], ['en', en]] as const)('labels every send source kind distinctly in %s', (_language, messages) => {
    const labels = EMAIL_SEND_SOURCE_KINDS.map((sourceKind) => sourceKindLabel(sourceKind, messages));

    expect(labels.filter((label) => label.trim() === '')).toEqual([]);
    expect(new Set(labels).size).toBe(labels.length);
    expect(sendSubjectLabel({ ...baseSend, subjectRedacted: true }, messages)).toBe(messages.marketing.sourceKindLabels.marketingCampaign);
    expect(sendSubjectLabel({ ...baseSend, source: 'api', subjectRedacted: true }, messages)).toBe(messages.marketing.apiCampaignLabel);
    expect(sendSubjectLabel({ ...baseSend, campaignName: null, subject: baseSend.sourceKind }, messages)).toBe(messages.marketing.sourceKindLabels.marketingCampaign);
  });
});
