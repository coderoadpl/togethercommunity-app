import { lazy, Suspense, useState, type FormEvent, type SyntheticEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  MenuItem,
  Link,
  Chip,
  useMediaQuery,
  useTheme,
  OutlinedInput,
  Select,
  Stack,
  Switch,
  Tab,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link as RouterLink, Navigate, useNavigate, useRouterState } from '@tanstack/react-router';
import {
  DEFAULT_LANGUAGE,
  languageOrDefault,
  LANGUAGES,
} from '#core/domain/index.js';
import type {
  Language,
} from '#core/domain/index.js';
import { actions } from '../../../api.js';
import { PanelPage, SectionCard, StatusView } from '../../../components/layout/index.js';
import { EmailVerificationStatus } from '../../../components/ui/EmailVerificationStatus.js';
import { useToast, useToastOutcome } from '../../../components/ui/Toast.js';
import { localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import {
  BUILD_SHA,
  BUILD_VERSION,
  isBuildMismatch,
  shortSha,
} from '../../../lib/build-info.js';
import { SegmentedTabs, SettingsLayout, SettingsNavTabs } from '../../../theme.js';
import { usePanelContext } from '../panel-context.js';
import { settingsNavIcons } from '../studio-nav-icons.js';
import { AnalyticsSettingsPanel } from './AnalyticsSettingsPanel.js';
import { ShippingSettingsPanel } from './ShippingSettingsPanel.js';
import { CheckoutReturnSettingsCard } from './CheckoutReturnSettingsCard.js';
import { TenantAuditLogSection } from '../members/TenantAuditLogSection.js';
import { TeamSettingsPanel } from './TeamSettingsPanel.js';
import { InvoiceSettingsPanel } from './InvoiceSettingsPanel.js';
import { BrandingSettingsPanel } from './BrandingSettingsPanel.js';
import { SecurityPanel } from './SecurityPanel.js';
import { TenantDomainsPanel } from './TenantDomainsPanel.js';
import { hasFields, useEditedFields } from './use-edited-fields.js';

const SurfacesSettingsCard = lazy(async () => ({ default: (await import('./SurfacesSettingsCard.js')).SurfacesSettingsCard }));
const StorefrontSettingsCard = lazy(async () => ({ default: (await import('./StorefrontSettingsCard.js')).StorefrontSettingsCard }));

const trimmedOrNull = (value: string): string | null => value.trim() || null;

const signInNoticeUpdate = (fields: { enabled: boolean; text: string }) => ({ enabled: fields.enabled, text: fields.text.trim() });

const emailLanguageUpdate = ({ defaultLanguage }: { defaultLanguage: Language | undefined }) => ({ defaultLanguage });

type SettingsSection = 'platform' | 'brand' | 'sales-invoicing' | 'shipping' | 'legal' | 'analytics' | 'addresses' | 'security' | 'diagnostics';

const settingsSectionFromHash = (hash: string): SettingsSection => {
  switch (hash.replace(/^#/, '')) {
    case 'legal':
      return 'legal';
    case 'brand':
    case 'branding':
      return 'brand';
    case 'analytics':
      return 'analytics';
    case 'shipping':
      return 'shipping';
    case 'team':
    case 'team-activity':
    case 'security':
    case 'email-verification':
      return 'security';
    case 'diagnostics':
    case 'build':
      return 'diagnostics';
    case 'sales-invoicing':
    case 'invoice':
      return 'sales-invoicing';
    case 'addresses':
    case 'domains':
    case 'surfaces':
    case 'storefront':
      return 'addresses';
    case 'platform':
    case 'company':
    case 'support':
    case 'public-access':
    default:
      return 'platform';
  }
};

type SecurityTab = 'people' | 'account' | 'activity';

const SECURITY_TAB_HASH: Record<SecurityTab, string> = { people: 'team', account: 'security', activity: 'team-activity' };

const securityTabFromHash = (hash: string): SecurityTab | null => {
  switch (hash.replace(/^#/, '')) {
    case 'team':
      return 'people';
    case 'team-activity':
      return 'activity';
    case 'security':
    case 'email-verification':
      return 'account';
    default:
      return null;
  }
};

const isRetiredBillingHash = (hash: string): boolean => hash.replace(/^#/, '') === 'billing';

const SignInNoticeSettingsPanel = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const stored = settings.data?.settings.signInNotice ?? { enabled: false, text: '' };
  const update = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
      await queryClient.invalidateQueries(actions.publicOfferInvalidates());
    },
  });
  const { value, edited, edit, clearSubmitted } = useEditedFields(stored, signInNoticeUpdate, update.isPending);
  const unavailable = !settings.isSuccess || update.isPending;
  useToastOutcome(update.isSuccess, t.common.saved, update.error === null ? null : localizePanelError(update.error, t));
  return (
    <SectionCard
      title={t.signInNoticeSettings.heading}
      actions={canEdit ? <Button type="submit" variant="contained" disabled={unavailable}>{t.signInNoticeSettings.save}</Button> : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (hasFields(edited)) update.mutate({ signInNotice: edited }, { onSuccess: clearSubmitted });
      }}
    >
      <FormControlLabel
        label={t.signInNoticeSettings.enabled}
        control={<Switch checked={value.enabled} disabled={!canEdit || unavailable} onChange={(_, enabled) => edit({ enabled })} />}
      />
      <FormControl fullWidth>
        <FormLabel htmlFor="sign-in-notice-text">{t.signInNoticeSettings.label}</FormLabel>
        <OutlinedInput
          id="sign-in-notice-text"
          multiline
          minRows={3}
          value={value.text}
          disabled={!canEdit || unavailable}
          inputProps={{ maxLength: 600, 'aria-describedby': 'sign-in-notice-helper sign-in-notice-counter' }}
          onChange={(event) => edit({ text: event.target.value })}
        />
        <FormHelperText id="sign-in-notice-helper">{t.signInNoticeSettings.helper}</FormHelperText>
        <FormHelperText id="sign-in-notice-counter">{t.signInNoticeSettings.counter({ count: value.text.length })}</FormHelperText>
      </FormControl>
    </SectionCard>
  );
};

