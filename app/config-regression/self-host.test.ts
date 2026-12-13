import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

import { SHUTDOWN_WORST_CASE_MS } from '../apps/server/src/node-server-limits.js';
import { DOMAIN_ROUTING_CHECK_PATH } from '../core/domain/domain-routing-challenge.js';
import { pinnedImageOrPull } from '../scripts/docker-pull.js';

const appRoot = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(appRoot, path), 'utf8');

const globalOptions = (caddyfile: string): string =>
  /^\{$\n(?<body>[\s\S]*?)^\}$/mu.exec(caddyfile)?.groups?.body ?? '';

const runDocker = (args: string[], timeoutMs: number): { output: string; ok: boolean; } => {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: timeoutMs });
  const failure = result.error === undefined ? '' : String(result.error);
  return {
    output: `${result.stdout ?? ''}${result.stderr ?? ''}${failure}`,
    ok: result.error === undefined && result.status === 0,
  };
};

const dockerAvailable = runDocker(['version'], 30_000).ok;

const docker = (args: string[]): string => {
  const { output, ok } = runDocker(args, 290_000);
  if (!ok) throw new Error(`docker ${args.join(' ')} failed:\n${output}`);
  return output;
};

const dependencySchema = z.object({ condition: z.string() });
const portSchema = z.union([
  z.string(),
  z.object({ target: z.coerce.number().int().positive() }).passthrough(),
]);
const composeSchema = z.object({
  services: z.object({
    postgres: z.object({
      image: z.string(),
      healthcheck: z.object({ test: z.array(z.string()) }),
      volumes: z.array(z.string()),
      ports: z.array(portSchema).optional(),
    }),
    app: z.object({
      build: z.object({ context: z.string(), dockerfile: z.string() }),
      depends_on: z.object({ postgres: dependencySchema }),
      env_file: z.array(z.string()),
      environment: z.record(z.string()),
      ports: z.array(portSchema).optional(),
      stop_grace_period: z.string().regex(/^\d+s$/u),
    }),
    caddy: z.object({
      image: z.string(),
      depends_on: z.object({ app: dependencySchema }),
      ports: z.array(portSchema),
      volumes: z.array(z.string()),
    }),
  }),
  volumes: z.record(z.unknown()),
});

