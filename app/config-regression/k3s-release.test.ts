import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse, parseAllDocuments } from 'yaml';
import { z } from 'zod';

import { DOMAIN_ROUTING_CHECK_PATH } from '../core/domain/domain-routing-challenge.js';
import { generateCaddyRoutes } from '../scripts/generate-caddy-routes.js';
import { verifyRelease } from '../scripts/verify-release-checks.js';
import { migrationManifest } from '../../deploy/build-release.mjs';

const app = join(import.meta.dirname, '..');

function runLibraryGuard(owners: Record<string, string>, options: { allowlist?: string; copyright?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'backup-library-guard-'));
  try {
    const runtime = join(root, 'runtime');
    const bin = join(root, 'bin');
    const share = join(root, 'share');
    mkdirSync(join(runtime, 'usr/lib'), { recursive: true });
    mkdirSync(bin);
    mkdirSync(join(share, 'common-licenses'), { recursive: true });
    writeFileSync(join(share, 'common-licenses/BSD'), 'Standard license text\n');
    for (const [name, text] of [['base-files', 'Base copyright'], ['libapproved', options.copyright ?? 'Library copyright']] as const) {
      mkdirSync(join(share, 'doc', name), { recursive: true });
      writeFileSync(join(share, 'doc', name, 'copyright'), text);
    }
    const libraries = ['/usr/lib/libexample.so.1', '/usr/lib/libextra.so'];
    for (const library of libraries) writeFileSync(join(runtime, library), 'Synthetic shared object');
    writeFileSync(join(root, 'backup-library-paths'), `${libraries[0] ?? ''}\n`);
    writeFileSync(join(root, 'backup-ca-certificates.tsv'), 'ca-certificates\t20260101+synthetic1\tca-certificates\t20260101+synthetic1\n');
    writeFileSync(join(root, 'allowlist.tsv'), options.allowlist ?? 'libapproved\tpermissive\n');
    writeFileSync(join(root, 'owners.tsv'), Object.entries({
      '/usr/lib/postgresql/17/bin/psql': 'base-files',
      '/usr/lib/postgresql/17/bin/pg_dump': 'base-files',
      '/usr/share/common-licenses': 'base-files',
      ...owners,
    }).map(([path, owner]) => `${path}\t${owner}`).join('\n'));
    writeFileSync(join(bin, 'dpkg-query'), [
      '#!/bin/sh', 'set -eu', '[ "$LC_ALL" = C ]',
      'if [ "$1" = -S ]; then',
      String.raw`  awk -F '\t' -v path="$3" '$1 == path { print $2 ": " path; found = 1 } END { exit !found }' "$OWNER_MAP"`,
      'else', String.raw`  printf '%s\t1\t%s\t1\n' "$3" "$3"`, 'fi', '',
    ].join('\n'));
    writeFileSync(join(bin, 'readlink'), '#!/bin/sh\nset -eu\nprintf \'%s\\n\' "$3"\n');
    for (const binary of ['dpkg-query', 'readlink']) chmodSync(join(bin, binary), 0o755);
    const result = spawnSync('sh', [join(app, 'scripts/backup/library-guard.sh'), runtime, join(root, 'allowlist.tsv'), root, share], {
      env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}`, OWNER_MAP: join(root, 'owners.tsv'), LC_ALL: 'POSIX' },
      encoding: 'utf8',
    });
    const inventory = join(runtime, 'usr/share/licenses/PACKAGES.tsv');
    const commonLicense = join(runtime, 'usr/share/common-licenses/BSD');
    const baseCopyright = join(runtime, 'usr/share/licenses/base-files');
    return {
      ...result,
      inventory: existsSync(inventory) ? readFileSync(inventory, 'utf8') : undefined,
      commonLicense: existsSync(commonLicense) ? readFileSync(commonLicense, 'utf8') : undefined,
      baseCopyright: existsSync(baseCopyright) ? readFileSync(baseCopyright, 'utf8') : undefined,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const repo = join(app, '..');
const deploy = join(repo, 'deploy');
const appDigest = `sha256:${'a'.repeat(64)}`;
const edgeDigest = `sha256:${'b'.repeat(64)}`;
const backupDigest = `sha256:${'d'.repeat(64)}`;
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

const workflowJobSchema = z.object({
  steps: z.array(z.object({
    uses: z.string().optional(),
    with: z.record(z.unknown()).optional(),
    id: z.string().optional(),
    name: z.string().optional(),
    env: z.record(z.string()).optional(),
    run: z.string().optional(),
  })),
});

const ciWorkflowSchema = z.object({ jobs: z.object({ check: workflowJobSchema }) });

const releaseWorkflowSchema = z.object({
  on: z.object({ workflow_dispatch: z.object({ inputs: z.object({ edge_mode: z.object({
    description: z.string(),
    default: z.string(),
    type: z.string(),
    options: z.array(z.string()),
  }) }) }) }),
  jobs: z.object({ publish: workflowJobSchema }),
});

const rollbackWorkflowSchema = z.object({
  name: z.string(),
  jobs: z.object({ 'verify-rollback': workflowJobSchema }),
});

const buildRelease = (output: string, mode: string) => execFileSync(process.execPath, [
  join(deploy, 'build-release.mjs'), output, appDigest, edgeDigest, commit, sequence, mode, backupDigest,
]);

const caddyAdaptRun = () => {
  const { jobs: { check: { steps } } } = ciWorkflowSchema.parse(manifest(repo, '.github/workflows/ci.yml'));
  return steps.find((step) => step.name === 'Adapt the default Kubernetes Caddy configuration')?.run ?? '';
};

const mountedConfigMapName = 'edge-settings-292m9fb48b';
const caddyDeployment = {
  kind: 'Deployment',
  metadata: { name: 'caddy', namespace: 'together-edge' },
  spec: { template: { spec: {
    containers: [{ name: 'caddy', volumeMounts: [{ name: 'caddyfile', mountPath: '/etc/caddy' }] }],
    volumes: [{ name: 'caddyfile', configMap: { name: mountedConfigMapName } }],
  } } },
};
const caddyConfigMap = (name: string, namespace: string, content: string) => ({
  kind: 'ConfigMap',
  metadata: { name, namespace },
  data: { Caddyfile: `import ${content}.caddy`, [`${content}.caddy`]: ':8080' },
});
const decoyConfigMaps = [
  caddyConfigMap('caddy-config-k46ccm6428', 'together-edge', 'unreferenced'),
  caddyConfigMap(mountedConfigMapName, 'other-namespace', 'foreign'),
];

const runCaddyAdaptAfterFailedPulls = (failedPulls: number) => (output: string, ...fixture: unknown[]) => spawnSync('bash', ['--noprofile', '--norc', '-c', [
  'kubectl() { cat; }',
  'pulls=0',
  'docker() {',
  '  if [[ "$1" != pull ]]; then printf "%s\\n" "Docker invoked" >&2; return; fi',
  '  pulls=$((pulls + 1))',
  '  printf "%s\\n" "Docker pull" >&2',
  `  (( pulls > ${failedPulls} ))`,
  '}',
  'sleep() { printf "%s\\n" "Sleep $1" >&2; }',
  caddyAdaptRun(),
].join('\n')], {
  cwd: app,
  env: { ...process.env, RUNNER_TEMP: output },
  input: fixture.map((resource) => JSON.stringify(resource)).join('\n---\n'),
  encoding: 'utf8',
});
const runCaddyAdapt = runCaddyAdaptAfterFailedPulls(0);
const dockerAndSleepCalls = (stderr: string) => stderr.split('\n').filter((line) => /^(?:Docker|Sleep) /u.test(line));

describe('K3s release workflows', () => {
  it.each(['release-production.yml', 'rollback-production.yml'])('only permits manual dispatch of %s', (file) => {
    const source = read(repo, `.github/workflows/${file}`);
    expect(workflowTriggersSchema.parse(parse(source)).on, `${file} workflow triggers`).toEqual(['workflow_dispatch']);
  });

  it.each(['release-production.yml', 'rollback-production.yml'])('never dispatches smoke from publication or approval in %s', (file) => {
    const source = read(repo, `.github/workflows/${file}`);
    expect(source).not.toMatch(/prod-smoke|workflow_dispatch.*prod|repository_dispatch|workflow_call/);
    const smoke = read(repo, '.github/workflows/prod-smoke.yml');
    expect(workflowTriggersSchema.parse(parse(smoke)).on).not.toContain('workflow_run');
    expect(smoke).not.toContain('release-production');
    expect(smoke).not.toContain('rollback-production');
  });

  it('verifies PostgreSQL 17 for migration services and records the self-host Compose exception', () => {
    const ci = z.object({ jobs: z.record(workflowJobSchema) }).parse(parse(read(repo, '.github/workflows/ci.yml')));
    const postgresJobs = Object.entries(ci.jobs).filter(([, job]) => job.steps.some((step) => step.name === 'Start service container: postgres'));
    expect(postgresJobs.map(([name]) => name).sort()).toEqual(['check', 'e2e', 'smoke']);
    const quickstart = ci.jobs['smoke']?.steps.find((step) => step.run === 'pnpm run quickstart:probe');
    expect(quickstart).toBeDefined();
    const compose = z.object({ services: z.object({ postgres: z.object({ image: z.string() }) }) })
      .parse(parse(read(app, 'docker-compose.yml')));
    expect(compose.services.postgres.image).toMatch(/^public\.ecr\.aws\/docker\/library\/postgres:16-bookworm@sha256:[a-f0-9]{64}$/u);
    const probe = read(app, 'scripts/quickstart-probe.ts');
    expect(probe).toContain("['up', '-d']");
    expect(read(app, 'docker-entrypoint.sh')).toContain('migrate');
    expect(read(app, 'docs/migration-release-classes.md')).toContain('The self-host quickstart probe is an explicit exception');
    for (const [, job] of postgresJobs) {
      const service = job.steps.find((step) => step.name === 'Start service container: postgres');
      expect(service?.with?.image).toMatch(/^public\.ecr\.aws\/docker\/library\/postgres:17@sha256:[a-f0-9]{64}$/u);
      const versionCheck = job.steps.find((step) => step.name === 'Verify PostgreSQL 17')?.run ?? '';
      expect(versionCheck).toContain("SHOW server_version_num");
      expect(versionCheck).toContain('server_version_num < 170000 || server_version_num > 179999');
    }
  });

  it('allows older PostgreSQL images only in the explicit persistent Compose exceptions', () => {
    const exceptions: Record<string, string> = {
      'app/docker-compose.yml': '16-bookworm',
      'app/docker-compose.dev.yml': '16',
    };
    const scripts = readdirSync(join(app, 'scripts'), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(?:[cm]?[jt]s|sh)$/u.test(file) && !file.endsWith('.test.ts'))
      .map((file) => `app/scripts/${file}`);
    const compose = globSync(['**/*compose*.yml', '**/*compose*.yaml'], {
      cwd: repo, exclude: ['**/node_modules/**', '**/.git/**'],
    });
    const images = [...scripts, ...compose].flatMap((file) =>
      [...read(repo, file).matchAll(/(?:^|[\s"'`])((?:[a-zA-Z0-9._:-]+\/)*postgres:([a-zA-Z0-9_][a-zA-Z0-9_.-]*)(?:@sha256:[a-f0-9]{64})?)/gu)]
        .map((match) => ({ file, image: match[1], version: match[2] })));
    expect(images.length).toBeGreaterThan(0);
    expect(images.filter(({ file }) => file.startsWith('app/scripts/')).length).toBeGreaterThan(0);
    expect([...new Set(images.filter(({ version }) => version !== '17').map(({ file }) => file))].sort())
      .toEqual(Object.keys(exceptions).sort());
    for (const { file, image, version } of images) {
      expect(version, `${file}: ${image}`).toBe(exceptions[file] ?? '17');
    }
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

  it('publishes, signs and verifies the backup runner with the release identity', () => {
    const { jobs: { publish } } = releaseWorkflowSchema.extend({
      jobs: z.object({ publish: workflowJobSchema.extend({ env: z.record(z.string()) }) }),
    }).parse(manifest(repo, '.github/workflows/release-production.yml'));
    expect(publish.env['BACKUP_IMAGE']).toBe('ghcr.io/coderoadpl/togethercommunity-app-backup');
    const run = publish.steps.find((step) => step.name === 'Publish and sign by digest')?.run ?? '';
    expect(run).toContain('docker buildx build --file deploy/backup.Dockerfile --platform linux/amd64 --push');
    expect(run).toMatch(/--build-arg "APP_VERSION=\$APP_VERSION" --build-arg "APP_COMMIT_SHA=\$GITHUB_SHA" app\n/u);
    expect(run.indexOf('cosign sign --yes "$BACKUP_IMAGE@$backup"')).toBeGreaterThan(run.indexOf('backup=$(jq -er "$digest_filter" "$RUNNER_TEMP/backup.json")'));
    expect(run).toMatch(/for artifact in [^\n]*"\$BACKUP_IMAGE@\$backup"[^\n]*; do\n\s*cosign verify --certificate-identity "\$SIGNER"/u);
  });

  it('defaults to the standard edge and describes wildcard as rehearsal only', () => {
    const workflow = releaseWorkflowSchema.parse(manifest(repo, '.github/workflows/release-production.yml'));
    const input = workflow.on.workflow_dispatch.inputs.edge_mode;
    expect(input).toMatchObject({ default: 'default', type: 'choice', options: ['default', 'wildcard'] });
    expect(input.description).toMatch(/wildcard.*DNS-01.*non-production rehearsal only/u);

    const publish = workflow.jobs.publish.steps.find((step) => step.name === 'Publish and sign by digest');
    expect(publish?.env?.['EDGE_MODE']).toBe('${{ inputs.edge_mode }}');
    expect(publish?.run).toMatch(/if \[\[ "\$EDGE_MODE" == wildcard \]\]; then\n[^\n]*The delivery repository must reject it for production\./u);
  });

  it('adapts the rendered default edge ConfigMap with the official pinned Caddy image', () => {
    const run = caddyAdaptRun();
    expect(run).toContain(String.raw`caddy_image_pattern='^public\.ecr\.aws/docker/library/caddy:[0-9]+\.[0-9]+\.[0-9]+(-alpine)?@sha256:[a-f0-9]{64}$'`);
    expect(run).toMatch(/\[\[ ! "\$image" =~ \$caddy_image_pattern \]\]; then\n[^\n]*::error::[^\n]*\n\s*exit 1/u);
    expect(run).toContain('kubectl kustomize ../deploy/k8s/overlays/prod/edge | node');
    expect(run).not.toContain('*.caddy');
  });

  it('extracts the mounted ConfigMap and its imports from the Deployment namespace', () => {
    const output = mkdtempSync(join(tmpdir(), 'caddy-adapt-'));
    try {
      const mounted = caddyConfigMap(mountedConfigMapName, 'together-edge', 'mounted');
      const result = runCaddyAdapt(output, ...decoyConfigMaps, caddyDeployment, mounted);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain('Docker invoked');
      const directory = join(output, readdirSync(output)[0] ?? '');
      expect(readdirSync(directory).sort()).toEqual(['Caddyfile', 'mounted.caddy']);
      expect(read(directory, 'Caddyfile')).toBe('import mounted.caddy');
      expect(read(directory, 'mounted.caddy')).toBe(':8080');
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });

  it.each([
    [1, ['Docker pull', 'Sleep 5', 'Docker pull', 'Docker invoked']],
    [2, ['Docker pull', 'Sleep 5', 'Docker pull', 'Sleep 10', 'Docker pull', 'Docker invoked']],
  ])('adapts once after %i failed Caddy image pulls', (failedPulls, calls) => {
    const output = mkdtempSync(join(tmpdir(), 'caddy-adapt-'));
    try {
      const mounted = caddyConfigMap(mountedConfigMapName, 'together-edge', 'mounted');
      const result = runCaddyAdaptAfterFailedPulls(failedPulls)(output, caddyDeployment, mounted);
      expect(result.status, result.stderr).toBe(0);
      expect(dockerAndSleepCalls(result.stderr)).toEqual(calls);
      expect(result.stdout).not.toContain('::error::');
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });

  it('fails without adapting after three failed Caddy image pulls', () => {
    const output = mkdtempSync(join(tmpdir(), 'caddy-adapt-'));
    try {
      const mounted = caddyConfigMap(mountedConfigMapName, 'together-edge', 'mounted');
      const result = runCaddyAdaptAfterFailedPulls(3)(output, caddyDeployment, mounted);
      expect(result.status, result.stderr).toBe(1);
      expect(dockerAndSleepCalls(result.stderr)).toEqual(['Docker pull', 'Sleep 5', 'Docker pull', 'Sleep 10', 'Docker pull']);
      expect(result.stdout).toMatch(/^::error::Failed to pull \S+ after 3 attempts\.$/mu);
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });

  it('fails before adapting when only unreferenced or foreign-namespace ConfigMaps are present', () => {
    const output = mkdtempSync(join(tmpdir(), 'caddy-adapt-'));
    try {
      const result = runCaddyAdapt(output, ...decoyConfigMaps, caddyDeployment);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`Expected exactly one rendered ConfigMap together-edge/${mountedConfigMapName} mounted at /etc/caddy.`);
      expect(result.stderr).not.toContain('Docker invoked');
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });

  it('rejects a ConfigMap items projection that omits an imported Caddy file', () => {
    const output = mkdtempSync(join(tmpdir(), 'caddy-adapt-'));
    try {
      const deployment = {
        ...caddyDeployment,
        spec: { template: { spec: {
          ...caddyDeployment.spec.template.spec,
          volumes: [{ name: 'caddyfile', configMap: {
            name: mountedConfigMapName, items: [{ key: 'Caddyfile', path: 'Caddyfile' }],
          } }],
        } } },
      };
      const mounted = caddyConfigMap(mountedConfigMapName, 'together-edge', 'mounted');
      const result = runCaddyAdapt(output, deployment, mounted);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('The /etc/caddy ConfigMap volume must not specify configMap.items.');
      expect(result.stderr).not.toContain('Docker invoked');
      const directory = join(output, readdirSync(output)[0] ?? '');
      expect(readdirSync(directory)).toEqual([]);
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });

  it('requires default edge mode from the signed rollback artifact before reporting success', () => {
    const workflow = rollbackWorkflowSchema.parse(manifest(repo, '.github/workflows/rollback-production.yml'));
    expect(workflow.name).toBe('Verify signed rollback candidate');
    const { steps } = workflow.jobs['verify-rollback'];
    const run = steps.find((step) => step.name === 'Fetch and verify the prior release')?.run ?? '';
    const guard = [
      `if ! jq -se 'length == 1 and .[0].edgeMode == "default"' "$RUNNER_TEMP/rollback/release.json" >/dev/null; then`,
      `  echo '::error::Rollback candidate must have edgeMode=default in its signed release.json.'`,
      '  exit 1',
      'fi',
    ].join('\n');
    expect(run).toContain(guard);
    const beforeGuard = run.slice(0, run.indexOf(guard));
    const verifyLoop = /for artifact in "\$CURRENT" "\$ROLLBACK"; do\n[^\n]*cosign verify [^\n]*"\$MANIFESTS@\$artifact"[^\n]*\n\s*done/u;
    const candidatePull = 'pull artifact "oci://$MANIFESTS@$ROLLBACK"';
    expect(beforeGuard).toContain(candidatePull);
    expect(beforeGuard.slice(0, beforeGuard.indexOf(candidatePull))).toMatch(verifyLoop);
    expect(run.slice(run.indexOf(guard) + guard.length)).toContain('Verified rollback candidate');
  });
});

describe('K3s release artifacts', () => {
  it('preserves journal order, defaults missing classes, skips extra declarations, and normalizes invalid classes', () => {
    expect(migrationManifest({ entries: [
      { idx: 0, tag: '0000_first' },
      { idx: 1, tag: '0001_invalid' },
      { idx: 2, tag: '0002_later' },
    ] }, {
      '0000_first.sql': { class: 'alone' },
      '0001_invalid.sql': { class: 'unsafe' },
      '9999_unused.sql': { class: 'window' },
    })).toEqual([
      { tag: '0000_first', class: 'alone' },
      { tag: '0001_invalid', class: 'unknown-needs-review' },
      { tag: '0002_later', class: 'unknown-needs-review' },
    ]);
  });

  it('strips file capabilities from the edge Caddy binary for drop-ALL containers', () => {
    const lines = read(deploy, 'edge.Dockerfile').trim().split('\n');
    expect(lines.at(-1)).toBe('RUN setcap -r /usr/bin/caddy');
  });

  it('packages only the backup runtime in the unprivileged final stage', () => {
    const source = read(deploy, 'backup.Dockerfile');
    const stages = source.split(/^FROM /mu).slice(1);
    const externalStages = stages.filter((stage) => !/^(?:scratch|runtime-files)\b/u.test(stage));
    expect(externalStages).toHaveLength(4);
    for (const stage of externalStages) {
      expect(stage.split('\n')[0]).toMatch(/@sha256:[a-f0-9]{64} AS /u);
    }
    const runtimeFiles = stages.find((stage) => stage.includes(' AS runtime-files\n'));
    const runtime = stages.at(-1);
    expect(runtime).toMatch(/^scratch AS backup\n/u);
    expect(runtime).toContain('ENV HOME=/work TMPDIR=/work ');
    expect(stages[0]).toContain('RUN test -s /etc/ssl/certs/ca-certificates.crt');
    expect(stages[0]).toMatch(/RUN test -s \/usr\/share\/doc\/ca-certificates\/copyright &&[^\n]*\n[^\n]*> \/build\/ca-certificates\.tsv/u);
    expect(stages[0]).toContain('LC_ALL=C dpkg-query -W -f=\'${Package}\\t${Version}\\t${source:Package}\\t${source:Version}\\n\' ca-certificates > /build/ca-certificates.tsv');
    expect(runtimeFiles).toContain('COPY --from=builder /etc/ssl/certs/ca-certificates.crt /runtime/etc/ssl/certs/ca-certificates.crt');
    expect(runtimeFiles).not.toContain('update-ca-certificates');
    expect(runtimeFiles).toContain('COPY --from=builder /build/ca-certificates.tsv /tmp/backup-ca-certificates.tsv');
    expect(stages[0]?.split('\n').filter((line) => /ca-certificates\.crt/u.test(line))).toEqual([
      'RUN test -s /etc/ssl/certs/ca-certificates.crt && pnpm run build:backup',
    ]);
    expect(runtimeFiles).toContain('for binary in node pg_dump psql; do ldd "/runtime/usr/local/bin/$binary"; done');
    expect(runtime).toContain('USER 65532:65532');
    expect(runtime).toContain('ENTRYPOINT ["/usr/local/bin/node", "/opt/backup/runner.cjs"]');
    expect(runtime).not.toMatch(/^RUN |node_modules/mu);
  });

  it('requires owners and copyright notices for the copied system libraries and client tools', () => {
    const source = read(deploy, 'backup.Dockerfile');
    const runtimeFiles = source.split(/^FROM /mu).find((stage) => stage.includes(' AS runtime-files\n'));
    expect(runtimeFiles).toContain('COPY scripts/backup/library-guard.sh /tmp/backup-library-guard.sh');
    expect(runtimeFiles).toContain('RUN sh /tmp/backup-library-guard.sh /runtime /tmp/backup-library-allowlist.tsv /tmp');
    expect(runtimeFiles).not.toContain('package_owners()');
    const result = runLibraryGuard({ '/usr/lib/libexample.so.1': 'libapproved', '/usr/lib/libextra.so': 'libapproved' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.inventory?.trim().split('\n')).toEqual([
      'base-files\t1\tbase-files\t1', 'ca-certificates\t20260101+synthetic1\tca-certificates\t20260101+synthetic1', 'libapproved\t1\tlibapproved\t1',
    ]);
    expect(result.commonLicense).toBe('Standard license text\n');
    expect(result.baseCopyright).toBe('Base copyright');
  });

  it('keeps the backup library allowlist aligned with the closed copyleft exception', () => {
    const entries = z.array(z.tuple([
      z.string().regex(/^[a-z0-9][a-z0-9+.-]+$/u),
      z.enum(['copyleft', 'permissive']),
    ])).parse(read(app, 'backup-image-libraries.tsv').trim().split('\n').map((line) => line.split('\t')));
    expect(new Set(entries.map(([name]) => name)).size).toBe(entries.length);
    const rendered = read(repo, 'THIRD-PARTY-LICENSES.md').split(/The shared libraries come\s+from/u)[1]?.split(/`\.\s/u)[0];
    expect([...`${rendered ?? ''}\``.matchAll(/`([^`]+)`/gu)].map((match) => match[1])).toEqual(entries.map(([name]) => name));
    const doctrine = read(app, 'CLAUDE.md').replace(/\s+/gu, ' ');
    expect(doctrine).toContain('Backup jobs in the cluster (owner decision 2026-12-14, approved for PR #640):');
    expect(doctrine).toContain('This exception covers only those four jobs. Every other monitor still pages only through the gate, and any other sender of SMS outside the gate needs a new dated decision.');
    expect(doctrine).toContain('Backup image (owner decision 2026-12-14, approved for PR #640):');
    const approval = 'repository owner approved this on 2026-12-14 with a personal approving review on PR #640 for the exact head commit `43cd0b770d0916823da1e5d1340c19712ae3711b`: https://github.com/coderoadpl/togethercommunity-app/pull/640#pullrequestreview-6332729372';
    expect(doctrine.split(approval)).toHaveLength(3);
    expect(doctrine).toContain('The full scope and the conditions are in `app/docs/decisions/2026-12-13-backup-jobs.md`; changing them needs a new dated owner decision.');
    expect(doctrine).toContain('Any other copyleft dependency, including any AGPL library, needs a new dated decision.');
    expect(doctrine).toContain('In the text of that review the owner extended the exception to the CA certificate bundle from the Debian `ca-certificates` package (Mozilla certificate data, MPL-2.0), shipped unmodified with its copyright notice and exact source version, and to the Debian licence texts from `base-files`.');
    const decision = read(app, 'docs/decisions/2026-12-13-backup-jobs.md');
    const conditions = decision.replace(/\s+/gu, ' ');
    expect(conditions).toContain('Status: both exceptions below are approved.');
    expect(conditions).toContain('The repository owner approved them on 2026-12-14 with a personal approving review on PR #640 for the exact head commit `43cd0b770d0916823da1e5d1340c19712ae3711b`: [the approving review](https://github.com/coderoadpl/togethercommunity-app/pull/640#pullrequestreview-6332729372).');
    expect(conditions).toContain('The approval covers the scope and the conditions below as they stood at that head; since then the status and introductory wording changed and the extension at the end was added, and the scope lists and conditions are unchanged apart from their status labels.');
    expect(conditions).toContain('The review came before the merge, so the proposal did not lapse.');
    expect(conditions).toContain('Review `6332729372` by the account `chomamateusz` has the state `APPROVED` on commit `43cd0b770d0916823da1e5d1340c19712ae3711b` and was submitted at 2026-12-14T14:39:13Z. PR #640 merged at 2026-12-14T14:41:42Z.');
    expect(conditions).toContain('Changing the scope or a condition needs a new dated owner decision. Passing checks, an AI PASS or a merge are not approval. Outside these exceptions both rules of `app/CLAUDE.md` apply unchanged.');
    expect(conditions).toContain('The same image may ship the CA certificate bundle from the Debian `ca-certificates` package (Mozilla certificate data, MPL-2.0), unmodified, with its copyright notice and exact source version.');
    expect(conditions).toContain('The same image may ship the Debian licence texts from `base-files`.');
    expect(conditions).toContain('Any other copyleft dependency needs a new dated decision.');
    expect(conditions).toContain('Each library stays unmodified, the image carries its copyright notice, licence text and exact source version, and no code from these libraries is copied into the application.');
    expect(conditions).toContain('The notices in the image give clear directions to where the corresponding source of each exact version can be obtained, and the source stays obtainable there for as long as the image is offered.');
    expect(conditions).toContain('The jobs do not start observe-only, keep no page state between runs and send no `RECOVERED` SMS. A failure that repeats pages on every scheduled run until it is fixed.');
    expect(conditions).toContain('Every other monitor still pages only through the gate. Any other sender of SMS outside the gate needs a new dated decision.');
    expect(conditions).toContain('A check of backup age that runs outside the cluster, on its own schedule, must alert on a missing or stale backup for as long as these jobs are the backup path.');
    expect(conditions).toContain('The jobs send that SMS with their own identity, which may only publish SMS through SNS.');
    const licenses = read(repo, 'THIRD-PARTY-LICENSES.md').replace(/\s+/gu, ' ');
    expect(licenses).toContain('The dependency policy accepts these libvips prebuilds under the owner decision of 2026-07-21;');
    expect(licenses).toContain('**Backup image / system libraries (approved 2026-12-14).**');
    expect(licenses).toContain('[The backup jobs record](app/docs/decisions/2026-12-13-backup-jobs.md) records the owner-approved exception for its closed list of Debian system libraries under GPL and LGPL terms, loaded as unmodified, separately packaged shared libraries.');
    expect(licenses).toContain('The extension approved in the same review covers the unmodified CA certificate bundle from `ca-certificates` (Mozilla certificate data, MPL-2.0), with its copyright notice and exact source version, and the Debian licence texts from `base-files`.');
    expect(licenses).not.toContain('libvips is the one copyleft entry');
    const closedList = decision.split('This repository narrows the exception to this closed')[1]?.split('- The notices in the image')[0];
    expect(closedList).toBeDefined();
    const documented = [...(closedList ?? '').matchAll(/`(lib[^`]+)`/gu)].map((match) => match[1]).sort();
    expect(documented).toHaveLength(12);
    expect(entries.filter(([, license]) => license === 'copyleft').map(([name]) => name).sort()).toEqual(documented);
  });

  it.each(['libunlisted', 'libapproved, libunlisted', 'libapproved-extra', 'prefix-libapproved'])(
    'rejects unapproved ownership: %s', (owner) => {
      const result = runLibraryGuard({ '/usr/lib/libexample.so.1': owner, '/usr/lib/libextra.so': 'libapproved' });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('Unapproved backup library package:');
    },
  );

  it('rejects a shared object without a Debian owner', () => {
    const result = runLibraryGuard({ '/usr/lib/libextra.so': 'libapproved' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('No Debian package owns /usr/lib/libexample.so.1');
  });

  it('accepts an architecture-qualified owner found only through the alternate usr path', () => {
    const result = runLibraryGuard({ '/lib/libexample.so.1': 'libapproved:amd64', '/usr/lib/libextra.so': 'libapproved:amd64' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.inventory).toContain('libapproved:amd64\t1\tlibapproved:amd64\t1');
  });

  it('checks a shared object in the runtime tree even when it is absent from the ldd list', () => {
    const result = runLibraryGuard({ '/usr/lib/libexample.so.1': 'libapproved', '/usr/lib/libextra.so': 'libunlisted' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unapproved backup library package: libunlisted');
  });

  it('rejects an empty library allowlist', () => {
    const result = runLibraryGuard({}, { allowlist: '' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Empty backup library allowlist');
  });

  it('rejects an empty package copyright file', () => {
    const result = runLibraryGuard({ '/usr/lib/libexample.so.1': 'libapproved', '/usr/lib/libextra.so': 'libapproved' }, { copyright: '' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Missing Debian copyright for libapproved');
  });

  it('never copies additional shared object paths in the final stage', () => {
    const finalStage = read(deploy, 'backup.Dockerfile').split('FROM scratch AS backup\n')[1] ?? '';
    expect(finalStage.split('\n').filter((line) => /^\s*(?:COPY|ADD)\b/iu.test(line))).toEqual([
      'COPY --from=runtime-files /runtime/ /',
      'COPY --chmod=0444 backup-image-NOTICE.txt /usr/share/licenses/NOTICE',
      'COPY --from=runtime-files /runtime/usr/share/licenses/postgresql-client-17 /usr/share/licenses/postgresql',
      'COPY --from=builder /build/dist/backup/runner.cjs /opt/backup/runner.cjs',
      'COPY --from=builder --chmod=0444 /build/dist/backup/THIRD-PARTY-NOTICES.txt /usr/share/licenses/runner/THIRD-PARTY-NOTICES.txt',
    ]);
  });

  it('requires exact package, offline build metadata, and source proofs before copying the runtime', () => {
    const source = read(deploy, 'backup.Dockerfile');
    const stages = source.split(/^FROM /mu).slice(1);
    const proofBuilder = stages.find((stage) => stage.includes(' AS proof-builder\n'));
    const runtimeFiles = stages.find((stage) => stage.includes(' AS runtime-files\n'));
    expect(proofBuilder).toContain('ENV GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off');
    expect(proofBuilder).toContain('RUN --network=none go test ./...');
    expect(runtimeFiles).toContain('COPY backup-image-lock.json /runtime/usr/share/licenses/IMAGE-LOCK.json');
    expect(runtimeFiles).toContain('COPY backup-image-sources.lock.json /runtime/usr/share/licenses/SOURCE-LOCK.json');
    expect(runtimeFiles).toContain('imageproof inventory /runtime /runtime/usr/share/licenses/IMAGE-LOCK.json /runtime/usr/share/licenses/SOURCE-LOCK.json');
    expect(runtimeFiles).toContain('imageproof verify-root /runtime /runtime/usr/share/licenses/IMAGE-LOCK.json /runtime/usr/share/licenses/SOURCE-LOCK.json');
    expect(runtimeFiles).toContain('imageproof fetch-sources /runtime /runtime/usr/share/licenses/IMAGE-LOCK.json /runtime/usr/share/licenses/SOURCE-LOCK.json /sources');
    expect(stages.at(-1)).toContain('COPY --from=runtime-files /runtime/ /');
    const mirror = stages.find((stage) => stage.includes(' AS mirror-preparation\n'));
    expect(mirror).toContain('RUN --network=none imageproof prepare-mirror');
    expect(source).toContain('FROM scratch AS source-mirror\nCOPY --from=mirror-preparation /mirror/ /');
    expect(read(app, 'backup-image-NOTICE.txt')).toContain('/usr/share/licenses/SOURCES.tsv');
  });

  it('ships the Debian package manifest, source directions, and earlier license notices in the backup image', () => {
    const finalStage = read(deploy, 'backup.Dockerfile').split('FROM scratch AS backup\n')[1];
    expect(finalStage).toContain('COPY --from=runtime-files /runtime/ /');
    expect(finalStage).toContain('COPY --chmod=0444 backup-image-NOTICE.txt /usr/share/licenses/NOTICE');
    expect(finalStage).toContain('COPY --from=runtime-files /runtime/usr/share/licenses/postgresql-client-17 /usr/share/licenses/postgresql');
    const runtimeFiles = read(deploy, 'backup.Dockerfile').split(/^FROM /mu).find((stage) => stage.includes(' AS runtime-files\n'));
    expect(runtimeFiles).toContain('COPY --from=node /usr/local/LICENSE /runtime/usr/share/licenses/node');
    expect(runtimeFiles).toContain('COPY --from=builder /build/age/LICENSE /runtime/usr/share/licenses/age');
    expect(runtimeFiles).toContain('COPY --from=builder /usr/share/doc/ca-certificates/copyright /runtime/usr/share/licenses/ca-certificates');
    expect(finalStage).toContain('COPY --from=builder --chmod=0444 /build/dist/backup/THIRD-PARTY-NOTICES.txt /usr/share/licenses/runner/THIRD-PARTY-NOTICES.txt');
    const notice = read(app, 'backup-image-NOTICE.txt');
    expect(notice).toContain('/usr/share/licenses/runner/THIRD-PARTY-NOTICES.txt');
    expect(notice).toContain('/usr/share/licenses/PACKAGES.tsv');
    expect(notice).toContain('https://snapshot.debian.org/');
    expect(notice).toContain('GNU Readline (GPL-3.0-or-later)');
    expect(notice.replace(/\s+/gu, ' ')).toContain('ca-certificates contributes only the unmodified certificate bundle (Mozilla certificate data, MPL-2.0), not its update scripts.');
    expect(notice).toContain('/usr/share/licenses/ca-certificates');
    expect(notice).toContain('base-files contributes only the standard licence texts, not program code.');
    expect(notice.replace(/\s+/gu, ' ')).toContain('The CA bundle and base-files licence texts are covered by the extension approved on 2026-12-14 in app/docs/decisions/2026-12-13-backup-jobs.md.');
  });

  it('ships pinned Go standard library and non-test module notices for age', () => {
    const entries = z.array(z.tuple([z.string().min(1), z.string().regex(/^(?:go|v)\d+\.\d+\.\d+$/u)])).min(1)
      .parse(read(app, 'backup-image-age-modules.tsv').trim().split('\n').map((line) => line.split('\t')));
    expect(new Set(entries.map(([name]) => name)).size).toBe(entries.length);
    const notices = read(app, 'backup-image-age-NOTICES.txt');
    const sections = notices.split('======================================================================');
    expect(sections).toHaveLength(entries.length + 1);
    for (const [name, version] of entries) {
      const identifier = `${name}@${version}`;
      expect(sections[0]).toContain(identifier);
      const text = sections.find((section) => section.trimStart().startsWith(`${identifier}\n`));
      expect(text).toContain('Copyright');
      expect(text).toContain('Redistributions in binary form must reproduce the above');
      expect(text).toContain('THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS');
    }
    const ageVersion = /age\/releases\/download\/(?<version>v[^/]+)\//u.exec(read(deploy, 'backup.Dockerfile'))?.groups?.['version'];
    expect(ageVersion).toBeDefined();
    expect(notices).toContain(`age ${ageVersion ?? ''} —`);
    expect(read(deploy, 'backup.Dockerfile').split(/^FROM /mu).find((stage) => stage.includes(' AS runtime-files\n')))
      .toContain('COPY backup-image-age-NOTICES.txt /runtime/usr/share/licenses/age-go-modules');
    expect(read(app, 'backup-image-NOTICE.txt')).toContain('/usr/share/licenses/age-go-modules');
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

  it('limits optional domain-check egress to web pods, public IPv4 HTTP/DNS, and edge Caddy hairpin HTTP', () => {
    const optional = domainRuntimeResources(deploy);
    expect(optional.map(({ kind, metadata }) => [kind, metadata.namespace, metadata.name])).toEqual([
      ['ExternalSecret', 'together', 'together-domain-check-env'],
      ['NetworkPolicy', 'together', 'together-domain-check-egress'],
    ]);
    const secret = optional.find(({ kind }) => kind === 'ExternalSecret');
    expect(secret?.metadata.annotations?.['togethercommunity.app/secrets-generation']).toBe('${SECRETS_GENERATION}');
    expect(secret?.spec).toEqual({
      refreshInterval: '24h',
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
      }, {
        to: [{
          namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'together-edge' } },
          podSelector: { matchLabels: { 'app.kubernetes.io/name': 'caddy' } },
        }],
        ports: [{ protocol: 'TCP', port: 8080 }],
      }],
    });
  });

  it.each(['default', 'wildcard'])('packages %s release inputs for Flux', (mode) => {
    const temp = mkdtempSync(join(tmpdir(), 'together-release-'));
    try {
      const output = join(temp, 'release');
      buildRelease(output, mode);
      const release = z.object({ migrations: z.array(z.object({ tag: z.string(), class: z.enum(['additive-safe', 'alone', 'window', 'unknown-needs-review']) })) }).passthrough().parse(JSON.parse(read(output, 'release.json')));
      expect(release).toMatchObject({ commit, sequence, appDigest, edgeDigest, edgeMode: mode, backupDigest });
      expect(release).not.toHaveProperty('releaseClass');
      const journal = z.object({ entries: z.array(z.object({ tag: z.string() })) }).parse(JSON.parse(read(app, 'drizzle/meta/_journal.json')));
      expect(release.migrations).toHaveLength(journal.entries.length);
      expect(release.migrations.map(({ tag }) => tag)).toEqual(journal.entries.map(({ tag }) => tag));
      expect(existsSync(join(deploy, 'k8s/overlays/staging'))).toBe(true);
      expect(existsSync(join(output, 'k8s/overlays/staging'))).toBe(false);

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

describe('release verification workflow', () => {
  const sha = 'a'.repeat(40);
  const otherSha = 'b'.repeat(40);

  it('gates signing and approval on verification and pins both checkouts to the same SHA', () => {
    const workflow = z.object({
      env: z.record(z.string()),
      jobs: z.record(z.object({
        if: z.string(),
        env: z.record(z.string()).optional(),
        needs: z.array(z.string()).optional(),
        environment: z.string().optional(),
        permissions: z.record(z.string()),
        outputs: z.record(z.string()).optional(),
        steps: z.array(z.object({
          uses: z.string().optional(),
          with: z.record(z.unknown()).optional(),
          run: z.string().optional(),
          env: z.record(z.string()).optional(),
        }).passthrough()),
      }).passthrough()),
    }).parse(parse(readFileSync(join(repo, '.github/workflows/release-production.yml'), 'utf8')));
    const verify = workflow.jobs['verify'];
    const publish = workflow.jobs['publish'];
    expect(verify?.environment).toBeUndefined();
    expect(verify?.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(publish?.permissions).toEqual({ contents: 'read', actions: 'read', packages: 'write', 'id-token': 'write' });
    expect(publish?.needs).toEqual(['verify']);
    expect(publish?.environment).toBe('k3s-release-signing');
    expect(verify?.outputs?.['verified_sha']).toBe('${{ steps.verify.outputs.verified_sha }}');
    expect(JSON.parse(workflow.env['REQUIRED_CI_WORKFLOWS'] ?? 'null')).toEqual(['.github/workflows/ci.yml']);
    expect(publish?.steps.some(({ run: command }) => /(?:pnpm install|npm install|npm ci)/.test(command ?? ''))).toBe(false);
    for (const target of [verify, publish]) {
      expect(target?.if).toBe("github.repository == 'coderoadpl/togethercommunity-app' && github.ref == 'refs/heads/main'");
      const checkout = target?.steps.find(({ uses }) => uses?.startsWith('actions/checkout@'));
      expect(checkout?.with?.['ref']).toBe('${{ github.sha }}');
    }
    expect(workflow.env['GH_TOKEN']).toBeUndefined();
    expect(publish?.env?.['GH_TOKEN']).toBeUndefined();
    for (const step of publish?.steps ?? []) expect(step.env?.['GH_TOKEN']).toBeUndefined();
    const signing = publish?.steps.find(({ run: command }) => command?.includes('cosign sign'))?.run ?? '';
    expect(signing).toContain('assert_verified_commit\nGH_TOKEN="$ci_token" bash app/scripts/verify-release-ci.sh\ncosign sign');
    expect(signing.split('\n').filter((line) => line.includes('GH_TOKEN')))
      .toEqual(['GH_TOKEN="$ci_token" bash app/scripts/verify-release-ci.sh']);
    expect(signing).not.toMatch(/\$\{\{[^}]*token[^}]*\}\}/i);
    expect(signing.split('\n').filter((line) => line.includes('ci_token'))).toEqual([
      'ci_token="$GHCR_TOKEN"', 'GH_TOKEN="$ci_token" bash app/scripts/verify-release-ci.sh',
    ]);
    expect(signing).toContain('ci_token="$GHCR_TOKEN"\nunset GHCR_TOKEN\n');
    expect(signing.indexOf('unset GHCR_TOKEN\n')).toBeLessThan(signing.indexOf('docker buildx build'));

    expect(signing.match(/^assert_verified_commit$/gm)).toHaveLength(2);
  });

  it.each([
    { status: 'completed', conclusion: 'failure', expected: 1 },
    { status: 'in_progress', conclusion: null, expected: 1 },
    { status: 'completed', conclusion: 'cancelled', expected: 1 },
    { status: 'completed', conclusion: 'success', expected: 0 },
  ])('rechecks changed CI before any signature: %o', async ({ status, conclusion, expected }) => {
    const workflow = z.object({ env: z.record(z.string()), jobs: z.object({ publish: z.object({
      steps: z.array(z.object({ run: z.string().optional() })),
    }) }) }).parse(parse(readFileSync(join(repo, '.github/workflows/release-production.yml'), 'utf8')));
    const signing = workflow.jobs.publish.steps.find(({ run: command }) => command?.includes('cosign sign'))?.run ?? '';
    const initialEnd = signing.indexOf('assert_verified_commit\n') + 'assert_verified_commit\n'.length;
    const captureStart = signing.indexOf('ci_token="$GHCR_TOKEN"\n');
    const captureEnd = signing.indexOf('unset GHCR_TOKEN\n', captureStart) + 'unset GHCR_TOKEN\n'.length;
    expect(captureStart).toBeGreaterThan(initialEnd);
    const firstSignature = signing.indexOf('cosign sign');
    const recheckStart = signing.lastIndexOf('assert_verified_commit\n', firstSignature);
    const signatureEnd = signing.indexOf('\n', firstSignature);
    expect(recheckStart).toBeGreaterThan(initialEnd);
    const directory = mkdtempSync(join(tmpdir(), 'release-signing-ci-'));
    try {
      const bin = join(directory, 'bin');
      mkdirSync(bin);
      const pages = join(directory, 'pages.json');
      const query = join(directory, 'query.txt');
      const marker = join(directory, 'signature');
      const greenRun = {
        id: 100, path: '.github/workflows/ci.yml', event: 'push', head_branch: 'main', head_sha: sha,
        run_attempt: 1, status: 'completed', conclusion: 'success',
      };
      const verificationEnv = {
        GITHUB_SHA: sha, GITHUB_REPOSITORY: 'owner/repo', GITHUB_TOKEN: 'test-token',
        REQUIRED_CI_WORKFLOWS: workflow.env['REQUIRED_CI_WORKFLOWS'],
      };
      await expect(verifyRelease(verificationEnv, async () => Response.json({ workflow_runs: [greenRun] }))).resolves.toBe(sha);
      writeFileSync(pages, JSON.stringify({ workflow_runs: [greenRun, { ...greenRun, run_attempt: 2, status, conclusion }] }));
      writeFileSync(join(directory, 'prior.json'), JSON.stringify({ ...greenRun, conclusion: 'cancelled' }));
      writeFileSync(join(bin, 'curl'), [
        '#!/bin/sh', 'set -eu', String.raw`printf '%s\n' "$@" >> "$CI_QUERY"`,
        'while [ "$#" -gt 0 ]; do',
        '  case "$1" in --output) output="$2"; shift 2 ;; *) request="$1"; shift ;; esac',
        'done', 'case "$request" in',
        '  */attempts/1) cp "$CI_PRIOR_ATTEMPT" "$output" ;;',
        '  *) cp "$CI_RUN_PAGES" "$output" ;;', 'esac', 'printf 200', '',
      ].join('\n'));
      chmodSync(join(bin, 'curl'), 0o755);
      const result = spawnSync('bash', ['--noprofile', '--norc', '-c', [
        `git() { printf '%s\\n' "$GITHUB_SHA"; }`,
        "cosign() { bash -c '[ -z \"${GH_TOKEN+x}\" ] && [ -z \"${ci_token+x}\" ] && [ -z \"${GHCR_TOKEN+x}\" ]'; printf signed > \"$SIGNATURE_MARKER\"; }",
        signing.slice(0, initialEnd), signing.slice(captureStart, captureEnd),
        "bash -c '[ -z \"${GH_TOKEN+x}\" ] && [ -z \"${ci_token+x}\" ] && [ -z \"${GHCR_TOKEN+x}\" ]'",
        signing.slice(recheckStart, signatureEnd),
      ].join('\n')], {
        cwd: repo, encoding: 'utf8', env: {
          ...process.env, ...verificationEnv, GH_TOKEN: undefined, GITHUB_TOKEN: undefined, GHCR_TOKEN: 'test-token', VERIFIED_SHA: sha,
          PATH: `${bin}:${process.env['PATH'] ?? ''}`, RUNNER_TEMP: directory,
          CI_RUN_PAGES: pages, CI_PRIOR_ATTEMPT: join(directory, 'prior.json'), CI_QUERY: query, SIGNATURE_MARKER: marker,
          APP_IMAGE: 'synthetic-image', app: `sha256:${'a'.repeat(64)}`,
        },
      });
      expect(result.status, result.stderr).toBe(expected);
      expect(existsSync(marker)).toBe(expected === 0);
      expect(readFileSync(query, 'utf8')).toContain(`head_sha=${sha}&event=push`);
      if (expected !== 0) expect(result.stderr).toContain(sha);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    { checkout: sha, verified: sha, workflow: sha, expected: 0 },
    { checkout: otherSha, verified: sha, workflow: sha, expected: 1 },
    { checkout: sha, verified: otherSha, workflow: sha, expected: 1 },
    { checkout: sha, verified: sha, workflow: otherSha, expected: 1 },
    { checkout: sha, verified: '', workflow: sha, expected: 1 },
  ])('checks the actual signing guard against mismatched revisions: %o', ({ checkout, verified, workflow, expected }) => {
    const parsed = z.object({ jobs: z.object({ publish: z.object({ steps: z.array(z.object({
      run: z.string().optional(),
    })) }) }) }).parse(parse(readFileSync(join(repo, '.github/workflows/release-production.yml'), 'utf8')));
    const signing = parsed.jobs.publish.steps.find(({ run: command }) => command?.includes('cosign sign'))?.run ?? '';
    const firstAssertion = signing.indexOf('assert_verified_commit\n');
    expect(firstAssertion).toBeGreaterThan(0);
    const guard = signing.slice(0, firstAssertion + 'assert_verified_commit\n'.length);
    const result = spawnSync('bash', ['--noprofile', '--norc', '-c', `git() { printf '%s\\n' "$CHECKOUT_SHA"; }\n${guard}`], {
      encoding: 'utf8',
      env: { ...process.env, CHECKOUT_SHA: checkout, VERIFIED_SHA: verified, GITHUB_SHA: workflow },
    });
    expect(result.status, result.stderr).toBe(expected);
    if (expected !== 0) expect(result.stdout).toContain(`does not match verified commit ${verified}`);
  });
});
