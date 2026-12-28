import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {} from 'vitest/jsdom';
import { z } from 'zod';

import {
  PASSWORD_MIN_LENGTH,
  SHIPPING_EU_COUNTRIES,
  configureShipxInputSchema,
  deriveLightAccent,
  TENANT_OG_DESCRIPTION_MAX_LENGTH,
  TENANT_OG_TITLE_MAX_LENGTH,
  type ShipxSettingsView,
  type StoredShippingRate,
  type TenantRouting,
} from '#core/domain/index.js';
import { SURFACE_ASSIGNMENT_REFUSALS } from '#core/domain/surface-domain.js';

import { actions } from '../../../api.js';
import { ToastProvider } from '../../../components/ui/Toast.js';
import { FONT_MONO } from '../../../theme.js';
import { en } from '../../../i18n/en.js';
import { oauthEn } from '../../../i18n/oauth.en.js';
import { LanguageProvider, type Language, type Messages } from '../../../i18n/index.js';
import { pl } from '../../../i18n/pl.js';
import { BUILD_VERSION } from '../../../lib/build-info.js';
import { navigateFresh } from '../../../lib/navigation.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { languagePreference } from '../../../theme-mode.js';
import { PanelContextProvider } from '../panel-context.js';
import { SettingsPanel } from './SettingsPanel.js';
import { ShipxSettingsCard } from './ShipxSettingsCard.js';

vi.mock('../../../lib/navigation.js', () => ({ navigateFresh: vi.fn(), currentHostName: () => window.location.hostname }));

const initialBrowserUrl = window.location.href;
const VALID_PASSWORD = 'x'.repeat(PASSWORD_MIN_LENGTH);

interface StoredSettings {
  analyticsTagId?: string | null;
  analyticsMetaPixelId?: string | null;
  analyticsConsentCookieName?: string | null;
  analyticsConsentCookieValue?: string | null;
  analyticsLoadWithoutConsent?: boolean;
  signInNotice?: { enabled: boolean; text: string };
  supportEmail?: string | null;
  supportUrl?: string | null;
  name: string;
  socialLinks: Array<{ label: string; url: string }>;
  billingPortalUrl: string | null;
  bunnyStreamLibraryId: string | null;
  bunnyStreamCdnHostname: string | null;
  logoUrl: string | null;
  logoDarkUrl: string | null;
  accentColor: string | null;
  accentLight: string | null;
  faviconUrl: string | null;
  ogTitle?: string | null;
  ogDescription?: string | null;
  ogImageUrl?: string | null;
  termsUrl: string | null;
  privacyUrl: string | null;
  invoicingProvider?: 'ifirma' | 'ksef';
  ksefSubmissionMode?: 'automatic' | 'manual';
  invoiceVatMode?: 'rate' | 'exempt';
  invoiceVatRatePercent?: 5 | 8 | 23 | null;
  invoiceExemptionBasisKind?: 'art_113_1' | 'art_113_9' | 'art_43_1' | 'other_statute' | 'other' | null;
  invoiceExemptionBasis?: string | null;
  defaultHomeSpaceId?: string | null;
  directMessagesEnabled?: boolean;
  videoAutoplayDefault?: boolean;
  memberVideoAutoplayOverride?: boolean;
  defaultLanguage?: 'pl' | 'en';
  shippingRates?: StoredShippingRate[];
  inpostGeowidgetToken?: string | null;
  checkoutReturnOrigins?: string[];
  storefront?: { mode: 'builtin' | 'external'; externalOrigin: string | null };
}

interface StubSpace {
  id: string;
  name: string;
  publicReadOnly: boolean;
  archivedAt: string | null;
}

const staffSpace = ({ id, name, publicReadOnly, archivedAt }: StubSpace) => ({
  tenantId: 'tenant-academy',
  id,
  slug: id,
  name,
  description: null,
  visibility: 'members',
  productIds: [],
  publicReadOnly,
  position: 0,
  archivedAt,
  createdAt: '2026-07-20T08:00:00.000Z',
  stats: { posts: 0, followers: 0 },
});

interface StubCourse {
  id: string;
  name: string;
  publiclyVisible: boolean;
}

const staffCourse = ({ id, name, publiclyVisible }: StubCourse) => ({
  id,
  tenantId: 'tenant-academy',
  name,
  description: '',
  imageUrl: null,
  moduleOrder: [],
  publiclyVisible,
  legacyId: null,
  createdAt: '2026-07-20T08:00:00.000Z',
});

const EMPTY_SETTINGS: StoredSettings = {
  name: 'Academy',
  socialLinks: [],
  billingPortalUrl: null,
  bunnyStreamLibraryId: null,
  bunnyStreamCdnHostname: null,
  logoUrl: null,
  logoDarkUrl: null,
  accentColor: null,
  accentLight: null,
  faviconUrl: null,
  termsUrl: null,
  privacyUrl: null,
};

const PANEL_TENANT = {
  id: 'tenant-academy',
  slug: 'academy',
  name: 'Academy',
  staffRole: 'owner' as const,
  memberId: null,
};

const domainRequestSchema = z.object({ domain: z.string() });

const signInNoticeEditSchema = z.object({
  signInNotice: z.object({ enabled: z.boolean(), text: z.string() }).partial().transform((edit) => ({
    ...(edit.enabled === undefined ? {} : { enabled: edit.enabled }),
    ...(edit.text === undefined ? {} : { text: edit.text }),
  })).optional(),
});

const customDomainEntry = (input: {
  domain: string;
  status: 'active' | 'pending-dns' | 'provider-verification' | 'error';
  storageCorsStatus?: 'ok' | 'blocked' | 'unknown';
}) => ({
  domain: input.domain,
  verified: input.status === 'active',
  status: input.status,
  records: [{ type: 'CNAME' as const, name: input.domain, value: 'cname.vercel-dns.com', purpose: 'routing' as const, status: input.status === 'active' ? 'verified' as const : 'pending' as const }],
  lastCheckedAt: null,
  lastError: null,
  storageCorsStatus: input.storageCorsStatus ?? 'unknown',
});

const initialRouting = (storageCorsStatus: 'ok' | 'blocked' | 'unknown' = 'unknown'): TenantRouting => ({
  tenantHost: 'academy.together.example',
  storageCorsOrigins: [
    'https://academy.together.example',
    'https://courses.acme.example',
  ],
  canonicalOrigin: 'https://courses.acme.example',
  customDomains: [
    customDomainEntry({ domain: 'courses.acme.example', status: 'active', storageCorsStatus }),
    customDomainEntry({ domain: 'new.acme.example', status: 'pending-dns' }),
  ],
  customDomainTarget: 'cname.vercel-dns.com',
  apexDomainsSupported: false,
  canAddCustomDomain: true,
});

const installSettingsBackend = (
  initial: StoredSettings,
  spaces: StubSpace[] = [],
  courses: StubCourse[] | 'unavailable' = [],
  removeRedirectTo: string | null = null,
  initialRoutingState = initialRouting(),
  settingsLoad: Promise<void> = Promise.resolve(),
) => {
  let settings = { ...initial };
  const changeElsewhere = (patch: Partial<StoredSettings>) => {
    settings = { ...settings, ...patch };
  };
  const storedSettings = () => settings;
  const updates: unknown[] = [];
  const courseUpdates: unknown[] = [];
  const courseList = courses === 'unavailable' ? [] : courses;
  const domainCalls: string[] = [];
  const redirectQueries: URLSearchParams[] = [];
  let routingState = initialRoutingState;
  const readRouting = vi.fn(() => HttpResponse.json({ ok: true, data: { routing: routingState } }));

  server.use(
    http.get('/api/tenant/team', () => HttpResponse.json({ ok: true, data: { members: [] } })),
    http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [] } })),
    http.get('/api/tenant/settings', async () => {
      await settingsLoad;
      return HttpResponse.json({ ok: true, data: { settings } });
    }),
    http.get('/api/courses', () =>
      courses === 'unavailable'
        ? HttpResponse.json({ ok: false, error: { code: 'internal' } }, { status: 500 })
        : HttpResponse.json({ ok: true, data: { courses: courseList.map(staffCourse) } }),
    ),
    http.post('/api/courses/update', async ({ request }) => {
      const body = await request.json();
      courseUpdates.push(body);
      return HttpResponse.json({
        ok: true,
        data: { course: staffCourse(courseList[0] ?? { id: 'c1', name: 'Course', publiclyVisible: true }) },
      });
    }),
    http.get('/api/tenant/routing', readRouting),
    http.get('/api/tenant/redirects', ({ request }) => {
      redirectQueries.push(new URL(request.url).searchParams);
      return HttpResponse.json({ ok: true, data: { redirects: [], total: 686 } });
    }),
    http.post('/api/tenant/domains', async ({ request }) => {
      const body = domainRequestSchema.parse(await request.json());
      domainCalls.push(`add:${body.domain}`);
      routingState = {
        ...routingState,
        customDomains: [
          ...routingState.customDomains,
          customDomainEntry({ domain: body.domain, status: 'pending-dns' }),
        ],
      };
      return HttpResponse.json({ ok: true, data: { routing: routingState } });
    }),
    http.post('/api/tenant/domains/check', async ({ request }) => {
      const body = domainRequestSchema.parse(await request.json());
      domainCalls.push(`check:${body.domain}`);
      routingState = {
        ...routingState,
        customDomains: routingState.customDomains.map((entry) =>
          entry.domain === body.domain
            ? { ...entry, verified: true, status: 'active' as const, lastError: null,
                records: entry.records.map((record) => ({ ...record, status: 'verified' as const })) }
            : entry),
      };
      return HttpResponse.json({ ok: true, data: { routing: routingState } });
    }),
    http.post('/api/tenant/domains/storage-cors/check', async ({ request }) => {
      const body = domainRequestSchema.parse(await request.json());
      domainCalls.push(`cors:${body.domain}`);
      routingState = {
        ...routingState,
        customDomains: routingState.customDomains.map((entry) =>
          entry.domain === body.domain
            ? { ...entry, storageCorsStatus: 'ok' as const }
            : entry),
      };
      return HttpResponse.json({ ok: true, data: { routing: routingState } });
    }),
    http.post('/api/tenant/domains/remove', async ({ request }) => {
      const body = domainRequestSchema.parse(await request.json());
      domainCalls.push(`remove:${body.domain}`);
      const customDomains = routingState.customDomains.filter((entry) => entry.domain !== body.domain);
      const canonicalHost = customDomains.find((entry) => entry.verified)?.domain ?? routingState.tenantHost;
      routingState = { ...routingState, customDomains, canonicalOrigin: `https://${canonicalHost}` };
      return HttpResponse.json({
        ok: true,
        data: { routing: routingState, redirectTo: removeRedirectTo },
      });
    }),
    http.get('/api/spaces/staff', () =>
      HttpResponse.json({ ok: true, data: { spaces: spaces.map(staffSpace) } }),
    ),
    http.get('*', ({ request }) =>
      new URL(request.url).pathname.endsWith('/passkey/list-user-passkeys')
        ? HttpResponse.json([])
        : undefined),
    http.post('/api/tenant/settings', async ({ request }) => {
      const body = await request.json();
      updates.push(body);
      if (typeof body === 'object' && body !== null) {
        const signInNotice = signInNoticeEditSchema.parse(body).signInNotice;
        settings = {
          ...settings,
          ...body,
          ...(signInNotice === undefined ? {} : { signInNotice: { enabled: false, text: '', ...settings.signInNotice, ...signInNotice } }),
        };
      }
      return HttpResponse.json({ ok: true, data: { settings } });
    }),
  );

  return { updates, courseUpdates, domainCalls, redirectQueries, readRouting, changeElsewhere, storedSettings };
};

const renderPanel = (
  initial: StoredSettings = EMPTY_SETTINGS,
  emailVerified = true,
  spaces: StubSpace[] = [],
  courses: StubCourse[] | 'unavailable' = [],
  removeRedirectTo: string | null = null,
  options: { routing?: ReturnType<typeof initialRouting>; language?: Language; staffRole?: 'owner' | 'admin' | null; settingsLoad?: Promise<void> } = {},
) => {
  languagePreference.save(options.language ?? 'en');
  const { updates, courseUpdates, domainCalls, redirectQueries, readRouting, changeElsewhere, storedSettings } =
    installSettingsBackend(initial, spaces, courses, removeRedirectTo, options.routing, options.settingsLoad);

  const rootRoute = createRootRoute();
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/settings',
    component: () => (
      <PanelContextProvider
        value={{ tenant: { ...PANEL_TENANT, staffRole: options.staffRole === undefined ? 'owner' : options.staffRole }, email: 'creator3@together.dev', emailVerified }}
      >
        <SettingsPanel />
      </PanelContextProvider>
    ),
  });
  const integrationsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/integrations',
    component: () => <div data-testid="integrations-route" />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([settingsRoute, integrationsRoute]),
    history: createMemoryHistory({
      initialEntries: [`/panel/settings${window.location.hash}`],
    }),
  });

  const { queryClient } = renderWithProviders(
    <LanguageProvider>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </LanguageProvider>,
  );

  return { queryClient, router, updates, courseUpdates, domainCalls, redirectQueries, readRouting, changeElsewhere, storedSettings };
};

const openSettingsSection = async (label: string) => {
  await userEvent.click(await screen.findByRole('tab', { name: label }));
};

const openAccountSecurity = async () => {
  await openSettingsSection(en.settingsNavigation.security);
  await openSettingsSection(en.settingsNavigation.teamAccount);
};

const findToast = async (kind: 'success' | 'error') =>
  screen.findByTestId(new RegExp(`^toast-${kind}-`));

const queryToast = (kind: 'success' | 'error') =>
  screen.queryByTestId(new RegExp(`^toast-${kind}-`));

afterEach(() => {
  vi.mocked(navigateFresh).mockClear();
  jsdom.reconfigure({ url: initialBrowserUrl });
  window.history.replaceState(null, '', '/');
});

