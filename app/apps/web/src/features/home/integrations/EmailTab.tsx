import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  Alert,
  AlertTitle,
  Autocomplete,
  Box,
  Button,
  Chip,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  Link,
  OutlinedInput,
  Stack,
  Switch,
  TextField,
  Typography,
  AccordionSummary,
  AccordionDetails,
  Tab,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { sesIdentityFreshness, type SnsWebhookDelivery } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { SectionCard, StatusView } from '../../../components/layout/index.js';
import { ChevronDownIcon } from '../../../components/ui/account-icons.js';
import { CopyField } from '../../../components/ui/CopyField.js';
import {
  errorCodeOf,
  localizePanelError,
  serverMessageOf,
  type Messages,
  useLanguage,
  useTranslations,
} from '../../../i18n/index.js';
import { formatDateTime, formatRelativeTime } from '../../../lib/format.js';
import { IntegrationColumns, RailCard, RailNotice, RouteList, SegmentedTabs, StatusPill, TransportForm, TransportList, TransportRow } from '../../../theme.js';
import { StudioLockIcon } from '../studio-nav-icons.js';
import { MarketingReadiness } from './MarketingReadiness.js';
import { ProviderTest } from './ProviderTest.js';
import { ReputationSummary } from './ReputationSummary.js';

interface LiveSesChecklist {
  credentials: boolean;
  identity: boolean;
  configurationSet: boolean;
  snsSubscription: boolean;
  webhook: boolean;
  footer: boolean;
  productionAccess: boolean;
}

const IDENTITY_ERROR_MESSAGES = {
  InvalidClientTokenId: (t: Messages) => t.marketing.identityErrorInvalidClientTokenId,
  AccessDenied: (t: Messages) => t.marketing.identityErrorAccessDenied,
  AccessDeniedException: (t: Messages) => t.marketing.identityErrorAccessDenied,
  SignatureDoesNotMatch: (t: Messages) => t.marketing.identityErrorSignatureDoesNotMatch,
  Throttling: (t: Messages) => t.marketing.identityErrorThrottling,
  ThrottlingException: (t: Messages) => t.marketing.identityErrorThrottling,
} as const;

const localizeIdentityError = (error: string, t: Messages): string => {
  const message = Object.entries(IDENTITY_ERROR_MESSAGES)
    .find(([code]) => error.includes(`${code}:`))?.[1];
  return message?.(t) ?? t.marketing.identityErrorUnknown;
};

const WizardError = ({ error }: { error: unknown }) => {
  const t = useTranslations();
  const awsMessage = errorCodeOf(error) === 'integration_unavailable' ? serverMessageOf(error) : null;
  if (awsMessage === null) return <Alert severity="error">{localizePanelError(error, t)}</Alert>;
  return (
    <Alert severity="error">
      <AlertTitle>{t.marketing.wizardAwsRejected}</AlertTitle>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{awsMessage}</Typography>
    </Alert>
  );
};

const LastSnsDelivery = ({ delivery }: { delivery: SnsWebhookDelivery | null }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  return (
    <Typography variant="body2" data-testid="marketing-sns-last-delivery">
      {delivery === null
        ? t.marketing.snsLastDeliveryNone
        : t.marketing.snsLastDelivery({
            messageType: delivery.messageType,
            when: formatRelativeTime(delivery.receivedAt, language),
            outcome: t.marketing.snsOutcome[delivery.outcome],
          })}
    </Typography>
  );
};

