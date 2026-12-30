import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  IconButton,
  List,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Snackbar,
  Tabs,
  Tab,
  ThemeProvider,
  Tooltip,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { styled, useTheme } from '@mui/material/styles';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, notFound, Outlet, useLocation, useNavigate } from '@tanstack/react-router';

import { ApiError } from '#core/client/index.js';

import { DocumentTitleProvider } from '../../components/layout/document-title.js';
import { BuildStamp } from '../../components/ui/BuildStamp.js';
import { ColorSchemeSwitcher } from '../../components/ui/ColorSchemeSwitcher.js';
import { ManageAccountIcon } from '../../components/ui/ManageAccountIcon.js';
import { LogoImage } from '../../components/ui/LogoImage.js';
import { UserAvatar } from '../../components/ui/UserAvatar.js';
import { EmailLanguageSwitcher } from '../../EmailLanguageSwitcher.js';
import { NotificationBell } from '../../NotificationBell.js';
import { useChangeProposalSummary } from '../../notifications-data.js';
import { useSuppressGlobalChrome } from '../../components/ui/app-chrome.js';
import { actions } from '../../api.js';
import { hostRootRedirect, useHostSurfaces, useSurfaceLink, useSurfaceNavigate } from '../../host-surfaces.js';
import { AppShell, BrandLoader, StatusView } from '../../components/layout/index.js';
import { PageTabsProvider } from '../../components/layout/page-tabs.js';
import { localizePanelError, useTranslations, type Messages } from '../../i18n/index.js';
import { loginPathWithReturnTo, pathWithSearch } from '../../lib/auth-return.js';
import { forgetLoginIdentifier } from '../../lib/login-identifier.js';
import { publicAssetUrl } from '../../theme-public-asset.js';
import { deterministicHue } from '../../lib/hue.js';
import { withAccentTokens } from '../../theme-branding.js';
import { clearListLayoutCopies, useColorScheme } from '../../theme-mode.js';
import {
  AppBarTitle,
  createThemeForMode,
  Eyebrow,
  PanelNavItem,
  PanelTabCount,
  PanelTabsBar,
  VisuallyHidden,
  WrapAnywhereText,
} from '../../theme.js';
import { MenuIcon, MessagesIcon, ProductsIcon, SignOutIcon } from './panel-icons.js';
import { studioNavIcons } from './studio-nav-icons.js';
import { StudioRecoveryBanner } from './StudioRecoveryBanner.js';
import { useUnreachableStudioOrigin } from './studio-recovery.js';
import { CommandPalette } from './CommandPalette.js';
import { activeSubsection, groupedSubsections, studioDestinations, studioSection, studioSubsections } from './studio-navigation.js';
import { PanelContextProvider, usePanelContext, type PanelTenant } from './panel-context.js';

const roleLabel = (t: Messages, role: PanelTenant['staffRole']): string =>
  role === 'owner' ? t.tenant.roleOwner : role === 'admin' ? t.tenant.roleAdmin : t.tenant.roleMember;

const NavCountBadge = styled('span')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: theme.emberCta?.main ?? theme.palette.primary.main,
  color: theme.emberCta?.contrastText ?? theme.palette.primary.contrastText,
  borderRadius: '999px',
  minWidth: '18px',
  height: '18px',
  padding: '0 5px',
  fontSize: '0.6875rem',
  fontWeight: 600,
}));

const useOpenReportCount = () => {
  const openReports = useQuery(actions.reports({ status: 'open', limit: 1 }));
  const openDmReports = useQuery(actions.dmReports({ status: 'open', limit: 1 }));
  const count = openReports.isSuccess && openDmReports.isSuccess
    ? openReports.data.openCount + openDmReports.data.openCount
    : null;
  const failedQuery = openReports.isError ? openReports : openDmReports.isError ? openDmReports : null;
  return { count, failedQuery };
};

