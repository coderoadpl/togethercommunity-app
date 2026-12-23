import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { actions } from '../../api.js';
import { forgetCheckoutTestToken, pendingCheckoutTestToken } from '../../lib/checkout-test-token-capture.js';

export const useCheckoutTestToken = () => {
  const queryClient = useQueryClient();
  const [token] = useState(pendingCheckoutTestToken);
  const started = useRef(false);
  const { mutate, isIdle, isPending, isError } = useMutation({
    ...actions.checkoutTestTokenRedeem,
    // A refetch would join the first payment-config request, which left before the marker cookie existed.
    onSuccess: () => queryClient.resetQueries(actions.publicPaymentConfigInvalidates()),
  });
  useEffect(() => {
    if (token === null || started.current) return;
    started.current = true;
    forgetCheckoutTestToken();
    mutate({ token });
  }, [token, mutate]);
  return { redeeming: token !== null && (isIdle || isPending), refused: isError };
};