const supportUpdate = (fields: { supportEmail: string; supportUrl: string }) => ({
  supportEmail: trimmedOrNull(fields.supportEmail),
  supportUrl: trimmedOrNull(fields.supportUrl),
});

const SupportSettingsPanel = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const stored = {
    supportEmail: settings.data?.settings.supportEmail ?? '',
    supportUrl: settings.data?.settings.supportUrl ?? '',
  };
  const update = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
    },
  });
  const { value, edited, edit, clearSubmitted } = useEditedFields(stored, supportUpdate, update.isPending);
  const disabled = !canEdit || !settings.isSuccess;
  useToastOutcome(
    update.isSuccess,
    t.common.saved,
    update.error === null ? null : localizePanelError(update.error, t),
  );
  return (
    <SectionCard
      title={t.support.settingsHeading}
      description={t.support.settingsIntro}
      actions={canEdit ? (
        <Button type="submit" variant="contained" disabled={update.isPending || !settings.isSuccess}>
          {t.support.save}
        </Button>
      ) : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (hasFields(edited)) update.mutate(edited, { onSuccess: clearSubmitted });
      }}
    >
      <FormControl fullWidth>
        <FormLabel htmlFor="support-email">{t.support.emailLabel}</FormLabel>
        <OutlinedInput
          id="support-email"
          type="email"
          value={value.supportEmail}
          disabled={disabled}
          onChange={(event) => edit({ supportEmail: event.target.value })}
        />
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="support-url">{t.support.urlLabel}</FormLabel>
        <OutlinedInput
          id="support-url"
          type="url"
          value={value.supportUrl}
          disabled={disabled}
          onChange={(event) => edit({ supportUrl: event.target.value })}
        />
      </FormControl>
    </SectionCard>
  );
};

