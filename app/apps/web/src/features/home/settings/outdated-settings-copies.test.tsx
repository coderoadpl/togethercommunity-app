import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { settingsChangedSince, settingsStartedFromSchema, updateTenantSettingsInputSchema } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { ToastProvider } from '../../../components/ui/Toast.js';
import { en } from '../../../i18n/en.js';
import { LanguageProvider } from '../../../i18n/index.js';
import { pl } from '../../../i18n/pl.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { CheckoutAppearanceSettings } from '../integrations/CheckoutAppearanceSettings.js';
import { CheckoutReturnSettingsCard } from './CheckoutReturnSettingsCard.js';
import { ShippingSettingsPanel } from './ShippingSettingsPanel.js';

type WholeSettings = z.output<typeof settingsStartedFromSchema>;
type StoredSettings = WholeSettings & { inpostGeowidgetToken?: string | null };

interface PanelCase {
  name: string;
  panel: ReactElement;
  saveLabel: string;
  savedMessage: string;
  control: () => HTMLElement;
  controlIn: (copy: ReturnType<typeof within>) => HTMLElement;
  read: WholeSettings;
  readText: string;
  newer: WholeSettings;
  newerText: string;
  edited: WholeSettings;
  editedText: string;
}

const labels = en.common.changedElsewhere;
const outdatedCopy = { code: 'conflict', message: 'changed', details: { reason: 'outdated_copy' } };

afterEach(() => {
  onlineManager.setOnline(true);
  window.localStorage.removeItem('together-language');
});

const locker = {
  id: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true,
} as const;

const returnOrigins: PanelCase = {
  name: 'return origins',
  panel: <CheckoutReturnSettingsCard canEdit />,
  saveLabel: en.shipping.returnOriginsSave,
  savedMessage: en.common.saved,
  control: () => screen.getByRole('textbox', { name: en.shipping.returnOriginsLabel }),
  controlIn: (copy) => copy.getByRole('textbox'),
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
    savedMessage: en.common.savedSubject({ subject: en.shipping.settingsHeading }),
    control: () => screen.getByRole('textbox', { name: `${en.shipping.rateLabel} 1` }),
    controlIn: (copy) => copy.getByRole('textbox', { name: `${en.shipping.rateLabel} 1` }),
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
    savedMessage: en.billing.saved,
    control: () => screen.getByTestId('checkout-appearance-displayName'),
    controlIn: (copy) => copy.getByTestId('checkout-appearance-displayName'),
    read: { checkoutAppearance: { displayName: 'Studio' } },
    readText: 'Studio',
    newer: { checkoutAppearance: { displayName: 'Newer studio', buttonColor: '#123456' } },
    newerText: 'Newer studio',
    edited: { checkoutAppearance: { displayName: 'Edited studio' } },
    editedText: 'Edited studio',
  },
];

const settingsAnswer = (stored: StoredSettings) => ({
  name: 'Academy', socialLinks: [], billingPortalUrl: null, bunnyStreamLibraryId: null, bunnyStreamCdnHostname: null, ...stored,
});

const heldPromise = () => {
  let release: () => void = () => undefined;
  const promise = new Promise<undefined>((resolve) => { release = () => resolve(undefined); });
  return { promise, release };
};

const openPanel = (panel: ReactElement, initial: StoredSettings) => {
  let stored = initial;
  let readsFail = false;
  let refusal: object | null = null;
  let responseLost = false;
  let beforeStoring = Promise.resolve(undefined);
  let beforeAnswering = Promise.resolve(undefined);
  let startedSaves = 0;
  const requests: unknown[] = [];
  server.use(
    http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [] } })),
    http.get('/api/tenant/settings', () => readsFail
      ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'unavailable' } }, { status: 500 })
      : HttpResponse.json({ ok: true, data: { settings: settingsAnswer(stored) } })),
    http.post('/api/tenant/settings', async ({ request }) => {
      const body = await request.json();
      requests.push(body);
      await beforeStoring;
      if (refusal !== null) return HttpResponse.json({ ok: false, error: refusal }, { status: 409 });
      const { startedFrom, inpostGeowidgetToken, ...changes } = updateTenantSettingsInputSchema.parse(body);
      if (startedFrom !== undefined && settingsChangedSince(startedFrom, stored).length > 0) {
        return HttpResponse.json({ ok: false, error: outdatedCopy }, { status: 409 });
      }
      stored = { ...stored, ...settingsStartedFromSchema.parse(changes), ...(inpostGeowidgetToken === undefined ? {} : { inpostGeowidgetToken }) };
      const answer = HttpResponse.json({ ok: true, data: { settings: settingsAnswer(stored) } });
      await beforeAnswering;
      return responseLost ? HttpResponse.error() : answer;
    }),
  );
  const { queryClient, rerender } = renderWithProviders(<ToastProvider>{panel}</ToastProvider>);
  queryClient.setQueryDefaults(actions.tenantSettings.queryKey, { staleTime: 30_000, gcTime: Infinity });
  const showPanel = (visible: boolean) => rerender(<QueryClientProvider client={queryClient}><ToastProvider>{visible ? panel : null}</ToastProvider></QueryClientProvider>);
  queryClient.getMutationCache().subscribe((event) => { if (event.type === 'added') startedSaves += 1; });
  return {
    requests,
    close: () => showPanel(false),
    reopen: () => showPanel(true),
    readClosed: () => act(() => queryClient.fetchQuery({ ...actions.tenantSettings, staleTime: 0 })),
    startedSaves: () => startedSaves,
    storedValue: () => stored,
    changeElsewhere: (value: StoredSettings) => { stored = value; },
    failReads: () => { readsFail = true; },
    restoreReads: () => { readsFail = false; },
    refuseSaves: (error: object | null) => { refusal = error; },
    loseResponses: (lost: boolean) => { responseLost = lost; },
    holdStoring: () => {
      const held = heldPromise();
      beforeStoring = held.promise;
      return held.release;
    },
    holdAnswer: () => {
      const held = heldPromise();
      beforeAnswering = held.promise;
      return held.release;
    },
    refetch: () => act(() => queryClient.invalidateQueries(actions.tenantSettingsInvalidates())),
  };
};

const button = (name: string) => screen.queryByRole('button', { name }) ?? screen.getByRole('button', { name: en.common.saving });
const submitForm = (saveLabel: string) => {
  const form = button(saveLabel).closest('form');
  if (form === null) throw new Error('The save button is outside a form');
  fireEvent.submit(form);
};

const alertsIn = (copy: Pick<typeof screen, 'queryAllByRole'>) => copy.queryAllByRole('alert').map((alert) => alert.textContent ?? '').join(' ');

