import { lazy, Suspense, useEffect, useState } from 'react';
import { Alert, Button, Link, Stack, Tab, Tabs, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link as RouterLink, useNavigate, useRouterState } from '@tanstack/react-router';
import type { SyntheticEvent } from 'react';
import type { TenantSecretKey } from '#core/domain/index.js';
import { actions } from '../../../api.js';
import { PanelPage, ResponsiveTable } from '../../../components/layout/index.js';
import { useTranslations, type Messages } from '../../../i18n/index.js';
import { PanelListCard, ShellBreadcrumbs, StatusPill } from '../../../theme.js';
import { PanelTextLink } from '../PanelBackLink.js';
import { StudioActivityIcon } from '../studio-nav-icons.js';
import { usePanelContext } from '../panel-context.js';
import { activeEmailTransport, emailTransportLabel } from './email-transport.js';

const ShipxSettingsCard = lazy(async () => ({ default: (await import('../settings/ShipxSettingsCard.js')).ShipxSettingsCard }));
const FurgonetkaSettingsCard = lazy(async () => ({ default: (await import('../settings/FurgonetkaSettingsCard.js')).FurgonetkaSettingsCard }));
const ApiKeysTab = lazy(async () => ({ default: (await import('./ApiKeysTab.js')).ApiKeysTab }));
const EmailTab = lazy(async () => ({ default: (await import('./EmailTab.js')).EmailTab }));
const InvoicingTab = lazy(async () => ({ default: (await import('./InvoicingTab.js')).InvoicingTab }));
const StorageTab = lazy(async () => ({ default: (await import('./StorageTab.js')).StorageTab }));
const StripeTab = lazy(async () => ({ default: (await import('./StripeTab.js')).StripeTab }));
const TelemetryTab = lazy(async () => ({ default: (await import('./TelemetryTab.js')).TelemetryTab }));
const VideoTab = lazy(async () => ({ default: (await import('./VideoTab.js')).VideoTab }));

type ConnectionSection = 'stripe' | 'email' | 'storage' | 'video' | 'invoicing' | 'carriers' | 'telemetry';
type IntegrationsSection = ConnectionSection | 'connections' | 'api-keys';

