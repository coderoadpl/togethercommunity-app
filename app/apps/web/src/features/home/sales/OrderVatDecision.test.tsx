import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { actions } from '../../../api.js';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { OrderVatDecisionSummary } from './OrderVatDecision.js';

const copy = en.crossBorder;
const decision = {
  orderId: 'order-1', decidedAt: '2027-03-01T10:00:00.000Z', taxYear: 2027, buyerCountry: 'DE', currency: 'EUR',
  lines: [{ index: 0, row: 'B3', supplyKind: 'goods', treatment: { kind: 'domestic', vat: { kind: 'rate', percent: 23 }, procedure: null }, netCents: 8130, vatCents: 1870, grossCents: 10_000, countsTowardThreshold: false }],
  thresholdNetPlnCents: null, destinationTaxation: false,
  vies: { status: 'unavailable', countryCode: 'DE', vatNumber: '123456789', requestIdentifier: null, checkedAt: '2027-03-01T10:00:00.000Z' },
  evidence: [{ kind: 'billing_address', country: 'DE' }, { kind: 'payment_card', country: 'AT' }],
  flags: ['vies_unavailable', 'location_evidence_conflict'], legalBasis: [],
};

describe('order VAT decision summary', () => {
  it('shows the decision row, VIES status, evidence and staff-visible flags', async () => {
    server.use(http.get('/api/orders/order-1/vat-decision', () => HttpResponse.json({ ok: true, data: decision })));
    renderWithProviders(<OrderVatDecisionSummary orderId="order-1" />);
    expect(await screen.findByText(`B3 · ${copy.rows.B3}`)).toBeVisible();
    expect(screen.getByText(`${copy.vies}: ${copy.viesStatuses.unavailable}`, { exact: false })).toBeVisible();
    expect(screen.getByText(`${copy.evidenceKinds.payment_card} AT`, { exact: false })).toBeVisible();
    expect(screen.getByTestId('vat-flag-vies_unavailable')).toHaveTextContent(copy.flags.vies_unavailable);
    expect(screen.getByTestId('vat-flag-location_evidence_conflict')).toHaveTextContent(copy.flags.location_evidence_conflict);
  });

  it('renders nothing for an order without a cross-border decision', async () => {
    server.use(http.get('/api/orders/order-1/vat-decision', () => HttpResponse.json({ ok: true, data: null })));
    const { queryClient } = renderWithProviders(<OrderVatDecisionSummary orderId="order-1" />);
    await waitFor(() => expect(queryClient.getQueryState(actions.orderVatDecision('order-1').queryKey)?.status).toBe('success'));
    expect(screen.queryByTestId('order-vat-decision')).not.toBeInTheDocument();
  });
});
