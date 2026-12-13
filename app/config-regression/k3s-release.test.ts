import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse, parseAllDocuments } from 'yaml';
import { z } from 'zod';

import { DOMAIN_ROUTING_CHECK_PATH } from '../core/domain/domain-routing-challenge.js';
import { generateCaddyRoutes } from '../scripts/generate-caddy-routes.js';

const app = join(import.meta.dirname, '..');
const repo = join(app, '..');
const deploy = join(repo, 'deploy');
const appDigest = `sha256:${'a'.repeat(64)}`;
const edgeDigest = `sha256:${'b'.repeat(64)}`;
const commit = 'c'.repeat(40);
const sequence = '42';
const releaseConfig = [{ kind: 'ConfigMap', name: 'together-release' }];
const overlayRoot = 'k8s/overlays/prod';
const domainRuntime = `${overlayRoot}/domain-check-runtime`;

const fluxSchema = z.object({
  metadata: z.object({ name: z.string() }),
  spec: z.object({
    path: z.string(),
    sourceRef: z.object({ kind: z.literal('OCIRepository'), name: z.literal('together-release') }).strict(),
    suspend: z.boolean().optional(),
    images: z.never().optional(),
    postBuild: z.object({
      substituteFrom: z.array(z.object({ kind: z.string(), name: z.string() })),
      substitute: z.record(z.string()).optional(),
    }).strict().optional(),
  }),
});

const imageSchema = z.object({ images: z.array(z.object({ digest: z.string() })) });
const resourcesSchema = z.object({ resources: z.array(z.string()) });
const patchesSchema = z.object({
  patches: z.array(z.object({ target: z.record(z.string()).optional(), patch: z.string() })),
});
const patchOperationsSchema = z.array(z.object({ op: z.string(), path: z.string(), value: z.unknown() }));
const resourceMetadataSchema = z.object({
  kind: z.string(),
  metadata: z.object({ name: z.string(), namespace: z.string().optional(), annotations: z.record(z.string()).optional() }),
  spec: z.unknown(),
});
const pruneAnnotation = 'kustomize.toolkit.fluxcd.io/prune';

const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8');
const manifest = (root: string, file: string): unknown => parse(read(root, file));
const kustomization = (root: string, dir: string): unknown => manifest(root, `${dir}/kustomization.yaml`);
const documents = (path: string) => parseAllDocuments(readFileSync(path, 'utf8'))
  .map((document) => resourceMetadataSchema.parse(document.toJSON()));
const resources = (directory: string): z.output<typeof resourceMetadataSchema>[] =>
  resourcesSchema.parse(kustomization(directory, '.')).resources.flatMap((entry) => {
    const path = join(directory, entry);
    return statSync(path).isDirectory() ? resources(path) : documents(path);
  });

const domainRuntimeResources = (root: string) => resources(join(root, domainRuntime));

const workflowTriggersSchema = z.object({
  on: z.union([z.string().transform((name) => [name]), z.array(z.string()), z.record(z.unknown()).transform(Object.keys)]),
});

const releaseWorkflowSchema = z.object({
  jobs: z.object({ publish: z.object({
    steps: z.array(z.object({
      uses: z.string().optional(),
      with: z.record(z.unknown()).optional(),
      id: z.string().optional(),
      name: z.string().optional(),
      env: z.record(z.string()).optional(),
      run: z.string().optional(),
    })),
  }) }),
});

const buildRelease = (output: string, mode: string) => execFileSync(process.execPath, [
  join(deploy, 'build-release.mjs'), output, appDigest, edgeDigest, commit, sequence, mode,
]);

