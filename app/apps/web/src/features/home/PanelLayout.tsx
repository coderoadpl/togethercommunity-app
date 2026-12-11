import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Collapse,
  Divider,
  IconButton,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Snackbar,
  SvgIcon,
  ThemeProvider,
  Tooltip,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { styled, useTheme } from '@mui/material/styles';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router';
import { z } from 'zod';

import { ApiError } from '#core/client/index.js';

import { DocumentTitleProvider } from '../../components/layout/document-title.js';
import { useTenantBranding } from '../../branding.js';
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
import { AppShell, BrandLoader, StatusView } from '../../components/layout/index.js';
import { localizePanelError, useTranslations, type Messages } from '../../i18n/index.js';
import { loginPathWithReturnTo, pathWithSearch } from '../../lib/auth-return.js';
import { forgetLoginIdentifier } from '../../lib/login-identifier.js';
import { publicAssetUrl } from '../../theme-public-asset.js';
import { deterministicHue } from '../../lib/hue.js';
import { applyBranding } from '../../theme-branding.js';
import { clearListLayoutCopies, persistedJsonPreference, useColorScheme } from '../../theme-mode.js';
import {
  AppBarTitle,
  createThemeForMode,
  Eyebrow,
  PanelNavItem,
  VisuallyHidden,
  WrapAnywhereText,
} from '../../theme.js';
import {
  CouponsIcon,
  CoursesIcon,
  DashboardIcon,
  IntegrationsIcon,
  LessonsIcon,
  MarketingActivityIcon,
  MarketingCampaignsIcon,
  MarketingContactsIcon,
  MarketingListsIcon,
  MarketingConsentsIcon,
  MarketingDocumentsIcon,
  MarketingFormsIcon,
  MarketingLayoutsIcon,
  MarketingSendsIcon,
  MembersIcon,
  MenuIcon,
  MessagesIcon,
  ProductsIcon,
  ProposalsIcon,
  ReportsIcon,
  SalesIcon,
  SettingsIcon,
  SignOutIcon,
  SpacesIcon,
} from './panel-icons.js';
import { PanelContextProvider, usePanelContext, type PanelTenant } from './panel-context.js';

type PanelSection =
  | 'dashboard'
  | 'products'
  | 'courses'
  | 'lessons'
  | 'members'
  | 'reports'
  | 'proposals'
  | 'spaces'
  | 'sales'
  | 'coupons'
  | 'integrations'
  | 'marketingActivity'
  | 'marketingSends'
  | 'marketingContacts'
  | 'marketingLists'
  | 'surveys'
  | 'marketingForms'
  | 'marketingCampaigns'
  | 'marketingConsents'
  | 'marketingDocuments'
  | 'marketingLayouts'
  | 'settings';

interface SectionDescriptor {
  id: PanelSection;
  to: string;
  exact?: boolean;
}

interface NavCount {
  value: number;
  testId: string;
  label?: string;
}

type NavigationGroupId =
  | 'content'
  | 'offer'
  | 'community'
  | 'sales'
  | 'marketing';

interface NavigationGroupDescriptor {
  id: NavigationGroupId;
  sections: SectionDescriptor[];
}

const navigationGroupStateSchema = z.object({
  content: z.boolean(),
  offer: z.boolean(),
  community: z.boolean(),
  sales: z.boolean(),
  marketing: z.boolean(),
});

type NavigationGroupState = z.infer<typeof navigationGroupStateSchema>;

const defaultNavigationGroupState: NavigationGroupState = {
  content: true,
  offer: true,
  community: true,
  sales: true,
  marketing: false,
};

const navigationGroupPreference = persistedJsonPreference(
  'together-nav-groups',
  (value) => {
    const result = navigationGroupStateSchema.safeParse(value);
    return result.success ? result.data : undefined;
  },
  defaultNavigationGroupState,
);

const hasProposalsMemory = (tenantId: string) => persistedJsonPreference(
  `together-has-proposals-${tenantId}`,
  (value) => {
    const result = z.boolean().safeParse(value);
    return result.success ? result.data : undefined;
  },
  false,
);

const proposalsPath = '/panel/proposals';

const overviewDescriptor: SectionDescriptor = { id: 'dashboard', to: '/panel', exact: true };
const integrationsDescriptor: SectionDescriptor = { id: 'integrations', to: '/panel/integrations' };
const settingsDescriptor: SectionDescriptor = { id: 'settings', to: '/panel/settings' };

