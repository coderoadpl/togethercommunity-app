import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { settingsChangedSince, settingsStartedFromSchema, updateTenantSettingsInputSchema } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { ToastProvider } from '../../../components/ui/Toast.js';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { CheckoutAppearanceSettings } from '../integrations/CheckoutAppearanceSettings.js';
import { CheckoutReturnSettingsCard } from './CheckoutReturnSettingsCard.js';
import { ShippingSettingsPanel } from './ShippingSettingsPanel.js';

type WholeSettings = z.output<typeof settingsStartedFromSchema>;

interface PanelCase {
  name: string;
  panel: ReactElement;
  saveLabel: string;
  control: () => HTMLElement;
  read: WholeSettings;
  readText: string;
  newer: WholeSettings;
  newerText: string;
  edited: WholeSettings;
  editedText: string;
}

const labels = en.common.changedElsewhere;
const locker = {
  id: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true,
} as const;

const returnOrigins: PanelCase = {
  name: 'return origins',
  panel: <CheckoutReturnSettingsCard canEdit />,
  saveLabel: en.shipping.returnOriginsSave,
  control: () => screen.getByRole('textbox', { name: en.shipping.returnOriginsLabel }),
  read: { checkoutReturnOrigins: ['https://shop.example.test'] },
  readText: 'https://shop.example.test',
  newer: { checkoutReturnOrigins: ['https://new.example.test'] },
  newerText: 'https://new.example.test',
  edited: { checkoutReturnOrigins: ['https://shop.example.test', 'https://extra.example.test'] },
  editedText: 'https://shop.example.test\nhttps://extra.example.test',
};

const panels: PanelCase[] = [
  returnOrigins,
  {
    name: 'delivery options',
    panel: <ShippingSettingsPanel canEdit />,
    saveLabel: en.common.save,
    control: () => screen.getByRole('textbox', { name: `${en.shipping.rateLabel} 1` }),
    read: { shippingRates: [locker] },
    readText: 'Parcel locker',
    newer: { shippingRates: [{ ...locker, label: 'Newer locker', amountCents: 1799 }] },
    newerText: 'Newer locker',
    edited: { shippingRates: [{ ...locker, label: 'Edited locker' }] },
    editedText: 'Edited locker',
  },
  {
    name: 'checkout appearance',
    panel: <CheckoutAppearanceSettings canEdit />,
    saveLabel: en.billing.save,
    control: () => screen.getByTestId('checkout-appearance-displayName'),
    read: { checkoutAppearance: { displayName: 'Studio' } },
    readText: 'Studio',
    newer: { checkoutAppearance: { displayName: 'Newer studio', buttonColor: '#123456' } },
    newerText: 'Newer studio',
    edited: { checkoutAppearance: { displayName: 'Edited studio' } },
    editedText: 'Edited studio',
  },
];

const settingsAnswer = (stored: WholeSettings) => ({
  name: 'Academy', socialLinks: [], billingPortalUrl: null, bunnyStreamLibraryId: null, bunnyStreamCdnHostname: null, ...stored,
});

const openPanel = (panel: ReactElement, initial: WholeSettings) => {
  let stored = initial;
  const requests: unknown[] = [];
  server.use(
    http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [] } })),
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings: settingsAnswer(stored) } })),
    http.post('/api/tenant/settings', async ({ request }) => {
      const body = await request.json();
      requests.push(body);
      const { startedFrom, ...changes } = updateTenantSettingsInputSchema.parse(body);
      if (startedFrom !== undefined && settingsChangedSince(startedFrom, stored).length > 0) {
        return HttpResponse.json({ ok: false, error: { code: 'conflict', message: 'changed' } }, { status: 409 });
      }
      stored = { ...stored, ...settingsStartedFromSchema.parse(changes) };
      return HttpResponse.json({ ok: true, data: { settings: settingsAnswer(stored) } });
    }),
  );
  const { queryClient } = renderWithProviders(<ToastProvider>{panel}</ToastProvider>);
  return {
    requests,
    storedValue: () => stored,
    changeElsewhere: (value: WholeSettings) => { stored = value; },
    refetch: () => queryClient.invalidateQueries(actions.tenantSettingsInvalidates()),
  };
};

const button = (name: string) => screen.getByRole('button', { name });
const submitForm = (saveLabel: string) => {
  const form = button(saveLabel).closest('form');
  if (form === null) throw new Error('The save button is outside a form');
  fireEvent.submit(form);
};
const pendingRequestsSettled = () => new Promise((resolve) => setTimeout(resolve, 50));