describe('SettingsPanel information architecture', () => {
  beforeEach(() => window.history.replaceState(null, '', '/panel/settings#addresses'));

  it('groups settings into nine localized pages and defaults to the platform page', async () => {
    window.history.replaceState(null, '', '/panel/settings');
    renderPanel();

    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      en.settingsNavigation.company,
      en.settingsNavigation.brand,
      en.settingsNavigation.salesInvoicing,
      en.shipping.settingsHeading,
      en.settingsNavigation.legal,
      en.analyticsSettings.heading,
      en.settingsNavigation.addresses,
      en.settingsNavigation.security,
      en.settingsNavigation.diagnostics,
    ]);
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'settings-panel-platform');
    expect(document.querySelector('#support')).not.toBeNull();
    expect(screen.queryByTestId('billing-portal-url')).not.toBeInTheDocument();
  });

  it('summarises the redirects in one line that links to their page', async () => {
    const { redirectQueries } = renderPanel();

    await waitFor(() => {
      expect(redirectQueries.map((query) => query.get('limit'))).toEqual(['0']);
    });
    const summary = await screen.findByTestId('tenant-redirects-summary');
    expect(summary).toHaveTextContent(en.tenantDomains.redirectsCount({ count: 686 }));
    expect(within(summary).getByRole('link', { name: `${en.tenantDomains.redirectsManage} →` }))
      .toHaveAttribute('href', '/panel/settings/redirects');
  });

  it.each([{ language: 'en', t: en }, { language: 'pl', t: pl }] as const)(
    'shows reservation deadlines and expired-domain recovery in $language', async ({ language, t }) => {
      const host = 'pending.example.net';
      const expired = 'expired.example.net';
      const heldUntil = '2026-09-15T00:00:00.000Z';
      renderPanel(EMPTY_SETTINGS, true, [], [], null, { language, routing: {
        ...initialRouting(),
        customDomains: [{ ...customDomainEntry({ domain: host, status: 'pending-dns' }), heldUntil }],
        expiredCustomDomains: [expired],
      } });
      const deadline = await screen.findByTestId(`tenant-domain-held-until-${host}`);
      expect(deadline.textContent).toContain('2026');
      const notice = await screen.findByTestId(`tenant-domain-expired-${expired}`);
      expect(notice).toHaveTextContent(t.tenantDomains.expired({ domain: expired }));
      expect(screen.queryByTestId(`tenant-domain-${expired}`)).not.toBeInTheDocument();
      expect(screen.getByTestId('tenant-domain-input')).toBeEnabled();
      expect(screen.getByTestId('tenant-domain-add')).toHaveTextContent(t.tenantDomains.add);
    },
  );

  it('keeps verified ownership beside pending routing and collapses active records', async () => {
    renderPanel();
    await screen.findByTestId('tenant-domain-check-new.acme.example');
    const host = 'courses.example.org';
    const records = [
      { type: 'CNAME', name: host, value: 'routing.example.org', purpose: 'routing', status: 'pending' },
      { type: 'TXT', name: `_vercel.${host}`, value: 'challenge', purpose: 'ownership', status: 'verified' },
    ];
    const routing = {
      ...initialRouting(),
      customDomains: [{
        domain: host, verified: false, status: 'pending-dns', records,
        lastCheckedAt: null, lastError: null, storageCorsStatus: 'unknown' as const,
      }],
    };
    server.use(
      http.get('/api/tenant/routing', () => HttpResponse.json({ ok: true, data: { routing } })),
      http.post('/api/tenant/domains/check', () => HttpResponse.json({ ok: true, data: { routing } })),
    );
    await userEvent.click(screen.getByTestId('tenant-domain-check-new.acme.example'));
    const ownership = await screen.findByTestId(`dns-record-TXT-_vercel.${host}`);
    expect(ownership).toHaveTextContent(en.tenantDomains.recordVerified);
    expect(screen.getByTestId(`dns-record-CNAME-${host}`)).toHaveTextContent(en.tenantDomains.recordPending);
    expect(await within(ownership).findByTestId(`dns-record-name-TXT-_vercel.${host}`)).toHaveTextContent(`_vercel.${host}`);
    expect(await within(ownership).findByTestId(`dns-record-value-TXT-_vercel.${host}`)).toHaveTextContent('challenge');
    routing.customDomains[0] = {
      domain: host, lastCheckedAt: null, lastError: null, verified: true, status: 'active',
      records: records.map((record) => ({ ...record, status: 'verified' })), storageCorsStatus: 'unknown' as const,
    };
    await userEvent.click(screen.getByTestId(`tenant-domain-check-${host}`));
    const summary = await screen.findByText(en.tenantDomains.recordsSummary({ count: 2 }));
    expect(summary.closest('details')).not.toHaveAttribute('open');
    await userEvent.click(summary);
    expect(summary.closest('details')).toHaveAttribute('open');
    expect(screen.getByTestId(`dns-record-TXT-_vercel.${host}`)).toHaveTextContent(en.tenantDomains.recordVerified);
    expect(screen.getByTestId(`dns-record-CNAME-${host}`)).toHaveTextContent(en.tenantDomains.recordVerified);
  });

  it('shows the workspace address with verified and pending custom domains', async () => {
    renderPanel();

    const address = await screen.findByTestId('tenant-workspace-address');
    expect(address).toHaveTextContent('academy.together.example');
    expect(address).toHaveStyle({ fontFamily: FONT_MONO });
    expect(await screen.findByTestId('tenant-domain-status-courses.acme.example'))
      .toHaveTextContent(en.tenantDomains.statusActive);
    const pending = await screen.findByTestId('tenant-domain-new.acme.example');
    expect(pending).toHaveTextContent(en.tenantDomains.statusPendingDns);
    expect(screen.getByTestId('dns-record-value-CNAME-new.acme.example'))
      .toHaveTextContent('cname.vercel-dns.com');
  });

  it.each([{ language: 'en' as const, t: en }, { language: 'pl' as const, t: pl }])('renders independent DNS proof states and localized status in $language', async ({ language, t }) => {
    const host = 'shop.example.net';
    const txt = `_together.${host}`;
    const warning = en.tenantDomains.dnsReasons.httpNotVerified;
    const { domainCalls } = renderPanel(EMPTY_SETTINGS, true, [], [], null, { language, routing: {
      ...initialRouting(), customDomainTarget: 'edge.example.org', customDomains: [{
        ...customDomainEntry({ domain: host, status: 'pending-dns' }), lastError: warning,
        records: [
          { type: 'CNAME', name: host, value: 'edge.example.org', purpose: 'routing', status: 'pending' },
          { type: 'TXT', name: txt, value: 'example-ownership-token', purpose: 'ownership', status: 'verified' },
        ],
      }],
    } });
    const check = await screen.findByTestId(`tenant-domain-check-${host}`);
    expect(screen.getByTestId(`tenant-domain-status-${host}`)).toHaveTextContent(t.tenantDomains.statusPendingDns);
    expect(screen.getByTestId(`dns-record-TXT-${txt}`)).toHaveTextContent(t.tenantDomains.recordVerified);
    expect(screen.getByTestId(`dns-record-CNAME-${host}`)).toHaveTextContent(t.tenantDomains.recordPending);
    expect(screen.getByTestId(`dns-record-value-TXT-${txt}`)).toHaveTextContent('example-ownership-token');
    expect(screen.getByText(t.tenantDomains.dnsReasons.httpNotVerified)).toBeInTheDocument();
    await userEvent.click(check);
    await waitFor(() => expect(screen.getByTestId(`tenant-domain-status-${host}`)).toHaveTextContent(t.tenantDomains.statusActive));
    expect(domainCalls).toEqual([`check:${host}`]);
    expect(screen.queryByText(t.tenantDomains.dnsReasons.httpNotVerified)).not.toBeInTheDocument();
  });

  it.each([
    { language: 'en' as const, t: en, action: 'add' },
    { language: 'pl' as const, t: pl, action: 'add' },
    { language: 'en' as const, t: en, action: 'check' },
    { language: 'pl' as const, t: pl, action: 'check' },
  ])('shows the public delegation instruction for $action in $language', async ({ language, t, action }) => {
    renderPanel(EMPTY_SETTINGS, true, [], [], null, { language });
    await screen.findByTestId('tenant-domain-input');
    server.use(http.post(action === 'add' ? '/api/tenant/domains' : '/api/tenant/domains/check', () => HttpResponse.json({
      ok: false, error: { code: 'unavailable', message: en.tenantDomains.dnsReasons.delegationRequired },
    }, { status: 503 })));
    if (action === 'add') {
      await userEvent.type(screen.getByTestId('tenant-domain-input'), 'shop.example.net');
      await userEvent.click(screen.getByTestId('tenant-domain-add'));
    } else {
      await userEvent.click(screen.getByTestId('tenant-domain-check-new.acme.example'));
    }
    expect(await findToast('error')).toHaveTextContent(t.tenantDomains.dnsReasons.delegationRequired);
  });

  it('copies the workspace address', async () => {
    const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderPanel();

    await userEvent.click(await screen.findByTestId('tenant-workspace-address-copy'));

    expect(writeText).toHaveBeenCalledWith('academy.together.example');
  });

  it('renders active domain checks as quiet links and pending checks as buttons', async () => {
    const { domainCalls } = renderPanel();

    const active = await screen.findByTestId('tenant-domain-check-courses.acme.example');
    expect(active).toHaveClass('MuiLink-root', 'MuiTypography-caption');
    expect(active).not.toHaveClass('MuiButton-root');
    expect(screen.getByTestId('tenant-domain-check-new.acme.example')).toHaveClass('MuiButton-root');
    await userEvent.click(active);

    await waitFor(() => { expect(domainCalls).toEqual(['check:courses.acme.example']); });
  });

  it.each([
    { language: 'en' as const, t: en },
    { language: 'pl' as const, t: pl },
  ])('shows the blocked storage CORS warning in $language', async ({ language, t }) => {
    renderPanel(EMPTY_SETTINGS, true, [], [], null, { routing: initialRouting('blocked'), language });

    const hint = await screen.findByTestId('tenant-domain-cors-hint-courses.acme.example');
    expect(hint).toHaveTextContent(t.tenantDomains.storageCorsHint);
    expect(within(hint).getByRole('link', { name: t.tenantDomains.storageCorsLink }))
      .toHaveAttribute('href', '/panel/integrations#storage');
    expect(screen.queryByTestId('tenant-domain-cors-unknown-courses.acme.example')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tenant-domain-cors-hint-new.acme.example')).not.toBeInTheDocument();
  });

  it.each([
    { language: 'en' as const, t: en },
    { language: 'pl' as const, t: pl },
  ])('shows the unknown storage CORS caption and check action in $language', async ({ language, t }) => {
    const { domainCalls } = renderPanel(EMPTY_SETTINGS, true, [], [], null, {
      routing: initialRouting('unknown'),
      language,
    });

    const unknown = await screen.findByTestId('tenant-domain-cors-unknown-courses.acme.example');
    expect(unknown).toHaveTextContent(t.tenantDomains.storageCorsUnknown);
    expect(within(unknown).getByRole('button', { name: t.tenantDomains.storageCorsCheck })).toBeEnabled();
    expect(screen.queryByTestId('tenant-domain-cors-hint-courses.acme.example')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('tenant-domain-cors-check-courses.acme.example'));

    await waitFor(() => { expect(domainCalls).toContain('cors:courses.acme.example'); });
    await waitFor(() => {
      expect(screen.queryByTestId('tenant-domain-cors-unknown-courses.acme.example')).not.toBeInTheDocument();
    });
  });

  it.each(['en', 'pl'] as const)('hides storage CORS copy once the verified origin is ok in %s', async (language) => {
    renderPanel(EMPTY_SETTINGS, true, [], [], null, { routing: initialRouting('ok'), language });

    await screen.findByTestId('tenant-domain-courses.acme.example');

    expect(screen.queryByTestId('tenant-domain-cors-hint-courses.acme.example')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tenant-domain-cors-unknown-courses.acme.example')).not.toBeInTheDocument();
  });

  it('warns about signing in again until a custom domain is verified', async () => {
    renderPanel();

    await screen.findByTestId('tenant-domain-courses.acme.example');
    expect(screen.queryByTestId('tenant-domain-warning')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('tenant-domain-remove-courses.acme.example'));
    await userEvent.click(await screen.findByTestId('tenant-domain-remove-confirm'));

    expect(await screen.findByTestId('tenant-domain-warning'))
      .toHaveTextContent(en.tenantDomains.firstDomainWarning);
    expect(screen.getByTestId('tenant-domain-new.acme.example')).toBeInTheDocument();
  });

  it('reports a refused domain with one message that names no other workspace', async () => {
    renderPanel();

    await screen.findByTestId('tenant-domain-input');
    server.use(http.post('/api/tenant/domains', () => HttpResponse.json(
      { ok: false, error: { code: 'conflict', message: 'This domain cannot be connected' } },
      { status: 409 },
    )));

    await userEvent.type(screen.getByTestId('tenant-domain-input'), 'taken.acme.example');
    await userEvent.click(screen.getByTestId('tenant-domain-add'));

    expect(await findToast('error'))
      .toHaveTextContent(en.tenantDomains.conflict);
  });

  it('advises using a subdomain unless apex routing is configured', async () => {
    renderPanel();

    expect(await screen.findByTestId('tenant-domain-hint'))
      .toHaveTextContent(en.tenantDomains.addHint);
  });

  it('does not advise using a subdomain when apex routing is configured', async () => {
    const { queryClient } = renderPanel();
    await screen.findByTestId('tenant-domain-hint');
    server.use(http.get('/api/tenant/routing', () => HttpResponse.json({
      ok: true,
      data: { routing: { ...initialRouting(), apexDomainsSupported: true } },
    })));
    await queryClient.invalidateQueries();

    await waitFor(() => {
      expect(screen.queryByTestId('tenant-domain-hint')).not.toBeInTheDocument();
    });
  });

  it('quotes the provider when it refuses the domain for good', async () => {
    renderPanel();

    await screen.findByTestId('tenant-domain-input');
    server.use(http.post('/api/tenant/domains', () => HttpResponse.json(
      {
        ok: false,
        error: {
          code: 'integration_unavailable',
          message: 'Vercel: Domain is already in use by another project',
        },
      },
      { status: 502 },
    )));

    await userEvent.type(screen.getByTestId('tenant-domain-input'), 'taken.acme.example');
    await userEvent.click(screen.getByTestId('tenant-domain-add'));

    expect(await findToast('error'))
      .toHaveTextContent('Vercel: Domain is already in use by another project');
  });

  it('shows the derived canonical address and its explanation', async () => {
    renderPanel();
    const address = await screen.findByTestId('tenant-canonical-address');
    expect(address).toHaveTextContent(en.tenantDomains.canonicalAddress);
    expect(address).toHaveTextContent('https://courses.acme.example');
    expect(address).toHaveTextContent(en.tenantDomains.canonicalExplanation);
  });

  it('shows the recorded error after a check the provider failed', async () => {
    renderPanel();

    await screen.findByTestId('tenant-domain-check-new.acme.example');
    let checked = false;
    server.use(
      http.get('/api/tenant/routing', () => HttpResponse.json({
        ok: true,
        data: {
          routing: {
            tenantHost: 'academy.together.example',
            storageCorsOrigins: ['https://academy.together.example'],
            canonicalOrigin: 'https://academy.together.example',
            customDomains: [{
              domain: 'new.acme.example',
              verified: false,
              status: checked ? 'error' : 'pending-dns',
              records: [],
              lastCheckedAt: null,
              lastError: checked ? 'Vercel is unreachable' : null,
              storageCorsStatus: 'unknown',
            }],
            customDomainTarget: 'cname.vercel-dns.com',
            apexDomainsSupported: false,
            canAddCustomDomain: true,
          },
        },
      })),
      http.post('/api/tenant/domains/check', () => {
        checked = true;
        return HttpResponse.json(
          { ok: false, error: { code: 'integration_unavailable', message: 'Vercel is unreachable' } },
          { status: 502 },
        );
      }),
    );

    await userEvent.click(screen.getByTestId('tenant-domain-check-new.acme.example'));

    await waitFor(() => {
      expect(screen.getByTestId('tenant-domain-status-new.acme.example'))
        .toHaveTextContent(en.tenantDomains.statusError);
    });
    expect(screen.getByTestId('tenant-domain-new.acme.example'))
      .toHaveTextContent('Vercel is unreachable');
    expect(screen.getByTestId('tenant-domain-check-new.acme.example')).toHaveClass('MuiButton-root');
  });

  it('adds a domain and lists it as waiting for DNS', async () => {
    const { domainCalls } = renderPanel();

    await userEvent.type(await screen.findByTestId('tenant-domain-input'), 'shop.acme.example');
    await userEvent.click(screen.getByTestId('tenant-domain-add'));

    const added = await screen.findByTestId('tenant-domain-shop.acme.example');
    expect(added).toHaveTextContent(en.tenantDomains.statusPendingDns);
    expect(screen.getByTestId('dns-record-value-CNAME-shop.acme.example'))
      .toHaveTextContent('cname.vercel-dns.com');
    expect(domainCalls).toEqual(['add:shop.acme.example']);
    expect(await findToast('success')).toHaveTextContent(en.common.saved);
  });

  it('checks a pending domain and shows it as active', async () => {
    const { domainCalls } = renderPanel();

    await userEvent.click(await screen.findByTestId('tenant-domain-check-new.acme.example'));

    await waitFor(() => {
      expect(screen.getByTestId('tenant-domain-status-new.acme.example'))
        .toHaveTextContent(en.tenantDomains.statusActive);
    });
    expect(domainCalls).toEqual(['check:new.acme.example']);
    expect(screen.getByTestId('tenant-domain-check-new.acme.example')).toHaveClass('MuiLink-root');
    expect(queryToast('success')).not.toBeInTheDocument();
  });

  it('offers the record name and value as separate copy fields', async () => {
    const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderPanel();

    const record = await screen.findByTestId('dns-record-CNAME-new.acme.example');
    expect(within(record).getByTestId('dns-record-name-CNAME-new.acme.example'))
      .toHaveTextContent('new.acme.example');

    await userEvent.click(screen.getByTestId('dns-record-value-CNAME-new.acme.example-copy'));

    expect(writeText).toHaveBeenCalledWith('cname.vercel-dns.com');
    await waitFor(() => {
      expect(screen.getByTestId('dns-record-value-CNAME-new.acme.example-copied'))
        .toHaveTextContent(en.copyField.copied);
    });
  });

  it('stays silent about copying when the clipboard refuses the record', async () => {
    const writeText = vi.fn<(value: string) => Promise<void>>()
      .mockRejectedValue(new Error('Clipboard denied'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderPanel();

    await userEvent.click(
      await screen.findByTestId('dns-record-value-CNAME-new.acme.example-copy'),
    );

    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(screen.getByTestId('dns-record-value-CNAME-new.acme.example-copied'))
      .toHaveTextContent('');
  });

  it('removes a domain only after the owner confirms', async () => {
    const redirectTo = 'https://academy.together.example/panel/settings';
    const { domainCalls, readRouting } = renderPanel(EMPTY_SETTINGS, true, [], [], redirectTo);

    await userEvent.click(await screen.findByTestId('tenant-domain-remove-courses.acme.example'));
    expect(await screen.findByText(en.tenantDomains.removeConfirmTitle)).toBeInTheDocument();
    expect(screen.queryByTestId('tenant-domain-remove-current-address')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('confirm-dialog-cancel'));
    expect(domainCalls).toEqual([]);

    await userEvent.click(screen.getByTestId('tenant-domain-remove-courses.acme.example'));
    await userEvent.click(await screen.findByTestId('tenant-domain-remove-confirm'));

    await waitFor(() => {
      expect(screen.queryByTestId('tenant-domain-courses.acme.example')).not.toBeInTheDocument();
    });
    expect(domainCalls).toEqual(['remove:courses.acme.example']);
    const redirect = await screen.findByTestId('tenant-domain-redirect');
    expect(redirect).toHaveTextContent(en.tenantDomains.removedRedirect);
    expect(within(redirect).getByRole('link', { name: redirectTo }))
      .toHaveAttribute('href', redirectTo);
    expect(screen.getByTestId('tenant-canonical-address')).toHaveTextContent('https://academy.together.example');
    expect(readRouting).toHaveBeenCalledTimes(2);
    expect(navigateFresh).not.toHaveBeenCalled();
    expect(queryToast('success')).not.toBeInTheDocument();
  });

  it('replaces the removed host with the new canonical address after confirmation without refetching', async () => {
    jsdom.reconfigure({ url: 'https://courses.acme.example/panel/settings?source=studio#domains' });
    const routing = initialRouting();
    routing.customDomains.push(customDomainEntry({ domain: 'school.acme.example', status: 'active' }));
    const { domainCalls, readRouting } = renderPanel(
      EMPTY_SETTINGS, true, [], [], 'https://academy.together.example/panel/settings', { routing },
    );

    const remove = await screen.findByTestId('tenant-domain-remove-courses.acme.example');
    await userEvent.click(remove);
    expect(await screen.findByTestId('tenant-domain-remove-current-address'))
      .toHaveTextContent(en.tenantDomains.removeConfirmCurrentAddress);
    await userEvent.click(await screen.findByTestId('confirm-dialog-cancel'));
    expect(domainCalls).toEqual([]);
    expect(navigateFresh).not.toHaveBeenCalled();

    await userEvent.click(remove);
    await userEvent.click(await screen.findByTestId('tenant-domain-remove-confirm'));

    await waitFor(() => expect(navigateFresh).toHaveBeenCalledWith(
      'https://school.acme.example/panel/settings?source=studio#domains', { replace: true },
    ));
    expect(navigateFresh).toHaveBeenCalledTimes(1);
    expect(domainCalls).toEqual(['remove:courses.acme.example']);
    expect(readRouting).toHaveBeenCalledTimes(1);
  });

  it('stays on the current host when removal fails', async () => {
    jsdom.reconfigure({ url: 'https://courses.acme.example/panel/settings#domains' });
    const { readRouting } = renderPanel();
    server.use(http.post('/api/tenant/domains/remove', () => HttpResponse.json({
      ok: false,
      error: { code: 'integration_unavailable', message: 'Domain provider unavailable' },
    }, { status: 503 })));

    await userEvent.click(await screen.findByTestId('tenant-domain-remove-courses.acme.example'));
    await userEvent.click(await screen.findByTestId('tenant-domain-remove-confirm'));

    expect(await findToast('error')).toHaveTextContent('Domain provider unavailable');
    expect(navigateFresh).not.toHaveBeenCalled();
    expect(readRouting).toHaveBeenCalledTimes(1);
  });

  it('closes the dialog and refreshes the list when the domain was already removed', async () => {
    const { queryClient, readRouting } = renderPanel();
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
    const routing = initialRouting();
    server.use(http.post('/api/tenant/domains/remove', () => {
      readRouting.mockImplementation(() => HttpResponse.json({ ok: true, data: { routing: {
        ...routing,
        customDomains: routing.customDomains.filter(({ domain }) => domain !== 'courses.acme.example'),
      } } }));
      return HttpResponse.json({
        ok: false,
        error: { code: 'not_found', message: 'This domain is not connected to your workspace' },
      }, { status: 404 });
    }));

    await userEvent.click(await screen.findByTestId('tenant-domain-remove-courses.acme.example'));
    await userEvent.click(await screen.findByTestId('tenant-domain-remove-confirm'));

    await waitFor(() => {
      expect(screen.queryByTestId('tenant-domain-courses.acme.example')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.queryByTestId('tenant-domain-remove-confirm')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('tenant-domain-new.acme.example')).toBeInTheDocument();
    expect(invalidateQueries).toHaveBeenCalledWith(actions.surfaceAssignmentsInvalidates());
    expect(await findToast('error')).toBeInTheDocument();
  });

  it('sends the retired billing deep link to the integrations stripe tab', async () => {
    window.history.replaceState(null, '', '/panel/settings#billing');

    const { router } = renderPanel();

    expect(await screen.findByTestId('integrations-route')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/panel/integrations');
    expect(router.state.location.hash).toBe('stripe');
  });

  it('opens the company tab for billing and support deep links', async () => {
    window.history.replaceState(null, '', '/panel/settings#support');

    renderPanel();

    expect(await screen.findByRole('tab', { name: en.settingsNavigation.company })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(document.querySelector('#support')).not.toBeNull();
  });

  it('opens the security tab from its deep link', async () => {
    window.history.replaceState(null, '', '/panel/settings#security');

    renderPanel();

    expect(await screen.findByRole('tab', { name: en.settingsNavigation.security })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await screen.findByTestId('security-reset-password')).toBeInTheDocument();
    expect(screen.getByTestId('passkey-name')).toBeInTheDocument();
  });

  it('follows a router-driven hash change while the panel stays mounted', async () => {
    const { router } = renderPanel();
    await screen.findByRole('tab', { name: en.settingsNavigation.company });

    await router.navigate({ to: '/panel/settings', hash: 'branding' });

    expect(await screen.findByRole('tab', { name: en.settingsNavigation.brand })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('records the active tab in the router hash', async () => {
    const { router } = renderPanel();

    await openSettingsSection(en.settingsNavigation.legal);

    expect(router.state.location.hash).toBe('legal');
  });
});

describe('SettingsPanel build information', () => {
  it('shows matching browser and server versions from the health action', async () => {
    renderPanel();
    await openSettingsSection(en.settingsNavigation.diagnostics);

    expect(await screen.findByText(`${en.buildInfo.serverVersion}: ${BUILD_VERSION}`))
      .toBeInTheDocument();
    expect(screen.queryByTestId('build-mismatch-warning')).not.toBeInTheDocument();
  });

  it('warns when the health action reports a different server build', async () => {
    server.use(
      http.get('/api/health', () =>
        HttpResponse.json({
          ok: true,
          data: {
            status: 'ok',
            database: 'up',
            version: '999.0.0',
            sha: 'unknown',
            environment: 'test',
            production: false,
            commit: null,
            databaseFingerprint: null,
            expectedMigrations: 82,
            appliedMigrations: 82,
            schemaCurrent: true,
            schemaFingerprint: 'c087b16a6bb6',
            schemaFingerprintMatch: true,
            ksefValidator: 'ok',
          },
        }),
      ),
    );
    renderPanel();
    await openSettingsSection(en.settingsNavigation.diagnostics);

    expect(await screen.findByTestId('build-mismatch-warning')).toHaveTextContent(
      en.buildInfo.mismatch,
    );
  });
});

describe('SettingsPanel security', () => {
  it.each([false, true])('shows sign-in client activation settings only when enabled (%s)', async (enabled) => {
    const data = { tenants: [], canCreateTenant: false, ...(enabled ? { oidcProviderEnabled: true } : {}) };
    server.use(http.get('/api/tenants', () => HttpResponse.json({ ok: true, data })));
    const { queryClient } = renderPanel();
    await openAccountSecurity();
    if (enabled) expect(await screen.findByRole('button', { name: oauthEn.manageClients })).toBeVisible();
    else {
      await waitFor(() => expect(queryClient.getQueryData(actions.tenants.queryKey)).toMatchObject(data));
      expect(screen.queryByRole('button', { name: oauthEn.manageClients })).toBeNull();
    }
  });

  it.each(['owner', 'admin', null] as const)('loads the audit log only for authorized staff role %s', async (staffRole) => {
    const readAudit = vi.fn(() => HttpResponse.json({ ok: true, data: { events: [], nextCursor: null } }));
    server.use(http.get('/api/tenant/audit-events', readAudit));
    renderPanel(EMPTY_SETTINGS, true, [], [], null, { staffRole });
    await openSettingsSection(en.settingsNavigation.security);
    const tabs = await screen.findByRole('tablist', { name: en.settingsNavigation.teamTabsAria });
    if (staffRole === null) {
      expect(within(tabs).queryByRole('tab', { name: en.settingsNavigation.teamActivity })).not.toBeInTheDocument();
      expect(await screen.findByTestId('security-settings')).toBeInTheDocument();
      expect(screen.queryByText(en.members.auditLogHeading)).not.toBeInTheDocument();
      expect(readAudit).not.toHaveBeenCalled();
    } else {
      await userEvent.click(within(tabs).getByRole('tab', { name: en.settingsNavigation.teamActivity }));
      expect(await screen.findByText(en.members.auditLogEmpty)).toBeInTheDocument();
      expect(readAudit).toHaveBeenCalledOnce();
    }
  });

  it('splits the owner security section into people, account and activity tabs', async () => {
    renderPanel();
    await openSettingsSection(en.settingsNavigation.security);
    const tabs = await screen.findByRole('tablist', { name: en.settingsNavigation.teamTabsAria });
    expect(within(tabs).getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      en.settingsNavigation.teamPeople,
      en.settingsNavigation.teamAccount,
      en.settingsNavigation.teamActivity,
    ]);
    expect(within(tabs).getByRole('tab', { name: en.settingsNavigation.teamPeople })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('team-settings')).toBeInTheDocument();
    expect(screen.queryByTestId('security-settings')).not.toBeInTheDocument();
  });

  it('opens the team activity tab from its deep link', async () => {
    server.use(http.get('/api/tenant/audit-events', () => HttpResponse.json({ ok: true, data: { events: [], nextCursor: null } })));
    window.history.replaceState(null, '', '/panel/settings#team-activity');
    renderPanel();
    expect(await screen.findByRole('tab', { name: en.settingsNavigation.teamActivity })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText(en.members.auditLogEmpty)).toBeInTheDocument();
  });

  it('mounts passkey and two-factor management on the creator surface', async () => {
    renderPanel();
    await openAccountSecurity();

    expect(await screen.findByTestId('passkeys-empty')).toHaveTextContent(en.security.noPasskeys);
    expect(screen.getByLabelText(en.security.passkeyPasswordLabel)).toBeInTheDocument();
    expect(screen.getByTestId('regenerate-backup-codes')).toBeInTheDocument();
    expect(screen.getByTestId('disable-2fa')).toBeInTheDocument();
  });

  it('shows the creator verification state and resends the link', async () => {
    let body: unknown;
    server.use(http.post('*', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ status: true });
    }));
    renderPanel(EMPTY_SETTINGS, false);
    await openAccountSecurity();

    expect(await screen.findByText(en.emailVerification.pending({ email: 'creator3@together.dev' })))
      .toBeInTheDocument();
    await userEvent.click(screen.getByTestId('resend-verification-email'));
    expect(await findToast('success')).toHaveTextContent(en.emailVerification.sent);
    expect(body).toEqual({
      email: 'creator3@together.dev',
      callbackURL: 'http://localhost:3000/login?verification=verified',
    });
  });

  it('changes the creator password and keeps the reset path mounted', async () => {
    let body: unknown;
    server.use(
      http.post('*', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ status: true });
      }),
    );
    renderPanel();
    await openAccountSecurity();

    await userEvent.type(await screen.findByTestId('change-current-password'), 'current-password');
    await userEvent.type(screen.getByTestId('change-new-password'), VALID_PASSWORD);
    await userEvent.type(screen.getByTestId('change-confirm-password'), VALID_PASSWORD);
    await userEvent.click(screen.getByTestId('change-revoke-sessions'));
    await userEvent.click(screen.getByTestId('change-password-submit'));

    expect(await findToast('success')).toHaveTextContent(
      en.changePassword.success,
    );
    expect(body).toEqual({
      currentPassword: 'current-password',
      newPassword: VALID_PASSWORD,
      revokeOtherSessions: true,
    });
    expect(screen.getByText(en.security.setOrResetPasswordHeading)).toBeInTheDocument();
    expect(screen.getByTestId('security-reset-password')).toBeInTheDocument();
  });

  it('confirms regenerated backup codes on the creator surface', async () => {
    server.use(http.post('*', () => HttpResponse.json({ backupCodes: ['fresh-code'] })));
    renderPanel();
    await openAccountSecurity();

    await userEvent.type(await screen.findByTestId('enable-2fa-password'), 'account-password');
    await userEvent.click(screen.getByTestId('regenerate-backup-codes'));

    expect(await findToast('success')).toHaveTextContent(en.security.backupCodesRegenerated);
  });

  it('confirms a two-factor disable on the creator surface', async () => {
    server.use(http.post('*', () => HttpResponse.json({ status: true })));
    renderPanel();
    await openAccountSecurity();

    await userEvent.type(await screen.findByTestId('enable-2fa-password'), 'account-password');
    await userEvent.click(screen.getByTestId('disable-2fa'));

    expect(await findToast('success')).toHaveTextContent(en.security.twoFactorOff);
  });

  it('reports a refused two-factor disable on the creator surface', async () => {
    server.use(http.post('*', () =>
      HttpResponse.json({ message: 'Invalid password' }, { status: 401 })));
    renderPanel();
    await openAccountSecurity();

    await userEvent.type(await screen.findByTestId('enable-2fa-password'), 'wrong-password');
    await userEvent.click(screen.getByTestId('disable-2fa'));

    expect(await findToast('error')).toBeInTheDocument();
  });

  it('requests password setup from creator passkey management', async () => {
    let body: unknown;
    server.use(
      http.post('*', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ status: true });
      }),
    );
    renderPanel();
    await openAccountSecurity();

    await userEvent.click(await screen.findByTestId('passkey-set-password'));

    expect(await findToast('success')).toHaveTextContent(
      en.security.resetSent,
    );
    expect(body).toEqual({
      email: 'creator3@together.dev',
      redirectTo: 'http://localhost:3000/reset-password',
    });
  });
});

