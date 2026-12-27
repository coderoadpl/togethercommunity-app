import { useCallback, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';

import type { StripeMode } from '#core/domain/index.js';

import { actions } from '../../api.js';

export type InlineConfirmLock = {
  acquire: () => boolean;
  release: () => void;
};

export const useInlineCheckoutAttempt = () => {
  const [attemptId] = useState(() => crypto.randomUUID());
  const held = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [sessionHeld, setSessionHeld] = useState(false);
  const { mutate: retireAttempt, mutateAsync: retireAttemptAsync } = useMutation(actions.retireInlineCheckout);
  const lock = useMemo<InlineConfirmLock>(() => ({
    acquire: () => {
      if (held.current) return false;
      held.current = true;
      setConfirming(true);
      return true;
    },
    release: () => {
      held.current = false;
      setConfirming(false);
    },
  }), []);
  const retire = useCallback((generation: number | undefined) => {
    if (generation !== undefined) retireAttempt({ attemptId, generation });
  }, [attemptId, retireAttempt]);
  const retireSession = useCallback((generation: number) => retireAttemptAsync({ attemptId, generation }), [attemptId, retireAttemptAsync]);
  const fallBack = useCallback(() => setUnavailable(true), []);
  const markSessionHeld = useCallback(() => setSessionHeld(true), []);
  const attemptFields = useCallback((inlineRequested: boolean, expectedMode: StripeMode) =>
    (inlineRequested || sessionHeld ? { expectedMode, inlineAttemptId: attemptId } : {}), [attemptId, sessionHeld]);
  return { attemptId, confirming, lock, unavailable, retire, retireSession, fallBack, markSessionHeld, attemptFields };
};
