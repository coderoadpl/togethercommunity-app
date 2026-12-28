import { onlineManager } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { CROSS_BORDER_VAT_DISABLED } from '#core/domain/index.js';
import type { OssThresholdCounter } from '#core/domain/cross-border-vat.js';

import { actions } from '../../../api.js';
import { ToastProvider } from '../../../components/ui/Toast.js';
import { crossBorderEn as copy } from '../../../i18n/cross-border.en.js';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { CheckoutReturnSettingsCard } from './CheckoutReturnSettingsCard.js';
import { InvoiceSettingsPanel } from './InvoiceSettingsPanel.js';
import { useInvoiceSettingsSave } from './use-invoice-settings-save.js';

const SaveBillingPortal = () => {
  const { save } = useInvoiceSettingsSave();
  return <button disabled={save.isPending} onClick={() => save.mutate({ billingPortalUrl: 'https://billing.example.test/portal' })}>Save billing portal</button>;
};

const REOPEN = 'Reopen the panel';
const CLOSE = 'Close the panel';

const belowThreshold: OssThresholdCounter = {
  enabled: true, destinationTaxationChosen: false, ossRegistered: false, taxYear: 2027, currentYearNetPlnCents: 10_000,
  previousYearNetPlnCents: 0, thresholdPlnCents: 4_200_000, exceeded: false, pendingOrders: 0, manualOrders: 0,
  destinationChoiceBindingEnds: null, soldUnderOssRegistration: false,
};

const patchSchema = z.record(z.string(), z.unknown());
const crossBorderPatchSchema = z.object({ crossBorderVat: patchSchema });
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
  reads: number;
  beforeRead: Promise<void>;
  beforeCounter: Promise<void>;
  destinationChoiceBindingEnds: string | null;
  saveAnswers: 'answer' | 'fail' | 'refuse';
  saves: Record<string, unknown>[];
  commits: number;
  beforeCommit: Promise<void>;
  beforeAnswer: Promise<void>;
}

const mergedSettings = (stored: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> => {
  const edited = crossBorderPatchSchema.safeParse(patch);
  return {
    ...stored,
    ...patch,
    ...(edited.success ? { crossBorderVat: { ...crossBorderPatchSchema.parse(stored).crossBorderVat, ...edited.data.crossBorderVat } } : {}),
  };
};

const installBackend = () => {
  const backend: Backend = {
    settings: {
      name: 'Example Academy', billingPortalUrl: null, bunnyStreamLibraryId: null,
      invoicingProvider: 'ksef', autoIssueInvoiceScope: 'b2b_only', invoiceSellerName: 'Example Seller',
      crossBorderVat: { ...CROSS_BORDER_VAT_DISABLED, enabled: true },
      checkoutReturnOrigins: [],
    },
    settingsReads: 'answer',
    reads: 0,
    beforeRead: Promise.resolve(),
    beforeCounter: Promise.resolve(),
    destinationChoiceBindingEnds: null,
    saveAnswers: 'answer',
    saves: [],
    commits: 0,
    beforeCommit: Promise.resolve(),
    beforeAnswer: Promise.resolve(),
  };
  const ossRegistered = () => registrationSchema.parse(backend.settings).crossBorderVat.ossRegistered;
  server.use(
    http.get('/api/tenant/settings', async () => {
      backend.reads += 1;
      const settings = backend.settings;
      await backend.beforeRead;
      return backend.settingsReads === 'fail'
        ? internalError()
        : HttpResponse.json({ ok: true, data: { settings: { ...settings, supportConfigured: true }, personalisationMaxBytes: 1_024 } });
    }),
    http.get('/api/sales/oss-threshold', async () => {
      const counter = { ...belowThreshold, ossRegistered: ossRegistered(), destinationChoiceBindingEnds: backend.destinationChoiceBindingEnds };
      await backend.beforeCounter;
      return HttpResponse.json({ ok: true, data: counter });
    }),
    http.post('/api/tenant/settings', async ({ request }) => {
      const patch = patchSchema.parse(await request.json());
      backend.saves.push(patch);
      await backend.beforeCommit;
      if (backend.saveAnswers === 'refuse') return internalError();
      backend.settings = mergedSettings(backend.settings, patch);
      const committed = backend.settings;
      backend.commits += 1;
      await backend.beforeAnswer;
      return backend.saveAnswers === 'fail' ? internalError() : HttpResponse.json({ ok: true, data: { settings: committed } });
    }),
  );
  return { backend, ossRegistered };
};

const ReopenablePanel = () => {
  const [openings, setOpenings] = useState(0);
  const [closed, setClosed] = useState(false);
  const reopen = () => {
    setOpenings(openings + 1);
    setClosed(false);
  };
  return (
    <>
      <button type="button" onClick={() => setClosed(true)}>{CLOSE}</button>
      <button type="button" onClick={reopen}>{REOPEN}</button>
      {closed ? null : <InvoiceSettingsPanel key={openings} canEdit />}
    </>
  );
};

const mountPanel = (otherPanel: ReactNode = null) => {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <><ReopenablePanel />{otherPanel}</> }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  return renderWithProviders(<ToastProvider><RouterProvider router={router} /></ToastProvider>);
};

