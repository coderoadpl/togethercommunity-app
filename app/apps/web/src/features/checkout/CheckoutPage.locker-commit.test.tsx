import type * as React from 'react';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createCheckoutState, type LockerCheck } from './index.web.js';
import { useLockerHold, type LockerHoldInput } from './use-locker-check.js';

const effects = vi.hoisted(() => ({ defer: false, cleanups: new Array<() => void>() }));
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return { ...react, useEffect: (effect: React.EffectCallback, dependencies: React.DependencyList) => react.useEffect(() => {
    if (effects.defer) return;
    const cleanup = effect();
    return () => {
      if (cleanup === undefined) return;
      if (effects.defer) effects.cleanups.push(cleanup);
      else cleanup();
    };
  }, dependencies) };
});

const deferred = <T,>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
};
const foundLocker: LockerCheck = { status: 'found', code: 'ABC01M', name: null, address: null };
const holdInput = (overrides: Partial<LockerHoldInput> = {}): LockerHoldInput => ({
  state: { ...createCheckoutState(''), pickupPointCode: 'ABC01M' },
  delivery: { status: 'ready', shipping: { rateId: 'locker', pickupPoint: { provider: 'inpost', code: 'ABC01M' } } },
  ready: true, requestKey: 'first', checkLocker: vi.fn(async () => foundLocker), proceed: vi.fn(), ...overrides,
});

describe('locker hold commit boundary', () => {
  it.each(['form', 'readiness', 'unmount'] as const)('invalidates the committed %s before passive effects run', async (change) => {
    const check = deferred<LockerCheck | null>();
    const input = holdInput({ checkLocker: () => check.promise });
    const hook = renderHook((props) => useLockerHold(props), { initialProps: input });
    act(() => { hook.result.current.submit(); });
    await act(async () => undefined);
    effects.defer = true;
    try {
      if (change === 'unmount') hook.unmount();
      else hook.rerender({ ...input, ...(change === 'form' ? { requestKey: 'second' } : { ready: false }) });
      await act(async () => { check.resolve(foundLocker); });
      expect(input.proceed).not.toHaveBeenCalled();
    } finally {
      effects.defer = false;
      for (const cleanup of effects.cleanups.splice(0)) cleanup();
    }
  });
});
