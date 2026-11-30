import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { API_PATHS, SCHEDULER_OPERATOR_SECRET_HEADER } from '#core/contract/index.js';

const { execFile } = process.getBuiltinModule('node:child_process');
const { createServer } = process.getBuiltinModule('node:http');
const appRoot = new URL('../../../', import.meta.url);
const command = ['operator', 'erasure', 'backfill-erased-addresses'];
const secret = 'operator-test-fixture';
const totals = {
  mode: 'apply', tenants: 1, unverifiedTenantIds: [], addressKeys: 2,
  suppressionsToScrub: 1, receiptsToScrub: 1, eventsToScrub: 2, written: 4, receiptsDeferred: 5,
};

const launch = (
  runner: 'pnpm' | 'together', args: string[], env: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: string; stderr: string }> => {
  const [binary, ...prefix] = runner === 'pnpm'
    ? ['pnpm', '--silent', 'run', 'cli'] as const
    : ['apps/cli/bin.js'] as const;
  return new Promise((resolve, reject) => {
    execFile(binary, [...prefix, ...args], { cwd: appRoot, env, timeout: 12_000 }, (error, stdout, stderr) => {
      if (error !== null && typeof error.code !== 'number') { reject(error); return; }
      resolve({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
    });
  });
};

const listen = async (server: ReturnType<typeof createServer>) => {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP test server');
  return {
    baseUrl: `http://127.0.0.1:${String(address.port)}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error === undefined ? resolve() : reject(error));
    }),
  };
};

const expectSingleEnvelope = (
  output: Awaited<ReturnType<typeof launch>>, code: number, envelope: unknown,
): void => {
  expect(output.code).toBe(code);
  expect(output.stderr).toBe('');
  expect(output.stdout).toMatch(/^[^\r\n]+\r?\n$/u);
  expect(JSON.parse(output.stdout)).toEqual(envelope);
};

let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'operator-backfill-')); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

const emptyEnvironment = (): NodeJS.ProcessEnv => ({
  PATH: process.env['PATH'],
  HOME: home,
  XDG_CONFIG_HOME: join(home, '.config'),
  COREPACK_HOME: process.env['COREPACK_HOME'] ?? join(process.env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache'), 'node', 'corepack'),
  COREPACK_ENABLE_NETWORK: '0',
});

const run = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  launch('pnpm', ['--json', ...command, ...args], { ...emptyEnvironment(), ...env });

describe('operator backfill CLI process', () => {
  it.each(['together', 'pnpm'] as const)('prints full command help via %s without configuration', async (runner) => {
    const output = await launch(runner, [...command, '--help'], emptyEnvironment());
    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(output.stdout).toMatch(/^Usage: together operator erasure backfill-erased-addresses\b/mu);
    expect(output.stdout).toContain('--tenant-id <id>');
  }, 15_000);

  it.each([false, true])('runs the root package script and emits one line across chunks (json=%s)', async (json) => {
    const requests: { path: string | undefined; method: string | undefined; authorized: boolean; body: unknown }[] = [];
    const source = await listen(createServer((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => { body += chunk; });
      request.on('end', () => {
        requests.push({ path: request.url, method: request.method,
          authorized: request.headers[SCHEDULER_OPERATOR_SECRET_HEADER] === secret, body: JSON.parse(body) });
        const page = requests.length === 1
          ? { ...totals, addressKeys: 0, suppressionsToScrub: 0, receiptsToScrub: 0, eventsToScrub: 0, written: 0, receiptsDeferred: 2, cursor: 'next-page' }
          : { ...totals, tenants: 0, receiptsDeferred: 3, cursor: null };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true, data: page }));
      });
    }));
    try {
      const output = await launch('pnpm', [...(json ? ['--json'] : []), ...command, '--tenant-id', 'Workspace_9', '--apply'],
        { ...emptyEnvironment(), OPERATOR_SECRET: secret, TOGETHER_CLI_API_URL: source.baseUrl });
      const expected = { path: API_PATHS.operatorErasureBackfill, method: 'POST', authorized: true };
      const body = { tenantId: 'Workspace_9', apply: true };
      expect(requests).toEqual([{ ...expected, body }, { ...expected, body: { ...body, cursor: 'next-page' } }]);
      if (json) expectSingleEnvelope(output, 0, { ok: true, data: totals });
      else {
        expect(output).toEqual({ code: 0, stdout: JSON.stringify(totals) + '\n', stderr: '' });
      }
    } finally {
      await source.close();
    }
  }, 15_000);

  it.each([
    ['validation', 2, 400, 1], ['unauthorized', 3, 401, 1], ['conflict', 6, 409, 1], ['tenant_not_found', 7, 404, 1],
    ['internal', 10, 500, 2], ['unavailable', 20, 503, 2], ['erasure_key_mismatch', 41, 412, 1],
  ] as const)('prints one error envelope and exits %s/%i', async (code, exitCode, status, attempts) => {
    let requests = 0;
    const error = { code, message: 'Backfill failed' };
    const source = await listen(createServer((_request, response) => {
      requests += 1;
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: false, error: { ...error, details: { tenantId: 'workspace' } } }));
    }));
    try {
      const output = await run([], { OPERATOR_SECRET: secret, TOGETHER_CLI_API_URL: source.baseUrl });
      expect(requests).toBe(attempts);
      expectSingleEnvelope(output, exitCode, { ok: false, error });
    } finally {
      await source.close();
    }
  }, 15_000);

  it('prints one validation envelope when OPERATOR_SECRET is missing', async () => {
    expectSingleEnvelope(await run([]), 2, { ok: false, error: { code: 'validation', message: 'OPERATOR_SECRET is required' } });
  }, 15_000);

  it.each([302, 307, 308])('refuses a %i response without reaching the redirect target', async (status) => {
    let targetRequests = 0;
    const target = await listen(createServer((_request, response) => {
      targetRequests += 1;
      response.end();
    }));
    try {
      const requests: { path: string | undefined; authorized: boolean }[] = [];
      const source = await listen(createServer((request, response) => {
        requests.push({ path: request.url, authorized: request.headers[SCHEDULER_OPERATOR_SECRET_HEADER] === secret });
        response.writeHead(status, { location: target.baseUrl });
        response.end();
      }));
      try {
        const output = await run([], { OPERATOR_SECRET: secret, TOGETHER_CLI_API_URL: source.baseUrl });
        expect(targetRequests).toBe(0);
        expectSingleEnvelope(output, 10, { ok: false, error: { code: 'internal', message: 'Operator request refused a redirect' } });
        expect(requests).toEqual([{ path: API_PATHS.operatorErasureBackfill, authorized: true }]);
      } finally {
        await source.close();
      }
    } finally {
      await target.close();
    }
  }, 15_000);

  it.each([false, true])('never echoes an unknown option value on either stream (json=%s)', async (json) => {
    const value = 'do-not-echo=private-option-value';
    const output = await launch('together', [...(json ? ['--json'] : []), ...command, `--secret=${value}`], emptyEnvironment());
    expect(output.stdout).not.toContain(value);
    expect(output.stderr).not.toContain(value);
    if (json) {
      expectSingleEnvelope(output, 2, { ok: false, error: { code: 'validation', message: 'Unknown option' } });
    } else {
      expect(output.code).toBe(2);
      expect(output.stdout).toBe('');
      expect(output.stderr.trim()).toBe('error(validation): Unknown option');
    }
  }, 15_000);

  it('prints one validation envelope for a parser error', async () => {
    expectSingleEnvelope(await run(['--tenant-id']), 2, {
      ok: false, error: { code: 'validation', message: expect.stringContaining('--tenant-id') },
    });
  }, 15_000);
});