const renderPanel = async (otherPanel: ReactNode = null) => {
  const rendered = mountPanel(otherPanel);
  expect(await screen.findByText(copy.notExceeded)).toBeVisible();
  return rendered;
};

const sellerSaveButton = () => screen.getByRole('button', { name: en.billing.saveSeller });
const scopeSelect = () => screen.getByRole('combobox', { name: new RegExp(en.billing.autoIssueScope) });

const closePanel = () => userEvent.click(screen.getByRole('button', { name: CLOSE }));
const reopenPanel = () => userEvent.click(screen.getByRole('button', { name: REOPEN }));

const queuedRenders = () => new Promise((resolve) => setTimeout(resolve, 0));

const expectEditingLocked = () => {
  expect(screen.getByLabelText(copy.ossRegistered)).toBeDisabled();
  expect(screen.getByLabelText(copy.vatUeRegistered)).toBeDisabled();
  expect(sellerSaveButton()).toBeDisabled();
  expect(screen.queryByTestId('oss-threshold-counter')).not.toBeInTheDocument();
};

afterEach(() => onlineManager.setOnline(true));

describe('seller edits from an outdated copy', () => {
  const standardRate = { invoiceVatMode: 'rate', invoiceVatRatePercent: 23, invoiceExemptionBasisKind: null, invoiceExemptionBasis: null };
  const reducedRate = { ...standardRate, invoiceVatRatePercent: 8 };
  const exempt = {
    invoiceVatMode: 'exempt', invoiceVatRatePercent: null, invoiceExemptionBasisKind: 'other_statute', invoiceExemptionBasis: 'Example Act, section 1',
  };
  const loadedSeller = { ...standardRate, invoiceSellerName: 'Example Seller', invoiceSellerAddress: 'Example Street 1' };
  const newerSeller = { ...exempt, invoiceSellerName: 'Renamed Seller' };

  const nameField = () => screen.getByLabelText(en.billing.sellerName);
  const addressField = () => screen.getByLabelText(en.billing.sellerAddress);
  const basisField = () => screen.getByLabelText(en.billing.exemptionBasis);
  const treatmentSelect = () => screen.getByRole('combobox', { name: new RegExp(en.billing.vatTreatment) });

  const installSeller = (seller: Record<string, unknown> = loadedSeller) => {
    const { backend } = installBackend();
    backend.settings = { ...backend.settings, invoicingProvider: 'ifirma', crossBorderVat: null, ...seller };
    return backend;
  };
  const renderSeller = async () => {
    const rendered = mountPanel();
    await waitFor(() => expect(addressField()).toBeEnabled());
    const readNewerSettings = () => act(() => rendered.queryClient.invalidateQueries(actions.tenantSettingsInvalidates()));
    return { readNewerSettings };
  };
  const retype = async (field: HTMLElement, value: string) => {
    await userEvent.clear(field);
    await userEvent.type(field, value);
  };
  const chooseTreatment = async (name: string) => {
    await userEvent.click(treatmentSelect());
    await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name }));
  };
  const saveSeller = async (backend: Backend) => {
    const commits = backend.commits;
    await userEvent.click(sellerSaveButton());
    await waitFor(() => expect(backend.commits).toBe(commits + 1));
    await waitFor(() => expect(addressField()).toBeEnabled());
  };

  it('sends only the edited address, so the newer VAT treatment, exemption basis and name are kept', async () => {
    const backend = installSeller();
    await renderSeller();
    backend.settings = { ...backend.settings, ...newerSeller };

    await retype(addressField(), 'Example Street 2');
    await saveSeller(backend);

    expect(backend.settings).toMatchObject({ ...newerSeller, invoiceSellerAddress: 'Example Street 2' });
    expect(backend.saves).toEqual([{ invoiceSellerAddress: 'Example Street 2' }]);
    expect(nameField()).toHaveValue('Renamed Seller');
    expect(basisField()).toHaveValue('Example Act, section 1');
  });

  it('keeps a newer VAT rate when only the name is edited', async () => {
    const backend = installSeller();
    await renderSeller();
    backend.settings = { ...backend.settings, ...reducedRate };

    await retype(nameField(), 'Renamed Seller');
    await saveSeller(backend);

    expect(backend.saves).toEqual([{ invoiceSellerName: 'Renamed Seller' }]);
    expect(backend.settings).toMatchObject(reducedRate);
    expect(treatmentSelect()).toHaveTextContent('8%');
  });

  it('sends the whole VAT group when the rate is edited', async () => {
    const backend = installSeller();
    await renderSeller();

    await chooseTreatment(`${en.billing.vatTreatmentRate} 8%`);
    await saveSeller(backend);

    expect(backend.saves).toEqual([reducedRate]);
  });

  it('sends the whole VAT group when only the exemption basis is edited', async () => {
    const backend = installSeller({ ...loadedSeller, ...exempt });
    await renderSeller();

    await retype(basisField(), 'Example Act, section 2');
    await saveSeller(backend);

    expect(backend.saves).toEqual([{ ...exempt, invoiceExemptionBasis: 'Example Act, section 2' }]);
  });

  it('cannot be saved without an edit, also after an edit was taken back', async () => {
    const backend = installSeller();
    const { readNewerSettings } = await renderSeller();
    expect(sellerSaveButton()).toBeDisabled();

    await userEvent.type(nameField(), ' Ltd');
    await chooseTreatment(en.billing.vatTreatmentExempt);
    await chooseTreatment(`${en.billing.vatTreatmentRate} 23%`);
    expect(sellerSaveButton()).toBeEnabled();
    await userEvent.type(nameField(), '{Backspace}{Backspace}{Backspace}{Backspace}');
    expect(sellerSaveButton()).toBeDisabled();

    backend.settings = { ...backend.settings, ...newerSeller };
    await readNewerSettings();
    await waitFor(() => expect(nameField()).toHaveValue('Renamed Seller'));
    expect(treatmentSelect()).toHaveTextContent(en.billing.vatTreatmentExempt);
    expect(sellerSaveButton()).toBeDisabled();
    fireEvent.click(sellerSaveButton());
    expect(backend.saves).toEqual([]);
  });

  it('cannot be edited or saved before the settings have loaded', async () => {
    const backend = installSeller({ ...loadedSeller, ...exempt });
    const read = gate();
    backend.beforeRead = read.opened;
    mountPanel();

    expect(await screen.findByLabelText(en.billing.sellerAddress)).toBeDisabled();
    expect(nameField()).toBeDisabled();
    expect(treatmentSelect()).toHaveAttribute('aria-disabled', 'true');
    expect(sellerSaveButton()).toBeDisabled();
    fireEvent.click(sellerSaveButton());
    expect(backend.saves).toEqual([]);

    read.open();
    await waitFor(() => expect(addressField()).toBeEnabled());
    expect(addressField()).toHaveValue('Example Street 1');
  });

  it('shows newer values in untouched fields and keeps the edit of a field changed in both places', async () => {
    const backend = installSeller();
    const { readNewerSettings } = await renderSeller();
    await retype(addressField(), 'Example Street 2');

    backend.settings = { ...backend.settings, ...newerSeller, invoiceSellerAddress: 'Example Street 3' };
    await readNewerSettings();

    await waitFor(() => expect(nameField()).toHaveValue('Renamed Seller'));
    expect(basisField()).toHaveValue('Example Act, section 1');
    expect(addressField()).toHaveValue('Example Street 2');
    await saveSeller(backend);
    expect(backend.saves).toEqual([{ invoiceSellerAddress: 'Example Street 2' }]);
  });

  it('keeps an edited VAT group whole when newer VAT settings arrive', async () => {
    const backend = installSeller({ ...loadedSeller, ...exempt });
    const { readNewerSettings } = await renderSeller();
    await retype(basisField(), 'Example Act, section 2');

    backend.settings = { ...backend.settings, ...reducedRate, invoiceSellerName: 'Renamed Seller' };
    await readNewerSettings();

    await waitFor(() => expect(nameField()).toHaveValue('Renamed Seller'));
    expect(basisField()).toHaveValue('Example Act, section 2');
    await saveSeller(backend);
    expect(backend.saves).toEqual([{ ...exempt, invoiceExemptionBasis: 'Example Act, section 2' }]);
  });

  it('follows the stored values again after a save', async () => {
    const backend = installSeller();
    const { readNewerSettings } = await renderSeller();
    await retype(addressField(), 'Example Street 2');
    await saveSeller(backend);
    expect(sellerSaveButton()).toBeDisabled();

    backend.settings = { ...backend.settings, invoiceSellerAddress: 'Example Street 3' };
    await readNewerSettings();
    await waitFor(() => expect(addressField()).toHaveValue('Example Street 3'));
  });

  it('keeps the edit when another control of the panel is saved', async () => {
    const backend = installSeller();
    await renderSeller();
    await retype(addressField(), 'Example Street 2');

    await userEvent.click(screen.getByLabelText(en.billing.autoIssue));
    await waitFor(() => expect(backend.commits).toBe(1));
    await waitFor(() => expect(addressField()).toBeEnabled());

    expect(backend.saves).toEqual([{ autoIssueInvoices: true }]);
    expect(addressField()).toHaveValue('Example Street 2');
  });

  const storeElsewhere = async (backend: Backend, newer: Record<string, unknown>, readNewerSettings: () => Promise<void>) => {
    backend.settings = { ...backend.settings, ...newer };
    await readNewerSettings();
  };

  it('shows and keeps a newer VAT rate after an edit of the exemption basis is taken back', async () => {
    const backend = installSeller({ ...loadedSeller, ...exempt });
    const { readNewerSettings } = await renderSeller();
    await userEvent.type(basisField(), 'X');
    await storeElsewhere(backend, reducedRate, readNewerSettings);
    expect(basisField()).toHaveValue('Example Act, section 1X');

    await userEvent.type(basisField(), '{Backspace}');
    await waitFor(() => expect(treatmentSelect()).toHaveTextContent('8%'));
    expect(sellerSaveButton()).toBeDisabled();

    await retype(addressField(), 'Example Street 2');
    await saveSeller(backend);
    expect(backend.saves).toEqual([{ invoiceSellerAddress: 'Example Street 2' }]);
    expect(backend.settings).toMatchObject(reducedRate);
  });

  it('keeps a newer exemption after the edited rate was stored elsewhere', async () => {
    const backend = installSeller();
    const { readNewerSettings } = await renderSeller();
    await chooseTreatment(`${en.billing.vatTreatmentRate} 8%`);
    await storeElsewhere(backend, reducedRate, readNewerSettings);
    await waitFor(() => expect(sellerSaveButton()).toBeDisabled());

    await storeElsewhere(backend, exempt, readNewerSettings);
    await waitFor(() => expect(treatmentSelect()).toHaveTextContent(en.billing.vatTreatmentExempt));
    expect(sellerSaveButton()).toBeDisabled();

    await retype(addressField(), 'Example Street 2');
    await saveSeller(backend);
    expect(backend.saves).toEqual([{ invoiceSellerAddress: 'Example Street 2' }]);
    expect(backend.settings).toMatchObject(exempt);
  });

  it('keeps a newer exemption after a save that was stored but whose answer was lost', async () => {
    const backend = installSeller();
    const { readNewerSettings } = await renderSeller();
    await chooseTreatment(`${en.billing.vatTreatmentRate} 8%`);
    backend.saveAnswers = 'fail';
    await saveSeller(backend);
    expect(sellerSaveButton()).toBeDisabled();

    backend.saveAnswers = 'answer';
    await storeElsewhere(backend, exempt, readNewerSettings);
    await waitFor(() => expect(treatmentSelect()).toHaveTextContent(en.billing.vatTreatmentExempt));

    await retype(addressField(), 'Example Street 2');
    await saveSeller(backend);
    expect(backend.saves).toEqual([reducedRate, { invoiceSellerAddress: 'Example Street 2' }]);
    expect(backend.settings).toMatchObject(exempt);
  });

  it('follows a still newer name after the newer stored name was typed', async () => {
    const backend = installSeller();
    const { readNewerSettings } = await renderSeller();
    await userEvent.type(nameField(), ' L');
    await storeElsewhere(backend, { invoiceSellerName: 'Example Seller Ltd' }, readNewerSettings);
    await userEvent.type(nameField(), 'td');
    expect(nameField()).toHaveValue('Example Seller Ltd');
    expect(sellerSaveButton()).toBeDisabled();

    await storeElsewhere(backend, { invoiceSellerName: 'Renamed Seller' }, readNewerSettings);
    await waitFor(() => expect(nameField()).toHaveValue('Renamed Seller'));
    await retype(addressField(), 'Example Street 2');
    await saveSeller(backend);
    expect(backend.saves).toEqual([{ invoiceSellerAddress: 'Example Street 2' }]);
  });

  it('keeps a trailing space in the name while the person is typing', async () => {
    const backend = installSeller();
    const { readNewerSettings } = await renderSeller();
    await userEvent.type(nameField(), ' ');
    await readNewerSettings();
    expect(nameField()).toHaveValue('Example Seller ');
    expect(sellerSaveButton()).toBeDisabled();

    await userEvent.type(nameField(), 'Ltd ');
    await storeElsewhere(backend, { invoiceSellerName: 'Example Seller Ltd' }, readNewerSettings);
    await waitFor(() => expect(sellerSaveButton()).toBeDisabled());
    expect(nameField()).toHaveValue('Example Seller Ltd ');

    await userEvent.type(nameField(), 'Co');
    await saveSeller(backend);
    expect(backend.saves).toEqual([{ invoiceSellerName: 'Example Seller Ltd Co' }]);
  });

  it('keeps a trailing space in the exemption basis while the person is typing', async () => {
    const backend = installSeller({ ...loadedSeller, ...exempt });
    const { readNewerSettings } = await renderSeller();
    await userEvent.type(basisField(), ' ');
    await readNewerSettings();
    expect(basisField()).toHaveValue('Example Act, section 1 ');
    expect(sellerSaveButton()).toBeDisabled();

    await userEvent.type(basisField(), 'point ');
    await storeElsewhere(backend, { invoiceExemptionBasis: 'Example Act, section 1 point' }, readNewerSettings);
    await waitFor(() => expect(sellerSaveButton()).toBeDisabled());
    expect(basisField()).toHaveValue('Example Act, section 1 point ');

    await userEvent.type(basisField(), '2');
    await saveSeller(backend);
    expect(backend.saves).toEqual([{ ...exempt, invoiceExemptionBasis: 'Example Act, section 1 point 2' }]);
  });

  it('keeps and sends an edit continued after newer values arrived', async () => {
    const backend = installSeller();
    const { readNewerSettings } = await renderSeller();
    await userEvent.type(addressField(), '2');
    await storeElsewhere(backend, { invoiceSellerAddress: 'Example Street 3', invoiceSellerName: 'Renamed Seller' }, readNewerSettings);
    await waitFor(() => expect(nameField()).toHaveValue('Renamed Seller'));
    await userEvent.type(addressField(), '4');
    await storeElsewhere(backend, { invoiceSellerAddress: 'Example Street 5', invoiceSellerName: 'Example Seller' }, readNewerSettings);
    await waitFor(() => expect(nameField()).toHaveValue('Example Seller'));
    expect(addressField()).toHaveValue('Example Street 124');

    await saveSeller(backend);
    expect(backend.saves).toEqual([{ invoiceSellerAddress: 'Example Street 124' }]);
  });

  it('keeps the edits after a save that stored nothing, sends them again and then follows the stored values', async () => {
    const backend = installSeller();
    const { readNewerSettings } = await renderSeller();
    const edits = { ...reducedRate, invoiceSellerName: 'Renamed Seller' };
    await chooseTreatment(`${en.billing.vatTreatmentRate} 8%`);
    await retype(nameField(), 'Renamed Seller');
    backend.saveAnswers = 'refuse';
    await userEvent.click(sellerSaveButton());
    await waitFor(() => expect(backend.saves).toEqual([edits]));
    await waitFor(() => expect(sellerSaveButton()).toBeEnabled());
    expect(backend.commits).toBe(0);
    expect(treatmentSelect()).toHaveTextContent('8%');
    expect(nameField()).toHaveValue('Renamed Seller');

    backend.saveAnswers = 'answer';
    await saveSeller(backend);
    expect(backend.saves).toEqual([edits, edits]);
    expect(sellerSaveButton()).toBeDisabled();

    await storeElsewhere(backend, loadedSeller, readNewerSettings);
    await waitFor(() => expect(nameField()).toHaveValue('Example Seller'));
    expect(treatmentSelect()).toHaveTextContent('23%');
    expect(sellerSaveButton()).toBeDisabled();
  });
});

