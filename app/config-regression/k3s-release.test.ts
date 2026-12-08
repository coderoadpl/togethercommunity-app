import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse, parseAllDocuments } from 'yaml';
import { z } from 'zod';

import { generateCaddyRoutes } from '../scripts/generate-caddy-routes.js';

const app = join(import.meta.dirname, '..');
const repo = join(app, '..');
const deploy = join(repo, 'deploy');
const appDigest = `sha256:${'a'.repeat(64)}`;
const edgeDigest = `sha256:${'b'.repeat(64)}`;
const commit = 'c'.repeat(40);
const sequence = '42';
const releaseConfig = [{ kind: 'ConfigMap', name: 'together-release' }];

const fluxSchema = z.object({
  metadata: z.object({ name: z.string() }),
  spec: z.object({
    path: z.string(),
    postBuild: z.object({
      substituteStrategy: z.string().optional(),
      substituteFrom: z.array(z.object({ kind: z.string(), name: z.string() })),
      substitute: z.record(z.string()).optional(),
    }).optional(),
  }),
});

const imageSchema = z.object({ images: z.array(z.object({ digest: z.string() })) });
const overlayPatchSchema = z.object({
  patches: z.array(z.object({ target: z.record(z.string()).optional(), patch: z.string() })),
});
const patchOperationsSchema = z.array(z.object({ op: z.string(), path: z.string(), value: z.unknown() }));
const resourceMetadataSchema = z.object({
  metadata: z.object({ name: z.string(), annotations: z.record(z.string()).optional() }),
});
const pruneAnnotation = 'kustomize.toolkit.fluxcd.io/prune';

const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8');
const workflowTriggersSchema = z.object({
  on: z.union([z.string().transform((name) => [name]), z.array(z.string()), z.record(z.unknown()).transform(Object.keys)]),
});

const buildRelease = (output: string, mode: string) => execFileSync(process.execPath, [
  join(deploy, 'build-release.mjs'), output, appDigest, edgeDigest, commit, sequence, mode,
]);

describe('K3s release workflows', () => {
  it.each(['release-production.yml', 'rollback-production.yml'])('only permits manual dispatch of %s', (file) => {
    const source = read(repo, `.github/workflows/${file}`);
    expect(workflowTriggersSchema.parse(parse(source)).on, `${file} workflow triggers`).toEqual(['workflow_dispatch']);
  });
});

describe('K3s release artifacts', () => {
  it('ships the Caddy routes generated from the Vercel deployment rules', () => {
    const directory = 'k8s/base/edge/caddy';
    const vercel: unknown = JSON.parse(read(app, 'vercel.json'));
    expect(read(deploy, `${directory}/together.caddy`)).toMatch(/^\s*import vercel-routes\.caddy$/mu);
    expect(read(deploy, `${directory}/vercel-routes.caddy`), 'Run pnpm run caddy-routes:generate from app/').toBe(generateCaddyRoutes(vercel));
  });

  it.each(['default', 'wildcard'])('packages %s release inputs for Flux', (mode) => {
    const temp = mkdtempSync(join(tmpdir(), 'together-release-'));
    try {
      const output = join(temp, 'release');
      buildRelease(output, mode);
      expect(JSON.parse(read(output, 'release.json'))).toEqual({ commit, sequence, appDigest, edgeDigest, edgeMode: mode });

      const flux = parseAllDocuments(read(output, 'flux/kustomizations.yaml'))
        .map((document) => fluxSchema.parse(document.toJSON()));
      const postBuild = { substituteFrom: releaseConfig, substituteStrategy: 'Always' };
      expect(flux.map(({ metadata }) => metadata.name)).toEqual([
        'together-platform', 'together-secrets', 'together-migrate', 'together-app', 'together-edge',
      ]);
      for (const name of ['together-app', 'together-secrets']) {
        expect(flux.find(({ metadata }) => metadata.name === name)?.spec.postBuild).toEqual(postBuild);
      }
      const edgeOverlay = mode === 'wildcard' ? 'edge-wildcard' : 'edge';
      expect(flux.find(({ metadata }) => metadata.name === 'together-edge')?.spec).toEqual({
        path: `./k8s/overlays/prod/${edgeOverlay}`,
        postBuild: { substituteFrom: releaseConfig },
      });
      const overlayRoot = 'k8s/overlays/prod';
      const overlays = z.object({ resources: z.array(z.string()) });
      expect(overlays.parse(parse(read(output, `${overlayRoot}/kustomization.yaml`))).resources)
        .toEqual(['platform', 'secrets', 'migrate', 'app', edgeOverlay]);
      for (const [overlay, digest] of [['app', appDigest], ['migrate', appDigest], ['edge', edgeDigest], ['edge-wildcard', edgeDigest]]) {
        expect(imageSchema.parse(parse(read(output, `${overlayRoot}/${overlay}/kustomization.yaml`))).images)
          .toEqual([{ digest }]);
      }

      const { configMapGenerator } = z.object({
        configMapGenerator: z.array(z.object({ name: z.string(), literals: z.array(z.string()) })),
      }).parse(parse(read(output, 'k8s/base/together/app/kustomization.yaml')));
      expect(configMapGenerator.find(({ name }) => name === 'together-app-config')?.literals)
        .toContain('NODE_BACKGROUND_TICKERS_ENABLED=false');

      const { patches } = overlayPatchSchema.parse(parse(read(output, `${overlayRoot}/app/kustomization.yaml`)));
      const cronJobPatches = patches.filter(({ target }) => target?.kind === 'CronJob');
      expect(cronJobPatches).toHaveLength(1);
      const [cronJobs] = cronJobPatches;
      expect(cronJobs?.target).toEqual({ kind: 'CronJob' });
      expect(patchOperationsSchema.parse(parse(cronJobs?.patch ?? '[]'))).toEqual([
        { op: 'replace', path: '/spec/suspend', value: '${TOGETHER_CRONJOBS_SUSPENDED:=true}' },
      ]);
      for (const path of [
        'k8s/base/together/namespace/namespace.yaml',
        'k8s/base/edge/namespace/namespace.yaml',
        'k8s/base/edge/caddy/persistent-volume-claim.yaml',
      ]) {
        const { metadata } = resourceMetadataSchema.parse(parse(read(output, path)));
        expect(metadata.annotations?.[pruneAnnotation], path).toBe('disabled');
      }
      for (const base of ['together', 'edge']) {
        const path = `k8s/base/${base}/namespace/network-policies.yaml`;
        const policies = parseAllDocuments(read(output, path))
          .map((document) => resourceMetadataSchema.parse(document.toJSON()));
        const defaultDeny = policies.find(({ metadata }) => metadata.name === 'default-deny');
        expect(defaultDeny?.metadata.annotations?.[pruneAnnotation], path).toBe('disabled');
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