const EmailLanguageSettingsPanel = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const update = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
    },
  });
  const { value, edited, edit, clearSubmitted } = useEditedFields({ defaultLanguage: settings.data?.settings.defaultLanguage }, emailLanguageUpdate, update.isPending);
  const unavailable = !settings.isSuccess || update.isPending;
  useToastOutcome(
    update.isSuccess,
    t.common.saved,
    update.error === null ? null : localizePanelError(update.error, t),
  );
  return (
    <SectionCard
      title={t.emailLanguageSettings.heading}
      description={t.emailLanguageSettings.intro}
      actions={canEdit ? (
        <Button type="submit" variant="contained" disabled={unavailable}>
          {t.emailLanguageSettings.save}
        </Button>
      ) : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (hasFields(edited)) update.mutate(edited, { onSuccess: clearSubmitted });
      }}
    >
      <FormControl fullWidth>
        <FormLabel id="tenant-default-language-label">{t.emailLanguageSettings.label}</FormLabel>
        <Select
          labelId="tenant-default-language-label"
          data-testid="tenant-default-language"
          value={value.defaultLanguage ?? DEFAULT_LANGUAGE}
          disabled={!canEdit || unavailable}
          onChange={(event) => edit({ defaultLanguage: languageOrDefault(event.target.value) })}
        >
          {LANGUAGES.map((option) => (
            <MenuItem key={option} value={option}>{t.emailLanguageSettings.options[option]}</MenuItem>
          ))}
        </Select>
      </FormControl>
      {settings.isError ? (
        <StatusView state={{ kind: 'error', message: localizePanelError(settings.error, t), retry: { label: t.common.retry, onRetry: () => void settings.refetch() } }} />
      ) : null}
    </SectionCard>
  );
};

const legalUpdate = (fields: { termsUrl: string; privacyUrl: string }) => ({
  termsUrl: trimmedOrNull(fields.termsUrl),
  privacyUrl: trimmedOrNull(fields.privacyUrl),
});

const LegalSettingsPanel = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const stored = {
    termsUrl: settings.data?.settings.termsUrl ?? '',
    privacyUrl: settings.data?.settings.privacyUrl ?? '',
  };
  const updateSettings = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
    },
  });
  const { value, edited, edit, clearSubmitted } = useEditedFields(stored, legalUpdate, updateSettings.isPending);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (hasFields(edited)) updateSettings.mutate(edited, { onSuccess: clearSubmitted });
  };

  const disabled = !canEdit || !settings.isSuccess;
  useToastOutcome(
    updateSettings.isSuccess,
    t.legal.saved,
    updateSettings.error === null ? null : localizePanelError(updateSettings.error, t),
  );

  return (
    <SectionCard
      title={t.legal.heading}
      description={t.legal.intro}
      onSubmit={submit}
      actions={canEdit ? (
        <Button
          type="submit"
          variant="contained"
          data-testid="legal-save"
          disabled={updateSettings.isPending || !settings.isSuccess}
        >
          {updateSettings.isPending ? t.legal.saving : t.legal.save}
        </Button>
      ) : undefined}
    >
      {settings.isPending ? (
        <StatusView state={{ kind: 'loading', label: t.common.loading }} data-testid="legal-loading" />
      ) : (
        <>
          <FormControl fullWidth>
            <FormLabel htmlFor="legal-terms-url">{t.legal.termsLabel}</FormLabel>
            <OutlinedInput
              id="legal-terms-url"
              type="url"
              value={value.termsUrl}
              disabled={disabled}
              onChange={(event) => edit({ termsUrl: event.target.value })}
              placeholder={t.legal.termsPlaceholder}
              inputProps={{ 'data-testid': 'legal-terms-url' }}
            />
          </FormControl>
          <FormControl fullWidth>
            <FormLabel htmlFor="legal-privacy-url">{t.legal.privacyLabel}</FormLabel>
            <OutlinedInput
              id="legal-privacy-url"
              type="url"
              value={value.privacyUrl}
              disabled={disabled}
              onChange={(event) => edit({ privacyUrl: event.target.value })}
              placeholder={t.legal.privacyPlaceholder}
              inputProps={{ 'data-testid': 'legal-privacy-url' }}
            />
          </FormControl>
        </>
      )}
      {settings.isError ? (
        <StatusView state={{ kind: 'error', message: localizePanelError(settings.error, t), retry: { label: t.common.retry, onRetry: () => void settings.refetch() } }} />
      ) : null}
    </SectionCard>
  );
};

