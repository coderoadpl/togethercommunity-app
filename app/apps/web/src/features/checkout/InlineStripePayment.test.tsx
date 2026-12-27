import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

import { createThemeForMode } from '../../theme.js';
import { renderWithProviders } from '../../test/render.js';
import { InlineStripePayment, stripeAppearance } from './InlineStripePayment.js';
import type { InlineConfirmLock } from './use-inline-checkout-attempt.js';

type StripeBoundary = {
  availablePaymentMethods: Record<string, boolean>;
  providerOptions: unknown[];
  elementsError: { message: string } | null;
};

const stripeBoundary = vi.hoisted(() => {
  const state: StripeBoundary = { availablePaymentMethods: {}, providerOptions: [], elementsError: null };
  return {
    ...state,
    checkout: {
      type: 'success' as const,
      checkout: {
        id: 'cs_test', currency: 'pln', livemode: false,
        total: { total: { amount: 'PLN 49.00', minorUnitsAmount: 4900 } },
        canConfirm: true,
        confirm: vi.fn(),
      },
    },
  };
});

vi.mock('./use-full-navigation-exit.js', () => ({ useFullNavigationExit: () => armExit }));
const armExit = vi.fn();

const stripeLoader = vi.hoisted(() => ({ loadStripe: vi.fn(() => Promise.resolve<object | null>({})) }));
vi.mock('@stripe/stripe-js/pure', () => stripeLoader);

const pageLock = (): InlineConfirmLock => {
  let held = false;
  return {
    acquire: () => {
      if (held) return false;
      held = true;
      return true;
    },
    release: () => { held = false; },
  };
};

vi.mock('@stripe/react-stripe-js/checkout', () => ({
  CheckoutElementsProvider: ({ children, options }: { children: ReactNode; options: unknown }) => {
    stripeBoundary.providerOptions.push(options);
    return <>{children}</>;
  },
  ExpressCheckoutElement: ({
    onReady,
    onConfirm,
  }: {
    onReady: (event: { availablePaymentMethods?: Record<string, boolean> }) => void;
    onConfirm: (event: { paymentFailed: (error: { message: string }) => void }) => void;
  }) => (
    <div>
      <button type="button" data-testid="stripe-wallet-ready" onClick={() => onReady({ availablePaymentMethods: stripeBoundary.availablePaymentMethods })}>
        Ready
      </button>
      <button type="button" data-testid="stripe-wallet-confirm" onClick={() => onConfirm({ paymentFailed: vi.fn() })}>
        Wallet
      </button>
    </div>
  ),
  PaymentElement: () => <div data-testid="stripe-payment-element" />,
  useCheckoutElements: () => stripeBoundary.elementsError === null ? stripeBoundary.checkout : { type: 'error', error: stripeBoundary.elementsError },
}));

beforeEach(() => {
  stripeBoundary.providerOptions = [];
  stripeBoundary.elementsError = null;
  stripeBoundary.checkout.checkout.confirm.mockClear();
  stripeLoader.loadStripe.mockReset().mockResolvedValue({});
});

