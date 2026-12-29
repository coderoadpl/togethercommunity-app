import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, it, vi } from 'vitest';
import { metaCapiCopy } from '#core/domain/index.js';
import { ToastProvider } from '../../../components/ui/Toast.js';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { AnalyticsSettingsPanel } from './AnalyticsSettingsPanel.js';

it('validates the privacy address without newer URL APIs', async () => {
  const descriptors = ['canParse', 'parse'].map((name) => [name, Object.getOwnPropertyDescriptor(URL, name)] as const);
  try {
    for (const [name] of descriptors) Object.defineProperty(URL, name, { configurable: true, value: undefined });
    expect(URL.canParse).toBeUndefined();
    expect(URL.parse).toBeUndefined();
    server.use(
      http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings: { name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null } } })),
      http.get('/api/tenant-secrets', () => HttpResponse.json({ ok: true, data: { secrets: [], stripeMode: null, stripeWebhookUrl: 'https://example.org/api/webhooks/stripe' } })),
    );
    const view = renderWithProviders(<ToastProvider><AnalyticsSettingsPanel canEdit /></ToastProvider>);
    const toggle = await screen.findByRole('switch', { name: en.metaCapi.enabled });
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText(en.analyticsSettings.metaPixelId), { target: { value: '123456789' } });
    fireEvent.change(screen.getByLabelText(en.metaCapi.token), { target: { value: 'example-token' } });
    const privacy = screen.getByRole('textbox', { name: en.legal.privacyLabel });
    const save = within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save });
    for (const value of ['invalid', 'ftp://example.org/privacy']) {
      fireEvent.change(privacy, { target: { value } });
      expect(save).toBeDisabled();
    }
    for (const value of ['https://example.org/privacy', 'http://example.org/privacy']) {
      fireEvent.change(privacy, { target: { value } });
      expect(save).toBeEnabled();
    }
    view.unmount();
  } finally {
    for (const [name, descriptor] of descriptors) {
      if (descriptor !== undefined) Object.defineProperty(URL, name, descriptor);
      else Reflect.deleteProperty(URL, name);
    }
  }
});

it.each([' analytics:true', 'analytics:true ', '   '])('preserves the stored consent substring byte-for-byte: %j', async (consentValue) => {
  const updates = vi.fn();
  const settings = { name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null, analyticsConsentCookieValue: consentValue };
  server.use(
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings } })),
    http.get('/api/tenant-secrets', () => HttpResponse.json({ ok: true, data: { secrets: [], stripeMode: null, stripeWebhookUrl: 'https://example.org/api/webhooks/stripe' } })),
    http.post('/api/tenant/settings', async ({ request }) => {
      updates(await request.json());
      return HttpResponse.json({ ok: true, data: { settings } });
    }),
  );
  renderWithProviders(<ToastProvider><AnalyticsSettingsPanel canEdit /></ToastProvider>);
  const save = within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save });
  await waitFor(() => expect(save).toBeEnabled());
  expect(screen.getByLabelText(en.analyticsSettings.consentCookieValue)).toHaveValue(consentValue);
  fireEvent.change(screen.getByLabelText(en.analyticsSettings.consentCookieName), { target: { value: 'site_consent' } });
  await userEvent.click(save);
  await waitFor(() => expect(updates).toHaveBeenCalledWith({ analyticsConsentCookieName: 'site_consent', analyticsConsentCookieValue: consentValue }));
});