const PanelNav = ({ onNavigate }: { onNavigate: (to: string) => void }) => {
  const t = useTranslations();
  const { pathname } = useLocation();
  const { count, failedQuery } = useOpenReportCount();

  return (
    <List component="nav" aria-label={t.sections.aria} sx={{ px: '12px', py: '8px', display: 'flex', flexDirection: 'column', rowGap: '2px' }}>
      {studioDestinations(t).map(({ id, label, to }) => {
        const Icon = studioNavIcons[id];
        const active = studioSection(pathname) === id;
        return (
          <PanelNavItem key={id} data-testid={`section-${id}`} selected={active}
            aria-current={active ? 'page' : undefined} onClick={() => onNavigate(to)}>
            <ListItemIcon><Icon /></ListItemIcon>
            <ListItemText primary={label} />
            {id === 'spaces' && count !== null && count > 0 ? <NavCountBadge role="img" aria-label={t.reports.navBadge({ count })} data-testid="reports-open-count">{count}</NavCountBadge> : null}
          </PanelNavItem>
        );
      })}
      {failedQuery === null ? null : <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(failedQuery.error, t), retry: { label: t.common.retry, onRetry: () => void failedQuery.refetch() } }} />}
    </List>
  );
};

const SectionNavigation = () => {
  const t = useTranslations();
  const { pathname } = useLocation();
  const { tenant, emailVerified, impersonating } = usePanelContext();
  const owner = tenant.staffRole === 'owner';
  const summary = useChangeProposalSummary(owner && emailVerified && !impersonating);
  const section = studioSection(pathname);
  const destinations = section === null ? [] : studioSubsections(t)[section] ?? [];
  const marketingGroups = groupedSubsections(destinations);
  const activeMarketingGroup = marketingGroups.find((group) => activeSubsection(pathname, group) !== false) ?? [];
  const primaryDestinations = section === 'marketingCampaigns' ? marketingGroups.flatMap((group) => group.slice(0, 1)).map((destination) => ({
    ...destination,
    label: destination.id === 'forms' ? t.panel.marketingFormsGroup : destination.id === 'consents' ? t.panel.marketingLegalGroup : destination.label,
  })) : destinations;
  const primaryValue = section === 'marketingCampaigns' ? activeMarketingGroup[0]?.to ?? false : activeSubsection(pathname, destinations);
  const pending = summary.data?.pending ?? 0;
  const { count: openReportCount } = useOpenReportCount();
  const tabLabel = (id: string, label: string) => id === 'reports' && openReportCount !== null && openReportCount > 0
    ? <>{label}<PanelTabCount aria-hidden data-testid="reports-tab-count">{openReportCount}</PanelTabCount><VisuallyHidden>{t.reports.navBadge({ count: openReportCount })}</VisuallyHidden></>
    : label;
  const proposals = owner && ((section === 'dashboard' && pending > 0) || section === 'integrations' || section === 'settings');
  if (destinations.length === 0 && !proposals) return null;
  return <PanelTabsBar data-testid="section-tabs">
    {destinations.length === 0 ? null : <Tabs aria-label={t.panel.sectionNavigation} value={primaryValue} variant="scrollable" scrollButtons="auto">
      {primaryDestinations.map(({ id, label, to }) => <Tab key={id} component={Link} to={to} value={to} label={tabLabel(id, label)} />)}
    </Tabs>}
    {section === 'marketingCampaigns' && activeMarketingGroup.length > 1 ? <Tabs className="PanelTabs-secondary" aria-label={t.panel.marketingNavigation} value={activeSubsection(pathname, activeMarketingGroup)} variant="scrollable" scrollButtons="auto">
      {activeMarketingGroup.map(({ id, label, to }) => <Tab key={id} component={Link} to={to} value={to} label={label} />)}
    </Tabs> : null}
    {proposals ?
      <Button className="PanelTabs-aside" component={Link} to="/panel/proposals" data-testid="proposals-link">
        {t.sections.proposals}
        {section === 'dashboard' && pending > 0 ? <NavCountBadge data-testid="proposals-pending-count">{pending}</NavCountBadge> : null}
        {section === 'dashboard' && pending > 0 ? <VisuallyHidden>{t.changeProposals.navBadge({ count: pending })}</VisuallyHidden> : null}
      </Button> : null}
  </PanelTabsBar>;
};

