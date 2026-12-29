import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import pg from 'pg';
import { z } from 'zod';

import { createCliAuthAdapter } from '#adapters/auth/client-adapter.js';
import { createApiClient, type ApiClient } from '#core/client/index.js';
import { SMOKE_TENANT_CREATOR_EMAIL, type Result } from '#core/domain/index.js';

import { bootServer, delay, ephemeralPort, killServer, readServerOutput, rootDir, run, tsxBin } from './server-harness.js';
import {
  createNameProxy, createStandIn, EDGE_STAGES, edgeConfig, manualApprovalSql, REHEARSAL, runProbe, summariseProbe, type EdgePorts,
} from './storefront-rehearsal-parts.js';

const USAGE = `usage: pnpm --silent run storefront:rehearsal -- up --dir <directory> --caddy <binary>
       pnpm --silent run storefront:rehearsal -- approve <domain> --dir <directory>
       pnpm --silent run storefront:rehearsal -- probe --dir <directory> [--seconds <n>] [--path <path> ...]

up       builds a disposable test installation on loopback ports and keeps it running until Ctrl+C.
         Needs dist/web (APP_BASE_DOMAIN=${REHEARSAL.platform} pnpm run build:web) and DATABASE_URL of a local PostgreSQL,
         in which it creates a database of its own and drops it at the end.
approve  runs the manual approval statement of docs/custom-domains.md for one domain.
probe    requests the shop address through the edge until the time is over and counts failed requests.`;

const FIXTURE_COMMAND = 'fixture';
const OWNER_PASSWORD = 'demo-password-15';

const stateSchema = z.object({
  databaseUrl: z.string(),
  httpsPort: z.number().int(),
  httpPort: z.number().int(),
  ca: z.string(),
});
type RehearsalState = z.infer<typeof stateSchema>;

const statePath = (directory: string): string => join(directory, 'state.json');
const readState = async (directory: string): Promise<RehearsalState> =>
  stateSchema.parse(JSON.parse(await readFile(statePath(directory), 'utf8')));

const expectOk = async <T, E extends { message: string }>(what: string, pending: Promise<Result<T, E>>): Promise<T> => {
  const result = await pending;
  if (!result.ok) throw new Error(`${what}: ${result.error.message}`);
  return result.value;
};

const signInOwner = async (baseUrl: string): Promise<ApiClient> => {
  let token: string | null = null;
  const auth = createCliAuthAdapter(baseUrl, (value) => { token = value; }, () => token);
  await expectOk('Owner sign-in', auth.signIn({ email: SMOKE_TENANT_CREATOR_EMAIL, password: OWNER_PASSWORD }));
  return createApiClient({ baseUrl, headers: () => ({ Authorization: `Bearer ${String(token)}`, 'X-Tenant': REHEARSAL.tenant }) });
};

const FIXTURE_PRODUCTS = [
  { slug: 'bundle', title: 'Workshop bundle', priceCents: 14_900, onHand: 25 },
  { slug: 'mug-blue', title: 'Mug, blue', priceCents: 4_900, onHand: 10, variantGroup: 'mug', variantLabel: 'Blue', variantPosition: 0 },
  { slug: 'mug-green', title: 'Mug, green', priceCents: 5_200, onHand: 10, variantGroup: 'mug', variantLabel: 'Green', variantPosition: 1 },
  { slug: 'poster', title: 'Poster', priceCents: 3_900, onHand: 0 },
] as const;

const createFixture = async (): Promise<void> => {
  const api = await signInOwner(`https://${REHEARSAL.platformAddress}`);
  const ids: string[] = [];
  for (const { onHand, ...product } of FIXTURE_PRODUCTS) {
    const created = await expectOk(product.slug, api.createProduct({ type: 'physical', vatRate: 23, ...product }));
    await expectOk(product.slug, api.createProductPrice({ productId: created.product.id, kind: 'one_time', amountCents: product.priceCents }));
    await expectOk(product.slug, api.enableProductStock({ productId: created.product.id, onHand, lowStockThreshold: null }));
    await expectOk(product.slug, api.publishProduct({ id: created.product.id }));
    ids.push(created.product.id);
  }
  await expectOk('Sales link', api.createSalesLink({
    slug: 'starter-set', title: 'Starter set', heading: 'Starter set', description: 'A bundle and a mug.',
    productIds: ids.slice(0, 2), active: true, listed: true, validFrom: null, validTo: null, cancelReturnUrl: null,
  }));
  await expectOk('Settings', api.updateTenantSettings({
    termsUrl: 'https://example.com/terms',
    privacyUrl: 'https://example.com/privacy',
    storefront: { mode: 'external', externalOrigin: `https://${REHEARSAL.shop}` },
  }));
  await expectOk(REHEARSAL.main, api.addTenantDomain({ domain: REHEARSAL.main }));
};

