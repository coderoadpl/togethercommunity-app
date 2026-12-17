import { useEffect, useMemo, useRef } from 'react';
import type { PublicShippingRate } from '#core/domain/index.js';
import { chosenShippingRate, type CheckoutEvent, type CheckoutState } from './index.web.js';

export const useCouponShipping = (
  state: CheckoutState,
  dispatch: (event: CheckoutEvent) => void,
  publicRates: PublicShippingRate[],
  unlockedRates: PublicShippingRate[] | undefined,
) => {
  const rates = useMemo(() => [...new Map([...publicRates, ...(unlockedRates ?? [])].map((rate) => [rate.id, rate])).values()], [publicRates, unlockedRates]);
  const previousUnlockedSelection = useRef<string | null>(null);
  const selected = chosenShippingRate(state, rates);
  const selectedId = selected?.id ?? null;
  const unlockedIds = useMemo(() => (unlockedRates ?? []).map((rate) => rate.id), [unlockedRates]);
  useEffect(() => {
    if (previousUnlockedSelection.current !== null && !rates.some((rate) => rate.id === previousUnlockedSelection.current)) dispatch({ type: 'shippingRateRemoved' });
    previousUnlockedSelection.current = selectedId !== null && unlockedIds.includes(selectedId) ? selectedId : null;
  }, [dispatch, rates, selectedId, unlockedIds]);
  return { rates, unlockedRateIds: unlockedIds };
};