describe('SettingsPanel storefront', () => {
  const storefrontCard = async () => screen.findByTestId('storefront-settings');

  it('opens the addresses page for the storefront link and keeps an untouched workspace on the built-in storefront', async () => {
    window.history.replaceState(null, '', '/panel/settings#storefront');
    renderPanel();

    expect(await screen.findByRole('tab', { name: en.settingsNavigation.addresses })).toHaveAttribute('aria-selected', 'true');
    const card = await storefrontCard();
    expect(within(card).getByRole('heading', { name: en.storefrontSetting.heading })).toBeInTheDocument();
    expect(within(card).getByRole('radio', { name: en.storefrontSetting.builtin })).toBeChecked();
    expect(document.querySelector('#storefront-external-origin')).toBeNull();
  });

  it('saves the external storefront address, refuses a malformed one and switches back to built-in', async () => {
    window.history.replaceState(null, '', '/panel/settings#storefront');
    const { updates } = renderPanel();
    const card = await storefrontCard();

    await userEvent.click(within(card).getByRole('radio', { name: en.storefrontSetting.external }));
    const address = await within(card).findByRole('textbox', { name: en.storefrontSetting.addressLabel });
    await userEvent.type(address, 'https://shop.example.com/cart');
    await userEvent.click(within(card).getByRole('button', { name: en.storefrontSetting.save }));
    expect(await within(card).findByRole('alert')).toHaveTextContent(en.storefrontSetting.invalid);
    expect(updates).toEqual([]);

    await userEvent.clear(address);
    await userEvent.type(address, ' https://Shop.Example.com ');
    await userEvent.click(within(card).getByRole('button', { name: en.storefrontSetting.save }));
    await waitFor(() => expect(updates).toEqual([{ storefront: { mode: 'external', externalOrigin: 'https://shop.example.com' } }]));
    expect(await findToast('success')).toBeInTheDocument();

    await userEvent.click(within(card).getByRole('radio', { name: en.storefrontSetting.builtin }));
    await userEvent.click(within(card).getByRole('button', { name: en.storefrontSetting.save }));
    await waitFor(() => expect(updates).toContainEqual({ storefront: { mode: 'builtin', externalOrigin: null } }));
  });

  it.each([['en', en], ['pl', pl]] as const)('explains in %s why an assigned storefront domain blocks the external storefront and keeps the choice', async (language, t) => {
    window.history.replaceState(null, '', '/panel/settings#storefront');
    renderPanel(EMPTY_SETTINGS, true, [], [], null, { language });
    server.use(http.post('/api/tenant/settings', () => HttpResponse.json(
      { ok: false, error: { code: 'validation', message: SURFACE_ASSIGNMENT_REFUSALS.assignedStorefront } }, { status: 400 },
    )));
    const card = await storefrontCard();

    await userEvent.click(await within(card).findByRole('radio', { name: t.storefrontSetting.external }));
    await userEvent.click(within(card).getByRole('button', { name: t.storefrontSetting.save }));

    expect(await findToast('error')).toHaveTextContent(t.storefrontSetting.assignedDomain);
    expect(within(card).getByRole('radio', { name: t.storefrontSetting.external })).toBeChecked();
  });

  it('shows the stored external address with Polish copy and keeps it read-only for an admin', async () => {
    window.history.replaceState(null, '', '/panel/settings#storefront');
    renderPanel({ ...EMPTY_SETTINGS, storefront: { mode: 'external', externalOrigin: 'https://shop.example.com' } }, true, [], [], null, { language: 'pl', staffRole: 'admin' });
    const card = await storefrontCard();

    expect(within(card).getByRole('heading', { name: pl.storefrontSetting.heading })).toBeInTheDocument();
    await waitFor(() => expect(within(card).getByRole('radio', { name: pl.storefrontSetting.external })).toBeChecked());
    expect(within(card).getByRole('radio', { name: pl.storefrontSetting.builtin })).toBeDisabled();
    expect(within(card).getByRole('textbox', { name: pl.storefrontSetting.addressLabel })).toHaveValue('https://shop.example.com');
    expect(within(card).queryByRole('button', { name: pl.storefrontSetting.save })).not.toBeInTheDocument();
  });
});