const approve = async (databaseUrl: string, domain: string): Promise<void> => {
  const statement = manualApprovalSql(await readFile(join(rootDir, 'docs/custom-domains.md'), 'utf8'), domain);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(statement);
    const { rowCount } = await client.query('SELECT 1 FROM tenant_domains WHERE domain = $1 AND verified', [domain]);
    if (rowCount !== 1) throw new Error(`${domain} is not a pending manual domain`);
  } finally {
    await client.end();
  }
};

const awaitMainAddress = async (): Promise<void> => {
  const origin = `https://${REHEARSAL.main}`;
  const api = createApiClient({ baseUrl: origin });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const surfaces = await api.publicSurfaces();
    if (surfaces.ok && surfaces.value.origins.studio === origin) return;
    await delay(1_000);
  }
  throw new Error(`${origin} does not serve the workspace`);
};

const listen = async (server: Server): Promise<number> => {
  const port = await ephemeralPort(true);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return port;
};

const waitForFile = async (path: string): Promise<void> => {
  for (let attempt = 0; !existsSync(path); attempt += 1) {
    if (attempt === 60) throw new Error(`${path} did not appear`);
    await delay(250);
  }
};

// The server binds every interface; a rehearsal must not be reachable from another machine.
const LOOPBACK_ONLY = `--import=data:text/javascript,${encodeURIComponent(
  "import net from 'node:net'; const listen = net.Server.prototype.listen; net.Server.prototype.listen = function (...args) { return listen.apply(this, args.map((value) => value === '0.0.0.0' ? '127.0.0.1' : value)); };",
)}`;

const shellEnvironment = (directory: string, proxyPort: number, ca: string): Record<string, string> => {
  const proxy = `http://127.0.0.1:${String(proxyPort)}`;
  return {
    COREPACK_HOME: process.env.COREPACK_HOME ?? join(homedir(), '.cache/node/corepack'),
    HOME: join(directory, 'home'),
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    http_proxy: proxy,
    NO_PROXY: '127.0.0.1,localhost',
    NODE_USE_ENV_PROXY: '1',
    NODE_EXTRA_CA_CERTS: ca,
    CURL_CA_BUNDLE: ca,
  };
};