const expectOnlyUnreadNotice = (copy: Pick<typeof screen, 'queryAllByRole' | 'getByTestId' | 'queryByTestId'>, words: typeof labels, answer: string, editKept: boolean) => {
  expect(copy.getByTestId('stored-value-unread').textContent).toBe(`${answer}${editKept ? words.editKept : ''}${words.readAgain}`);
  expect(copy.queryByTestId('stored-value-changed')).not.toBeInTheDocument();
  [words.refusedChange, words.refused, words.refusedUnsaved].forEach((claim) => expect(alertsIn(copy)).not.toContain(claim));
};

const openTwoCopies = async (panel: ReactElement, initial: StoredSettings) => {
  const opened = openPanel(<><div data-testid="first-copy">{panel}</div><div data-testid="second-copy">{panel}</div></>, initial);
  const first = within(screen.getByTestId('first-copy'));
  const second = within(screen.getByTestId('second-copy'));
  await waitFor(() => screen.getAllByRole('textbox').forEach((field) => expect(field).toBeEnabled()));
  return { ...opened, first, second };
};

describe.each(panels)('$name saved from an outdated copy', ({ panel, saveLabel, savedMessage, control, controlIn, read, readText, newer, newerText, edited, editedText }) => {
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

  it.each([false, true])('makes no stored-value claim after an unchecked refusal, previously showing stored: %s', async (showStored) => {
    const opened = await openWithEdit();
    const answer = opened.holdStoring();
    opened.refuseSaves(outdatedCopy);
    opened.changeElsewhere(newer);
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(opened.requests).toHaveLength(1));
    await opened.refetch();
    await screen.findByTestId('stored-value-changed');
    if (showStored) {
      await userEvent.click(button(labels.showStored));
      expect(control()).toHaveValue(newerText);
    }
    opened.changeElsewhere(read);
    opened.failReads();
    answer();
    await screen.findByText(labels.refusedUnchecked);
    expect(screen.queryByTestId('stored-value-changed')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: labels.showStored })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: labels.useStored })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: labels.keepEdit })).not.toBeInTheDocument();
    expect(control()).toHaveValue(editedText);
    expect(screen.getByText(labels.editKept)).toBeInTheDocument();
    expect(button(labels.readAgain)).toBeEnabled();
    opened.restoreReads();
    await userEvent.click(button(labels.readAgain));
    await screen.findByText(labels.refusedUnsaved);
    expect(control()).toHaveValue(editedText);
    expect(screen.queryByTestId('stored-value-changed')).not.toBeInTheDocument();
  });

  it.each(['failed', 'paused'])('offers a new read after reopening an unchecked refusal with a %s read', async (outcome) => {
    const opened = await openWithEdit();
    const answer = opened.holdStoring();
    opened.refuseSaves(outdatedCopy);
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(opened.requests).toHaveLength(1));
    if (outcome === 'failed') opened.failReads();
    else act(() => onlineManager.setOnline(false));
    answer();
    await screen.findByText(labels.refusedUnchecked);
    opened.close();
    opened.reopen();
    expect(screen.getByText(labels.refusedUnchecked)).toBeInTheDocument();
    expect(screen.queryByText(labels.editKept)).not.toBeInTheDocument();
    expect(control()).toBeDisabled();
    expect(button(saveLabel)).toBeDisabled();
    expect(button(labels.readAgain)).toBeEnabled();
    expect(screen.queryByTestId('stored-value-changed')).not.toBeInTheDocument();
    opened.restoreReads();
    await userEvent.click(button(labels.readAgain));
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(control()).toBeEnabled());
    expect(control()).toHaveValue(readText);
    expect(screen.queryByText(labels.refusedUnchecked)).not.toBeInTheDocument();
  });

  it.each(['finished', 'failed', 'paused'])('keeps the edit and the refusal of a retry when a read returned that edit during it and the first read after it is %s', async (firstRead) => {
    const opened = await openWithEdit();
    opened.loseResponses(true);
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(opened.storedValue()).toEqual(edited));
    await waitFor(() => expect(button(saveLabel)).toBeEnabled());
    opened.loseResponses(false);
    const answer = opened.holdStoring();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(opened.requests).toHaveLength(2));
    await opened.refetch();
    expect(control()).toHaveValue(editedText);
    expect(screen.queryByTestId('stored-value-changed')).not.toBeInTheDocument();
    opened.changeElsewhere(newer);
    if (firstRead === 'failed') opened.failReads();
    if (firstRead === 'paused') act(() => onlineManager.setOnline(false));
    answer();
    if (firstRead !== 'finished') {
      await screen.findByText(labels.refusedUnchecked);
      expect(control()).toHaveValue(editedText);
      expect(control()).toBeDisabled();
      expect(screen.queryByTestId('stored-value-changed')).not.toBeInTheDocument();
      opened.restoreReads();
      if (firstRead === 'failed') await userEvent.click(button(labels.readAgain));
      else act(() => onlineManager.setOnline(true));
    }
    expect(await screen.findByText(labels.refused)).toBeInTheDocument();
    expect(control()).toHaveValue(editedText);
    await userEvent.click(button(labels.showStored));
    expect(control()).toHaveValue(newerText);
    await userEvent.click(button(labels.backToEdit));
    await userEvent.click(button(labels.keepEdit));
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(opened.requests.at(-1)).toEqual({ ...edited, startedFrom: newer }));
  });

  it('keeps the same edit of another copy when a late answer is followed by a failed read and a newer value', async () => {
    const opened = openPanel(<><div data-testid="first-copy">{panel}</div><div data-testid="second-copy">{panel}</div></>, read);
    const first = within(screen.getByTestId('first-copy'));
    const second = within(screen.getByTestId('second-copy'));
    await waitFor(() => expect(controlIn(second)).toHaveValue(readText));
    fireEvent.change(controlIn(first), { target: { value: editedText } });
    fireEvent.change(controlIn(second), { target: { value: editedText } });
    const answer = opened.holdAnswer();
    await userEvent.click(first.getByRole('button', { name: saveLabel }));
    await waitFor(() => expect(opened.storedValue()).toEqual(edited));
    opened.changeElsewhere(newer);
    await opened.refetch();
    await second.findByTestId('stored-value-changed');
    opened.failReads();
    answer();
    await second.findByTestId('stored-value-unread');
    expect(controlIn(second)).toHaveValue(editedText);
    expect(controlIn(second)).toBeDisabled();
    opened.restoreReads();
    await userEvent.click(second.getByRole('button', { name: labels.readAgain }));
    await waitFor(() => expect(controlIn(second)).toBeEnabled());
    expect(controlIn(first)).toHaveValue(newerText);
    expect(controlIn(second)).toHaveValue(editedText);
    expect(second.getByTestId('stored-value-changed')).toBeInTheDocument();
  });

  it('does not call a refused edit unsaved while another copy has stored the same value and no read followed', async () => {
    const opened = await openTwoCopies(panel, read);
    const { first, second } = opened;
    fireEvent.change(controlIn(first), { target: { value: editedText } });
    fireEvent.change(controlIn(second), { target: { value: editedText } });
    opened.changeElsewhere(newer);
    await userEvent.click(first.getByRole('button', { name: saveLabel }));
    await first.findByText(labels.refused);
    await userEvent.click(second.getByRole('button', { name: labels.keepEdit }));
    opened.failReads();
    await userEvent.click(second.getByRole('button', { name: saveLabel }));
    await second.findByRole('button', { name: labels.readAgain });
    expect(opened.storedValue()).toEqual(edited);
    expect(controlIn(first)).toHaveValue(editedText);
    expectOnlyUnreadNotice(first, labels, labels.savedUnread, true);
    opened.restoreReads();
    await userEvent.click(first.getByRole('button', { name: labels.readAgain }));
    await waitFor(() => expect(controlIn(first)).toBeEnabled());
    expect(controlIn(first)).toHaveValue(editedText);
    expect(first.queryAllByRole('alert')).toHaveLength(0);
  });

  it('locks a reopened panel before an older save answers', async () => {
    const opened = await openWithEdit();
    const answer = opened.holdAnswer();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(opened.storedValue()).toEqual(edited));
    opened.close();
    opened.reopen();
    expect(control()).toBeDisabled();
    expect(button(saveLabel)).toBeDisabled();
    submitForm(saveLabel);
    expect(opened.startedSaves()).toBe(1);
    opened.failReads();
    answer();
    await screen.findByTestId('stored-value-unread');
    expect(control()).toBeDisabled();
    opened.restoreReads();
    await userEvent.click(button(labels.readAgain));
    await waitFor(() => expect(control()).toBeEnabled());
    expect(control()).toHaveValue(editedText);
  });

  it('keeps a reopened panel locked instead of entering an edit matching the older answer', async () => {
    const opened = await openWithEdit();
    const answer = opened.holdAnswer();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(opened.storedValue()).toEqual(edited));
    opened.close();
    opened.changeElsewhere(newer);
    await opened.readClosed();
    opened.reopen();
    await waitFor(() => expect(control()).toHaveValue(newerText));
    expect(control()).toBeDisabled();
    expect(button(saveLabel)).toBeDisabled();
    opened.failReads();
    answer();
    await screen.findByTestId('stored-value-unread');
    expect(control()).toBeDisabled();
    opened.restoreReads();
    await opened.refetch();
    await waitFor(() => expect(control()).toBeEnabled());
    expect(control()).toHaveValue(newerText);
    fireEvent.change(control(), { target: { value: editedText } });
    expect(control()).toHaveValue(editedText);
    expect(opened.requests).toHaveLength(1);
  });

  it('prevents a newer save before an older answer after reopening', async () => {
    const opened = await openWithEdit();
    const answer = opened.holdAnswer();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(opened.storedValue()).toEqual(edited));
    opened.close();
    await opened.readClosed();
    opened.reopen();
    await waitFor(() => expect(control()).toHaveValue(editedText));
    expect(control()).toBeDisabled();
    expect(button(saveLabel)).toBeDisabled();
    submitForm(saveLabel);
    expect(opened.startedSaves()).toBe(1);
    opened.failReads();
    answer();
    await screen.findByTestId('stored-value-unread');
    expect(control()).toBeDisabled();
    opened.restoreReads();
    await opened.refetch();
    await waitFor(() => expect(control()).toBeEnabled());
    fireEvent.change(control(), { target: { value: newerText } });
    opened.holdAnswer()();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(opened.requests).toHaveLength(2));
    await waitFor(() => expect(control()).toHaveValue(newerText));
    await waitFor(() => expect(button(saveLabel)).toBeEnabled());
  });

  it('stays locked when reopened while unread after a paused read', async () => {
    const opened = await openWithEdit();
    const answer = opened.holdAnswer();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(opened.storedValue()).toEqual(edited));
    opened.changeElsewhere(newer);
    await opened.refetch();
    act(() => onlineManager.setOnline(false));
    answer();
    await screen.findByTestId('stored-value-unread');
    opened.close();
    opened.reopen();
    expect(control()).toHaveValue(editedText);
    expect(control()).toBeDisabled();
    expect(screen.getByTestId('stored-value-unread')).toBeInTheDocument();
  });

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
    const { startedSaves } = await refusedSave();
    await userEvent.click(button(labels.useStored));
    expect(control()).toHaveValue(newerText);
    expect(control()).toBeEnabled();
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
    submitForm(saveLabel);
    expect(startedSaves()).toBe(1);
  });

  it('sends nothing without an edit or after the edit is taken back', async () => {
    const { startedSaves } = await openWithEdit();
    fireEvent.change(control(), { target: { value: readText } });
    await userEvent.click(button(saveLabel));
    expect(startedSaves()).toBe(0);
  });

  it('sends nothing before the settings have loaded', async () => {
    const { startedSaves } = openPanel(panel, read);
    server.use(http.get('/api/tenant/settings', () => new Promise<never>(() => undefined)));
    expect(button(saveLabel)).toBeDisabled();
    submitForm(saveLabel);
    expect(startedSaves()).toBe(0);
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

  it('offers no way to settle the edit while a save is running', async () => {
    const { changeElsewhere, holdStoring, refetch, requests } = await openWithEdit();
    const release = holdStoring();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(requests).toHaveLength(1));
    changeElsewhere(newer);
    await refetch();
    expect(await screen.findByRole('button', { name: labels.useStored })).toBeDisabled();
    expect(button(labels.keepEdit)).toBeDisabled();
    expect(control()).toBeDisabled();

    release();
    await waitFor(() => expect(button(labels.keepEdit)).toBeEnabled());
    expect(button(labels.useStored)).toBeEnabled();
    expect(control()).toHaveValue(editedText);
  });

  it('shows no refusal when the refused edit is already stored', async () => {
    const { requests, storedValue, loseResponses, startedSaves } = await openWithEdit();
    loseResponses(true);
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(storedValue()).toEqual(edited));
    await waitFor(() => expect(button(saveLabel)).toBeEnabled());
    expect(control()).toHaveValue(editedText);

    loseResponses(false);
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(requests).toHaveLength(2));
    await waitFor(() => expect(button(saveLabel)).toBeEnabled());
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
    expect(screen.queryByTestId('stored-value-changed')).not.toBeInTheDocument();
    expect(control()).toHaveValue(editedText);
    submitForm(saveLabel);
    expect(startedSaves()).toBe(2);
  });

  it('names the save control after the save in progress', async () => {
    const opened = await openWithEdit();
    const answer = opened.holdStoring();
    await userEvent.click(screen.getByRole('button', { name: saveLabel }));
    expect(await screen.findByRole('button', { name: en.common.saving })).toBeDisabled();
    expect(screen.queryByRole('button', { name: saveLabel })).not.toBeInTheDocument();
    answer();
    expect(await screen.findByRole('button', { name: saveLabel })).toBeEnabled();
  });

  it('withdraws the refusal when the edit is taken back', async () => {
    await refusedSave();
    fireEvent.change(control(), { target: { value: readText } });
    expect(control()).toHaveValue(newerText);
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
  });

  it('shows the saved value when the settings cannot be read after the save', async () => {
    const { failReads, storedValue } = await openWithEdit();
    failReads();
    await userEvent.click(button(saveLabel));
    expect(await screen.findByText(labels.savedUnread)).toBeInTheDocument();
    expect(screen.queryByText(savedMessage)).not.toBeInTheDocument();
    expect(storedValue()).toEqual(edited);
    expect(control()).toHaveValue(editedText);
  });

  it('keeps a value that was read after the save was stored', async () => {
    const { changeElsewhere, holdAnswer, refetch, storedValue } = await openWithEdit();
    const release = holdAnswer();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(storedValue()).toEqual(edited));
    changeElsewhere(newer);
    await refetch();
    await screen.findByTestId('stored-value-changed');
    release();
    expect(await screen.findAllByText(savedMessage)).not.toHaveLength(0);
    expect(control()).toHaveValue(newerText);
  });

  it('does not bring a refusal back for an edit started after the refused one was taken back', async () => {
    const { startedSaves } = await refusedSave();
    fireEvent.change(control(), { target: { value: readText } });
    fireEvent.change(control(), { target: { value: editedText } });
    expect(control()).toHaveValue(editedText);
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
    expect(startedSaves()).toBe(1);
  });

  it('does not bring a refusal back for an edit started after a save with a lost response', async () => {
    const { requests, loseResponses } = await openWithEdit();
    loseResponses(true);
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(requests).toHaveLength(1));
    await waitFor(() => expect(button(saveLabel)).toBeEnabled());
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(requests).toHaveLength(2));
    await waitFor(() => expect(button(saveLabel)).toBeEnabled());
    fireEvent.change(control(), { target: { value: newerText } });
    expect(control()).toHaveValue(newerText);
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
  });

  it('shows the submitted value as unread when the settings were read during the save and not after it', async () => {
    const { changeElsewhere, failReads, holdAnswer, refetch, restoreReads, storedValue } = await openWithEdit();
    const release = holdAnswer();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(storedValue()).toEqual(edited));
    changeElsewhere(read);
    await refetch();
    failReads();
    release();
    expect(await screen.findByText(labels.savedUnread)).toBeInTheDocument();
    expect(control()).toHaveValue(editedText);
    expect(control()).toBeDisabled();
    expect(screen.queryByText(savedMessage)).not.toBeInTheDocument();

    restoreReads();
    await userEvent.click(button(labels.readAgain));
    await waitFor(() => expect(control()).toBeEnabled());
    expect(control()).toHaveValue(readText);
    expect(screen.queryByText(labels.savedUnread)).not.toBeInTheDocument();
  });

  it('does not show the old value as saved when it was read before the save was stored', async () => {
    const { failReads, holdStoring, refetch, requests, restoreReads, storedValue } = await openWithEdit();
    const release = holdStoring();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(requests).toHaveLength(1));
    await refetch();
    failReads();
    release();
    expect(await screen.findByText(labels.savedUnread)).toBeInTheDocument();
    expect(screen.queryByText(savedMessage)).not.toBeInTheDocument();
    expect(storedValue()).toEqual(edited);

    restoreReads();
    await userEvent.click(button(labels.readAgain));
    await waitFor(() => expect(control()).toHaveValue(editedText));
  });

  it('does not show the old value as saved when the connection is lost after a read during the save', async () => {
    const { holdStoring, refetch, requests } = await openWithEdit();
    const release = holdStoring();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(requests).toHaveLength(1));
    await refetch();
    act(() => onlineManager.setOnline(false));
    release();
    expect(await screen.findByText(labels.savedUnread)).toBeInTheDocument();
    expect(control()).toHaveValue(editedText);
    expect(control()).toBeDisabled();
    expect(screen.queryByText(savedMessage)).not.toBeInTheDocument();

    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(control()).toBeEnabled());
    expect(control()).toHaveValue(editedText);
    expect(screen.queryByText(labels.savedUnread)).not.toBeInTheDocument();
    expect(await screen.findAllByText(savedMessage)).not.toHaveLength(0);
  });

  it('says that the edit is not saved, without claiming a difference, when the stored value is back at the start', async () => {
    const { refetch, refuseSaves, requests, storedValue } = await openWithEdit();
    refuseSaves(outdatedCopy);
    await userEvent.click(button(saveLabel));
    expect(await screen.findByText(labels.refusedUnsaved)).toBeInTheDocument();
    await refetch();
    expect(screen.getByText(labels.refusedUnsaved)).toBeInTheDocument();
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
    expect(screen.queryByTestId('stored-value-changed')).not.toBeInTheDocument();
    expect(control()).toHaveValue(editedText);

    refuseSaves(null);
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(storedValue()).toEqual(edited));
    expect(requests).toHaveLength(2);
    await waitFor(() => expect(screen.queryByText(labels.refusedUnsaved)).not.toBeInTheDocument());
  });

  it('stops claiming a difference when a later read returns the starting value', async () => {
    const { changeElsewhere, refetch } = await refusedSave();
    changeElsewhere(read);
    await refetch();
    expect(await screen.findByText(labels.refusedUnsaved)).toBeInTheDocument();
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
    fireEvent.change(control(), { target: { value: readText } });
    fireEvent.change(control(), { target: { value: editedText } });
    expect(screen.queryByText(labels.refusedUnsaved)).not.toBeInTheDocument();
  });

  it('shows the ordinary message for a conflict that is not an outdated copy', async () => {
    const { refuseSaves } = await openWithEdit();
    refuseSaves({ code: 'conflict', message: 'The carrier connection changed' });
    await userEvent.click(button(saveLabel));
    expect(await screen.findByText(en.errors.messageConflict)).toBeInTheDocument();
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
    expect(control()).toHaveValue(editedText);
  });

  it('does not hide a new edit because the saved version was shown during the previous save', async () => {
    const { changeElsewhere, holdAnswer, refetch, storedValue } = await openWithEdit();
    const release = holdAnswer();
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(storedValue()).toEqual(edited));
    changeElsewhere(newer);
    await refetch();
    await userEvent.click(await screen.findByRole('button', { name: labels.showStored }));
    release();
    await waitFor(() => expect(control()).toBeEnabled());
    expect(control()).toHaveValue(newerText);

    fireEvent.change(control(), { target: { value: editedText } });
    changeElsewhere(read);
    await refetch();
    expect(await screen.findByText(labels.notice)).toBeInTheDocument();
    expect(control()).toHaveValue(editedText);
  });
});

