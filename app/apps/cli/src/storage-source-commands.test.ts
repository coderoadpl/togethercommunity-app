import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as ClientModule from '#core/client/index.js';
import type * as ConfigModule from './config.js';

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

const secretAccessKey = 'organization-storage-private-secret';
const location = { provider: 'cloudflare_r2', endpoint: 'https://objects.example.test', region: 'auto', bucket: 'holding-bucket', rootPrefix: 'shops' };
const status = { connection: location, updatedAt: '2026-12-18T12:00:00.000Z', inheritingWorkspaces: 2 };
const diagnostic = { code: 'storage.available', message: 'Storage available' };
const connectionArgs = [
  '--org', 'holding', '--provider', 'cloudflare_r2', '--endpoint', 'https://objects.example.test', '--region', 'auto',
  '--bucket', 'holding-bucket', '--access-key-id', 'ORGANIZATIONACCESSKEYID', '--value-env', 'ORGANIZATION_STORAGE_SECRET',
];

const originalArgv = process.argv;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.argv = originalArgv;
  process.exitCode = 0;
});

const harness = (options: { failure?: { status: number; error: unknown } } = {}) => {
  vi.stubEnv('ORGANIZATION_STORAGE_SECRET', secretAccessKey);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {}).mockClear();
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {}).mockClear();
  const calls: { method: string | undefined; url: string; body: unknown }[] = [];
  runtime.fetch.mockImplementation(async (url, init) => {
    const { pathname } = new URL(String(url));
    calls.push({ method: init?.method, url: pathname, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    if (pathname === '/api/organizations') {
      return Response.json({ ok: true, data: { organizations: [{ id: 'org-1', slug: 'holding', name: 'Holding', role: 'owner', status: 'active' }] } });
    }
    if (pathname === '/api/organizations/org-1/workspaces') {
      return Response.json({ ok: true, data: { workspaces: [{ id: 'tenant-acme', slug: 'acme', name: 'Acme', status: 'active' }] } });
    }
    if (options.failure !== undefined) {
      return Response.json({ ok: false, error: options.failure.error }, { status: options.failure.status });
    }
    if (pathname === '/api/organizations/org-1/storage') return Response.json({ ok: true, data: status });
    if (pathname === '/api/organizations/org-1/storage/probe') return Response.json({ ok: true, data: { diagnostic } });
    if (pathname === '/api/organizations/org-1/storage/configure') return Response.json({ ok: true, data: { diagnostic, status } });
    if (pathname === '/api/tenant/config-sources/storage') {
      return Response.json({
        ok: true,
        data: { source: 'organization', subfolder: 'shop-a', organization: { slug: 'holding', name: 'Holding' }, configured: true },
      });
    }
    return Response.json({ ok: true, data: { changed: true } });
  });
  const run = async (args: string[], json = false) => {
    process.argv = ['node', 'together', ...(json ? ['--json'] : []), '--api-url', 'https://platform.example.test', ...args];
    vi.resetModules();
    await import('./main.js');
  };
  const printed = () => output.mock.calls.map(([line]) => String(line)).join('\n');
  const complained = () => errors.mock.calls.map(([chunk]) => String(chunk)).join('');
  return { calls, run, printed, complained };
};

describe('organization storage CLI commands', () => {
  it('shows the organization storage location and the folder each workspace gets', async () => {
    const h = harness();
    await h.run(['org', 'storage', 'show', '--org', 'holding']);
    expect(h.calls.at(-1)).toEqual({ method: 'GET', url: '/api/organizations/org-1/storage', body: null });
    expect(h.printed()).toContain('organization storage: cloudflare_r2\thttps://objects.example.test\tauto\tholding-bucket');
    expect(h.printed()).toContain('workspace objects: shops/<subfolder>/workspaces/<workspace id>/');
    expect(h.printed()).toContain('inheriting workspaces: 2');
  });

  it('probes and configures with the secret access key read from the named environment variable, never printing it', async () => {
    const connection = { ...location, accessKeyId: 'ORGANIZATIONACCESSKEYID', secretAccessKey };
    const probe = harness();
    await probe.run(['org', 'storage', 'probe', ...connectionArgs, '--root-prefix', 'shops']);
    expect(probe.calls.at(-1)).toEqual({ method: 'POST', url: '/api/organizations/org-1/storage/probe', body: connection });
    expect(probe.printed()).toBe('Storage available');

    const configure = harness();
    await configure.run(['org', 'storage', 'configure', ...connectionArgs, '--objects-copied']);
    expect(configure.calls.at(-1)).toEqual({
      method: 'POST',
      url: '/api/organizations/org-1/storage/configure',
      body: { ...connection, rootPrefix: null, objectsCopied: true },
    });
    expect(configure.printed()).toContain('Storage available');
    expect(`${configure.printed()}${configure.complained()}`).not.toContain(secretAccessKey);

    const json = harness();
    await json.run(['org', 'storage', 'configure', ...connectionArgs], true);
    expect(`${json.printed()}${json.complained()}`).not.toContain(secretAccessKey);
  });

  it('refuses an unsafe root prefix or subfolder before any request leaves', async () => {
    for (const args of [
      ['org', 'storage', 'configure', ...connectionArgs, '--root-prefix', '../escape'],
      ['org', 'storage', 'probe', ...connectionArgs, '--root-prefix', 'workspaces'],
      ['org', 'workspace', 'source', 'storage', 'acme', '--org', 'holding', '--source', 'organization', '--subfolder', 'shop-a/../shop-b'],
      ['org', 'workspace', 'source', 'storage', 'acme', '--org', 'holding', '--source', 'organization', '--subfolder', 'workspaces/tenant-studio'],
      ['org', 'workspace', 'source', 'storage', 'acme', '--org', 'holding', '--source', 'workspace', '--subfolder', 'shop-a'],
    ]) {
      const h = harness();
      await h.run(args);
      expect(h.calls.filter(({ method }) => method === 'POST')).toEqual([]);
      expect(process.exitCode).not.toBe(0);
      expect(h.complained()).not.toContain(secretAccessKey);
      process.exitCode = 0;
    }
  });

  it('switches a workspace to the organization storage under a subfolder and back from the workspace side', async () => {
    const h = harness();
    await h.run(['org', 'workspace', 'source', 'storage', 'acme', '--org', 'holding', '--source', 'organization', '--subfolder', 'shop-a']);
    expect(h.calls.at(-1)).toEqual({
      method: 'POST',
      url: '/api/organizations/org-1/workspaces/tenant-acme/sources',
      body: { group: 'storage', source: 'organization', subfolder: 'shop-a' },
    });
    expect(h.printed()).toBe('storage source switched');

    const restore = harness();
    await restore.run(['tenant', 'config-source', 'storage-set', '--source', 'workspace', '--objects-copied']);
    expect(restore.calls.at(-1)).toEqual({
      method: 'POST',
      url: '/api/tenant/config-sources',
      body: { group: 'storage', source: 'workspace', objectsCopied: true },
    });
    expect(restore.printed()).toBe('storage source switched');

    const shown = harness();
    await shown.run(['tenant', 'config-source', 'storage']);
    expect(shown.calls.at(-1)).toEqual({ method: 'GET', url: '/api/tenant/config-sources/storage', body: null });
    expect(shown.printed()).toBe('organization: Holding (holding)\nstorage\torganization\tsubfolder shop-a\tin force configured');
  });

  it.each([
    [['org', 'workspace', 'source', 'storage', 'acme', '--org', 'holding', '--source', 'organization'], 'stored_objects_present'],
    [['org', 'workspace', 'source', 'storage', 'acme', '--org', 'holding', '--source', 'organization'], 'organization_storage_unconfigured'],
    [['tenant', 'config-source', 'storage-set', '--source', 'workspace'], 'stored_objects_unverified'],
    [['org', 'storage', 'configure', ...connectionArgs], 'inheriting_workspaces_present'],
  ])('names the refusal reason in human mode: %#', async (args, reason) => {
    const h = harness({ failure: { status: 409, error: { code: 'conflict', message: 'Refused', details: { reason } } } });
    await h.run(args);
    expect(h.complained()).toContain(reason);
    expect(h.complained()).not.toContain(secretAccessKey);
  });
});
