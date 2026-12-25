import { screen, waitFor } from '@testing-library/react';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OrderListItem } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { crossBorderEn } from '../../../i18n/cross-border.en.js';
import { crossBorderPl } from '../../../i18n/cross-border.pl.js';
import { LanguageProvider } from '../../../i18n/index.js';
import { renderWithProviders } from '../../../test/render.js';
import { sampleBundleOrder } from '../../../test/sales-link-fixtures.js';
import { server } from '../../../test/server.js';
import { languagePreference } from '../../../theme-mode.js';
import { PanelContextProvider } from '../panel-context.js';
import { OrderDetailPage } from './OrderDetailPage.js';
import { OrderVatDecisionSummary } from './OrderVatDecision.js';

const copy = crossBorderEn;
const decided = {
  orderId: 'order-1', mode: 'live', status: 'decided', decidedAt: '2027-03-01T10:00:00.000Z', taxYear: 2027, taxPointDate: '2027-03-01',
  buyerCountry: 'DE', deliveryCountry: 'CH', currency: 'EUR', exchangeRate: null,
  lines: [{ index: 0, row: 'N2', supplyKind: 'goods', treatment: { kind: 'export', vat: { kind: 'rate', percent: 0 }, procedure: null }, netCents: 10_000, vatCents: 0, grossCents: 10_000, countsTowardThreshold: false }],
  thresholdNetPlnCents: null, thresholdExceeded: false, destinationTaxation: false, settings: { enabled: true, destinationTaxationChosen: false, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true }, sellerVatExempt: false, pendingReason: null,
  vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null },
  evidence: [{ kind: 'billing_address', country: 'DE' }],
  flags: ['export_evidence_required'], manualReasons: [], legalBasis: [],
};
const manual = {
  ...decided, status: 'manual', lines: [], flags: [],
  vies: { status: 'unavailable', countryCode: 'DE', vatNumber: '123456789', name: null, requestIdentifier: null, requestDate: null, checkedAt: '2027-03-01T10:00:00.000Z' },
  evidence: [{ kind: 'billing_address', country: 'DE' }, { kind: 'payment_card', country: 'AT' }],
  manualReasons: [
    { reason: 'vies_unavailable', lineIndex: null, country: 'DE' },
    { reason: 'location_evidence_conflict', lineIndex: null, country: null },
    { reason: 'destination_rate_missing', lineIndex: 1, country: 'FR' },
  ],
};