const SesOnboardingWizard = ({
  enabled,
  identityAlreadyVerified,
  webhookEndpointStale,
  lastDelivery,
  onChecklist,
}: {
  enabled: boolean;
  identityAlreadyVerified: boolean;
  webhookEndpointStale: boolean;
  lastDelivery: SnsWebhookDelivery | null;
  onChecklist(checklist: LiveSesChecklist): void;
}) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const identity = useMutation(actions.startMarketingSesIdentity);
  const provision = useMutation(actions.provisionMarketingSes);
  const poll = useMutation(actions.pollMarketingSesOnboarding);
  const simulator = useMutation(actions.testMarketingSesSimulator);
  const refresh = async () => {
    await queryClient.invalidateQueries(actions.marketingInvalidates());
  };
  const runPoll = () => {
    poll.mutate(undefined, {
      onSuccess: (status) => {
        onChecklist(status.checklist);
        void refresh();
      },
    });
  };
  const pollAgain = () => {
    provision.reset();
    runPoll();
  };
  const records = identity.data?.records ?? poll.data?.records ?? [];
  const pending = identity.isPending || provision.isPending || poll.isPending || simulator.isPending;
  const error = identity.error ?? provision.error ?? poll.error ?? simulator.error;

  return (
    <SectionCard title={t.marketing.wizardTitle} description={t.marketing.wizardDescription}>
      <Typography variant="body2">{t.marketing.wizardIdentityHint}</Typography>
      {identityAlreadyVerified ? <Alert severity="info">{t.marketing.wizardIdentityAlreadyVerified}</Alert> : null}
      <Stack direction="row" useFlexGap sx={{ gap: '0.75rem', flexWrap: 'wrap' }}>
        <Button
          type="button"
          variant={identityAlreadyVerified ? 'outlined' : 'contained'}
          disabled={!enabled || pending}
          onClick={() => identity.mutate({ kind: 'domain' }, { onSuccess: () => void refresh() })}
        >
          {t.marketing.wizardDomainIdentity}
        </Button>
        <Button
          type="button"
          variant="outlined"
          disabled={!enabled || pending}
          onClick={() => identity.mutate({ kind: 'email' }, { onSuccess: () => void refresh() })}
        >
          {t.marketing.wizardEmailIdentity}
        </Button>
      </Stack>
      {records.length === 0 ? null : (
        <>
          <Typography variant="h3">{t.marketing.wizardDkimRecords}</Typography>
          <Stack component="ul" useFlexGap spacing="0.9rem" sx={{ listStyle: 'none', p: 0, m: 0 }}>
            {records.map((record) => (
              <Stack key={record.name} component="li" useFlexGap spacing="0.4rem">
                <CopyField
                  size="small"
                  label={t.marketing.wizardDkimName}
                  value={record.name}
                  testId={`dkim-record-name-${record.name}`}
                />
                <CopyField
                  size="small"
                  label={t.marketing.wizardDkimValue}
                  value={record.value}
                  testId={`dkim-record-value-${record.name}`}
                />
              </Stack>
            ))}
          </Stack>
        </>
      )}
      <Typography variant="body2">{t.marketing.wizardProvisionHint}</Typography>
      {webhookEndpointStale ? <Alert severity="warning">{t.marketing.wizardWebhookEndpointStale}</Alert> : null}
      <Stack direction="row" useFlexGap sx={{ gap: '0.75rem', flexWrap: 'wrap' }}>
        <Button
          type="button"
          variant="contained"
          disabled={!enabled || pending}
          onClick={() => provision.mutate(undefined, {
            onSuccess: () => {
              void refresh();
              runPoll();
            },
          })}
        >
          {t.marketing.wizardProvision}
        </Button>
        <Button
          type="button"
          variant="outlined"
          disabled={!enabled || pending}
          onClick={pollAgain}
        >
          {t.marketing.wizardPoll}
        </Button>
      </Stack>
      {provision.data === undefined ? null : (
        <Alert severity="success">
          <AlertTitle>{t.marketing.wizardProvisionDone}</AlertTitle>
          <Stack useFlexGap spacing="0.4rem" sx={{ mb: '0.6rem' }}>
            <CopyField
              size="small"
              label={t.marketing.wizardConfigurationSetLabel}
              value={provision.data.configurationSet}
              testId="ses-configuration-set"
            />
            <CopyField
              size="small"
              label={t.marketing.wizardTopicArnLabel}
              value={provision.data.topicArn}
              testId="ses-topic-arn"
            />
            <CopyField
              size="small"
              label={t.marketing.wizardSubscriptionEndpointLabel}
              value={provision.data.subscriptionEndpoint}
              testId="ses-subscription-endpoint"
            />
          </Stack>
          <Typography variant="body2">
            {provision.data.subscriptionConfirmed
              ? t.marketing.wizardSubscriptionConfirmed
              : t.marketing.wizardSubscriptionPending}
          </Typography>
        </Alert>
      )}
      <LastSnsDelivery delivery={lastDelivery} />
      {poll.data?.identityRegressed === true ? <Alert severity="error">{t.marketing.wizardRegression}</Alert> : null}
      {poll.data?.feedbackForwardingDisabled === true ? <Alert severity="success">{t.marketing.wizardFeedbackDisabled}</Alert> : null}
      <Typography variant="body2">{t.marketing.wizardSimulatorHint}</Typography>
      <Button
        type="button"
        variant="outlined"
        disabled={!enabled || pending}
        onClick={() => simulator.mutate(undefined, { onSuccess: () => void refresh() })}
      >
        {t.marketing.wizardSimulator}
      </Button>
      {simulator.data?.waitingForWebhook === true ? <Alert severity="info">{t.marketing.wizardWaitingWebhook}</Alert> : null}
      {error === null || error === undefined ? null : <WizardError error={error} />}
      <Link
        href="https://github.com/coderoadpl/togethercommunity-app/blob/main/docs/ses-onboarding.md"
        target="_blank"
        rel="noreferrer"
      >
        {t.marketing.wizardDocs}
      </Link>
    </SectionCard>
  );
};

const TransportFormFooter = ({ hint, children }: { hint: string; children: ReactNode }) => (
  <div className="TransportForm-footer">
    <p>{hint}</p>
    <div className="TransportForm-actions">{children}</div>
  </div>
);