const PublicAccessPanel = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const spaces = useQuery(actions.staffSpaces);
  const courses = useQuery(actions.courses);
  const updateSettings = useMutation(actions.updateTenantSettings);
  const [homeSpaceDraft, setHomeSpaceDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const publicSpaces = (spaces.data?.spaces ?? []).filter(
    (space) => space.publicReadOnly && space.archivedAt === null,
  );
  const storedHomeSpaceId = settings.data?.settings.defaultHomeSpaceId ?? '';
  const homeSpaceId = homeSpaceDraft ?? storedHomeSpaceId;
  const homeSpaceValue = publicSpaces.some((space) => space.id === homeSpaceId) ? homeSpaceId : '';
  const courseList = courses.data?.courses ?? [];
  const pending = updateSettings.isPending;
  const loaded = settings.isSuccess && spaces.isSuccess;
  useToastOutcome(
    saved,
    t.publicAccess.saved,
    updateSettings.error === null ? null : localizePanelError(updateSettings.error, t),
  );

  const submit = async () => {
    setSaved(false);
    try {
      if (homeSpaceDraft !== null) {
        await updateSettings.mutateAsync({
          defaultHomeSpaceId: homeSpaceDraft === '' ? null : homeSpaceDraft,
        });
      }
    } catch {
      return;
    }
    await Promise.all([
      queryClient.invalidateQueries(actions.tenantSettingsInvalidates()),
      queryClient.invalidateQueries(actions.coursesInvalidates()),
      queryClient.invalidateQueries(actions.publicOfferInvalidates()),
    ]);
    setHomeSpaceDraft(null);
    setSaved(true);
  };

  return (
    <SectionCard
      title={t.publicAccess.heading}
      description={t.publicAccess.intro}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      actions={canEdit ? (
        <Button
          type="submit"
          variant="contained"
          data-testid="public-access-save"
          disabled={!loaded || pending}
        >
          {pending ? t.publicAccess.saving : t.publicAccess.save}
        </Button>
      ) : undefined}
    >
      <FormControl fullWidth>
        <FormLabel htmlFor="public-home-space">{t.publicAccess.homeSpaceLabel}</FormLabel>
        <Select
          id="public-home-space"
          displayEmpty
          value={homeSpaceValue}
          disabled={!canEdit || !loaded || pending}
          inputProps={{ 'aria-label': t.publicAccess.homeSpaceLabel }}
          onChange={(event) => {
            setSaved(false);
            setHomeSpaceDraft(event.target.value);
          }}
        >
          <MenuItem value="">{t.publicAccess.homeSpaceUnset}</MenuItem>
          {publicSpaces.map((space) => (
            <MenuItem key={space.id} value={space.id}>
              {space.name}
            </MenuItem>
          ))}
        </Select>
        <Typography variant="caption" component="p">
          {t.publicAccess.homeSpaceHint}
        </Typography>
      </FormControl>
      <FormControl component="fieldset" variant="standard" data-testid="public-access-courses">
        <FormLabel component="legend">{t.publicAccess.coursesHeading}</FormLabel>
        {courses.isPending ? (
          <StatusView state={{ kind: 'loading', label: t.publicAccess.coursesLoading }} />
        ) : courses.isError ? (
          <StatusView state={{ kind: 'error', message: localizePanelError(courses.error, t), retry: { label: t.common.retry, onRetry: () => void courses.refetch() } }} />
        ) : courseList.length === 0 ? (
          <Typography variant="body2" color="text.secondary">{t.publicAccess.coursesEmpty}</Typography>
        ) : (
          courseList.map((course) => (
            <Stack key={course.id} direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between', py: 1 }}>
              <Link href={`/panel/courses/${encodeURIComponent(course.id)}`}>{course.name}</Link>
              <Chip size="small" variant="outlined" label={course.publiclyVisible ? t.settingsNavigation.coursePublic : t.settingsNavigation.coursePrivate} />
            </Stack>
          ))
        )}
        <FormHelperText>{t.settingsNavigation.courseVisibility}</FormHelperText>
      </FormControl>
      <FormHelperText data-testid="public-access-status">
        {pending ? t.publicAccess.saving : ' '}
      </FormHelperText>
      {spaces.isError ? (
        <StatusView state={{ kind: 'error', message: localizePanelError(spaces.error, t), retry: { label: t.common.retry, onRetry: () => void spaces.refetch() } }} />
      ) : null}
    </SectionCard>
  );
};

const DirectMessagesPanel = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const updateSettings = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
      await queryClient.invalidateQueries(actions.memberNavigationInvalidates());
    },
  });
  const enabled = settings.data?.settings.directMessagesEnabled !== false;
  useToastOutcome(
    updateSettings.isSuccess,
    t.common.saved,
    updateSettings.error === null ? null : localizePanelError(updateSettings.error, t),
  );

  return (
    <SectionCard title={t.directMessages.heading} description={t.directMessages.intro}>
      <FormControlLabel
        control={
          <Switch
            checked={enabled}
            disabled={!canEdit || !settings.isSuccess || updateSettings.isPending}
            slotProps={{ input: { 'aria-label': t.directMessages.toggleLabel } }}
            data-testid="direct-messages-toggle"
            onChange={(event) => updateSettings.mutate({ directMessagesEnabled: event.target.checked })}
          />
        }
        label={t.directMessages.toggleLabel}
      />
      <FormHelperText data-testid="direct-messages-status">
        {updateSettings.isPending ? t.common.saving : updateSettings.isSuccess ? t.common.saved : ' '}
      </FormHelperText>
    </SectionCard>
  );
};

