import { useCallback, useEffect, useEffectEvent, useRef } from 'react';

export const usePaymentRedirect = (onReturn: () => void) => {
  const leaving = useRef(false);
  const handlePageShow = useEffectEvent((event: PageTransitionEvent) => {
    if (!event.persisted || !leaving.current) return;
    leaving.current = false;
    onReturn();
  });
  useEffect(() => {
    const listener = (event: PageTransitionEvent) => handlePageShow(event);
    window.addEventListener('pageshow', listener);
    return () => window.removeEventListener('pageshow', listener);
  }, []);
  const leaveFor = useCallback((url: string) => {
    leaving.current = true;
    window.location.assign(url);
  }, []);
  const forget = useCallback(() => { leaving.current = false; }, []);
  return { leaveFor, forget };
};