const CredentialsForm = ({ configured }: { configured: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [region, setRegion] = useState('');
  const save = useMutation(actions.setTenantSecret);
  const test = useMutation(actions.testIntegration);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const values = [
      { key: 'ses.accessKeyId' as const, value: accessKeyId },
      { key: 'ses.secretAccessKey' as const, value: secretAccessKey },
      { key: 'ses.region' as const, value: region },
    ].filter((entry) => entry.value.trim() !== '');
    for (const value of values) await save.mutateAsync(value);
    setAccessKeyId('');
    setSecretAccessKey('');
    setRegion('');
    await queryClient.invalidateQueries(actions.marketingInvalidates());
    await queryClient.invalidateQueries(actions.tenantSecretsInvalidates());
  };
  return (
    <TransportForm onSubmit={(event) => void submit(event)}>
      <Typography className="TransportForm-wide" variant="body2" color="text.secondary">{t.marketing.writeOnlyHint}</Typography>
      <FormControl fullWidth>
        <FormLabel htmlFor="marketing-ses-access-key">{t.marketing.accessKeyLabel}</FormLabel>
        <OutlinedInput id="marketing-ses-access-key" type="password" autoComplete="off" value={accessKeyId} onChange={(event) => setAccessKeyId(event.target.value)} />
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="marketing-ses-secret-key">{t.marketing.secretKeyLabel}</FormLabel>
        <OutlinedInput id="marketing-ses-secret-key" type="password" autoComplete="off" value={secretAccessKey} onChange={(event) => setSecretAccessKey(event.target.value)} />
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="marketing-ses-region">{t.marketing.regionLabel}</FormLabel>
        <OutlinedInput id="marketing-ses-region" value={region} onChange={(event) => setRegion(event.target.value)} />
      </FormControl>
      {save.isError ? <Alert severity="error">{localizePanelError(save.error, t)}</Alert> : null}
      {test.isError ? <Alert severity="error">{localizePanelError(test.error, t)}</Alert> : null}
      {test.isSuccess ? <Alert severity="success">{t.marketing.testEmailSent}</Alert> : null}
      <TransportFormFooter hint={t.marketing.credentialsHint}>
        <Button type="button" variant="outlined" disabled={!configured || test.isPending} onClick={() => test.mutate({ provider: 'email', emailTransport: 'ses' })}>
          {test.isPending ? t.marketing.testing : t.marketing.testSend}
        </Button>
        <Button type="submit" variant="contained" disabled={save.isPending || [accessKeyId, secretAccessKey, region].every((value) => value.trim() === '')}>{save.isPending ? t.marketing.saving : t.marketing.saveSettingsAction}</Button>
      </TransportFormFooter>
    </TransportForm>
  );
};

const SmtpForm = ({ configured }: { configured: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [host, setHost] = useState('');
  const [port, setPort] = useState('');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [secure, setSecure] = useState(true);
  const save = useMutation(actions.setTenantSecret);
  const test = useMutation(actions.testIntegration);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const values = [
      { key: 'smtp.host' as const, value: host },
      { key: 'smtp.port' as const, value: port },
      { key: 'smtp.user' as const, value: user },
      { key: 'smtp.password' as const, value: password },
      { key: 'smtp.secure' as const, value: String(secure) },
    ].filter((entry) => entry.value.trim() !== '');
    for (const value of values) await save.mutateAsync(value);
    setHost('');
    setPort('');
    setUser('');
    setPassword('');
    await queryClient.invalidateQueries(actions.marketingInvalidates());
    await queryClient.invalidateQueries(actions.tenantSecretsInvalidates());
  };
  return (
    <TransportForm onSubmit={(event) => void submit(event)}>
      <Alert severity="info">{t.marketing.smtpNoFeedback}</Alert>
      <FormControl fullWidth>
        <FormLabel htmlFor="marketing-smtp-host">{t.marketing.smtpHostLabel}</FormLabel>
        <OutlinedInput id="marketing-smtp-host" value={host} onChange={(event) => setHost(event.target.value)} />
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="marketing-smtp-port">{t.marketing.smtpPortLabel}</FormLabel>
        <OutlinedInput id="marketing-smtp-port" inputMode="numeric" value={port} onChange={(event) => setPort(event.target.value)} />
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="marketing-smtp-user">{t.marketing.smtpUserLabel}</FormLabel>
        <OutlinedInput id="marketing-smtp-user" value={user} onChange={(event) => setUser(event.target.value)} />
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="marketing-smtp-password">{t.marketing.smtpPasswordLabel}</FormLabel>
        <OutlinedInput id="marketing-smtp-password" type="password" autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} />
      </FormControl>
      <FormControlLabel className="TransportForm-wide" control={<Switch checked={secure} onChange={(event) => setSecure(event.target.checked)} />} label={t.marketing.smtpSecureLabel} />
      {save.isError ? <Alert severity="error">{localizePanelError(save.error, t)}</Alert> : null}
      {test.isError ? <Alert severity="error">{localizePanelError(test.error, t)}</Alert> : null}
      {test.isSuccess ? <Alert severity="success">{t.marketing.testEmailSent}</Alert> : null}
      <TransportFormFooter hint={t.marketing.smtpHint}>
        <Button type="button" variant="outlined" disabled={!configured || test.isPending} onClick={() => test.mutate({ provider: 'email', emailTransport: 'smtp' })}>
          {test.isPending ? t.marketing.testing : t.marketing.testSend}
        </Button>
        <Button type="submit" variant="contained" disabled={save.isPending}>{save.isPending ? t.marketing.saving : t.marketing.saveSettingsAction}</Button>
      </TransportFormFooter>
    </TransportForm>
  );
};

