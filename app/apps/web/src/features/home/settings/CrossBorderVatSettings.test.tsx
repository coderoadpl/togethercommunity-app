import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { CROSS_BORDER_VAT_DISABLED } from '#core/domain/index.js';

import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { CrossBorderVatSettingsSection } from './CrossBorderVatSettings.js';

const copy = en.crossBorder;
const counter = {
  enabled: true, ossOptIn: true, taxYear: 2027, currentYearNetPlnCents: 4_200_100, previousYearNetPlnCents: 1_000_000,
  thresholdPlnCents: 4_200_000, exceeded: true, unconvertedOrders: 2,
};

const recordUpdates = () => {
  const updates = vi.fn();
  server.use(
    http.get('/api/sales/oss-threshold', () => HttpResponse.json({ ok: true, data: counter })),
    http.post('/api/tenant/settings', async ({ request }) => {
      updates(await request.json());
      return HttpResponse.json({ ok: true, data: { settings: { name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null } } });
    }),
  );
  return updates;
};

describe('cross-border VAT settings', () => {
  it('turns cross-border VAT on without showing the OSS controls while it is off', async () => {
    const updates = recordUpdates();
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={null} />);
    expect(screen.queryByLabelText(copy.ossOptIn)).not.toBeInTheDocument();
    expect(screen.queryByTestId('oss-threshold-counter')).not.toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(copy.enabled));
    await waitFor(() => expect(updates).toHaveBeenCalledWith({ crossBorderVat: { ...CROSS_BORDER_VAT_DISABLED, enabled: true } }));
  });

  it('saves the OSS opt-in and shows the exceeded threshold counter with unconverted orders', async () => {
    const updates = recordUpdates();
    const stored = { ...CROSS_BORDER_VAT_DISABLED, enabled: true };
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={stored} />);
    const view = within(await screen.findByTestId('oss-threshold-counter'));
    expect(view.getByText(copy.exceeded)).toBeVisible();
    expect(view.getByText(copy.unconverted(2))).toBeVisible();
    expect(view.getByText(copy.currentYear(2027), { exact: false })).toBeVisible();
    expect(view.getByText(copy.previousYear(2026), { exact: false })).toBeVisible();
    await userEvent.click(screen.getByLabelText(copy.ossOptIn));
    await waitFor(() => expect(updates).toHaveBeenCalledWith({ crossBorderVat: { ...stored, ossOptIn: true } }));
  });

  it('keeps every control read-only for staff who cannot edit settings', async () => {
    recordUpdates();
    renderWithProviders(<CrossBorderVatSettingsSection canEdit={false} stored={{ ...CROSS_BORDER_VAT_DISABLED, enabled: true }} />);
    expect(screen.getByLabelText(copy.enabled)).toBeDisabled();
    expect(screen.getByLabelText(copy.ossOptIn)).toBeDisabled();
    expect(screen.getByLabelText(copy.vatUeRegistered)).toBeDisabled();
  });

  it('shows a visible error when the threshold counter cannot be read', async () => {
    server.use(http.get('/api/sales/oss-threshold', () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'down' } }, { status: 500 })));
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={{ ...CROSS_BORDER_VAT_DISABLED, enabled: true }} />);
    expect(await screen.findByText(copy.counterUnavailable)).toBeVisible();
  });
});
