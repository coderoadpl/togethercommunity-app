import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  FormControl,
  FormLabel,
  List,
  ListItem,
  ListItemButton,
  OutlinedInput,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';

import { ApiError } from '#core/client/index.js';
import { slugify } from '#core/domain/index.js';

import { actions } from '../../api.js';
import { BootErrorCard } from '../../components/layout/BootErrorCard.js';
import { BrandLoader } from '../../components/layout/BrandLoader.js';
import { FocusCard } from '../../components/layout/FocusCard.js';
import { StatusView } from '../../components/layout/StatusView.js';
import { EmailVerificationStatus } from '../../components/ui/EmailVerificationStatus.js';
import { useToast } from '../../components/ui/Toast.js';
import { localizeError, localizePanelError, useLanguage, useTranslations } from '../../i18n/index.js';
import { hasConfiguredBaseDomain, isTenantHost, tenantUrl } from '../../lib/tenant.js';
import { CardTitle, TenantListItemText } from '../../theme.js';
import { PLATFORM_SIGN_IN_CLIENTS_PATH } from '../../lib/auth-return.js';
import { PlatformDataReset } from './PlatformDataReset.js';

/**
 * `renderAnonymousHome` is injected by the route: the anonymous surface lives in the
 * member feature, which this feature may not import directly.
 */
export const TenantHomePage = ({
  renderAnonymousHome,
  hostname = window.location.hostname,
  openTenant = (url) => { window.location.assign(url); },
}: { renderAnonymousHome?: (visitorEmail: string | null) => ReactNode; hostname?: string; openTenant?: (url: string) => void } = {}) => {
  const navigate = useNavigate();
  const t = useTranslations();
  const onTenantHost = isTenantHost(hostname);
  // On a tenant host TenantGate already holds the first session answer; an anonymous
  // 401 must not refetch on mount, or the home would flash a second splash.
  const me = useQuery({ ...actions.me, retryOnMount: !onTenantHost });

  const unauthorized = me.error instanceof ApiError && me.error.appError.code === 'unauthorized';
  const tenant = me.data?.tenant ?? null;
  const staff = tenant !== null && tenant.staffRole !== null;
  const memberOnly = tenant !== null && tenant.staffRole === null;
  const visitorEmail = me.data?.tenantAccess === 'none' ? me.data.email : null;
  const anonymousTenantHome =
    (unauthorized || visitorEmail !== null)
    && tenant === null && renderAnonymousHome !== undefined && onTenantHost;

  useEffect(() => {
    if (unauthorized && !anonymousTenantHome) void navigate({ to: '/login' });
    else if (tenant !== null) void navigate({ to: '/start' });
  }, [unauthorized, anonymousTenantHome, tenant, navigate]);

  if (me.isPending) {
    return <BrandLoader caption={t.common.loading} surface={onTenantHost ? 'member' : 'theme'} />;
  }
  if (anonymousTenantHome && renderAnonymousHome !== undefined) {
    return <>{renderAnonymousHome(visitorEmail)}</>;
  }
  if (unauthorized || staff || memberOnly) return null;
  if (me.isError) {
    return (
      <BootErrorCard
        eyebrow={t.errors.bootEyebrow}
        title={t.errors.bootHeading}
        message={localizeError(me.error, t)}
        retry={{ label: t.common.retry, onRetry: () => void me.refetch() }}
        data-testid="tenant-home-error"
      />
    );
  }

  return (
    <PickTenant
      account={{ email: me.data.email, emailVerified: me.data.emailVerified }}
      openTenant={openTenant}
    />
  );
};

