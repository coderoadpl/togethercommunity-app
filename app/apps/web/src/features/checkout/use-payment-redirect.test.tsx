import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { usePaymentRedirect } from './use-payment-redirect.js';

const destination = 'https://checkout.example.test/session';
const restored = () => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); };
const mockAssign = (implementation?: () => void) => {
  const assign = vi.fn(implementation);
  const location = window.location;
  vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...location, assign }));
  return assign;
};

afterEach(() => { vi.restoreAllMocks(); });

describe('checkout navigation outcome', () => {
  it('keeps the submitted free result when a restore happens during the redirect call', () => {
    const onReturn = vi.fn();
    const assign = mockAssign(restored);
    const { result } = renderHook(() => usePaymentRedirect(onReturn));

    act(() => { result.current.leaveFor(destination, { freeOrder: true }); });
    act(restored);

    expect(assign).toHaveBeenCalledExactlyOnceWith(destination);
    expect(onReturn).not.toHaveBeenCalled();
    expect(result.current.submittedUrl).toBe(destination);
    expect(result.current.hostedUrl).toBeNull();
  });

  it('rearms hosted checkout when a restore happens before the redirect state renders', () => {
    const onReturn = vi.fn();
    mockAssign(restored);
    const { result } = renderHook(() => usePaymentRedirect(onReturn));

    act(() => { result.current.leaveFor(destination); });

    expect(onReturn).toHaveBeenCalledOnce();
    expect(result.current.hostedUrl).toBeNull();
    expect(result.current.submittedUrl).toBeNull();
  });

  it('retains the hosted address after stopped navigation and forgets it on a new request', () => {
    const onReturn = vi.fn();
    mockAssign();
    const { result } = renderHook(() => usePaymentRedirect(onReturn));
    act(() => { result.current.leaveFor(destination); });
    expect(result.current.hostedUrl).toBe(destination);

    act(() => { result.current.forget(); });
    act(restored);

    expect(result.current.hostedUrl).toBeNull();
    expect(onReturn).not.toHaveBeenCalled();
  });
});