const integrationsSectionFromHash = (hash: string): IntegrationsSection => {
  switch (hash.replace(/^#/, '')) {
    case 'stripe': case 'payments': return 'stripe';
    case 'email': case 'sending': case 'ses': case 'smtp': case 'resend': return 'email';
    case 'storage': case 's3': return 'storage';
    case 'video': case 'bunny': return 'video';
    case 'invoicing': case 'ifirma': case 'ksef': return 'invoicing';
    case 'carriers': case 'shipx': case 'furgonetka': case 'furgonetka-production': case 'furgonetka-sandbox': return 'carriers';
    case 'telemetry': return 'telemetry';
    case 'api-keys': return 'api-keys';
    default: return 'connections';
  }
};

interface SessionTest {
  id: number;
  key: string;
  provider: string | null;
  explicitTransport: boolean;
  paymentConfiguration: string | null;
  passed: boolean;
  at: number;
}

const isProbeOk = (data: unknown): boolean => {
  if (typeof data !== 'object' || data === null || !('settings' in data)) return false;
  const settings = data.settings;
  return typeof settings === 'object' && settings !== null
    && 'lastProbeResult' in settings && settings.lastProbeResult === 'ok';
};

const ConnectionsOverview = ({ tests }: { tests: SessionTest[] }) => {
  const t = useTranslations();
  const copy = t.integrations;
  const secrets = useQuery(actions.tenantSecrets);
  const payment = useQuery(actions.publicPaymentConfig);
  const settings = useQuery(actions.tenantSettings);
  const email = useQuery(actions.marketingSesSettings);
  const telemetry = useQuery(actions.telemetryStore);
  const shipx = useQuery(actions.shipxSettings);
  const furgonetka = useQuery({ ...actions.furgonetka.settings, retry: false });
  const storageSource = useQuery(actions.workspaceStorageSource);
  const has = (...keys: TenantSecretKey[]) => secrets.isSuccess ? keys.every((key) => secrets.data.secrets.some((entry) => entry.key === key)) : null;
  const ses = email.data?.settings;
  const campaignReady = email.isSuccess
    ? ses?.broadcastsEnabled === true && ses.identityCheckError === null
    : null;
  const ownEmail = email.data !== undefined && (
    (email.data.credentialsConfigured && ses != null && ses.fromAddress.trim() !== '' && ses.fromName.trim() !== '')
    || email.data.smtpConfigured || email.data.resendConfigured
  );
  const transactionalConfigured = email.isSuccess
    ? ownEmail || email.data.platformPool.used < email.data.platformPool.limit
    : null;
  const production = copy.production;
  const test = copy.testEnvironment;
  const shared = copy.sharedEnvironment;
  const rows: { id: string; section: ConnectionSection; hash?: string; editable?: boolean; name: string; environment: string; configured: boolean | null; salesConfigured?: boolean | null; configurationLabel?: string; tasks: string[]; testKeys: string[]; provider?: string; campaign?: boolean }[] = [
    {
      id: 'stripe-live', section: 'stripe', name: copy.tabStripe, environment: production,
      salesConfigured: payment.data?.stripeConfigured ?? null,
      configured: secrets.data?.stripeMode === 'test' ? false : has('stripe.restrictedKey', 'stripe.webhookSecret'),
      ...(secrets.data?.stripeMode === 'test' ? { configurationLabel: copy.stripeLiveSlotTestKey } : {}),
      tasks: [copy.salesTask], testKeys: secrets.data?.stripeMode === 'test' ? [] : ['provider-test'], provider: 'payment',
    },
    { id: 'stripe-test', section: 'stripe', name: copy.tabStripe, environment: test, configured: has('stripe.testRestrictedKey', 'stripe.testWebhookSecret'), salesConfigured: payment.data?.testConfigured ?? null, tasks: [copy.salesTask], testKeys: [] },
    { id: 'email', section: 'email', name: copy.tabEmail, environment: shared, configured: transactionalConfigured, ...(email.isSuccess && !ownEmail ? { configurationLabel: t.marketing.poolTransport } : {}), tasks: [t.marketing.transactionalHeading], testKeys: ['provider-test'], provider: 'email', campaign: true },
    { id: 'storage', section: 'storage', name: copy.tabStorage, environment: shared, configured: storageSource.data?.source === 'organization' ? storageSource.data.configured : has('s3.configuration'), tasks: [copy.filesTask], testKeys: ['provider-test'], provider: 'storage' },
    { id: 'video', section: 'video', name: copy.tabVideo, environment: shared, configured: settings.isSuccess ? has('bunny.apiKey') === null ? null : has('bunny.apiKey') === true && Boolean(settings.data.settings.bunnyStreamLibraryId) : null, tasks: [copy.videoTask], testKeys: ['bunny-test'] },
    { id: 'ifirma', section: 'invoicing', name: `${copy.tabInvoicing} · iFirma`, environment: production, configured: has('ifirma.invoiceApiKey', 'ifirma.username'), tasks: [copy.invoiceTask], testKeys: ['ifirma-test'] },
    { id: 'ksef-live', section: 'invoicing', name: `${copy.tabInvoicing} · KSeF`, environment: production, configured: has('ksef.token', 'ksef.contextNip'), tasks: [copy.invoiceTask], testKeys: ['ksef-test'] },
    { id: 'ksef-test', section: 'invoicing', name: `${copy.tabInvoicing} · KSeF`, environment: test, configured: has('ksef.test.token', 'ksef.test.contextNip'), tasks: [copy.invoiceTask], testKeys: ['ksef-test-slot'] },
    ...(['production', 'sandbox'] as const).flatMap((slot) => [
      { id: `shipx-${slot}`, section: 'carriers' as const, name: `${copy.tabCarriers} · InPost ShipX`, environment: slot === 'production' ? production : test, configured: shipx.data?.[slot].configured ?? null, tasks: [copy.labelsTask], testKeys: [] },
      { id: `furgonetka-${slot}`, section: 'carriers' as const, hash: `furgonetka-${slot}`, editable: furgonetka.isSuccess, name: `${copy.tabCarriers} · Furgonetka`, environment: slot === 'production' ? production : test, configured: furgonetka.isSuccess ? furgonetka.data.slots[slot].status === 'connected' : null, tasks: [copy.labelsTask], testKeys: [] },
    ]),
    { id: 'telemetry', section: 'telemetry', name: t.telemetryStore.title, environment: shared, configured: telemetry.isSuccess ? telemetry.data.settings.connectedAt !== null : null, tasks: [t.telemetryStore.title], testKeys: ['probe'] },
  ];
  return <Stack spacing={2}>
    <Alert severity="info">{copy.connectionHonesty}</Alert>
    <PanelListCard>
    <ResponsiveTable>
      <Table size="small" aria-label={copy.tabConnections}>
        <TableHead><TableRow>{[copy.connection, copy.environment, copy.configuration, copy.lastTest, copy.readiness].map((label) => <TableCell key={label}>{label}</TableCell>)}</TableRow></TableHead>
        <TableBody>{rows.map((row) => {
          const lastTest = tests
            .filter((entry) => row.testKeys.includes(entry.key)
              && (row.provider === undefined || row.provider === entry.provider)
              && (row.provider !== 'payment' || entry.paymentConfiguration === JSON.stringify(secrets.data))
              && (row.provider !== 'email' || !entry.explicitTransport))
            .sort((left, right) => left.at - right.at)
            .at(-1);
          const passed = lastTest?.passed === true;
          return <TableRow key={row.id} data-testid={`connection-${row.id}`}>
            <TableCell>{row.editable === false ? row.name : <Link component={RouterLink} to="/panel/integrations" hash={row.hash ?? row.section}>{row.name}</Link>}</TableCell>
            <TableCell>{row.environment}</TableCell>
            <TableCell><Stack spacing={0.5} sx={{ alignItems: 'flex-start' }}>
              <StatusPill tone={row.configured === true ? 'positive' : 'neutral'}>{row.configured === null ? copy.unknown : row.configured ? copy.configured : copy.notConfigured}</StatusPill>
              {row.configurationLabel === undefined ? null : <Typography variant="caption">{row.configurationLabel}</Typography>}
            </Stack></TableCell>
            <TableCell>{lastTest === undefined ? copy.notTested : <Typography variant="body2" component="span" color={passed ? 'success.main' : 'error.main'}>{passed ? copy.testPassed : copy.sessionTestFailed}</Typography>}</TableCell>
            <TableCell><Stack spacing={0.5}>
              {row.tasks.map((task) => <Typography key={task} variant="body2">{task}: {(row.salesConfigured === undefined ? row.configured : row.salesConfigured) === false ? t.marketing.blocked : copy.readinessUnverified}</Typography>)}
              {row.campaign ? <Typography variant="body2">{t.marketing.campaignsHeading}: {campaignReady === null ? copy.unknown : campaignReady ? t.marketing.ready : t.marketing.blocked}</Typography> : null}
            </Stack></TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>
    </ResponsiveTable>
    </PanelListCard>
    <Link component={RouterLink} to="/panel/settings" hash="analytics">{copy.telemetrySplit}</Link>
  </Stack>;
};

const connectionTitle = (t: Messages, section: ConnectionSection): string => ({
  stripe: t.integrations.tabStripe,
  email: t.integrations.tabEmail,
  storage: t.integrations.tabStorage,
  video: t.integrations.tabVideo,
  invoicing: t.integrations.tabInvoicing,
  carriers: t.integrations.tabCarriers,
  telemetry: t.telemetryStore.title,
})[section];

const EmailHeaderDescription = () => {
  const t = useTranslations();
  const email = useQuery(actions.marketingSesSettings);
  return email.isSuccess ? emailTransportLabel(t, activeEmailTransport(email.data)) : null;
};

const ConnectionSectionContent = ({ section, hash }: { section: ConnectionSection; hash: string }) => {
  const t = useTranslations();
  const { tenant } = usePanelContext();
  switch (section) {
    case 'stripe': return <StripeTab />;
    case 'email': return <EmailTab initialSection={hash.replace(/^#/, '') === 'ses' ? 'campaigns' : 'transactional'} />;
    case 'storage': return <StorageTab />;
    case 'video': return <VideoTab />;
    case 'telemetry': return <><Link component={RouterLink} to="/panel/settings" hash="analytics">{t.integrations.telemetrySplit}</Link><TelemetryTab /></>;
    case 'invoicing': return <><Link component={RouterLink} to="/panel/settings" hash="sales-invoicing">{t.integrations.invoicingSplit}</Link><InvoicingTab /></>;
    case 'carriers': return <><Link component={RouterLink} to="/panel/settings" hash="shipping">{t.integrations.carriersSplit}</Link><ShipxSettingsCard canEdit={tenant.staffRole === 'owner'} /><FurgonetkaSettingsCard key={hash} initialSlot={hash === 'furgonetka-sandbox' ? 'sandbox' : 'production'} canEdit={tenant.staffRole === 'owner'} /></>;
  }
};

export const IntegrationsPanel = () => {
  const t = useTranslations();
  const navigate = useNavigate();
  const hash = useRouterState({ select: (state) => state.location.hash });
  const section = integrationsSectionFromHash(hash);
  const queryClient = useQueryClient();
  const [previousMutations] = useState(() => new Set(
    queryClient.getMutationCache().getAll().map((mutation) => mutation.mutationId),
  ));
  const [tests, setTests] = useState<SessionTest[]>([]);
  const completedTests = useMutationState({
    filters: {
      predicate: (mutation) => !previousMutations.has(mutation.mutationId)
        && (mutation.state.status === 'success' || mutation.state.status === 'error'),
    },
    select: (mutation): SessionTest => {
      const context: unknown = mutation.state.context;
      const variables: unknown = mutation.state.variables;
      const hasVariables = typeof variables === 'object' && variables !== null;
      const key = String(mutation.options.mutationKey?.at(-1) ?? '');
      const passed = mutation.state.status === 'success'
        && (key !== 'probe' || isProbeOk(mutation.state.data));
      return {
        id: mutation.mutationId,
        key,
        provider: hasVariables && 'provider' in variables && typeof variables.provider === 'string'
          ? variables.provider : null,
        paymentConfiguration: typeof context === 'object' && context !== null
          && 'paymentConfiguration' in context && typeof context.paymentConfiguration === 'string'
          ? context.paymentConfiguration : null,
        explicitTransport: hasVariables && 'emailTransport' in variables && variables.emailTransport !== undefined,
        passed,
        at: mutation.state.submittedAt,
      };
    },
  });
  useEffect(() => {
    if (completedTests.length === 0) return;
    setTests((previous) => {
      const history = new Map(previous.map((entry) => [entry.id, entry]));
      for (const entry of completedTests) history.set(entry.id, entry);
      return [...history.values()];
    });
  }, [completedTests]);
  const changeSection = (_event: SyntheticEvent, value: 'connections' | 'api-keys') => { void navigate({ hash: value }); };
  if (section !== 'connections' && section !== 'api-keys') {
    const title = connectionTitle(t, section);
    return (
      <PanelPage
        width="studio"
        title={title}
        documentTitle={`${title} · ${t.integrations.heading}`}
        backTo={(
          <ShellBreadcrumbs aria-label={t.common.breadcrumbs}>
            <PanelTextLink to="/panel/integrations" hash="connections" activeOptions={{ includeHash: true }}>{t.integrations.heading}</PanelTextLink>
            <span aria-current="page">{title}</span>
          </ShellBreadcrumbs>
        )}
        {...(section === 'email' ? {
          description: <EmailHeaderDescription />,
          action: <Button component={RouterLink} to="/panel/marketing/sends" variant="outlined" startIcon={<StudioActivityIcon />}>{t.marketing.sendsLink}</Button>,
        } : {})}
      >
        <Suspense fallback={null}>
          <ConnectionSectionContent section={section} hash={hash} />
        </Suspense>
      </PanelPage>
    );
  }
  return <PanelPage width="studio" title={t.integrations.heading} description={t.integrations.intro}>
    <Tabs value={section} onChange={changeSection} aria-label={t.integrations.tabsAria}>
      <Tab id="integrations-tab-connections" aria-controls="integrations-panel-connections" value="connections" label={t.integrations.tabConnections} />
      <Tab id="integrations-tab-api-keys" aria-controls="integrations-panel-api-keys" value="api-keys" label={t.integrations.tabApiKeys} />
    </Tabs>
    <Stack role="tabpanel" id={`integrations-panel-${section}`} aria-labelledby={`integrations-tab-${section}`} spacing={3}>
      {section === 'connections' ? <ConnectionsOverview tests={tests} /> : <Suspense fallback={null}><ApiKeysTab /></Suspense>}
    </Stack>
  </PanelPage>;
};
