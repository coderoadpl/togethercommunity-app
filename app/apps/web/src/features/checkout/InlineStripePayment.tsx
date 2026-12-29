import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Divider, Portal, Stack, Typography, useTheme, type Theme } from '@mui/material';
import { CheckoutElementsProvider, ExpressCheckoutElement, PaymentElement, useCheckoutElements } from '@stripe/react-stripe-js/checkout';
import { loadStripe } from '@stripe/stripe-js/pure';
import type { Appearance, Stripe, StripeExpressCheckoutElementConfirmEvent } from '@stripe/stripe-js';

import { useTranslations } from '../../i18n/index.js';
import { useFullNavigationExit } from './use-full-navigation-exit.js';
import type { InlineConfirmLock } from './use-inline-checkout-attempt.js';

type PaymentProps = {
  clientSecret: string;
  publishableKey: string;
  currency: string;
  payableCents: number;
  testEnabled: boolean;
  walletTarget: HTMLElement;
  lock: InlineConfirmLock;
  verifyConfig: () => Promise<boolean>;
  onUnavailable: () => void;
  onConfirmReady: (confirm: (() => Promise<void>) | null) => void;
  onError: (message: string | null) => void;
};

export const stripeAppearance = (theme: Theme): Appearance => ({
  theme: theme.palette.mode === 'dark' ? 'night' : 'stripe',
  variables: {
    colorPrimary: theme.palette.primary.main,
    colorBackground: theme.palette.background.paper,
    colorText: theme.palette.text.primary,
    colorDanger: theme.palette.error.main,
    fontFamily: theme.typography.fontFamily ?? 'system-ui, sans-serif',
    borderRadius: `${String(theme.shape.borderRadius)}px`,
  },
});

export const InlineStripePayment = (props: PaymentProps) => {
  const t = useTranslations();
  const theme = useTheme();
  const armExit = useFullNavigationExit();
  const { onUnavailable, publishableKey } = props;
  const [stripe, setStripe] = useState<Stripe | null>();
  useEffect(() => {
    let active = true;
    armExit();
    const finish = (value: Stripe | null) => {
      if (!active) return;
      active = false;
      clearTimeout(timeout);
      setStripe(value);
    };
    const timeout = setTimeout(() => finish(null), 20_000);
    void loadStripe(publishableKey).then(finish, () => finish(null));
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [armExit, publishableKey]);
  useEffect(() => {
    if (stripe === null) onUnavailable();
  }, [onUnavailable, stripe]);
  const appearance = useMemo(() => stripeAppearance(theme), [theme]);
  if (stripe === undefined) return <Typography role="status">{t.checkout.inlineLoading}</Typography>;
  if (stripe === null) return null;
  return (
    <CheckoutElementsProvider key={props.clientSecret} stripe={stripe} options={{ clientSecret: props.clientSecret, elementsOptions: { appearance } }}>
      <InlineStripePaymentFields {...props} />
    </CheckoutElementsProvider>
  );
};

const InlineStripePaymentFields = ({
  currency, payableCents, testEnabled, lock, onConfirmReady, onError, onUnavailable, verifyConfig, walletTarget,
}: PaymentProps) => {
  const state = useCheckoutElements();
  const t = useTranslations();
  const theme = useTheme();
  const walletTheme = theme.palette.mode === 'dark' ? 'white' : 'black';
  const [walletAvailable, setWalletAvailable] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const checkout = state.type === 'success' ? state.checkout : null;
  const total = checkout?.total.total;
  const matches = checkout !== null && checkout.livemode === !testEnabled &&
    checkout.currency.toUpperCase() === currency.toUpperCase() && total?.minorUnitsAmount === payableCents;
  const current = useRef(checkout);
  useLayoutEffect(() => {
    current.current = matches ? checkout : null;
    return () => { current.current = null; };
  }, [checkout, matches]);
  const confirm = async (event?: StripeExpressCheckoutElementConfirmEvent) => {
    if (!matches || current.current !== checkout) return;
    const fail = (message: string) => {
      event?.paymentFailed({ message });
      if (current.current !== null) onError(message);
    };
    if (!checkout.canConfirm && event === undefined) return fail(t.checkout.inlineFailure);
    if (!lock.acquire()) return;
    setConfirming(true);
    onError(null);
    try {
      if (!await verifyConfig() || current.current === null || current.current.id !== checkout.id) return fail(t.checkout.inlineMismatch);
      const result = await current.current.confirm(event === undefined ? {} : { expressCheckoutConfirmEvent: event });
      if (result.type === 'error') fail(result.error.message);
    } catch {
      fail(t.checkout.inlineFailure);
    } finally {
      lock.release();
      setConfirming(false);
    }
  };
  useLayoutEffect(() => {
    onConfirmReady(matches ? confirm : null);
    return () => onConfirmReady(null);
  });
  const failed = state.type === 'error';
  useEffect(() => {
    if (failed) onUnavailable();
  }, [failed, onUnavailable]);
  if (failed) return null;
  if (state.type === 'loading') return <Typography role="status">{t.checkout.inlineLoading}</Typography>;
  return (
    <Stack useFlexGap spacing="0.85rem" data-testid="stripe-inline-payment" aria-busy={confirming}>
      {!matches ? <Alert severity="error">{t.checkout.inlineMismatch}</Alert> : <>
        <Portal container={walletTarget}>
          <Box sx={{ display: walletAvailable ? 'block' : 'none' }}>
            <ExpressCheckoutElement
              options={{
                buttonHeight: 48,
                buttonTheme: { applePay: walletTheme, googlePay: walletTheme },
                buttonType: { applePay: 'buy', googlePay: 'buy' },
                layout: { maxColumns: 1, maxRows: 1 },
                paymentMethodOrder: ['apple_pay', 'google_pay', 'link'],
                paymentMethods: { applePay: 'always', googlePay: 'always', link: 'auto', paypal: 'never', klarna: 'never', amazonPay: 'never' },
              }}
              onReady={(event) => setWalletAvailable(event.availablePaymentMethods !== undefined &&
                (event.availablePaymentMethods.applePay || event.availablePaymentMethods.googlePay || event.availablePaymentMethods.link))}
              onConfirm={(event) => void confirm(event)}
            />
          </Box>
          {walletAvailable ? <Divider>{t.checkout.inlineWalletDivider}</Divider> : null}
        </Portal>
        <PaymentElement options={{ layout: 'tabs' }} />
        <Typography role="status">{confirming ? t.checkout.submitPending : t.checkout.inlineReady}</Typography>
      </>}
    </Stack>
  );
};