const ResendForm = ({ configured }: { configured: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [apiKey, setApiKey] = useState('');
  const save = useMutation(actions.setTenantSecret);
  const test = useMutation(actions.testIntegration);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (apiKey.trim() === '') return;
    await save.mutateAsync({ key: 'resend.apiKey', value: apiKey });
    setApiKey('');
    await queryClient.invalidateQueries(actions.marketingInvalidates());
    await queryClient.invalidateQueries(actions.tenantSecretsInvalidates());
  };
  return (
    <TransportForm onSubmit={(event) => void submit(event)}>
      <Typography className="TransportForm-wide" variant="body2" color="text.secondary">{t.marketing.writeOnlyHint}</Typography>
      <FormControl fullWidth>
        <FormLabel htmlFor="marketing-resend-api-key">{t.marketing.resendApiKeyLabel}</FormLabel>
        <OutlinedInput id="marketing-resend-api-key" type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
      </FormControl>
      <Alert severity="info">{t.marketing.resendDomainHint}</Alert>
      {save.isError ? <Alert severity="error">{localizePanelError(save.error, t)}</Alert> : null}
      {test.isError ? <Alert severity="error">{localizePanelError(test.error, t)}</Alert> : null}
      {test.isSuccess ? <Alert severity="success">{t.marketing.testEmailSent}</Alert> : null}
      <TransportFormFooter hint={t.marketing.resendHint}>
        <Button type="button" variant="outlined" disabled={!configured || test.isPending} onClick={() => test.mutate({ provider: 'email', emailTransport: 'resend' })}>
          {test.isPending ? t.marketing.testing : t.marketing.testSend}
        </Button>
        <Button type="submit" variant="contained" disabled={save.isPending || apiKey.trim() === ''}>
          {save.isPending ? t.marketing.saving : t.marketing.saveSettingsAction}
        </Button>
      </TransportFormFooter>
    </TransportForm>
  );
};

export type EmailTransport = 'ses' | 'smtp' | 'resend' | 'pool';

export const activeEmailTransport = ({ credentialsConfigured, settings, smtpConfigured, resendConfigured }: {
  credentialsConfigured: boolean;
  settings: { fromAddress: string; fromName: string } | null;
  smtpConfigured: boolean;
  resendConfigured: boolean;
}): EmailTransport => {
  if (credentialsConfigured && settings !== null && settings.fromAddress.trim() !== '' && settings.fromName.trim() !== '') return 'ses';
  if (smtpConfigured) return 'smtp';
  if (resendConfigured) return 'resend';
  return 'pool';
};

export const emailTransportLabel = (t: Messages, transport: EmailTransport): string => ({
  ses: t.marketing.ownSes,
  smtp: t.marketing.ownSmtp,
  resend: t.marketing.ownResend,
  pool: t.marketing.poolTransport,
})[transport];

