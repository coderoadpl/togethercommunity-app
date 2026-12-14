import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse, parseAllDocuments } from 'yaml';
import { z } from 'zod';

import { envSchema } from '../apps/server/src/env.js';
import type { Tenant } from '../core/domain/index.js';
import type { TenantRepository } from '../core/server/ports.js';
import { tenantDomainRepositoryStub } from '../core/server/testing/tenant-domain-fakes.js';
import { authLinkBaseUrl, resolveTenant } from '../core/server/usecases/resolve-tenant.js';

const repo = join(import.meta.dirname, '../..');
const overlay = join(repo, 'deploy/k8s/overlays/staging');
const read = (file: string) => readFileSync(join(repo, file), 'utf8');
const manifestSchema = z.object({
  kind: z.string(),
  metadata: z.object({ name: z.string(), namespace: z.string().optional(), annotations: z.record(z.string()).optional() }),
  spec: z.unknown().optional(),
  data: z.record(z.string()).optional(),
});
const render = (directory: string) => parseAllDocuments(execFileSync('kubectl', ['kustomize', directory], { encoding: 'utf8' }))
  .map((document) => manifestSchema.parse(document.toJSON()));
const workloads = render(overlay);
const migration = render(join(overlay, 'migrate'));
const find = (kind: string, name: string) => {
  const resource = [...workloads, ...migration].find((item) => item.kind === kind && item.metadata.name === name);
  if (resource === undefined) throw new Error(`Missing ${kind}/${name}`);
  return resource;
};
const resourceBudget = z.object({ cpu: z.string(), memory: z.string() });
const containerSchema = z.object({
  name: z.string(),
  image: z.string(),
  command: z.array(z.string()).optional(),
  env: z.array(z.object({
    name: z.string(),
    valueFrom: z.object({ secretKeyRef: z.object({ name: z.string(), key: z.string() }) }).optional(),
  })).default([]),
  envFrom: z.array(z.object({
    configMapRef: z.object({ name: z.string() }).optional(),
    secretRef: z.object({ name: z.string() }).optional(),
  })).default([]),
  resources: z.object({ requests: resourceBudget, limits: resourceBudget }),
});
const podSchema = z.object({
  containers: z.array(containerSchema),
  initContainers: z.array(containerSchema).default([]),
  automountServiceAccountToken: z.literal(false),
});
const workloadSchema = z.object({
  replicas: z.number().default(1),
  template: z.object({ spec: podSchema }),
});
const appSpec = workloadSchema.parse(find('Deployment', 'together-app').spec);
const appContainer = appSpec.template.spec.containers[0];
const image = `ghcr.io/coderoadpl/togethercommunity-app-staging@sha256:883b613c9645667ab3411891de9b58cdc966dfd75c5d8f95d8675051bb986b11`;
const workflow = z.object({
  on: z.record(z.unknown()),
  permissions: z.record(z.string()),
  jobs: z.object({ build: z.object({
    if: z.string(),
    permissions: z.record(z.string()),
    env: z.record(z.string()),
    steps: z.array(z.object({ uses: z.string().optional(), run: z.string().optional() })),
  }) }),
}).parse(parse(read('.github/workflows/build-staging-image.yml')));
const buildScript = workflow.jobs.build.steps.find((step) => step.run !== undefined)?.run ?? '';

const cpu = (value: string) => value.endsWith('m') ? Number(value.slice(0, -1)) : Number(value) * 1000;
const memory = (value: string) => value.endsWith('Gi') ? Number(value.slice(0, -2)) * 1024 : Number(value.replace(/Mi$/u, ''));
const budget = (mode: 'requests' | 'limits', resource: 'cpu' | 'memory') => {
  const amount = resource === 'cpu' ? cpu : memory;
  return ['Deployment', 'StatefulSet', 'Job'].flatMap((kind) => [...workloads, ...migration].filter((item) => item.kind === kind))
    .reduce((sum, item) => {
      const spec = workloadSchema.parse(item.spec);
      const pod = spec.template.spec;
      const running = pod.containers.reduce((total, container) => total + amount(container.resources[mode][resource]), 0);
      const initialization = Math.max(0, ...pod.initContainers.map((container) => amount(container.resources[mode][resource])));
      return sum + spec.replicas * Math.max(running, initialization);
    }, 0);
};

