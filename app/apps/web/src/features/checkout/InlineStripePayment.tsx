import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Box, Divider, Portal, Stack, Typography } from '@mui/material';
import { CheckoutElementsProvider, ExpressCheckoutElement, PaymentElement, useCheckoutElements } from '@stripe/react-stripe-js/checkout';
import { loadStripe } from '@stripe/stripe-js/pure';
import type { Stripe, StripeExpressCheckoutElementConfirmEvent } from '@stripe/stripe-js';

import { useTranslations } from '../../i18n/index.js';
import { useFullNavigationExit } from './use-full-navigation-exit.js';

type PaymentProps = {
  clientSecret: string;
  publishableKey: string;
  currency: string;
  payableCents: number;
  testEnabled: boolean;
  walletTarget: HTMLElement;
  verifyConfig: () => Promise<boolean>;
  onConfirmReady: (confirm: (() => Promise<void>) | null) => void;
  onError: (message: string | null) => void;
};

export const InlineStripePayment = (props: PaymentProps) => {
  const t = useTranslations();
  const armExit = useFullNavigationExit();
  const [stripe, setStripe] = useState<Stripe | null>();
  useEffect(() => {
    let active = true;
    armExit();
    void loadStripe(props.publishableKey).then((value) => {
      if (active) setStripe(value);
    }, () => {
      if (active) setStripe(null);
    });
    return () => { active = false; };
  }, [armExit, props.publishableKey]);
  if (stripe === undefined) return <Typography role="status">{t.checkout.inlineLoading}</Typography>;
  if (stripe === null) return <Alert severity="error">{t.checkout.inlineFailure}</Alert>;
  return (
    <CheckoutElementsProvider key={props.clientSecret} stripe={stripe} options={{ clientSecret: props.clientSecret }}>
      <InlineStripePaymentFields {...props} />
    </CheckoutElementsProvider>
  );
};

const InlineStripePaymentFields = ({
  currency, payableCents, testEnabled, onConfirmReady, onError, verifyConfig, walletTarget,
}: PaymentProps) => {
  const state = useCheckoutElements();
  const t = useTranslations();
  const [walletAvailable, setWalletAvailable] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const busy = useRef(false);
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
    if (!matches || busy.current || current.current !== checkout) return;
    const fail = (message: string) => {
      event?.paymentFailed({ message });
      if (current.current !== null) onError(message);
    };
    if (!checkout.canConfirm && event === undefined) return fail(t.checkout.inlineFailure);
    busy.current = true;
    setConfirming(true);
    onError(null);
    try {
      if (!await verifyConfig() || current.current === null || current.current.id !== checkout.id) return fail(t.checkout.inlineMismatch);
      const result = await current.current.confirm(event === undefined ? {} : { expressCheckoutConfirmEvent: event });
      if (result.type === 'error') fail(result.error.message);
    } catch {
      fail(t.checkout.inlineFailure);
    } finally {
      busy.current = false;
      setConfirming(false);
    }
  };
  useLayoutEffect(() => {
    onConfirmReady(matches ? confirm : null);
    return () => onConfirmReady(null);
  });
  if (state.type === 'error') return <Alert severity="error">{state.error.message}</Alert>;
  if (state.type === 'loading') return <Typography role="status">{t.checkout.inlineLoading}</Typography>;
  return (
    <Stack useFlexGap spacing="0.85rem" data-testid="stripe-inline-payment" aria-busy={confirming}>
      <Typography data-testid="stripe-total">{total?.amount}</Typography>
      {!matches ? <Alert severity="error">{t.checkout.inlineMismatch}</Alert> : <>
        <Portal container={walletTarget}>
          <Box sx={{ display: walletAvailable ? 'block' : 'none' }}>
            <ExpressCheckoutElement
              options={{
                buttonHeight: 48,
                buttonTheme: { applePay: 'black', googlePay: 'black' },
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