describe('cross-border VAT edits from an outdated copy', () => {
  it('sends only the edited field, so a registration recorded elsewhere is kept', async () => {
    const { backend, ossRegistered } = installBackend();
    await renderPanel();
    backend.settings = mergedSettings(backend.settings, { crossBorderVat: { ossRegistered: true } });
    expect(screen.getByLabelText(copy.ossRegistered)).not.toBeChecked();

    await userEvent.click(screen.getByLabelText(copy.vatUeRegistered));

    await waitFor(() => expect(backend.commits).toBe(1));
    expect(ossRegistered()).toBe(true);
    expect(backend.saves).toEqual([{ crossBorderVat: { vatUeRegistered: true } }]);
    await waitFor(() => expect(screen.getByLabelText(copy.ossRegistered)).toBeChecked());
    expect(await screen.findByText(copy.chosenByRegistration)).toBeVisible();
  });
});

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
    expect(backend.saves[1]).toEqual({ crossBorderVat: { vatUeRegistered: true } });
    await waitFor(() => expect(backend.commits).toBe(2));
    expect(ossRegistered()).toBe(true);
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

  it('locks editing until the settings are read when the answer to the save is lost', async () => {
    const { backend } = installBackend();
    const read = gate();
    await renderPanel();

    backend.saveAnswers = 'fail';
    backend.beforeRead = read.opened;
    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await waitFor(() => expect(backend.reads).toBe(2));
    expect(screen.getByLabelText(copy.ossRegistered)).not.toBeChecked();
    expectEditingLocked();

    read.open();
    await waitFor(() => expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled());
    expect(screen.getByLabelText(copy.ossRegistered)).toBeChecked();
  });

  it('locks editing until the settings are read when the connection and the answer to the save are lost', async () => {
    const { backend, ossRegistered } = installBackend();
    const answer = gate();
    const read = gate();
    await renderPanel();

    backend.saveAnswers = 'fail';
    backend.beforeAnswer = answer.opened;
    backend.beforeRead = read.opened;
    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await waitFor(() => expect(backend.commits).toBe(1));
    act(() => onlineManager.setOnline(false));
    answer.open();
    expect(await screen.findByText(en.billing.settingsReadWaitsForConnection)).toBeVisible();
    expect(backend.reads).toBe(1);
    expect(screen.getByLabelText(copy.ossRegistered)).not.toBeChecked();
    expectEditingLocked();

    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(backend.reads).toBe(2));
    await waitFor(() => expect(screen.queryByText(en.billing.settingsReadWaitsForConnection)).not.toBeInTheDocument());
    expectEditingLocked();

    backend.saveAnswers = 'answer';
    read.open();
    await waitFor(() => expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled());
    await userEvent.click(screen.getByLabelText(copy.vatUeRegistered));
    await waitFor(() => expect(backend.saves).toHaveLength(2));
    expect(backend.saves[1]).toEqual({ crossBorderVat: { vatUeRegistered: true } });
    await waitFor(() => expect(backend.commits).toBe(2));
    expect(ossRegistered()).toBe(true);
  });

  it('keeps the destination choice locked after reconnect until the slow counter finishes', async () => {
    const { backend } = installBackend();
    const answer = gate();
    const counter = gate();
    await renderPanel();
    backend.beforeAnswer = answer.opened;
    backend.beforeCounter = counter.opened;
    backend.destinationChoiceBindingEnds = '2999-01-01';
    await userEvent.click(screen.getByLabelText(copy.destinationTaxationChosen));
    await waitFor(() => expect(backend.commits).toBe(1));
    act(() => onlineManager.setOnline(false));
    answer.open();
    expect(await screen.findByText(en.billing.settingsReadWaitsForConnection)).toBeVisible();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(backend.reads).toBe(2));
    await waitFor(() => expect(screen.getByLabelText(copy.destinationTaxationChosen)).toBeChecked());
    await act(queuedRenders);
    expect(screen.getByLabelText(copy.destinationTaxationChosen)).toBeDisabled();
    counter.open();
    expect(await screen.findByText(copy.destinationChoiceBinding('2999-01-01'))).toBeVisible();
  });

  it('keeps the last counter visible during a routine background refetch', async () => {
    const { backend } = installBackend();
    const read = gate();
    const { queryClient } = await renderPanel();
    backend.beforeCounter = read.opened;
    act(() => { void queryClient.refetchQueries(actions.ossThresholdCounter); });
    await waitFor(() => expect(queryClient.isFetching(actions.ossThresholdCounter)).toBe(1));
    await act(queuedRenders);
    expect(screen.getByTestId('oss-threshold-counter')).toBeVisible();
    read.open();
  });

  it('does not lock invoice editing during a billing-portal save or its refresh through the shared hook', async () => {
    const { backend } = installBackend();
    const answer = gate();
    const read = gate();
    await renderPanel(<SaveBillingPortal />);
    backend.beforeAnswer = answer.opened;
    backend.beforeRead = read.opened;
    await userEvent.click(screen.getByRole('button', { name: 'Save billing portal' }));
    await waitFor(() => expect(backend.commits).toBe(1));
    await act(queuedRenders);
    expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled();
    answer.open();
    await waitFor(() => expect(backend.reads).toBe(2));
    await act(queuedRenders);
    expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled();
    expect(screen.getByTestId('oss-threshold-counter')).toBeVisible();
    read.open();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save billing portal' })).toBeEnabled());
  });

  it('leaves editing open when only a routine refresh waits for the connection', async () => {
    installBackend();
    const { queryClient } = await renderPanel();

    onlineManager.setOnline(false);
    await act(async () => {
      await queryClient.refetchQueries(actions.tenantSettings);
      await queuedRenders();
    });
    expect(queryClient.getQueryState(actions.tenantSettings.queryKey)).toMatchObject({ fetchStatus: 'paused' });
    expect(screen.queryByText(en.billing.settingsReadWaitsForConnection)).not.toBeInTheDocument();
    expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled();
  });

  it('keeps a newer value of another setting when an older save answers late', async () => {
    const { backend } = installBackend();
    const answer = gate();
    const read = gate();
    const { queryClient } = await renderPanel();
    const cachedSettings = () => queryClient.getQueryData<Awaited<ReturnType<typeof actions.tenantSettings.queryFn>>>(actions.tenantSettings.queryKey)?.settings;

    backend.beforeAnswer = answer.opened;
    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await waitFor(() => expect(backend.commits).toBe(1));
    backend.settings = { ...backend.settings, checkoutReturnOrigins: ['https://shop.example.com'] };
    await act(() => queryClient.invalidateQueries(actions.tenantSettingsInvalidates()));
    expect(cachedSettings()).toMatchObject({ checkoutReturnOrigins: ['https://shop.example.com'] });

    backend.beforeRead = read.opened;
    answer.open();
    await waitFor(() => expect(backend.reads).toBe(3));
    expect(cachedSettings()).toMatchObject({ checkoutReturnOrigins: ['https://shop.example.com'], crossBorderVat: { ossRegistered: true } });
    read.open();
    await waitFor(() => expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled());
  });

  it('keeps editing and advice away while a save started before the panel was reopened is running', async () => {
    const { backend } = installBackend();
    const commit = gate();
    const answer = gate();
    backend.beforeCommit = commit.opened;
    backend.beforeAnswer = answer.opened;
    const { queryClient } = await renderPanel();

    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await waitFor(() => expect(backend.saves).toHaveLength(1));
    await reopenPanel();
    expect(await screen.findByLabelText(copy.ossRegistered)).not.toBeChecked();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(queryClient.getQueryData(actions.ossThresholdCounter.queryKey)).toMatchObject({ ossRegistered: false });
    expectEditingLocked();

    commit.open();
    await waitFor(() => expect(backend.commits).toBe(1));
    expectEditingLocked();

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

  it.each([
    ['is answered', 'answer', false],
    ['loses its answer', 'fail', false],
    ['is answered after the read was already invalidated', 'answer', true],
    ['loses its answer after the read was already invalidated', 'fail', true],
  ] as const)('drops a first read older than a queued save that %s', async (_label, saveAnswers, invalidatedBeforeCommit) => {
    const { backend, ossRegistered } = installBackend();
    const commit = gate();
    const readBeforeCommit = gate();
    const readAfterSave = gate();
    const { queryClient } = await renderPanel();
    const settingsState = () => queryClient.getQueryState(actions.tenantSettings.queryKey);
    const counterState = () => queryClient.getQueryState(actions.ossThresholdCounter.queryKey);
    const reportQueryError = vi.fn();
    queryClient.getQueryCache().config.onError = reportQueryError;
    queryClient.setQueryDefaults(actions.ossThresholdCounter.queryKey, { gcTime: 300_000 });

    backend.beforeCommit = commit.opened;
    backend.saveAnswers = saveAnswers;
    act(() => onlineManager.setOnline(false));
    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await closePanel();
    await waitFor(() => expect(settingsState()).toBeUndefined());
    expect(backend.saves).toHaveLength(0);

    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(backend.saves).toHaveLength(1));
    backend.beforeRead = readBeforeCommit.opened;
    await reopenPanel();
    await waitFor(() => expect(backend.reads).toBe(2));
    if (invalidatedBeforeCommit) act(() => { void queryClient.invalidateQueries(actions.tenantSettingsInvalidates()); });
    expect(settingsState()).toMatchObject({ data: undefined, fetchStatus: 'fetching', isInvalidated: invalidatedBeforeCommit });
    expect(counterState()).toMatchObject({ isInvalidated: false });

    backend.beforeRead = readAfterSave.opened;
    commit.open();
    await waitFor(() => expect(counterState()).toMatchObject({ isInvalidated: true }));
    expect(ossRegistered()).toBe(true);
    readBeforeCommit.open();
    readAfterSave.open();

    await waitFor(() => expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled());
    backend.saveAnswers = 'answer';
    await userEvent.click(screen.getByLabelText(copy.vatUeRegistered));
    await waitFor(() => expect(backend.commits).toBe(2));
    expect(backend.saves).toEqual([{ crossBorderVat: { ossRegistered: true } }, { crossBorderVat: { vatUeRegistered: true } }]);
    expect(ossRegistered()).toBe(true);
    await waitFor(() => expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled());
    expect(screen.getByLabelText(copy.ossRegistered)).toBeChecked();
    expect(reportQueryError).not.toHaveBeenCalled();
    expect(queryClient.getQueryCache().findAll({ predicate: (query) => query.state.status === 'error' })).toHaveLength(0);
  });

  it('keeps the destination choice locked until the counter tells how long it binds', async () => {
    const { backend } = installBackend();
    const counterRead = gate();
    const { queryClient } = await renderPanel();
    const destinationChoice = () => screen.getByLabelText(copy.destinationTaxationChosen);

    backend.beforeCounter = counterRead.opened;
    backend.destinationChoiceBindingEnds = '2999-01-01';
    await userEvent.click(destinationChoice());
    await waitFor(() => expect(backend.reads).toBe(2));
    await waitFor(() => expect(queryClient.isFetching(actions.tenantSettings)).toBe(0));
    await act(queuedRenders);
    expect(destinationChoice()).toBeChecked();
    expect(queryClient.isFetching(actions.ossThresholdCounter)).toBe(1);
    expect(destinationChoice()).toBeDisabled();

    counterRead.open();
    expect(await screen.findByText(copy.destinationChoiceBinding('2999-01-01'))).toBeVisible();
    await waitFor(() => expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled());
    expect(destinationChoice()).toBeDisabled();
    await userEvent.click(screen.getByLabelText(copy.vatUeRegistered));
    await waitFor(() => expect(backend.saves).toHaveLength(2));
    expect(backend.saves[1]).toEqual({ crossBorderVat: { vatUeRegistered: true } });
  });

  it('never unlocks editing between dropping a running read and starting the next one', async () => {
    const { backend } = installBackend();
    const commit = gate();
    const readBeforeCommit = gate();
    const readAfterSave = gate();
    const { queryClient } = await renderPanel();

    backend.beforeCommit = commit.opened;
    backend.saveAnswers = 'fail';
    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await waitFor(() => expect(backend.saves).toHaveLength(1));
    backend.beforeRead = readBeforeCommit.opened;
    act(() => { void queryClient.invalidateQueries(actions.tenantSettingsInvalidates()); });
    await waitFor(() => expect(backend.reads).toBe(2));
    expectEditingLocked();

    const lockChanges: MutationRecord[] = [];
    const lockObserver = new MutationObserver((records) => { lockChanges.push(...records); });
    lockObserver.observe(screen.getByTestId('cross-border-vat-settings'), { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['disabled', 'aria-disabled'] });
    backend.beforeRead = readAfterSave.opened;
    commit.open();
    await waitFor(() => expect(backend.reads).toBe(3));
    readBeforeCommit.open();
    await act(queuedRenders);
    lockChanges.push(...lockObserver.takeRecords());
    lockObserver.disconnect();
    expect(lockChanges).toHaveLength(0);
    expectEditingLocked();

    readAfterSave.open();
    await waitFor(() => expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled());
    expect(screen.getByLabelText(copy.ossRegistered)).toBeChecked();
  });

  it('leaves a save of another panel waiting for the settings until they are read again', async () => {
    const { backend } = installBackend();
    const commit = gate();
    const readOfOtherPanel = gate();
    const readAfterSave = gate();
    await renderPanel(<CheckoutReturnSettingsCard canEdit />);
    const card = within(screen.getByTestId('checkout-return-settings'));
    const origins = () => card.getByRole('textbox');
    const saveOrigins = () => card.getByRole('button');

    backend.beforeCommit = commit.opened;
    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await waitFor(() => expect(backend.saves).toHaveLength(1));
    backend.beforeCommit = Promise.resolve();
    backend.beforeRead = readOfOtherPanel.opened;
    await userEvent.type(origins(), 'https://shop.example.com');
    await userEvent.click(saveOrigins());
    await waitFor(() => expect(backend.reads).toBe(2));

    backend.beforeRead = readAfterSave.opened;
    commit.open();
    await waitFor(() => expect(backend.reads).toBe(3));
    await act(queuedRenders);
    expect(origins()).toHaveValue('https://shop.example.com');
    expect(saveOrigins()).toBeDisabled();

    readAfterSave.open();
    await waitFor(() => expect(saveOrigins()).toBeEnabled());
    expect(origins()).toHaveValue('https://shop.example.com');
    expect(screen.getByLabelText(copy.ossRegistered)).toBeChecked();
  });

  it.each([
    ['before the save settles', false],
    ['while the settings are read after the save', true],
  ])('reads the settings again on opening when the panel was closed %s', async (_label, closedAfterSave) => {
    const { backend } = installBackend();
    const commit = gate();
    const droppedRead = gate();
    const readOnOpening = gate();
    const { queryClient } = await renderPanel();
    queryClient.setQueryDefaults(actions.tenantSettings.queryKey, { gcTime: 300_000, staleTime: 30_000 });

    backend.beforeCommit = commit.opened;
    backend.saveAnswers = 'fail';
    await userEvent.click(screen.getByLabelText(copy.ossRegistered));
    await waitFor(() => expect(backend.saves).toHaveLength(1));
    backend.beforeRead = droppedRead.opened;
    if (closedAfterSave) commit.open();
    else act(() => { void queryClient.invalidateQueries(actions.tenantSettingsInvalidates()); });
    await waitFor(() => expect(backend.reads).toBe(2));
    await closePanel();
    commit.open();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    droppedRead.open();
    expect(queryClient.getQueryState(actions.tenantSettings.queryKey)).toMatchObject({ fetchStatus: 'idle', isInvalidated: true });
    expect(backend.reads).toBe(2);

    backend.beforeRead = readOnOpening.opened;
    await reopenPanel();
    await waitFor(() => expect(backend.reads).toBe(3));
    expectEditingLocked();
    readOnOpening.open();
    await waitFor(() => expect(screen.getByLabelText(copy.vatUeRegistered)).toBeEnabled());
    expect(screen.getByLabelText(copy.ossRegistered)).toBeChecked();
  });
});
