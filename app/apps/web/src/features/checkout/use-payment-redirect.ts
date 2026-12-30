import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';

export const usePaymentRedirect = (onReturn: () => void) => {
  const leaving = useRef(false);
  const submitted = useRef(false);
  const [hostedUrl, setHostedUrl] = useState<string | null>(null);
  const [submittedUrl, setSubmittedUrl] = useState<string | null>(null);
  const handlePageShow = useEffectEvent((event: PageTransitionEvent) => {
    if (!event.persisted || !leaving.current) return;
    leaving.current = false;
    if (submitted.current) return;
    setHostedUrl(null);
    onReturn();
  });
  useEffect(() => {
    const listener = (event: PageTransitionEvent) => handlePageShow(event);
    window.addEventListener('pageshow', listener);
    return () => window.removeEventListener('pageshow', listener);
  }, []);
  const leaveFor = useCallback((url: string, options?: { freeOrder: boolean }) => {
    leaving.current = true;
    if (options?.freeOrder === true) {
      submitted.current = true;
      setSubmittedUrl(url);
    } else setHostedUrl(url);
    window.location.assign(url);
  }, []);
  const forget = useCallback(() => {
    leaving.current = false;
    setHostedUrl(null);
  }, []);
  return { leaveFor, forget, hostedUrl, submittedUrl };
};