describe('InlineStripePayment', () => {
  beforeEach(() => {
    stripeBoundary.availablePaymentMethods = {};
    stripeBoundary.checkout.checkout.canConfirm = true;
    stripeBoundary.checkout.checkout.confirm.mockReset();
    stripeBoundary.checkout.checkout.confirm.mockResolvedValue({ type: 'success' });
  });

  it('shows the wallet divider only when an allowed wallet is available', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <InlineStripePayment
        clientSecret="cs_test"
        publishableKey="pk_test_example"
        currency="PLN" payableCents={4900} testEnabled walletTarget={document.body} lock={pageLock()} onUnavailable={vi.fn()} verifyConfig={async () => true}
        onConfirmReady={vi.fn()}
        onError={vi.fn()}
      />,
    );

    expect(await screen.findByTestId('stripe-payment-element')).toBeInTheDocument();
    expect(screen.queryByText('OR')).not.toBeInTheDocument();
    stripeBoundary.availablePaymentMethods = { link: true };
    await user.click(screen.getByTestId('stripe-wallet-ready'));
    expect(screen.getByText('OR')).toBeInTheDocument();
  });

  it('confirms the Checkout Session through the existing callback and wallet boundary', async () => {
    const user = userEvent.setup();
    const onConfirmReady = vi.fn();
    const rendered = renderWithProviders(
      <InlineStripePayment
        clientSecret="cs_test"
        publishableKey="pk_test_example"
        currency="PLN" payableCents={4900} testEnabled walletTarget={document.body} lock={pageLock()} onUnavailable={vi.fn()} verifyConfig={async () => true}
        onConfirmReady={onConfirmReady}
        onError={vi.fn()}
      />,
    );

    await vi.waitFor(() => expect(onConfirmReady).toHaveBeenCalled());
    const confirm = onConfirmReady.mock.calls[0]?.[0];
    expect(confirm).toBeTypeOf('function');
    if (typeof confirm === 'function') await act(async () => { await confirm(); });
    expect(stripeBoundary.checkout.checkout.confirm).toHaveBeenCalledWith({});
    rendered.unmount();
    renderWithProviders(
      <InlineStripePayment
        clientSecret="cs_test_next"
        publishableKey="pk_test_example"
        currency="PLN" payableCents={4900} testEnabled walletTarget={document.body} lock={pageLock()} onUnavailable={vi.fn()} verifyConfig={async () => true}
        onConfirmReady={vi.fn()}
        onError={vi.fn()}
      />,
    );

    await user.click(await screen.findByTestId('stripe-wallet-confirm'));
    expect(stripeBoundary.checkout.checkout.confirm).toHaveBeenLastCalledWith({
      expressCheckoutConfirmEvent: expect.anything(),
    });
  });

  it('reports confirmation errors without leaving the session confirming forever', async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    stripeBoundary.checkout.checkout.confirm.mockResolvedValue({ type: 'error', error: { message: 'Card was declined' } });
    renderWithProviders(
      <InlineStripePayment
        clientSecret="cs_test"
        publishableKey="pk_test_example"
        currency="PLN" payableCents={4900} testEnabled walletTarget={document.body} lock={pageLock()} onUnavailable={vi.fn()} verifyConfig={async () => true}
        onConfirmReady={vi.fn()}
        onError={onError}
      />,
    );

    await user.click(await screen.findByTestId('stripe-wallet-confirm'));
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('Card was declined'));
    expect(screen.getByTestId('stripe-wallet-confirm')).toBeEnabled();
  });
});

it.each([['EUR', 4900], ['PLN', 4950]] as const)('blocks a mismatched quote without showing a bare total: %s %d', async (currency, payableCents) => {
  const register = vi.fn();
  renderWithProviders(<InlineStripePayment clientSecret="cs_test" publishableKey="pk_test_example" testEnabled
    currency={currency} payableCents={payableCents} walletTarget={document.body} lock={pageLock()} onUnavailable={vi.fn()} verifyConfig={async () => true}
    onConfirmReady={register} onError={vi.fn()} />);
  expect(await screen.findByText('The payment details changed. Reload checkout before paying.')).toBeInTheDocument();
  expect(screen.queryByText('PLN 49.00')).toBeNull();
  expect(screen.queryByTestId('stripe-payment-element')).toBeNull();
  expect(register).toHaveBeenLastCalledWith(null);
});

it('recovers after a thrown confirmation, checks the mode again and rejects a detached callback', async () => {
  const onError = vi.fn();
  const verifyConfig = vi.fn(async () => true);
  const confirm = stripeBoundary.checkout.checkout.confirm.mockReset().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ type: 'success' });
  let submit: (() => Promise<void>) | null = null;
  const run = async () => { await submit?.(); };
  const view = renderWithProviders(<InlineStripePayment clientSecret="cs_test" publishableKey="pk_test_example" testEnabled
    currency="PLN" payableCents={4900} walletTarget={document.body} lock={pageLock()} onUnavailable={vi.fn()} verifyConfig={verifyConfig}
    onConfirmReady={(value) => { if (value !== null) submit = value; }} onError={onError} />);
  expect(await screen.findByTestId('stripe-payment-element')).toBeInTheDocument();
  expect(armExit).toHaveBeenCalled();
  await act(run);
  expect(onError).toHaveBeenCalledWith(expect.any(String));
  await act(run);
  verifyConfig.mockResolvedValue(false);
  await act(run);
  view.unmount();
  await act(run);
  expect(verifyConfig).toHaveBeenCalledTimes(3);
  expect(confirm).toHaveBeenCalledTimes(2);
});

