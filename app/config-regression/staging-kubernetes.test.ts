import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { parse, parseAllDocuments } from 'yaml';
import { z } from 'zod';

import { envSchema } from '../apps/server/src/env.js';
import type { Tenant } from '../core/domain/index.js';
import type { TenantRepository } from '../core/server/ports.js';
import { tenantDomainRepositoryStub } from '../core/server/testing/tenant-domain-fakes.js';
import { authLinkBaseUrl, resolveTenant } from '../core/server/usecases/resolve-tenant.js';

const repo = join(import.meta.dirname, '../..');
const testRoot = mkdtempSync(join(tmpdir(), 'together-staging-'));
afterAll(() => rmSync(testRoot, { recursive: true, force: true }));
const copyDeploy = (target: string) => cpSync(join(repo, 'deploy'), join(target, 'deploy'), {
  recursive: true,
  filter: (source) => !['.env.site-addresses', '.env.edge-prerequisites'].includes(basename(source)),
});
copyDeploy(testRoot);
const overlay = join(testRoot, 'deploy/k8s/overlays/staging');
const publicOverlay = join(testRoot, 'deploy/k8s/overlays/staging-public');
const baseDomain = 'staging.example.test';
const siteAddresses = `APP_BASE_URL=https://${baseDomain}\nAPP_BASE_DOMAIN=${baseDomain}\nAPP_CUSTOM_DOMAIN_TARGET=${baseDomain}\n`;
writeFileSync(join(overlay, 'app/.env.site-addresses'), siteAddresses);
const EDGE_PREREQUISITES = [
  ['TRAEFIK_IGNORES_CLIENT_FORWARDED_HEADERS', 'traefik-ignores-client-forwarded-headers'],
  ['TRAEFIK_RECEIVES_CLIENT_ADDRESS', 'traefik-receives-client-address'],
  ['HOSTS_RESOLVE_TO_TRAEFIK', 'hosts-resolve-to-traefik'],
  ['APP_PORT_REACHABLE_ONLY_FROM_TRAEFIK', 'app-port-reachable-only-from-traefik'],
  ['CLUSTER_ISSUER_READY', 'cluster-issuer-ready'],
] as const;
const evidence = (keys: readonly string[]) => keys.map((key) => `${key}=verified 2026-12-22T00:00:00Z\n`).join('');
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
writeFileSync(join(publicOverlay, '.env.edge-prerequisites'), evidence(EDGE_PREREQUISITES.map(([key]) => key)));
const published = render(publicOverlay);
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
const imagePin = (file: string) => z.object({
  images: z.array(z.object({ name: z.string(), newName: z.string(), digest: z.string() })).length(1),
}).parse(parse(read(file))).images[0];
const appPin = imagePin('deploy/k8s/overlays/staging/app/kustomization.yaml');
const migratePin = imagePin('deploy/k8s/overlays/staging/migrate/kustomization.yaml');
const image = `${appPin?.newName ?? ''}@${appPin?.digest ?? ''}`;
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