it.each(['12345', '1234567', 'not-a-pixel'])('rejects invalid analytics before replacing a token: %s', async (pixel) => {
  const tokens = vi.fn();
  const updates = vi.fn();
  server.use(
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings: { name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null } } })),
    http.get('/api/tenant-secrets', () => HttpResponse.json({ ok: true, data: { secrets: [], stripeMode: null, stripeWebhookUrl: 'https://example.org/api/webhooks/stripe' } })),
    http.post('/api/tenant-secrets', () => { tokens(); return HttpResponse.error(); }),
    http.post('/api/tenant/settings', () => { updates(); return HttpResponse.error(); }),
  );
  renderWithProviders(<ToastProvider><AnalyticsSettingsPanel canEdit /></ToastProvider>);
  const token = await screen.findByLabelText(en.metaCapi.token);
  await waitFor(() => expect(token).toBeEnabled());
  fireEvent.change(token, { target: { value: 'replacement-token' } });
  fireEvent.change(screen.getByLabelText(en.analyticsSettings.metaPixelId), { target: { value: pixel } });
  const save = within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save });
  expect(save).toBeDisabled();
  fireEvent.submit(screen.getByTestId('analytics-settings'));
  await userEvent.tab();
  expect(tokens).not.toHaveBeenCalled();
  expect(updates).not.toHaveBeenCalled();
});

it('identifies an invalid measurement ID without showing server-events requirements', async () => {
  const updates = vi.fn();
  server.use(
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings: { name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null } } })),
    http.get('/api/tenant-secrets', () => HttpResponse.json({ ok: true, data: { secrets: [], stripeMode: null, stripeWebhookUrl: 'https://example.org/api/webhooks/stripe' } })),
    http.post('/api/tenant/settings', () => { updates(); return HttpResponse.error(); }),
  );
  renderWithProviders(<ToastProvider><AnalyticsSettingsPanel canEdit /></ToastProvider>);
  const measurement = screen.getByLabelText(en.analyticsSettings.tagId);
  await waitFor(() => expect(measurement).toBeEnabled());
  expect(screen.getByRole('switch', { name: en.metaCapi.enabled })).not.toBeChecked();
  fireEvent.change(measurement, { target: { value: 'INVALID' } });
  expect(screen.getByRole('alert')).toHaveTextContent(en.errors.validationField({ field: en.analyticsSettings.tagId }));
  expect(screen.queryByText(en.analyticsSettings.missingRequirements)).not.toBeInTheDocument();
  expect(measurement).toBeInvalid();
  expect(within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save })).toBeDisabled();
  fireEvent.submit(screen.getByTestId('analytics-settings'));
  await userEvent.tab();
  expect(updates).not.toHaveBeenCalled();
});

it('requires the pixel, privacy URL and write-only token before enabling CAPI in one form', async () => {
  const updates = vi.fn();
  const tokens = vi.fn();
  let configured = false;
  server.use(
    http.get('/api/tenant-secrets', () => HttpResponse.json({ ok: true, data: { secrets: configured ? [{ key: 'analyticsMetaCapiAccessToken', maskedPreview: 'configured', updatedAt: '2026-11-05T10:00:00.000Z' }] : [], stripeMode: null, stripeWebhookUrl: 'https://example.org/api/webhooks/stripe' } })),
    http.post('/api/tenant-secrets', async ({ request }) => {
      tokens(await request.json());
      configured = true;
      return HttpResponse.json({ ok: true, data: { secret: { key: 'analyticsMetaCapiAccessToken', maskedPreview: 'configured', updatedAt: '2026-11-05T10:00:00.000Z' } } });
    }),
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings: { name: 'Acme', socialLinks: [], billingPortalUrl: null, bunnyStreamLibraryId: null } } })),
    http.post('/api/tenant/settings', async ({ request }) => {
      updates(await request.json());
      return HttpResponse.json({ ok: true, data: { settings: { name: 'Acme', socialLinks: [], billingPortalUrl: null, bunnyStreamLibraryId: null } } });
    }),
  );
  renderWithProviders(<ToastProvider><AnalyticsSettingsPanel canEdit /></ToastProvider>);
  const toggle = await screen.findByRole('switch', { name: en.metaCapi.enabled });
  await waitFor(() => expect(toggle).toBeEnabled());
  expect(screen.getByRole('textbox', { name: en.metaCapi.copyHeading })).toHaveAttribute('placeholder', metaCapiCopy({}).heading);
  fireEvent.click(toggle);
  const save = within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save });
  expect(save).toBeDisabled();
  expect(updates).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('textbox', { name: en.analyticsSettings.metaPixelId }), { target: { value: '123456789' } });
  fireEvent.change(screen.getByRole('textbox', { name: en.legal.privacyLabel }), { target: { value: 'https://example.org/privacy' } });
  expect(save).toBeDisabled();
  const tokenInput = screen.getByLabelText(en.metaCapi.token);
  expect(tokenInput).toHaveAttribute('type', 'password');
  fireEvent.change(tokenInput, { target: { value: 'local-token' } });
  expect(save).toBeEnabled();
  fireEvent.change(screen.getByRole('textbox', { name: en.metaCapi.testCode }), { target: { value: 'TEST123' } });
  fireEvent.change(screen.getByRole('textbox', { name: en.metaCapi.copyHeading }), { target: { value: 'Share purchase data' } });
  fireEvent.change(screen.getByRole('textbox', { name: en.metaCapi.copyBody }), { target: { value: ' ' } });
  fireEvent.click(within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save }));
  await waitFor(() => expect(updates).toHaveBeenCalledWith({
    analyticsMetaCapiEnabled: true, analyticsMetaCapiTestEventCode: 'TEST123', analyticsMetaCapiConsentHeading: 'Share purchase data',
    privacyUrl: 'https://example.org/privacy', analyticsMetaPixelId: '123456789',
  }));
  expect(tokens).toHaveBeenCalledWith({ key: 'analyticsMetaCapiAccessToken', value: 'local-token' });
  expect(tokenInput).toHaveValue('');
});