it('keeps a second session from confirming while the page lock is held by another confirmation', async () => {
  let finish: (value: { type: 'success' }) => void = () => undefined;
  const confirm = stripeBoundary.checkout.checkout.confirm.mockReset()
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValue({ type: 'success' });
  const lock = pageLock();
  const submits: (() => Promise<void>)[] = [];
  const render = (clientSecret: string) => renderWithProviders(<InlineStripePayment clientSecret={clientSecret} publishableKey="pk_test_example" testEnabled
    currency="PLN" payableCents={4900} walletTarget={document.body} lock={lock} onUnavailable={vi.fn()} verifyConfig={async () => true}
    onConfirmReady={(value) => { if (value !== null) submits.push(value); }} onError={vi.fn()} />);
  const first = render('cs_test_first');
  await vi.waitFor(() => expect(submits).toHaveLength(1));
  let inFlight: Promise<void> = Promise.resolve();
  await act(async () => { inFlight = submits[0]?.() ?? Promise.resolve(); await Promise.resolve(); });
  first.unmount();
  render('cs_test_second');
  await vi.waitFor(() => expect(submits.length).toBeGreaterThan(1));
  await act(async () => { await submits.at(-1)?.(); });
  expect(confirm).toHaveBeenCalledTimes(1);
  await act(async () => { finish({ type: 'success' }); await inFlight; });
  await act(async () => { await submits.at(-1)?.(); });
  expect(confirm).toHaveBeenCalledTimes(2);
});

it.each([
  ['the loader resolves no Stripe instance', () => { stripeLoader.loadStripe.mockResolvedValue(null); }],
  ['the loader rejects', () => { stripeLoader.loadStripe.mockRejectedValue(new Error('blocked')); }],
  ['the payment elements fail to initialise', () => { stripeBoundary.elementsError = { message: 'Invalid client secret' }; }],
] as const)('hands the page back to hosted checkout when %s', async (_case, fail) => {
  fail();
  const onUnavailable = vi.fn();
  const register = vi.fn();
  renderWithProviders(<InlineStripePayment clientSecret="cs_test" publishableKey="pk_test_example" testEnabled
    currency="PLN" payableCents={4900} walletTarget={document.body} lock={pageLock()} onUnavailable={onUnavailable} verifyConfig={async () => true}
    onConfirmReady={register} onError={vi.fn()} />);
  await vi.waitFor(() => expect(onUnavailable).toHaveBeenCalledOnce());
  expect(screen.queryByTestId('stripe-payment-element')).toBeNull();
  expect(register).not.toHaveBeenCalledWith(expect.any(Function));
});

it('passes the app colours to the payment form and matches wallet buttons to the colour scheme', async () => {
  renderWithProviders(<InlineStripePayment clientSecret="cs_test" publishableKey="pk_test_example" testEnabled
    currency="PLN" payableCents={4900} walletTarget={document.body} lock={pageLock()} onUnavailable={vi.fn()} verifyConfig={async () => true}
    onConfirmReady={vi.fn()} onError={vi.fn()} />);
  await screen.findByTestId('stripe-payment-element');
  expect(stripeBoundary.providerOptions.at(-1)).toMatchObject({ clientSecret: 'cs_test', elementsOptions: { appearance: { theme: 'stripe' } } });
  const dark = createThemeForMode('logbook', undefined, 'dark');
  expect(stripeAppearance(dark)).toEqual(expect.objectContaining({
    theme: 'night',
    variables: expect.objectContaining({ colorBackground: dark.palette.background.paper, colorText: dark.palette.text.primary }),
  }));
});


afterEach(() => { vi.useRealTimers(); });