const PickTenant = ({
  account,
  openTenant,
}: {
  account: { email: string; emailVerified: boolean };
  openTenant: (url: string) => void;
}) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const toast = useToast();
  const tenants = useQuery(actions.tenants);
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [slugInput, setSlugInput] = useState('');
  const slugPreview = slugInput || slugify(name);

  const createTenant = useMutation({
    ...actions.createTenant,
    onSuccess: async (data) => {
      if (hasConfiguredBaseDomain()) {
        openTenant(tenantUrl(data.tenant.slug));
      } else {
        await queryClient.invalidateQueries();
      }
    },
  });
  const resendVerification = useMutation({
    ...actions.sendVerificationEmail,
    onSuccess: () => {
      toast.success(t.emailVerification.sent);
    },
    onError: () => {
      toast.error(t.emailVerification.providerError);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    createTenant.mutate({ name, slug: slugPreview });
  };
  const slugReserved =
    typeof createTenant.error === 'object' &&
    createTenant.error !== null &&
    'appError' in createTenant.error &&
    typeof createTenant.error.appError === 'object' &&
    createTenant.error.appError !== null &&
    'code' in createTenant.error.appError &&
    createTenant.error.appError.code === 'slug_reserved';

  return (
    <FocusCard eyebrow={t.tenant.eachOwnDomain} width="wide">
        <CardTitle variant="h1">{t.tenant.choose}</CardTitle>
        <Typography variant="body1" sx={{ mt: '0.75rem' }}>
          {t.tenant.welcome}
        </Typography>
        {tenants.isPending ? (
          <Typography variant="h2" component="p" sx={{ py: 2 }}>
            {t.tenant.loading}
          </Typography>
        ) : null}
        {tenants.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(tenants.error, t), retry: { label: t.common.retry, onRetry: () => void tenants.refetch() } }} /> : null}
        <List sx={{ mt: '1.2rem' }} disablePadding>
          {[...(tenants.data?.tenants.map(({ tenant }) => tenant) ?? []), ...(tenants.data?.memberTenants ?? [])].map((community) => (
            <ListItem key={community.id} disablePadding>
              <ListItemButton component="a" href={tenantUrl(community.slug)} sx={{ px: '0.3rem' }}>
                <TenantListItemText
                  primary={community.name}
                  secondary={tenantUrl(community.slug)}
                  slotProps={{ secondary: { variant: 'caption' } }}
                />
              </ListItemButton>
            </ListItem>
          ))}
        </List>
        {!account.emailVerified ? (
          <Box sx={{ mt: '1.5rem' }}>
            <EmailVerificationStatus
              email={account.email}
              emailVerified={false}
              resendPending={resendVerification.isPending}
              onResend={() => resendVerification.mutate({
                email: account.email,
                callbackURL: new URL('/login?verification=verified', window.location.origin).toString(),
                language,
              })}
            />
          </Box>
        ) : null}
        {tenants.data?.dataResetEnvironment == null ? null : (
          <PlatformDataReset environment={tenants.data.dataResetEnvironment} />
        )}
        {tenants.data?.canManageSignInClients === true && tenants.data.oidcIssuerOrigin !== undefined
          ? <Button href={new URL(PLATFORM_SIGN_IN_CLIENTS_PATH, tenants.data.oidcIssuerOrigin).toString()}>{t.tenant.signInClientApprovals}</Button> : null}
        {tenants.data?.canCreateTenant ? (
          <Box component="form" onSubmit={submit} sx={{ mt: '1.5rem', display: 'grid', gap: '1rem' }}>
          <Typography variant="h2" component="h2">
            {t.tenant.create}
          </Typography>
          <FormControl fullWidth>
            <FormLabel htmlFor="tenant-name">{t.tenant.nameLabel}</FormLabel>
            <OutlinedInput
              id="tenant-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </FormControl>
          <FormControl fullWidth>
            <FormLabel htmlFor="tenant-slug">{t.tenant.slugLabel}</FormLabel>
            <OutlinedInput
              id="tenant-slug"
              value={slugInput}
              placeholder={slugPreview}
              onChange={(event) => setSlugInput(event.target.value)}
            />
          </FormControl>
          <Typography variant="caption" component="p">
            {slugPreview ? tenantUrl(slugPreview) : t.tenant.enterNameToPreview}
          </Typography>
          {slugReserved ? (
            <Typography color="error" variant="caption" component="p">
              {t.errors.messageSlugReserved({ slug: slugPreview })}
            </Typography>
          ) : null}
          <Button type="submit" variant="contained" disabled={createTenant.isPending || !slugPreview}>
            {createTenant.isPending ? t.tenant.creating : t.tenant.createButton}
          </Button>
          {createTenant.isError ? (
            <Alert severity="error">{localizePanelError(createTenant.error, t)}</Alert>
          ) : null}
          </Box>
        ) : null}
    </FocusCard>
  );
};
