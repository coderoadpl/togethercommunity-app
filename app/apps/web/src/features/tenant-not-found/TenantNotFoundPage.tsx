import { useEffect, useState, type ReactNode } from 'react';
import { Button, Typography } from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { ApiError } from '#core/client/index.js';

import { actions } from '../../api.js';
import { BootErrorCard } from '../../components/layout/BootErrorCard.js';
import { BrandLoader } from '../../components/layout/BrandLoader.js';
import { FocusCard } from '../../components/layout/FocusCard.js';
import { HostSurfacesContext, isAccountHost } from '../../host-surfaces.js';
import { localizeError, preloadDictionaries, useLanguage, useTranslations } from '../../i18n/index.js';
import { isTenantHost, tenantUrl } from '../../lib/tenant.js';
import { CardTitle } from '../../theme.js';

const TenantNotFoundPage = () => {
  const t = useTranslations();
  return (
    <FocusCard eyebrow={t.tenantNotFound.eyebrow} data-testid="tenant-not-found">
      <CardTitle variant="h1">{t.tenantNotFound.title}</CardTitle>
      <Typography variant="body1" sx={{ mt: '1rem' }}>
        {t.tenantNotFound.body}
      </Typography>
      <Button
        component="a"
        href={tenantUrl('start')}
        variant="contained"
        fullWidth
        sx={{ mt: '1.5rem' }}
        data-testid="tenant-not-found-start"
      >
        {t.tenantNotFound.startCta}
      </Button>
      <Typography variant="caption" component="p" sx={{ mt: '1rem' }}>
        {t.tenantNotFound.hint}
      </Typography>
    </FocusCard>
  );
};

const isTenantNotFound = (error: unknown): boolean =>
  error instanceof ApiError && error.appError.code === 'tenant_not_found';

const useSettledOnce = (pending: boolean): boolean => {
  const [settled, setSettled] = useState(false);
  if (!pending && !settled) setSettled(true);
  return settled || !pending;
};

/**
 * Probes the public offer at SPA boot. On a tenant subdomain that fails to
 * resolve (`tenant_not_found`), a friendly 404 replaces the app instead of the
 * misleading login page; the apex picker and valid tenants render normally.
 * On workspace hosts it also holds the surfaces the host serves, so the router
 * is built only from their routes, and, where the host serves an account
 * surface, the first session answer so the app mounts with it instead of
 * asking again behind a second splash.
 */
export const TenantGate = ({
  children,
  hostname = window.location.hostname,
  pathname = window.location.pathname,
}: {
  children: ReactNode;
  hostname?: string;
  pathname?: string;
}) => {
  const t = useTranslations();
  const { explicitLanguage, setTenantDefaultLanguage, settledLanguages } = useLanguage();
  const queryClient = useQueryClient();
  const onTenantHost = isTenantHost(hostname);
  const onHomePath = pathname === '/';
  useEffect(() => {
    // Later session observers must reuse the gate's anonymous 401 instead of refetching it behind a second splash.
    if (onTenantHost) queryClient.setQueryDefaults(actions.me.queryKey, { retryOnMount: false });
  }, [onTenantHost, queryClient]);
  const offer = useQuery({ ...actions.publicOffer, enabled: onTenantHost });
  const surfaces = useQuery({ ...actions.publicSurfaces, enabled: onTenantHost });
  const accountHost = surfaces.isSuccess && isAccountHost(surfaces.data.surfaces);
  const session = useQuery({ ...actions.me, enabled: onTenantHost && accountHost });
  const sessionSettled = useSettledOnce(session.isPending);
  const defaultLanguage = offer.data?.tenant.defaultLanguage;
  const tenantLanguagePending =
    defaultLanguage !== undefined && explicitLanguage === undefined && !settledLanguages.includes(defaultLanguage);

  useEffect(() => {
    if (onTenantHost) void preloadDictionaries();
  }, [onTenantHost]);

  useEffect(() => {
    if (defaultLanguage !== undefined) setTenantDefaultLanguage(defaultLanguage);
  }, [defaultLanguage, setTenantDefaultLanguage]);

  useEffect(() => {
    if (onTenantHost && onHomePath) void queryClient.prefetchQuery(actions.publicNavigation);
  }, [onTenantHost, onHomePath, queryClient]);

  if (!onTenantHost) return <>{children}</>;
  if (
    offer.isPending ||
    surfaces.isPending ||
    tenantLanguagePending ||
    (offer.isSuccess && accountHost && !sessionSettled)
  ) {
    return (
      <BrandLoader
        caption={t.common.loading}
        surface={pathname.startsWith('/panel') ? 'theme' : 'member'}
        data-testid="tenant-gate-pending"
      />
    );
  }
  if (isTenantNotFound(offer.error) || isTenantNotFound(surfaces.error)) {
    return <TenantNotFoundPage />;
  }
  if (offer.isError || surfaces.isError) {
    const failed = offer.isError ? offer : surfaces;
    return (
      <BootErrorCard
        eyebrow={t.errors.bootEyebrow}
        title={t.errors.bootHeading}
        message={localizeError(failed.error, t)}
        retry={{ label: t.common.retry, onRetry: () => void failed.refetch() }}
        data-testid="tenant-gate-error"
      />
    );
  }
  return <HostSurfacesContext value={surfaces.data.surfaces}>{children}</HostSurfacesContext>;
};
