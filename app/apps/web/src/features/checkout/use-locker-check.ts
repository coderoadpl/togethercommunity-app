import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { actions } from '../../api.js';
import {
  deliveryPickupPointCode,
  lockerCheckDue,
  lockerCheckFrom,
  submitLockerCheckDue,
  typedLockerCheck,
  type CheckoutEvent,
  type CheckoutState,
  type DeliverySelection,
  type LockerCheck,
} from './index.web.js';

export type CheckLocker = () => Promise<LockerCheck | null>;
type ProceedToCheckout = () => void;

export const SUBMIT_LOCKER_CHECK_WAIT_MS = 5_000;

const settleWithin = (check: CheckLocker, code: string): Promise<LockerCheck | null | undefined> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ status: 'unavailable', code }), SUBMIT_LOCKER_CHECK_WAIT_MS);
    void Promise.resolve().then(check).then((result) => {
      clearTimeout(timer);
      resolve(result);
    }, () => {
      clearTimeout(timer);
      resolve(undefined);
    });
  });

export const useLockerCheck = (state: CheckoutState, dispatch: (event: CheckoutEvent) => void): CheckLocker => {
  const queryClient = useQueryClient();
  const running = useRef(new Map<string, Promise<LockerCheck>>());
  return useCallback(() => {
    const code = lockerCheckDue(state);
    if (code === null) return Promise.resolve(typedLockerCheck(state));
    if (typedLockerCheck(state)?.status !== 'checking') dispatch({ type: 'lockerCheckChanged', check: { status: 'checking', code } });
    const pending = running.current.get(code);
    if (pending !== undefined) return pending;
    const request = queryClient.fetchQuery(actions.publicParcelLocker(code))
      .then((lookup) => lockerCheckFrom(code, lookup), () => lockerCheckFrom(code, null))
      .then((check) => {
        dispatch({ type: 'lockerCheckChanged', check });
        return check;
      })
      .finally(() => running.current.delete(code));
    running.current.set(code, request);
    return request;
  }, [dispatch, queryClient, state]);
};

export interface LockerHoldInput {
  state: CheckoutState;
  delivery: DeliverySelection;
  checkLocker: CheckLocker;
  ready: boolean;
  requestKey: string;
  proceed: ProceedToCheckout;
}

export const useLockerHold = (input: LockerHoldInput): { holding: boolean; failed: boolean; clearFailure: () => void; isHolding: () => boolean; submit: () => void } => {
  const [heldCode, setHeldCode] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const held = useRef<{ code: string; requestKey: string } | null>(null);
  const latest = useRef<LockerHoldInput | null>(input);
  useEffect(() => { setFailed(false); }, [input.requestKey, input.state.pickupPointCode]);
  useLayoutEffect(() => {
    latest.current = input;
    const hold = held.current;
    if (hold !== null && (!input.ready || input.requestKey !== hold.requestKey || deliveryPickupPointCode(input.delivery) !== hold.code)) {
      held.current = null;
      setHeldCode(null);
    }
  }, [input]);
  useLayoutEffect(() => {
    const endHold = () => {
      held.current = null;
      setHeldCode(null);
    };
    window.addEventListener('pagehide', endHold);
    return () => {
      window.removeEventListener('pagehide', endHold);
      latest.current = null;
      held.current = null;
    };
  }, []);
  const submit = () => {
    if (held.current !== null || !input.ready) return;
    setFailed(false);
    const code = submitLockerCheckDue(input.state, input.delivery);
    if (code === null) {
      input.proceed();
      return;
    }
    const hold = { code, requestKey: input.requestKey };
    held.current = hold;
    setHeldCode(code);
    void settleWithin(input.checkLocker, code).then((check) => {
      if (held.current !== hold) return;
      held.current = null;
      setHeldCode(null);
      const current = latest.current;
      if (current === null || !current.ready || current.requestKey !== hold.requestKey ||
        deliveryPickupPointCode(current.delivery) !== code) return;
      if (check === undefined) {
        setFailed(true);
        return;
      }
      if (check?.status !== 'rejected') current.proceed();
    });
  };
  return { holding: heldCode !== null, failed, clearFailure: () => setFailed(false), isHolding: () => held.current !== null, submit };
};