describe('production self-host stack', () => {
  it('boots Postgres, the app, and Caddy from one Compose file', () => {
    const compose = composeSchema.parse(parse(read('docker-compose.yml')));

    expect(Object.keys(compose.services)).toEqual(['postgres', 'app', 'caddy']);
    expect(compose.services.postgres.image)
      .toMatch(/^public\.ecr\.aws\/docker\/library\/postgres:16-bookworm@sha256:[a-f0-9]{64}$/u);
    expect(compose.services.caddy.image)
      .toMatch(/^public\.ecr\.aws\/docker\/library\/caddy:2-alpine@sha256:[a-f0-9]{64}$/u);
    expect(compose.services.postgres.healthcheck.test).toContain('pg_isready -U ${POSTGRES_USER} -d ${POSTGRES_DB}');
    expect(compose.services.postgres.volumes).toContain('postgres_data:/var/lib/postgresql/data');
    expect(compose.services.app.build).toEqual({ context: '.', dockerfile: 'Dockerfile' });
    expect(compose.services.app.depends_on.postgres.condition).toBe('service_healthy');
    expect(compose.services.app.env_file).toEqual(['.env']);
    expect(compose.services.app.environment.INTERNAL_PORT).toBe('48732');
    expect(compose.services.app.ports).toBeUndefined();
    expect(compose.services.caddy.depends_on.app.condition).toBe('service_healthy');
    expect(compose.services.caddy.ports).toEqual([
      '${SELF_HOST_HTTP_PORT:-80}:80',
      '${SELF_HOST_HTTPS_PORT:-443}:443',
      '${SELF_HOST_HTTPS_PORT:-443}:443/udp',
    ]);
    expect(Object.keys(compose.volumes)).toEqual(['postgres_data', 'caddy_data', 'caddy_config']);
  });

  it('pins the quickstart mail server by digest while retaining its version tag', () => {
    const quickstartSchema = z.object({
      services: z.object({ mailpit: z.object({ image: z.string() }) }),
    });
    const compose = quickstartSchema.parse(parse(read('docker-compose.quickstart.yml')));

    expect(compose.services.mailpit.image)
      .toMatch(/^ghcr\.io\/axllent\/mailpit:v1\.30\.0@sha256:[a-f0-9]{64}$/u);
  });

  it('lets the app finish its shutdown before Docker kills it', () => {
    const compose = composeSchema.parse(parse(read('docker-compose.yml')));
    const graceSeconds = Number.parseInt(compose.services.app.stop_grace_period, 10);

    expect(graceSeconds * 1000).toBeGreaterThanOrEqual(SHUTDOWN_WORST_CASE_MS);
    const guide = read('docs/self-host.md').replace(/\s+/gu, ' ');
    expect(guide).toContain(`at worst after ${String(SHUTDOWN_WORST_CASE_MS / 1000)} seconds`);
    expect(guide).toContain(`\`stop_grace_period: ${String(graceSeconds)}s\``);
  });

  it('builds a non-root production image and migrates before serving', () => {
    const dockerfile = read('Dockerfile');
    const entrypoint = read('docker-entrypoint.sh');

    expect(dockerfile).toContain('pnpm install --frozen-lockfile --prod');
    expect(dockerfile).toContain('pnpm exec tsc -p tsconfig.docker.json');
    expect(dockerfile).toContain('USER node');
    expect(dockerfile).toContain('/api/health/ready');
    expect(entrypoint).toContain('node adapters/db/migrate.js');
    expect(entrypoint).toContain('exec node apps/server/src/entry.node.js');
  });

  it('takes only non-secret release metadata as build arguments and stamps it into one image', () => {
    const dockerfile = read('Dockerfile');
    const stages = dockerfile.split(/^FROM /mu).slice(1);
    const builder = stages.find((stage) => / AS builder$/mu.test(stage.split('\n')[0] ?? '')) ?? '';
    const runtime = stages.find((stage) => / AS runtime$/mu.test(stage.split('\n')[0] ?? '')) ?? '';
    const buildArguments = [...dockerfile.matchAll(/^ARG (?<name>[A-Z0-9_]+)=?(?<value>.*)$/gmu)];

    expect([...new Set(buildArguments.map((match) => match.groups?.['name']))].sort()).toEqual([
      'APP_BASE_DOMAIN',
      'APP_COMMIT_SHA',
      'APP_VERSION',
      'VITE_SENTRY_DSN',
    ]);
    expect(buildArguments.every((match) => match.groups?.['value'] === '')).toBe(true);
    expect(builder).toContain('pnpm exec tsx scripts/stamp-image-version.ts "$APP_VERSION"');
    expect(builder.indexOf('stamp-image-version')).toBeLessThan(builder.indexOf('pnpm run build:web'));
    expect(runtime).toContain('COPY --from=builder /build/package.json ./');
    expect(runtime).toMatch(/^\s+APP_COMMIT_SHA=\$APP_COMMIT_SHA \\$/mu);
    expect(runtime).toMatch(/^\s+APP_BASE_DOMAIN=\$APP_BASE_DOMAIN$/mu);
    expect(runtime).not.toContain('VITE_SENTRY_DSN');
    expect(read('.dockerignore').split('\n')).toEqual(expect.arrayContaining(['.env', '.git']));
  });

  it('cross-builds by running only the platform-independent builder stage on the build platform', () => {
    const dockerfile = read('Dockerfile');
    const stageHeaders = [...dockerfile.matchAll(/^FROM (?<header>.+)$/gmu)].map((match) => match.groups?.['header'] ?? '');
    const laterStages = dockerfile.split(/^FROM /mu).slice(1).filter((stage) => !/ AS builder$/mu.test(stage.split('\n')[0] ?? ''));

    expect(stageHeaders.find((header) => header.endsWith(' AS builder'))).toMatch(/^--platform=\$BUILDPLATFORM /u);
    expect(stageHeaders.filter((header) => header.includes('--platform'))).toHaveLength(1);
    expect(laterStages.join('').match(/COPY --from=builder \S+/gu)).toEqual([
      'COPY --from=builder /build/dist/server/',
      'COPY --from=builder /build/dist/web',
      'COPY --from=builder /build/drizzle',
      'COPY --from=builder /build/package.json',
    ]);
    expect(read('docs/kubernetes.md')).toContain('docker buildx build --platform linux/amd64');
  });

  it('keeps certificate issuance behind the private verified-domain check', () => {
    const caddyfile = read('Caddyfile');
    const compose = composeSchema.parse(parse(read('docker-compose.yml')));

    expect(caddyfile).toContain('on_demand_tls');
    expect(caddyfile).toContain('ask http://app:48732/internal/domain-check');
    expect(caddyfile).toContain('on_demand');
    expect(globalOptions(caddyfile)).toMatch(/servers\s*\{[^{}]*\bstrict_sni_host on\b[^{}]*\}/u);
    expect([...caddyfile.matchAll(/strict_sni_host/gu)]).toHaveLength(1);
    expect(caddyfile).toContain('@local host localhost 127.0.0.1');
    expect(caddyfile).toContain('redir https://{host}{uri} permanent');
    const publishedPorts = Object.values(compose.services).flatMap((service) => service.ports ?? []);
    const targets = publishedPorts.map((port) => {
      if (typeof port !== 'string') return port.target;
      const withoutProtocol = port.split('/')[0] ?? port;
      return Number(withoutProtocol.split(':').at(-1));
    });
    expect(targets).not.toContain(48732);
  });

  it('proxies the exact HTTP domain check before local traffic and leaves ACME to Caddy', () => {
    const http = /^http:\/\/ \{\n(?<body>[\s\S]*?)^\}/mu.exec(read('Caddyfile'))?.groups?.['body'];
    expect(http).toBe([
      `\t@domainCheck expression \`{http.request.uri}.matches(r'^${DOMAIN_ROUTING_CHECK_PATH.replaceAll('.', '[.]')}([?].*)?$')\``,
      '\t@nonAcme not path /.well-known/acme-challenge/*',
      '\t@local host localhost 127.0.0.1',
      '\troute {',
      '\t\thandle @domainCheck {',
      '\t\t\treverse_proxy app:48730 {',
      '\t\t\t\theader_up X-Forwarded-For {remote_host}',
      '\t\t\t}',
      '\t\t}',
      '\t\thandle @nonAcme {',
      '\t\t\thandle @local {',
      '\t\t\t\treverse_proxy app:48730 {',
      '\t\t\t\t\theader_up X-Forwarded-For {remote_host}',
      '\t\t\t\t}',
      '\t\t\t}',
      '\t\t\thandle {',
      '\t\t\t\tredir https://{host}{uri} permanent',
      '\t\t\t}',
      '\t\t}',
      '\t}',
      '',
    ].join('\n'));
  });

  it.skipIf(!dockerAvailable)('adapts the Caddyfile with the image the stack ships', async () => {
    const compose = composeSchema.parse(parse(read('docker-compose.yml')));
    const image = await pinnedImageOrPull(compose.services.caddy.image);
    const output = docker([
      'run', '--rm', '--network', 'none',
      '--volume', `${join(appRoot, 'Caddyfile')}:/etc/caddy/Caddyfile:ro`,
      image,
      'caddy', 'validate', '--adapter', 'caddyfile', '--config', '/etc/caddy/Caddyfile',
    ]);

    expect(output).toContain('Valid configuration');
  }, 300_000);

  it('runs the executable clone-to-panel probe in CI', () => {
    const workflowSchema = z.object({
      jobs: z.object({
        smoke: z.object({
          steps: z.array(z.object({ run: z.string().optional() })),
        }),
      }),
    });
    const workflow = workflowSchema.parse(parse(read('../.github/workflows/ci.yml')));
    const probe = read('scripts/quickstart-probe.ts');

    expect(probe).toMatch(/import \{[^}]*\bpullImages\b[^}]*\} from '\.\/docker-pull\.js'/u);
    expect(workflow.jobs.smoke.steps.some((step) => step.run === 'pnpm run quickstart:probe')).toBe(true);
    expect(probe).toContain("'NODE_ENV=production'");
    expect(probe).toContain("'APP_ENV=self-host'");
    expect(probe).toContain("'SECURE_COOKIES=true'");
    expect(probe).toContain("'PAYMENT_PROVIDER=stripe'");
    expect(probe).toContain("'EMAIL_PROVIDER=smtp'");
    const ready = probe.indexOf('await waitForReady(baseUrl, cloneApp, project)');
    const readHealth = probe.indexOf('fetch(`${baseUrl}/api/health`,');
    const checkValidator = probe.indexOf("health.data.data.ksefValidator === 'ok'");
    const firstRun = probe.indexOf('await driveFirstRun(baseUrl)');
    expect(ready).toBeGreaterThanOrEqual(0);
    expect(readHealth).toBeGreaterThan(ready);
    expect(checkValidator).toBeGreaterThan(readHealth);
    expect(firstRun).toBeGreaterThan(checkValidator);
  });
});
