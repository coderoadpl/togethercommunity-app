import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createApiClient } from '#core/client/index.js';
import { ok } from '#core/domain/index.js';
import { registerOrganizationCommands, type SecretValueSource } from './organization-commands.js';

const key = 'rk_test_private_1234';
const status = { mode: 'test', maskedKeyPreview: '••••1234', endpointConfigured: true, apiVersion: '2025-09-30.clover', updatedAt: '2026-11-25T12:00:00.000Z' };
const source = (env: Record<string, string>, text = ''): SecretValueSource => ({ env, stdin: { isTTY: false, async *[Symbol.asyncIterator]() { yield text; } } });
afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

const harness = (secrets: SecretValueSource) => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const calls: { method: string | undefined; url: string; body: unknown }[] = [];
  const api = createApiClient({ baseUrl: 'https://platform.example.test', fetchImpl: async (url, init) => {
    calls.push({ method: init?.method, url: String(url), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    const data = String(url).endsWith('/api/organizations')
      ? { organizations: [{ id: 'org-1', slug: 'holding', name: 'Holding', role: 'owner', status: 'active' }] }
      : init?.method === 'POST' ? status : init?.method === 'DELETE' ? { removed: true } : { modes: [status] };
    return Response.json({ ok: true, data });
  } });
  const program = new Command().option('--json').exitOverride();
  registerOrganizationCommands(program, () => ok({ api, json: true }), secrets);
  return { output, calls, run: (args: string[]) => program.parseAsync(['--json', 'org', 'stripe', ...args], { from: 'user' }) };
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
