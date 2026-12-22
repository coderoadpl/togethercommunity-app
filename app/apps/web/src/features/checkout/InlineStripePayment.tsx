import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Box, Divider, Stack } from '@mui/material';
import {
  CheckoutElementsProvider,
  ExpressCheckoutElement,
  PaymentElement,
  useCheckoutElements,
} from '@stripe/react-stripe-js/checkout';
import { loadStripe } from '@stripe/stripe-js';

import { useTranslations } from '../../i18n/index.js';

export const InlineStripePayment = ({
  clientSecret,
  publishableKey,
  returnUrl,
  onConfirmReady,
  onError,
}: {
  clientSecret: string;
  publishableKey: string;
  returnUrl: string;
  onConfirmReady: (confirm: () => Promise<void>) => void;
  onError: (message: string) => void;
}) => {
  const stripe = useMemo(() => loadStripe(publishableKey), [publishableKey]);
  return (
    <CheckoutElementsProvider key={clientSecret} stripe={stripe} options={{ clientSecret }}>
      <InlineStripePaymentFields returnUrl={returnUrl} onConfirmReady={onConfirmReady} onError={onError} />
    </CheckoutElementsProvider>
  );
};

const InlineStripePaymentFields = ({
  returnUrl,
  onConfirmReady,
  onError,
}: {
  returnUrl: string;
  onConfirmReady: (confirm: () => Promise<void>) => void;
  onError: (message: string) => void;
}) => {
  const checkout = useCheckoutElements();
  const t = useTranslations();
  const [walletAvailable, setWalletAvailable] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const confirm = useCallback(async () => {
    if (checkout.type !== 'success' || confirming || !checkout.checkout.canConfirm) return;
    setConfirming(true);
    const result = await checkout.checkout.confirm({ returnUrl });
    if (result.type === 'error') {
      onError(result.error.message);
      setConfirming(false);
    }
  }, [checkout, confirming, onError, returnUrl]);
  useEffect(() => {
    if (checkout.type === 'success') onConfirmReady(confirm);
  }, [checkout, confirm, onConfirmReady]);
  if (checkout.type === 'error') return <Alert severity="error">{checkout.error.message}</Alert>;
  return (
    <Stack useFlexGap spacing="0.85rem" data-testid="stripe-inline-payment">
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
          onConfirm={(event) => void (async () => {
            if (checkout.type !== 'success' || confirming || !checkout.checkout.canConfirm) return;
            setConfirming(true);
            const result = await checkout.checkout.confirm({ returnUrl, expressCheckoutConfirmEvent: event });
            if (result.type === 'error') {
              event.paymentFailed({ message: result.error.message });
              onError(result.error.message);
              setConfirming(false);
            }
          })()}
        />
      </Box>
      {walletAvailable ? <Divider>{t.checkout.inlineWalletDivider}</Divider> : null}
      <PaymentElement options={{ layout: 'tabs' }} />
    </Stack>
  );
};