const UserMenu = ({
  name,
  email,
  avatarUrl,
  role,
  onSignOut,
  pending,
}: {
  name: string;
  email: string;
  avatarUrl: string | null;
  role: PanelTenant['staffRole'];
  onSignOut: () => void;
  pending: boolean;
}) => {
  const t = useTranslations();
  const settings = useQuery(actions.tenantSettings);
  const messagesEnabled = settings.data?.settings.directMessagesEnabled !== false;
  const surfaceLink = useSurfaceLink();
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const open = Boolean(anchorEl);
  const memberAreaLinks = [
    { path: '/start', testId: 'user-menu-member-view', icon: <studioNavIcons.courses />, label: t.panel.memberView },
    { path: '/my/products', testId: 'user-menu-products', icon: <ProductsIcon />, label: t.student.myProducts },
    ...(messagesEnabled ? [{ path: '/messages', testId: 'user-menu-messages', icon: <MessagesIcon />, label: t.messages.navLabel }] : []),
    { path: '/account', testId: 'user-menu-account', icon: <ManageAccountIcon />, label: t.panel.myAccount },
  ];

  return (
    <>
      <Tooltip title={t.panel.accountMenu}>
        <IconButton
          color="inherit"
          edge="end"
          data-testid="user-menu"
          aria-label={t.panel.accountMenu}
          aria-haspopup="true"
          aria-expanded={open ? true : undefined}
          onClick={(event: MouseEvent<HTMLElement>) => setAnchorEl(event.currentTarget)}
          sx={{ minHeight: '48px', minWidth: '48px' }}
        >
          <UserAvatar name={name} email={email} imageUrl={avatarUrl} />
        </IconButton>
      </Tooltip>
      <Menu
        anchorEl={anchorEl}
        open={open}
        onClose={() => setAnchorEl(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{
          paper: { sx: { minWidth: '15rem', maxWidth: '20rem', mt: '0.35rem' } },
          list: { sx: { py: '0.35rem' } },
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem', px: '1rem', py: '0.75rem' }}>
          <UserAvatar name={name} email={email} imageUrl={avatarUrl} size="lg" />
          <Box sx={{ minWidth: 0 }}>
            <Eyebrow variant="overline" component="p">
              {t.panel.signedInAs}
            </Eyebrow>
            {name === '' ? null : (
              <Typography variant="body2" component="p" noWrap data-testid="user-menu-name">
                {name}
              </Typography>
            )}
            <WrapAnywhereText
              variant="caption"
              component="p"
              color="text.secondary"
              data-testid="user-menu-email"
            >
              {email}
            </WrapAnywhereText>
            <Chip variant="outlined" size="small" label={roleLabel(t, role)} sx={{ mt: '0.625rem' }} />
          </Box>
        </Box>
        <Divider />
        <Box sx={{ display: 'grid', gap: '0.5rem', px: '1rem', py: '0.75rem' }}>
          <EmailLanguageSwitcher />
          <ColorSchemeSwitcher compact />
        </Box>
        <Divider />
        {memberAreaLinks.map(({ path, testId, icon, label }) => {
          const to = surfaceLink(path);
          return to === null ? null : (
            <MenuItem
              key={path}
              component={Link}
              to={to}
              data-testid={testId}
              sx={{ minHeight: '44px', px: '1rem' }}
              onClick={() => setAnchorEl(null)}
            >
              <ListItemIcon>{icon}</ListItemIcon>
              <ListItemText primary={label} />
            </MenuItem>
          );
        })}
        <MenuItem
          data-testid="sign-out"
          disabled={pending}
          sx={{ minHeight: '44px', px: '1rem' }}
          onClick={() => {
            setAnchorEl(null);
            onSignOut();
          }}
        >
          <ListItemIcon>
            <SignOutIcon />
          </ListItemIcon>
          <ListItemText primary={t.tenant.signOut} />
        </MenuItem>
      </Menu>
    </>
  );
};

const PanelShell = ({ tenant, name, email, avatarUrl }: {
  tenant: PanelTenant;
  name: string;
  email: string;
  avatarUrl: string | null;
}) => {
  const t = useTranslations();
  const theme = useTheme();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isDesktop = useMediaQuery(theme.breakpoints.up('md'), { noSsr: true });
  const [mobileOpen, setMobileOpen] = useState(false);
  const memberView = useSurfaceLink()('/start');
  const showOverviewGlow = useLocation({ select: ({ pathname }) => pathname === '/panel' || pathname === '/panel/' });

  const signOut = useMutation({
    ...actions.signOut,
    onSuccess: async () => {
      forgetLoginIdentifier();
      clearListLayoutCopies();
      queryClient.clear();
      await navigate({ to: '/login' });
    },
  });

  const goTo = (to: string) => {
    setMobileOpen(false);
    void navigate({ to });
  };

  const nav = <PanelNav onNavigate={goTo} />;
  const unreachableStudioOrigin = useUnreachableStudioOrigin();

  return (
    <>
    <AppShell
      accentGlow={showOverviewGlow}
      isDesktop={isDesktop}
      mobileNavigationOpen={mobileOpen}
      onMobileNavigationClose={() => setMobileOpen(false)}
      mobileNavigationCloseLabel={t.panel.closeNavigation}
      navigation={nav}
      footer={(
        <BuildStamp />
      )}
      brand={
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
            px: '1.25rem',
            pt: '0.9rem',
            pb: '0.75rem',
          }}
        >
          <AppBarTitle component="span" noWrap data-testid="tenant-name">
            {tenant.name}
          </AppBarTitle>
          <LogoImage
            surface="appbar"
            src={publicAssetUrl(`/brand/together-horizontal-${theme.palette.mode}.svg`)}
            alt={t.common.appName}
            data-testid="panel-brand-lockup"
            sx={{ alignSelf: 'flex-start', opacity: 0.62 }}
          />
        </Box>
      }
      header={
        <>
          {isDesktop ? null : (
            <Tooltip title={t.panel.openNavigation}>
              <IconButton
                edge="start"
                color="inherit"
                data-testid="open-navigation"
                aria-label={t.panel.openNavigation}
                onClick={() => setMobileOpen(true)}
                sx={{ minHeight: '44px', minWidth: '44px' }}
              >
                <MenuIcon />
              </IconButton>
            </Tooltip>
          )}
          {isDesktop ? null : (
            <LogoImage
              surface="compact"
              src={publicAssetUrl('/brand/together-solo.svg')}
              alt={t.common.appName}
              data-testid="panel-mobile-mark"
              sx={{ flexShrink: 0 }}
            />
          )}
          <CommandPalette />
          <Box sx={{ flex: { xs: 'none', md: 1 } }} />
          {isDesktop && memberView !== null ? (
            <Tooltip title={t.panel.memberView}>
              <Button
                component={Link}
                to={memberView}
                color="inherit"
                size="small"
                startIcon={<studioNavIcons.courses />}
                data-testid="panel-member-view-link"
                sx={{ minHeight: '44px', flexShrink: 0 }}
              >
                {t.panel.memberView}
              </Button>
            </Tooltip>
          ) : null}
          <NotificationBell viewAllTo="/panel/notifications" />
          <UserMenu
            name={name}
            email={email}
            avatarUrl={avatarUrl}
            role={tenant.staffRole}
            pending={signOut.isPending}
            onSignOut={() => signOut.mutate()}
          />
        </>
      }
    >
      {unreachableStudioOrigin === null ? null : (
        <StudioRecoveryBanner unreachableOrigin={unreachableStudioOrigin} canChangeAddress={tenant.staffRole === 'owner'} />
      )}
      <PageTabsProvider tabs={<SectionNavigation />}>
        <Outlet />
      </PageTabsProvider>
    </AppShell>
    <Snackbar open={signOut.isError} autoHideDuration={6000} onClose={() => signOut.reset()}>
      <Alert severity="error" onClose={() => signOut.reset()}>{signOut.isError ? localizePanelError(signOut.error, t) : ''}</Alert>
    </Snackbar>
    </>
  );
};

const PanelErrorShell = ({ message, onRetry }: { message: string; onRetry: () => void }) => {
  const t = useTranslations();
  const theme = useTheme();
  const isDesktop = useMediaQuery(theme.breakpoints.up('md'), { noSsr: true });
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <AppShell
      isDesktop={isDesktop}
      mobileNavigationOpen={mobileOpen}
      onMobileNavigationClose={() => setMobileOpen(false)}
      mobileNavigationCloseLabel={t.panel.closeNavigation}
      state={{ kind: 'error', message, retry: { label: t.common.retry, onRetry } }}
      navigation={<List component="nav" aria-label={t.sections.aria} />}
      footer={(
        <BuildStamp />
      )}
      brand={
        <Box sx={{ display: 'flex', minWidth: 0, px: '1.25rem', pt: '0.9rem', pb: '0.75rem' }}>
          <LogoImage
            surface="appbar"
            src={publicAssetUrl(`/brand/together-horizontal-${theme.palette.mode}.svg`)}
            alt={t.common.appName}
            sx={{ alignSelf: 'flex-start', opacity: 0.62 }}
          />
        </Box>
      }
      header={
        <>
          {isDesktop ? null : (
            <Tooltip title={t.panel.openNavigation}>
              <IconButton
                edge="start"
                color="inherit"
                data-testid="open-navigation"
                aria-label={t.panel.openNavigation}
                onClick={() => setMobileOpen(true)}
                sx={{ minHeight: '44px', minWidth: '44px' }}
              >
                <MenuIcon />
              </IconButton>
            </Tooltip>
          )}
          <Box sx={{ flex: 1 }} />
        </>
      }
    />
  );
};