describe('offline staging-1 preparation', () => {
  it('rejects a workload render without the operator address file', () => {
    const missingRoot = join(testRoot, 'missing-input');
    copyDeploy(missingRoot);
    const result = spawnSync('kubectl', ['kustomize', join(missingRoot, 'deploy/k8s/overlays/staging')], { encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('.env.site-addresses');
  });

  it('renders only the together namespace without any public route, secret, or migration in the workload bundle', () => {
    expect([...workloads, ...migration].every((item) => item.metadata.namespace === 'together')).toBe(true);
    expect(workloads.filter((item) => ['Namespace', 'ResourceQuota', 'LimitRange', 'Ingress', 'IngressRoute', 'Gateway', 'HTTPRoute', 'Certificate', 'Issuer', 'Secret', 'ExternalSecret', 'Job'].includes(item.kind))).toEqual([]);
    for (const service of workloads.filter((item) => item.kind === 'Service')) {
      expect(service.spec).toMatchObject({ type: 'ClusterIP' });
    }
    expect(migration.filter((item) => item.kind === 'Job')).toHaveLength(1);
    expect(find('NetworkPolicy', 'staging-default-deny').spec).toEqual({ podSelector: {}, policyTypes: ['Ingress', 'Egress'] });
    expect(workloads.filter((item) => item.kind === 'NetworkPolicy' && !['staging-database-ingress', 'staging-mail-sink-ingress', 'staging-app-ingress'].includes(item.metadata.name))
      .map((item) => item.spec)).not.toEqual(expect.arrayContaining([expect.objectContaining({ ingress: expect.anything() })]));
  });

  it('admits only the ingress controller, and only on the app HTTP port', () => {
    expect(find('NetworkPolicy', 'staging-app-ingress').spec).toEqual({
      podSelector: { matchLabels: { 'app.kubernetes.io/name': 'together-app' } },
      policyTypes: ['Ingress'],
      ingress: [{
        from: [{
          namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' } },
          podSelector: { matchLabels: { 'app.kubernetes.io/name': 'traefik' } },
        }],
        ports: [{ protocol: 'TCP', port: 48730 }],
      }],
    });
    const ports = z.object({ template: z.object({ spec: z.object({ containers: z.array(z.object({
      ports: z.array(z.object({ name: z.string(), containerPort: z.number(), hostPort: z.number().optional() })),
    })) }) }) }).parse(find('Deployment', 'together-app').spec).template.spec.containers[0]?.ports;
    expect(ports).toEqual([{ name: 'http', containerPort: 48730 }, { name: 'internal', containerPort: 48732 }]);
  });

  it('routes staging mail to an in-namespace sink and grants SMTP only to the app', () => {
    const app = { podSelector: { matchLabels: { 'app.kubernetes.io/name': 'together-app' } } };
    const sink = { podSelector: { matchLabels: { 'app.kubernetes.io/name': 'together-staging-mail-sink' } } };
    const smtp = [{ protocol: 'TCP', port: 1025 }];
    expect(find('NetworkPolicy', 'staging-mail-client').spec).toEqual({ ...app, policyTypes: ['Egress'], egress: [{ to: [sink], ports: smtp }] });
    expect(find('NetworkPolicy', 'staging-mail-sink-ingress').spec).toEqual({ ...sink, policyTypes: ['Ingress'], ingress: [{ from: [app], ports: smtp }] });
    expect(workloads.filter((item) => item.kind === 'NetworkPolicy')
      .filter((item) => z.object({ egress: z.unknown().optional() }).parse(item.spec).egress !== undefined)
      .every((item) => !JSON.stringify(item.spec).includes('ipBlock'))).toBe(true);
    expect(find('Service', 'together-staging-mail-sink').spec).toMatchObject({ type: 'ClusterIP', ports: [{ name: 'smtp', port: 1025 }] });
    const mailSink = z.object({ template: z.object({ spec: z.object({
      automountServiceAccountToken: z.literal(false),
      securityContext: z.object({ runAsNonRoot: z.literal(true), runAsUser: z.number(), runAsGroup: z.number() }).passthrough(),
      containers: z.array(z.object({
        image: z.string(),
        env: z.array(z.object({ name: z.string(), value: z.string() })),
        securityContext: z.object({
          allowPrivilegeEscalation: z.literal(false),
          readOnlyRootFilesystem: z.literal(true),
          capabilities: z.object({ drop: z.array(z.string()) }),
        }),
      })).length(1),
    }) }) }).parse(find('Deployment', 'together-staging-mail-sink').spec).template.spec;
    const mailpit = mailSink.containers[0];
    expect(mailSink.securityContext.runAsUser).not.toBe(0);
    expect(mailpit?.image).toMatch(/^docker\.io\/axllent\/mailpit:v1\.34\.0@sha256:[0-9a-f]{64}$/u);
    expect(mailpit?.securityContext.capabilities.drop).toEqual(['ALL']);
    expect(mailpit?.env).toContainEqual({ name: 'MP_UI_BIND_ADDR', value: '127.0.0.1:8025' });
    const config = Object.fromEntries(workloads.filter((item) => item.kind === 'ConfigMap').flatMap((item) => Object.entries(item.data ?? {})));
    expect(config).toMatchObject({ EMAIL_PROVIDER: 'smtp', SMTP_HOST: 'together-staging-mail-sink', SMTP_PORT: '1025' });
  });

  it('keeps scheduled jobs suspended and avoids rolling surge within the small quota', () => {
    const crons = workloads.filter((item) => item.kind === 'CronJob');
    expect(crons.length).toBeGreaterThan(0);
    for (const cron of crons) expect(cron.spec).toMatchObject({ suspend: true });
    expect(find('Deployment', 'together-app').spec).toMatchObject({ replicas: 1, strategy: { type: 'Recreate' } });
    expect(z.object({ strategy: z.object({ rollingUpdate: z.never().optional() }) }).parse(find('Deployment', 'together-app').spec).strategy.rollingUpdate).toBeUndefined();
  });

  it('fits the fleet quota with one migration and reserves headroom for a future solver', () => {
    expect(budget('requests', 'cpu') + 50).toBeLessThanOrEqual(500);
    expect(budget('requests', 'memory') + 64).toBeLessThanOrEqual(512);
    expect(budget('limits', 'cpu') + 100).toBeLessThanOrEqual(1000);
    expect(budget('limits', 'memory') + 128).toBeLessThanOrEqual(1024);
    expect(find('StatefulSet', 'together-staging-postgres').spec).toMatchObject({
      replicas: 1, volumeClaimTemplates: [{ spec: { resources: { requests: { storage: '2Gi' } } } }],
    });
  });

  it('keeps a bounded writable PostgreSQL socket directory where the image entrypoint connects', () => {
    const postgres = z.object({ template: z.object({ spec: z.object({
      securityContext: z.object({ runAsUser: z.number(), runAsGroup: z.number(), fsGroup: z.number() }),
      containers: z.array(z.object({
        name: z.string(),
        args: z.array(z.string()),
        securityContext: z.object({ readOnlyRootFilesystem: z.boolean() }),
        volumeMounts: z.array(z.object({ name: z.string(), mountPath: z.string(), readOnly: z.boolean().default(false) })),
      })),
      volumes: z.array(z.object({ name: z.string(), emptyDir: z.object({ sizeLimit: z.string() }).optional() })),
    }) }) }).parse(find('StatefulSet', 'together-staging-postgres').spec).template.spec;
    const container = postgres.containers.find((item) => item.name === 'postgres');
    expect(postgres.securityContext).toEqual({ runAsUser: 999, runAsGroup: 999, fsGroup: 999 });
    expect(container?.securityContext.readOnlyRootFilesystem).toBe(true);
    expect(container?.args.some((arg) => arg.startsWith('unix_socket_directories='))).toBe(false);
    const socket = container?.volumeMounts.find((mount) => mount.mountPath === '/var/run/postgresql');
    expect(socket).toMatchObject({ readOnly: false });
    expect(postgres.volumes.find((volume) => volume.name === socket?.name)?.emptyDir).toEqual({ sizeLimit: '1Mi' });
  });

  it('pins the app and the migration to the same staging image digest', () => {
    expect(appPin).toEqual(migratePin);
    expect(appPin?.newName).toBe('ghcr.io/coderoadpl/togethercommunity-app-staging');
    expect(appPin?.digest).toMatch(/^sha256:[0-9a-f]{64}$/u);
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
    expect(appContainer?.env).toContainEqual({ name: 'OPERATOR_SECRET', valueFrom: { secretKeyRef: { name: 'together-staging-app-env', key: 'OPERATOR_SECRET' } } });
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
      APP_ENV: 'staging', APP_BASE_DOMAIN: baseDomain,
      APP_BASE_URL: `https://${baseDomain}`, NODE_BACKGROUND_TICKERS_ENABLED: 'false',
      TENANT_CREATION: 'closed', AUTH_TRUSTED_PROXY_HEADER: 'x-forwarded-for',
      DEPLOYMENT_EXPOSURE: 'public', INTERNAL_ROUTES: 'unproxied-only',
    });
    expect(config).not.toHaveProperty('APP_COMMIT_SHA');
  });

  it('renders exactly the three operator address keys with the synthetic domain', () => {
    const config = workloads.find((item) => item.kind === 'ConfigMap' && item.metadata.name.startsWith('together-site-config-'));
    const addresses = Object.fromEntries(Object.entries(config?.data ?? {})
      .filter(([key]) => key.startsWith('APP_BASE_') || key.startsWith('APP_CUSTOM_DOMAIN_')));
    expect(addresses).toEqual({
      APP_BASE_URL: `https://${baseDomain}`,
      APP_BASE_DOMAIN: baseDomain,
      APP_CUSTOM_DOMAIN_TARGET: baseDomain,
    });
  });

  it('does not mistake the exact base host for the seeded tenant or its generated link host', async () => {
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

const recordScript = join(publicOverlay, 'record-edge-prerequisites.sh');
const recordedEvidence = join(publicOverlay, '.env.edge-prerequisites');
const healthyCluster: Record<string, string> = {
  STUB_TRAEFIK_CONFIG: '["--entryPoints.web.address=:8000/tcp","--entryPoints.websecure.address=:8443/tcp","--providers.kubernetesingress"] [{"name":"POD_NAME"}]',
  STUB_TRAEFIK_SERVICE: 'LoadBalancer/Local',
  STUB_TRAEFIK_ADDRESSES: '192.0.2.10',
  STUB_RESOLVED: '192.0.2.10',
  STUB_POLICIES: 'staging-default-deny staging-dns staging-database-client staging-database-ingress staging-mail-client staging-mail-sink-ingress staging-app-ingress',
  STUB_TRAEFIK_PODS: 'pod/traefik-0',
  STUB_PROBE_EXIT: '0',
  STUB_ISSUER: 'True',
};
const stubBin = join(testRoot, 'stub-bin');
mkdirSync(stubBin);
writeFileSync(join(stubBin, 'kubectl'), `#!/usr/bin/env bash
case "$*" in
  *"get deployment traefik"*) printf '%s' "$STUB_TRAEFIK_CONFIG" ;;
  *"get service traefik"*"loadBalancer"*) printf '%s' "$STUB_TRAEFIK_ADDRESSES" ;;
  *"get service traefik"*) printf '%s' "$STUB_TRAEFIK_SERVICE" ;;
  *"get networkpolicy"*) printf '%s' "$STUB_POLICIES" ;;
  *"get pods"*) printf '%s' "$STUB_TRAEFIK_PODS" ;;
  *"get deployment together-app"*) printf 'ghcr.io/example/app@sha256:%064d' 0 ;;
  *" run "*) printf '%s\\n' "$*" >> "$STUB_PROBE_LOG"; exit "$STUB_PROBE_EXIT" ;;
  *"get clusterissuer letsencrypt"*) printf '%s' "$STUB_ISSUER" ;;
  *) printf 'unexpected kubectl %s\\n' "$*" >&2; exit 97 ;;
esac
`, { mode: 0o755 });
writeFileSync(join(stubBin, 'dig'), '#!/usr/bin/env bash\nprintf \'%s\\n\' $STUB_RESOLVED\n', { mode: 0o755 });
const runRecord = (overrides: Record<string, string> = {}) => {
  const probeLog = join(testRoot, `probe-${String(Date.now())}-${Math.random().toString(36).slice(2)}.log`);
  writeFileSync(probeLog, '');
  const result = spawnSync('bash', [recordScript], {
    encoding: 'utf8',
    env: { ...process.env, ...healthyCluster, ...overrides, STUB_PROBE_LOG: probeLog, PATH: `${stubBin}:${process.env['PATH'] ?? ''}` },
  });
  return { ...result, probes: readFileSync(probeLog, 'utf8') };
};

describe('opt-in public staging edge', () => {
  it('publishes nothing from the plain staging overlay', () => {
    expect(workloads.filter((item) => item.kind === 'Ingress')).toEqual([]);
  });

  it('refuses to render the public variant until the edge prerequisites are recorded', () => {
    const missingRoot = join(testRoot, 'missing-edge-evidence');
    copyDeploy(missingRoot);
    writeFileSync(join(missingRoot, 'deploy/k8s/overlays/staging/app/.env.site-addresses'), siteAddresses);
    const target = join(missingRoot, 'deploy/k8s/overlays/staging-public');
    const missingFile = spawnSync('kubectl', ['kustomize', target], { encoding: 'utf8' });
    expect(missingFile.status).not.toBe(0);
    expect(missingFile.stderr).toContain('.env.edge-prerequisites');
    for (const [omitted] of EDGE_PREREQUISITES) {
      writeFileSync(join(target, '.env.edge-prerequisites'), evidence(EDGE_PREREQUISITES.map(([key]) => key).filter((key) => key !== omitted)));
      const incomplete = spawnSync('kubectl', ['kustomize', target], { encoding: 'utf8' });
      expect(incomplete.status, omitted).not.toBe(0);
      expect(incomplete.stderr).toContain(omitted);
    }
  });

  it('adds only the Ingress and its evidence record to the staging overlay', () => {
    const key = (item: z.infer<typeof manifestSchema>) => `${item.kind}/${item.metadata.name}`;
    const added = published.filter((item) => !workloads.some((base) => key(base) === key(item))).map(key);
    expect(added.sort()).toEqual(['ConfigMap/together-edge-prerequisites', 'Ingress/together-app']);
    expect(published.every((item) => item.metadata.namespace === 'together')).toBe(true);
  });

  it('publishes only the app HTTP port on the three exact hosts under one certificate, carrying the recorded prerequisites', () => {
    const hosts = [baseDomain, `acme.${baseDomain}`, `start.${baseDomain}`];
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
    }).parse(published.find((item) => item.kind === 'Ingress'));
    expect(ingress.metadata.annotations).toEqual({
      'cert-manager.io/cluster-issuer': 'letsencrypt',
      ...Object.fromEntries(EDGE_PREREQUISITES.map(([, annotation]) => [`togethercommunity.app/${annotation}`, 'verified 2026-12-22T00:00:00Z'])),
    });
    expect(ingress.spec.ingressClassName).toBe('traefik');
    expect(ingress.spec.tls).toEqual([{ hosts, secretName: 'together-app-tls' }]);
    expect(ingress.spec.rules.map((rule) => rule.host)).toEqual(hosts);
    for (const rule of ingress.spec.rules) {
      expect(rule.http.paths).toEqual([{ path: '/', pathType: 'Prefix', backend: { service: { name: 'together-app', port: { name: 'http' } } } }]);
    }
    expect(find('Service', 'together-app').spec).toMatchObject({ ports: [{ name: 'http', port: 48730, targetPort: 'http' }] });
  });

  it('records every prerequisite only when each check passes on the cluster', () => {
    rmSync(recordedEvidence, { force: true });
    const result = runRecord();
    expect(result.status, result.stderr).toBe(0);
    const recorded = readFileSync(recordedEvidence, 'utf8');
    for (const [key] of EDGE_PREREQUISITES) expect(recorded).toMatch(new RegExp(`^${key}=verified \\d{4}-\\d{2}-\\d{2}T`, 'mu'));
    expect(result.probes).toContain('-n default run');
  });

  it.each([
    ['traefik trusts forwarded headers', { STUB_TRAEFIK_CONFIG: '["--entryPoints.websecure.forwardedHeaders.trustedIPs=0.0.0.0/0"]' }, 'forwarded headers'],
    ['traefik accepts the PROXY protocol', { STUB_TRAEFIK_CONFIG: '["--entryPoints.websecure.proxyProtocol.insecure"]' }, 'forwarded headers'],
    ['traefik reads a configuration file', { STUB_TRAEFIK_CONFIG: '["--configFile=/config/traefik.yaml"]' }, 'configuration file'],
    ['traefik sees node addresses', { STUB_TRAEFIK_SERVICE: 'LoadBalancer/Cluster' }, 'LoadBalancer/Local'],
    ['a host resolves elsewhere', { STUB_RESOLVED: '192.0.2.10 198.51.100.4' }, 'not a traefik load-balancer address'],
    ['a host does not resolve', { STUB_RESOLVED: '' }, 'does not resolve'],
    ['a foreign policy admits more clients', { STUB_POLICIES: `${healthyCluster['STUB_POLICIES'] ?? ''} allow-same-namespace` }, 'allow-same-namespace'],
    ['the app ingress policy is not applied', { STUB_POLICIES: 'staging-default-deny staging-dns' }, 'staging-app-ingress'],
    ['no traefik pod carries the admitted label', { STUB_TRAEFIK_PODS: '' }, 'admit nobody'],
    ['another namespace reaches the app port', { STUB_PROBE_EXIT: '1' }, 'reached the app port'],
    ['the issuer is not ready', { STUB_ISSUER: 'False' }, 'not Ready'],
  ])('records nothing when %s', (_case, overrides, message) => {
    writeFileSync(recordedEvidence, evidence(EDGE_PREREQUISITES.map(([key]) => key)));
    const result = runRecord(overrides);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(message);
    expect(existsSync(recordedEvidence)).toBe(false);
  });
});

describe('staging image build boundary', () => {
  it('builds only after staging opt-in, with no cluster, protection, operator or deployment credentials', () => {
    expect(workflow.on).toEqual({ push: { branches: ['staging'] }, workflow_dispatch: null });
    expect(workflow.permissions).toEqual({});
    expect(workflow.jobs.build.if).toBe("github.repository == 'coderoadpl/togethercommunity-app' && github.ref == 'refs/heads/staging' && vars.STAGING_IMAGE_BUILDS == 'true'");
    expect(workflow.jobs.build.permissions).toEqual({ contents: 'read', packages: 'write' });
    expect(workflow.jobs.build.env).toEqual({ APP_IMAGE: 'ghcr.io/coderoadpl/togethercommunity-app-staging', APP_BASE_DOMAIN: '${{ vars.STAGING_APP_BASE_DOMAIN }}' });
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

  it('rejects an empty build domain before invoking Docker', () => {
    const result = spawnSync('bash', ['-c', `docker() { printf 'unexpected-docker-call' >&2; return 99; }\n${buildScript}`], {
      env: { ...process.env, APP_BASE_DOMAIN: '', GHCR_TOKEN: 'synthetic-test-token' }, encoding: 'utf8',
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('STAGING_APP_BASE_DOMAIN is required');
    expect(result.stderr).not.toContain('unexpected-docker-call');
  });

  it.each([
    ['whitespace-only', '   '],
    ['trailing space', `${baseDomain} `],
    ['embedded line feed', `staging.\nexample.test`],
    ['scheme prefix', `https://${baseDomain}`],
    ['trailing slash', `${baseDomain}/`],
    ['uppercase label', 'Staging.example.test'],
  ])('rejects a %s build domain before invoking Docker', (_scenario, domain) => {
    const result = spawnSync('bash', ['-c', `docker() { printf 'unexpected-docker-call' >&2; return 99; }\n${buildScript}`], {
      env: { ...process.env, APP_BASE_DOMAIN: domain, GHCR_TOKEN: 'synthetic-test-token' }, encoding: 'utf8',
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('STAGING_APP_BASE_DOMAIN must be a plain lowercase DNS name with at least two labels');
    expect(result.stderr).not.toContain('unexpected-docker-call');
  });

  it.each(['valid', 'wrong revision', 'wrong runtime sha', 'wrong build domain'])('checks %s by inspecting the digest-selected image', (scenario) => {
    const filter = /docker image inspect[^\n]+ '\n(?<filter>[\s\S]+?)\n\s*' >\/dev\/null/u.exec(buildScript)?.groups?.['filter'];
    expect(filter).toBeDefined();
    const sha = 'a'.repeat(40);
    const domain = baseDomain;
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
