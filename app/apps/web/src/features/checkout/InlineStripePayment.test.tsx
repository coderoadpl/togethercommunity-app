import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

import { renderWithProviders } from '../../test/render.js';
import { InlineStripePayment } from './InlineStripePayment.js';

const stripeBoundary = vi.hoisted(() => ({
  availablePaymentMethods: {},
  checkout: {
    type: 'success' as const,
    checkout: {
      id: 'cs_test', currency: 'pln', livemode: false,
      total: { total: { amount: 'PLN 49.00', minorUnitsAmount: 4900 } },
      canConfirm: true,
      confirm: vi.fn(),
    },
  },
}));

vi.mock('./use-full-navigation-exit.js', () => ({ useFullNavigationExit: () => armExit }));
const armExit = vi.fn();

vi.mock('@stripe/stripe-js/pure', () => ({
  loadStripe: vi.fn(() => Promise.resolve({})),
}));

vi.mock('@stripe/react-stripe-js/checkout', () => ({
  CheckoutElementsProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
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
  useCheckoutElements: () => stripeBoundary.checkout,
}));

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
        currency="PLN" payableCents={4900} testEnabled walletTarget={document.body} verifyConfig={async () => true}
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
        currency="PLN" payableCents={4900} testEnabled walletTarget={document.body} verifyConfig={async () => true}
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
        currency="PLN" payableCents={4900} testEnabled walletTarget={document.body} verifyConfig={async () => true}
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
        currency="PLN" payableCents={4900} testEnabled walletTarget={document.body} verifyConfig={async () => true}
        onConfirmReady={vi.fn()}
        onError={onError}
      />,
    );

    await user.click(await screen.findByTestId('stripe-wallet-confirm'));
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('Card was declined'));
    expect(screen.getByTestId('stripe-wallet-confirm')).toBeEnabled();
  });
});

it.each([['EUR', 4900], ['PLN', 4950]] as const)('shows Stripe total but blocks a mismatched quote: %s %d', async (currency, payableCents) => {
  const register = vi.fn();
  renderWithProviders(<InlineStripePayment clientSecret="cs_test" publishableKey="pk_test_example" testEnabled
    currency={currency} payableCents={payableCents} walletTarget={document.body} verifyConfig={async () => true}
    onConfirmReady={register} onError={vi.fn()} />);
  expect(await screen.findByTestId('stripe-total')).toHaveTextContent('PLN 49.00');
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
    currency="PLN" payableCents={4900} walletTarget={document.body} verifyConfig={verifyConfig}
    onConfirmReady={(value) => { if (value !== null) submit = value; }} onError={onError} />);
  expect(await screen.findByTestId('stripe-total')).toHaveTextContent('PLN 49.00');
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