const VideoPlaybackPanel = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const updateSettings = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
    },
  });
  const disabled = !canEdit || !settings.isSuccess || updateSettings.isPending;
  const videoAutoplayDefault = settings.data?.settings.videoAutoplayDefault ?? false;
  const memberVideoAutoplayOverride = settings.data?.settings.memberVideoAutoplayOverride ?? false;

  return (
    <SectionCard title={t.videoPlayback.heading} description={t.videoPlayback.intro}>
      <FormControlLabel
        control={(
          <Switch
            checked={videoAutoplayDefault}
            disabled={disabled}
            onChange={(event) => updateSettings.mutate({ videoAutoplayDefault: event.target.checked })}
          />
        )}
        label={t.videoPlayback.defaultLabel}
      />
      <FormHelperText>{t.videoPlayback.defaultHint}</FormHelperText>
      <FormControlLabel
        control={(
          <Switch
            checked={memberVideoAutoplayOverride}
            disabled={disabled}
            onChange={(event) => updateSettings.mutate({ memberVideoAutoplayOverride: event.target.checked })}
          />
        )}
        label={t.videoPlayback.overrideLabel}
      />
      <FormHelperText>{t.videoPlayback.overrideHint}</FormHelperText>
      <FormHelperText role="status">{updateSettings.isPending ? t.common.saving : updateSettings.isSuccess ? t.common.saved : ' '}</FormHelperText>
      {updateSettings.isError ? <Alert severity="error">{localizePanelError(updateSettings.error, t)}</Alert> : null}
    </SectionCard>
  );
};

const BuildInfoPanel = () => {
  const t = useTranslations();
  const health = useQuery(actions.health);
  const mismatch = health.data !== undefined && isBuildMismatch(health.data);

  return (
    <SectionCard title={t.buildInfo.heading} description={t.buildInfo.intro}>
      <Stack useFlexGap spacing="0.3rem">
        <Typography variant="body2">{t.buildInfo.browserVersion}: {BUILD_VERSION}</Typography>
        <Typography variant="body2">{t.buildInfo.browserSha}: {BUILD_SHA}</Typography>
        {health.data === undefined ? null : (
          <>
            <Typography variant="body2">{t.buildInfo.serverVersion}: {health.data.version}</Typography>
            <Typography variant="body2">{t.buildInfo.serverSha}: {shortSha(health.data.sha)}</Typography>
          </>
        )}
      </Stack>
      {health.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(health.error, t), retry: { label: t.common.retry, onRetry: () => void health.refetch() } }} /> : null}
      {mismatch ? (
        <Alert severity="warning" data-testid="build-mismatch-warning">
          {t.buildInfo.mismatch}
        </Alert>
      ) : null}
    </SectionCard>
  );
};

const EmailVerificationPanel = () => {
  const t = useTranslations();
  const { language } = useLanguage();
  const { email, emailVerified } = usePanelContext();
  const toast = useToast();
  const resendVerification = useMutation({
    ...actions.sendVerificationEmail,
    onSuccess: () => {
      toast.success(t.emailVerification.sent);
    },
    onError: () => {
      toast.error(t.emailVerification.providerError);
    },
  });
  return (
    <SectionCard title={t.emailVerification.heading}>
      <EmailVerificationStatus
        email={email}
        emailVerified={emailVerified}
        resendPending={resendVerification.isPending}
        onResend={() => resendVerification.mutate({
          email,
          callbackURL: new URL('/login?verification=verified', window.location.origin).toString(),
          language,
        })}
      />
    </SectionCard>
  );
};

const LazySignInClientsPanel = lazy(async () => ({ default: (await import('./SignInClientsPanel.js')).SignInClientsPanel }));

const ProviderSignInClients = ({ tenantId }: { tenantId: string }) => {
  const tenants = useQuery(actions.tenants);
  return tenants.data?.oidcProviderEnabled === true ? <Suspense fallback={null}><LazySignInClientsPanel tenantId={tenantId} /></Suspense> : null;
};