export const EmailTab = ({ initialSection = 'transactional' }: { initialSection?: 'transactional' | 'campaigns' }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const queryClient = useQueryClient();
  const [section, setSection] = useState<'transactional' | 'campaigns'>(initialSection);
  const [expandedTransports, setExpandedTransports] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);
  const result = useQuery(actions.marketingSesSettings);
  const reputation = useQuery(actions.marketingReputation);
  const detected = useQuery({
    ...actions.marketingSesIdentities,
    enabled: result.data?.credentialsConfigured === true,
  });
  const settings = result.data?.settings ?? null;
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [fromAddress, setFromAddress] = useState<string | null>(null);
  const [fromName, setFromName] = useState<string | null>(null);
  const [identity, setIdentity] = useState<string | null>(null);
  const [footerLegalName, setFooterLegalName] = useState<string | null>(null);
  const [footerAddress, setFooterAddress] = useState<string | null>(null);
  const [liveChecklist, setLiveChecklist] = useState<LiveSesChecklist | null>(null);
  const identityRecheck = useMutation({
    ...actions.pollMarketingSesOnboarding,
    onSuccess: async (status) => {
      setLiveChecklist(status.checklist);
      await queryClient.invalidateQueries(actions.marketingInvalidates());
    },
  });

  const detectedIdentities = detected.data?.identities ?? [];
  const accessDeniedAction = detected.data?.accessDeniedAction ?? null;
  const verifiedDomains = detectedIdentities.filter((item) => item.kind === 'domain' && item.verified);
  const suggestedDomain = settings === null && verifiedDomains.length === 1
    ? verifiedDomains[0]?.identity ?? null
    : null;
  const identityOptions = [...detectedIdentities]
    .sort((left, right) => Number(right.verified) - Number(left.verified))
    .map((item) => item.identity);

  const values = {
    replyTo: (replyTo ?? settings?.replyTo ?? '') || null,
    fromAddress: fromAddress ?? settings?.fromAddress ?? '',
    fromName: fromName ?? settings?.fromName ?? '',
    identity: identity ?? settings?.identity ?? suggestedDomain ?? '',
    configurationSet: settings?.configurationSet ?? '',
    snsTopicArn: settings?.snsTopicArn ?? '',
    trackingEnabled: settings?.trackingEnabled ?? false,
    autoPauseOnCritical: settings?.autoPauseOnCritical ?? false,
    footerLegalName: footerLegalName ?? settings?.footerLegalName ?? '',
    footerAddress: footerAddress ?? settings?.footerAddress ?? '',
  };
  const senderUpdate = useMutation({
    ...actions.updateMarketingSesSettings,
    onSuccess: async () => queryClient.invalidateQueries(actions.marketingInvalidates()),
  });
  const reputationUpdate = useMutation({
    ...actions.updateMarketingSesSettings,
    onSuccess: async () => queryClient.invalidateQueries(actions.marketingInvalidates()),
  });
  const footerUpdate = useMutation({
    ...actions.updateMarketingSesSettings,
    onSuccess: async () => queryClient.invalidateQueries(actions.marketingInvalidates()),
  });
  const trackingUpdate = useMutation({
    ...actions.updateMarketingSesSettings,
    onSuccess: async () => queryClient.invalidateQueries(actions.marketingInvalidates()),
  });
  const updating = senderUpdate.isPending || footerUpdate.isPending || trackingUpdate.isPending || reputationUpdate.isPending;
  const settingsInput = (patch: Partial<typeof values>) => ({
    replyTo: settings?.replyTo ?? null,
    fromAddress: settings?.fromAddress ?? '',
    fromName: settings?.fromName ?? '',
    identity: settings?.identity ?? '',
    configurationSet: settings?.configurationSet || null,
    snsTopicArn: settings?.snsTopicArn || null,
    trackingEnabled: settings?.trackingEnabled ?? false,
    autoPauseOnCritical: settings?.autoPauseOnCritical ?? false,
    footerLegalName: settings?.footerLegalName ?? '',
    footerAddress: settings?.footerAddress ?? '',
    ...patch,
  });
  const submitSender = (event: FormEvent) => {
    event.preventDefault();
    senderUpdate.mutate(settingsInput({ replyTo: values.replyTo, fromAddress: values.fromAddress, fromName: values.fromName, identity: values.identity }));
  };
  const submitFooter = (event: FormEvent) => {
    event.preventDefault();
    footerUpdate.mutate(settingsInput({ footerLegalName: values.footerLegalName, footerAddress: values.footerAddress }));
  };

  const activePathTest = (
    <RailCard>
      <div className="RailCard-header"><h2>{t.integrations.emailHeading}</h2></div>
      <Typography variant="body2" color="text.secondary">{t.integrations.emailDescription}</Typography>
      <ProviderTest provider="email" ready />
    </RailCard>
  );

  if (result.isPending) {
    return (
      <>
        {activePathTest}
        <StatusView state={{ kind: 'loading', label: t.marketing.settingsLoading }} />
      </>
    );
  }
  if (result.isError) {
    return (
      <>
        {activePathTest}
        <StatusView
          state={{
            kind: 'error',
            message: localizePanelError(result.error, t),
            retry: { label: t.common.retry, onRetry: () => void result.refetch() },
          }}
        />
      </>
    );
  }

  const credentialsConfigured = result.data.credentialsConfigured;
  const footerConfigured = settings !== null
    && settings.footerLegalName.trim() !== ''
    && settings.footerAddress.trim() !== '';
  const verified = settings?.identityVerifiedAt !== null && settings?.identityVerifiedAt !== undefined;
  const webhookVerified = settings?.webhookVerifiedAt !== null && settings?.webhookVerifiedAt !== undefined;
  const subscriptionConfirmed = settings?.snsSubscriptionConfirmedAt !== null
    && settings?.snsSubscriptionConfirmedAt !== undefined;
  const pool = result.data.platformPool;
  const identityCheckError = settings?.identityCheckError ?? null;
  const identityFreshness =
    settings === null
      ? 'never-checked'
      : sesIdentityFreshness(settings, new Date().toISOString());
  const identityCaption = identityCheckError !== null
    ? settings?.identityVerifiedAt === null || settings?.identityVerifiedAt === undefined
      ? t.marketing.identityNeverChecked
      : t.marketing.identityVerifiedSince({
          checkedAt: formatDateTime(settings.identityVerifiedAt, language),
        })
    : settings === null || settings.identity.trim() === ''
      ? t.marketing.identityCheckedAfterSave
      : settings.identityCheckedAt === null
        ? t.marketing.identityNeverChecked
        : identityFreshness === 'stale'
          ? t.marketing.identityCheckStale({
              checkedAt: formatDateTime(settings.identityCheckedAt, language),
            })
          : t.marketing.identityLastChecked({
              checkedAt: formatDateTime(settings.identityCheckedAt, language),
            });
  const chosenIdentity = detectedIdentities.find((item) => item.identity === values.identity);
  const identityAlreadyVerified = chosenIdentity?.kind === 'domain'
    && chosenIdentity.verified
    && chosenIdentity.dkimVerified;

  const activeTransport = activeEmailTransport(result.data);
  const sender = settings?.fromAddress.trim() ?? '';
  const transports: { key: EmailTransport; subtitle: string; configured?: boolean; form: ReactNode }[] = [
    { key: 'ses', subtitle: sender === '' ? t.marketing.sesSubtitle : t.marketing.sesSenderSubtitle({ sender }), configured: credentialsConfigured, form: <CredentialsForm configured={credentialsConfigured} /> },
    { key: 'smtp', subtitle: t.marketing.smtpSubtitle, configured: result.data.smtpConfigured, form: <SmtpForm configured={result.data.smtpConfigured} /> },
    { key: 'resend', subtitle: t.marketing.resendSubtitle, configured: result.data.resendConfigured, form: <ResendForm configured={result.data.resendConfigured} /> },
    {
      key: 'pool',
      subtitle: t.marketing.poolSubtitle,
      form: (
        <Stack spacing={1.5}>
          <Typography variant="subtitle2" component="p">{t.marketing.platformPool({ used: pool.used, limit: pool.limit })}</Typography>
          <Typography variant="body2" color="text.secondary">{t.marketing.platformPoolHint}</Typography>
          {pool.used >= 800 ? <Alert severity="warning">{t.marketing.platformPoolNudge}</Alert> : null}
        </Stack>
      ),
    },
  ];
  return (
    <>
      <SegmentedTabs
        value={section}
        onChange={(_, value: 'transactional' | 'campaigns') => setSection(value)}
        aria-label={t.integrations.tabEmail}
        variant="scrollable"
        scrollButtons={false}
      >
        <Tab value="transactional" label={t.marketing.transactionalHeading} />
        <Tab value="campaigns" label={t.marketing.campaignsHeading} />
      </SegmentedTabs>
      <IntegrationColumns sx={{ display: section === 'transactional' ? 'grid' : 'none' }}>
        <TransportList>
          <div className="TransportList-header">
            <h2>{t.marketing.transportsHeading}</h2>
            <p>{t.marketing.transportPriority}</p>
          </div>
          {transports.map((transport, index) => (
            <TransportRow
              key={transport.key}
              disableGutters
              expanded={expandedTransports[transport.key] ?? activeTransport === transport.key}
              onChange={(_, expanded) => setExpandedTransports((current) => ({ ...current, [transport.key]: expanded }))}
            >
              <AccordionSummary id={`email-transport-${transport.key}`} expandIcon={<ChevronDownIcon />}>
                <span className="TransportRow-index">{index + 1}</span>
                <span className="TransportRow-text">
                  <strong>{emailTransportLabel(t, transport.key)}</strong>
                  <span>{transport.subtitle}</span>
                </span>
                <span className="TransportRow-pills">
                  {activeTransport === transport.key ? <StatusPill tone="warning">{t.marketing.inUse}</StatusPill> : null}
                  {transport.configured === undefined ? null : (
                    <StatusPill tone={transport.configured ? 'positive' : 'neutral'}>
                      {transport.configured ? t.marketing.configuredPill : t.marketing.notConfiguredPill}
                    </StatusPill>
                  )}
                </span>
              </AccordionSummary>
              <AccordionDetails>{transport.form}</AccordionDetails>
            </TransportRow>
          ))}
        </TransportList>
        <div className="IntegrationColumns-rail">
          <RailNotice severity="info" icon={<StudioLockIcon />}>{t.marketing.authTransportNotice}</RailNotice>
          <RailCard>
            <div className="RailCard-header"><h2>{t.marketing.routeHeading}</h2></div>
            <RouteList>
              <li>{t.marketing.routeOrders}</li>
              <li>{t.marketing.routeInvoices}</li>
              <li>{t.marketing.routeAccess}</li>
            </RouteList>
            <Link href="/panel/marketing/sends" variant="body2">{t.marketing.routeLink}</Link>
          </RailCard>
          {activePathTest}
        </div>
      </IntegrationColumns>
      <Stack spacing={3} sx={{ display: section === 'campaigns' ? 'flex' : 'none' }}>
      <SesOnboardingWizard
        enabled={credentialsConfigured && settings !== null}
        identityAlreadyVerified={identityAlreadyVerified}
        webhookEndpointStale={result.data.webhookEndpointStale}
        lastDelivery={result.data.lastSnsDelivery}
        onChecklist={setLiveChecklist}
      />
      {!credentialsConfigured ? (
        <Alert
          severity="warning"
          action={<Button size="small" color="inherit" onClick={() => {
            setSection('transactional');
            setExpandedTransports((current) => ({ ...current, ses: true }));
            requestAnimationFrame(() => document.getElementById('email-transport-ses')?.focus());
          }}>{t.marketing.ownSes}</Button>}
        >
          {t.marketing.ownSesRequired}
        </Alert>
      ) : null}
      {settings?.inSandbox === true ? <Alert severity="warning">{t.marketing.sandboxWarning}</Alert> : null}
      <MarketingReadiness
        title={t.marketing.onboarding}
        readyLabel={t.marketing.ready}
        blockedLabel={t.marketing.blocked}
        optionalLabel={t.marketing.readinessOptional}
        attentionItemsMessage={t.marketing.readinessAttentionItems}
        readyMessage={t.marketing.readinessComplete}
        items={[
          { label: t.marketing.credentialsConfigured, ready: credentialsConfigured, required: false },
          {
            label: t.marketing.identityVerified,
            ready: settings !== null && settings.identityCheckError === null && (liveChecklist?.identity ?? verified),
            caption: identityCaption,
            ...(identityCheckError === null ? {} : { blockedLabel: t.marketing.identityCheckFailedChip }),
          },
          { label: t.marketing.configurationSetConfigured, ready: liveChecklist?.configurationSet ?? (settings?.configurationSet !== null && settings?.configurationSet !== undefined) },
          { label: t.marketing.wizardSubscription, ready: liveChecklist?.snsSubscription ?? subscriptionConfirmed, required: false },
          { label: t.marketing.webhookVerified, ready: liveChecklist?.webhook ?? webhookVerified },
          { label: t.marketing.footerConfigured, ready: liveChecklist?.footer ?? footerConfigured },
          { label: t.marketing.wizardProductionAccess, ready: liveChecklist?.productionAccess ?? (settings?.quotaRefreshedAt !== null && settings?.quotaRefreshedAt !== undefined && settings?.inSandbox === false) },
          {
            label: `${t.marketing.platformPoolChecklist}: ${pool.used}/${pool.limit}`,
            ready: pool.used < pool.limit || credentialsConfigured || result.data.smtpConfigured || result.data.resendConfigured,
            required: false,
          },
        ]}
      />
      {identityCheckError === null ? null : (
        <Stack spacing="0.75rem">
          <Alert
            severity="warning"
            action={(
              <Button
                color="inherit"
                size="small"
                disabled={identityRecheck.isPending}
                onClick={() => identityRecheck.mutate(undefined)}
              >
                {t.marketing.identityCheckRetry}
              </Button>
            )}
          >
            <Typography variant="body2">{localizeIdentityError(identityCheckError, t)}</Typography>
            <Box component="details" sx={{ mt: '0.5rem' }}>
              <Typography component="summary" variant="caption" sx={{ cursor: 'pointer' }}>
                {t.marketing.identityCheckDetails}
              </Typography>
              <Typography variant="body2" sx={{ mt: '0.35rem', overflowWrap: 'anywhere' }}>
                {identityCheckError}
              </Typography>
            </Box>
          </Alert>
          {identityRecheck.error === null ? null : <WizardError error={identityRecheck.error} />}
        </Stack>
      )}
      <SectionCard title={t.marketing.sender} onSubmit={submitSender} actions={<Button type="submit" variant="contained" disabled={updating}>{senderUpdate.isPending ? t.marketing.saving : t.marketing.saveSettingsAction}</Button>}>
        <Alert severity="info">{t.marketing.identityAuthenticationHint}</Alert>
        <FormControl fullWidth>
          <FormLabel htmlFor="marketing-reply-to">{t.marketing.replyToLabel}</FormLabel>
          <OutlinedInput id="marketing-reply-to" aria-describedby="marketing-reply-to-hint" type="email" value={values.replyTo ?? ''} onChange={(event) => setReplyTo(event.target.value)} />
          <FormHelperText id="marketing-reply-to-hint">{t.marketing.replyToHint}</FormHelperText>
        </FormControl>
        <FormControl fullWidth>
          <FormLabel htmlFor="marketing-from-address">{t.marketing.fromAddressLabel}</FormLabel>
          <OutlinedInput id="marketing-from-address" type="email" value={values.fromAddress} onChange={(event) => setFromAddress(event.target.value)} required />
          {suggestedDomain === null ? null : (
            <Typography variant="caption" color="text.secondary">
              {t.marketing.identityDetectedDomainHint({ domain: suggestedDomain })}
            </Typography>
          )}
        </FormControl>
        <FormControl fullWidth>
          <FormLabel htmlFor="marketing-from-name">{t.marketing.fromNameLabel}</FormLabel>
          <OutlinedInput id="marketing-from-name" value={values.fromName} onChange={(event) => setFromName(event.target.value)} required />
        </FormControl>
        <FormControl fullWidth>
          <FormLabel htmlFor="marketing-identity">{t.marketing.identityLabel}</FormLabel>
          <Autocomplete
            freeSolo
            forcePopupIcon
            id="marketing-identity"
            options={identityOptions}
            inputValue={values.identity}
            onInputChange={(_event, value) => setIdentity(value)}
            openText={t.common.open}
            closeText={t.common.close}
            clearText={t.common.clear}
            noOptionsText={t.common.noOptions}
            renderInput={(params) => <TextField {...params} required />}
            renderOption={({ key, ...optionProps }, option) => {
              const item = detectedIdentities.find((candidate) => candidate.identity === option);
              return (
                <li key={key} {...optionProps}>
                  <Stack direction="row" useFlexGap sx={{ gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <Typography variant="body2">{option}</Typography>
                    {item?.verified === true
                      ? <Chip size="small" variant="outlined" color="success" label={t.marketing.identityDetectedInSes} />
                      : null}
                    {item?.kind === 'domain' ? (
                      <Chip
                        size="small"
                        variant="outlined"
                        color={item.dkimVerified ? 'success' : 'warning'}
                        label={item.dkimVerified ? t.marketing.identityDkimReady : t.marketing.identityDkimPending}
                      />
                    ) : null}
                  </Stack>
                </li>
              );
            }}
          />
          {accessDeniedAction === null ? null : (
            <Typography variant="caption" color="text.secondary">
              {t.marketing.identityListAccessDenied({ action: accessDeniedAction })}
            </Typography>
          )}
        </FormControl>
        <FormControlLabel
          control={<Switch checked={values.trackingEnabled} disabled={settings === null || updating} onChange={(_, checked) => trackingUpdate.mutate(settingsInput({ trackingEnabled: checked }))} />}
          label={t.marketing.trackingEnabledLabel}
        />
        <FormHelperText role="status">{trackingUpdate.isPending ? t.common.saving : trackingUpdate.isSuccess ? t.common.saved : ' '}</FormHelperText>
        {trackingUpdate.isError ? <Alert severity="error">{localizePanelError(trackingUpdate.error, t)}</Alert> : null}
        <Alert severity="info">
          {t.marketing.trackingPrivacyNote}{' '}
          <Link
            href="https://github.com/coderoadpl/togethercommunity-app/blob/main/docs/marketing-automation-api.md#open-and-click-events"
            target="_blank"
            rel="noreferrer"
          >
            {t.marketing.trackingDocsLink}
          </Link>
        </Alert>
        <FormHelperText data-testid="marketing-sender-status">
          {senderUpdate.isPending ? t.common.saving : senderUpdate.isSuccess ? t.common.saved : ' '}
        </FormHelperText>
        {senderUpdate.isError ? <Alert severity="error">{localizePanelError(senderUpdate.error, t)}</Alert> : null}
      </SectionCard>
      <SectionCard
        title={t.marketing.reputationTitle}
        description={t.marketing.reputationDescription}
      >
        {reputation.isPending ? <Typography variant="body2">{t.marketing.reputationLoading}</Typography> : null}
        {reputation.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(reputation.error, t), retry: { label: t.common.retry, onRetry: () => void reputation.refetch() } }} /> : null}
        {reputation.isSuccess ? <ReputationSummary reputation={reputation.data} /> : null}
        <FormControlLabel
          control={<Switch checked={values.autoPauseOnCritical} disabled={settings === null || updating} onChange={(_, checked) => reputationUpdate.mutate(settingsInput({ autoPauseOnCritical: checked }))} />}
          label={t.marketing.autoPauseOnCriticalLabel}
        />
        <Typography variant="body2">{t.marketing.autoPauseOnCriticalHint}</Typography>
        <FormHelperText role="status">{reputationUpdate.isPending ? t.common.saving : reputationUpdate.isSuccess ? t.common.saved : ' '}</FormHelperText>
        {reputationUpdate.isError ? <Alert severity="error">{localizePanelError(reputationUpdate.error, t)}</Alert> : null}
      </SectionCard>
      <SectionCard title={t.marketing.footer} description={t.marketing.footerRequiredHint} onSubmit={submitFooter} actions={<Button type="submit" variant="contained" disabled={settings === null || updating}>{footerUpdate.isPending ? t.marketing.saving : t.marketing.saveSettingsAction}</Button>}>
        <Typography variant="body2" color="text.secondary">{t.integrations.sellerIdentityEmail}</Typography>
        <FormControl fullWidth>
          <FormLabel htmlFor="marketing-footer-name">{t.marketing.footerLegalNameLabel}</FormLabel>
          <OutlinedInput id="marketing-footer-name" value={values.footerLegalName} onChange={(event) => setFooterLegalName(event.target.value)} />
        </FormControl>
        <FormControl fullWidth>
          <FormLabel htmlFor="marketing-footer-address">{t.marketing.footerAddressLabel}</FormLabel>
          <OutlinedInput id="marketing-footer-address" value={values.footerAddress} onChange={(event) => setFooterAddress(event.target.value)} multiline minRows={2} />
        </FormControl>
        {footerUpdate.isError ? <Alert severity="error">{localizePanelError(footerUpdate.error, t)}</Alert> : null}
      </SectionCard>
      <SectionCard title={t.marketing.webhookUrl} description={t.marketing.webhookHint}>
        {result.data.webhookUrl === null || result.data.webhookUrl === undefined ? (
          <Typography variant="body2" data-testid="marketing-webhook-url">{t.marketing.blocked}</Typography>
        ) : (
          <CopyField
            label={t.integrations.webhookUrlLabel}
            value={result.data.webhookUrl}
            testId="marketing-webhook-url"
          />
        )}
      </SectionCard>
      <SectionCard title={t.marketing.quota}>
        <Typography variant="body2">
          {settings === null || settings.quotaRefreshedAt === null
            ? t.marketing.quotaUnknown
            : t.marketing.rateQuota({ rate: settings.quotaRatePerSec, daily: settings.quotaDaily })}
        </Typography>
        {settings?.quotaRefreshedAt === null || settings?.quotaRefreshedAt === undefined ? null : <Typography variant="caption">{formatDateTime(settings.quotaRefreshedAt, language)}</Typography>}
      </SectionCard>
      <Link href="/panel/marketing/sends">{t.marketing.sendsLink}</Link>
      </Stack>
    </>
  );
};