describe('two panels on one page', () => {
  it('keeps the unread notice when the save of the other panel answers later', async () => {
    const opened = openPanel(<><CheckoutAppearanceSettings canEdit /><CheckoutReturnSettingsCard canEdit /></>, {
      checkoutAppearance: { displayName: 'Studio' },
      checkoutReturnOrigins: ['https://shop.example.test'],
    });
    const displayName = () => screen.getByTestId('checkout-appearance-displayName');
    const { control: origins, editedText, saveLabel } = returnOrigins;
    const originsCard = () => within(screen.getByTestId('checkout-return-settings'));
    await waitFor(() => expect(origins()).toHaveValue('https://shop.example.test'));

    const answerOrigins = opened.holdStoring();
    fireEvent.change(origins(), { target: { value: editedText } });
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(opened.requests).toHaveLength(1));
    await opened.refetch();
    const answerAppearance = opened.holdStoring();
    fireEvent.change(displayName(), { target: { value: 'Edited studio' } });
    await userEvent.click(button(en.billing.save));
    await waitFor(() => expect(opened.requests).toHaveLength(2));

    opened.failReads();
    answerOrigins();
    expect(await originsCard().findByText(labels.savedUnread)).toBeInTheDocument();
    answerAppearance();
    await waitFor(() => expect(opened.storedValue()).toMatchObject({ checkoutAppearance: { displayName: 'Edited studio' } }));
    await waitFor(() => expect(button(en.billing.save)).toBeInTheDocument());
    expect(originsCard().getByText(labels.savedUnread)).toBeInTheDocument();
    expect(screen.getAllByText(labels.savedUnread)).toHaveLength(2);
    expect(origins()).toHaveValue(editedText);
    expect(displayName()).toHaveValue('Edited studio');
    expect(screen.queryByText(en.common.saved)).not.toBeInTheDocument();

    opened.restoreReads();
    await userEvent.click(originsCard().getByRole('button', { name: labels.readAgain }));
    await waitFor(() => expect(screen.queryByText(labels.savedUnread)).not.toBeInTheDocument());
    expect(origins()).toHaveValue(editedText);
    expect(displayName()).toHaveValue('Edited studio');
  });
});

