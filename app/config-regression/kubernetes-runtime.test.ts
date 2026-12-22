import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse, parseAllDocuments } from 'yaml';
import { z } from 'zod';

import deployment from '../vercel.json' with { type: 'json' };

import {
  CERTIFICATE_ADMISSION_POOL,
  SERVER_HEADERS_TIMEOUT_MS,
  SERVER_KEEP_ALIVE_TIMEOUT_MS,
  SHUTDOWN_DRAIN_TIMEOUT_MS,
  SHUTDOWN_RELEASE_STEP_LIMIT,
  SHUTDOWN_RELEASE_TIMEOUT_MS,
  SHUTDOWN_WORST_CASE_MS,
} from '../apps/server/src/node-server-limits.js';

const contract = readFileSync(join(import.meta.dirname, '..', 'docs', 'kubernetes.md'), 'utf8')
  .replace(/\s+/gu, ' ');
const seconds = (ms: number): string => String(ms / 1000);
const manifest = (path: string): string => readFileSync(join(import.meta.dirname, '..', '..', 'deploy', 'k8s', path), 'utf8');
const configLiteral = (path: string, name: string): string | undefined => z.object({
  configMapGenerator: z.array(z.object({ literals: z.array(z.string()).optional() })),
}).parse(parse(manifest(path))).configMapGenerator.flatMap(({ literals }) => literals ?? [])
  .find((literal) => literal.startsWith(`${name}=`))?.slice(name.length + 1);
const DEFAULT_POOL_MAX = 10;
const MIGRATION_JOB = 1;
const rollingPods = (replicas: number, maxSurge: number): number => 2 * replicas + maxSurge;
const perProcess = (poolMax: number, internalListener: boolean): number =>
  poolMax + 1 + (internalListener ? CERTIFICATE_ADMISSION_POOL.max : 0);

describe('Node server limits', () => {
  it('drain for as long as the hosted platform lets a scheduled endpoint run', () => {
    expect(SHUTDOWN_DRAIN_TIMEOUT_MS).toBeGreaterThanOrEqual(deployment.functions['api/index.ts'].maxDuration * 1000);
  });

  it('match the shutdown numbers and the worst case the Kubernetes contract states', () => {
    expect(SHUTDOWN_WORST_CASE_MS).toBe(SHUTDOWN_DRAIN_TIMEOUT_MS + SHUTDOWN_RELEASE_STEP_LIMIT * SHUTDOWN_RELEASE_TIMEOUT_MS);
    expect(contract).toContain(`After ${seconds(SHUTDOWN_DRAIN_TIMEOUT_MS)} seconds,`);
    expect(contract).toContain(`at most ${String(SHUTDOWN_RELEASE_STEP_LIMIT)} of them, gets at most ${seconds(SHUTDOWN_RELEASE_TIMEOUT_MS)} seconds.`);
    expect(contract).toContain(`The worst case from the signal to exit is therefore ${seconds(SHUTDOWN_WORST_CASE_MS)} seconds.`);
    expect(contract).toContain(`\`terminationGracePeriodSeconds\` to at least ${seconds(SHUTDOWN_WORST_CASE_MS)} plus`);
  });

  it('size the rollout connection budget for pods that still drain', () => {
    expect(contract).toContain(`release steps finish, at most ${seconds(SHUTDOWN_WORST_CASE_MS)} seconds after the signal`);
    expect(contract).toContain('`(2 × replicas + maxSurge) × (DATABASE_POOL_MAX + 1 + admission pool) + 1 + reserve`');
    expect(contract).toContain(`own pool of at most ${String(CERTIFICATE_ADMISSION_POOL.max)} connections in addition`);
    expect(contract).toContain(`the admission pool is ${String(CERTIFICATE_ADMISSION_POOL.max)} with the internal listener and 0 without it`);
    const pods = rollingPods(2, 1);
    const example = (poolMax: number, internalListener: boolean): string => {
      const connections = perProcess(poolMax, internalListener);
      return `${String(pods)} × ${String(connections)} + ${String(MIGRATION_JOB)} = ${String(pods * connections + MIGRATION_JOB)}`;
    };
    expect(contract).toContain(`the default pool needs ${example(DEFAULT_POOL_MAX, true)} connections`);
    const shippedPoolMax = Number(configLiteral('base/together/app/kustomization.yaml', 'DATABASE_POOL_MAX'));
    expect(contract).toContain(`the shipped \`DATABASE_POOL_MAX=${String(shippedPoolMax)}\` needs ${example(shippedPoolMax, true)},`);
    expect(contract).toContain(`without the internal listener the default pool needs ${example(DEFAULT_POOL_MAX, false)}.`);
  });

  it('keep the base example and the staging overlay inside the corrected budget', () => {
    const baseDeployment = z.object({
      spec: z.object({ replicas: z.number(), strategy: z.object({ rollingUpdate: z.object({ maxSurge: z.number() }) }) }),
    }).parse(parse(manifest('base/together/app/deployment.yaml')));
    expect(baseDeployment.spec.replicas).toBe(2);
    expect(baseDeployment.spec.strategy.rollingUpdate.maxSurge).toBe(1);
    const poolMax = Number(configLiteral('base/together/app/kustomization.yaml', 'DATABASE_POOL_MAX'));
    expect(configLiteral('base/together/app/kustomization.yaml', 'INTERNAL_PORT')).toBeDefined();

    const staging = z.object({ spec: z.object({ replicas: z.number(), strategy: z.object({ type: z.literal('Recreate') }) }) })
      .parse(parse(manifest('overlays/staging/app/deployment.yaml')));
    const stagingArgs = parseAllDocuments(manifest('overlays/staging/database.yaml'))
      .map((document) => z.object({ kind: z.string() }).passthrough().parse(document.toJSON()))
      .filter(({ kind }) => kind === 'StatefulSet')
      .flatMap((document) => z.object({
        spec: z.object({ template: z.object({ spec: z.object({ containers: z.array(z.object({ args: z.array(z.string()).optional() })) }) }) }),
      }).parse(document).spec.template.spec.containers.flatMap(({ args }) => args ?? []));
    const maxConnections = Number(stagingArgs.find((arg) => arg.startsWith('max_connections='))?.slice('max_connections='.length));
    const stagingPeak = staging.spec.replicas * perProcess(poolMax, true) + MIGRATION_JOB;
    expect(stagingPeak).toBeLessThanOrEqual(maxConnections);
    expect(contract).toContain(`therefore needs ${String(staging.spec.replicas)} × ${String(perProcess(poolMax, true))} + ${String(MIGRATION_JOB)} = ${String(stagingPeak)} of the ${String(maxConnections)} connections`);
  });

  it('match the connection timeouts the Kubernetes contract gives the edge proxy', () => {
    expect(contract).toContain(`open for ${seconds(SERVER_KEEP_ALIVE_TIMEOUT_MS)} seconds (\`keepAliveTimeout\`)`);
    expect(contract).toContain(`wait up to ${seconds(SERVER_HEADERS_TIMEOUT_MS)} seconds for a request's headers (\`headersTimeout\`)`);
    expect(contract).toContain(`sooner than ${seconds(SERVER_KEEP_ALIVE_TIMEOUT_MS)} seconds`);
  });
});