it('reports a partial save and retries settings without resubmitting the write-only token', async () => {
  const saved = vi.fn();
  const updated = vi.fn();
  let configured = false;
  let failSettings = true;
  const settings = { name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null };
  const secret = { key: 'analyticsMetaCapiAccessToken', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' };
  server.use(
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings } })),
    http.get('/api/tenant-secrets', () => HttpResponse.json({ ok: true, data: {
      secrets: configured ? [secret] : [], stripeMode: null, stripeWebhookUrl: 'https://example.org/api/webhooks/stripe',
    } })),
    http.post('/api/tenant-secrets', async ({ request }) => {
      saved(await request.json());
      configured = true;
      return HttpResponse.json({ ok: true, data: { secret } });
    }),
    http.post('/api/tenant/settings', async ({ request }) => {
      updated(await request.json());
      return failSettings
        ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Unavailable' } }, { status: 500 })
        : HttpResponse.json({ ok: true, data: { settings } });
    }),
  );
  renderWithProviders(<ToastProvider><AnalyticsSettingsPanel canEdit /></ToastProvider>);
  const input = await screen.findByLabelText(en.metaCapi.token);
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: 'local-token' } });
  fireEvent.change(screen.getByLabelText(en.analyticsSettings.tagId), { target: { value: 'G-EXAMPLE123' } });
  const save = within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save });
  await userEvent.click(save);
  expect(await screen.findByText(en.analyticsSettings.tokenSavedSettingsFailed)).toBeInTheDocument();
  expect(input).toHaveValue('');
  expect(screen.getByLabelText(en.analyticsSettings.tagId)).toHaveValue('G-EXAMPLE123');
  failSettings = false;
  await userEvent.click(save);
  await waitFor(() => expect(updated).toHaveBeenCalledTimes(2));
  expect(saved).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByText(en.analyticsSettings.tokenSavedSettingsFailed)).not.toBeInTheDocument());
});

