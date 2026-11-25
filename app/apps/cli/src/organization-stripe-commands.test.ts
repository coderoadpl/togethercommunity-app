import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as ClientModule from '#core/client/index.js';
import type * as ConfigModule from './config.js';
import type * as OrganizationCommands from './organization-commands.js';
import type { SecretValueSource } from './organization-commands.js';

const runtime = vi.hoisted(() => {
  const secrets: SecretValueSource = { env: {}, stdin: { isTTY: false, async *[Symbol.asyncIterator]() { yield ''; } } };
  return { fetch: vi.fn<typeof fetch>(), secrets };
});
vi.mock('#core/client/index.js', async (original) => {
  const actual = await original<typeof ClientModule>();
  return { ...actual, createApiClient: (options: Parameters<typeof actual.createApiClient>[0]) => actual.createApiClient({ ...options, fetchImpl: runtime.fetch }) };
});
vi.mock('./config.js', async (original) => ({
  ...await original<typeof ConfigModule>(),
  loadConfig: () => ({ currentOrigin: 'https://platform.example.test', profiles: { 'https://platform.example.test': { token: 'test-session', tenant: null } } }),
}));
vi.mock('./organization-commands.js', async (original) => {
  const actual = await original<typeof OrganizationCommands>();
  return { ...actual, registerOrganizationCommands: (...args: Parameters<typeof actual.registerOrganizationCommands>) => actual.registerOrganizationCommands(args[0], args[1], runtime.secrets) };
});

const originalArgv = process.argv;
const key = 'rk_test_private_1234';
const status = { mode: 'test', maskedKeyPreview: '••••1234', endpointConfigured: true, apiVersion: '2025-09-30.clover', updatedAt: '2026-11-25T12:00:00.000Z' };
const source = (env: Record<string, string>, text = ''): SecretValueSource => ({ env, stdin: { isTTY: false, async *[Symbol.asyncIterator]() { yield text; } } });
afterEach(() => { vi.restoreAllMocks(); process.argv = originalArgv; process.exitCode = 0; });

const harness = (secrets: SecretValueSource) => {
  runtime.secrets = secrets;
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const calls: { method: string | undefined; url: string; body: unknown }[] = [];
  runtime.fetch.mockImplementation(async (url, init) => {
    calls.push({ method: init?.method, url: String(url), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    const data = String(url).endsWith('/api/organizations')
      ? { organizations: [{ id: 'org-1', slug: 'holding', name: 'Holding', role: 'owner', status: 'active' }] }
      : init?.method === 'POST' ? status : init?.method === 'DELETE' ? { removed: true } : { modes: [status] };
    return Response.json({ ok: true, data });
  });
  const run = async (args: string[], json = true) => {
    process.argv = ['node', 'together', ...(json ? ['--json'] : []), '--api-url', 'https://platform.example.test', 'org', 'stripe', ...args];
    vi.resetModules();
    await import('./main.js');
  };
  return { output, calls, run };
};

describe('organization Stripe CLI', () => {
  it.each(['env', 'stdin'])('configures with %s input without printing the restricted key', async (kind) => {
    const h = harness(kind === 'env' ? source({ ORG_STRIPE_KEY: key }) : source({}, ` ${key}\n`));
    await h.run(['configure', '--org', 'holding', '--mode', 'test', ...(kind === 'env' ? ['--value-env', 'ORG_STRIPE_KEY'] : [])]);
    expect(h.calls.at(-1)).toEqual({ method: 'POST', url: 'https://platform.example.test/api/organizations/org-1/stripe', body: { mode: 'test', restrictedKey: key } });
    expect(h.output).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.output.mock.calls)).not.toContain(key);
    expect(JSON.parse(String(h.output.mock.calls[0]?.[0]))).toEqual({ ok: true, data: status });
  });

  it('reads status and removes only the requested mode', async () => {
    const h = harness(source({}));
    await h.run(['status', '--org', 'holding']);
    expect(h.calls.at(-1)).toMatchObject({ method: 'GET', url: 'https://platform.example.test/api/organizations/org-1/stripe' });
    await h.run(['remove', '--org', 'holding', '--mode', 'test']);
    expect(h.calls.at(-1)).toMatchObject({ method: 'DELETE', url: 'https://platform.example.test/api/organizations/org-1/stripe/test' });
  });

  it.each([false, true])('shows the allow-listed error reason without printing raw provider details (JSON=%s)', async (json) => {
    const h = harness(source({}));
    const configuredFetch = runtime.fetch.getMockImplementation();
    if (configuredFetch === undefined) throw new Error('Expected a fetch mock');
    runtime.fetch.mockImplementation(async (url, init) => init?.method === 'DELETE'
      ? Response.json({ ok: false, error: { code: 'conflict', message: key, details: { reason: 'config_inherited', other: key } } }, { status: 409 })
      : configuredFetch(url, init));
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    await h.run(['remove', '--org', 'holding', '--mode', 'test'], json);
    if (json) {
      expect(h.output).toHaveBeenCalledExactlyOnceWith(JSON.stringify({
        ok: false, error: { code: 'conflict', message: 'Request failed', details: { reason: 'config_inherited' } },
      }, null, 2));
      expect(stderr).not.toHaveBeenCalled();
    } else {
      expect(stderr).toHaveBeenCalledExactlyOnceWith('error(conflict): Request failed (config_inherited)');
      expect(h.output).not.toHaveBeenCalled();
    }
  });

  it('rejects an invalid mode and an empty key without calling configuration', async () => {
    const h = harness(source({}));
    await h.run(['configure', '--org', 'holding', '--mode', 'other']);
    expect(h.calls).toEqual([]);
    expect(process.exitCode).toBe(2);
    await h.run(['configure', '--org', 'holding', '--mode', 'test']);
    expect(h.calls.filter((call) => call.method === 'POST')).toEqual([]);
    expect(process.exitCode).toBe(2);
  });
});
