import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CROSS_BORDER_VAT_DISABLED } from '#core/domain/index.js';
import type { OssThresholdCounter } from '#core/domain/cross-border-vat.js';

import { actions } from '../../../api.js';
import { ToastProvider } from '../../../components/ui/Toast.js';
import { crossBorderEn as copy } from '../../../i18n/cross-border.en.js';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { InvoiceSettingsPanel } from './InvoiceSettingsPanel.js';

const REOPEN = 'Reopen the panel';

const belowThreshold: OssThresholdCounter = {
  enabled: true, destinationTaxationChosen: false, ossRegistered: false, taxYear: 2027, currentYearNetPlnCents: 10_000,
  previousYearNetPlnCents: 0, thresholdPlnCents: 4_200_000, exceeded: false, pendingOrders: 0, manualOrders: 0,
  destinationChoiceBindingEnds: null, soldUnderOssRegistration: false,
};

const patchSchema = z.record(z.string(), z.unknown());
const registrationSchema = z.object({ crossBorderVat: z.object({ ossRegistered: z.boolean() }) });

const gate = () => {
  let open = () => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
};

const internalError = () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'down' } }, { status: 500 });

interface Backend {
  settings: Record<string, unknown>;
  settingsReads: 'answer' | 'fail';
  saveAnswers: 'answer' | 'fail';
  saves: Record<string, unknown>[];
  commits: number;
  beforeCommit: Promise<void>;
  beforeAnswer: Promise<void>;
}

const installBackend = () => {
  const backend: Backend = {
    settings: {
      name: 'Example Academy', billingPortalUrl: null, bunnyStreamLibraryId: null,
      invoicingProvider: 'ksef', autoIssueInvoiceScope: 'b2b_only', invoiceSellerName: 'Example Seller',
      crossBorderVat: { ...CROSS_BORDER_VAT_DISABLED, enabled: true },
    },
    settingsReads: 'answer',
    saveAnswers: 'answer',
    saves: [],
    commits: 0,
    beforeCommit: Promise.resolve(),
    beforeAnswer: Promise.resolve(),
  };
  const ossRegistered = () => registrationSchema.parse(backend.settings).crossBorderVat.ossRegistered;
  server.use(
    http.get('/api/tenant/settings', () => backend.settingsReads === 'fail'
      ? internalError()
      : HttpResponse.json({ ok: true, data: { settings: { ...backend.settings, supportConfigured: true }, personalisationMaxBytes: 1_024 } })),
    http.get('/api/sales/oss-threshold', () => HttpResponse.json({ ok: true, data: { ...belowThreshold, ossRegistered: ossRegistered() } })),
    http.post('/api/tenant/settings', async ({ request }) => {
      const patch = patchSchema.parse(await request.json());
      backend.saves.push(patch);
      await backend.beforeCommit;
      backend.settings = { ...backend.settings, ...patch };
      backend.commits += 1;
      await backend.beforeAnswer;
      return backend.saveAnswers === 'fail' ? internalError() : HttpResponse.json({ ok: true, data: { settings: backend.settings } });
    }),
  );
  return { backend, ossRegistered };
};

const ReopenablePanel = () => {
  const [openings, setOpenings] = useState(0);
  return (
    <>
      <button type="button" onClick={() => setOpenings(openings + 1)}>{REOPEN}</button>
      <InvoiceSettingsPanel key={openings} canEdit />
    </>
  );
};

