import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as ClientModule from '#core/client/index.js';
import type * as ConfigModule from './config.js';
import { furgonetkaSettingsText } from './furgonetka-settings.js';

const runtime = vi.hoisted(() => ({ fetch: vi.fn<typeof fetch>() }));
vi.mock('#core/client/index.js', async (original) => {
  const actual = await original<typeof ClientModule>();
  return {
    ...actual,
    createApiClient: (options: Parameters<typeof actual.createApiClient>[0]) =>
      actual.createApiClient({ ...options, fetchImpl: runtime.fetch }),
  };
});
vi.mock('./config.js', async (original) => ({
  ...await original<typeof ConfigModule>(),
  loadConfig: () => ({
    currentOrigin: 'https://platform.example.test',
    profiles: { 'https://platform.example.test': { token: 'test-session', tenant: 'acme' } },
  }),
}));

const originalArgv = process.argv;
afterEach(() => {
  vi.restoreAllMocks();
  process.argv = originalArgv;
  process.exitCode = 0;
});

const harness = (options: { failure?: { status: number; error: unknown } } = {}) => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {}).mockClear();
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {}).mockClear();
  const calls: { method: string | undefined; url: string; body: unknown }[] = [];
  runtime.fetch.mockImplementation(async (url, init) => {
    const parsedUrl = new URL(String(url));
    const path = `${parsedUrl.pathname}${parsedUrl.search}`;
    calls.push({ method: init?.method, url: path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    if (parsedUrl.pathname === '/api/organizations') {
      return Response.json({ ok: true, data: { organizations: [{ id: 'org-1', slug: 'holding', name: 'Holding', role: 'owner', status: 'active' }] } });
    }
    if (parsedUrl.pathname === '/api/organizations/org-1/workspaces') {
      return Response.json({ ok: true, data: { workspaces: [{ id: 'tenant-acme', slug: 'acme', name: 'Acme', status: 'active' }] } });
    }
    if (options.failure !== undefined) {
      return Response.json({ ok: false, error: options.failure.error }, { status: options.failure.status });
    }
    if (parsedUrl.pathname === '/api/organizations/org-1/furgonetka') {
      return Response.json({
        ok: true,
        data: {
          redirectUri: 'https://platform.example.test/api/organizations/org-1/furgonetka/oauth/callback',
          slots: {
            sandbox: { status: 'not_configured', clientId: null, clientSecret: null, companyId: null, defaults: null },
            production: { status: 'connected', clientId: '••••1234', clientSecret: '••••5678', companyId: 4201, defaults: null },
          },
        },
      });
    }
    if (parsedUrl.pathname === '/api/organizations/org-1/furgonetka/services') {
      return Response.json({
        ok: true,
        data: [{ serviceId: 101, companyId: 4201, carrierCode: 'dpd', carrierLabel: 'DPD', owner: 'furgonetka', configuration: null }],
      });
    }
    if (parsedUrl.pathname === '/api/organizations/org-1/furgonetka/webhook') {
      return Response.json({ ok: true, data: { url: 'https://platform.example.test/api/webhooks/furgonetka/abc' } });
    }
    return Response.json({ ok: true, data: { changed: true } });
  });
  const run = async (args: string[], json = false) => {
    process.argv = ['node', 'together', ...(json ? ['--json'] : []), '--api-url', 'https://platform.example.test', ...args];
    vi.resetModules();
    await import('./main.js');
  };
  return { output, errors, calls, run };
};

describe('organization Furgonetka CLI commands', () => {
  it('switches shipping_furgonetka from org and workspace sides and prints refusal reason in human mode', async () => {
    const h = harness();
    await h.run(['org', 'workspace', 'source', 'set', 'acme', '--org', 'holding', '--group', 'shipping_furgonetka', '--source', 'organization']);
    expect(h.calls.at(-1)).toEqual({
      method: 'POST',
      url: '/api/organizations/org-1/workspaces/tenant-acme/sources',
      body: { group: 'shipping_furgonetka', source: 'organization' },
    });
    expect(h.output).toHaveBeenCalledWith('Furgonetka source switched');

    const restore = harness();
    await restore.run(['tenant', 'config-source', 'set', '--group', 'shipping_furgonetka', '--source', 'workspace']);
    expect(restore.calls.at(-1)).toEqual({
      method: 'POST',
      url: '/api/tenant/config-sources',
      body: { group: 'shipping_furgonetka', source: 'workspace' },
    });
    expect(restore.output).toHaveBeenCalledWith('Furgonetka source switched');

    const refused = harness({
      failure: {
        status: 409,
        error: { code: 'conflict', message: 'Organization Furgonetka not ready', details: { reason: 'organization_furgonetka_unconfigured' } },
      },
    });
    await refused.run(['org', 'workspace', 'source', 'set', 'acme', '--org', 'holding', '--group', 'shipping_furgonetka', '--source', 'organization']);
    expect(refused.errors.mock.calls.map(([chunk]) => String(chunk)).join('')).toContain('organization_furgonetka_unconfigured');
  });

  it('supports org furgonetka settings, services, and webhook commands', async () => {
    const h1 = harness();
    await h1.run(['org', 'furgonetka', 'settings', '--org', 'holding']);
    expect(h1.calls.at(-1)?.url).toBe('/api/organizations/org-1/furgonetka');

    const h2 = harness();
    await h2.run(['org', 'furgonetka', 'services', '--org', 'holding', '--slot', 'production']);
    expect(h2.calls.at(-1)?.url).toBe('/api/organizations/org-1/furgonetka/services?slot=production');

    const h3 = harness();
    await h3.run(['org', 'furgonetka', 'webhook', '--org', 'holding', '--slot', 'production']);
    expect(h3.calls.at(-1)).toMatchObject({ method: 'GET', url: '/api/organizations/org-1/furgonetka/webhook?slot=production' });

    const h4 = harness();
    await h4.run(['org', 'furgonetka', 'webhook', '--org', 'holding', '--slot', 'production', '--rotate']);
    expect(h4.calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/organizations/org-1/furgonetka/webhook', body: { slot: 'production' } });
  });

  it('renders source: organization in workspace furgonetka settings text', () => {
    const text = furgonetkaSettingsText({
      source: 'organization',
      organizationStatus: 'active',
      redirectUri: 'https://ws.example.test/api/integrations/furgonetka/oauth/callback',
      slots: {
        sandbox: { status: 'not_configured', clientId: null, clientSecret: null, companyId: null, defaults: null, map: null },
        production: { status: 'connected', clientId: '••••1234', clientSecret: '••••5678', companyId: 4201, defaults: null, map: null },
      },
    });
    expect(text).toContain('source: organization (active)');
  });
});
