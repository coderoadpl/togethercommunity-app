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
  const previousEffectiveSelection = useRef<string | null>(null);
  const previousUnlockedIds = useRef<string[]>([]);
  const selected = chosenShippingRate(state, rates);
  const selectedId = selected?.id ?? null;
  const unlockedIds = useMemo(() => (unlockedRates ?? []).map((rate) => rate.id), [unlockedRates]);
  useEffect(() => {
    const unlockedAdded = unlockedIds.some((id) => !previousUnlockedIds.current.includes(id));
    if (previousUnlockedSelection.current !== null && !rates.some((rate) => rate.id === previousUnlockedSelection.current)) {
      dispatch({ type: 'shippingRateRemoved' });
    } else if (state.shippingRateId === null && unlockedAdded && previousEffectiveSelection.current !== null &&
      publicRates.some((rate) => rate.id === previousEffectiveSelection.current)) {
      dispatch({ type: 'shippingRateSelected', rateId: previousEffectiveSelection.current });
    }
    previousUnlockedSelection.current = selectedId !== null && unlockedIds.includes(selectedId) ? selectedId : null;
    previousEffectiveSelection.current = selectedId ?? (state.shippingRateId === null && rates.length === 1 ? rates[0]?.id ?? null : null);
    previousUnlockedIds.current = unlockedIds;
  }, [dispatch, publicRates, rates, selectedId, state.shippingRateId, unlockedIds]);
  return { rates, unlockedRateIds: unlockedIds };
};
