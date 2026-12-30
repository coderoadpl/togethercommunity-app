import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';

import { ApiError, apiFailureSource } from '#core/client/index.js';

import { reportError } from './observability.js';
import { refreshToastStore } from './refresh-toast.js';

const MAX_RETRIES = 3;

const BOOT_QUERY_KEYS: readonly unknown[] = ['public-offer', 'public-surfaces', 'me', 'public-navigation'];

const isExpectedMissingTenant = (error: unknown, queryKey: readonly unknown[]): boolean =>
  error instanceof ApiError &&
  error.appError.code === 'tenant_not_found' &&
  queryKey.length === 1 &&
  BOOT_QUERY_KEYS.includes(queryKey[0]);

const isExpectedAnonymousMe = (error: unknown, queryKey: readonly unknown[]): boolean =>
  error instanceof ApiError &&
  error.appError.code === 'unauthorized' &&
  queryKey.length === 1 &&
  queryKey[0] === 'me';

const EXPECTED_PARCEL_LOCKER_REFUSALS = new Set(['rate_limited', 'not_found']);

const isExpectedParcelLockerRefusal = (error: unknown, queryKey: readonly unknown[]): boolean =>
  error instanceof ApiError &&
  (EXPECTED_PARCEL_LOCKER_REFUSALS.has(error.appError.code) || apiFailureSource(error.appError) === 'network') &&
  queryKey[0] === 'parcel-locker';

const isExpectedQueryFailure = (error: unknown, queryKey: readonly unknown[]): boolean =>
  isExpectedMissingTenant(error, queryKey) || isExpectedAnonymousMe(error, queryKey) ||
  isExpectedParcelLockerRefusal(error, queryKey);

/**
 * QueryCache is the single global error surface (one notice per failing query,
 * not per observer). Every failure is reported to Sentry (with the active trace
 * id) when configured, except for expected anonymous/public misses. With data
 * already on screen we keep it and toast the refresh failure; with no data the
 * query's local render or the root error boundary handles it.
 * Parcel locker lookup failures are expected: the page treats them as an
 * unavailable carrier and the server decides at checkout.
 */
const queryCache = new QueryCache({
  onError: (error, query) => {
    if (!isExpectedQueryFailure(error, query.queryKey)) reportError(error);
    if (query.state.data === undefined || query.meta?.background === true) return;
    refreshToastStore.show(error instanceof ApiError ? error.appError.code : null);
  },
});

/**
 * The one QueryClient, created at module scope. Application code reaches it via
 * `useQueryClient()`; only the composition root imports this singleton.
 */
export const queryClient = new QueryClient({
  queryCache,
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      if (mutation.meta?.background === true) reportError(error);
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: (failureCount, error) => {
        if (failureCount >= MAX_RETRIES) return false;
        if (error instanceof ApiError) return error.appError.code === 'internal' || error.appError.code === 'unavailable';
        return true;
      },
    },
  },
});