describe('two copies of checkout appearance', () => {
  it('does not keep the saved label of one copy beside an unread answer of the other', async () => {
    const opened = await openTwoCopies(<CheckoutAppearanceSettings canEdit />, { checkoutAppearance: { displayName: 'Studio' } });
    const { first, second } = opened;
    const nameIn = (copy: typeof first) => copy.getByTestId('checkout-appearance-displayName');
    fireEvent.change(nameIn(first), { target: { value: 'First studio' } });
    await userEvent.click(first.getByRole('button', { name: en.billing.save }));
    await first.findByTestId('checkout-appearance-saved');
    await waitFor(() => expect(nameIn(second)).toHaveValue('First studio'));
    fireEvent.change(nameIn(second), { target: { value: 'Second studio' } });
    const answer = opened.holdAnswer();
    await userEvent.click(second.getByRole('button', { name: en.billing.save }));
    await waitFor(() => expect(opened.storedValue()).toEqual({ checkoutAppearance: { displayName: 'Second studio' } }));
    opened.changeElsewhere({ checkoutAppearance: { displayName: 'Newer studio' } });
    await opened.refetch();
    opened.failReads();
    answer();
    await first.findByTestId('stored-value-unread');
    expect(first.queryByTestId('checkout-appearance-saved')).not.toBeInTheDocument();
    expect(second.queryByTestId('checkout-appearance-saved')).not.toBeInTheDocument();
    opened.restoreReads();
    await userEvent.click(first.getByRole('button', { name: labels.readAgain }));
    await waitFor(() => expect(nameIn(first)).toBeEnabled());
    expect(nameIn(first)).toHaveValue('Newer studio');
    expect(nameIn(second)).toHaveValue('Newer studio');
  });
});