describe('staging-1 overlay', () => {
  it('renders only the together namespace without secrets, certificates, or a migration in the workload bundle', () => {
    expect([...workloads, ...migration].every((item) => item.metadata.namespace === 'together')).toBe(true);
    expect(workloads.filter((item) => ['Namespace', 'ResourceQuota', 'LimitRange', 'IngressRoute', 'Gateway', 'HTTPRoute', 'Certificate', 'Issuer', 'Secret', 'ExternalSecret', 'Job'].includes(item.kind))).toEqual([]);
    for (const service of workloads.filter((item) => item.kind === 'Service')) {
      expect(service.spec).toMatchObject({ type: 'ClusterIP' });
    }
    expect(migration.filter((item) => item.kind === 'Job')).toHaveLength(1);
    expect(find('NetworkPolicy', 'staging-default-deny').spec).toEqual({ podSelector: {}, policyTypes: ['Ingress', 'Egress'] });
    expect(workloads.filter((item) => item.kind === 'NetworkPolicy' && !['staging-database-ingress', 'staging-mail-sink-ingress'].includes(item.metadata.name))
      .map((item) => item.spec)).not.toEqual(expect.arrayContaining([expect.objectContaining({ ingress: expect.anything() })]));
  });

  it('keeps staging mail inside the namespace in a sink that only the app can reach', () => {
    const app = { podSelector: { matchLabels: { 'app.kubernetes.io/name': 'together-app' } } };
    const sink = { podSelector: { matchLabels: { 'app.kubernetes.io/name': 'together-staging-mail-sink' } } };
    const smtp = [{ protocol: 'TCP', port: 1025 }];
    expect(find('NetworkPolicy', 'staging-mail-client').spec).toEqual({ ...app, policyTypes: ['Egress'], egress: [{ to: [sink], ports: smtp }] });
    expect(find('NetworkPolicy', 'staging-mail-sink-ingress').spec).toEqual({ ...sink, policyTypes: ['Ingress'], ingress: [{ from: [app], ports: smtp }] });
    expect(workloads.filter((item) => item.kind === 'NetworkPolicy')
      .filter((item) => z.object({ egress: z.unknown().optional() }).parse(item.spec).egress !== undefined)
      .every((item) => !JSON.stringify(item.spec).includes('ipBlock'))).toBe(true);
    expect(find('Service', 'together-staging-mail-sink').spec).toMatchObject({ type: 'ClusterIP', ports: [{ name: 'smtp', port: 1025 }] });
    const mailpit = workloadSchema.parse(find('Deployment', 'together-staging-mail-sink').spec).template.spec.containers[0];
    expect(mailpit?.image).toMatch(/^docker\.io\/axllent\/mailpit:v1\.34\.0@sha256:[0-9a-f]{64}$/u);
    const config = Object.fromEntries(workloads.filter((item) => item.kind === 'ConfigMap').flatMap((item) => Object.entries(item.data ?? {})));
    expect(config).toMatchObject({ EMAIL_PROVIDER: 'smtp', SMTP_HOST: 'together-staging-mail-sink', SMTP_PORT: '1025' });
  });

  it('publishes only the public app port on the three exact staging hosts through the trusted HTTP-01 issuer', () => {
    const hosts = ['together.51-91-58-195.sslip.io', 'acme.together.51-91-58-195.sslip.io', 'start.together.51-91-58-195.sslip.io'];
    const ingresses = workloads.filter((item) => item.kind === 'Ingress');
    expect(ingresses.map((item) => item.metadata.name)).toEqual(['together-app']);
    const ingress = z.object({
      metadata: z.object({ annotations: z.record(z.string()) }),
      spec: z.object({
        ingressClassName: z.string(),
        tls: z.array(z.object({ hosts: z.array(z.string()), secretName: z.string() })),
        rules: z.array(z.object({ host: z.string(), http: z.object({ paths: z.array(z.object({
          path: z.string(), pathType: z.string(),
          backend: z.object({ service: z.object({ name: z.string(), port: z.object({ name: z.string() }) }) }),
        })) }) })),
      }),
    }).parse(ingresses[0]);
    expect(ingress.metadata.annotations).toEqual({ 'cert-manager.io/cluster-issuer': 'letsencrypt' });
    expect(ingress.spec.ingressClassName).toBe('traefik');
    expect(ingress.spec.tls).toEqual([{ hosts, secretName: 'together-app-tls' }]);
    expect(ingress.spec.rules.map((rule) => rule.host)).toEqual(hosts);
    for (const rule of ingress.spec.rules) {
      expect(rule.http.paths).toEqual([{ path: '/', pathType: 'Prefix', backend: { service: { name: 'together-app', port: { name: 'http' } } } }]);
    }
    expect(find('Service', 'together-app').spec).toMatchObject({ ports: [{ name: 'http', targetPort: 'http' }] });
  });

  it('keeps scheduled jobs suspended and avoids rolling surge within the small quota', () => {
    const crons = workloads.filter((item) => item.kind === 'CronJob');
    expect(crons.length).toBeGreaterThan(0);
    for (const cron of crons) expect(cron.spec).toMatchObject({ suspend: true });
    expect(find('Deployment', 'together-app').spec).toMatchObject({ replicas: 1, strategy: { type: 'Recreate' } });
    expect(z.object({ strategy: z.object({ rollingUpdate: z.never().optional() }) }).parse(find('Deployment', 'together-app').spec).strategy.rollingUpdate).toBeUndefined();
  });

  it('fits the fleet quota with one migration and headroom for the HTTP-01 solver', () => {
    expect(budget('requests', 'cpu') + 50).toBeLessThanOrEqual(500);
    expect(budget('requests', 'memory') + 64).toBeLessThanOrEqual(512);
    expect(budget('limits', 'cpu') + 100).toBeLessThanOrEqual(1000);
    expect(budget('limits', 'memory') + 128).toBeLessThanOrEqual(1024);
    expect(find('StatefulSet', 'together-staging-postgres').spec).toMatchObject({
      replicas: 1, volumeClaimTemplates: [{ spec: { resources: { requests: { storage: '2Gi' } } } }],
    });
  });

  it('keeps the PostgreSQL socket where the image entrypoint connects during initialisation', () => {
    const postgres = z.object({ template: z.object({ spec: z.object({
      containers: z.array(z.object({
        args: z.array(z.string()),
        securityContext: z.object({ readOnlyRootFilesystem: z.boolean() }),
        volumeMounts: z.array(z.object({ name: z.string(), mountPath: z.string() })),
      })),
      volumes: z.array(z.object({ name: z.string(), emptyDir: z.object({}).passthrough().optional() })),
    }) }) }).parse(find('StatefulSet', 'together-staging-postgres').spec).template.spec;
    const container = postgres.containers[0];
    expect(container?.securityContext.readOnlyRootFilesystem).toBe(true);
    expect(container?.args.some((arg) => arg.startsWith('unix_socket_directories='))).toBe(false);
    const socket = container?.volumeMounts.find((mount) => mount.mountPath === '/var/run/postgresql');
    expect(postgres.volumes.find((volume) => volume.name === socket?.name)?.emptyDir).toBeDefined();
  });

  it('retains the runtime entrypoint and schema gate while using staging-only secret references', () => {
    expect(appContainer?.image).toBe(image);
    expect(appContainer?.command).toEqual(['node', 'apps/server/src/entry.node.js']);
    expect(appSpec.template.spec.initContainers[0]?.image).toBe(image);
    expect(appSpec.template.spec.initContainers[0]?.env).toContainEqual({ name: 'DATABASE_URL', valueFrom: { secretKeyRef: { name: 'together-staging-app-env', key: 'DATABASE_URL' } } });
    expect(appContainer?.envFrom.every((entry) => entry.secretRef === undefined)).toBe(true);
    expect(appContainer?.env.filter((entry) => entry.valueFrom !== undefined).every((entry) => entry.valueFrom?.secretKeyRef.name === 'together-staging-app-env')).toBe(true);
    const migrate = workloadSchema.parse(find('Job', 'together-migrate').spec).template.spec.containers[0];
    expect(migrate?.image).toBe(image);
    expect(migrate?.command).toEqual(['node', 'adapters/db/migrate.js']);
    expect(migrate?.envFrom).toEqual([{ secretRef: { name: 'together-staging-migrate-env' } }]);
    expect(find('Deployment', 'together-app').spec).toMatchObject({ template: { spec: { terminationGracePeriodSeconds: 95 } } });
  });

  it('satisfies server boot validation with synthetic secrets and keeps host-routing limitations explicit', () => {
    const config = Object.fromEntries(workloads.filter((item) => item.kind === 'ConfigMap').flatMap((item) => Object.entries(item.data ?? {})));
    const secretValues = Object.fromEntries((appContainer?.env ?? []).map((entry) => [entry.name, `synthetic-test-${entry.name}`]));
    const environment = { ...config, ...secretValues,
      DATABASE_URL: 'postgresql://test:test@together-staging-postgres:5432/together_staging',
      SECRETS_MASTER_KEY: Buffer.alloc(32, 1).toString('base64'),
    };
    const result = envSchema.safeParse(environment);
    expect(result.success ? [] : result.error.issues).toEqual([]);
    expect(config).toMatchObject({
      APP_ENV: 'staging', APP_BASE_DOMAIN: 'together.51-91-58-195.sslip.io',
      APP_BASE_URL: 'https://together.51-91-58-195.sslip.io', NODE_BACKGROUND_TICKERS_ENABLED: 'false',
      TENANT_CREATION: 'closed', AUTH_TRUSTED_PROXY_HEADER: 'direct',
    });
    expect(config).not.toHaveProperty('APP_COMMIT_SHA');
  });

  it('does not mistake the exact base host for the seeded tenant or its generated link host', async () => {
    const baseDomain = 'together.51-91-58-195.sslip.io';
    const acme: Tenant = { id: 'tenant-acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
    const tenants: TenantRepository = {
      findById: async (id) => id === acme.id ? acme : null,
      findBySlug: async (slug) => slug === acme.slug ? acme : null,
      findSole: async () => acme,
      hasAny: async () => true,
      findSettings: async () => null,
      changeSettings: async () => null,
      createTenantWithOwnerGrant: async () => null,
    };
    const routing = { baseDomain, platformHost: `start.${baseDomain}`, singleTenantMode: false };
    const deps = { ...routing, tenants, tenantDomains: tenantDomainRepositoryStub({}) };
    expect(await resolveTenant(baseDomain, null, deps)).toEqual({ ok: true, value: null });
    expect(await resolveTenant(`start.${baseDomain}`, null, deps)).toEqual({ ok: true, value: null });
    const result = await resolveTenant(`acme.${baseDomain}`, null, deps);
    expect(result).toMatchObject({ ok: true, value: { tenant: acme, source: 'subdomain' } });
    if (!result.ok) throw new Error('The seeded tenant must resolve on its own subdomain');
    expect(await authLinkBaseUrl(result.value, { ...routing, appBaseUrl: `https://${baseDomain}`, tenantDomains: deps.tenantDomains }))
      .toBe(`https://acme.${baseDomain}`);
  });
});

describe('staging image build boundary', () => {
  it('builds only after staging opt-in, with no cluster, protection, operator or deployment credentials', () => {
    expect(workflow.on).toEqual({ push: { branches: ['staging'] }, workflow_dispatch: null });
    expect(workflow.permissions).toEqual({});
    expect(workflow.jobs.build.if).toBe("github.repository == 'coderoadpl/togethercommunity-app' && github.ref == 'refs/heads/staging' && vars.STAGING_IMAGE_BUILDS == 'true'");
    expect(workflow.jobs.build.permissions).toEqual({ contents: 'read', packages: 'write' });
    expect(workflow.jobs.build.env).toEqual({ APP_IMAGE: 'ghcr.io/coderoadpl/togethercommunity-app-staging', APP_BASE_DOMAIN: 'together.51-91-58-195.sslip.io' });
    expect(buildScript).toContain('--build-arg "APP_COMMIT_SHA=$GITHUB_SHA"');
    expect(buildScript).toContain('--build-arg "APP_BASE_DOMAIN=$APP_BASE_DOMAIN"');
    expect(buildScript).toContain('docker pull "$image"');
    expect(buildScript).toContain('docker image inspect "$image"');
    expect(buildScript).not.toMatch(/kubectl|workflow run|secrets\.|VERCEL|OPERATOR|KUBECONFIG|cosign|flux/iu);
    for (const step of workflow.jobs.build.steps) {
      if (step.uses !== undefined) expect(step.uses).toMatch(/@[a-f0-9]{40}$/u);
      if (step.run !== undefined) expect(spawnSync('bash', ['-n'], { input: step.run, encoding: 'utf8' }).status).toBe(0);
    }
  });

  it.each(['valid', 'wrong revision', 'wrong runtime sha', 'wrong build domain'])('checks %s by inspecting the digest-selected image', (scenario) => {
    const filter = /docker image inspect[^\n]+ '\n(?<filter>[\s\S]+?)\n\s*' >\/dev\/null/u.exec(buildScript)?.groups?.['filter'];
    expect(filter).toBeDefined();
    const sha = 'a'.repeat(40);
    const domain = workflow.jobs.build.env['APP_BASE_DOMAIN'] ?? '';
    const config = { Config: {
      Labels: { 'org.opencontainers.image.revision': scenario === 'wrong revision' ? 'b'.repeat(40) : sha },
      Env: [`APP_COMMIT_SHA=${scenario === 'wrong runtime sha' ? 'b'.repeat(40) : sha}`, `APP_BASE_DOMAIN=${scenario === 'wrong build domain' ? 'wrong.example' : domain}`],
    } };
    const result = spawnSync('jq', ['-e', '--arg', 'sha', sha, '--arg', 'domain', domain, filter ?? 'error("Missing image verifier")'], {
      input: JSON.stringify([config]), encoding: 'utf8',
    });
    expect(result.status).toBe(scenario === 'valid' ? 0 : 1);
  });
});
