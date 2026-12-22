import { screen } from '@testing-library/react';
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
      canConfirm: true,
      confirm: vi.fn(),
    },
  },
}));

vi.mock('@stripe/stripe-js', () => ({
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
        returnUrl="https://shop.example.test/checkout?status=success"
        onConfirmReady={vi.fn()}
        onError={vi.fn()}
      />,
    );

    expect(screen.getByTestId('stripe-payment-element')).toBeInTheDocument();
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
        returnUrl="https://shop.example.test/checkout?status=success"
        onConfirmReady={onConfirmReady}
        onError={vi.fn()}
      />,
    );

    await vi.waitFor(() => expect(onConfirmReady).toHaveBeenCalled());
    const confirm = onConfirmReady.mock.calls[0]?.[0];
    expect(confirm).toBeTypeOf('function');
    if (typeof confirm === 'function') await confirm();
    expect(stripeBoundary.checkout.checkout.confirm).toHaveBeenCalledWith({
      returnUrl: 'https://shop.example.test/checkout?status=success',
    });
    rendered.unmount();
    renderWithProviders(
      <InlineStripePayment
        clientSecret="cs_test_next"
        publishableKey="pk_test_example"
        returnUrl="https://shop.example.test/checkout?status=success"
        onConfirmReady={vi.fn()}
        onError={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId('stripe-wallet-confirm'));
    expect(stripeBoundary.checkout.checkout.confirm).toHaveBeenLastCalledWith({
      returnUrl: 'https://shop.example.test/checkout?status=success',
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
        returnUrl="https://shop.example.test/checkout?status=success"
        onConfirmReady={vi.fn()}
        onError={onError}
      />,
    );

    await user.click(screen.getByTestId('stripe-wallet-confirm'));
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('Card was declined'));
    expect(screen.getByTestId('stripe-wallet-confirm')).toBeEnabled();
  });
});