it('locks the whole save while secrets refresh and resets partial-save evidence on the next attempt', async () => {
  const tokens = vi.fn();
  const updates = vi.fn();
  let configured = false;
  let refreshing = false;
  let failSettings = false;
  let release: () => void = () => undefined;
  const refreshed = new Promise<void>((resolve) => { release = resolve; });
  const settings = { name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null };
  const secret = { key: 'analyticsMetaCapiAccessToken', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' };
  server.use(
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings } })),
    http.get('/api/tenant-secrets', async () => {
      if (configured) { refreshing = true; await refreshed; }
      return HttpResponse.json({ ok: true, data: { secrets: configured ? [secret] : [], stripeMode: null, stripeWebhookUrl: 'https://example.org/api/webhooks/stripe' } });
    }),
    http.post('/api/tenant-secrets', () => { tokens(); configured = true; return HttpResponse.json({ ok: true, data: { secret } }); }),
    http.post('/api/tenant/settings', () => {
      updates();
      return failSettings ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Unavailable' } }, { status: 500 })
        : HttpResponse.json({ ok: true, data: { settings } });
    }),
  );
  renderWithProviders(<ToastProvider><AnalyticsSettingsPanel canEdit /></ToastProvider>);
  const input = await screen.findByLabelText(en.metaCapi.token);
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: 'replacement-token' } });
  fireEvent.change(screen.getByLabelText(en.analyticsSettings.tagId), { target: { value: 'G-EXAMPLE1' } });
  const save = within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save });
  await userEvent.click(save);
  await waitFor(() => expect(refreshing).toBe(true));
  expect(save).toBeDisabled();
  expect(screen.getByLabelText(en.analyticsSettings.tagId)).toBeDisabled();
  fireEvent.submit(screen.getByTestId('analytics-settings'));
  release();
  await waitFor(() => expect(save).toBeEnabled());
  expect(tokens).toHaveBeenCalledOnce();
  expect(updates).toHaveBeenCalledOnce();
  failSettings = true;
  fireEvent.change(screen.getByLabelText(en.analyticsSettings.tagId), { target: { value: 'G-EXAMPLE2' } });
  await userEvent.click(save);
  await screen.findByTestId(new RegExp('^toast-error-'));
  expect(screen.queryByText(en.analyticsSettings.tokenSavedSettingsFailed)).not.toBeInTheDocument();
});

it('keeps a remounted analytics form locked until the whole save settles', async () => {
  const updates = vi.fn();
  let release: () => void = () => undefined;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  const settings = { name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null };
  server.use(
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings } })),
    http.get('/api/tenant-secrets', () => HttpResponse.json({ ok: true, data: { secrets: [], stripeMode: null, stripeWebhookUrl: 'https://example.org/api/webhooks/stripe' } })),
    http.post('/api/tenant/settings', async () => {
      updates();
      await delayed;
      return HttpResponse.json({ ok: true, data: { settings } });
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const form = () => render(<QueryClientProvider client={client}><ToastProvider><AnalyticsSettingsPanel canEdit /></ToastProvider></QueryClientProvider>);
  const first = form();
  const save = () => within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save });
  await waitFor(() => expect(save()).toBeEnabled());
  fireEvent.change(screen.getByLabelText(en.analyticsSettings.tagId), { target: { value: 'G-EXAMPLE1' } });
  await userEvent.click(save());
  await waitFor(() => expect(updates).toHaveBeenCalledOnce());
  first.unmount();
  const second = form();
  try {
    await waitFor(() => expect(screen.getByLabelText(en.analyticsSettings.tagId)).toHaveValue(''));
    expect(save()).toBeDisabled();
    expect(screen.getByLabelText(en.analyticsSettings.tagId)).toBeDisabled();
    fireEvent.submit(screen.getByTestId('analytics-settings'));
    await userEvent.tab();
    expect(updates).toHaveBeenCalledOnce();
  } finally {
    release();
    await waitFor(() => expect(save()).toBeEnabled());
    second.unmount();
    client.clear();
  }
});

it('does not remove a saved token before disabling CAPI succeeds', async () => {
  const removed = vi.fn();
  server.use(
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings: {
      name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null,
      analyticsMetaCapiEnabled: true, analyticsMetaPixelId: '123456789', privacyUrl: 'https://example.org/privacy',
    } } })),
    http.get('/api/tenant-secrets', () => HttpResponse.json({ ok: true, data: {
      secrets: [{ key: 'analyticsMetaCapiAccessToken', maskedPreview: 'configured', updatedAt: '2026-12-01T10:00:00.000Z' }],
      stripeMode: null, stripeWebhookUrl: 'https://example.org/api/webhooks/stripe',
    } })),
    http.post('/api/tenant/settings', () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Unavailable' } }, { status: 500 })),
    http.delete('/api/tenant-secrets/analyticsMetaCapiAccessToken', () => {
      removed();
      return HttpResponse.json({ ok: true, data: { key: 'analyticsMetaCapiAccessToken' } });
    }),
  );
  renderWithProviders(<ToastProvider><AnalyticsSettingsPanel canEdit /></ToastProvider>);
  const remove = await screen.findByRole('checkbox', { name: en.integrations.remove });
  await waitFor(() => expect(remove).toBeEnabled());
  await userEvent.click(remove);
  const save = within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save });
  expect(save).toBeDisabled();
  await userEvent.click(screen.getByRole('switch', { name: en.metaCapi.enabled }));
  await userEvent.click(save);
  await screen.findByTestId(new RegExp('^toast-error-'));
  expect(removed).not.toHaveBeenCalled();
  expect(remove).toBeChecked();
});

