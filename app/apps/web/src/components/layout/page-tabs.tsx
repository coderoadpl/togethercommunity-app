import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';

interface PageTabsSlot {
  tabs: ReactNode;
  claim: () => () => void;
}

const PageTabsContext = createContext<PageTabsSlot | null>(null);

export const PageTabsProvider = ({ tabs, children }: { tabs: ReactNode; children: ReactNode }) => {
  const [claims, setClaims] = useState(0);
  const claim = useCallback(() => {
    setClaims((count) => count + 1);
    return () => setClaims((count) => count - 1);
  }, []);
  const value = useMemo(() => ({ tabs, claim }), [tabs, claim]);
  return (
    <PageTabsContext value={value}>
      {claims === 0 ? tabs : null}
      {children}
    </PageTabsContext>
  );
};

export const ClaimedPageTabs = ({ children }: { children: ReactNode }) => (
  <PageTabsContext value={null}>{children}</PageTabsContext>
);

export const usePageTabs = (): ReactNode => {
  const slot = useContext(PageTabsContext);
  const claim = slot?.claim;
  useLayoutEffect(() => claim?.(), [claim]);
  return slot?.tabs ?? null;
};