describe.each(panels)('$name saved from an outdated copy', ({ panel, saveLabel, control, read, readText, newer, newerText, edited, editedText }) => {
  const openWithEdit = async () => {
    const opened = openPanel(panel, read);
    await waitFor(() => expect(control()).toHaveValue(readText));
    fireEvent.change(control(), { target: { value: editedText } });
    return opened;
  };
  const refusedSave = async () => {
    const opened = await openWithEdit();
    opened.changeElsewhere(newer);
    await userEvent.click(button(saveLabel));
    expect(await screen.findByText(labels.refused)).toBeInTheDocument();
    await screen.findByTestId('stored-value-changed');
    return opened;
  };

  it('is refused visibly, keeps the edit and continues from the newer value', async () => {
    const { requests, storedValue } = await refusedSave();
    expect(requests).toEqual([{ ...edited, startedFrom: read }]);
    expect(storedValue()).toEqual(newer);
    expect(control()).toHaveValue(editedText);
    expect(button(saveLabel)).toBeDisabled();
    submitForm(saveLabel);

    await userEvent.click(button(labels.showStored));
    expect(control()).toHaveValue(newerText);
    expect(control()).toBeDisabled();
    await userEvent.click(button(labels.backToEdit));
    expect(control()).toHaveValue(editedText);

    await userEvent.click(button(labels.keepEdit));
    expect(screen.queryByTestId('stored-value-changed')).not.toBeInTheDocument();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(requests).toEqual([{ ...edited, startedFrom: read }, { ...edited, startedFrom: newer }]));
    await waitFor(() => expect(storedValue()).toEqual(edited));
  });

  it('lets the person discard the edit for the newer value', async () => {
    const { requests } = await refusedSave();
    await userEvent.click(button(labels.useStored));
    expect(control()).toHaveValue(newerText);
    expect(control()).toBeEnabled();
    submitForm(saveLabel);
    await pendingRequestsSettled();
    expect(requests).toHaveLength(1);
  });

  it('sends nothing without an edit or after the edit is taken back', async () => {
    const { requests } = await openWithEdit();
    fireEvent.change(control(), { target: { value: readText } });
    await userEvent.click(button(saveLabel));
    await pendingRequestsSettled();
    expect(requests).toEqual([]);
  });

  it('sends nothing before the settings have loaded', async () => {
    const { requests } = openPanel(panel, read);
    server.use(http.get('/api/tenant/settings', () => new Promise<never>(() => undefined)));
    expect(button(saveLabel)).toBeDisabled();
    submitForm(saveLabel);
    await pendingRequestsSettled();
    expect(requests).toEqual([]);
  });

  it('follows the stored value while untouched and again after a save', async () => {
    const { requests, changeElsewhere, refetch } = openPanel(panel, newer);
    await waitFor(() => expect(control()).toHaveValue(newerText));
    changeElsewhere(read);
    await refetch();
    await waitFor(() => expect(control()).toHaveValue(readText));

    fireEvent.change(control(), { target: { value: editedText } });
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(requests).toEqual([{ ...edited, startedFrom: read }]));
    await waitFor(() => expect(button(saveLabel)).toBeEnabled());
    changeElsewhere(newer);
    await refetch();
    await waitFor(() => expect(control()).toHaveValue(newerText));
    expect(screen.queryByTestId('stored-value-changed')).not.toBeInTheDocument();
  });

  it('keeps an open edit when a newer value arrives before the save', async () => {
    const { requests, changeElsewhere, refetch } = await openWithEdit();
    changeElsewhere(newer);
    await refetch();
    expect(await screen.findByText(labels.notice)).toBeInTheDocument();
    expect(control()).toHaveValue(editedText);
    expect(button(saveLabel)).toBeDisabled();
    expect(requests).toEqual([]);
  });
});

describe('return origins typed or stored in another form', () => {
  const { panel, saveLabel, control } = returnOrigins;

  it('keeps the typed text and sends nothing when only the formatting differs', async () => {
    const { requests } = openPanel(panel, { checkoutReturnOrigins: ['https://shop.example.test'] });
    await waitFor(() => expect(control()).toHaveValue('https://shop.example.test'));
    fireEvent.change(control(), { target: { value: 'https://Shop.Example.Test/\n' } });
    expect(control()).toHaveValue('https://Shop.Example.Test/\n');
    await userEvent.click(button(saveLabel));
    await pendingRequestsSettled();
    expect(requests).toEqual([]);
  });

  it('does not refuse an edit when the stored list was only reordered', async () => {
    const { requests, changeElsewhere, storedValue } = openPanel(panel, { checkoutReturnOrigins: ['https://a.example.test', 'https://b.example.test'] });
    await waitFor(() => expect(control()).toHaveValue('https://a.example.test\nhttps://b.example.test'));
    fireEvent.change(control(), { target: { value: 'https://a.example.test' } });
    changeElsewhere({ checkoutReturnOrigins: ['https://b.example.test', 'https://a.example.test'] });
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(storedValue()).toEqual({ checkoutReturnOrigins: ['https://a.example.test'] }));
    expect(requests).toHaveLength(1);
  });
});
