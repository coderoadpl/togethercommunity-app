import { Alert, Button } from '@mui/material';
import { Suspense, type ReactNode } from 'react';

import { useTranslations } from '../../i18n/index.js';
import { ErrorBoundary } from './ErrorBoundary.js';

const reloadPage = () => window.location.reload();

const SectionLoadFailed = () => {
  const t = useTranslations();
  return (
    <Alert severity="error" action={<Button color="inherit" size="small" onClick={reloadPage}>{t.common.reload}</Button>}>
      {t.common.sectionLoadFailed}
    </Alert>
  );
};

const renderSectionLoadFailed = () => <SectionLoadFailed />;

export const LazySection = ({ children }: { children: ReactNode }) => (
  <ErrorBoundary fallback={renderSectionLoadFailed}>
    <Suspense fallback={null}>{children}</Suspense>
  </ErrorBoundary>
);