describe('SettingsPanel legal documents', () => {
  it('saves terms and privacy urls through the settings endpoint', async () => {
    const { updates } = renderPanel();
    await openSettingsSection(en.settingsNavigation.legal);

    await userEvent.type(await screen.findByTestId('legal-terms-url'), 'https://academy.test/terms');
    await userEvent.type(screen.getByTestId('legal-privacy-url'), 'https://academy.test/privacy');
    await userEvent.click(screen.getByTestId('legal-save'));

    expect(await findToast('success')).toHaveTextContent(en.legal.saved);
    expect(updates).toContainEqual({
      termsUrl: 'https://academy.test/terms',
      privacyUrl: 'https://academy.test/privacy',
    });
  });

  it('clears the documents by saving empty fields', async () => {
    const { updates } = renderPanel({
      ...EMPTY_SETTINGS,
      termsUrl: 'https://academy.test/terms',
    });
    await openSettingsSection(en.settingsNavigation.legal);

    const termsInput = await screen.findByTestId('legal-terms-url');
    await waitFor(() => {
      expect(termsInput).toHaveValue('https://academy.test/terms');
    });
    await userEvent.clear(termsInput);
    await userEvent.click(screen.getByTestId('legal-save'));

    expect(await findToast('success')).toBeInTheDocument();
    expect(updates).toEqual([{ termsUrl: null }]);
  });
});

describe('SettingsPanel public access', () => {
  const spaces: StubSpace[] = [
    { id: 's1', name: 'General', publicReadOnly: true, archivedAt: null },
    { id: 's2', name: 'Closed', publicReadOnly: false, archivedAt: null },
    { id: 's3', name: 'Archived', publicReadOnly: true, archivedAt: '2026-07-20T09:00:00.000Z' },
  ];

  it('offers only active publicly readable spaces as the visitors home space', async () => {
    renderPanel(EMPTY_SETTINGS, true, spaces);

    const picker = await screen.findByRole('combobox', { name: en.publicAccess.homeSpaceLabel });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.click(picker);

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      en.publicAccess.homeSpaceUnset,
      'General',
    ]);
  });

  it('only saves the picked home space once the section is submitted', async () => {
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, defaultHomeSpaceId: 's1' }, true, spaces);

    const picker = await screen.findByRole('combobox', { name: en.publicAccess.homeSpaceLabel });
    await waitFor(() => expect(picker).toHaveTextContent('General'));
    await userEvent.click(picker);
    await userEvent.click(screen.getByRole('option', { name: en.publicAccess.homeSpaceUnset }));

    expect(updates).toHaveLength(0);

    await userEvent.click(screen.getByTestId('public-access-save'));

    await waitFor(() => expect(updates).toContainEqual({ defaultHomeSpaceId: null }));
    expect(await findToast('success')).toHaveTextContent(en.publicAccess.saved);
  });

  it('keeps a dormant home space when the section is saved for other reasons', async () => {
    const { updates, courseUpdates } = renderPanel(
      { ...EMPTY_SETTINGS, defaultHomeSpaceId: 's3' },
      true,
      spaces,
      [{ id: 'c1', name: 'Camper from Scratch', publiclyVisible: false }],
    );

    const picker = await screen.findByRole('combobox', { name: en.publicAccess.homeSpaceLabel });
    await waitFor(() => expect(picker).toHaveTextContent(en.publicAccess.homeSpaceUnset));

    await screen.findByRole('link', { name: 'Camper from Scratch' });
    await userEvent.click(screen.getByTestId('public-access-save'));

    expect(updates).toEqual([]);
    expect(courseUpdates).toEqual([]);
  });

  it('shows read-only course visibility and links to the course editor', async () => {
    const { courseUpdates } = renderPanel(EMPTY_SETTINGS, true, spaces, [
      { id: 'c1', name: 'Camper from Scratch', publiclyVisible: false },
      { id: 'c2', name: 'Routes', publiclyVisible: true },
    ]);

    expect(await screen.findByRole('link', { name: 'Camper from Scratch' })).toHaveAttribute('href', '/panel/courses/c1');
    expect(screen.getByRole('link', { name: 'Routes' })).toHaveAttribute('href', '/panel/courses/c2');
    expect(screen.getByText(en.settingsNavigation.coursePrivate)).toBeVisible();
    expect(screen.getByText(en.settingsNavigation.coursePublic)).toBeVisible();
    expect(screen.queryByRole('switch', { name: 'Camper from Scratch' })).not.toBeInTheDocument();
    expect(courseUpdates).toEqual([]);
  });

  it('still saves the home space when the course list fails to load', async () => {
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, defaultHomeSpaceId: 's1' }, true, spaces, 'unavailable');

    const picker = await screen.findByRole('combobox', { name: en.publicAccess.homeSpaceLabel });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.click(picker);
    await userEvent.click(screen.getByRole('option', { name: en.publicAccess.homeSpaceUnset }));
    await userEvent.click(screen.getByTestId('public-access-save'));

    await waitFor(() => expect(updates).toContainEqual({ defaultHomeSpaceId: null }));
  });
});

describe('SettingsPanel direct messages', () => {
  const findToggle = () => screen.findByRole('switch', { name: en.directMessages.toggleLabel });

  it('shows the switch on for tenants that never touched it', async () => {
    renderPanel(EMPTY_SETTINGS);

    const toggle = await findToggle();
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toBeChecked();
  });

  it('turns direct messages off', async () => {
    const { updates } = renderPanel(EMPTY_SETTINGS);

    const toggle = await findToggle();
    await waitFor(() => expect(toggle).toBeEnabled());
    await userEvent.click(toggle);

    await waitFor(() => expect(updates).toContainEqual({ directMessagesEnabled: false }));
  });

  it('turns direct messages back on', async () => {
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, directMessagesEnabled: false });

    const toggle = await findToggle();
    await waitFor(() => expect(toggle).not.toBeChecked());
    await userEvent.click(toggle);

    await waitFor(() => expect(updates).toContainEqual({ directMessagesEnabled: true }));
  });
});

describe('SettingsPanel video playback', () => {
  it('updates the tenant default and member override policy', async () => {
    const { updates } = renderPanel(EMPTY_SETTINGS);

    const defaultToggle = await screen.findByRole('switch', { name: en.videoPlayback.defaultLabel });
    const overrideToggle = screen.getByRole('switch', { name: en.videoPlayback.overrideLabel });
    await waitFor(() => expect(defaultToggle).toBeEnabled());
    expect(defaultToggle).not.toBeChecked();
    expect(overrideToggle).not.toBeChecked();

    await userEvent.click(defaultToggle);
    await waitFor(() => expect(updates).toContainEqual({ videoAutoplayDefault: true }));
    await userEvent.click(overrideToggle);
    await waitFor(() => expect(updates).toContainEqual({ memberVideoAutoplayOverride: true }));
  });
});

describe('SettingsPanel e-mail language', () => {
  it('labels the picker and saves the chosen platform default', async () => {
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, defaultLanguage: 'pl' });

    const picker = await screen.findByRole('combobox', { name: en.emailLanguageSettings.label });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.click(picker);
    await userEvent.click(
      screen.getByRole('option', { name: en.emailLanguageSettings.options.en }),
    );
    await userEvent.click(screen.getByRole('button', { name: en.emailLanguageSettings.save }));

    await waitFor(() => expect(updates).toContainEqual({ defaultLanguage: 'en' }));
  });

  it('shows the stored default instead of the English fallback', async () => {
    renderPanel({ ...EMPTY_SETTINGS, defaultLanguage: 'pl' });

    const picker = await screen.findByRole('combobox', { name: en.emailLanguageSettings.label });
    await waitFor(() => expect(picker).toHaveTextContent(en.emailLanguageSettings.options.pl));
  });
});

describe('SettingsPanel direct KSeF', () => {
  beforeEach(() => window.history.replaceState(null, '', '/panel/settings#sales-invoicing'));
  it('defaults to automatic KSeF submission and saves the manual gate', async () => {
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, invoicingProvider: 'ksef' });
    const picker = await screen.findByRole('combobox', { name: en.billing.ksefSubmissionMode });
    expect(picker).toHaveTextContent(en.billing.ksefSubmissionAutomatic);
    await userEvent.click(picker);
    await userEvent.click(await screen.findByRole('option', { name: en.billing.ksefSubmissionManual }));
    await waitFor(() => expect(updates).toContainEqual({ ksefSubmissionMode: 'manual' }));
    expect(screen.getByRole('combobox', { name: 'Default VAT rate' })).toBeInTheDocument();
    expect(screen.getByText(en.billing.vatTreatmentHelp)).toBeInTheDocument();
  });

  it('hides KSeF submission mode for iFirma', async () => {
    renderPanel({ ...EMPTY_SETTINGS, invoicingProvider: 'ifirma' });
    await screen.findByRole('combobox', { name: en.billing.invoicingProvider });
    expect(screen.queryByRole('combobox', { name: en.billing.ksefSubmissionMode })).not.toBeInTheDocument();
  });

  it('points the KSeF credentials at the invoicing integration instead of duplicating them', async () => {
    renderPanel({ ...EMPTY_SETTINGS, invoicingProvider: 'ksef' });

    expect(await screen.findByText(en.billing.ksefConfiguredInIntegrations)).toBeInTheDocument();
    expect(screen.getByTestId('ksef-integrations-link')).toHaveAttribute(
      'href',
      '/panel/integrations#invoicing',
    );
    expect(screen.queryByTestId('secret-input-ksef.token')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ksef-test-connection')).not.toBeInTheDocument();
  });

  it('leaves the invoice provider unset until the owner picks one', async () => {
    renderPanel(EMPTY_SETTINGS);

    const picker = await screen.findByRole('combobox', { name: en.billing.invoicingProvider });
    expect(picker).toHaveTextContent(en.billing.providerUnset);
    expect(picker).not.toHaveTextContent('iFirma');
    expect(screen.queryByText(en.billing.ksefConfiguredInIntegrations)).not.toBeInTheDocument();
  });
});

describe('SettingsPanel VAT exemption', () => {
  beforeEach(() => window.history.replaceState(null, '', '/panel/settings#sales-invoicing'));
  it('shows the basis controls and saves a materialized preset', async () => {
    const { updates } = renderPanel({
      ...EMPTY_SETTINGS,
      invoiceVatMode: 'exempt',
      invoiceVatRatePercent: null,
      invoiceExemptionBasisKind: 'art_113_1',
      invoiceExemptionBasis: 'art. 113 ust. 1 ustawy o podatku od towarów i usług',
    });

    const basis = await screen.findByTestId('invoice-exemption-basis');
    expect(basis).toHaveValue('art. 113 ust. 1 ustawy o podatku od towarów i usług');
    expect(basis).toHaveAttribute('readonly');
    await userEvent.click(screen.getByRole('combobox', { name: new RegExp(en.billing.exemptionBasisKind) }));
    await userEvent.click(await screen.findByRole('option', { name: en.billing.exemptionBasisKindArt113_9 }));
    await userEvent.click(screen.getByRole('button', { name: en.billing.saveSeller }));
    await waitFor(() => expect(updates).toContainEqual({
      invoiceVatMode: 'exempt',
      invoiceVatRatePercent: null,
      invoiceExemptionBasisKind: 'art_113_9',
      invoiceExemptionBasis: 'art. 113 ust. 9 ustawy o podatku od towarów i usług',
    }));
  });

  it('blocks save when an exempt basis is blank', async () => {
    renderPanel({
      ...EMPTY_SETTINGS,
      invoiceVatMode: 'exempt',
      invoiceVatRatePercent: null,
      invoiceExemptionBasisKind: 'other',
      invoiceExemptionBasis: null,
    });

    expect(await screen.findByText(en.billing.exemptionBasisRequired)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.billing.saveSeller })).toBeDisabled();
  });
});

const BRANDING_TEST_TIMEOUT = 10_000;