const up = async (directory: string, caddy: string): Promise<void> => {
  if (!existsSync(join(rootDir, 'dist/web/index.html'))) throw new Error('dist/web is missing; build the web app first');
  const { baseDatabaseUrl, smokeDatabaseUrl, setupDatabase, dropDatabase, migrateAndSeed } = await import('./smoke-database.js');
  const cleanups: (() => Promise<unknown>)[] = [];
  // tsx ends the process on a signal that has no listener left, so these stay registered during the clean-up.
  const stopped = new Promise<void>((stop) => {
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stop(); });
  });
  try {
    await mkdir(join(directory, 'home'), { recursive: true });
    cleanups.push(() => dropDatabase(baseDatabaseUrl));
    await setupDatabase(baseDatabaseUrl);
    await migrateAndSeed(smokeDatabaseUrl);

    const app = await ephemeralPort(true);
    const internal = await ephemeralPort(true);
    const direct = `http://127.0.0.1:${String(app)}`;
    const server = await bootServer({
      port: app,
      healthUrl: `${direct}/api/health/ready`,
      timeoutMs: 60_000,
      env: {
        NODE_OPTIONS: LOOPBACK_ONLY,
        DATABASE_URL: smokeDatabaseUrl,
        INTERNAL_PORT: String(internal),
        APP_BASE_URL: `https://${REHEARSAL.platform}`,
        APP_BASE_DOMAIN: REHEARSAL.platform,
        AUTH_TRUSTED_PROXY_HEADER: 'x-forwarded-for',
        WEB_DIST_DIR: 'dist/web',
        EMAIL_PROVIDER: 'dev',
        SIMULATED_PAYMENTS: 'true',
        BUILTIN_STOREFRONT: 'enabled',
      },
    });
    cleanups.push(async () => {
      await killServer(server);
      await writeFile(join(directory, 'server.log'), readServerOutput(server));
    });
    const visitor = createApiClient({ baseUrl: direct, headers: () => ({ 'X-Tenant': REHEARSAL.tenant }) });
    const standInServer = createStandIn(() => expectOk('Public offer', visitor.publicOffer()));
    const standIn = await listen(standInServer);
    cleanups.push(async () => { standInServer.close(); standInServer.closeAllConnections(); });

    const ports: EdgePorts = { app, internal, standIn, https: await ephemeralPort(true), http: await ephemeralPort(true), admin: await ephemeralPort(true) };
    const storage = join(directory, 'edge-storage');
    const caddyfile = await readFile(join(rootDir, 'Caddyfile'), 'utf8');
    const configPath = (stage: string): string => join(directory, `edge-${stage}.caddyfile`);
    for (const stage of EDGE_STAGES) await writeFile(configPath(stage), edgeConfig(caddyfile, stage, ports, storage));
    const edge = spawn(caddy, ['run', '--config', configPath('external')], {
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, XDG_CONFIG_HOME: join(directory, 'home'), XDG_DATA_HOME: join(directory, 'home') },
    });
    cleanups.push(async () => { if (edge.exitCode === null && edge.kill()) await once(edge, 'exit'); });
    const ca = join(storage, 'pki/authorities/local/root.crt');
    await waitForFile(ca);

    const names = [REHEARSAL.platform, REHEARSAL.platformAddress, REHEARSAL.main, REHEARSAL.shop];
    const proxyServer = createNameProxy(new Map([
      ...names.flatMap((name): [string, number][] => [[`${name}:443`, ports.https], [`${name}:80`, ports.http]]),
      [REHEARSAL.upstream, app],
    ]));
    const proxyPort = await listen(proxyServer);
    cleanups.push(async () => { proxyServer.close(); proxyServer.closeAllConnections(); });

    const environment = shellEnvironment(directory, proxyPort, ca);
    await writeFile(join(directory, 'env.sh'), Object.entries(environment).map(([name, value]) => `export ${name}='${value}'\n`).join(''));
    const state: RehearsalState = { databaseUrl: smokeDatabaseUrl, httpsPort: ports.https, httpPort: ports.http, ca };
    await writeFile(statePath(directory), JSON.stringify(state));
    const fixture = await run(tsxBin, ['scripts/storefront-rehearsal.ts', FIXTURE_COMMAND, '--dir', directory], environment);
    if (fixture.code !== 0) throw new Error(`The fixture could not be created:\n${fixture.stderr}`);
    console.log(`The test installation is ready. In another shell, from app/:
  . ${join(directory, 'env.sh')}
Sign in with login --email ${SMOKE_TENANT_CREATOR_EMAIL} --password ${OWNER_PASSWORD}
Change the edge with
${EDGE_STAGES.map((stage) => `  ${caddy} reload --config ${configPath(stage)} --address 127.0.0.1:${String(ports.admin)}`).join('\n')}`);
    await stopped;
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup().catch((cause: unknown) => console.error(cause));
  }
};

const probe = async (directory: string, seconds: number, paths: string[]): Promise<number> => {
  const { httpsPort, httpPort, ca } = await readState(directory);
  const answers = await runProbe({
    host: REHEARSAL.shop, httpsPort, httpPort, ca: await readFile(ca, 'utf8'), paths, pauseMs: 25, timeoutMs: 20_000,
    signal: AbortSignal.timeout(seconds * 1000),
  });
  console.log(summariseProbe(answers));
  return answers.some(({ failure }) => failure !== null) ? 1 : 0;
};

const main = async (): Promise<number> => {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2).filter((argument, index) => index > 0 || argument !== '--'),
    allowPositionals: true,
    options: {
      dir: { type: 'string' },
      caddy: { type: 'string' },
      seconds: { type: 'string', default: '30' },
      path: { type: 'string', multiple: true, default: ['/', '/products/bundle'] },
    },
  });
  const [command, domain] = positionals;
  const directory = values.dir === undefined ? null : resolve(values.dir);
  if (directory !== null && command === 'up' && values.caddy !== undefined) await up(directory, resolve(values.caddy));
  else if (directory !== null && command === 'approve' && domain !== undefined) await approve((await readState(directory)).databaseUrl, domain);
  else if (directory !== null && command === FIXTURE_COMMAND) {
    await createFixture();
    await approve((await readState(directory)).databaseUrl, REHEARSAL.main);
    await awaitMainAddress();
  } else if (directory !== null && command === 'probe') return probe(directory, Number(values.seconds), values.path);
  else {
    console.error(USAGE);
    return 2;
  }
  return 0;
};

process.exitCode = await main();