it.each([
  { outcome: 'resolve', order: 'before retry' },
  { outcome: 'reject', order: 'before retry' },
  { outcome: 'resolve', order: 'after retry' },
  { outcome: 'reject', order: 'after retry' },
] as const)('expires a pending loader once and ignores its late $outcome $order', async ({ outcome, order }) => {
  vi.useFakeTimers();
  let resolve: (value: object) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  stripeLoader.loadStripe.mockImplementationOnce(() => new Promise((accept, refuse) => { resolve = accept; reject = refuse; }));
  const unavailable = vi.fn();
  const register = vi.fn();
  const verifyConfig = vi.fn(async () => true);
  const payment = (clientSecret: string) => <InlineStripePayment key={clientSecret} clientSecret={clientSecret} publishableKey="pk_test_example" testEnabled
    currency="PLN" payableCents={4900} walletTarget={document.body} lock={pageLock()} onUnavailable={unavailable} verifyConfig={verifyConfig}
    onConfirmReady={register} onError={vi.fn()} />;
  const view = renderWithProviders(payment('cs_test_expired'));
  expect(screen.getByRole('status')).toHaveTextContent('The payment form is loading…');
  await act(async () => { await vi.advanceTimersByTimeAsync(19_999); });
  expect(unavailable).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(unavailable).toHaveBeenCalledOnce();
  expect(screen.queryByTestId('stripe-payment-element')).toBeNull();
  if (order === 'after retry') {
    view.rerender(payment('cs_test_retry'));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getAllByTestId('stripe-payment-element')).toHaveLength(1);
  }
  await act(async () => { if (outcome === 'resolve') resolve({}); else reject(new Error('late load failure')); });
  if (order === 'before retry') {
    expect(screen.queryByTestId('stripe-payment-element')).toBeNull();
    expect(register).not.toHaveBeenCalled();
    view.rerender(payment('cs_test_retry'));
    await act(async () => { await Promise.resolve(); });
  }
  expect(screen.getAllByTestId('stripe-payment-element')).toHaveLength(1);
  expect(stripeBoundary.providerOptions).toEqual([expect.objectContaining({ clientSecret: 'cs_test_retry' })]);
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(unavailable).toHaveBeenCalledOnce();
  expect(verifyConfig).not.toHaveBeenCalled();
  expect(stripeBoundary.checkout.checkout.confirm).not.toHaveBeenCalled();
});

it('ignores a pending loader from an unmounted attempt while the retry is loading', async () => {
  vi.useFakeTimers();
  const resolutions: Array<(value: object) => void> = [];
  stripeLoader.loadStripe.mockImplementation(() => new Promise((resolve) => { resolutions.push(resolve); }));
  const unavailable = vi.fn();
  const register = vi.fn();
  const payment = (clientSecret: string) => <InlineStripePayment key={clientSecret} clientSecret={clientSecret} publishableKey="pk_test_example" testEnabled
    currency="PLN" payableCents={4900} walletTarget={document.body} lock={pageLock()} onUnavailable={unavailable} verifyConfig={async () => true}
    onConfirmReady={register} onError={vi.fn()} />;
  const view = renderWithProviders(payment('cs_test_first'));
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  view.rerender(payment('cs_test_retry'));
  await act(async () => { resolutions[0]?.({}); await vi.advanceTimersByTimeAsync(10_000); });
  expect(unavailable).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
  expect(screen.queryByTestId('stripe-payment-element')).toBeNull();
  await act(async () => { resolutions[1]?.({}); });
  expect(screen.getAllByTestId('stripe-payment-element')).toHaveLength(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(unavailable).not.toHaveBeenCalled();
});


it('uses a loader result after 20 seconds of wall time when the delayed timer has not run', async () => {
  vi.useFakeTimers();
  const startedAt = Date.now();
  const schedule = vi.spyOn(globalThis, 'setTimeout');
  let resolve: (value: object) => void = () => undefined;
  stripeLoader.loadStripe.mockImplementationOnce(() => new Promise((accept) => { resolve = accept; }));
  const unavailable = vi.fn();
  const verifyConfig = vi.fn(async () => true);
  try {
    renderWithProviders(<InlineStripePayment clientSecret="cs_test_delayed_timer" publishableKey="pk_test_example" testEnabled
      currency="PLN" payableCents={4900} walletTarget={document.body} lock={pageLock()} onUnavailable={unavailable} verifyConfig={verifyConfig}
      onConfirmReady={vi.fn()} onError={vi.fn()} />);
    const deadline = schedule.mock.calls.find(([, delay]) => delay === 20_000)?.[0];
    if (typeof deadline !== 'function') throw new Error('Stripe loader deadline is missing');
    vi.setSystemTime(startedAt + 20_100);
    await act(async () => { resolve({}); });
    expect(Date.now() - startedAt).toBe(20_100);
    expect(screen.getAllByTestId('stripe-payment-element')).toHaveLength(1);
    await act(async () => { deadline(); });
    expect(screen.getAllByTestId('stripe-payment-element')).toHaveLength(1);
    expect(unavailable).not.toHaveBeenCalled();
    expect(verifyConfig).not.toHaveBeenCalled();
    expect(stripeBoundary.checkout.checkout.confirm).not.toHaveBeenCalled();
  } finally {
    schedule.mockRestore();
  }
});
