import { useCallback, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';

import type { StripeMode } from '#core/domain/index.js';

import { actions } from '../../api.js';

export type InlineConfirmLock = {
  acquire: () => boolean;
  release: () => void;
};

const newAttemptId = (): string => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, (byte, index) => {
    const value = index === 6 ? (byte & 0x0f) | 0x40 : index === 8 ? (byte & 0x3f) | 0x80 : byte;
    return value.toString(16).padStart(2, '0');
  }).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

export const useInlineCheckoutAttempt = () => {
  const [attemptId] = useState(newAttemptId);
  const held = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [sessionHeld, setSessionHeld] = useState(false);
  const { mutate: retireAttempt } = useMutation(actions.retireInlineCheckout);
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
  const fallBack = useCallback(() => setUnavailable(true), []);
  const markSessionHeld = useCallback(() => setSessionHeld(true), []);
  const attemptFields = useCallback((inlineRequested: boolean, expectedMode: StripeMode) =>
    (inlineRequested || sessionHeld ? { expectedMode, inlineAttemptId: attemptId } : {}), [attemptId, sessionHeld]);
  return { attemptId, confirming, lock, unavailable, retire, fallBack, markSessionHeld, attemptFields };
};