describe('delivery options in another order', () => {
  const evening = { ...locker, id: 'evening', label: 'Evening locker' };
  const field = (name: string, row: number) => screen.getByRole('textbox', { name: `${name} ${row}` });
  const enter = (name: string, row: number, value: string) => fireEvent.change(field(name, row), { target: { value } });
  const openTwoOptions = async () => {
    const opened = openPanel(<ShippingSettingsPanel canEdit />, { shippingRates: [locker, evening] });
    await waitFor(() => expect(field(en.shipping.rateLabel, 2)).toHaveValue('Evening locker'));
    return opened;
  };

  it('sends an order the person entered', async () => {
    const { requests } = await openTwoOptions();
    enter(en.shipping.rateId, 1, 'evening');
    enter(en.shipping.rateLabel, 1, 'Evening locker');
    enter(en.shipping.rateId, 2, 'locker');
    enter(en.shipping.rateLabel, 2, 'Parcel locker');
    await userEvent.click(button(en.common.save));
    await waitFor(() => expect(requests).toEqual([{ shippingRates: [evening, locker], startedFrom: { shippingRates: [locker, evening] } }]));
  });

  it('does not overwrite an order saved in another session', async () => {
    const { changeElsewhere, storedValue } = await openTwoOptions();
    enter(en.shipping.rateLabel, 1, 'Edited locker');
    changeElsewhere({ shippingRates: [evening, locker] });
    await userEvent.click(button(en.common.save));
    expect(await screen.findByText(labels.refused)).toBeInTheDocument();
    expect(storedValue()).toEqual({ shippingRates: [evening, locker] });
  });
});

