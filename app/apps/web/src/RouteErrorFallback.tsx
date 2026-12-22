import { useEffect } from 'react';

import { reportError } from './observability.js';
import { renderRootErrorFallback } from './RootErrorFallback.js';

export const RouteErrorFallback = ({ error }: { error: unknown }) => {
  useEffect(() => {
    reportError(error);
  }, [error]);

  return renderRootErrorFallback(error);
};