const SecuritySection = ({ hash }: { hash: string }) => {
  const { tenant, emailVerified, impersonating } = usePanelContext();
  const t = useTranslations();
  const navigate = useNavigate();
  const canManageTeam = tenant.staffRole === 'owner';
  const tabs: { value: SecurityTab; label: string }[] = [
    ...(canManageTeam ? [{ value: 'people' as const, label: t.settingsNavigation.teamPeople }] : []),
    { value: 'account', label: t.settingsNavigation.teamAccount },
    ...(tenant.staffRole === 'owner' || tenant.staffRole === 'admin' ? [{ value: 'activity' as const, label: t.settingsNavigation.teamActivity }] : []),
  ];
  const requested = securityTabFromHash(hash) ?? (canManageTeam ? 'people' : 'account');
  const tab = tabs.some((entry) => entry.value === requested) ? requested : 'account';
  return (
    <>
      <SegmentedTabs
        value={tab}
        onChange={(_event, value: SecurityTab) => void navigate({ hash: SECURITY_TAB_HASH[value] })}
        aria-label={t.settingsNavigation.teamTabsAria}
        variant="scrollable"
        scrollButtons={false}
      >
        {tabs.map((entry) => (
          <Tab key={entry.value} id={`security-tab-${entry.value}`} aria-controls={`security-panel-${entry.value}`} value={entry.value} label={entry.label} />
        ))}
      </SegmentedTabs>
      <Stack id={`security-panel-${tab}`} role="tabpanel" aria-labelledby={`security-tab-${tab}`} useFlexGap spacing="1.5rem">
        {tab === 'people' ? <Box id="team"><TeamSettingsPanel /></Box> : null}
        {tab === 'account' ? (
          <>
            <Box id="email-verification" sx={{ scrollMarginTop: '1rem' }}>
              <EmailVerificationPanel />
            </Box>
            <SecurityPanel />
            {canManageTeam && emailVerified && !impersonating ? <ProviderSignInClients tenantId={tenant.id} /> : null}
          </>
        ) : null}
        {tab === 'activity' ? <TenantAuditLogSection /> : null}
      </Stack>
    </>
  );
};