describe('the parcel map token next to delivery options', () => {
  const token = () => screen.getByRole('textbox', { name: en.shipping.geowidgetToken });
  const label = () => screen.getByRole('textbox', { name: `${en.shipping.rateLabel} 1` });
  const openWithToken = async () => {
    const opened = openPanel(<ShippingSettingsPanel canEdit />, { shippingRates: [locker], inpostGeowidgetToken: 'token-1' });
    await waitFor(() => expect(token()).toHaveValue('token-1'));
    return opened;
  };
  const storeNewerToken = async ({ changeElsewhere, refetch }: Awaited<ReturnType<typeof openWithToken>>) => {
    changeElsewhere({ shippingRates: [locker], inpostGeowidgetToken: 'token-2' });
    await refetch();
  };

  it('locks rates after reopening while only a token save is pending', async () => {
    const opened = await openWithToken();
    const answer = opened.holdAnswer();
    fireEvent.change(token(), { target: { value: 'token-3' } });
    await userEvent.click(button(en.common.save));
    await waitFor(() => expect(opened.requests).toEqual([{ inpostGeowidgetToken: 'token-3' }]));
    opened.close();
    opened.reopen();
    expect(label()).toBeDisabled();
    expect(token()).toBeDisabled();
    expect(button(en.common.save)).toBeDisabled();
    submitForm(en.common.save);
    expect(opened.startedSaves()).toBe(1);
    opened.failReads();
    answer();
    await screen.findByText(labels.savedUnread);
    expect(screen.queryByText(labels.editKept)).not.toBeInTheDocument();
    expect(label()).toHaveValue('Parcel locker');
    expect(label()).toBeDisabled();
  });

  it.each([
    { language: 'en', copy: en, refused: false }, { language: 'pl', copy: pl, refused: false },
    { language: 'en', copy: en, refused: true }, { language: 'pl', copy: pl, refused: true },
  ] as const)('describes an unread token-only answer without a field or an owner beside a rates edit in $language, refused: $refused', async ({ language, copy, refused }) => {
    window.localStorage.setItem('together-language', language);
    const opened = openPanel(<LanguageProvider><div data-testid="token-panel"><ShippingSettingsPanel canEdit /></div><div data-testid="rates-panel"><ShippingSettingsPanel canEdit /></div></LanguageProvider>, {
      shippingRates: [locker], inpostGeowidgetToken: 'token-1',
    });
    const tokenPanel = within(screen.getByTestId('token-panel'));
    const ratesPanel = within(screen.getByTestId('rates-panel'));
    const rateLabel = () => ratesPanel.getByRole('textbox', { name: `${copy.shipping.rateLabel} 1` });
    await waitFor(() => expect(rateLabel()).toHaveValue('Parcel locker'));
    fireEvent.change(rateLabel(), { target: { value: 'Edited locker' } });
    if (refused) {
      opened.changeElsewhere({ shippingRates: [{ ...locker, label: 'Newer locker' }], inpostGeowidgetToken: 'token-1' });
      await userEvent.click(ratesPanel.getByRole('button', { name: copy.common.save }));
      await ratesPanel.findByText(copy.common.changedElsewhere.refused);
    }
    fireEvent.change(tokenPanel.getByRole('textbox', { name: new RegExp(copy.shipping.geowidgetToken) }), { target: { value: 'token-3' } });
    opened.failReads();
    await userEvent.click(tokenPanel.getByRole('button', { name: copy.common.save }));
    expect(await tokenPanel.findByText(copy.common.changedElsewhere.savedUnread)).toBeInTheDocument();
    expectOnlyUnreadNotice(tokenPanel, copy.common.changedElsewhere, copy.common.changedElsewhere.savedUnread, false);
    expectOnlyUnreadNotice(ratesPanel, copy.common.changedElsewhere, copy.common.changedElsewhere.savedUnread, true);
    expect(rateLabel()).toHaveValue('Edited locker');
    expect(opened.requests).toHaveLength(refused ? 2 : 1);
    expect(opened.requests.at(-1)).toEqual({ inpostGeowidgetToken: 'token-3' });
    opened.restoreReads();
    await userEvent.click(ratesPanel.getByRole('button', { name: copy.common.changedElsewhere.readAgain }));
    await waitFor(() => expect(rateLabel()).toBeEnabled());
    expect(alertsIn(tokenPanel)).toBe('');
    expect(rateLabel()).toHaveValue('Edited locker');
    expect(alertsIn(ratesPanel).includes(`${copy.common.changedElsewhere.refusedChange}: ${copy.shipping.settingsHeading}${copy.common.changedElsewhere.refused}`)).toBe(refused);
    expect(alertsIn(ratesPanel)).not.toContain(copy.shipping.geowidgetToken);
  });

  it.each([{ language: 'en', copy: en }, { language: 'pl', copy: pl }] as const)('does not present the save of another copy as the refused change here in $language', async ({ language, copy }) => {
    window.localStorage.setItem('together-language', language);
    const opened = openPanel(<LanguageProvider><div data-testid="first-copy"><ShippingSettingsPanel canEdit /></div><div data-testid="second-copy"><ShippingSettingsPanel canEdit /></div></LanguageProvider>, { shippingRates: [locker] });
    const first = within(screen.getByTestId('first-copy'));
    const second = within(screen.getByTestId('second-copy'));
    const rateLabel = (panel: typeof first) => panel.getByRole('textbox', { name: `${copy.shipping.rateLabel} 1` });
    await waitFor(() => expect(rateLabel(second)).toHaveValue('Parcel locker'));
    fireEvent.change(rateLabel(second), { target: { value: 'Edited locker' } });
    opened.changeElsewhere({ shippingRates: [{ ...locker, label: 'Newer locker' }] });
    await userEvent.click(second.getByRole('button', { name: copy.common.save }));
    await second.findByText(copy.common.changedElsewhere.refused);
    fireEvent.change(rateLabel(first), { target: { value: 'Accepted locker' } });
    opened.failReads();
    await userEvent.click(first.getByRole('button', { name: copy.common.save }));
    expect(await first.findByText(copy.common.changedElsewhere.savedUnread)).toBeInTheDocument();
    expectOnlyUnreadNotice(second, copy.common.changedElsewhere, copy.common.changedElsewhere.savedUnread, true);
    expect(rateLabel(second)).toHaveValue('Edited locker');
    opened.restoreReads();
    await userEvent.click(second.getByRole('button', { name: copy.common.changedElsewhere.readAgain }));
    expect(await second.findByText(copy.common.changedElsewhere.refused)).toBeInTheDocument();
    expect(alertsIn(second)).toContain(`${copy.common.changedElsewhere.refusedChange}: ${copy.shipping.settingsHeading}`);
    expect(rateLabel(second)).toHaveValue('Edited locker');
  });

  it.each([{ language: 'en', copy: en }, { language: 'pl', copy: pl }] as const)('names what was saved while other delivery options are still refused in $language', async ({ language, copy }) => {
    window.localStorage.setItem('together-language', language);
    const opened = openPanel(<LanguageProvider><div data-testid="first-copy"><ShippingSettingsPanel canEdit /></div><div data-testid="second-copy"><ShippingSettingsPanel canEdit /></div></LanguageProvider>, { shippingRates: [locker], inpostGeowidgetToken: 'token-1' });
    const first = within(screen.getByTestId('first-copy'));
    const second = within(screen.getByTestId('second-copy'));
    const rateLabel = (panel: typeof first) => panel.getByRole('textbox', { name: `${copy.shipping.rateLabel} 1` });
    await waitFor(() => expect(rateLabel(second)).toHaveValue('Parcel locker'));
    fireEvent.change(rateLabel(second), { target: { value: 'Edited locker' } });
    opened.changeElsewhere({ shippingRates: [{ ...locker, label: 'Newer locker' }], inpostGeowidgetToken: 'token-1' });
    await userEvent.click(second.getByRole('button', { name: copy.common.save }));
    await second.findByText(copy.common.changedElsewhere.refused);
    fireEvent.change(first.getByRole('textbox', { name: new RegExp(copy.shipping.geowidgetToken) }), { target: { value: 'token-3' } });
    await userEvent.click(first.getByRole('button', { name: copy.common.save }));
    await waitFor(() => expect(screen.getAllByTestId(/^toast-success-/)).toHaveLength(1));
    expect(screen.getByTestId(/^toast-success-/)).toHaveTextContent(copy.shipping.geowidgetToken);
    expect(screen.getByTestId(/^toast-success-/)).not.toHaveTextContent(copy.shipping.settingsHeading);
    expect(second.getByText(copy.common.changedElsewhere.refused)).toBeInTheDocument();
    await userEvent.click(second.getByRole('button', { name: copy.common.changedElsewhere.keepEdit }));
    await userEvent.click(second.getByRole('button', { name: copy.common.save }));
    expect(await screen.findByTestId('toast-success-2')).toHaveTextContent(copy.common.savedSubject({ subject: copy.shipping.settingsHeading }));
  });

  it.each(['failed', 'paused'])('makes no unsaved claim when refused, then the read is %s', async (readOutcome) => {
    const opened = await openWithToken();
    fireEvent.change(token(), { target: { value: 'token-3' } });
    fireEvent.change(screen.getByRole('textbox', { name: `${en.shipping.rateLabel} 1` }), { target: { value: 'Edited locker' } });
    opened.loseResponses(true);
    await userEvent.click(button(en.common.save));
    await waitFor(() => expect(opened.storedValue()).toMatchObject({ inpostGeowidgetToken: 'token-3' }));
    await waitFor(() => expect(button(en.common.save)).toBeEnabled());
    opened.loseResponses(false);
    if (readOutcome === 'failed') opened.failReads();
    const release = opened.holdStoring();
    await userEvent.click(button(en.common.save));
    await waitFor(() => expect(opened.requests).toHaveLength(2));
    if (readOutcome === 'paused') act(() => onlineManager.setOnline(false));
    release();
    expect(await screen.findByText('A save was refused, and the settings have not been read since. Read the settings again.')).toBeInTheDocument();
    expect(screen.queryByText(labels.refusedUnsaved)).not.toBeInTheDocument();
    expect(button(labels.readAgain)).toBeEnabled();
  });

  it.each(['token-1', ' token-1 '])('does not name the token as refused when it was left as %j and only the rates were sent', async (unsentToken) => {
    const opened = await openWithToken();
    fireEvent.change(token(), { target: { value: 'token-3' } });
    fireEvent.change(token(), { target: { value: unsentToken } });
    fireEvent.change(label(), { target: { value: 'Edited locker' } });
    opened.changeElsewhere({ shippingRates: [{ ...locker, label: 'Newer locker' }], inpostGeowidgetToken: 'token-1' });
    opened.failReads();
    await userEvent.click(button(en.common.save));
    await screen.findByRole('button', { name: labels.readAgain });
    expect(opened.requests).toEqual([{ shippingRates: [{ ...locker, label: 'Edited locker' }], startedFrom: { shippingRates: [locker] } }]);
    expect(alertsIn(screen)).not.toContain(en.shipping.geowidgetToken);
    expectOnlyUnreadNotice(screen, labels, labels.refusedUnchecked, true);
    opened.restoreReads();
    await userEvent.click(button(labels.readAgain));
    await screen.findByText(labels.refused);
    expect(alertsIn(screen)).toContain(`${labels.refusedChange}: ${en.shipping.settingsHeading}`);
    expect(alertsIn(screen)).not.toContain(en.shipping.geowidgetToken);
    expect(label()).toHaveValue('Edited locker');
  });

  it('names a refused token and the refused rates of another copy separately, and only after a read', async () => {
    const opened = await openTwoCopies(<ShippingSettingsPanel canEdit />, { shippingRates: [locker], inpostGeowidgetToken: 'token-1' });
    const { first, second } = opened;
    const rateLabel = { name: `${en.shipping.rateLabel} 1` };
    fireEvent.change(first.getByRole('textbox', { name: new RegExp(en.shipping.geowidgetToken) }), { target: { value: 'token-3' } });
    fireEvent.change(first.getByRole('textbox', rateLabel), { target: { value: 'Edited locker' } });
    opened.changeElsewhere({ shippingRates: [{ ...locker, label: 'Newer locker' }], inpostGeowidgetToken: 'token-1' });
    await userEvent.click(first.getByRole('button', { name: en.common.save }));
    await first.findByText(labels.refused);
    await userEvent.click(first.getByRole('button', { name: labels.useStored }));
    fireEvent.change(second.getByRole('textbox', rateLabel), { target: { value: 'Other locker' } });
    opened.changeElsewhere({ shippingRates: [{ ...locker, label: 'Latest locker' }], inpostGeowidgetToken: 'token-1' });
    opened.failReads();
    await userEvent.click(second.getByRole('button', { name: en.common.save }));
    await first.findByRole('button', { name: labels.readAgain });
    expectOnlyUnreadNotice(first, labels, labels.refusedUnchecked, true);
    expectOnlyUnreadNotice(second, labels, labels.refusedUnchecked, true);
    opened.restoreReads();
    await userEvent.click(first.getByRole('button', { name: labels.readAgain }));
    await second.findByText(labels.refused);
    expect(alertsIn(first)).toContain(`${labels.refusedChange}: ${en.shipping.geowidgetToken}`);
    expect(alertsIn(first)).not.toContain(en.shipping.settingsHeading);
    expect(alertsIn(second)).toContain(`${labels.refusedChange}: ${en.shipping.settingsHeading}`);
    expect(alertsIn(second)).not.toContain(en.shipping.geowidgetToken);
  });

  it('follows a newer token after the edit was taken back and does not send the earlier one', async () => {
    const opened = await openWithToken();
    fireEvent.change(token(), { target: { value: 'token-1x' } });
    fireEvent.change(token(), { target: { value: 'token-1' } });
    await storeNewerToken(opened);
    await waitFor(() => expect(token()).toHaveValue('token-2'));

    fireEvent.change(label(), { target: { value: 'Edited locker' } });
    await userEvent.click(button(en.common.save));
    await waitFor(() => expect(opened.requests).toEqual([{ shippingRates: [{ ...locker, label: 'Edited locker' }], startedFrom: { shippingRates: [locker] } }]));
    expect(opened.storedValue()).toMatchObject({ inpostGeowidgetToken: 'token-2' });
  });

  it('claims no difference of the delivery options because the token is still edited', async () => {
    const { changeElsewhere } = await openWithToken();
    fireEvent.change(token(), { target: { value: 'token-3' } });
    fireEvent.change(label(), { target: { value: 'Edited locker' } });
    changeElsewhere({ shippingRates: [{ ...locker, label: 'Newer locker' }], inpostGeowidgetToken: 'token-1' });
    await userEvent.click(button(en.common.save));
    expect(await screen.findByText(labels.refused)).toBeInTheDocument();

    fireEvent.change(label(), { target: { value: 'Parcel locker' } });
    expect(label()).toHaveValue('Newer locker');
    expect(token()).toHaveValue('token-3');
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
    expect(screen.getByText(labels.refusedUnsaved)).toBeInTheDocument();
  });

  it('says that the token is not saved when the refused delivery options are already stored', async () => {
    const { changeElsewhere, requests, storedValue } = await openWithToken();
    const editedRates = [{ ...locker, label: 'Edited locker' }];
    fireEvent.change(token(), { target: { value: 'token-3' } });
    fireEvent.change(label(), { target: { value: 'Edited locker' } });
    changeElsewhere({ shippingRates: editedRates, inpostGeowidgetToken: 'token-1' });
    await userEvent.click(button(en.common.save));
    expect(await screen.findByText(labels.refusedUnsaved)).toBeInTheDocument();
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
    expect(label()).toHaveValue('Edited locker');
    expect(token()).toHaveValue('token-3');

    await userEvent.click(button(en.common.save));
    await waitFor(() => expect(storedValue()).toEqual({ shippingRates: editedRates, inpostGeowidgetToken: 'token-3' }));
    expect(requests[1]).toEqual({ inpostGeowidgetToken: 'token-3' });
    await waitFor(() => expect(screen.queryByText(labels.refusedUnsaved)).not.toBeInTheDocument());
  });

  it('ends the refusal with the last unsaved edit and does not bring it back for a new one', async () => {
    const { changeElsewhere } = await openWithToken();
    fireEvent.change(token(), { target: { value: 'token-3' } });
    fireEvent.change(label(), { target: { value: 'Edited locker' } });
    changeElsewhere({ shippingRates: [{ ...locker, label: 'Edited locker' }], inpostGeowidgetToken: 'token-1' });
    await userEvent.click(button(en.common.save));
    expect(await screen.findByText(labels.refusedUnsaved)).toBeInTheDocument();
    fireEvent.change(token(), { target: { value: 'token-1' } });
    expect(screen.queryByText(labels.refusedUnsaved)).not.toBeInTheDocument();
    fireEvent.change(label(), { target: { value: 'Another locker' } });
    fireEvent.change(token(), { target: { value: 'token-4' } });
    expect(screen.queryByText(labels.refusedUnsaved)).not.toBeInTheDocument();
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
  });

  it('keeps saying that the token is not saved after the delivery options were settled', async () => {
    const { changeElsewhere } = await openWithToken();
    fireEvent.change(token(), { target: { value: 'token-3' } });
    fireEvent.change(label(), { target: { value: 'Edited locker' } });
    changeElsewhere({ shippingRates: [{ ...locker, label: 'Newer locker' }], inpostGeowidgetToken: 'token-1' });
    await userEvent.click(button(en.common.save));
    expect(await screen.findByText(labels.refused)).toBeInTheDocument();
    await userEvent.click(button(labels.useStored));
    expect(label()).toHaveValue('Newer locker');
    expect(screen.getByText(labels.refusedUnsaved)).toBeInTheDocument();
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
  });

  it('keeps and sends a real edit when a newer token arrives', async () => {
    const opened = await openWithToken();
    fireEvent.change(token(), { target: { value: 'token-3' } });
    await storeNewerToken(opened);
    expect(token()).toHaveValue('token-3');
    await userEvent.click(button(en.common.save));
    await waitFor(() => expect(opened.requests).toEqual([{ inpostGeowidgetToken: 'token-3' }]));
    await waitFor(() => expect(token()).toBeEnabled());
    expect(token()).toHaveValue('token-3');
  });
});