describe('SettingsPanel branding', () => {
  it('saves logo, accent color and favicon through the settings endpoint', async () => {
    const user = userEvent.setup();
    const { updates } = renderPanel();
    await openSettingsSection(en.settingsNavigation.brand);

    expect(await screen.findAllByRole('button', { name: en.imageAssets.upload })).toHaveLength(4);
    await user.click(await screen.findByTestId('branding-logo-url'));
    await user.paste('https://cdn.example.com/logo.svg');
    await userEvent.type(screen.getByTestId('branding-accent-color'), '#0E7490');
    await userEvent.type(screen.getByTestId('branding-accent-light'), '#786000');
    await user.click(screen.getByTestId('branding-favicon-url'));
    await user.paste('https://cdn.example.com/favicon.svg');
    await userEvent.click(screen.getByTestId('branding-save'));

    expect(await findToast('success')).toHaveTextContent(en.branding.saved);
    expect(updates).toEqual([{
      logoUrl: 'https://cdn.example.com/logo.svg',
      accentColor: '#0E7490',
      accentLight: '#786000',
      faviconUrl: 'https://cdn.example.com/favicon.svg',
    }]);
  }, BRANDING_TEST_TIMEOUT);

  it('saves and reloads social metadata through the settings endpoint', async () => {
    const user = userEvent.setup();
    const { updates } = renderPanel();
    await openSettingsSection(en.settingsNavigation.brand);

    await userEvent.type(await screen.findByTestId('branding-og-title'), 'Acme Academy');
    await userEvent.type(screen.getByTestId('branding-og-description'), 'Practical learning');
    await user.click(screen.getByTestId('branding-og-image-url'));
    await user.paste('https://cdn.example.com/social.png');
    await userEvent.click(screen.getByTestId('branding-save'));

    expect(await findToast('success')).toBeInTheDocument();
    expect(updates).toEqual([{
      ogTitle: 'Acme Academy',
      ogDescription: 'Practical learning',
      ogImageUrl: 'https://cdn.example.com/social.png',
    }]);
  }, BRANDING_TEST_TIMEOUT);

  it('counts share preview characters and warns once the limit is reached', async () => {
    renderPanel({
      ...EMPTY_SETTINGS,
      ogTitle: 'x'.repeat(TENANT_OG_TITLE_MAX_LENGTH),
      ogDescription: 'description',
    });
    await openSettingsSection(en.settingsNavigation.brand);

    expect(await screen.findByTestId('branding-og-description-count')).toHaveTextContent(
      en.branding.charCount({ used: 11, limit: TENANT_OG_DESCRIPTION_MAX_LENGTH }),
    );
    const titleCount = screen.getByTestId('branding-og-title-count');
    expect(titleCount).toHaveTextContent(
      en.branding.charCount({ used: TENANT_OG_TITLE_MAX_LENGTH, limit: TENANT_OG_TITLE_MAX_LENGTH }),
    );
    expect(titleCount).toHaveTextContent(en.branding.charLimitReached);
  }, BRANDING_TEST_TIMEOUT);

  it('renames the tenant and round-trips social profiles without a slug field', async () => {
    const user = userEvent.setup();
    const { queryClient, updates } = renderPanel();
    await openSettingsSection(en.settingsNavigation.brand);
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');

    const name = await screen.findByTestId('branding-name');
    await user.clear(name);
    await user.paste('Practitioner Academy');
    await user.click(screen.getByTestId('branding-social-add'));
    await user.click(screen.getByTestId('branding-social-label-0'));
    await user.paste('YouTube');
    await user.click(screen.getByTestId('branding-social-url-0'));
    await user.paste('https://youtube.com/@academy');
    await user.click(screen.getByTestId('branding-save'));

    expect(await findToast('success')).toBeInTheDocument();
    expect(updates).toContainEqual(expect.objectContaining({
      name: 'Practitioner Academy',
      socialLinks: [{ label: 'YouTube', url: 'https://youtube.com/@academy' }],
    }));
    expect(updates.some((update) => typeof update === 'object' && update !== null && 'slug' in update))
      .toBe(false);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['public-offer'] });
  }, BRANDING_TEST_TIMEOUT);

  it('marks a non-http profile URL before sending settings', async () => {
    const { updates } = renderPanel();
    await openSettingsSection(en.settingsNavigation.brand);

    await screen.findByTestId('branding-name');
    await userEvent.click(screen.getByTestId('branding-social-add'));
    await userEvent.type(screen.getByTestId('branding-social-label-0'), 'Profile');
    await userEvent.type(screen.getByTestId('branding-social-url-0'), 'ftp://social.example.com/acme');
    await userEvent.click(screen.getByTestId('branding-save'));

    expect(await screen.findByText(en.branding.socialLinkUrlInvalid)).toBeInTheDocument();
    expect(screen.getByTestId('branding-social-url-0')).toHaveAttribute('aria-invalid', 'true');
    expect(updates).toHaveLength(0);
  }, BRANDING_TEST_TIMEOUT);

  it('previews the accent in the swatch as you type', async () => {
    renderPanel();
    await openSettingsSection(en.settingsNavigation.brand);

    await userEvent.type(await screen.findByTestId('branding-accent-color'), '#0E7490');

    await waitFor(() => {
      expect(screen.getByTestId('branding-accent-swatch')).toHaveStyle({ backgroundColor: '#0E7490' });
    });
  }, BRANDING_TEST_TIMEOUT);

  it('shows the automatic light accent and rejects malformed overrides', async () => {
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, accentColor: '#F5C842' });
    await openSettingsSection(en.settingsNavigation.brand);
    const input = await screen.findByTestId('branding-accent-light');
    expect(input).toHaveValue('');
    expect(input).not.toHaveAttribute('placeholder');
    expect(screen.getByText(`${en.branding.accentLightHint} ${deriveLightAccent('#F5C842')}`)).toBeInTheDocument();
    expect(screen.getByText(en.branding.lightPreview)).toBeInTheDocument();
    expect(screen.getByText(en.branding.darkPreview)).toBeInTheDocument();
    await userEvent.type(input, 'invalid');
    await userEvent.click(screen.getByTestId('branding-save'));
    expect(await screen.findByText(en.branding.accentInvalid)).toBeInTheDocument();
    expect(updates).toHaveLength(0);
  }, BRANDING_TEST_TIMEOUT);

  it('rejects a malformed accent color without calling the API', async () => {
    const { updates } = renderPanel();
    await openSettingsSection(en.settingsNavigation.brand);

    await userEvent.type(await screen.findByTestId('branding-accent-color'), 'blue');
    await userEvent.click(screen.getByTestId('branding-save'));

    expect(await screen.findByText(en.branding.accentInvalid)).toBeInTheDocument();
    expect(queryToast('success')).not.toBeInTheDocument();
    expect(updates).toHaveLength(0);
  }, BRANDING_TEST_TIMEOUT);

  it('clears branding by saving empty fields', async () => {
    const { updates } = renderPanel({
      ...EMPTY_SETTINGS,
      logoUrl: 'https://cdn.example.com/logo.svg',
      accentColor: '#0E7490',
      accentLight: '#786000',
    });
    await openSettingsSection(en.settingsNavigation.brand);

    const logoInput = await screen.findByTestId('branding-logo-url');
    await waitFor(() => {
      expect(logoInput).toHaveValue('https://cdn.example.com/logo.svg');
    });
    await userEvent.clear(logoInput);
    await userEvent.clear(screen.getByTestId('branding-accent-color'));
    await userEvent.clear(screen.getByTestId('branding-accent-light'));
    await userEvent.click(screen.getByTestId('branding-save'));

    expect(await findToast('success')).toBeInTheDocument();
    expect(updates).toEqual([{ logoUrl: null, accentColor: null, accentLight: null }]);
  }, BRANDING_TEST_TIMEOUT);

  it('saves the dark logo variant beside the light one', async () => {
    const user = userEvent.setup();
    const { updates } = renderPanel();
    await openSettingsSection(en.settingsNavigation.brand);

    await user.click(await screen.findByTestId('branding-logo-url'));
    await user.paste('https://cdn.example.com/light.svg');
    await user.click(screen.getByTestId('branding-logo-dark-url'));
    await user.paste('https://cdn.example.com/dark.svg');
    await userEvent.click(screen.getByTestId('branding-save'));

    expect(await findToast('success')).toBeInTheDocument();
    expect(updates).toContainEqual(expect.objectContaining({
      logoUrl: 'https://cdn.example.com/light.svg',
      logoDarkUrl: 'https://cdn.example.com/dark.svg',
    }));
  }, BRANDING_TEST_TIMEOUT);

  it('previews each logo slot on its matching background swatch', async () => {
    renderPanel({
      ...EMPTY_SETTINGS,
      logoUrl: 'https://cdn.example.com/light.svg',
      logoDarkUrl: 'https://cdn.example.com/dark.svg',
    });
    await openSettingsSection(en.settingsNavigation.brand);

    expect(await screen.findByTestId('branding-logo-url-preview-surface'))
      .toHaveAttribute('data-background', 'light');
    expect(screen.getByTestId('branding-logo-dark-url-preview-surface'))
      .toHaveAttribute('data-background', 'dark');
  }, BRANDING_TEST_TIMEOUT);

  it('removes the dark logo without touching the light one', async () => {
    const { updates } = renderPanel({
      ...EMPTY_SETTINGS,
      logoUrl: 'https://cdn.example.com/light.svg',
      logoDarkUrl: 'https://cdn.example.com/dark.svg',
    });
    await openSettingsSection(en.settingsNavigation.brand);

    await userEvent.click(await screen.findByTestId('branding-logo-dark-url-remove'));
    await userEvent.click(screen.getByTestId('branding-save'));

    expect(await findToast('success')).toBeInTheDocument();
    expect(updates).toEqual([{ logoDarkUrl: null }]);
  }, BRANDING_TEST_TIMEOUT);

  it('fills the share image field from an upload and still accepts a typed URL', async () => {
    const servePath = '/api/public/assets/share-image/6f1c0f2e-2b8a-4c3d-8e5f-9a0b1c2d3e4f.png';
    server.use(
      http.post('/api/image-assets/branding/upload', () => HttpResponse.json({
        ok: true,
        data: {
          key: 'image-assets/tenant-academy/share-image/6f1c0f2e-2b8a-4c3d-8e5f-9a0b1c2d3e4f.png',
          servePath,
          upload: {
            url: 'https://storage.example.com/put',
            headers: { 'content-type': 'image/png' },
            expiresAt: '2026-09-03T12:00:00.000Z',
          },
        },
      })),
      http.put('https://storage.example.com/put', () => new HttpResponse(null, { status: 200 })),
      http.post('/api/image-assets/branding/complete', () =>
        HttpResponse.json({ ok: true, data: { url: servePath } })),
    );
    const { updates } = renderPanel();
    await openSettingsSection(en.settingsNavigation.brand);

    const shareImageInput = await screen.findByTestId('branding-og-image-url');
    await userEvent.upload(
      screen.getByTestId('branding-og-image-url-file-input'),
      new File(['x'], 'share.png', { type: 'image/png' }),
    );
    await waitFor(() => {
      expect(shareImageInput).toHaveValue(servePath);
    });

    await userEvent.clear(shareImageInput);
    await userEvent.type(shareImageInput, 'https://cdn.example.com/share.png');
    await userEvent.click(screen.getByTestId('branding-save'));

    expect(await findToast('success')).toBeInTheDocument();
    expect(updates).toContainEqual(expect.objectContaining({
      ogImageUrl: 'https://cdn.example.com/share.png',
    }));
  }, BRANDING_TEST_TIMEOUT);
});


describe('SettingsPanel sign-in notice', () => {
  it('edits and saves the switch and multiline notice through tenant settings', async () => {
    const { updates } = renderPanel();
    const text = await screen.findByRole('textbox', { name: en.signInNoticeSettings.label });
    expect(text).toHaveAccessibleDescription(`${en.signInNoticeSettings.helper} ${en.signInNoticeSettings.counter({ count: 0 })}`);
    await waitFor(() => expect(text).toBeEnabled());
    await userEvent.click(screen.getByRole('switch', { name: en.signInNoticeSettings.enabled }));
    await userEvent.type(text, 'Welcome back.\nUse your existing email.');
    expect(text).toHaveAttribute('maxlength', '600');
    expect(screen.getByText(en.signInNoticeSettings.counter({ count: 'Welcome back.\nUse your existing email.'.length }))).toBeInTheDocument();
    const card = text.closest('form');
    expect(card).not.toBeNull();
    if (card === null) throw new Error('Missing notice form');
    await userEvent.click(within(card).getByRole('button', { name: en.signInNoticeSettings.save }));
    await waitFor(() => expect(updates).toContainEqual({ signInNotice: { enabled: true, text: 'Welcome back.\nUse your existing email.' } }));
  });
});

describe('SettingsPanel team', () => {
  const owner = { userId: 'owner-user', email: 'creator3@together.dev', name: 'Studio Owner', role: 'owner', status: 'active' };
  const admin = { userId: 'admin-user', email: 'admin@example.test', name: null, role: 'admin', status: 'active' };
  const invited = { userId: 'invited-user', email: 'invited@example.test', name: null, role: 'admin', status: 'invited' };

  const openInviteDialog = async (t: Messages) => {
    await openSettingsSection(t.settingsNavigation.security);
    await userEvent.click(within(await screen.findByTestId('team-settings')).getByRole('button', { name: t.tenantTeam.invite }));
    return screen.findByRole('dialog', { name: t.tenantTeam.addAdministrator });
  };

  const openRowAction = async (email: string, action: string) => {
    const table = await screen.findByRole('table', { name: en.tenantTeam.heading });
    await userEvent.click(await within(table).findByRole('button', { name: en.tenantTeam.rowActions({ email }) }));
    await userEvent.click(await screen.findByRole('menuitem', { name: action }));
  };

  it('shows the team to the owner and identifies their row without a remove action', async () => {
    renderPanel();
    server.use(http.get('/api/tenant/team', () => HttpResponse.json({ ok: true, data: { members: [owner, admin] } })));
    await openSettingsSection(en.settingsNavigation.security);
    const table = await screen.findByRole('table', { name: en.tenantTeam.heading });
    const ownerRow = within(table).getByRole('row', { name: /creator3@together.dev/ });
    expect(ownerRow).toHaveTextContent(en.tenantTeam.owner);
    expect(ownerRow).toHaveTextContent(en.tenantTeam.you);
    expect(ownerRow).toHaveTextContent(en.tenantTeam.active);
    expect(within(ownerRow).queryByRole('button', { name: en.tenantTeam.rowActions({ email: owner.email }) })).not.toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /admin@example.test/ })).toHaveTextContent(en.tenantTeam.administrator);
    expect(screen.getByText(en.tenantTeam.count({ count: 2 }))).toBeInTheDocument();
  });

  it.each(['admin', null] as const)('hides the team and never fetches it for role %s', async (staffRole) => {
    const list = vi.fn();
    renderPanel(EMPTY_SETTINGS, true, [], [], null, { staffRole });
    server.use(http.get('/api/tenant/team', () => { list(); return HttpResponse.json({ ok: true, data: { members: [] } }); }));
    await openSettingsSection(en.settingsNavigation.security);
    expect(await screen.findByTestId('security-settings')).toBeInTheDocument();
    expect(screen.queryByTestId('team-settings')).not.toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it.each([
    { language: 'en' as const, t: en },
    { language: 'pl' as const, t: pl },
  ])('submits an email and shows the opaque invitation confirmation in $language', async ({ language, t }) => {
    renderPanel(EMPTY_SETTINGS, true, [], [], null, { language });
    const added: unknown[] = [];
    server.use(http.post('/api/tenant/team', async ({ request }) => {
      added.push(await request.json());
      return HttpResponse.json({ ok: true, data: { status: 'invitation_sent' } });
    }));
    const dialog = await openInviteDialog(t);
    await userEvent.type(within(dialog).getByRole('textbox', { name: t.auth.emailLabel }), admin.email);
    await userEvent.click(within(dialog).getByRole('button', { name: t.common.add }));
    await waitFor(() => expect(added).toEqual([{ email: admin.email }]));
    expect(await findToast('success')).toHaveTextContent(t.tenantTeam.invitationSuccess);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t.tenantTeam.addAdministrator })).not.toBeInTheDocument());
  });

  it('keeps the entered email and shows an error when adding fails', async () => {
    renderPanel();
    server.use(http.post('/api/tenant/team', () => HttpResponse.json({
      ok: false, error: { code: 'forbidden', message: 'Owner role required' },
    }, { status: 403 })));
    const dialog = await openInviteDialog(en);
    await userEvent.type(within(dialog).getByRole('textbox', { name: en.auth.emailLabel }), admin.email);
    await userEvent.click(within(dialog).getByRole('button', { name: en.common.add }));
    expect(await findToast('error')).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: en.auth.emailLabel })).toHaveValue(admin.email);
  });

  it.each([
    { language: 'en' as const, t: en },
    { language: 'pl' as const, t: pl },
  ])('localizes syntax validation in $language and preserves the email', async ({ language, t }) => {
    renderPanel(EMPTY_SETTINGS, true, [], [], null, { language });
    const message = 'Raw backend validation message';
    server.use(http.post('/api/tenant/team', () => HttpResponse.json({
      ok: false, error: { code: 'validation', message },
    }, { status: 400 })));
    const dialog = await openInviteDialog(t);
    await userEvent.type(within(dialog).getByRole('textbox', { name: t.auth.emailLabel }), admin.email);
    await userEvent.click(within(dialog).getByRole('button', { name: t.common.add }));
    const toast = await findToast('error');
    expect(toast).toHaveTextContent(t.errors.messageValidation);
    expect(toast).not.toHaveTextContent(message);
    expect(within(dialog).getByRole('textbox', { name: t.auth.emailLabel })).toHaveValue(admin.email);
    expect(queryToast('success')).not.toBeInTheDocument();
  });

  it('shows pending invitations and requires confirmation before revoking them', async () => {
    renderPanel();
    const removed: unknown[] = [];
    server.use(
      http.get('/api/tenant/team', () => HttpResponse.json({ ok: true, data: { members: [owner, invited] } })),
      http.post('/api/tenant/team/remove', async ({ request }) => {
        removed.push(await request.json());
        return HttpResponse.json({ ok: true, data: { userId: invited.userId } });
      }),
    );
    await openSettingsSection(en.settingsNavigation.security);
    const table = await screen.findByRole('table', { name: en.tenantTeam.heading });
    const row = within(table).getByRole('row', { name: /invited@example.test/ });
    expect(row).toHaveTextContent(en.tenantTeam.invitationSent);
    await openRowAction(invited.email, en.tenantTeam.revokeInvitation);
    const dialog = await screen.findByRole('dialog', { name: en.tenantTeam.revokeInvitation });
    expect(dialog).toHaveTextContent(invited.email);
    expect(removed).toEqual([]);
    await userEvent.click(within(dialog).getByRole('button', { name: en.tenantTeam.revokeInvitation }));
    await waitFor(() => expect(removed).toEqual([{ userId: invited.userId }]));
    expect(await findToast('success')).toHaveTextContent(en.common.saved);
  });

  it('requires confirmation before removing an administrator', async () => {
    renderPanel();
    const removed: unknown[] = [];
    server.use(
      http.get('/api/tenant/team', () => HttpResponse.json({ ok: true, data: { members: [owner, admin] } })),
      http.post('/api/tenant/team/remove', async ({ request }) => {
        removed.push(await request.json());
        return HttpResponse.json({ ok: true, data: { userId: admin.userId } });
      }),
    );
    await openSettingsSection(en.settingsNavigation.security);
    await openRowAction(admin.email, en.common.remove);
    const dialog = await screen.findByRole('dialog', { name: en.tenantTeam.removeConfirm });
    expect(dialog).toHaveTextContent(admin.email);
    expect(removed).toEqual([]);
    await userEvent.click(within(dialog).getByRole('button', { name: en.common.cancel }));
    expect(removed).toEqual([]);
    await openRowAction(admin.email, en.common.remove);
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.common.remove }));
    await waitFor(() => expect(removed).toEqual([{ userId: admin.userId }]));
    expect(await findToast('success')).toHaveTextContent(en.common.saved);
  });
});