export const SettingsPanel = () => {
  const { tenant } = usePanelContext();
  const t = useTranslations();
  const navigate = useNavigate();
  const hash = useRouterState({ select: (state) => state.location.hash });
  const theme = useTheme();
  const rail = useMediaQuery(theme.breakpoints.up('lg'));
  const canEdit = tenant.staffRole === 'owner';

  const changeSection = (_event: SyntheticEvent, value: SettingsSection) => {
    void navigate({ hash: value === 'security' && canEdit ? 'team' : value });
  };

  if (isRetiredBillingHash(hash)) {
    return <Navigate to="/panel/integrations" hash="stripe" replace />;
  }

  const section = settingsSectionFromHash(hash);
  const sections: { value: SettingsSection; label: string }[] = [
    { value: 'platform', label: t.settingsNavigation.company },
    { value: 'brand', label: t.settingsNavigation.brand },
    { value: 'sales-invoicing', label: t.settingsNavigation.salesInvoicing },
    { value: 'shipping', label: t.shipping.settingsHeading },
    { value: 'legal', label: t.settingsNavigation.legal },
    { value: 'analytics', label: t.analyticsSettings.heading },
    { value: 'addresses', label: t.settingsNavigation.addresses },
    { value: 'security', label: t.settingsNavigation.security },
    { value: 'diagnostics', label: t.settingsNavigation.diagnostics },
  ];

  return (
    <PanelPage width="studio" title={t.sections.settings} description={t.settingsNavigation.intro}>
      <SettingsLayout>
      <SettingsNavTabs
        value={section}
        onChange={changeSection}
        aria-label={t.settingsNavigation.aria}
        variant="scrollable"
        scrollButtons={false}
        orientation={rail ? 'vertical' : 'horizontal'}
      >
        {sections.map(({ value, label }) => {
          const Icon = settingsNavIcons[value];
          return <Tab key={value} id={`settings-tab-${value}`} aria-controls={`settings-panel-${value}`} value={value} label={label} icon={<Icon />} iconPosition="start" />;
        })}
      </SettingsNavTabs>
      <div className="SettingsLayout-content">
      <h2>{sections.find((entry) => entry.value === section)?.label}</h2>
      {section === 'platform' ? (
        <Stack id="settings-panel-platform" role="tabpanel" aria-labelledby="settings-tab-platform" useFlexGap spacing="1.5rem">
          <Box id="sign-in" sx={{ scrollMarginTop: '1rem' }}>
            <SignInNoticeSettingsPanel canEdit={canEdit} />
          </Box>
          <Box id="support" sx={{ scrollMarginTop: '1rem' }}>
            <SupportSettingsPanel canEdit={canEdit} />
          </Box>
          <Box id="email-language" sx={{ scrollMarginTop: '1rem' }}>
            <EmailLanguageSettingsPanel canEdit={canEdit} />
          </Box>
          <Box id="public-access" sx={{ scrollMarginTop: '1rem' }}>
            <PublicAccessPanel canEdit={canEdit} />
          </Box>
          <Box id="direct-messages" sx={{ scrollMarginTop: '1rem' }}>
            <DirectMessagesPanel canEdit={canEdit} />
          </Box>
          <Box id="video-playback" sx={{ scrollMarginTop: '1rem' }}>
            <VideoPlaybackPanel canEdit={canEdit} />
          </Box>
        </Stack>
      ) : null}
      {section === 'sales-invoicing' ? (
        <Stack id="settings-panel-sales-invoicing" role="tabpanel" aria-labelledby="settings-tab-sales-invoicing" spacing={3}>
          <Link component={RouterLink} to="/panel/integrations" hash="invoicing">{t.integrations.invoicingSplit}</Link>
          <InvoiceSettingsPanel canEdit={canEdit} />
          <CheckoutReturnSettingsCard canEdit={canEdit} />
        </Stack>
      ) : null}
      {section === 'addresses' ? (
        <Stack id="settings-panel-addresses" role="tabpanel" aria-labelledby="settings-tab-addresses" spacing={3}>
          <Box id="domains" sx={{ scrollMarginTop: '1rem' }}>
            <TenantDomainsPanel canEdit={canEdit} />
          </Box>
          <Box id="surfaces" sx={{ scrollMarginTop: '1rem' }}>
            <Suspense fallback={null}>
              <SurfacesSettingsCard canEdit={canEdit} />
            </Suspense>
          </Box>
          <Box id="storefront" sx={{ scrollMarginTop: '1rem' }}>
            <Suspense fallback={null}>
              <StorefrontSettingsCard canEdit={canEdit} />
            </Suspense>
          </Box>
        </Stack>
      ) : null}
      {section === 'legal' ? (
        <Box id="settings-panel-legal" role="tabpanel" aria-labelledby="settings-tab-legal">
          <Stack spacing={3}><LegalSettingsPanel canEdit={canEdit} /><Link component={RouterLink} to="/panel/marketing/documents">{t.settingsNavigation.legalSplit}</Link></Stack>
        </Box>
      ) : null}
      {section === 'brand' ? (
        <Box id="settings-panel-brand" role="tabpanel" aria-labelledby="settings-tab-brand">
          <BrandingSettingsPanel canEdit={canEdit} />
        </Box>
      ) : null}
      {section === 'analytics' ? (
        <Box id="settings-panel-analytics" role="tabpanel" aria-labelledby="settings-tab-analytics">
          <AnalyticsSettingsPanel canEdit={canEdit} />
        </Box>
      ) : null}
      {section === 'shipping' ? (
        <Stack id="settings-panel-shipping" role="tabpanel" aria-labelledby="settings-tab-shipping" useFlexGap spacing="1.5rem">
          <ShippingSettingsPanel canEdit={canEdit} />
          <SectionCard title={t.integrations.tabCarriers} description={t.integrations.carriersSplit}>
            <Link component={RouterLink} to="/panel/integrations" hash="carriers">{t.integrations.tabCarriers} →</Link>
          </SectionCard>
        </Stack>
      ) : null}
      {section === 'security' ? (
        <Stack id="settings-panel-security" role="tabpanel" aria-labelledby="settings-tab-security" useFlexGap spacing="1rem">
          <SecuritySection hash={hash} />
        </Stack>
      ) : null}
      {section === 'diagnostics' ? (
        <Box id="settings-panel-diagnostics" role="tabpanel" aria-labelledby="settings-tab-diagnostics">
          <BuildInfoPanel />
        </Box>
      ) : null}
      </div>
      </SettingsLayout>
    </PanelPage>
  );
};
