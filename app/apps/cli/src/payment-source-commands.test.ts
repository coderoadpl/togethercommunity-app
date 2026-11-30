import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as ClientModule from '#core/client/index.js';
import type * as ConfigModule from './config.js';

const runtime = vi.hoisted(() => ({ fetch: vi.fn<typeof fetch>() }));
vi.mock('#core/client/index.js', async (original) => {
  const actual = await original<typeof ClientModule>();
  return { ...actual, createApiClient: (options: Parameters<typeof actual.createApiClient>[0]) => actual.createApiClient({ ...options, fetchImpl: runtime.fetch }) };
});
vi.mock('./config.js', async (original) => ({
  ...await original<typeof ConfigModule>(),
  loadConfig: () => ({ currentOrigin: 'https://platform.example.test', profiles: { 'https://platform.example.test': { token: 'test-session', tenant: 'acme' } } }),
}));

const originalArgv = process.argv;
afterEach(() => { vi.restoreAllMocks(); process.argv = originalArgv; process.exitCode = 0; });

const sources = (liveSource: 'organization' | 'workspace') => ({
  organization: { slug: 'holding', name: 'Holding' },
  payments: [
    { group: 'payments_live', source: liveSource, workspaceConfigured: true, effectiveConfigured: true },
    { group: 'payments_test', source: 'workspace', workspaceConfigured: false, effectiveConfigured: false },
  ],
});

const harness = (answers: { liveSource?: 'organization' | 'workspace'; failure?: { status: number; error: unknown } } = {}) => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {}).mockClear();
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {}).mockClear();
  const calls: { method: string | undefined; url: string; body: unknown }[] = [];
  runtime.fetch.mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push({ method: init?.method, url: path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    if (path === '/api/organizations') return Response.json({ ok: true, data: { organizations: [{ id: 'org-1', slug: 'holding', name: 'Holding', role: 'owner', status: 'active' }] } });
    if (path === '/api/organizations/org-1/workspaces') return Response.json({ ok: true, data: { workspaces: [{ id: 'tenant-acme', slug: 'acme', name: 'Acme', status: 'active' }] } });
    if (path === '/api/integrations/stripe/configure') return Response.json({ ok: true, data: { mode: 'live', webhookUrl: 'https://acme.example.test/api/webhooks/stripe/tenant-acme' } });
    if (answers.failure !== undefined) return Response.json({ ok: false, error: answers.failure.error }, { status: answers.failure.status });
    if (init?.method === 'POST') return Response.json({ ok: true, data: { changed: true } });
    return Response.json({ ok: true, data: sources(answers.liveSource ?? 'workspace') });
  });
  const run = async (args: string[], json = true) => {
    process.argv = ['node', 'together', ...(json ? ['--json'] : []), '--api-url', 'https://platform.example.test', ...args];
    vi.resetModules();
    await import('./main.js');
  };
  return { output, errors, calls, run };
};

describe('payment source CLI', () => {
  it('switches a linked workspace from the organization side', async () => {
    const h = harness();
    await h.run(['org', 'workspace', 'source', 'set', 'acme', '--org', 'holding', '--group', 'payments_live', '--source', 'organization']);
    expect(h.calls.at(-1)).toEqual({ method: 'POST', url: '/api/organizations/org-1/workspaces/tenant-acme/sources', body: { group: 'payments_live', source: 'organization' } });
    expect(JSON.parse(String(h.output.mock.calls[0]?.[0]))).toEqual({ ok: true, data: { changed: true } });
  });

  it('refuses a workspace outside the organization and an unknown group without a switch', async () => {
    const h = harness();
    await h.run(['org', 'workspace', 'source', 'set', 'globex', '--org', 'holding', '--group', 'payments_live', '--source', 'organization']);
    await h.run(['org', 'workspace', 'source', 'set', 'acme', '--org', 'holding', '--group', 'invoicing', '--source', 'organization']);
    expect(h.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('switches back and lists from the workspace side', async () => {
    const h = harness();
    await h.run(['tenant', 'config-source', 'set', '--group', 'payments_test', '--source', 'workspace']);
    expect(h.calls.at(-1)).toEqual({ method: 'POST', url: '/api/tenant/config-sources', body: { group: 'payments_test', source: 'workspace' } });
    await h.run(['tenant', 'config-source', 'set', '--group', 'payments_test', '--source', 'organization']);
    expect(h.calls).toHaveLength(1);
    await h.run(['tenant', 'config-source', 'list'], false);
    expect(h.output.mock.calls.at(-1)?.[0]).toBe([
      'organization: Holding (holding)',
      'payments_live\tworkspace\tworkspace configured\tin force configured',
      'payments_test\tworkspace\tworkspace not configured\tin force not configured',
    ].join('\n'));
  });

  it.each([
    { reason: 'provider_objects_present', json: false },
    { reason: 'provider_objects_present', json: true },
    { reason: 'checkout_in_progress', json: false },
    { reason: 'checkout_in_progress', json: true },
  ])('shows the allow-listed reason $reason without raw details (JSON=$json)', async ({ reason, json }) => {
    const h = harness({ failure: { status: 409, error: { code: 'conflict', message: 'rk_live_private', details: { reason, other: 'rk_live_private' } } } });
    await h.run(['org', 'workspace', 'source', 'set', 'acme', '--org', 'holding', '--group', 'payments_live', '--source', 'organization'], json);
    if (json) {
      expect(h.output).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ ok: false, error: { code: 'conflict', message: 'Request failed', details: { reason } } }, null, 2));
    } else {
      expect(h.errors).toHaveBeenCalledExactlyOnceWith(`error(conflict): Request failed (${reason})`);
    }
  });

  it('adds the inherited notice to the human Stripe configuration answer only', async () => {
    const inherited = harness({ liveSource: 'organization' });
    await inherited.run(['stripe', 'configure', 'rk_live_workspace_private'], false);
    expect(inherited.output).toHaveBeenCalledExactlyOnceWith([
      'configured Stripe in live mode', 'webhook https://acme.example.test/api/webhooks/stripe/tenant-acme', "saved; the organization's configuration stays in force",
    ].join('\n'));
    const own = harness({ liveSource: 'workspace' });
    await own.run(['stripe', 'configure', 'rk_live_workspace_private'], false);
    expect(own.output).toHaveBeenCalledExactlyOnceWith('configured Stripe in live mode\nwebhook https://acme.example.test/api/webhooks/stripe/tenant-acme');
    const json = harness({ liveSource: 'organization' });
    await json.run(['stripe', 'configure', 'rk_live_workspace_private']);
    expect(json.calls.map((call) => call.url)).toEqual(['/api/integrations/stripe/configure']);
    expect(json.output).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ ok: true, data: { mode: 'live', webhookUrl: 'https://acme.example.test/api/webhooks/stripe/tenant-acme' } }, null, 2));
  });
});