describe('SettingsPanel analytics', () => {
  it('lets the owner save all five analytics fields', async () => {
    const { updates } = renderPanel(EMPTY_SETTINGS);
    await openSettingsSection(en.analyticsSettings.heading);
    const tag = await screen.findByRole('textbox', { name: en.analyticsSettings.tagId });
    await waitFor(() => expect(tag).toBeEnabled());
    expect(tag).toHaveAccessibleDescription(en.analyticsSettings.tagIdHint);
    const cookieName = screen.getByRole('textbox', { name: en.analyticsSettings.consentCookieName });
    const cookieValue = screen.getByRole('textbox', { name: en.analyticsSettings.consentCookieValue });
    const consentSwitch = screen.getByRole('switch', { name: en.analyticsSettings.loadWithoutConsent });
    expect(cookieName).toHaveAccessibleDescription(en.analyticsSettings.consentCookieNameHint);
    expect(cookieValue).toHaveAccessibleDescription(en.analyticsSettings.consentCookieValueHint);
    expect(consentSwitch).toHaveAccessibleDescription(en.analyticsSettings.loadWithoutConsentHint);
    const pixel = screen.getByRole('textbox', { name: en.analyticsSettings.metaPixelId });
    expect(pixel).toHaveAccessibleDescription(en.analyticsSettings.metaPixelIdHint);
    await userEvent.type(pixel, '123456789012345');
    await userEvent.type(tag, 'G-ABCD123');
    await userEvent.type(cookieName, 'site_consent');
    await userEvent.type(cookieValue, 'analytics:true');
    await userEvent.click(consentSwitch);
    await userEvent.click(within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save }));
    await waitFor(() => expect(updates).toContainEqual({
      analyticsTagId: 'G-ABCD123',
      analyticsMetaPixelId: '123456789012345',
      analyticsConsentCookieName: 'site_consent',
      analyticsConsentCookieValue: 'analytics:true',
      analyticsLoadWithoutConsent: true,
    }));
    expect(await findToast('success')).toBeInTheDocument();
  });

  it('clears configured fields and disables unconditional loading', async () => {
    const { updates } = renderPanel({
      ...EMPTY_SETTINGS,
      analyticsTagId: 'G-ABCDEF1234',
      analyticsMetaPixelId: '123456789012345',
      analyticsConsentCookieName: 'site_consent',
      analyticsConsentCookieValue: 'analytics:true',
      analyticsLoadWithoutConsent: true,
    });
    await openSettingsSection(en.analyticsSettings.heading);
    const tag = await screen.findByRole('textbox', { name: en.analyticsSettings.tagId });
    await waitFor(() => expect(tag).toHaveValue('G-ABCDEF1234'));
    await userEvent.clear(tag);
    await userEvent.clear(screen.getByRole('textbox', { name: en.analyticsSettings.metaPixelId }));
    await userEvent.clear(screen.getByRole('textbox', { name: en.analyticsSettings.consentCookieName }));
    await userEvent.clear(screen.getByRole('textbox', { name: en.analyticsSettings.consentCookieValue }));
    await userEvent.click(screen.getByRole('switch', { name: en.analyticsSettings.loadWithoutConsent }));
    await userEvent.click(within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save }));
    await waitFor(() => expect(updates).toContainEqual({
      analyticsTagId: null,
      analyticsMetaPixelId: null,
      analyticsConsentCookieName: null,
      analyticsConsentCookieValue: null,
      analyticsLoadWithoutConsent: false,
    }));
    expect(await findToast('success')).toBeInTheDocument();
  });

  it.each(['admin', null] as const)('keeps analytics read-only for staff role %s', async (staffRole) => {
    renderPanel(EMPTY_SETTINGS, true, [], [], null, { staffRole });
    await openSettingsSection(en.analyticsSettings.heading);
    expect(await screen.findByRole('textbox', { name: en.analyticsSettings.tagId })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: en.analyticsSettings.metaPixelId })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: en.analyticsSettings.consentCookieName })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: en.analyticsSettings.consentCookieValue })).toBeDisabled();
    expect(screen.getByRole('switch', { name: en.analyticsSettings.loadWithoutConsent })).toBeDisabled();
    expect(screen.queryByRole('button', { name: en.common.save })).not.toBeInTheDocument();
  });

  it('renders the Polish analytics copy from the dictionary', async () => {
    renderPanel(EMPTY_SETTINGS, true, [], [], null, { language: 'pl' });
    await openSettingsSection(pl.analyticsSettings.heading);
    expect(await screen.findByText(pl.analyticsSettings.intro)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: pl.analyticsSettings.tagId })).toHaveAccessibleDescription(pl.analyticsSettings.tagIdHint);
    expect(screen.getByRole('textbox', { name: pl.analyticsSettings.metaPixelId })).toHaveAccessibleDescription(pl.analyticsSettings.metaPixelIdHint);
    expect(screen.getByRole('textbox', { name: pl.analyticsSettings.consentCookieName })).toHaveAccessibleDescription(pl.analyticsSettings.consentCookieNameHint);
    expect(screen.getByRole('textbox', { name: pl.analyticsSettings.consentCookieValue })).toHaveAccessibleDescription(pl.analyticsSettings.consentCookieValueHint);
    expect(screen.getByRole('switch', { name: pl.analyticsSettings.loadWithoutConsent })).toHaveAccessibleDescription(pl.analyticsSettings.loadWithoutConsentHint);
  });
});

