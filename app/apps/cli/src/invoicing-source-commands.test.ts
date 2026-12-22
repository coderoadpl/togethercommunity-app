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

const invoicingSource = (source: 'organization' | 'workspace', series: string | null) => ({
  organization: { slug: 'holding', name: 'Holding' },
  source,
  series,
  workspaceConfigured: true,
  effectiveConfigured: true,
});

const harness = (answers: {
  source?: 'organization' | 'workspace';
  series?: string | null;
  changed?: boolean;
  failure?: { status: number; error: unknown };
} = {}) => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {}).mockClear();
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {}).mockClear();
  const calls: { method: string | undefined; url: string; body: unknown }[] = [];
  runtime.fetch.mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname;
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ method: init?.method, url: path, body });
    if (path === '/api/organizations') return Response.json({ ok: true, data: { organizations: [{ id: 'org-1', slug: 'holding', name: 'Holding', role: 'owner', status: 'active' }] } });
    if (path === '/api/organizations/org-1/workspaces') return Response.json({ ok: true, data: { workspaces: [{ id: 'tenant-acme', slug: 'acme', name: 'Acme', status: 'active' }] } });
    if (answers.failure !== undefined) return Response.json({ ok: false, error: answers.failure.error }, { status: answers.failure.status });
    if (init?.method === 'POST') {
      const targetSource = answers.source ?? 'organization';
      const targetSeries = answers.series !== undefined ? answers.series : (targetSource === 'organization' ? 'ACME' : null);
      return Response.json({ ok: true, data: { changed: answers.changed ?? true, source: targetSource, series: targetSeries } });
    }
    return Response.json({ ok: true, data: invoicingSource(answers.source ?? 'workspace', answers.series ?? null) });
  });
  const run = async (args: string[], json = true) => {
    process.argv = ['node', 'together', ...(json ? ['--json'] : []), '--api-url', 'https://platform.example.test', ...args];
    vi.resetModules();
    await import('./main.js');
  };
  return { output, errors, calls, run };
};

describe('invoicing source CLI', () => {
  it('switches a linked workspace from the organization side with or without an explicit series', async () => {
    const h = harness({ source: 'organization', series: 'ACME' });
    await h.run(['org', 'workspace', 'source', 'invoicing', 'acme', '--org', 'holding', '--source', 'organization']);
    expect(h.calls.at(-1)).toEqual({
      method: 'POST', url: '/api/organizations/org-1/workspaces/tenant-acme/sources/invoicing', body: { source: 'organization' },
    });
    expect(JSON.parse(String(h.output.mock.calls[0]?.[0]))).toEqual({ ok: true, data: { changed: true, source: 'organization', series: 'ACME' } });

    const custom = harness({ source: 'organization', series: 'NORTH1' });
    await custom.run(['org', 'workspace', 'source', 'invoicing', 'acme', '--org', 'holding', '--source', 'organization', '--series', 'north1'], false);
    expect(custom.calls.at(-1)).toEqual({
      method: 'POST', url: '/api/organizations/org-1/workspaces/tenant-acme/sources/invoicing', body: { source: 'organization', series: 'NORTH1' },
    });
    expect(custom.output).toHaveBeenCalledExactlyOnceWith('invoicing source switched: organization, numbering FV/NORTH1/<year>/<number>');
  });

  it('refuses a workspace outside the organization and a malformed series without posting', async () => {
    const h = harness();
    await h.run(['org', 'workspace', 'source', 'invoicing', 'globex', '--org', 'holding', '--source', 'organization']);
    await h.run(['org', 'workspace', 'source', 'invoicing', 'acme', '--org', 'holding', '--source', 'organization', '--series', 'FV/1']);
    expect(h.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('switches back and inspects invoicing source from the workspace side', async () => {
    const h = harness({ source: 'workspace', series: null });
    await h.run(['tenant', 'config-source', 'invoicing-set', '--source', 'workspace']);
    expect(h.calls.at(-1)).toEqual({ method: 'POST', url: '/api/tenant/config-sources/invoicing', body: { source: 'workspace' } });
    await h.run(['tenant', 'config-source', 'invoicing-set', '--source', 'organization']);
    expect(h.calls).toHaveLength(1);
    await h.run(['tenant', 'config-source', 'invoicing'], false);
    expect(h.output.mock.calls.at(-1)?.[0]).toBe([
      'organization: Holding (holding)',
      'invoicing\tworkspace\tworkspace configured\tin force configured\tnumbering FV/<year>/<number>',
    ].join('\n'));

    const inherited = harness({ source: 'organization', series: 'ACME' });
    await inherited.run(['tenant', 'config-source', 'invoicing'], false);
    expect(inherited.output.mock.calls.at(-1)?.[0]).toBe([
      'organization: Holding (holding)',
      'invoicing\torganization\tworkspace configured\tin force configured\tnumbering FV/ACME/<year>/<number>',
    ].join('\n'));
    const restored = harness({ source: 'workspace', series: 'ACME' });
    await restored.run(['tenant', 'config-source', 'invoicing-set', '--source', 'workspace'], false);
    expect(restored.output.mock.calls.at(-1)?.[0]).toBe('invoicing source switched: workspace, numbering FV/ACME/<year>/<number>');
    await restored.run(['tenant', 'config-source', 'invoicing'], false);
    expect(restored.output.mock.calls.at(-1)?.[0]).toBe([
      'organization: Holding (holding)',
      'invoicing\tworkspace\tworkspace configured\tin force configured\tnumbering FV/ACME/<year>/<number>',
    ].join('\n'));
  });

  it.each([
    { reason: 'invoice_series_taken', json: false },
    { reason: 'invoice_series_taken', json: true },
    { reason: 'invoice_series_fixed', json: false },
    { reason: 'ksef_submission_in_progress', json: false },
    { reason: 'ifirma_invoices_present', json: false },
    { reason: 'ifirma_invoices_present', json: true },
    { reason: 'organization_invoicing_unconfigured', json: true },
  ])('shows the allow-listed reason $reason without raw details (JSON=$json)', async ({ reason, json }) => {
    const h = harness({ failure: { status: 409, error: { code: 'conflict', message: 'ksef-secret-token', details: { reason, other: 'ksef-secret-token' } } } });
    await h.run(['org', 'workspace', 'source', 'invoicing', 'acme', '--org', 'holding', '--source', 'organization'], json);
    if (json) {
      expect(h.output).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ ok: false, error: { code: 'conflict', message: 'Request failed', details: { reason } } }, null, 2));
    } else {
      expect(h.errors).toHaveBeenCalledExactlyOnceWith(`error(conflict): Request failed (${reason})`);
    }
  });
});
