import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse, parseAllDocuments } from 'yaml';
import { z } from 'zod';

import { envSchema } from '../apps/server/src/env.js';

const app = join(import.meta.dirname, '..');
const k8s = join(app, '../deploy/k8s');
const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8');
const variable = z.string().regex(/^[A-Z_][A-Z0-9_]*$/u);
const stringMap = z.record(z.string());
const reference = z.object({ name: z.string(), optional: z.boolean().default(false) });
const keyReference = reference.extend({ key: z.string() });
const prefix = z.string().optional();
const envImport = z.union([
  z.object({ secretRef: reference, prefix }).strict(),
  z.object({ configMapRef: reference, prefix }).strict(),
]);
const envEntry = z.union([
  z.object({ name: variable, value: z.string() }).strict(),
  z.object({ name: variable, valueFrom: z.union([
    z.object({ secretKeyRef: keyReference }).strict(),
    z.object({ configMapKeyRef: keyReference }).strict(),
  ]) }).strict(),
]);
const container = z.object({
  name: z.string(),
  env: z.array(envEntry).optional(),
  envFrom: z.array(envImport).optional(),
});
const appDeployment = z.object({
  kind: z.literal('Deployment'),
  metadata: z.object({ name: z.literal('together-app') }),
  spec: z.object({ template: z.object({ spec: z.object({ containers: z.array(container) }) }) }),
});
const assignment = z.string().regex(/^[A-Z_][A-Z0-9_]*=/u)
  .transform((value) => [value.slice(0, value.indexOf('=')), value.slice(value.indexOf('=') + 1)] as const);
const kustomization = z.object({
  configMapGenerator: z.array(z.object({ name: z.string(), literals: z.array(assignment) })).default([]),
  patches: z.array(z.object({ patch: z.string() })).default([]),
});
const externalSecret = z.object({
  kind: z.literal('ExternalSecret'),
  metadata: z.object({ name: z.string(), namespace: z.string() }),
  spec: z.object({
    target: z.object({
      name: z.string().optional(),
      template: z.object({ data: stringMap, mergePolicy: z.literal('Replace').optional() }).optional(),
    }),
    data: z.array(z.object({ secretKey: z.string(), remoteRef: z.object({ key: z.string().min(1) }) })),
  }),
});
const resource = z.object({ kind: z.string(), metadata: z.object({ name: z.string() }) });

const testValues = new Map(Object.entries({
  APP_BASE_URL: 'https://platform.example',
  APP_BASE_DOMAIN: 'platform.example',
  APP_CUSTOM_DOMAIN_TARGET: 'platform.example',
  TENANT_CREATION: 'open',
  EMAIL_PROVIDER: 'ses',
  EMAIL_FROM: 'mail@platform.example',
  AWS_REGION: 'test-region',
  DATABASE_URL: 'postgresql://db.example/together?sslmode=verify-full',
  BETTER_AUTH_SECRET: 'test-auth-key-not-a-secret',
  SECRETS_MASTER_KEY: Buffer.alloc(32, 1).toString('base64'),
  CRON_SECRET: 'test-cron-key-not-a-secret',
  EMAIL_DISPATCH_SECRET: 'test-dispatch-key-not-a-secret',
  MARKETING_TICK_SECRET: 'test-marketing-key-not-a-secret',
  AWS_ACCESS_KEY_ID: 'test-access-key',
  AWS_SECRET_ACCESS_KEY: 'test-secret-access-key',
}));
const appContainer = (manifest: unknown): z.output<typeof container> => {
  const { containers } = appDeployment.parse(manifest).spec.template.spec;
  const app = containers.find(({ name }) => name === 'app');
  if (app === undefined) throw new Error('The together-app Deployment must have an app container');
  return app;
};

const prodApp = 'overlays/prod/app/kustomization.yaml';
const baseSecrets = 'overlays/prod/secrets/external-secrets.yaml';
const domainSecret = 'overlays/prod/domain-check-runtime/external-secret.yaml';