describe('SettingsPanel shipping', () => {
  const locker = { id: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23 as const, carrier: 'inpost' as const, pickupPoint: 'inpost_locker' as const, active: true };
  const legacyDpd = { ...locker, id: 'legacy-dpd', label: 'Historical delivery', carrier: 'dpd', pickupPoint: 'dpd_pickup' } as const;

  it('uses Polish text for coupon picker controls and an empty search', async () => {
    renderPanel({ ...EMPTY_SETTINGS, shippingRates: [{ ...locker, unlockedByCouponIds: ['coupon-old'] }] }, true, [], [], null, { language: 'pl' });
    server.use(http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [{ id: 'coupon-old', code: 'OLD', status: 'archived' }] } })));
    await openSettingsSection(pl.shipping.settingsHeading);
    const card = within(await screen.findByTestId('shipping-settings'));
    await card.findByText(`OLD (${pl.shipping.couponArchived})`);
    expect(card.getByLabelText(pl.common.clear)).toHaveAttribute('title', pl.common.clear);
    await userEvent.click(card.getByRole('button', { name: pl.common.open }));
    expect(card.getByRole('button', { name: pl.common.close })).toBeInTheDocument();
    await userEvent.type(card.getByRole('combobox', { name: `${pl.shipping.couponOnly} 1` }), 'NO-MATCH');
    expect(await screen.findByText(pl.common.noOptions)).toBeInTheDocument();
  });

  it('keeps archived unlocking codes visible and removable while preserving gates on unrelated rate edits', async () => {
    const gated = { ...locker, unlockedByCouponIds: ['coupon-old'] };
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, shippingRates: [gated] });
    server.use(http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [
      { id: 'coupon-old', code: 'OLD', status: 'archived' }, { id: 'coupon-active', code: 'EXAMPLE', status: 'active' },
    ] } })));
    await openSettingsSection(en.shipping.settingsHeading);
    const card = within(await screen.findByTestId('shipping-settings'));
    expect(await card.findByText(`OLD (${en.shipping.couponArchived})`)).toBeInTheDocument();
    expect(card.getByText(en.shipping.couponsAllArchived)).toBeInTheDocument();
    fireEvent.change(card.getByRole('textbox', { name: `${en.shipping.rateLabel} 1` }), { target: { value: 'New label' } });
    await userEvent.click(card.getByRole('button', { name: en.common.save }));
    await waitFor(() => expect(updates).toEqual([{ shippingRates: [{ ...gated, label: 'New label' }], startedFrom: { shippingRates: [gated] } }]));
    const picker = card.getByRole('combobox', { name: `${en.shipping.couponOnly} 1` });
    await userEvent.click(picker);
    await userEvent.click(await screen.findByRole('option', { name: 'EXAMPLE' }));
    expect(card.queryByText(en.shipping.couponsAllArchived)).not.toBeInTheDocument();
    await userEvent.click(card.getByRole('button', { name: en.common.save }));
    await waitFor(() => expect(updates.at(-1)).toMatchObject({ shippingRates: [{ unlockedByCouponIds: ['coupon-old', 'coupon-active'] }] }));
    await waitFor(() => expect(card.getByRole('button', { name: en.common.save })).toBeEnabled());
    await userEvent.click(within(card.getByRole('button', { name: `OLD (${en.shipping.couponArchived})` })).getByTestId('CancelIcon'));
    expect(card.queryByText(`OLD (${en.shipping.couponArchived})`)).not.toBeInTheDocument();
    await userEvent.click(card.getByRole('button', { name: en.common.save }));
    await waitFor(() => expect(updates.at(-1)).toMatchObject({ shippingRates: [{ unlockedByCouponIds: ['coupon-active'] }] }));
  });

  it.each([
    [null, ' public-map-token ', 'public-map-token'],
    ['public-map-token', '', null],
  ] as const)('saves only the map token when it changes from %s with a legacy DPD rate', async (initial, input, expected) => {
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, shippingRates: [legacyDpd], inpostGeowidgetToken: initial });
    await openSettingsSection(en.shipping.settingsHeading);
    const card = within(await screen.findByTestId('shipping-settings'));
    await waitFor(() => expect(card.getByRole('textbox', { name: `${en.shipping.rateLabel} 1` })).toHaveValue(legacyDpd.label));
    fireEvent.change(card.getByRole('textbox', { name: en.shipping.geowidgetToken }), { target: { value: input } });
    await userEvent.click(card.getByRole('button', { name: en.common.save }));

    await waitFor(() => expect(updates).toEqual([{ inpostGeowidgetToken: expected }]));
    expect(card.getByRole('textbox', { name: `${en.shipping.rateLabel} 1` })).toHaveValue(legacyDpd.label);
  });

  it('rejects a rate edit with a legacy DPD row until that carrier is explicitly converted', async () => {
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, shippingRates: [legacyDpd, locker], inpostGeowidgetToken: 'public-map-token' });
    await openSettingsSection(en.shipping.settingsHeading);
    const card = within(await screen.findByTestId('shipping-settings'));
    const carrier = await card.findByText(en.shipping.carriers.dpd, { selector: '[role="combobox"]' });
    const save = card.getByRole('button', { name: en.common.save });
    fireEvent.change(card.getByRole('textbox', { name: `${en.shipping.rateLabel} 2` }), { target: { value: 'Updated locker' } });
    await userEvent.click(save);
    expect(await card.findByRole('alert')).toHaveTextContent(en.errors.messageValidation);
    expect(updates).toEqual([]);

    await userEvent.click(carrier);
    expect(screen.getByRole('option', { name: en.shipping.carriers.dpd })).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(screen.getByRole('option', { name: en.shipping.carriers.other }));
    await userEvent.click(save);
    await waitFor(() => expect(updates).toEqual([{ shippingRates: [
      { ...legacyDpd, carrier: 'other', pickupPoint: 'none' },
      { ...locker, label: 'Updated locker' },
    ], startedFrom: { shippingRates: [legacyDpd, locker] } }]));
  });

  it('adds, edits and deactivates delivery options and saves the map token', async () => {
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, shippingRates: [locker], inpostGeowidgetToken: null });
    await openSettingsSection(en.shipping.settingsHeading);
    const label = await screen.findByRole('textbox', { name: `${en.shipping.rateLabel} 1` });
    await waitFor(() => expect(label).toHaveValue('Parcel locker'));
    expect(screen.getByRole('textbox', { name: `${en.shipping.ratePrice} 1` })).toHaveValue('14.99');
    await userEvent.click(screen.getByRole('button', { name: en.shipping.addRate }));
    fireEvent.change(screen.getByRole('textbox', { name: `${en.shipping.rateId} 2` }), { target: { value: 'Courier' } });
    fireEvent.change(screen.getByRole('textbox', { name: `${en.shipping.rateLabel} 2` }), { target: { value: 'Courier' } });
    fireEvent.change(screen.getByRole('textbox', { name: `${en.shipping.ratePrice} 2` }), { target: { value: '19,99' } });
    const threshold = screen.getByRole('textbox', { name: `${en.shipping.rateFreeFrom} 2` });
    expect(threshold).toHaveAccessibleDescription(en.shipping.rateFreeFromHint);
    fireEvent.change(threshold, { target: { value: '99,50' } });
    fireEvent.change(screen.getByRole('textbox', { name: `${en.shipping.rateEstimateMin} 2` }), { target: { value: '1' } });
    fireEvent.change(screen.getByRole('textbox', { name: `${en.shipping.rateEstimateMax} 2` }), { target: { value: '3' } });
    await userEvent.click(screen.getByRole('switch', { name: `${en.shipping.rateActive} 1` }));
    expect(screen.getByRole('textbox', { name: en.shipping.geowidgetToken })).toHaveAccessibleDescription(
      expect.stringContaining('Owners and admins see the typed locker code instead of the map on their own checkout.'),
    );
    fireEvent.change(screen.getByRole('textbox', { name: en.shipping.geowidgetToken }), { target: { value: 'public-map-token' } });
    await userEvent.click(screen.getByRole('button', { name: en.common.save }));
    await waitFor(() => expect(updates).toContainEqual({
      shippingRates: [
        { ...locker, active: false },
        { id: 'courier', label: 'Courier', amountCents: 1999, freeFromCents: 9950, vatRatePercent: 23, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true, deliveryEstimateDays: { min: 1, max: 3 } },
      ],
      startedFrom: { shippingRates: [locker] },
      inpostGeowidgetToken: 'public-map-token',
    }));
  });

  it('loads a saved threshold, rejects zero and malformed amounts, and removes the threshold when cleared', async () => {
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, shippingRates: [{ ...locker, freeFromCents: 9900 }] });
    await openSettingsSection(en.shipping.settingsHeading);
    const threshold = await screen.findByRole('textbox', { name: `${en.shipping.rateFreeFrom} 1` });
    expect(threshold).toHaveValue('99.00');
    const save = screen.getByRole('button', { name: en.common.save });
    for (const invalid of ['0', '-1', '1.234', 'invalid']) {
      await userEvent.clear(threshold);
      await userEvent.type(threshold, invalid);
      await userEvent.click(save);
      expect(await screen.findByRole('alert')).toHaveTextContent(en.errors.messageValidation);
      expect(updates).toEqual([]);
    }
    await userEvent.clear(threshold);
    await userEvent.click(save);
    await waitFor(() => expect(updates).toEqual([{ shippingRates: [locker], startedFrom: { shippingRates: [{ ...locker, freeFromCents: 9900 }] } }]));
  });

  it('caps the list at five options and refuses an invalid row before saving', async () => {
    const rates = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ ...locker, id, label: `Option ${id}` }));
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, shippingRates: rates });
    await openSettingsSection(en.shipping.settingsHeading);
    await waitFor(() => expect(screen.getByRole('textbox', { name: `${en.shipping.rateLabel} 5` })).toHaveValue('Option e'));
    expect(screen.getByRole('button', { name: en.shipping.addRate })).toBeDisabled();
    expect(screen.getByText(en.shipping.maxRates)).toBeInTheDocument();
    await userEvent.clear(screen.getByRole('textbox', { name: `${en.shipping.rateLabel} 5` }));
    await userEvent.click(screen.getByRole('button', { name: en.common.save }));
    expect(await screen.findByRole('alert')).toHaveTextContent(en.errors.messageValidation);
    expect(updates).toEqual([]);
  });

  it('saves manual delivery destinations and shows a field error when chosen countries are empty', async () => {
    const manual = { id: 'manual', label: 'Courier', amountCents: 1999, vatRatePercent: 23 as const, carrier: 'other' as const, pickupPoint: 'none' as const, active: true };
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, shippingRates: [manual] });
    await openSettingsSection(en.shipping.settingsHeading);
    const card = within(await screen.findByTestId('shipping-settings'));
    const save = card.getByRole('button', { name: en.common.save });
    const destinationSelect = () => card.getByRole('combobox', { name: en.shipping.shipsTo });

    await waitFor(() => expect(destinationSelect()).toHaveTextContent(en.shipping.polandOnly));

    await userEvent.click(destinationSelect());
    await userEvent.click(screen.getByRole('option', { name: en.shipping.europeanUnion }));
    await userEvent.click(save);
    await waitFor(() => expect(updates).toEqual([{ shippingRates: [{ ...manual, shipsTo: [...SHIPPING_EU_COUNTRIES] }], startedFrom: { shippingRates: [manual] } }]));
    await waitFor(() => expect(save).toBeEnabled());

    await userEvent.click(destinationSelect());
    await userEvent.click(screen.getByRole('option', { name: en.shipping.chosenCountries }));
    await userEvent.click(save);
    expect(card.getByRole('combobox', { name: en.shipping.chosenCountries })).toHaveAccessibleDescription(en.shipping.chosenCountriesRequired);
    expect(card.getByRole('combobox', { name: en.shipping.chosenCountries })).toHaveAttribute('aria-invalid', 'true');
    expect(updates).toHaveLength(1);

    fireEvent.change(card.getByRole('combobox', { name: en.shipping.chosenCountries }), { target: { value: 'United Kingdom' } });
    await userEvent.click(await screen.findByRole('option', { name: 'United Kingdom' }));
    expect(card.getByRole('combobox', { name: en.shipping.chosenCountries })).toHaveAttribute('aria-invalid', 'false');
    await userEvent.click(save);
    await waitFor(() => expect(updates.at(-1)).toEqual({ shippingRates: [{ ...manual, shipsTo: ['GB'] }], startedFrom: { shippingRates: [{ ...manual, shipsTo: [...SHIPPING_EU_COUNTRIES] }] } }));
    await waitFor(() => expect(save).toBeEnabled());

    await userEvent.click(destinationSelect());
    await userEvent.click(screen.getByRole('option', { name: en.shipping.allCountries }));
    await userEvent.click(save);
    await waitFor(() => expect(updates.at(-1)).toEqual({ shippingRates: [{ ...manual, shipsTo: 'all' }], startedFrom: { shippingRates: [{ ...manual, shipsTo: ['GB'] }] } }));
    await waitFor(() => expect(save).toBeEnabled());

    await userEvent.click(destinationSelect());
    await userEvent.click(screen.getByRole('option', { name: en.shipping.polandOnly }));
    await userEvent.click(save);
    await waitFor(() => expect(updates.at(-1)).toEqual({ shippingRates: [manual], startedFrom: { shippingRates: [{ ...manual, shipsTo: 'all' }] } }));
  });

  it('shows the Polish field error when saving empty chosen delivery countries', async () => {
    const manual = { id: 'manual', label: 'Courier', amountCents: 1999, vatRatePercent: 23 as const, carrier: 'other' as const, pickupPoint: 'none' as const, active: true };
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, shippingRates: [manual] }, true, [], [], null, { language: 'pl' });
    await openSettingsSection(pl.shipping.settingsHeading);
    const card = within(await screen.findByTestId('shipping-settings'));
    await userEvent.click(await card.findByRole('combobox', { name: pl.shipping.shipsTo }));
    await userEvent.click(screen.getByRole('option', { name: pl.shipping.chosenCountries }));
    await userEvent.click(card.getByRole('button', { name: pl.common.save }));
    expect(card.getByRole('combobox', { name: pl.shipping.chosenCountries })).toHaveAccessibleDescription(pl.shipping.chosenCountriesRequired);
    expect(updates).toEqual([]);
  });

  it('saves the checkout return origins one per line and refuses an origin with a path before saving', async () => {
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, checkoutReturnOrigins: ['https://shop.example.test'] });
    await openSettingsSection(en.settingsNavigation.salesInvoicing);
    const origins = await screen.findByRole('textbox', { name: en.shipping.returnOriginsLabel });
    await waitFor(() => expect(origins).toHaveValue('https://shop.example.test'));
    expect(origins).toHaveAccessibleDescription(en.shipping.returnOriginsHint);
    fireEvent.change(origins, { target: { value: 'https://shop.example.test\nhttps://shop.example.test/cart' } });
    await userEvent.click(screen.getByRole('button', { name: en.shipping.returnOriginsSave }));
    expect(await screen.findByRole('alert')).toHaveTextContent(en.shipping.returnOriginsInvalid);
    expect(updates).toEqual([]);
    fireEvent.change(origins, { target: { value: ' https://Shop.Example.Test \n\nhttps://www.shop.example.test:8443' } });
    await userEvent.click(screen.getByRole('button', { name: en.shipping.returnOriginsSave }));
    await waitFor(() => expect(updates).toContainEqual({
      checkoutReturnOrigins: ['https://shop.example.test', 'https://www.shop.example.test:8443'],
      startedFrom: { checkoutReturnOrigins: ['https://shop.example.test'] },
    }));
  });

  it('saves independent sending methods and restores point drop-off without touching either connection', async () => {
    const configured: unknown[] = [];
    const notConnected = { organizationId: null, token: null, configured: false };
    let view: ShipxSettingsView = { source: 'workspace', sender: null, lockerSendingMethod: 'parcel_locker', courierSendingMethod: 'pop', sandbox: notConnected, production: notConnected };
    server.use(
      http.get('*/api/integrations/shipx', () => HttpResponse.json({ ok: true, data: view })),
      http.post('*/api/integrations/shipx/configure', async ({ request }) => {
        const body = configureShipxInputSchema.parse(await request.json());
        configured.push(body);
        view = {
          ...view,
          lockerSendingMethod: body.lockerSendingMethod ?? view.lockerSendingMethod,
          courierSendingMethod: body.courierSendingMethod ?? view.courierSendingMethod,
          production: body.production === undefined ? view.production : {
            organizationId: { maskedPreview: '••••1234', updatedAt: '2026-11-08T10:00:00.000Z' },
            token: { maskedPreview: '••••5678', updatedAt: '2026-11-08T10:00:00.000Z' },
            configured: true,
          },
        };
        return HttpResponse.json({ ok: true, data: view });
      }),
    );
    renderWithProviders(<ToastProvider><ShipxSettingsCard canEdit /></ToastProvider>);
    const card = within(await screen.findByTestId('shipx-settings'));
    const production = within(card.getByTestId('shipx-slot-production'));
    const sandbox = within(card.getByTestId('shipx-slot-sandbox'));
    expect(await production.findByText(en.shipx.slotNotConnected)).toBeVisible();
    expect(sandbox.getByText(en.shipx.slotNotConnected)).toBeVisible();
    expect(card.getByText(en.shipx.senderHint)).toBeVisible();
    const lockerMethod = card.getByRole('combobox', { name: en.shipx.lockerSendingMethodLabel });
    const courierMethod = card.getByRole('combobox', { name: en.shipx.courierSendingMethodLabel });
    expect(lockerMethod).toHaveTextContent(en.shipx.sendingMethods.parcel_locker);
    expect(courierMethod).toHaveTextContent(en.shipx.sendingMethods.pop);
    await userEvent.click(lockerMethod);
    await userEvent.click(screen.getByRole('option', { name: en.shipx.sendingMethods.pop }));
    await userEvent.click(courierMethod);
    expect(screen.queryByRole('option', { name: en.shipx.sendingMethods.parcel_locker })).toBeNull();
    await userEvent.click(screen.getByRole('option', { name: en.shipx.sendingMethods.dispatch_order }));
    await userEvent.type(production.getByLabelText(en.shipx.organizationId), '1234');
    await userEvent.type(production.getByLabelText(en.shipx.token), 'secret-token-5678');
    await userEvent.click(card.getByRole('button', { name: en.shipx.save }));
    await waitFor(() => expect(configured).toEqual([{
      sender: null, lockerSendingMethod: 'pop', courierSendingMethod: 'dispatch_order', production: { organizationId: '1234', token: 'secret-token-5678' },
    }]));
    await waitFor(() => expect(production.getByLabelText(en.shipx.token)).toHaveValue(''));
    expect(production.getByText(en.shipx.credentialSaved({ preview: '••••5678' }))).toBeVisible();
    expect(production.getByText(en.shipx.slotConnected)).toBeVisible();
    expect(sandbox.getByText(en.shipx.slotNotConnected)).toBeVisible();
    await userEvent.click(courierMethod);
    await userEvent.click(screen.getByRole('option', { name: en.shipx.sendingMethods.pop }));
    await userEvent.click(card.getByRole('button', { name: en.shipx.save }));
    await waitFor(() => expect(configured[1]).toEqual({ sender: null, courierSendingMethod: 'pop' }));
    expect(lockerMethod).toHaveTextContent(en.shipx.sendingMethods.pop);
    expect(courierMethod).toHaveTextContent(en.shipx.sendingMethods.pop);
  });

  it('keeps sending methods current and omits them when only the sender changes', async () => {
    const configured: unknown[] = [];
    const notConnected = { organizationId: null, token: null, configured: false };
    const sender = { name: 'Anna Sender', company: null, email: 'shop@example.org', phone: '500600700', street: 'Factory Street', buildingNumber: '7', city: 'Warsaw', postCode: '00-001' };
    let view: ShipxSettingsView = { source: 'workspace', sender, lockerSendingMethod: 'parcel_locker', courierSendingMethod: 'dispatch_order', sandbox: notConnected, production: notConnected };
    server.use(
      http.get('*/api/integrations/shipx', () => HttpResponse.json({ ok: true, data: view })),
      http.post('*/api/integrations/shipx/configure', async ({ request }) => {
        configured.push(await request.json());
        return HttpResponse.json({ ok: true, data: view });
      }),
    );
    const { queryClient } = renderWithProviders(<ToastProvider><ShipxSettingsCard canEdit /></ToastProvider>);
    const card = within(await screen.findByTestId('shipx-settings'));
    const courierMethod = card.getByRole('combobox', { name: en.shipx.courierSendingMethodLabel });
    await waitFor(() => expect(courierMethod).toHaveTextContent(en.shipx.sendingMethods.dispatch_order));
    await userEvent.type(card.getByLabelText(en.shipx.senderName), ' Smith');
    view = { ...view, courierSendingMethod: 'pop' };
    await queryClient.invalidateQueries(actions.shipxSettingsInvalidates());
    await waitFor(() => expect(courierMethod).toHaveTextContent(en.shipx.sendingMethods.pop));
    await userEvent.click(card.getByRole('button', { name: en.shipx.save }));
    await waitFor(() => expect(configured).toEqual([{ sender: { ...sender, name: 'Anna Sender Smith' } }]));
  });

  it('saves the sandbox connection with the sender and removes the credentials of one slot only, keeping other unsaved input', async () => {
    const configured: unknown[] = [];
    const stored = { maskedPreview: '••••9999', updatedAt: '2026-11-08T10:00:00.000Z' };
    const view: ShipxSettingsView = {
      source: 'workspace',
      sender: null,
      lockerSendingMethod: 'parcel_locker',
      courierSendingMethod: 'pop',
      sandbox: { organizationId: null, token: null, configured: false },
      production: { organizationId: stored, token: stored, configured: true },
    };
    server.use(
      http.get('*/api/integrations/shipx', () => HttpResponse.json({ ok: true, data: view })),
      http.post('*/api/integrations/shipx/configure', async ({ request }) => {
        configured.push(await request.json());
        return HttpResponse.json({ ok: true, data: view });
      }),
    );
    renderWithProviders(<ToastProvider><ShipxSettingsCard canEdit /></ToastProvider>);
    const card = within(await screen.findByTestId('shipx-settings'));
    const sandbox = within(card.getByTestId('shipx-slot-sandbox'));
    expect(await card.findByTestId('shipx-production-clear-credentials')).toBeVisible();
    expect(sandbox.queryByRole('button', { name: en.shipx.clearCredentials })).toBeNull();
    await userEvent.type(sandbox.getByLabelText(en.shipx.token), 'sandbox-token-1');
    const sender = { name: 'Anna Sender', email: 'shop@example.org', phone: '500600700', street: 'Factory Street', buildingNumber: '7', city: 'Warsaw', postCode: '00-001' };
    await userEvent.type(card.getByLabelText(en.shipx.senderName), sender.name);
    await userEvent.type(card.getByLabelText(en.shipx.senderEmail), sender.email);
    await userEvent.type(card.getByLabelText(en.shipx.senderPhone), sender.phone);
    await userEvent.type(card.getByLabelText(en.shipx.senderStreet), sender.street);
    await userEvent.type(card.getByLabelText(en.shipx.senderBuildingNumber), sender.buildingNumber);
    await userEvent.type(card.getByLabelText(en.shipx.senderCity), sender.city);
    await userEvent.type(card.getByLabelText(en.shipx.senderPostCode), sender.postCode);
    await userEvent.click(card.getByRole('button', { name: en.shipx.save }));
    await waitFor(() => expect(configured).toEqual([{ sender: { ...sender, company: null }, sandbox: { token: 'sandbox-token-1' } }]));
    await waitFor(() => expect(sandbox.getByLabelText(en.shipx.token)).toHaveValue(''));
    const production = within(card.getByTestId('shipx-slot-production'));
    await userEvent.type(production.getByLabelText(en.shipx.token), 'draft-1');
    await userEvent.type(sandbox.getByLabelText(en.shipx.organizationId), '5678');
    await userEvent.type(card.getByLabelText(en.shipx.senderCity), 'Lodz');
    await userEvent.click(card.getByTestId('shipx-production-clear-credentials'));
    await waitFor(() => expect(configured).toHaveLength(2));
    expect(configured[1]).toEqual({ production: { clearCredentials: true } });
    await waitFor(() => expect(production.getByLabelText(en.shipx.token)).toHaveValue(''));
    expect(sandbox.getByLabelText(en.shipx.organizationId)).toHaveValue('5678');
    expect(card.getByLabelText(en.shipx.senderCity)).toHaveValue('Lodz');
  });

  it('refuses an incomplete sender before calling the server', async () => {
    const configured: unknown[] = [];
    server.use(http.post('*/api/integrations/shipx/configure', async ({ request }) => {
      configured.push(await request.json());
      return HttpResponse.json({ ok: true, data: {} });
    }));
    renderWithProviders(<ToastProvider><ShipxSettingsCard canEdit /></ToastProvider>);
    const card = within(await screen.findByTestId('shipx-settings'));
    await userEvent.type(await card.findByLabelText(en.shipx.senderName), 'Anna Sender');
    await userEvent.click(card.getByRole('button', { name: en.shipx.save }));
    expect(await card.findByRole('alert')).toHaveTextContent(en.errors.messageValidation);
    expect(configured).toEqual([]);
  });

  it('omits sender and credentials and locks organization-owned fields when ShipX is inherited', async () => {
    const configured: unknown[] = [];
    const stored = { maskedPreview: '••••9001', updatedAt: '2026-12-18T12:00:00.000Z' };
    const sender = {
      name: 'Holding Warehouse', company: 'Holding Group', email: 'shipping@example.test', phone: '600111222',
      street: 'Harbour', buildingNumber: '4', city: 'Gdansk', postCode: '80-001',
    };
    let view: ShipxSettingsView = {
      source: 'organization',
      sender,
      lockerSendingMethod: 'parcel_locker',
      courierSendingMethod: 'pop',
      sandbox: { organizationId: stored, token: stored, configured: true },
      production: { organizationId: null, token: null, configured: false },
    };
    server.use(
      http.get('*/api/integrations/shipx', () => HttpResponse.json({ ok: true, data: view })),
      http.post('*/api/integrations/shipx/configure', async ({ request }) => {
        const body = configureShipxInputSchema.parse(await request.json());
        configured.push(body);
        view = {
          ...view,
          lockerSendingMethod: body.lockerSendingMethod ?? view.lockerSendingMethod,
          courierSendingMethod: body.courierSendingMethod ?? view.courierSendingMethod,
        };
        return HttpResponse.json({ ok: true, data: view });
      }),
    );
    renderWithProviders(<ToastProvider><ShipxSettingsCard canEdit /></ToastProvider>);
    const card = within(await screen.findByTestId('shipx-settings'));
    const sandbox = within(card.getByTestId('shipx-slot-sandbox'));
    expect(await sandbox.findByText(en.shipx.slotConnected)).toBeVisible();
    expect(sandbox.getByLabelText(en.shipx.organizationId)).toBeDisabled();
    expect(sandbox.getByLabelText(en.shipx.token)).toBeDisabled();
    expect(card.queryByTestId('shipx-sandbox-clear-credentials')).toBeNull();
    expect(card.getByLabelText(en.shipx.senderName)).toHaveValue(sender.name);
    expect(card.getByLabelText(en.shipx.senderName)).toBeDisabled();
    const lockerMethod = card.getByRole('combobox', { name: en.shipx.lockerSendingMethodLabel });
    const courierMethod = card.getByRole('combobox', { name: en.shipx.courierSendingMethodLabel });
    await userEvent.click(lockerMethod);
    await userEvent.click(screen.getByRole('option', { name: en.shipx.sendingMethods.pop }));
    await userEvent.click(courierMethod);
    await userEvent.click(screen.getByRole('option', { name: en.shipx.sendingMethods.dispatch_order }));
    await userEvent.click(card.getByRole('button', { name: en.shipx.save }));
    await waitFor(() => expect(configured).toEqual([{ lockerSendingMethod: 'pop', courierSendingMethod: 'dispatch_order' }]));
    expect(lockerMethod).toHaveTextContent(en.shipx.sendingMethods.pop);
    expect(courierMethod).toHaveTextContent(en.shipx.sendingMethods.dispatch_order);
  });
});

interface OutdatedCopyCase {
  panel: string;
  section?: string;
  stored: Partial<StoredSettings>;
  newer: Partial<StoredSettings>;
  control: () => Promise<HTMLElement>;
  save: string;
  edit: (control: HTMLElement) => Promise<void>;
  request: Record<string, unknown>;
  expectEdited: (control: HTMLElement) => void;
  expectNewer: () => void;
}

const replaceText = (text: string) => async (control: HTMLElement) => {
  const user = userEvent.setup();
  await user.clear(control);
  await user.click(control);
  await user.paste(text);
};