export const PanelLayout = () => {
  const navigate = useNavigate();
  const loginTarget = useLocation({ select: (location) =>
    /^\/panel(?:\/|$)/i.test(location.pathname)
      ? loginPathWithReturnTo(pathWithSearch(location))
      : null,
  });
  const t = useTranslations();
  const me = useQuery(actions.me);
  const { resolvedScheme } = useColorScheme();

  useSuppressGlobalChrome();

  const unauthorized = me.error instanceof ApiError && me.error.appError.code === 'unauthorized';
  const tenant = me.data?.tenant ?? null;
  const noTenant = me.isSuccess && !tenant;
  const memberOnly = tenant !== null && !tenant.staffRole;
  const startLeadsBackHere = hostRootRedirect(useHostSurfaces()) !== null;
  const surfaceNavigate = useSurfaceNavigate();

  useEffect(() => {
    if (unauthorized) {
      if (loginTarget !== null) void navigate({ href: loginTarget, replace: true });
      return;
    }
    if (noTenant && !startLeadsBackHere) surfaceNavigate('/');
    else if (memberOnly) surfaceNavigate('/my');
  }, [unauthorized, noTenant, startLeadsBackHere, memberOnly, loginTarget, navigate, surfaceNavigate]);

  const theme = useMemo(
    () => withAccentTokens(createThemeForMode('shadcn', tenant ? deterministicHue(tenant.slug) : 0, resolvedScheme, 'studio')),
    [tenant, resolvedScheme],
  );

  if (noTenant && startLeadsBackHere) throw notFound();
  if (me.isPending || unauthorized || noTenant || memberOnly) {
    return (
      <ThemeProvider theme={theme}>
        <BrandLoader caption={t.tenant.openingWorkspace} />
      </ThemeProvider>
    );
  }
  if (me.isError) {
    return (
      <ThemeProvider theme={theme}>
        <PanelErrorShell message={localizePanelError(me.error, t)} onRetry={() => void me.refetch()} />
      </ThemeProvider>
    );
  }
  if (!tenant || !tenant.staffRole) return null;

  return (
    <ThemeProvider theme={theme}>
      <DocumentTitleProvider tenantName={tenant.name} studio>
        <PanelContextProvider
          value={{ tenant, userId: me.data.userId, email: me.data.email, emailVerified: me.data.emailVerified, impersonating: me.data.impersonation !== null }}
        >
          <PanelShell
            tenant={tenant}
            name={me.data.name}
            email={me.data.email}
            avatarUrl={me.data.avatarUrl}
          />
        </PanelContextProvider>
      </DocumentTitleProvider>
    </ThemeProvider>
  );
};