const podEnvironment = (values = testValues, withDomainSecret = false): Map<string, string | undefined> => {
  const fluxValue = (value: string): string | undefined => {
    const match = /^\$\{(?<name>[A-Z_][A-Z0-9_]*)(?::=(?<fallback>[^}]*))?\}$/u.exec(value);
    if (match?.groups === undefined) return value;
    return values.get(match.groups['name'] ?? '') ?? match.groups['fallback'];
  };
  const configs = [
    'base/together/app/kustomization.yaml',
    'components/runtime-contract/kustomization.yaml',
    prodApp,
  ].map((file) => kustomization.parse(parse(read(k8s, file))));
  const configMaps = new Map(configs.flatMap(({ configMapGenerator }) => configMapGenerator)
    .map(({ name, literals }) => [name, new Map(literals.map(([key, value]) => [key, fluxValue(value)] as const))] as const));
  const secretFiles = withDomainSecret ? [baseSecrets, domainSecret] : [baseSecrets];
  const secrets = new Map(secretFiles.flatMap((file) => parseAllDocuments(read(k8s, file)))
    .map((document) => externalSecret.parse(document.toJSON()))
    .map(({ metadata, spec: { target, data } }) => {
      const sources = new Set(data.map(({ secretKey }) => secretKey));
      const template = target.template?.data;
      for (const [key, value] of Object.entries(template ?? {})) {
        for (const match of value.matchAll(/\{\{\s*\.(\w+)/gu)) {
          expect(sources.has(match[1] ?? ''), `ExternalSecret ${metadata.name}: no source for ${key} template input ${match[1] ?? ''}`).toBe(true);
        }
      }
      const keys = template === undefined ? [...sources] : Object.keys(template);
      return [`${metadata.namespace}/${target.name ?? metadata.name}`, new Map(keys.map((key) => [key, values.get(key)] as const))] as const;
    }));

  const base = appContainer(parse(read(k8s, 'base/together/app/deployment.yaml')));
  let imports = base.envFrom ?? [];
  const entries = new Map((base.env ?? []).map((item) => [item.name, item]));
  for (const { patch } of configs.flatMap(({ patches }) => patches)) {
    const document: unknown = parse(patch);
    const target = resource.safeParse(document);
    if (!target.success || target.data.kind !== 'Deployment' || target.data.metadata.name !== 'together-app') continue;
    const { env, envFrom } = appContainer(document);
    if (envFrom !== undefined) imports = envFrom;
    for (const item of env ?? []) entries.set(item.name, item);
  }

  const bindings = new Map<string, string | undefined>();
  const resolve = (kind: 'Secret' | 'ConfigMap', ref: z.output<typeof reference>) => {
    const source = kind === 'Secret' ? secrets.get(`together/${ref.name}`) : configMaps.get(ref.name);
    if (source === undefined && !ref.optional) throw new Error(`Missing ${kind} ${ref.name} referenced by the app container`);
    return source;
  };
  for (const entry of imports) {
    const source = 'secretRef' in entry ? resolve('Secret', entry.secretRef) : resolve('ConfigMap', entry.configMapRef);
    for (const [key, value] of source ?? []) bindings.set(`${entry.prefix ?? ''}${key}`, value);
  }
  for (const entry of entries.values()) {
    if ('value' in entry) {
      bindings.set(entry.name, fluxValue(entry.value));
    } else {
      const { valueFrom } = entry;
      const ref = 'secretKeyRef' in valueFrom ? valueFrom.secretKeyRef : valueFrom.configMapKeyRef;
      const source = resolve('secretKeyRef' in valueFrom ? 'Secret' : 'ConfigMap', ref);
      if (source?.has(ref.key)) bindings.set(entry.name, source.get(ref.key));
      else if (!ref.optional) throw new Error(`Missing ${ref.name}/${ref.key} supplying ${entry.name}`);
    }
  }
  return bindings;
};

const documentedNames = (text: string): string[] => Array.from(text.matchAll(/`([A-Z][A-Z_0-9]+)(?:=[^`]+)?`/gu), (match) =>
  variable.parse(match[1]));

const documentedSection = (markdown: string, heading: RegExp): string => {
  const text = heading.exec(markdown)?.groups?.['section'];
  if (text === undefined) throw new Error(`Missing environment section matching ${heading.source}`);
  return text;
};

const docs = read(app, 'docs/kubernetes.md');
const required = documentedNames(documentedSection(docs, /^Required in production (?<section>[\s\S]+?)^Required by the chosen configuration:/mu));
const conditional = documentedSection(docs, /^Required by the chosen configuration:(?<section>[\s\S]+?)^Optional:/mu);
const ses = documentedNames(documentedSection(conditional, /^- SES mail: (?<section>.+)$/mu));
const admission = documentedNames(documentedSection(conditional, /^- On-demand TLS admission: (?<section>.+)$/mu));
const externalReaders = [...ses, ...documentedNames(documentedSection(conditional, /^- Trace export: (?<section>.+)$/mu))];
const example = new Set(Array.from(read(app, '.env.example').matchAll(/^#?\s*([A-Z_][A-Z0-9_]*)=/gmu), (match) => variable.parse(match[1])));

describe('K3s application environment', () => {
  it('carries no OIDC signing-key wiring in a dormant deployment', () => {
    const deployment = appContainer(parse(read(k8s, 'base/together/app/deployment.yaml')));
    expect((deployment.env ?? []).filter(({ name }) => name === 'OIDC_SIGNING_KEYS')).toEqual([]);
    const bindings = podEnvironment();
    expect(bindings.has('OIDC_SIGNING_KEYS')).toBe(false);
    expect(envSchema.parse(Object.fromEntries(bindings)).OIDC_PROVIDER).toBe('disabled');
    expect(example.has('OIDC_SIGNING_KEYS')).toBe(true);
    for (const file of [baseSecrets, 'base/together/app/deployment.yaml', 'base/together/app/cron-jobs.yaml', 'overlays/prod/migrate/kustomization.yaml']) {
      expect(read(k8s, file), file).not.toMatch(/OIDC_SIGNING_KEYS/u);
    }
  });

  it('supplies the documented production, SES and TLS admission variables and satisfies server boot validation', () => {
    const bindings = podEnvironment();
    expect(required).toContain('DATABASE_URL');
    expect(ses).toContain('AWS_REGION');
    expect(admission).toContain('INTERNAL_PORT');
    expect([...required, ...ses].filter((key) => !example.has(key)), 'Variables missing from .env.example').toEqual([]);
    const needed = [...required, ...ses, ...admission];
    expect(needed.filter((key) => !bindings.has(key)), 'Variables missing from the K3s app container').toEqual([]);
    expect(needed.filter((key) => !bindings.get(key)), 'Required K3s variables with no non-empty test value').toEqual([]);
    expect(bindings.get('NODE_ENV')).toBe('production');
    expect(bindings.get('APP_ENV')).toBe('production');
    expect(bindings.get('NODE_BACKGROUND_TICKERS_ENABLED')).toBe('false');
    expect(bindings.get('INTERNAL_PORT')).toBe('48732');
    const parsed = envSchema.safeParse(Object.fromEntries(bindings));
    expect(parsed.success ? [] : parsed.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`),
      'Production env schema issues with synthetic secret and Flux values').toEqual([]);
  });

  it('boots without opting in and only wires the dedicated signer secret into the app container', () => {
    const bindings = podEnvironment();
    expect(bindings.get('DOMAIN_PROVISIONER')).toBe('');
    expect(bindings.get('DOMAIN_PROVISIONER_APEX_A_RECORD')).toBe('');
    expect(bindings.has('DOMAIN_CHECK_SECRET')).toBe(false);
    expect(envSchema.parse(Object.fromEntries(bindings)).DOMAIN_PROVISIONER).toBeUndefined();

    const { patches } = kustomization.parse(parse(read(k8s, prodApp)));
    const deployment = patches.map(({ patch }) => appDeployment.safeParse(parse(patch)))
      .find((result) => result.success)?.data;
    expect(deployment?.spec.template.spec.containers.map(({ name }) => name)).toEqual(['app']);
    expect(appContainer(deployment).env?.filter(({ name }) => name === 'DOMAIN_CHECK_SECRET')).toEqual([{
      name: 'DOMAIN_CHECK_SECRET',
      valueFrom: { secretKeyRef: { name: 'together-domain-check-env', key: 'DOMAIN_CHECK_SECRET', optional: true } },
    }]);
    for (const file of [baseSecrets, 'base/together/app/deployment.yaml', 'base/together/app/cron-jobs.yaml', 'overlays/prod/migrate/kustomization.yaml']) {
      expect(read(k8s, file), file).not.toMatch(/DOMAIN_CHECK_SECRET|together-domain-check-env/u);
    }
  });

  it('boots in DNS mode only with the opt-in signer secret and substitutes the optional apex address', () => {
    const values = new Map(testValues);
    const signerKey = 'synthetic-signer-key-'.repeat(2);
    values.set('DOMAIN_PROVISIONER', 'dns');
    values.set('APP_CUSTOM_DOMAIN_TARGET', 'edge.example.org');
    values.set('DOMAIN_CHECK_SECRET', signerKey);

    const withoutSecret = envSchema.safeParse(Object.fromEntries(podEnvironment(values)));
    expect(withoutSecret.error?.issues.map(({ path }) => path)).toContainEqual(['DOMAIN_CHECK_SECRET']);
    const parsed = envSchema.parse(Object.fromEntries(podEnvironment(values, true)));
    expect(parsed).toMatchObject({
      DOMAIN_PROVISIONER: 'dns', APP_CUSTOM_DOMAIN_TARGET: 'edge.example.org', DOMAIN_CHECK_SECRET: signerKey,
    });
    expect(parsed.DOMAIN_PROVISIONER_APEX_A_RECORD).toBeUndefined();

    const documentationAddress = '192.0.2.1';
    values.set('DOMAIN_PROVISIONER_APEX_A_RECORD', documentationAddress);
    const withApex = podEnvironment(values, true);
    expect(withApex.get('DOMAIN_PROVISIONER_APEX_A_RECORD')).toBe(documentationAddress);
    expect(envSchema.safeParse(Object.fromEntries(withApex)).error?.issues.map(({ path }) => path))
      .toContainEqual(['DOMAIN_PROVISIONER_APEX_A_RECORD']);
  });

  it('only injects variables read by the server schema or documented SDK readers', () => {
    const accepted = new Set([...Object.keys(envSchema.innerType().shape), ...externalReaders]);
    expect([...podEnvironment().keys()].filter((key) => !accepted.has(key)), 'Undeclared K3s app environment variables').toEqual([]);
  });
});