const replaceAddress = (address: string) => async () =>
  replaceText(address)(screen.getByRole('textbox', { name: en.storefrontSetting.addressLabel }));

const outdatedCopyCases: OutdatedCopyCase[] = [
  {
    panel: 'support',
    stored: { supportEmail: 'help@example.org', supportUrl: 'https://help.example.org/' },
    newer: { supportEmail: 'team@example.org' },
    control: () => screen.findByLabelText(en.support.urlLabel),
    save: en.support.save,
    edit: replaceText('https://support.example.org/'),
    request: { supportUrl: 'https://support.example.org/' },
    expectEdited: (control) => expect(control).toHaveValue('https://support.example.org/'),
    expectNewer: () => expect(screen.getByLabelText(en.support.emailLabel)).toHaveValue('team@example.org'),
  },
  {
    panel: 'sign-in notice',
    stored: { signInNotice: { enabled: false, text: 'Welcome' } },
    newer: { signInNotice: { enabled: true, text: 'Welcome' } },
    control: () => screen.findByRole('textbox', { name: en.signInNoticeSettings.label }),
    save: en.signInNoticeSettings.save,
    edit: replaceText('Welcome back'),
    request: { signInNotice: { text: 'Welcome back' } },
    expectEdited: (control) => expect(control).toHaveValue('Welcome back'),
    expectNewer: () => expect(screen.getByRole('switch', { name: en.signInNoticeSettings.enabled })).toBeChecked(),
  },
  {
    panel: 'e-mail language',
    stored: { defaultLanguage: 'en', supportEmail: 'help@example.org' },
    newer: { supportEmail: 'team@example.org' },
    control: () => screen.findByRole('combobox', { name: en.emailLanguageSettings.label }),
    save: en.emailLanguageSettings.save,
    edit: async (control) => {
      await userEvent.click(control);
      await userEvent.click(screen.getByRole('option', { name: en.emailLanguageSettings.options.pl }));
    },
    request: { defaultLanguage: 'pl' },
    expectEdited: (control) => expect(control).toHaveTextContent(en.emailLanguageSettings.options.pl),
    expectNewer: () => expect(screen.getByLabelText(en.support.emailLabel)).toHaveValue('team@example.org'),
  },
  {
    panel: 'legal documents',
    section: en.settingsNavigation.legal,
    stored: { termsUrl: 'https://example.org/terms', privacyUrl: 'https://example.org/privacy' },
    newer: { privacyUrl: 'https://example.org/privacy-2027' },
    control: () => screen.findByTestId('legal-terms-url'),
    save: en.legal.save,
    edit: replaceText('https://example.org/terms-2027'),
    request: { termsUrl: 'https://example.org/terms-2027' },
    expectEdited: (control) => expect(control).toHaveValue('https://example.org/terms-2027'),
    expectNewer: () => expect(screen.getByTestId('legal-privacy-url')).toHaveValue('https://example.org/privacy-2027'),
  },
  {
    panel: 'branding',
    section: en.settingsNavigation.brand,
    stored: { ogTitle: 'Academy', socialLinks: [{ label: 'Video', url: 'https://video.example.org/' }] },
    newer: { name: 'Practitioner Academy', socialLinks: [{ label: 'Forum', url: 'https://forum.example.org/' }] },
    control: () => screen.findByTestId('branding-og-title'),
    save: en.branding.save,
    edit: replaceText('Practical learning'),
    request: { ogTitle: 'Practical learning' },
    expectEdited: (control) => expect(control).toHaveValue('Practical learning'),
    expectNewer: () => {
      expect(screen.getByTestId('branding-name')).toHaveValue('Practitioner Academy');
      expect(screen.getByTestId('branding-social-label-0')).toHaveValue('Forum');
    },
  },
  {
    panel: 'analytics',
    section: en.analyticsSettings.heading,
    stored: { analyticsTagId: 'G-EXAMPLE1', analyticsLoadWithoutConsent: true, privacyUrl: 'https://example.org/privacy' },
    newer: { analyticsLoadWithoutConsent: false, privacyUrl: 'https://example.org/privacy-2027' },
    control: () => screen.findByRole('textbox', { name: en.analyticsSettings.tagId }),
    save: en.common.save,
    edit: replaceText('G-EXAMPLE2'),
    request: { analyticsTagId: 'G-EXAMPLE2' },
    expectEdited: (control) => expect(control).toHaveValue('G-EXAMPLE2'),
    expectNewer: () => {
      expect(screen.getByRole('switch', { name: en.analyticsSettings.loadWithoutConsent })).not.toBeChecked();
      expect(screen.getByRole('textbox', { name: en.legal.privacyLabel })).toHaveValue('https://example.org/privacy-2027');
    },
  },
];

const storefrontCase: OutdatedCopyCase = {
  panel: 'storefront',
  section: en.settingsNavigation.addresses,
  stored: { storefront: { mode: 'external', externalOrigin: 'https://shop.example.org' } },
  newer: { storefront: { mode: 'external', externalOrigin: 'https://store.example.org' } },
  control: () => screen.findByRole('radio', { name: en.storefrontSetting.external }),
  save: en.storefrontSetting.save,
  edit: async () => userEvent.click(screen.getByRole('radio', { name: en.storefrontSetting.builtin })),
  request: { storefront: { mode: 'builtin', externalOrigin: null } },
  expectEdited: (control) => expect(control).not.toBeChecked(),
  expectNewer: () => expect(screen.getByRole('textbox', { name: en.storefrontSetting.addressLabel })).toHaveValue('https://store.example.org'),
};

const openOutdatedCopy = async (testCase: Pick<OutdatedCopyCase, 'panel' | 'section' | 'stored' | 'control' | 'save'>) => {
  const panel = renderPanel({ ...EMPTY_SETTINGS, ...testCase.stored });
  if (testCase.section !== undefined) await openSettingsSection(testCase.section);
  const control = await testCase.control();
  const form = control.closest('form');
  if (form === null) throw new Error(`The ${testCase.panel} panel has no form`);
  const save = within(form).getByRole('button', { name: testCase.save });
  const receive = async (patch: Partial<StoredSettings>) => {
    panel.changeElsewhere(patch);
    await act(async () => {
      await panel.queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  return { ...panel, control, save, receive };
};

interface EventOrderCase {
  panel: string;
  section?: string;
  save: string;
  control: () => Promise<HTMLElement>;
  settings: (text: string) => Partial<StoredSettings>;
  texts: { stored: string; edited: string; newer: string };
  editAnother: () => Promise<void>;
  request: Record<string, unknown>;
}

const eventOrderCases: EventOrderCase[] = [
  {
    panel: 'support',
    save: en.support.save,
    control: () => screen.findByLabelText(en.support.emailLabel),
    settings: (supportEmail) => ({ supportEmail }),
    texts: { stored: 'help@example.org', edited: 'desk@example.org', newer: 'team@example.org' },
    editAnother: async () => replaceText('https://help.example.org/')(screen.getByLabelText(en.support.urlLabel)),
    request: { supportUrl: 'https://help.example.org/' },
  },
  {
    panel: 'sign-in notice',
    save: en.signInNoticeSettings.save,
    control: () => screen.findByRole('textbox', { name: en.signInNoticeSettings.label }),
    settings: (text) => ({ signInNotice: { enabled: false, text } }),
    texts: { stored: 'Welcome', edited: 'Welcome back', newer: 'Closed today' },
    editAnother: async () => userEvent.click(screen.getByRole('switch', { name: en.signInNoticeSettings.enabled })),
    request: { signInNotice: { enabled: true } },
  },
  {
    panel: 'legal documents',
    section: en.settingsNavigation.legal,
    save: en.legal.save,
    control: () => screen.findByTestId('legal-terms-url'),
    settings: (termsUrl) => ({ termsUrl }),
    texts: { stored: 'https://example.org/terms', edited: 'https://example.org/terms-2027', newer: 'https://example.org/terms-2028' },
    editAnother: async () => replaceText('https://example.org/privacy')(screen.getByTestId('legal-privacy-url')),
    request: { privacyUrl: 'https://example.org/privacy' },
  },
  {
    panel: 'branding',
    section: en.settingsNavigation.brand,
    save: en.branding.save,
    control: () => screen.findByTestId('branding-name'),
    settings: (name) => ({ name }),
    texts: { stored: 'Academy', edited: 'Studio', newer: 'Workshop' },
    editAnother: async () => replaceText('Practical learning')(screen.getByTestId('branding-og-title')),
    request: { ogTitle: 'Practical learning' },
  },
  {
    panel: 'analytics',
    section: en.analyticsSettings.heading,
    save: en.common.save,
    control: () => screen.findByRole('textbox', { name: en.analyticsSettings.tagId }),
    settings: (analyticsTagId) => ({ analyticsTagId }),
    texts: { stored: 'G-EXAMPLE1', edited: 'G-EXAMPLE2', newer: 'G-EXAMPLE3' },
    editAnother: async () => userEvent.click(screen.getByRole('switch', { name: en.analyticsSettings.loadWithoutConsent })),
    request: { analyticsLoadWithoutConsent: true },
  },
];

describe('SettingsPanel edits while newer settings arrive', () => {
  it.each(eventOrderCases)('leaves an undone edit of $panel out of the save and shows the newer value', async ({ settings, texts, editAnother, request, ...testCase }) => {
    const { updates, storedSettings, control, save, receive } = await openOutdatedCopy({ ...testCase, stored: settings(texts.stored) });
    await waitFor(() => expect(control).toHaveValue(texts.stored));
    await replaceText(texts.edited)(control);
    await receive(settings(texts.newer));
    expect(control).toHaveValue(texts.edited);

    await replaceText(texts.stored)(control);
    expect(control).toHaveValue(texts.newer);
    await editAnother();
    await userEvent.click(save);

    await waitFor(() => expect(updates).toEqual([request]));
    expect(control).toHaveValue(texts.newer);
    expect(JSON.stringify(storedSettings())).toContain(texts.newer);
  }, BRANDING_TEST_TIMEOUT);

  it.each(eventOrderCases)('ends an edit of $panel once its value is stored', async ({ settings, texts, editAnother, request, ...testCase }) => {
    const { updates, control, save, receive } = await openOutdatedCopy({ ...testCase, stored: settings(texts.stored) });
    await waitFor(() => expect(control).toHaveValue(texts.stored));
    await replaceText(texts.edited)(control);

    await receive(settings(texts.edited));
    expect(control).toHaveValue(texts.edited);
    await receive(settings(texts.newer));
    expect(control).toHaveValue(texts.newer);
    await editAnother();
    await userEvent.click(save);

    await waitFor(() => expect(updates).toEqual([request]));
  }, BRANDING_TEST_TIMEOUT);

  it('leaves an undone storefront address out of the save and ends a stored one', async () => {
    const storefront = (externalOrigin: string) => ({ storefront: { mode: 'external', externalOrigin } as const });
    const { updates, save, receive } = await openOutdatedCopy(storefrontCase);
    await waitFor(() => expect(save).toBeEnabled());
    const address = screen.getByRole('textbox', { name: en.storefrontSetting.addressLabel });
    await replaceAddress('https://studio.example.org')();
    await receive(storefront('https://store.example.org'));

    await replaceAddress('https://shop.example.org')();
    expect(address).toHaveValue('https://store.example.org');

    await replaceAddress('https://studio.example.org')();
    await receive(storefront('https://studio.example.org'));
    await receive(storefront('https://market.example.org'));
    expect(address).toHaveValue('https://market.example.org');

    await userEvent.click(save);
    await receive({ supportEmail: 'team@example.org' });
    expect(updates).toEqual([]);
  }, BRANDING_TEST_TIMEOUT);

  it('ends an edit of the e-mail language once it is stored', async () => {
    const { updates, save, receive } = await openOutdatedCopy({
      panel: 'e-mail language',
      stored: { defaultLanguage: 'en' },
      control: () => screen.findByRole('combobox', { name: en.emailLanguageSettings.label }),
      save: en.emailLanguageSettings.save,
    });
    const picker = screen.getByRole('combobox', { name: en.emailLanguageSettings.label });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(picker);
    await userEvent.click(screen.getByRole('option', { name: en.emailLanguageSettings.options.pl }));

    await receive({ defaultLanguage: 'pl' });
    await receive({ defaultLanguage: 'en' });
    expect(picker).toHaveTextContent(en.emailLanguageSettings.options.en);

    await userEvent.click(save);
    await receive({ supportEmail: 'team@example.org' });
    expect(updates).toEqual([]);
  });
});

describe('SettingsPanel edits from an outdated copy', () => {
  it.each(outdatedCopyCases)('saves only the edited field of $panel and keeps the newer value of another one', async (testCase) => {
    const { updates, changeElsewhere, storedSettings, control, save } = await openOutdatedCopy(testCase);
    await waitFor(() => expect(save).toBeEnabled());
    changeElsewhere(testCase.newer);

    await testCase.edit(control);
    await userEvent.click(save);

    await waitFor(() => testCase.expectNewer());
    expect(updates).toEqual([testCase.request]);
    expect(storedSettings()).toMatchObject(testCase.newer.signInNotice === undefined ? testCase.newer : { signInNotice: { enabled: true, text: 'Welcome back' } });
    testCase.expectEdited(control);
  }, BRANDING_TEST_TIMEOUT);

  it.each([...outdatedCopyCases, storefrontCase])('sends nothing when $panel is saved without an edit', async (testCase) => {
    const { queryClient, updates, changeElsewhere, save } = await openOutdatedCopy(testCase);
    await waitFor(() => expect(save).toBeEnabled());
    changeElsewhere(testCase.newer);

    await userEvent.click(save);
    await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());

    await waitFor(() => testCase.expectNewer());
    expect(updates).toEqual([]);
    expect(queryToast('success')).not.toBeInTheDocument();
  });

  it.each([...outdatedCopyCases, storefrontCase])('cannot save $panel before the settings have loaded', async (testCase) => {
    let finishLoading: () => void = () => undefined;
    const settingsLoad = new Promise<void>((resolve) => { finishLoading = resolve; });
    const { updates } = renderPanel({ ...EMPTY_SETTINGS, ...testCase.stored }, true, [], [], null, { settingsLoad });
    if (testCase.section !== undefined) await openSettingsSection(testCase.section);
    const [save] = await screen.findAllByRole('button', { name: testCase.save });
    const form = save?.closest('form');
    if (save === undefined || form == null) throw new Error(`The ${testCase.panel} panel has no form`);

    expect(save).toBeDisabled();
    fireEvent.submit(form);
    finishLoading();

    await waitFor(() => expect(save).toBeEnabled());
    expect(updates).toEqual([]);
  });

  it.each(outdatedCopyCases)('keeps the edit of $panel and shows the other newer value when newer settings arrive', async (testCase) => {
    const { queryClient, updates, changeElsewhere, control, save } = await openOutdatedCopy(testCase);
    await waitFor(() => expect(save).toBeEnabled());
    await testCase.edit(control);
    changeElsewhere(testCase.newer);

    await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());

    await waitFor(() => testCase.expectNewer());
    testCase.expectEdited(control);
    expect(updates).toEqual([]);
  }, BRANDING_TEST_TIMEOUT);

  it.each([
    { edited: 'mode', edit: storefrontCase.edit, storefront: { mode: 'builtin', externalOrigin: null } },
    {
      edited: 'address',
      edit: replaceAddress('https://studio.example.org'),
      storefront: { mode: 'external', externalOrigin: 'https://studio.example.org' },
    },
  ])('sends the storefront mode and address together when only the $edited was edited', async ({ edit, storefront }) => {
    const { updates, changeElsewhere, storedSettings, control, save } = await openOutdatedCopy(storefrontCase);
    await waitFor(() => expect(save).toBeEnabled());
    changeElsewhere({ ...storefrontCase.newer, supportEmail: 'team@example.org' });

    await edit(control);
    await userEvent.click(save);

    expect(await findToast('success')).toBeInTheDocument();
    expect(updates).toEqual([{ storefront }]);
    expect(storedSettings()).toMatchObject({ storefront, supportEmail: 'team@example.org' });
  });

  it('sends the consent cookie name and value together when only one of them was edited', async () => {
    const { updates, control, save } = await openOutdatedCopy({
      panel: 'consent cookie',
      section: en.analyticsSettings.heading,
      stored: { analyticsConsentCookieName: 'consent', analyticsConsentCookieValue: 'analytics:true' },
      control: () => screen.findByRole('textbox', { name: en.analyticsSettings.consentCookieName }),
      save: en.common.save,
    });
    await waitFor(() => expect(save).toBeEnabled());

    await replaceText('site_consent')(control);
    await userEvent.click(save);

    await waitFor(() => expect(updates).toEqual([{ analyticsConsentCookieName: 'site_consent', analyticsConsentCookieValue: 'analytics:true' }]));
  });
});