const renderPanel = async () => {
  const router = createRouter({
    routeTree: createRootRoute({ component: ReopenablePanel }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const rendered = renderWithProviders(<ToastProvider><RouterProvider router={router} /></ToastProvider>);
  expect(await screen.findByText(copy.notExceeded)).toBeVisible();
  return rendered;
};

const sellerSaveButton = () => screen.getByRole('button', { name: en.billing.saveSeller });
const scopeSelect = () => screen.getByRole('combobox', { name: new RegExp(en.billing.autoIssueScope) });

describe('invoice settings after a save', () => {
  it('works from the saved registration when the settings cannot be read again', async () => {
    const { backend, ossRegistered } = installBackend();
    await renderPanel();

    backend.settingsReads = 'fail';
    await userEvent.click(screen.getByLabelText(copy.ossRegistered));

    await waitFor(() => expect(ossRegistered()).toBe(true));
    await waitFor(() => expect(screen.getByLabelText(copy.ossRegistered)).toBeChecked());
    const retry = await screen.findByRole('button', { name: en.common.retry });
    for (const label of [copy.enabled, copy.destinationTaxationChosen, copy.ossRegistered, copy.vatUeRegistered, en.billing.autoIssue]) {
      expect(screen.getByLabelText(label)).toBeDisabled();
    }
    expect(sellerSaveButton()).toBeDisabled();
    expect(screen.queryByText(copy.notExceeded)).not.toBeInTheDocument();

    backend.settingsReads = 'answer';
    await userEvent.click(retry);
    await waitFor(() => expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled());
    expect(screen.queryByRole('button', { name: en.common.retry })).not.toBeInTheDocument();
    expect(screen.getByText(copy.chosenByRegistration)).toBeVisible();
    await userEvent.click(screen.getByLabelText(copy.vatUeRegistered));
    await waitFor(() => expect(backend.saves).toHaveLength(2));
    expect(backend.saves[1]).toMatchObject({ crossBorderVat: { ossRegistered: true, vatUeRegistered: true } });
  });

  it.each([
    ['shows the stored registration', 'answer', true],
    ['blocks editing and advice until the settings can be read', 'fail', false],
  ] as const)('%s when the answer to the save is lost', async (_label, settingsReads, readable) => {
    const { backend, ossRegistered } = installBackend();
    await renderPanel();

    backend.saveAnswers = 'fail';
    backend.settingsReads = settingsReads;
    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await waitFor(() => expect(ossRegistered()).toBe(true));

    if (!readable) {
      const retry = await screen.findByRole('button', { name: en.common.retry });
      expect(screen.getByLabelText(copy.vatUeRegistered)).toBeDisabled();
      expect(screen.queryByTestId('oss-threshold-counter')).not.toBeInTheDocument();
      backend.settingsReads = 'answer';
      await userEvent.click(retry);
    }
    expect(await screen.findByText(copy.chosenByRegistration)).toBeVisible();
    expect(screen.getByLabelText(copy.ossRegistered)).toBeChecked();
    expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled();
  });

  it('keeps editing and advice away while a save started before the panel was reopened is running', async () => {
    const { backend } = installBackend();
    const commit = gate();
    const answer = gate();
    backend.beforeCommit = commit.opened;
    backend.beforeAnswer = answer.opened;
    const { queryClient } = await renderPanel();
    const expectSaving = () => {
      expect(screen.getByLabelText(copy.ossRegistered)).toBeDisabled();
      expect(screen.getByLabelText(copy.vatUeRegistered)).toBeDisabled();
      expect(sellerSaveButton()).toBeDisabled();
      expect(screen.queryByTestId('oss-threshold-counter')).not.toBeInTheDocument();
    };

    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await waitFor(() => expect(backend.saves).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: REOPEN }));
    expect(await screen.findByLabelText(copy.ossRegistered)).not.toBeChecked();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(queryClient.getQueryData(actions.ossThresholdCounter.queryKey)).toMatchObject({ ossRegistered: false });
    expectSaving();

    commit.open();
    await waitFor(() => expect(backend.commits).toBe(1));
    expectSaving();

    answer.open();
    expect(await screen.findByText(copy.chosenByRegistration)).toBeVisible();
    expect(screen.getByLabelText(copy.ossRegistered)).toBeChecked();
    expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled();
    expect(screen.queryByText(copy.notExceeded)).not.toBeInTheDocument();
  });

  it('keeps the saved value of the other controls and the fields that only a read returns', async () => {
    const { backend } = installBackend();
    const { queryClient } = await renderPanel();

    backend.settingsReads = 'fail';
    await userEvent.click(scopeSelect());
    await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: en.billing.allBuyers }));

    expect(await screen.findByRole('button', { name: en.common.retry })).toBeVisible();
    expect(backend.saves).toEqual([{ autoIssueInvoiceScope: 'all' }]);
    expect(scopeSelect()).toHaveTextContent(en.billing.allBuyers);
    expect(scopeSelect()).toHaveAttribute('aria-disabled', 'true');
    expect(queryClient.getQueryData(actions.tenantSettings.queryKey)).toMatchObject({
      personalisationMaxBytes: 1_024,
      settings: { supportConfigured: true, invoiceSellerName: 'Example Seller', autoIssueInvoiceScope: 'all' },
    });
  });
});
