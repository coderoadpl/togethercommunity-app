import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { CROSS_BORDER_VAT_DISABLED } from '#core/domain/index.js';
import type { OssThresholdCounter } from '#core/domain/cross-border-vat.js';

import { crossBorderEn } from '../../../i18n/cross-border.en.js';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { CrossBorderVatSettingsSection } from './CrossBorderVatSettings.js';

const copy = crossBorderEn;
const counter: OssThresholdCounter = {
  enabled: true, destinationTaxationChosen: false, ossRegistered: false, taxYear: 2027, currentYearNetPlnCents: 4_200_100,
  previousYearNetPlnCents: 1_000_000, thresholdPlnCents: 4_200_000, exceeded: true, pendingOrders: 2, manualOrders: 3,
  destinationChoiceBindingEnds: null, soldUnderOssRegistration: false,
};

const recordUpdates = (overrides: Partial<OssThresholdCounter> = {}) => {
  const updates = vi.fn();
  server.use(
    http.get('/api/sales/oss-threshold', () => HttpResponse.json({ ok: true, data: { ...counter, ...overrides } })),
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
    expect(screen.queryByLabelText(copy.destinationTaxationChosen)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(copy.ossRegistered)).not.toBeInTheDocument();
    expect(screen.queryByTestId('oss-threshold-counter')).not.toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(copy.enabled));
    await waitFor(() => expect(updates).toHaveBeenCalledWith({ crossBorderVat: { enabled: true } }));
  });

  it('can enable handling again when the explicit choice is stored while handling is off', async () => {
    const updates = recordUpdates();
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={{ ...CROSS_BORDER_VAT_DISABLED, destinationTaxationChosen: true }} />);
    expect(screen.queryByLabelText(copy.destinationTaxationChosen)).not.toBeInTheDocument();
    const enabled = screen.getByLabelText(copy.enabled);
    expect(enabled).toBeEnabled();
    await userEvent.click(enabled);
    await waitFor(() => expect(updates).toHaveBeenCalledWith({ crossBorderVat: { enabled: true } }));
  });

  it('saves the destination choice and OSS registration separately and shows pending and manual orders', async () => {
    const updates = recordUpdates();
    const stored = { ...CROSS_BORDER_VAT_DISABLED, enabled: true };
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={stored} />);
    const view = within(await screen.findByTestId('oss-threshold-counter'));
    expect(view.getByText(copy.registrationMissing)).toBeVisible();
    expect(view.getByText(copy.pending(2))).toBeVisible();
    expect(view.getByText(copy.manual(3))).toBeVisible();
    expect(view.getByText(copy.currentYear(2027), { exact: false })).toBeVisible();
    expect(view.getByText(copy.previousYear(2026), { exact: false })).toBeVisible();
    await userEvent.click(screen.getByLabelText(copy.destinationTaxationChosen));
    await waitFor(() => expect(updates).toHaveBeenCalledWith({ crossBorderVat: { destinationTaxationChosen: true } }));
    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await waitFor(() => expect(updates).toHaveBeenCalledWith({ crossBorderVat: { ossRegistered: true } }));
  });

  it('locks the destination choice while it binds and shows until when', async () => {
    recordUpdates({ destinationChoiceBindingEnds: '2999-03-02' });
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={{ ...CROSS_BORDER_VAT_DISABLED, enabled: true, destinationTaxationChosen: true }} />);
    expect(await screen.findByText(copy.destinationChoiceBinding('2999-03-02'))).toBeVisible();
    expect(screen.getByLabelText(copy.destinationTaxationChosen)).toBeDisabled();
    expect(screen.getByLabelText(copy.enabled)).toBeDisabled();
    expect(screen.getByLabelText(copy.ossRegistered)).toBeEnabled();
  });

  it.each([
    ['2026-12-31T22:59:59.000Z', true],
    ['2026-12-31T23:00:00.000Z', false],
  ] as const)('uses the Warsaw date for the binding end at %s', async (instant, locked) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(instant));
    try {
      recordUpdates({ destinationChoiceBindingEnds: '2027-01-01' });
      renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={{ ...CROSS_BORDER_VAT_DISABLED, enabled: true, destinationTaxationChosen: true }} />);
      await screen.findByTestId('oss-threshold-counter');
      await waitFor(() => expect(screen.getByLabelText(copy.ossRegistered)).toBeEnabled());
      if (locked) expect(screen.getByLabelText(copy.destinationTaxationChosen)).toBeDisabled();
      else expect(screen.getByLabelText(copy.destinationTaxationChosen)).toBeEnabled();
    } finally { vi.useRealTimers(); }
  });

  const below = { exceeded: false, currentYearNetPlnCents: 10_000 };
  it.each([
    ['Polish VAT below the threshold without the registration', below, copy.notExceeded],
    ['Polish VAT below the threshold for a registered seller in 2026', { ...below, ossRegistered: true, taxYear: 2026 }, copy.notExceeded],
    ['destination VAT below the threshold for a registered seller from 2027', { ...below, ossRegistered: true }, copy.chosenByRegistration],
    ['manual handling once a registration covered a sale and none is recorded', { ...below, soldUnderOssRegistration: true }, copy.registrationEnded],
    ['destination VAT below the threshold once a registration is recorded again', { ...below, ossRegistered: true, soldUnderOssRegistration: true }, copy.chosenByRegistration],
    ['manual handling above the threshold without the registration', {}, copy.registrationMissing],
    ['manual handling above the threshold once a registration ended', { soldUnderOssRegistration: true }, copy.registrationMissing],
    ['manual handling below the threshold for an explicit choice without the registration', { ...below, destinationTaxationChosen: true }, copy.registrationMissing],
    ['manual handling for an explicit choice once a registration ended', { ...below, destinationTaxationChosen: true, soldUnderOssRegistration: true }, copy.registrationMissing],
    ['destination VAT above the threshold for a registered seller', { ossRegistered: true, soldUnderOssRegistration: true }, copy.exceeded],
  ] as const)('announces %s', async (_label, overrides, message) => {
    recordUpdates(overrides);
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={{ ...CROSS_BORDER_VAT_DISABLED, enabled: true }} />);
    const view = within(await screen.findByTestId('oss-threshold-counter'));
    const messages = [copy.exceeded, copy.notExceeded, copy.chosenByRegistration, copy.registrationEnded, copy.registrationMissing];
    expect(messages.filter((text) => view.queryByText(text) !== null)).toEqual([message]);
  });

  it('announces destination VAT as soon as the registration is saved below the threshold', async () => {
    let ossRegistered = false;
    server.use(
      http.get('/api/sales/oss-threshold', () => HttpResponse.json({ ok: true, data: { ...counter, ...below, ossRegistered } })),
      http.post('/api/tenant/settings', () => {
        ossRegistered = true;
        return HttpResponse.json({ ok: true, data: { settings: { name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null } } });
      }),
    );
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={{ ...CROSS_BORDER_VAT_DISABLED, enabled: true }} />);
    const view = within(await screen.findByTestId('oss-threshold-counter'));
    expect(view.getByText(copy.notExceeded)).toBeVisible();

    await userEvent.click(screen.getByLabelText(copy.ossRegistered));

    expect(await screen.findByText(copy.chosenByRegistration)).toBeVisible();
    expect(screen.queryByText(copy.notExceeded)).not.toBeInTheDocument();
  });

  const counterOnceThen = (first: Partial<OssThresholdCounter>, afterSave: () => Promise<Response> | Response) => {
    let saved = false;
    const refreshes = vi.fn();
    server.use(
      http.get('/api/sales/oss-threshold', () => {
        if (!saved) return HttpResponse.json({ ok: true, data: { ...counter, ...below, ...first } });
        refreshes();
        return afterSave();
      }),
      http.post('/api/tenant/settings', () => {
        saved = true;
        return HttpResponse.json({ ok: true, data: { settings: { name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null } } });
      }),
    );
    return refreshes;
  };
  const refreshFails = () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'down' } }, { status: 500 });
  const enabledSettings = { ...CROSS_BORDER_VAT_DISABLED, enabled: true };

  it.each([
    ['added', false, copy.notExceeded],
    ['removed', true, copy.chosenByRegistration],
  ] as const)('drops the advice for the previous registration when the refresh fails after the registration is %s', async (_label, ossRegistered, previousAdvice) => {
    counterOnceThen({ ossRegistered }, refreshFails);
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={{ ...enabledSettings, ossRegistered }} />);
    expect(await screen.findByText(previousAdvice)).toBeVisible();

    await userEvent.click(screen.getByLabelText(copy.ossRegistered));

    expect(await screen.findByText(copy.counterUnavailable)).toBeVisible();
    await waitFor(() => expect(screen.getByLabelText(copy.ossRegistered)).toBeEnabled());
    expect(screen.queryByText(previousAdvice)).not.toBeInTheDocument();
    expect(screen.queryByTestId('oss-threshold-counter')).not.toBeInTheDocument();
  });

  it('shows no advice while a save is running', async () => {
    recordUpdates(below);
    server.use(http.post('/api/tenant/settings', () => new Promise<never>(() => {})));
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={enabledSettings} />);
    expect(await screen.findByText(copy.notExceeded)).toBeVisible();

    await userEvent.click(screen.getByLabelText(copy.ossRegistered));

    await waitFor(() => expect(screen.queryByTestId('oss-threshold-counter')).not.toBeInTheDocument());
  });

  it('shows no advice while the refresh after a save is running, also after the panel is opened again', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const refreshes = counterOnceThen({ ossRegistered: false }, async () => {
      await held;
      return HttpResponse.json({ ok: true, data: { ...counter, ...below, ossRegistered: true } });
    });
    const ReopenablePanel = () => {
      const [openings, setOpenings] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setOpenings(openings + 1)}>Reopen</button>
          <CrossBorderVatSettingsSection key={openings} canEdit stored={enabledSettings} />
        </>
      );
    };
    renderWithProviders(<ReopenablePanel />);
    expect(await screen.findByText(copy.notExceeded)).toBeVisible();

    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await waitFor(() => expect(refreshes).toHaveBeenCalled());
    expect(screen.queryByTestId('oss-threshold-counter')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    expect(screen.getByLabelText(copy.ossRegistered)).toBeEnabled();
    expect(screen.queryByTestId('oss-threshold-counter')).not.toBeInTheDocument();

    release();
    expect(await screen.findByText(copy.chosenByRegistration)).toBeVisible();
    expect(screen.queryByText(copy.notExceeded)).not.toBeInTheDocument();
  });

  it('keeps a binding destination choice locked while the counter refreshes and after the refresh fails', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const refreshes = counterOnceThen({ ossRegistered: true, destinationTaxationChosen: true, destinationChoiceBindingEnds: '2999-03-02' }, async () => {
      await held;
      return refreshFails();
    });
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={{ ...enabledSettings, ossRegistered: true, destinationTaxationChosen: true }} />);
    const expectLocked = () => {
      expect(screen.getByText(copy.destinationChoiceBinding('2999-03-02'))).toBeVisible();
      expect(screen.getByLabelText(copy.destinationTaxationChosen)).toBeDisabled();
      expect(screen.getByLabelText(copy.enabled)).toBeDisabled();
    };
    expect(await screen.findByText(copy.destinationChoiceBinding('2999-03-02'))).toBeVisible();

    await userEvent.click(screen.getByLabelText(copy.vatUeRegistered));
    await waitFor(() => expect(refreshes).toHaveBeenCalled());
    expectLocked();
    release();

    expect(await screen.findByText(copy.counterUnavailable)).toBeVisible();
    await waitFor(() => expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled());
    expectLocked();
  });

  it('keeps the counter of the saved registration when an earlier counter request answers after the save', async () => {
    let ossRegistered = false;
    let requests = 0;
    let releaseFirst = () => {};
    let firstAnswered = () => {};
    const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const firstAnswer = new Promise<void>((resolve) => { firstAnswered = resolve; });
    server.use(
      http.get('/api/sales/oss-threshold', async () => {
        requests += 1;
        const data = { ...counter, ...below, ossRegistered };
        if (requests === 1) {
          await firstHeld;
          setTimeout(firstAnswered, 0);
        }
        return HttpResponse.json({ ok: true, data });
      }),
      http.post('/api/tenant/settings', () => {
        ossRegistered = true;
        return HttpResponse.json({ ok: true, data: { settings: { name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null } } });
      }),
    );
    const { queryClient } = renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={{ ...CROSS_BORDER_VAT_DISABLED, enabled: true }} />);
    await waitFor(() => expect(requests).toBe(1));

    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await waitFor(() => expect(ossRegistered).toBe(true));
    await waitFor(() => expect(queryClient.isMutating()).toBe(0), { timeout: 500 }).catch(() => undefined);
    releaseFirst();
    await firstAnswer;

    const view = within(await screen.findByTestId('oss-threshold-counter'));
    expect(await view.findByText(copy.chosenByRegistration)).toBeVisible();
    expect(view.queryByText(copy.notExceeded)).not.toBeInTheDocument();
  });

  it('names the Union scheme next to the registration checkbox', () => {
    expect(copy.ossRegistered).toContain('Union scheme');
  });

  it('shows a visible error when the settings change is refused', async () => {
    server.use(
      http.get('/api/sales/oss-threshold', () => HttpResponse.json({ ok: true, data: counter })),
      http.post('/api/tenant/settings', () => HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Cross-border VAT cannot be enabled for a VAT-exempt seller' } }, { status: 400 })),
    );
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={null} />);
    await userEvent.click(screen.getByLabelText(copy.enabled));
    expect(await screen.findByText(en.errors.messageValidation)).toBeVisible();
  });

  it('keeps every control read-only for staff who cannot edit settings', async () => {
    recordUpdates();
    renderWithProviders(<CrossBorderVatSettingsSection canEdit={false} stored={{ ...CROSS_BORDER_VAT_DISABLED, enabled: true }} />);
    expect(screen.getByLabelText(copy.enabled)).toBeDisabled();
    expect(screen.getByLabelText(copy.destinationTaxationChosen)).toBeDisabled();
    expect(screen.getByLabelText(copy.ossRegistered)).toBeDisabled();
    expect(screen.getByLabelText(copy.vatUeRegistered)).toBeDisabled();
  });

  it('shows a visible error when the threshold counter cannot be read', async () => {
    server.use(http.get('/api/sales/oss-threshold', () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'down' } }, { status: 500 })));
    renderWithProviders(<CrossBorderVatSettingsSection canEdit stored={{ ...CROSS_BORDER_VAT_DISABLED, enabled: true }} />);
    expect(await screen.findByText(copy.counterUnavailable)).toBeVisible();
  });
});
