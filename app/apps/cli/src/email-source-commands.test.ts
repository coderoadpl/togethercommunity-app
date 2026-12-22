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

const transport = (source: 'organization' | 'workspace') => ({
  source,
  inheritedSesAvailable: source === 'organization',
  credentialsConfigured: source === 'organization',
  smtpConfigured: false,
  resendConfigured: false,
  emailSendingConfigured: source === 'organization',
});

const harness = (answers: { source?: 'organization' | 'workspace'; changed?: boolean; failure?: { status: number; error: unknown } } = {}) => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {}).mockClear();
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {}).mockClear();
  const calls: { method: string | undefined; url: string; body: unknown }[] = [];
  runtime.fetch.mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push({ method: init?.method, url: path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    if (path === '/api/organizations') return Response.json({ ok: true, data: { organizations: [{ id: 'org-1', slug: 'holding', name: 'Holding', role: 'owner', status: 'active' }] } });
    if (path === '/api/organizations/org-1/workspaces') return Response.json({ ok: true, data: { workspaces: [{ id: 'tenant-acme', slug: 'acme', name: 'Acme', status: 'active' }] } });
    if (answers.failure !== undefined) return Response.json({ ok: false, error: answers.failure.error }, { status: answers.failure.status });
    const active = answers.source ?? 'organization';
    if (init?.method === 'POST') return Response.json({ ok: true, data: { changed: answers.changed ?? true, transport: transport(active) } });
    return Response.json({ ok: true, data: { organization: { slug: 'holding', name: 'Holding' }, transport: transport(active) } });
  });
  const run = async (args: string[], json = true) => {
    process.argv = ['node', 'together', ...(json ? ['--json'] : []), '--api-url', 'https://platform.example.test', ...args];
    vi.resetModules();
    await import('./main.js');
  };
  return { output, errors, calls, run };
};

describe('e-mail source CLI', () => {
  it('switches a linked workspace from the organization side in JSON and human modes', async () => {
    const h = harness({ source: 'organization' });
    await h.run(['org', 'workspace', 'email-source', 'set', 'acme', '--org', 'holding', '--source', 'organization']);
    expect(h.calls.at(-1)).toEqual({
      method: 'POST',
      url: '/api/organizations/org-1/workspaces/tenant-acme/email-source',
      body: { source: 'organization' },
    });
    expect(JSON.parse(String(h.output.mock.calls[0]?.[0]))).toEqual({
      ok: true,
      data: { changed: true, transport: transport('organization') },
    });

    const human = harness({ source: 'organization', changed: false });
    await human.run(['org', 'workspace', 'email-source', 'set', 'acme', '--org', 'holding', '--source', 'organization'], false);
    expect(human.output.mock.calls.at(-1)?.[0]).toBe([
      'e-mail source already in force',
      'source: organization',
      'inherited SES available: yes',
      'SES credentials usable: yes',
      'SMTP configured: no',
      'Resend configured: no',
      'sending configured: yes',
    ].join('\n'));
  });

  it('refuses a workspace outside the organization and an unknown source without posting', async () => {
    const h = harness();
    await h.run(['org', 'workspace', 'email-source', 'set', 'globex', '--org', 'holding', '--source', 'organization']);
    await h.run(['org', 'workspace', 'email-source', 'set', 'acme', '--org', 'holding', '--source', 'shared']);
    expect(h.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('restores and shows the e-mail source from the workspace side', async () => {
    const h = harness({ source: 'workspace' });
    await h.run(['tenant', 'email-source', 'set', '--source', 'workspace']);
    expect(h.calls.at(-1)).toEqual({ method: 'POST', url: '/api/tenant/email-source', body: { source: 'workspace' } });
    await h.run(['tenant', 'email-source', 'set', '--source', 'organization']);
    expect(h.calls).toHaveLength(1);
    await h.run(['tenant', 'email-source', 'show'], false);
    expect(h.output.mock.calls.at(-1)?.[0]).toBe([
      'organization: Holding (holding)',
      'source: workspace',
      'inherited SES available: no',
      'SES credentials usable: no',
      'SMTP configured: no',
      'Resend configured: no',
      'sending configured: no',
    ].join('\n'));
  });

  it.each([
    { reason: 'sender_settings_required', json: false },
    { reason: 'sender_settings_required', json: true },
    { reason: 'organization_email_unconfigured', json: false },
    { reason: 'organization_email_unconfigured', json: true },
    { reason: 'configuration_changed', json: false },
    { reason: 'configuration_changed', json: true },
  ])('shows the allow-listed reason $reason without raw details (JSON=$json)', async ({ reason, json }) => {
    const h = harness({
      failure: {
        status: 409,
        error: { code: 'conflict', message: 'AKIA_PRIVATE_KEY', details: { reason, other: 'AKIA_PRIVATE_KEY' } },
      },
    });
    await h.run(['org', 'workspace', 'email-source', 'set', 'acme', '--org', 'holding', '--source', 'organization'], json);
    if (json) {
      expect(h.output).toHaveBeenCalledExactlyOnceWith(JSON.stringify({
        ok: false,
        error: { code: 'conflict', message: 'Request failed', details: { reason } },
      }, null, 2));
    } else {
      expect(h.errors).toHaveBeenCalledExactlyOnceWith(`error(conflict): Request failed (${reason})`);
    }
  });
});