describe('return origins typed or stored in another form', () => {
  const { panel, saveLabel, control } = returnOrigins;

  it('keeps the typed text and sends nothing when only the formatting differs', async () => {
    const { startedSaves } = openPanel(panel, { checkoutReturnOrigins: ['https://shop.example.test'] });
    await waitFor(() => expect(control()).toHaveValue('https://shop.example.test'));
    fireEvent.change(control(), { target: { value: 'https://Shop.Example.Test/\n' } });
    expect(control()).toHaveValue('https://Shop.Example.Test/\n');
    await userEvent.click(button(saveLabel));
    expect(startedSaves()).toBe(0);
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

  it('keeps a reordered list as typed and sends nothing', async () => {
    const { startedSaves } = openPanel(panel, { checkoutReturnOrigins: ['https://a.example.test', 'https://b.example.test'] });
    await waitFor(() => expect(control()).toHaveValue('https://a.example.test\nhttps://b.example.test'));
    fireEvent.change(control(), { target: { value: 'https://B.example.test\nhttps://a.example.test' } });
    await userEvent.click(button(saveLabel));
    expect(startedSaves()).toBe(0);
    expect(control()).toHaveValue('https://B.example.test\nhttps://a.example.test');
  });

  it('withdraws the refusal when the same origins are stored in another order', async () => {
    const { changeElsewhere } = openPanel(panel, { checkoutReturnOrigins: ['https://a.example.test'] });
    await waitFor(() => expect(control()).toHaveValue('https://a.example.test'));
    fireEvent.change(control(), { target: { value: 'https://a.example.test\nhttps://b.example.test' } });
    changeElsewhere({ checkoutReturnOrigins: ['https://b.example.test', 'https://a.example.test'] });
    await userEvent.click(button(saveLabel));
    await waitFor(() => expect(button(saveLabel)).toBeEnabled());
    expect(screen.queryByText(labels.refused)).not.toBeInTheDocument();
    expect(screen.queryByTestId('stored-value-changed')).not.toBeInTheDocument();
    expect(control()).toHaveValue('https://a.example.test\nhttps://b.example.test');
  });
});