describe('K3s release workflows', () => {
  it.each(['release-production.yml', 'rollback-production.yml'])('only permits manual dispatch of %s', (file) => {
    const source = read(repo, `.github/workflows/${file}`);
    expect(workflowTriggersSchema.parse(parse(source)).on, `${file} workflow triggers`).toEqual(['workflow_dispatch']);
  });

  it('passes a version derived from full Git history to the production app build', () => {
    const { jobs: { publish: { steps } } } = releaseWorkflowSchema.parse(manifest(repo, '.github/workflows/release-production.yml'));
    const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with).toMatchObject({ 'fetch-depth': 0, 'persist-credentials': false });

    const derive = steps.find((step) => step.id === 'version');
    const publish = steps.find((step) => step.name === 'Publish and sign by digest');
    expect(derive?.run).toContain('node app/scripts/derive-version.ts --json');
    expect(derive?.run).toContain('>> "$GITHUB_OUTPUT"');
    expect(publish?.env?.['APP_VERSION']).toBe('${{ steps.version.outputs.version }}');
    expect(publish?.run).toContain('--build-arg "APP_VERSION=$APP_VERSION"');
    expect(publish?.run).not.toContain('app/package.json');
  });
});

describe('K3s release artifacts', () => {
  it('strips file capabilities from the edge Caddy binary for drop-ALL containers', () => {
    const lines = read(deploy, 'edge.Dockerfile').trim().split('\n');
    expect(lines.at(-1)).toBe('RUN setcap -r /usr/bin/caddy');
  });

  it('packages only the backup runtime in the unprivileged final stage', () => {
    const source = read(deploy, 'backup.Dockerfile');
    const stages = source.split(/^FROM /mu).slice(1);
    expect(stages.slice(0, -1)).toHaveLength(3);
    for (const stage of stages.slice(0, -1)) {
      expect(stage.split('\n')[0]).toMatch(/@sha256:[a-f0-9]{64} AS /u);
    }
    const runtime = stages.at(-1);
    expect(runtime).toMatch(/^scratch\n/u);
    expect(runtime).toContain('ENV HOME=/work TMPDIR=/work ');
    expect(stages[0]).toContain('RUN test -s /etc/ssl/certs/ca-certificates.crt');
    expect(stages[0]).toMatch(/RUN test -s \/usr\/share\/doc\/ca-certificates\/copyright &&[^\n]*\n[^\n]*> \/build\/ca-certificates\.tsv/u);
    expect(runtime).toContain('COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt');
    expect(stages[2]).not.toContain('ca-certificates.crt');
    expect(stages[2]).toContain('for binary in node pg_dump psql; do ldd "/runtime/usr/local/bin/$binary"; done');
    expect(runtime).toContain('USER 65532:65532');
    expect(runtime).toContain('ENTRYPOINT ["/usr/local/bin/node", "/opt/backup/runner.cjs"]');
    expect(runtime).not.toMatch(/^RUN |node_modules/mu);
  });

  it('requires owners and copyright notices for the copied system libraries and client tools', () => {
    const source = read(deploy, 'backup.Dockerfile');
    const runtimeFiles = source.split(/^FROM /mu).find((stage) => stage.includes(' AS runtime-files\n'));
    const notices = runtimeFiles?.split(/^RUN /mu).find((step) => step.includes('/runtime/usr/share/licenses/PACKAGES.tsv'));
    expect(notices).toContain('export LC_ALL=C');
    expect(notices).toContain('cat /tmp/backup-library-paths');
    expect(notices).toContain('/usr/lib/postgresql/17/bin/psql /usr/lib/postgresql/17/bin/pg_dump');
    expect(notices).toContain('resolved=$(readlink -f -- "$1") || return 1');
    expect(notices).toContain('for path in "$resolved" "$alternate"');
    expect(notices).toContain('dpkg-query -S -- "$1" 2>/dev/null || return 1');
    expect(notices).toMatch(/owners=\$\([^\n]*awk[^\n]*\) \|\| return 1/u);
    expect(notices).toMatch(/if ! owners=\$\(package_owners "\$path"\); then[^\n]*\n[^\n]*exit 1/u);
    expect(notices).toMatch(/if \[ ! -s "\$copyright" \]; then[^\n]*\n[^\n]*exit 1/u);
    expect(notices).toContain('cp -L -- "$copyright" "/runtime/usr/share/licenses/$name"');
    expect(notices).toContain("dpkg-query -W -f='${Package}\\t${Version}\\t${source:Package}\\t${source:Version}\\n'");
    expect(notices).toContain('sort -u /tmp/backup-package-rows /tmp/backup-ca-certificates.tsv > /runtime/usr/share/licenses/PACKAGES.tsv');
  });

  it('ships the Debian package manifest, source directions, and earlier license notices in the backup image', () => {
    const finalStage = read(deploy, 'backup.Dockerfile').split('FROM scratch\n')[1];
    expect(finalStage).toContain('COPY --from=runtime-files /runtime/ /');
    expect(finalStage).toContain('COPY --chmod=0444 backup-image-NOTICE.txt /usr/share/licenses/NOTICE');
    expect(finalStage).toContain('COPY --from=runtime-files /usr/share/doc/postgresql-client-17/copyright /usr/share/licenses/postgresql');
    expect(finalStage).toContain('COPY --from=node /usr/local/LICENSE /usr/share/licenses/node');
    expect(finalStage).toContain('COPY --from=builder /build/age/LICENSE /usr/share/licenses/age');
    expect(finalStage).toContain('COPY --from=builder /usr/share/doc/ca-certificates/copyright /usr/share/licenses/ca-certificates');
    expect(finalStage).toContain('COPY --from=builder --chmod=0444 /build/dist/backup/THIRD-PARTY-NOTICES.txt /usr/share/licenses/runner/THIRD-PARTY-NOTICES.txt');
    const notice = read(app, 'backup-image-NOTICE.txt');
    expect(notice).toContain('/usr/share/licenses/runner/THIRD-PARTY-NOTICES.txt');
    expect(notice).toContain('/usr/share/licenses/PACKAGES.tsv');
    expect(notice).toContain('https://snapshot.debian.org/');
    expect(notice).toContain('GNU Readline (GPL-3.0-or-later)');
  });

  it('ships the Caddy routes generated from the Vercel deployment rules', () => {
    const directory = 'k8s/base/edge/caddy';
    const vercel: unknown = JSON.parse(read(app, 'vercel.json'));
    expect(read(deploy, `${directory}/together.caddy`)).toMatch(/^\s*import vercel-routes\.caddy$/mu);
    expect(read(deploy, `${directory}/vercel-routes.caddy`), 'Run pnpm run caddy-routes:generate from app/').toBe(generateCaddyRoutes(vercel));
  });

  it('uses the redacted stdout access logger in each production edge site', () => {
    const shared = read(deploy, 'k8s/base/edge/caddy/together.caddy');
    const log = /^\(together_request_log\) \{\n(?<body>[\s\S]*?)^\}/mu.exec(shared)?.groups?.['body'];
    expect(log).toMatch(/output stdout\s+format filter \{\s+wrap json/u);
    expect(log).toMatch(/fields \{\s+request delete\s+resp_headers delete\s+user_id delete\s+\}/u);
    for (const [mode, count] of [['edge', 2], ['edge-wildcard', 3]] as const) {
      const caddyfile = read(deploy, `${overlayRoot}/${mode}/Caddyfile`);
      expect(caddyfile.match(/^\s*import together_request_log$/gmu)).toHaveLength(count);
    }
  });

  it.each(['edge', 'edge-wildcard'])('redacts requests from the default %s logger, including HTTP errors', (mode) => {
    const caddyfile = read(deploy, `${overlayRoot}/${mode}/Caddyfile`);
    const options = /^\{\n(?<body>[\s\S]*?)^\}/mu.exec(caddyfile)?.groups?.['body'];
    expect(options).toMatch(/log default \{\s+format filter \{\s+wrap json\s+fields \{\s+request delete\s+\}\s+\}\s+\}/u);
  });

  it.each(['edge', 'edge-wildcard'])('only proxies the exact domain check over public HTTP in %s', (mode) => {
    const caddyfile = read(deploy, `${overlayRoot}/${mode}/Caddyfile`);
    expect(caddyfile).toMatch(/^\s*ask \{\$TOGETHER_ASK_URL\}$/mu);
    expect(caddyfile).toMatch(/^\s*strict_sni_host on$/mu);
    const http = /^http:\/\/ \{\n(?<body>[\s\S]*?)^\}/mu.exec(caddyfile)?.groups?.['body'];
    expect(http).toBe([
      '\timport together_request_log',
      `\t@domainCheck expression \`{http.request.uri}.matches(r'^${DOMAIN_ROUTING_CHECK_PATH.replaceAll('.', '[.]')}([?].*)?$')\``,
      '\t@nonAcme not path /.well-known/acme-challenge/*',
      '\troute {',
      '\t\thandle @domainCheck {',
      '\t\t\treverse_proxy {$TOGETHER_APP_UPSTREAM} {',
      '\t\t\t\timport together_upstream',
      '\t\t\t}',
      '\t\t}',
      '\t\thandle @nonAcme {',
      '\t\t\tredir https://{host}{uri} permanent',
      '\t\t}',
      '\t}',
      '',
    ].join('\n'));
  });

  it('keeps network policy resources in platform and closes database and application egress', () => {
    for (const overlay of ['migrate', 'app', 'edge', 'edge-wildcard']) {
      expect(resources(join(deploy, overlayRoot, overlay)).map(({ kind }) => kind), overlay).not.toContain('NetworkPolicy');
    }
    const platform = resources(join(deploy, overlayRoot, 'platform'));
    const policies = platform.filter(({ kind }) => kind === 'NetworkPolicy');
    expect(policies.map(({ metadata }) => `${metadata.namespace}/${metadata.name}`).sort()).toEqual([
      'together-edge/allow-dns', 'together-edge/caddy-egress', 'together-edge/caddy-ingress', 'together-edge/default-deny',
      'together-migration/allow-dns', 'together-migration/database-egress', 'together-migration/default-deny',
      'together/allow-dns', 'together/database-egress', 'together/default-deny',
      'together/together-app-egress', 'together/together-app-ingress', 'together/together-cron-egress',
    ].sort());
    expect(platform.filter(({ kind }) => kind === 'Namespace').map(({ metadata }) => metadata.name).sort())
      .toEqual(['together', 'together-edge', 'together-migration', 'together-secret-operator']);
    expect(policies.find(({ metadata }) => metadata.namespace === 'together-migration' && metadata.name === 'database-egress')?.spec)
      .toEqual({ podSelector: { matchLabels: { 'togethercommunity.app/database-client': 'true' } }, policyTypes: ['Egress'], egress: [] });
    const { patches } = patchesSchema.parse(kustomization(deploy, `${overlayRoot}/platform`));
    expect(patches.filter(({ target }) => target?.kind === 'NetworkPolicy').map(({ target, patch }) => ({ target, operations: parse(patch) })))
      .toEqual([{
        target: { kind: 'NetworkPolicy', name: 'database-egress|together-app-egress', namespace: 'together' },
        operations: [{ op: 'replace', path: '/spec/egress', value: [] }],
      }]);
    for (const [base, policy] of [['together', 'together-app-ingress'], ['edge', 'caddy-ingress']] as const) {
      expect(resources(join(deploy, 'k8s/base', base)).some(({ kind, metadata }) => kind === 'NetworkPolicy' && metadata.name === policy)).toBe(true);
    }
  });

  it('isolates migration and secret-store credentials from application pods', () => {
    expect(kustomization(deploy, `${overlayRoot}/migrate`)).toMatchObject({ namespace: 'together-migration' });
    const production = resources(join(deploy, overlayRoot, 'secrets'));
    expect(production.filter(({ kind }) => kind === 'ClusterSecretStore')).toMatchObject([{
      metadata: { name: 'onepassword' },
      spec: {
        conditions: [{ namespaces: ['together', 'together-migration'] }],
        provider: { onepasswordSDK: { vault: '${ONEPASSWORD_CLUSTER_VAULT_ID}', auth: {
          serviceAccountSecretRef: { name: 'onepassword-service-account', namespace: 'together-secret-operator', key: 'token' },
        } } },
      },
    }]);
    const secretSpec = z.object({
      target: z.object({ name: z.string() }),
      secretStoreRef: z.object({ kind: z.literal('ClusterSecretStore'), name: z.string() }),
    });
    const secrets = production.filter(({ kind }) => kind === 'ExternalSecret');
    expect(secrets.map(({ metadata }) => [metadata.name, metadata.namespace])).toEqual([
      ['together-app-env', 'together'], ['together-migrate-env', 'together-migration'], ['together-cron', 'together'],
    ]);
    for (const { metadata, spec } of secrets) {
      expect(metadata.annotations?.['togethercommunity.app/secrets-generation']).toBe('${SECRETS_GENERATION}');
      expect(secretSpec.parse(spec)).toEqual({ target: { name: metadata.name }, secretStoreRef: { kind: 'ClusterSecretStore', name: 'onepassword' } });
    }
    const wildcard = resources(join(deploy, overlayRoot, 'edge-wildcard'));
    expect(wildcard.filter(({ kind }) => kind === 'ClusterSecretStore')).toMatchObject([{
      metadata: { name: 'together-edge-onepassword' },
      spec: {
        conditions: [{ namespaces: ['together-edge'] }],
        provider: { onepasswordSDK: { vault: 'together--prod-edge', auth: {
          serviceAccountSecretRef: { name: 'together-edge-onepassword', namespace: 'together-secret-operator', key: 'token' },
        } } },
      },
    }]);
    expect(wildcard.filter(({ kind }) => kind === 'ExternalSecret').map(({ metadata, spec }) => [metadata.namespace, secretSpec.parse(spec)]))
      .toEqual([['together-edge', { target: { name: 'together-edge-desec' }, secretStoreRef: { kind: 'ClusterSecretStore', name: 'together-edge-onepassword' } }]]);
  });

  it('limits optional domain-check egress to web pods and public IPv4 HTTP and DNS', () => {
    const optional = domainRuntimeResources(deploy);
    expect(optional.map(({ kind, metadata }) => [kind, metadata.namespace, metadata.name])).toEqual([
      ['ExternalSecret', 'together', 'together-domain-check-env'],
      ['NetworkPolicy', 'together', 'together-domain-check-egress'],
    ]);
    const secret = optional.find(({ kind }) => kind === 'ExternalSecret');
    expect(secret?.metadata.annotations?.['togethercommunity.app/secrets-generation']).toBe('${SECRETS_GENERATION}');
    expect(secret?.spec).toEqual({
      refreshInterval: '1h',
      secretStoreRef: { kind: 'ClusterSecretStore', name: 'onepassword' },
      target: { name: 'together-domain-check-env', creationPolicy: 'Owner', deletionPolicy: 'Retain' },
      data: [{ secretKey: 'DOMAIN_CHECK_SECRET', remoteRef: { key: 'together-app-env/DOMAIN_CHECK_SECRET' } }],
    });
    expect(optional.find(({ kind }) => kind === 'NetworkPolicy')?.spec).toEqual({
      podSelector: { matchLabels: { 'app.kubernetes.io/name': 'together-app' } },
      policyTypes: ['Egress'],
      egress: [{
        to: [{ ipBlock: { cidr: '0.0.0.0/0', except: [
          '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
          '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
          '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
        ] } }],
        ports: [{ protocol: 'TCP', port: 80 }, { protocol: 'UDP', port: 53 }, { protocol: 'TCP', port: 53 }],
      }],
    });
  });

  it.each(['default', 'wildcard'])('packages %s release inputs for Flux', (mode) => {
    const temp = mkdtempSync(join(tmpdir(), 'together-release-'));
    try {
      const output = join(temp, 'release');
      buildRelease(output, mode);
      expect(JSON.parse(read(output, 'release.json'))).toEqual({ commit, sequence, appDigest, edgeDigest, edgeMode: mode });

      const flux = parseAllDocuments(read(output, 'flux/kustomizations.yaml'))
        .map((document) => fluxSchema.parse(document.toJSON()));
      const edgeOverlay = mode === 'wildcard' ? 'edge-wildcard' : 'edge';
      const sourceRef = { kind: 'OCIRepository', name: 'together-release' };
      const workload = { sourceRef, suspend: true };
      const postBuild = { substituteFrom: releaseConfig };
      expect(flux.map(({ metadata: { name }, spec }) => [name, spec])).toEqual([
        ['together-platform', { path: `./${overlayRoot}/platform`, sourceRef }],
        ['together-secrets', { path: `./${overlayRoot}/secrets`, ...workload, postBuild: {
          ...postBuild, substitute: { SECRETS_GENERATION: 'generation-${SECRETS_GENERATION:=0}' },
        } }],
        ['together-migrate', { path: `./${overlayRoot}/migrate`, ...workload }],
        ['together-app', { path: `./${overlayRoot}/app`, ...workload, postBuild: {
          ...postBuild, substitute: { APP_ROLLOUT_GENERATION: 'generation-${APP_ROLLOUT_GENERATION:=0}' },
        } }],
        ['together-edge', { path: `./${overlayRoot}/${edgeOverlay}`, ...workload, postBuild }],
      ]);
      expect(resourcesSchema.parse(kustomization(output, overlayRoot)).resources)
        .toEqual(['platform', 'secrets', 'migrate', 'app', edgeOverlay]);
      expect(domainRuntimeResources(output)).toEqual(domainRuntimeResources(deploy));
      for (const [overlay, digest] of [['app', appDigest], ['migrate', appDigest], ['edge', edgeDigest], ['edge-wildcard', edgeDigest]]) {
        expect(imageSchema.parse(parse(read(output, `${overlayRoot}/${overlay}/kustomization.yaml`))).images)
          .toEqual([{ digest }]);
      }

      const { configMapGenerator } = z.object({
        configMapGenerator: z.array(z.object({ name: z.string(), literals: z.array(z.string()) })),
      }).parse(parse(read(output, 'k8s/base/together/app/kustomization.yaml')));
      expect(configMapGenerator.find(({ name }) => name === 'together-app-config')?.literals)
        .toContain('NODE_BACKGROUND_TICKERS_ENABLED=false');

      const { components, patches } = patchesSchema.extend({ components: z.array(z.string()) })
        .parse(kustomization(output, `${overlayRoot}/app`));
      expect(components).toEqual(['../../../components/suspend-app-crons']);
      expect(patches.filter(({ target }) => target?.kind === 'CronJob')).toEqual([]);
      expect(patches.map(({ patch }) => parse(patch))).toContainEqual(expect.objectContaining({
        kind: 'Deployment',
        spec: expect.objectContaining({ template: expect.objectContaining({
          metadata: { annotations: { 'togethercommunity.app/rollout-generation': '${APP_ROLLOUT_GENERATION}' } },
        }) }),
      }));
      const hold = patchesSchema.extend({ kind: z.literal('Component') })
        .parse(kustomization(output, `${overlayRoot}/app/${components[0] ?? ''}`));
      expect(hold.patches.map(({ target, patch }) => ({ target, operations: patchOperationsSchema.parse(parse(patch)) })))
        .toEqual([{
          target: { group: 'batch', version: 'v1', kind: 'CronJob', namespace: 'together' },
          operations: [{ op: 'replace', path: '/spec/suspend', value: true }],
        }]);
      const platform = resources(join(output, overlayRoot, 'platform'));
      for (const name of ['together', 'together-edge', 'together-migration', 'together-secret-operator']) {
        const namespace = platform.find(({ kind, metadata }) => kind === 'Namespace' && metadata.name === name);
        expect(namespace?.metadata.annotations?.[pruneAnnotation], name).toBe('disabled');
      }
      const pvcPath = 'k8s/base/edge/caddy/persistent-volume-claim.yaml';
      const pvc = resourceMetadataSchema.parse(manifest(output, pvcPath));
      expect(pvc.metadata.annotations?.[pruneAnnotation], pvcPath).toBe('disabled');
      for (const namespace of ['together', 'together-edge', 'together-migration']) {
        const defaultDeny = platform.find(({ kind, metadata }) =>
          kind === 'NetworkPolicy' && metadata.namespace === namespace && metadata.name === 'default-deny');
        expect(defaultDeny?.metadata.annotations?.[pruneAnnotation], namespace).toBe('disabled');
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