const sectionDescriptors: NavigationGroupDescriptor[] = [
  {
    id: 'content',
    sections: [
      { id: 'courses', to: '/panel/courses' },
      { id: 'lessons', to: '/panel/lessons' },
    ],
  },
  {
    id: 'offer',
    sections: [
      { id: 'products', to: '/panel/products' },
      { id: 'proposals', to: proposalsPath },
      { id: 'coupons', to: '/panel/sales/coupons' },
    ],
  },
  {
    id: 'community',
    sections: [
      { id: 'members', to: '/panel/members' },
      { id: 'spaces', to: '/panel/spaces' },
      { id: 'reports', to: '/panel/reports' },
    ],
  },
  {
    id: 'sales',
    sections: [
      { id: 'sales', to: '/panel/sales' },
    ],
  },
  {
    id: 'marketing',
    sections: [
      { id: 'marketingContacts', to: '/panel/marketing/contacts' },
      { id: 'surveys', to: '/panel/marketing/surveys' },
      { id: 'marketingForms', to: '/panel/marketing/forms' },
      { id: 'marketingLists', to: '/panel/marketing/lists' },
      { id: 'marketingCampaigns', to: '/panel/marketing/campaigns' },
      { id: 'marketingActivity', to: '/panel/marketing/activity' },
      { id: 'marketingSends', to: '/panel/marketing/sends' },
      { id: 'marketingLayouts', to: '/panel/marketing/layouts' },
      { id: 'marketingConsents', to: '/panel/marketing/consents' },
      { id: 'marketingDocuments', to: '/panel/marketing/documents' },
    ],
  },
];

const roleLabel = (t: Messages, role: PanelTenant['staffRole']): string =>
  role === 'owner' ? t.tenant.roleOwner : role === 'admin' ? t.tenant.roleAdmin : t.tenant.roleMember;

const isActive = (pathname: string, to: string, exact: boolean): boolean =>
  to === '/panel/sales' && pathname.startsWith('/panel/sales/coupons')
    ? false
    : exact
      ? pathname === to || pathname === `${to}/`
      : pathname === to || pathname.startsWith(`${to}/`);

const SectionIcon = ({ id }: { id: PanelSection }) => {
  switch (id) {
    case 'dashboard':
      return <DashboardIcon />;
    case 'products':
      return <ProductsIcon />;
    case 'courses':
      return <CoursesIcon />;
    case 'lessons':
      return <LessonsIcon />;
    case 'members':
      return <MembersIcon />;
    case 'reports':
      return <ReportsIcon />;
    case 'proposals':
      return <ProposalsIcon />;
    case 'spaces':
      return <SpacesIcon />;
    case 'sales':
      return <SalesIcon />;
    case 'coupons':
      return <CouponsIcon />;
    case 'integrations':
      return <IntegrationsIcon />;
    case 'marketingActivity':
      return <MarketingActivityIcon />;
    case 'marketingSends':
      return <MarketingSendsIcon />;
    case 'marketingContacts':
      return <MarketingContactsIcon />;
    case 'surveys':
    case 'marketingForms':
      return <MarketingFormsIcon />;
    case 'marketingLists':
      return <MarketingListsIcon />;
    case 'marketingCampaigns':
      return <MarketingCampaignsIcon />;
    case 'marketingConsents':
      return <MarketingConsentsIcon />;
    case 'marketingDocuments':
      return <MarketingDocumentsIcon />;
    case 'marketingLayouts':
      return <MarketingLayoutsIcon />;
    case 'settings':
      return <SettingsIcon />;
  }
};

const ExpandIcon = ({ expanded }: { expanded: boolean }) => (
  <SvgIcon
    fontSize="small"
    aria-hidden
    viewBox="0 0 24 24"
    sx={{ transform: expanded ? 'rotate(180deg)' : 'none', transition: 'transform 150ms ease' }}
  >
    <path d="M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z" />
  </SvgIcon>
);

const NavCountBadge = styled('span')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: theme.palette.text.primary,
  color: theme.palette.background.default,
  borderRadius: '999px',
  minWidth: '18px',
  height: '18px',
  padding: '0 5px',
  fontSize: '0.6875rem',
  fontWeight: 600,
}));

const navigationGroupHeaderSx = {
  alignItems: 'center',
  display: 'flex',
  minHeight: '2rem',
  mt: '0.5rem',
  px: '1rem',
  py: 0,
};

const NavigationGroupLabel = ({ label }: { label: string }) => (
  <Typography variant="overline" component="span">
    {label}
  </Typography>
);

