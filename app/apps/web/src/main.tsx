import '@fontsource/fraunces/latin-400.css';
import '@fontsource/fraunces/latin-500.css';
import '@fontsource/fraunces/latin-600.css';
import '@fontsource/fraunces/latin-700.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/inter/latin-ext-400.css';
import '@fontsource/inter/latin-ext-500.css';
import '@fontsource/inter/latin-ext-600.css';
import '@fontsource/inter/latin-ext-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import '@fontsource/manrope/latin-400.css';
import '@fontsource/manrope/latin-500.css';
import '@fontsource/manrope/latin-600.css';
import '@fontsource/manrope/latin-700.css';
import '@fontsource/manrope/latin-ext-400.css';
import '@fontsource/manrope/latin-ext-500.css';
import '@fontsource/manrope/latin-ext-600.css';
import '@fontsource/manrope/latin-ext-700.css';
import '@fontsource/poppins/600.css';
import '@fontsource/poppins/700.css';
import '@fontsource/space-grotesk/latin-400.css';
import '@fontsource/space-grotesk/latin-500.css';
import '@fontsource/space-grotesk/latin-600.css';
import '@fontsource/space-grotesk/latin-700.css';

import { lazy, StrictMode, Suspense, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CssBaseline } from '@mui/material';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { CHECKOUT_TEST_TOKEN_FRAGMENT } from '#core/domain/index.js';

import { createAppRouter } from './app-router.js';
import { TenantBrandingBoundary } from './branding.js';
import { AppChromeProvider } from './components/ui/app-chrome.js';
import { ErrorBoundary } from './components/ui/ErrorBoundary.js';
import { NativeValidationMessages } from './components/ui/NativeValidationMessages.js';
import { ToastProvider } from './components/ui/Toast.js';
import { LanguageProvider } from './i18n/index.js';
import { captureCheckoutTestToken } from './lib/checkout-test-token-capture.js';
import { installStaleChunkReload } from './lib/stale-chunk-reload.js';
import { NotificationsTransportProvider } from './notifications-transport.js';
import { useHostSurfaces } from './host-surfaces.js';
import { initWebObservability, reportError } from './observability.js';
import { queryClient } from './query-client.js';
import { RefreshSnackbar } from './RefreshSnackbar.js';
import { renderRootErrorFallback } from './RootErrorFallback.js';
import { TenantGate } from './features/tenant-not-found/TenantNotFoundPage.js';
import { sessionFlag, ThemeModeProvider } from './theme-mode.js';

captureCheckoutTestToken(window, CHECKOUT_TEST_TOKEN_FRAGMENT);

/** Dev-only, lazy so the devtools chunk never reaches the production bundle. */
const ReactQueryDevtools = lazy(() =>
  import('@tanstack/react-query-devtools').then((module) => ({
    default: module.ReactQueryDevtools,
  })),
);

const devtoolsEnabled =
  import.meta.env.DEV && new URLSearchParams(window.location.search).get('devtools') !== '0';

const AppRouter = () => {
  const surfaces = useHostSurfaces();
  const [router] = useState(() => createAppRouter(surfaces));
  return <RouterProvider router={router} />;
};

initWebObservability();

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

installStaleChunkReload(window, sessionFlag);

createRoot(container).render(
  <StrictMode>
    <ThemeModeProvider>
      <LanguageProvider>
        <AppChromeProvider>
          <CssBaseline />
          <NativeValidationMessages />
          <ErrorBoundary fallback={renderRootErrorFallback} onError={reportError}>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <RefreshSnackbar />
                <NotificationsTransportProvider>
                  <TenantBrandingBoundary>
                    <TenantGate>
                      <AppRouter />
                    </TenantGate>
                  </TenantBrandingBoundary>
                </NotificationsTransportProvider>
              </ToastProvider>
              {devtoolsEnabled ? (
                <Suspense fallback={null}>
                  <ReactQueryDevtools />
                </Suspense>
              ) : null}
            </QueryClientProvider>
          </ErrorBoundary>
        </AppChromeProvider>
      </LanguageProvider>
    </ThemeModeProvider>
  </StrictMode>,
);