describe('order VAT decision summary', () => {
  it('shows an error in place of a decision that cannot be loaded', async () => {
    server.use(http.get('/api/orders/order-1/vat-decision', () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Unavailable' } }, { status: 500 })));
    renderWithProviders(<OrderVatDecisionSummary orderId="order-1" />);
    expect(await screen.findByTestId('vat-decision-unavailable')).toHaveTextContent(copy.decisionUnavailable);
  });

  it('shows the decision row, VIES status and staff-visible flags of an automatic decision', async () => {
    server.use(http.get('/api/orders/order-1/vat-decision', () => HttpResponse.json({ ok: true, data: decided })));
    renderWithProviders(<OrderVatDecisionSummary orderId="order-1" />);
    expect(await screen.findByText(`N2 · ${copy.rows.N2}`)).toBeVisible();
    expect(screen.getByTestId('vat-decision-status')).toHaveTextContent(copy.statuses.decided);
    expect(screen.getByText(`${copy.vies}: ${copy.viesStatuses.not_given}`, { exact: false })).toBeVisible();
    expect(screen.getByTestId('vat-flag-export_evidence_required')).toHaveTextContent(copy.flags.export_evidence_required);
  });

  it('shows the manual-handling state with every reason and the evidence it saw', async () => {
    server.use(http.get('/api/orders/order-1/vat-decision', () => HttpResponse.json({ ok: true, data: manual })));
    renderWithProviders(<OrderVatDecisionSummary orderId="order-1" />);
    expect(await screen.findByTestId('vat-decision-status')).toHaveTextContent(copy.statuses.manual);
    expect(screen.getByTestId('vat-manual-vies_unavailable')).toHaveTextContent(copy.manualReasons.vies_unavailable);
    expect(screen.getByTestId('vat-manual-location_evidence_conflict')).toHaveTextContent(copy.manualReasons.location_evidence_conflict);
    expect(screen.getByTestId('vat-manual-destination_rate_missing')).toHaveTextContent(`${copy.manualReasons.destination_rate_missing} · ${copy.manualLine(2)} · FR`);
    expect(screen.getByText(`${copy.evidenceKinds.payment_card} AT`, { exact: false })).toBeVisible();
  });

  it.each([
    ['en', crossBorderEn],
    ['pl', crossBorderPl],
  ] as const)('tells an ended OSS registration apart from a missing one in %s', async (language, texts) => {
    server.use(http.get('/api/orders/order-1/vat-decision', () => HttpResponse.json({ ok: true, data: { ...manual, manualReasons: [
      { reason: 'oss_registration_missing', lineIndex: 0, country: 'DE' },
      { reason: 'oss_registration_ended', lineIndex: 1, country: 'FR' },
    ] } })));
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><OrderVatDecisionSummary orderId="order-1" /></LanguageProvider>);
    expect(await screen.findByTestId('vat-manual-oss_registration_missing')).toHaveTextContent(`${texts.manualReasons.oss_registration_missing} · ${texts.manualLine(1)} · DE`);
    expect(screen.getByTestId('vat-manual-oss_registration_ended')).toHaveTextContent(`${texts.manualReasons.oss_registration_ended} · ${texts.manualLine(2)} · FR`);
  });

  it.each([
    ['en', crossBorderEn],
    ['pl', crossBorderPl],
  ] as const)('lists the later sales to check up to a bound and with their full count in %s', async (language, texts) => {
    const laterOrderIds = Array.from({ length: 21 }, (_, index) => `later-${String(index).padStart(2, '0')}`);
    server.use(http.get('/api/orders/order-1/vat-decision', () => HttpResponse.json({ ok: true, data: { ...manual, manualReasons: [{ reason: 'later_sale_decided_first', lineIndex: null, country: null, laterOrderIds }] } })));
    languagePreference.save(language);
    renderWithProviders(<LanguageProvider><OrderVatDecisionSummary orderId="order-1" /></LanguageProvider>);
    const notice = await screen.findByTestId('vat-manual-later_sale_decided_first');
    expect(notice).toHaveTextContent(`${texts.manualReasons.later_sale_decided_first} ${texts.laterSales(laterOrderIds.slice(0, 20), 21)}`);
    expect(notice).toHaveTextContent('21');
    expect(notice).toHaveTextContent('later-19');
    expect(notice).not.toHaveTextContent('later-20');
  });

  it('shows the later-sale notice of an older decision that names no sale', async () => {
    server.use(http.get('/api/orders/order-1/vat-decision', () => HttpResponse.json({ ok: true, data: { ...manual, manualReasons: [{ reason: 'later_sale_decided_first', lineIndex: null, country: null }] } })));
    renderWithProviders(<OrderVatDecisionSummary orderId="order-1" />);
    expect((await screen.findByTestId('vat-manual-later_sale_decided_first')).textContent).toBe(copy.manualReasons.later_sale_decided_first);
  });

  it('shows why a pending decision is still waiting', async () => {
    server.use(http.get('/api/orders/order-1/vat-decision', () => HttpResponse.json({ ok: true, data: { ...decided, status: 'pending', lines: [], flags: [], pendingReason: 'earlier_sale_pending' } })));
    renderWithProviders(<OrderVatDecisionSummary orderId="order-1" />);
    expect(await screen.findByTestId('vat-decision-status')).toHaveTextContent(copy.statuses.pending);
    expect(screen.getByTestId('vat-pending-earlier_sale_pending')).toHaveTextContent(copy.pendingReasons.earlier_sale_pending);
  });

  it('renders nothing for an order without a cross-border decision', async () => {
    server.use(http.get('/api/orders/order-1/vat-decision', () => HttpResponse.json({ ok: true, data: null })));
    const { queryClient } = renderWithProviders(<OrderVatDecisionSummary orderId="order-1" />);
    await waitFor(() => expect(queryClient.getQueryState(actions.orderVatDecision('order-1').queryKey)?.status).toBe('success'));
    expect(screen.queryByTestId('order-vat-decision')).not.toBeInTheDocument();
  });
});

describe('order VAT decision in order detail', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('shows a stored decision while cross-border handling is switched off', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const order: OrderListItem = { ...sampleBundleOrder, id: 'order-1', status: 'paid' };
    server.use(
      http.get('/api/download-copies', () => HttpResponse.json({ ok: true, data: { copies: [] } })),
      http.get('/api/orders/order-1', () => HttpResponse.json({ ok: true, data: { order, invoice: null } })),
      http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings: {
        name: 'Workspace', billingPortalUrl: null, bunnyStreamLibraryId: null, invoicingProvider: 'ksef', crossBorderVat: { ...manual.settings, enabled: false },
      } } })),
      http.get('/api/orders/order-1/vat-decision', () => HttpResponse.json({ ok: true, data: manual })),
    );
    const rootRoute = createRootRoute();
    const route = createRoute({ getParentRoute: () => rootRoute, path: '/panel/sales/$orderId', component: () => <OrderDetailPage orderId="order-1" /> });
    const router = createRouter({ routeTree: rootRoute.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/panel/sales/order-1'] }) });
    await router.load();
    renderWithProviders(<PanelContextProvider value={{ tenant: { id: 'workspace', slug: 'workspace', name: 'Workspace', staffRole: 'owner', memberId: 'member' }, email: 'person@example.test', emailVerified: true }}>
      <RouterProvider router={router} />
    </PanelContextProvider>);

    expect(await screen.findByTestId('vat-decision-status')).toHaveTextContent(copy.statuses.manual);
  });
});