const NavigationItem = ({
  descriptor,
  pathname,
  onNavigate,
  count,
  grouped = true,
}: {
  descriptor: SectionDescriptor;
  pathname: string;
  onNavigate: (to: string) => void;
  count?: NavCount | undefined;
  grouped?: boolean;
}) => {
  const t = useTranslations();
  const { id, to, exact } = descriptor;
  const active = isActive(pathname, to, exact ?? false);

  return (
    <PanelNavItem
      data-testid={`section-${id}`}
      selected={active}
      aria-current={active ? 'page' : undefined}
      onClick={() => onNavigate(to)}
      sx={{ pl: grouped ? '1rem' : undefined }}
    >
      <ListItemIcon>
        <SectionIcon id={id} />
      </ListItemIcon>
      <ListItemText primary={t.sections[id]} />
      {count === undefined ? null : (
        <>
          <NavCountBadge data-testid={count.testId} aria-hidden={count.label === undefined ? undefined : true}>
            {count.value}
          </NavCountBadge>
          {count.label === undefined ? null : <VisuallyHidden>{count.label}</VisuallyHidden>}
        </>
      )}
    </PanelNavItem>
  );
};

const PanelNav = ({ onNavigate }: { onNavigate: (to: string) => void }) => {
  const t = useTranslations();
  const { pathname } = useLocation();
  const openReports = useQuery(actions.reports({ status: 'open', limit: 1 }));
  const openDmReports = useQuery(actions.dmReports({ status: 'open', limit: 1 }));
  const openReportCount = openReports.data === undefined && openDmReports.data === undefined
    ? undefined
    : (openReports.data?.openCount ?? 0) + (openDmReports.data?.openCount ?? 0);
  const failedReportQuery = openReports.isError ? openReports : openDmReports.isError ? openDmReports : null;
  const { tenant, emailVerified, impersonating = false } = usePanelContext();
  const owner = tenant.staffRole === 'owner';
  const decidingOwner = owner && emailVerified && !impersonating;
  const proposalSummary = useChangeProposalSummary(decidingOwner);
  const pendingProposals = decidingOwner ? proposalSummary.data?.pending ?? 0 : 0;
  const proposalsMemory = useMemo(() => hasProposalsMemory(tenant.id), [tenant.id]);
  const rememberedHasProposals = useMemo(() => proposalsMemory.load(), [proposalsMemory]);
  const answeredHasProposals = decidingOwner ? proposalSummary.data?.hasProposals : undefined;
  useEffect(() => {
    if (answeredHasProposals !== undefined) proposalsMemory.save(answeredHasProposals);
  }, [answeredHasProposals, proposalsMemory]);
  const showProposals = owner
    && ((answeredHasProposals ?? rememberedHasProposals) || isActive(pathname, proposalsPath, false));
  const counts: Partial<Record<PanelSection, NavCount>> = {
    ...(openReportCount === undefined ? {} : { reports: { value: openReportCount, testId: 'reports-open-count' } }),
    ...(pendingProposals === 0 ? {} : {
      proposals: { value: pendingProposals, testId: 'proposals-pending-count', label: t.changeProposals.navBadge({ count: pendingProposals }) },
    }),
  };
  const visible = (descriptor: SectionDescriptor): boolean => descriptor.id !== 'proposals' || showProposals;
  const [groupState, setGroupState] = useState<NavigationGroupState>(navigationGroupPreference.load);

  const toggleGroup = (groupId: NavigationGroupId) => {
    const next = { ...groupState, [groupId]: !groupState[groupId] };
    navigationGroupPreference.save(next);
    setGroupState(next);
  };

  return (
    <List component="nav" aria-label={t.sections.aria} sx={{ px: '0.6rem', py: '0.5rem' }}>
      <NavigationItem
        descriptor={overviewDescriptor}
        pathname={pathname}
        onNavigate={onNavigate}
        grouped={false}
      />
      {sectionDescriptors.map((group) => {
        const active = group.sections.some((descriptor) =>
          isActive(pathname, descriptor.to, descriptor.exact ?? false));
        const expanded = active || groupState[group.id];
        const controlsId = `panel-navigation-${group.id}`;

        return (
          <Box component="li" key={group.id} sx={{ listStyle: 'none' }}>
            <ListItemButton
              data-testid={`group-${group.id}`}
              aria-expanded={expanded}
              aria-controls={controlsId}
              onClick={() => toggleGroup(group.id)}
              sx={navigationGroupHeaderSx}
            >
              <NavigationGroupLabel label={t.navigationGroups[group.id]} />
              <ExpandIcon expanded={expanded} />
            </ListItemButton>
            <Collapse in={expanded} timeout="auto" unmountOnExit>
              <List
                component="div"
                disablePadding
                id={controlsId}
              >
                {group.sections.filter(visible).map((descriptor) => (
                  <NavigationItem
                    key={descriptor.id}
                    descriptor={descriptor}
                    pathname={pathname}
                    onNavigate={onNavigate}
                    count={counts[descriptor.id]}
                  />
                ))}
              </List>
            </Collapse>
          </Box>
        );
      })}
      <Divider component="li" sx={{ mt: '0.75rem', mb: '0.5rem' }} />
      <NavigationItem
        descriptor={integrationsDescriptor}
        pathname={pathname}
        onNavigate={onNavigate}
        grouped={false}
      />
      <NavigationItem
        descriptor={settingsDescriptor}
        pathname={pathname}
        onNavigate={onNavigate}
        grouped={false}
      />
      {failedReportQuery === null ? null : (
        <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(failedReportQuery.error, t), retry: { label: t.common.retry, onRetry: () => void failedReportQuery.refetch() } }} />
      )}
    </List>
  );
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
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const open = Boolean(anchorEl);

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
        <Box sx={{ display: { xs: 'grid', sm: 'none' }, gap: '0.5rem', px: '1rem', py: '0.75rem' }}>
          <EmailLanguageSwitcher />
          <ColorSchemeSwitcher compact />
        </Box>
        <Divider sx={{ display: { xs: 'block', sm: 'none' } }} />
        <MenuItem
          component={Link}
          to="/start"
          data-testid="user-menu-member-view"
          sx={{ minHeight: '44px', px: '1rem' }}
          onClick={() => setAnchorEl(null)}
        >
          <ListItemIcon><CoursesIcon /></ListItemIcon>
          <ListItemText primary={t.panel.memberView} />
        </MenuItem>
        <MenuItem
          component={Link}
          to="/my/products"
          data-testid="user-menu-products"
          sx={{ minHeight: '44px', px: '1rem' }}
          onClick={() => setAnchorEl(null)}
        >
          <ListItemIcon>
            <ProductsIcon />
          </ListItemIcon>
          <ListItemText primary={t.student.myProducts} />
        </MenuItem>
        {messagesEnabled ? (
          <MenuItem
            component={Link}
            to="/messages"
            data-testid="user-menu-messages"
            sx={{ minHeight: '44px', px: '1rem' }}
            onClick={() => setAnchorEl(null)}
          >
            <ListItemIcon>
              <MessagesIcon />
            </ListItemIcon>
            <ListItemText primary={t.messages.navLabel} />
          </MenuItem>
        ) : null}
        <MenuItem
          component={Link}
          to="/account"
          data-testid="user-menu-account"
          sx={{ minHeight: '44px', px: '1rem' }}
          onClick={() => setAnchorEl(null)}
        >
          <ListItemIcon>
            <ManageAccountIcon />
          </ListItemIcon>
          <ListItemText primary={t.panel.myAccount} />
        </MenuItem>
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

  return (
    <>
    <AppShell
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
            <AppBarTitle component="span" noWrap>
              {tenant.name}
            </AppBarTitle>
          )}
          <Box sx={{ flex: 1 }} />
          <Tooltip title={t.panel.memberView}>
            <Button
              component={Link}
              to="/start"
              color="inherit"
              size="small"
              startIcon={<CoursesIcon />}
              aria-label={t.panel.memberView}
              data-testid="panel-member-view-link"
              sx={{
                minHeight: '44px', minWidth: '44px', flexShrink: 0,
                '& .MuiButton-startIcon': { mr: { xs: 0, sm: '8px' }, ml: { xs: 0, sm: '-2px' } },
              }}
            >
              <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                {t.panel.memberView}
              </Box>
            </Button>
          </Tooltip>
          <Box
            sx={{ display: { xs: 'none', sm: 'flex' }, alignItems: 'center', gap: '0.75rem' }}
          >
            <ColorSchemeSwitcher compact />
            <EmailLanguageSwitcher />
          </Box>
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
      <Outlet />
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
    location.pathname === '/panel' || location.pathname.startsWith('/panel/')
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

  useEffect(() => {
    if (unauthorized) {
      if (loginTarget !== null) void navigate({ href: loginTarget, replace: true });
      return;
    }
    if (noTenant) void navigate({ to: '/' });
    else if (memberOnly) void navigate({ to: '/my' });
  }, [unauthorized, noTenant, memberOnly, loginTarget, navigate]);

  const branding = useTenantBranding();
  const theme = useMemo(
    () => applyBranding(
      createThemeForMode('shadcn', tenant ? deterministicHue(tenant.slug) : 0, resolvedScheme, 'studio'),
      branding,
    ),
    [tenant, branding, resolvedScheme],
  );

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