it('does not infer a missing token when staff cannot read secrets', async () => {
  const secrets = vi.fn();
  server.use(
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings: {
      name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null,
      analyticsMetaCapiEnabled: true, analyticsMetaPixelId: '123456789', privacyUrl: 'https://example.org/privacy',
    } } })),
    http.get('/api/tenant-secrets', () => { secrets(); return HttpResponse.error(); }),
  );
  renderWithProviders(<ToastProvider><AnalyticsSettingsPanel canEdit={false} /></ToastProvider>);
  await waitFor(() => expect(screen.getByLabelText(en.analyticsSettings.metaPixelId)).toHaveValue('123456789'));
  expect(screen.queryByText(en.analyticsSettings.missingRequirements)).not.toBeInTheDocument();
  expect(secrets).not.toHaveBeenCalled();
});

it('keeps the token write-only and saves or removes it without sending unedited settings', async () => {
  const user = userEvent.setup();
  let configured = false;
  const saved = vi.fn();
  const removed = vi.fn();
  const updates = vi.fn();
  const settings = { name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null };
  server.use(
    http.get('/api/tenant/settings', () => HttpResponse.json({ ok: true, data: { settings } })),
    http.post('/api/tenant/settings', () => { updates(); return HttpResponse.json({ ok: true, data: { settings } }); }),
    http.get('/api/tenant-secrets', () => HttpResponse.json({ ok: true, data: { secrets: configured ? [{ key: 'analyticsMetaCapiAccessToken', maskedPreview: 'configured', updatedAt: '2026-11-05T10:00:00.000Z' }] : [], stripeMode: null, stripeWebhookUrl: 'https://example.org/api/webhooks/stripe' } })),
    http.post('/api/tenant-secrets', async ({ request }) => {
      saved(await request.json());
      configured = true;
      return HttpResponse.json({ ok: true, data: { secret: { key: 'analyticsMetaCapiAccessToken', maskedPreview: 'configured', updatedAt: '2026-11-05T10:00:00.000Z' } } });
    }),
    http.delete('/api/tenant-secrets/analyticsMetaCapiAccessToken', () => {
      removed(); configured = false;
      return HttpResponse.json({ ok: true, data: { key: 'analyticsMetaCapiAccessToken' } });
    }),
  );
  renderWithProviders(<ToastProvider><AnalyticsSettingsPanel canEdit /></ToastProvider>);
  const input = await screen.findByLabelText(en.metaCapi.token);
  await waitFor(() => expect(input).toBeEnabled());
  expect(input).toHaveAttribute('type', 'password');
  await user.type(input, 'local-token');
  const save = () => within(screen.getByTestId('analytics-settings')).getByRole('button', { name: en.common.save });
  await user.click(save());
  await waitFor(() => expect(saved).toHaveBeenCalledWith({ key: 'analyticsMetaCapiAccessToken', value: 'local-token' }));
  await waitFor(() => expect(input).toHaveValue(''));
  expect(screen.queryByDisplayValue('local-token')).toBeNull();
  const remove = await screen.findByRole('checkbox', { name: en.integrations.remove });
  await user.click(remove);
  await user.click(save());
  await waitFor(() => expect(removed).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.queryByRole('checkbox', { name: en.integrations.remove })).toBeNull());
  expect(updates).not.toHaveBeenCalled();
});
