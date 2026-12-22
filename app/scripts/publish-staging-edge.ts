import { spawnSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { realpathSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { fileURLToPath } from 'node:url';

import { parseAllDocuments, stringify } from 'yaml';
import { z } from 'zod';

export const NAMESPACE = 'together';
export const APP_PORT = 48730;
export const PUBLIC_INGRESS = 'together-app';
export const TLS_SECRET = 'together-app-tls';
export const PROBE_LABEL = 'togethercommunity.app/edge-probe';
export const TLS_OBJECTS = ['NetworkPolicy/staging-acme-solver-ingress', 'Certificate/together-app-tls'] as const;
export const EXPECTED_APP_SETTINGS = { INTERNAL_ROUTES: 'unproxied-only', DEPLOYMENT_EXPOSURE: 'public' } as const;
const APP_COMMAND = ['node', 'apps/server/src/entry.node.js'];
const APP_ENTRYPOINT = 'websecure';
const ECHO_DEADLINE_SECONDS = 600;
const REACH_DEADLINE_SECONDS = 300;
const TLS_ONLY_ANNOTATIONS = {
  'traefik.ingress.kubernetes.io/router.entrypoints': APP_ENTRYPOINT,
  'traefik.ingress.kubernetes.io/router.tls': 'true',
};
const TRAEFIK_PODS = {
  namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' } },
  podSelector: { matchLabels: { 'app.kubernetes.io/name': 'traefik' } },
};

export type CommandResult = { status: number; stdout: string; stderr: string };
export type Tools = {
  run(program: 'kubectl' | 'curl', args: readonly string[], input?: string): CommandResult;
  resolve(host: string, type: 'A' | 'AAAA'): Promise<string[]>;
  servedCertificate(host: string, address: string): Promise<string>;
  sleep(milliseconds: number): Promise<void>;
  now(): Date;
  log(message: string): void;
  onInterrupt(cleanUp: () => readonly string[]): () => void;
};
export type PublishOptions = { context: string; clientIpv4: string; clientIpv6: string | null };

export class EdgeRefusal extends Error {}
function refuse(message: string): never {
  throw new EdgeRefusal(message);
}

export const canonicalAddress = (address: string): string =>
  isIP(address) === 6 ? new URL(`http://[${address}]`).hostname.slice(1, -1) : address;
const urlHost = (address: string) => isIP(address) === 6 ? `[${address}]` : address;

export const parseArguments = (argv: readonly string[]): PublishOptions => {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index] ?? '';
    const value = argv[index + 1];
    if (!['--context', '--client-ipv4', '--client-ipv6'].includes(flag) || value === undefined || values.has(flag)) {
      refuse('usage: publish-staging-edge.ts --context <kube-context> --client-ipv4 <address> [--client-ipv6 <address>]');
    }
    values.set(flag, value);
  }
  const context = values.get('--context') ?? '';
  const clientIpv4 = values.get('--client-ipv4') ?? '';
  const clientIpv6 = values.get('--client-ipv6') ?? null;
  if (context === '') refuse('--context must name the kube context of staging-1');
  if (isIP(clientIpv4) !== 4) refuse('--client-ipv4 must be the public IPv4 address this machine connects from');
  if (clientIpv6 !== null && isIP(clientIpv6) !== 6) refuse('--client-ipv6 must be the public IPv6 address this machine connects from');
  return { context, clientIpv4, clientIpv6: clientIpv6 === null ? null : canonicalAddress(clientIpv6) };
};

const traefikServiceSchema = z.object({
  spec: z.object({
    type: z.string().optional(),
    externalTrafficPolicy: z.string().optional(),
    ports: z.array(z.object({ port: z.number(), targetPort: z.union([z.string(), z.number()]).optional() })).default([]),
  }),
  status: z.object({ loadBalancer: z.object({ ingress: z.array(z.object({ ip: z.string().optional() })).default([]) }).default({}) }).default({}),
});
export type TraefikService = { addresses: string[]; ports: { port: number; targetPort: string | number }[] };

export const traefikService = (service: unknown): TraefikService => {
  const parsed = traefikServiceSchema.parse(service);
  const shape = `${parsed.spec.type ?? ''}/${parsed.spec.externalTrafficPolicy ?? ''}`;
  if (shape !== 'LoadBalancer/Local') {
    refuse(`the traefik Service is ${shape} instead of LoadBalancer/Local, so traefik would see a node address instead of the client`);
  }
  const addresses = parsed.status.loadBalancer.ingress.flatMap((entry) => entry.ip === undefined ? [] : [canonicalAddress(entry.ip)]);
  if (addresses.length === 0) refuse('the traefik Service has no load-balancer address');
  return { addresses, ports: parsed.spec.ports.map((port) => ({ port: port.port, targetPort: port.targetPort ?? port.port })) };
};

const nodesSchema = z.object({ items: z.array(z.object({ status: z.object({ addresses: z.array(z.object({ address: z.string() })).default([]) }).default({}) })) });
export const nodeAddresses = (nodes: unknown): string[] =>
  nodesSchema.parse(nodes).items.flatMap((node) => node.status.addresses.map((entry) => entry.address)).filter((address) => isIP(address) !== 0).map(canonicalAddress);

export const checkClientAddresses = (options: PublishOptions, clusterAddresses: readonly string[]): void => {
  for (const client of [options.clientIpv4, options.clientIpv6]) {
    if (client !== null && clusterAddresses.includes(client)) {
      refuse(`${client} is an address of the cluster itself, so what the edge reports for it would prove nothing about outside clients`);
    }
  }
};

export type HostRecords = { host: string; a: string[]; aaaa: string[] };
export type HostAddresses = { host: string; addresses: string[] };
export const edgeAddresses = (records: readonly HostRecords[], loadBalancer: readonly string[], clientIpv6: string | null): HostAddresses[] =>
  records.map(({ host, a, aaaa }) => {
    if (a.length === 0) refuse(`${host} has no A record`);
    const addresses = [...new Set([...a, ...aaaa].map(canonicalAddress))];
    for (const address of addresses) {
      if (!loadBalancer.includes(address)) {
        refuse(`${host} resolves to ${address}, which is not a traefik load-balancer address, so another proxy may stand in front`);
      }
    }
    if (aaaa.length > 0 && clientIpv6 === null) {
      refuse(`${host} has an AAAA record; pass --client-ipv6 so the IPv6 edge is observed too`);
    }
    return { host, addresses };
  });

const trustSchema = z.object({ insecure: z.boolean().optional(), trustedIPs: z.array(z.string()).nullable().optional() }).passthrough();
const entryPointSchema = z.object({
  name: z.string(),
  address: z.string().default(''),
  forwardedHeaders: trustSchema.optional(),
  proxyProtocol: trustSchema.optional(),
}).passthrough();
const routerSchema = z.object({
  name: z.string(),
  provider: z.string().default(''),
  rule: z.string().default(''),
  service: z.string().default(''),
  entryPoints: z.array(z.string()).default([]),
  using: z.array(z.string()).optional(),
  middlewares: z.array(z.string()).default([]),
  tls: z.unknown().optional(),
  status: z.string().default(''),
}).passthrough();
const tcpRouterSchema = z.object({
  name: z.string(),
  rule: z.string().default(''),
  entryPoints: z.array(z.string()).default([]),
  using: z.array(z.string()).optional(),
}).passthrough();
export type EntryPoint = z.infer<typeof entryPointSchema>;
export type Router = z.infer<typeof routerSchema>;
export type TraefikView = { pod: string; entryPoints: EntryPoint[]; routers: Router[]; tcpRouters: z.infer<typeof tcpRouterSchema>[] };

const addressPort = (address: string) => Number(/:(\d+)(?:\/|$)/u.exec(address)?.[1] ?? Number.NaN);

export const publicEntryPoints = (view: TraefikView, service: TraefikService): string[] => {
  const mapped = service.ports.map(({ port, targetPort }) => ({
    port,
    entryPoint: view.entryPoints.find((entryPoint) => entryPoint.name === targetPort || addressPort(entryPoint.address) === targetPort)?.name,
  }));
  if (mapped.find((entry) => entry.port === 443)?.entryPoint !== APP_ENTRYPOINT) {
    refuse(`traefik pod ${view.pod} does not serve port 443 of its Service on the ${APP_ENTRYPOINT} entry point`);
  }
  const unmapped = mapped.filter((entry) => entry.entryPoint === undefined).map((entry) => String(entry.port));
  if (unmapped.length > 0) refuse(`traefik pod ${view.pod} reports no entry point for Service port ${unmapped.join(', ')}`);
  return [...new Set(mapped.flatMap((entry) => entry.entryPoint === undefined ? [] : [entry.entryPoint]))];
};

export const entryPointTrustProblems = (entryPoint: EntryPoint | undefined): string[] => {
  if (entryPoint === undefined) return [`traefik reports no ${APP_ENTRYPOINT} entry point`];
  const problems: string[] = [];
  for (const [setting, trust] of [['forwardedHeaders', entryPoint.forwardedHeaders], ['proxyProtocol', entryPoint.proxyProtocol]] as const) {
    if (trust?.insecure === true || (trust?.trustedIPs ?? []).length > 0) {
      problems.push(`entry point ${entryPoint.name} trusts ${setting} from ${trust?.insecure === true ? 'any client' : (trust?.trustedIPs ?? []).join(', ')}`);
    }
  }
  return problems;
};

const normalizedRule = (rule: string) => rule.replaceAll('"', '`');
export const ingressRule = (host: string, path: string, pathType: 'Prefix' | 'Exact') =>
  `Host(\`${host}\`) && ${pathType === 'Exact' ? 'Path' : 'PathPrefix'}(\`${path}\`)`;

export const namedHosts = (rule: string): string[] | null => {
  if (/regexp|\|\||!/iu.test(rule)) return null;
  const hosts = [...rule.matchAll(/\bHost(?:SNI)?\(([^)]*)\)/giu)]
    .flatMap((match) => [...(match[1] ?? '').matchAll(/[`"]([^`"]*)[`"]/gu)].map((quoted) => (quoted[1] ?? '').toLowerCase()));
  return hosts.length === 0 || hosts.includes('*') ? null : hosts;
};
const claims = (rule: string, hosts: readonly string[]) => {
  const named = namedHosts(rule);
  return named === null || named.some((host) => hosts.includes(host));
};
const effectiveEntryPoints = (router: { entryPoints: string[]; using?: string[] | undefined }) => router.using ?? router.entryPoints;

export type ExpectedRoute = { ingress: string; service: string; rules: Map<string, string> };
export const expectedRoute = (ingress: string, hosts: readonly string[], path: string, pathType: 'Prefix' | 'Exact'): ExpectedRoute => ({
  ingress,
  service: `${NAMESPACE}-${ingress}-http`,
  rules: new Map(hosts.map((host) => [host, ingressRule(host, path, pathType)])),
});
const PROBE_RULE = /^Host\(`[^`]+`\) && Path\(`\/\.well-known\/together-edge-probe\/[0-9a-f]+`\)$/u;
const SOLVER_RULE = /^Host\(`[^`]+`\) && Path(?:Prefix)?\(`\/\.well-known\/acme-challenge\/[\w-]+`\)$/u;
const isTolerated = (router: Router) => router.provider === 'kubernetes' && (
  (router.name.startsWith(`${NAMESPACE}-together-edge-probe-`) && PROBE_RULE.test(normalizedRule(router.rule)))
  || (router.name.startsWith(`${NAMESPACE}-cm-acme-http-solver-`) && SOLVER_RULE.test(normalizedRule(router.rule))));
const isExpected = (router: Router, route: ExpectedRoute, host: string) =>
  router.provider === 'kubernetes'
  && router.name.startsWith(`${NAMESPACE}-${route.ingress}-`)
  && router.service.replace(/@kubernetes$/u, '') === route.service
  && normalizedRule(router.rule) === route.rules.get(host);

export type RouteShape = { entryPoints: string[]; middlewares: string[]; tls: unknown; status: string };
export const routeShape = (router: Router): RouteShape => ({
  entryPoints: [...effectiveEntryPoints(router)].sort(),
  middlewares: router.middlewares,
  tls: router.tls ?? null,
  status: router.status,
});

export type RouteReport = { foreign: string[]; missing: string[]; shapes: RouteShape[] };
export const inspectRoutes = (view: TraefikView, publicPoints: readonly string[], hosts: readonly string[], routes: readonly ExpectedRoute[]): RouteReport => {
  const onPublicEntryPoint = (router: { entryPoints: string[]; using?: string[] | undefined }) =>
    effectiveEntryPoints(router).some((entryPoint) => publicPoints.includes(entryPoint));
  const foreign: string[] = [];
  const found = new Map<string, Router[]>();
  for (const router of view.routers.filter((candidate) => onPublicEntryPoint(candidate) && claims(normalizedRule(candidate.rule), hosts))) {
    const match = routes.flatMap((route) => hosts.filter((host) => isExpected(router, route, host)).map((host) => `${route.ingress} ${host}`))[0];
    if (match === undefined && !isTolerated(router)) foreign.push(`router ${router.name} (${normalizedRule(router.rule)})`);
    else if (match !== undefined) found.set(match, [...(found.get(match) ?? []), router]);
  }
  for (const router of view.tcpRouters.filter((candidate) => onPublicEntryPoint(candidate) && claims(normalizedRule(candidate.rule), hosts))) {
    foreign.push(`TCP router ${router.name} (${normalizedRule(router.rule)})`);
  }
  const missing: string[] = [];
  const shapes: RouteShape[] = [];
  for (const route of routes) {
    for (const host of hosts) {
      const routers = found.get(`${route.ingress} ${host}`) ?? [];
      if (routers.length > 1) foreign.push(`${String(routers.length)} routers for ${route.ingress} on ${host}`);
      if (routers.length === 0) missing.push(`${route.ingress} on ${host}`);
      shapes.push(...routers.map(routeShape));
    }
  }
  return { foreign, missing, shapes };
};

export const checkProbeShapes = (shapes: readonly RouteShape[]): RouteShape => {
  const [first] = shapes;
  if (first === undefined) refuse('traefik reports no router for the edge probe');
  if (shapes.some((shape) => JSON.stringify(shape) !== JSON.stringify(first))) {
    refuse(`the edge probe routers differ between hosts or traefik pods: ${JSON.stringify(shapes)}`);
  }
  if (JSON.stringify(first.entryPoints) !== JSON.stringify([APP_ENTRYPOINT]) || first.status !== 'enabled' || first.tls === null) {
    refuse(`the edge probe router is ${JSON.stringify(first)} instead of enabled with TLS on ${APP_ENTRYPOINT} only`);
  }
  if (first.middlewares.length > 0) {
    refuse(`the edge probe router runs middlewares ${first.middlewares.join(', ')}, which may rewrite the forwarding header`);
  }
  return first;
};

const conditionsSchema = z.object({
  metadata: z.object({ generation: z.number().optional() }).default({}),
  status: z.object({
    conditions: z.array(z.object({ type: z.string(), status: z.string(), observedGeneration: z.number().optional() })).default([]),
  }).default({}),
});

export const isReady = (resource: unknown, requireCurrentGeneration: boolean): boolean => {
  const parsed = conditionsSchema.safeParse(resource);
  if (!parsed.success) return false;
  const ready = parsed.data.status.conditions.find((condition) => condition.type === 'Ready');
  if (ready?.status !== 'True') return false;
  return !requireCurrentGeneration || (ready.observedGeneration !== undefined && ready.observedGeneration === parsed.data.metadata.generation);
};

export const leafFingerprint = (base64Bundle: string): string => {
  try {
    return new X509Certificate(Buffer.from(base64Bundle, 'base64')).fingerprint256;
  } catch {
    refuse(`Secret ${TLS_SECRET} holds no readable certificate`);
  }
};

const endpointSlicesSchema = z.object({
  items: z.array(z.object({
    ports: z.array(z.object({ port: z.number().optional() })).nullable().default([]),
    endpoints: z.array(z.object({
      addresses: z.array(z.string()),
      conditions: z.object({ ready: z.boolean().optional() }).default({}),
      targetRef: z.object({ kind: z.string(), name: z.string() }).optional(),
    })).nullable().default([]),
  })),
});
export type AppEndpoint = { address: string; pod: string };

export const readyAppEndpoints = (slices: unknown): AppEndpoint[] =>
  endpointSlicesSchema.parse(slices).items
    .filter((slice) => (slice.ports ?? []).some((port) => port.port === APP_PORT))
    .flatMap((slice) => (slice.endpoints ?? [])
      .filter((endpoint) => endpoint.conditions.ready === true && endpoint.targetRef?.kind === 'Pod')
      .flatMap((endpoint) => endpoint.addresses.map((address) => ({ address, pod: endpoint.targetRef?.name ?? '' }))));

export const APP_SETTINGS_PROBE = [
  "const fs = require('node:fs');",
  "const entries = (file) => fs.readFileSync(file, 'utf8').split('\\0').filter(Boolean);",
  "const environment = new Map(entries('/proc/1/environ').map((entry) => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)]));",
  "const keys = ['AUTH_TRUSTED_PROXY_HEADER', 'INTERNAL_ROUTES', 'DEPLOYMENT_EXPOSURE'];",
  "console.log(JSON.stringify({ command: entries('/proc/1/cmdline'), settings: Object.fromEntries(keys.map((key) => [key, environment.get(key) ?? null])) }));",
].join('\n');

const appSettingsSchema = z.object({
  command: z.array(z.string()),
  settings: z.object({ AUTH_TRUSTED_PROXY_HEADER: z.string().nullable(), INTERNAL_ROUTES: z.string().nullable(), DEPLOYMENT_EXPOSURE: z.string().nullable() }),
});

export const trustedHeader = (pod: string, output: string): string => {
  let answer: unknown = null;
  try {
    answer = JSON.parse(output.trim());
  } catch {
    refuse(`could not read the effective settings of the app process in pod ${pod}`);
  }
  const parsed = appSettingsSchema.safeParse(answer);
  if (!parsed.success) refuse(`could not read the effective settings of the app process in pod ${pod}`);
  if (JSON.stringify(parsed.data.command) !== JSON.stringify(APP_COMMAND)) {
    refuse(`process 1 in pod ${pod} is ${JSON.stringify(parsed.data.command)}, not the app server, so its settings are unknown`);
  }
  const { AUTH_TRUSTED_PROXY_HEADER: header, ...rest } = parsed.data.settings;
  for (const [key, expected] of Object.entries(EXPECTED_APP_SETTINGS)) {
    const actual = key === 'INTERNAL_ROUTES' ? rest.INTERNAL_ROUTES : rest.DEPLOYMENT_EXPOSURE;
    if (actual !== expected) refuse(`the app in pod ${pod} runs with ${key}=${actual ?? '(unset)'} instead of ${expected}`);
  }
  if (header === null || !/^[a-z0-9-]+$/u.test(header)) {
    refuse(`the app in pod ${pod} trusts no proxy header (${header ?? 'unset'}), so the edge observation would not apply to it`);
  }
  return header;
};

export const echoCases = (header: string) => [
  { name: `without ${header}`, headers: [] },
  { name: `with a forged ${header}`, headers: [`${header}: 198.51.100.77`] },
  { name: `with a forged ${header} chain`, headers: [`${header}: 198.51.100.77, 203.0.113.9`] },
  { name: `with repeated ${header} headers`, headers: [`${header}: 198.51.100.77`, `${header.toUpperCase()}: 203.0.113.9`] },
];

export const checkEcho = (body: string, header: string, client: string, label: string): void => {
  let answer: unknown = null;
  try {
    answer = JSON.parse(body);
  } catch {
    refuse(`the edge probe gave no readable answer ${label}`);
  }
  const parsed = z.object({ header: z.string(), values: z.array(z.string()) }).safeParse(answer);
  if (!parsed.success) refuse(`the edge probe gave no readable answer ${label}`);
  if (parsed.data.header !== header) refuse(`the edge probe observed ${parsed.data.header} instead of ${header} ${label}`);
  const seen = parsed.data.values;
  if (seen.length !== 1 || canonicalAddress(seen[0] ?? '') !== client) {
    refuse(`a request ${label} reached the backend with ${header} ${JSON.stringify(seen)} instead of exactly ${client}`);
  }
};

const outcomeSchema = z.enum(['connected', 'refused', 'timed out', 'failed']);
const reachabilitySchema = z.object({
  control: outcomeSchema,
  targets: z.array(z.object({ target: z.string(), outcome: outcomeSchema })).min(1),
});

export const checkReachability = (output: string): string[] => {
  let answer: unknown = null;
  try {
    answer = JSON.parse(output.trim().split('\n').at(-1) ?? '');
  } catch {
    refuse('the reachability probe gave no readable answer');
  }
  const parsed = reachabilitySchema.safeParse(answer);
  if (!parsed.success) refuse('the reachability probe gave no readable answer');
  if (parsed.data.control !== 'connected') refuse('the reachability probe could not reach cluster DNS, so a blocked app port proves nothing');
  const reached = parsed.data.targets.filter((target) => target.outcome === 'connected').map((target) => target.target);
  if (reached.length > 0) refuse(`a pod outside the together namespace reached ${reached.join(', ')}`);
  return parsed.data.targets.map((target) => `${target.target} ${target.outcome}`);
};

export const checkPolicyNames = (applied: readonly string[], rendered: readonly string[]): void => {
  const extra = applied.filter((name) => !rendered.includes(name));
  const missing = rendered.filter((name) => !applied.includes(name));
  if (extra.length > 0) refuse(`NetworkPolicy ${extra.join(', ')} is not part of the overlay and may admit other clients to the app port`);
  if (missing.length > 0) refuse(`NetworkPolicy ${missing.join(', ')} is rendered but not applied`);
};

const manifestSchema = z.object({ kind: z.string(), metadata: z.object({ name: z.string() }).passthrough() }).passthrough();
type Manifest = z.infer<typeof manifestSchema>;
export const parseManifests = (yaml: string): Manifest[] =>
  parseAllDocuments(yaml).map((document) => document.toJSON()).filter((value) => value !== null).map((value) => manifestSchema.parse(value));
const objectKey = (manifest: Manifest) => `${manifest.kind}/${manifest.metadata.name}`;
export const toYaml = (manifests: readonly unknown[]): string => manifests.map((manifest) => stringify(manifest)).join('---\n');
const select = (manifests: readonly Manifest[], keys: readonly string[]): Manifest[] => keys.map((key) => {
  const manifest = manifests.find((candidate) => objectKey(candidate) === key);
  if (manifest === undefined) refuse(`the render lacks ${key}`);
  return manifest;
});

export const renderedSite = (manifests: readonly Manifest[]): { baseDomain: string; image: string } => {
  const site = z.object({ data: z.object({ APP_BASE_DOMAIN: z.string().min(1) }) })
    .parse(manifests.find((manifest) => objectKey(manifest) === 'ConfigMap/together-site-config'));
  const app = z.object({ spec: z.object({ template: z.object({ spec: z.object({ containers: z.array(z.object({ image: z.string() })).min(1) }) }) }) })
    .parse(manifests.find((manifest) => objectKey(manifest) === 'Deployment/together-app'));
  return { baseDomain: site.data.APP_BASE_DOMAIN, image: app.spec.template.spec.containers[0]?.image ?? '' };
};
export const publicHosts = (baseDomain: string) => [baseDomain, `acme.${baseDomain}`, `start.${baseDomain}`];

type IngressRoute = { host: string; path: string; pathType: 'Prefix' | 'Exact'; service: string };
const routedIngress = (name: string, labels: Record<string, string>, annotations: Record<string, string>, routes: readonly IngressRoute[]) => ({
  apiVersion: 'networking.k8s.io/v1',
  kind: 'Ingress',
  metadata: { name, namespace: NAMESPACE, labels, annotations: { ...TLS_ONLY_ANNOTATIONS, ...annotations } },
  spec: {
    ingressClassName: 'traefik',
    tls: [{ hosts: routes.map((route) => route.host), secretName: TLS_SECRET }],
    rules: routes.map((route) => ({
      host: route.host,
      http: { paths: [{ path: route.path, pathType: route.pathType, backend: { service: { name: route.service, port: { name: 'http' } } } }] },
    })),
  },
});

export type Proof = { cluster: string; verifiedAt: Date };
export const publicIngress = (hosts: readonly string[], proof: Proof) => routedIngress(
  PUBLIC_INGRESS,
  { 'app.kubernetes.io/name': 'together-app', 'app.kubernetes.io/part-of': 'together' },
  {
    'togethercommunity.app/edge-verified-at': proof.verifiedAt.toISOString().replace(/\.\d{3}Z$/u, 'Z'),
    'togethercommunity.app/edge-verified-cluster': proof.cluster,
  },
  hosts.map((host) => ({ host, path: '/', pathType: 'Prefix', service: 'together-app' })),
);

const hardenedPod = { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } };
const hardenedContainer = { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } };
const ECHO_SERVER = [
  'const header = process.env.OBSERVED_HEADER;',
  "require('node:http').createServer((request, response) => {",
  '  const values = [];',
  '  for (let index = 0; index < request.rawHeaders.length; index += 2) {',
  '    if (request.rawHeaders[index].toLowerCase() === header) values.push(request.rawHeaders[index + 1]);',
  '  }',
  "  response.setHeader('content-type', 'application/json');",
  '  response.end(JSON.stringify({ header, values }));',
  '}).listen(8080);',
].join('\n');

export const probeLabels = (nonce: string) => ({ 'app.kubernetes.io/name': 'together-edge-probe', [PROBE_LABEL]: nonce });

export const echoProbe = (nonce: string, image: string, hosts: readonly string[], header: string) => {
  const name = `together-edge-probe-${nonce}`;
  const labels = probeLabels(nonce);
  const metadata = { name, namespace: NAMESPACE, labels };
  const path = `/.well-known/together-edge-probe/${nonce}`;
  const manifests = [
    {
      apiVersion: 'v1', kind: 'Pod', metadata,
      spec: {
        activeDeadlineSeconds: ECHO_DEADLINE_SECONDS,
        automountServiceAccountToken: false,
        restartPolicy: 'Never',
        securityContext: hardenedPod,
        containers: [{
          name: 'echo', image, command: ['node', '-e', ECHO_SERVER],
          env: [{ name: 'OBSERVED_HEADER', value: header }],
          ports: [{ name: 'http', containerPort: 8080 }],
          readinessProbe: { tcpSocket: { port: 8080 }, periodSeconds: 2 },
          resources: { requests: { cpu: '10m', memory: '32Mi' }, limits: { cpu: '100m', memory: '64Mi' } },
          securityContext: hardenedContainer,
        }],
      },
    },
    { apiVersion: 'v1', kind: 'Service', metadata, spec: { selector: labels, ports: [{ name: 'http', port: 8080, targetPort: 8080 }] } },
    {
      apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata,
      spec: { podSelector: { matchLabels: labels }, policyTypes: ['Ingress'], ingress: [{ from: [TRAEFIK_PODS], ports: [{ protocol: 'TCP', port: 8080 }] }] },
    },
    routedIngress(name, labels, {}, hosts.map((host) => ({ host, path, pathType: 'Exact', service: name }))),
  ];
  return { name, path, yaml: toYaml(manifests), route: expectedRoute(name, hosts, path, 'Exact') };
};

export const REACHABILITY_PROBE = [
  "const net = require('node:net');",
  'const reach = (target) => new Promise((resolve) => {',
  "  const separator = target.lastIndexOf(':');",
  "  const host = target.slice(0, separator).replace(/^\\[|\\]$/g, '');",
  '  const socket = net.connect({ host, port: Number(target.slice(separator + 1)), timeout: 3000 });',
  "  socket.on('connect', () => { socket.destroy(); resolve('connected'); });",
  "  socket.on('timeout', () => { socket.destroy(); resolve('timed out'); });",
  "  socket.on('error', (error) => resolve(error.code === 'ECONNREFUSED' ? 'refused' : 'failed'));",
  '});',
  '(async () => {',
  "  const control = await reach('kube-dns.kube-system.svc.cluster.local:53');",
  '  const targets = [];',
  '  for (const target of process.argv.slice(1)) targets.push({ target, outcome: await reach(target) });',
  '  console.log(JSON.stringify({ control, targets }));',
  '})();',
].join('\n');

const traefikPodsSchema = z.object({
  items: z.array(z.object({
    metadata: z.object({ name: z.string() }),
    spec: z.object({ containers: z.array(z.object({ ports: z.array(z.object({ name: z.string().optional(), containerPort: z.number() })).default([]) })) }),
    status: z.object({ phase: z.string().optional() }).default({}),
  })),
});

const retry = async (tools: Tools, attempts: number, attempt: () => boolean | Promise<boolean>): Promise<boolean> => {
  for (let index = 0; index < attempts; index += 1) {
    if (await attempt()) return true;
    await tools.sleep(5000);
  }
  return false;
};

type Cleanup = { name: string; run: () => string | null };

export const publish = async (options: PublishOptions, tools: Tools, overlay: string): Promise<void> => {
  const kubectl = (args: readonly string[], input?: string) => tools.run('kubectl', ['--context', options.context, ...args], input);
  const manualRemoval = `kubectl --context ${options.context} -n ${NAMESPACE} delete ingress ${PUBLIC_INGRESS}`;
  const unpublish = (): 'removed' | 'absent' | 'failed' => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const deleted = kubectl(['-n', NAMESPACE, 'delete', 'ingress', PUBLIC_INGRESS, '--ignore-not-found', '--request-timeout=30s']);
      const left = kubectl(['-n', NAMESPACE, 'get', 'ingress', PUBLIC_INGRESS, '--ignore-not-found', '-o', 'name', '--request-timeout=30s']);
      if (deleted.status === 0 && left.status === 0 && left.stdout.trim() === '') return deleted.stdout.trim() === '' ? 'absent' : 'removed';
    }
    return 'failed';
  };
  const unpublishCleanup: Cleanup = {
    name: 'public Ingress',
    run: () => ({
      removed: 'The public Ingress was removed.',
      absent: 'No public Ingress exists.',
      failed: `The public Ingress could NOT be removed and may still serve the app; remove it by hand: ${manualRemoval}`,
    })[unpublish()],
  };
  const cleanups: Cleanup[] = [unpublishCleanup];
  const cleanUp = (): string[] => cleanups.splice(0).reverse().flatMap((cleanup) => {
    const note = cleanup.run();
    return note === null ? [] : [note];
  });
  const removing = (name: string, args: readonly string[], input?: string): Cleanup => ({
    name,
    run: () => kubectl(args, input).status === 0 ? null : `The ${name} could not be removed; its pod stops at its deadline and the next run removes the rest.`,
  });
  const release = tools.onInterrupt(cleanUp);

  const json = (args: readonly string[], what: string): unknown => {
    const result = kubectl([...args, '-o', 'json']);
    if (result.status !== 0) refuse(`could not read ${what}: ${result.stderr.trim()}`);
    return JSON.parse(result.stdout);
  };
  const apply = (yaml: string, what: string) => {
    const result = kubectl(['apply', '-f', '-'], yaml);
    if (result.status !== 0) refuse(`could not apply ${what}: ${result.stderr.trim()}`);
  };
  const traefikApi = <S extends z.ZodTypeAny>(pod: string, port: number, path: string, schema: S): z.infer<S> => {
    const result = kubectl(['get', '--raw', `/api/v1/namespaces/kube-system/pods/${pod}:${String(port)}/proxy${path}`]);
    if (result.status !== 0) {
      refuse(`traefik pod ${pod} does not serve its API at ${path} on its internal entry point, so its effective configuration cannot be checked: ${result.stderr.trim()}`);
    }
    const parsed = schema.safeParse(JSON.parse(result.stdout));
    if (!parsed.success) refuse(`traefik pod ${pod} answered ${path} in an unknown shape`);
    return parsed.data;
  };

  let failure: unknown = null;
  try {
    const render = tools.run('kubectl', ['kustomize', overlay]);
    if (render.status !== 0) refuse(`could not render ${overlay}: ${render.stderr.trim()}`);
    const manifests = parseManifests(render.stdout);
    const { baseDomain, image } = renderedSite(manifests);
    const hosts = publicHosts(baseDomain);
    const cluster = z.object({ metadata: z.object({ uid: z.string().min(1) }) }).parse(json(['get', 'namespace', 'kube-system'], 'the cluster identity')).metadata.uid;
    tools.log(`Publishing ${baseDomain} on cluster ${cluster} (context ${options.context})`);

    const earlier = unpublish();
    if (earlier === 'failed') refuse('the public Ingress of an earlier run could not be removed before the checks');
    if (earlier === 'removed') tools.log('Removed the public Ingress of an earlier run; it returns only if every check below passes');
    for (const [namespace, kinds] of [[NAMESPACE, 'pod,service,networkpolicy,ingress'], ['default', 'pod']] as const) {
      const swept = kubectl(['-n', namespace, 'delete', kinds, '-l', PROBE_LABEL, '--ignore-not-found', '--wait=false', '-o', 'name']);
      if (swept.status !== 0) refuse(`could not remove probes of earlier runs: ${swept.stderr.trim()}`);
      const removed = swept.stdout.trim().split('\n').filter(Boolean);
      if (removed.length > 0) tools.log(`Removed probes of earlier runs in ${namespace}: ${removed.join(', ')}`);
    }

    const service = traefikService(json(['-n', 'kube-system', 'get', 'service', 'traefik'], 'the traefik Service'));
    checkClientAddresses(options, [...service.addresses, ...nodeAddresses(json(['get', 'nodes'], 'the cluster nodes'))]);
    const records = await Promise.all(hosts.map(async (host) => ({ host, a: await tools.resolve(host, 'A'), aaaa: await tools.resolve(host, 'AAAA') })));
    const edge = edgeAddresses(records, service.addresses, options.clientIpv6);
    const clientFor = (address: string) => isIP(address) === 6 ? options.clientIpv6 ?? '' : options.clientIpv4;

    const traefikPods = traefikPodsSchema.parse(json(['-n', 'kube-system', 'get', 'pods', '-l', 'app.kubernetes.io/name=traefik'], 'the traefik pods')).items
      .filter((pod) => pod.status.phase === 'Running')
      .map((pod) => ({ name: pod.metadata.name, port: pod.spec.containers.flatMap((container) => container.ports).find((port) => port.name === 'traefik')?.containerPort }));
    if (traefikPods.length === 0) refuse('no running traefik pod carries app.kubernetes.io/name=traefik');
    const readTraefik = (): TraefikView[] => traefikPods.map(({ name, port }) => {
      if (port === undefined) refuse(`traefik pod ${name} has no port named traefik for its internal entry point`);
      return {
        pod: name,
        entryPoints: traefikApi(name, port, '/api/entrypoints', z.array(entryPointSchema)),
        routers: traefikApi(name, port, '/api/http/routers', z.array(routerSchema)),
        tcpRouters: traefikApi(name, port, '/api/tcp/routers', z.array(tcpRouterSchema)),
      };
    });
    const routeReports = (routes: readonly ExpectedRoute[]) => readTraefik().map((view) => {
      const problems = entryPointTrustProblems(view.entryPoints.find((entryPoint) => entryPoint.name === APP_ENTRYPOINT));
      if (problems.length > 0) refuse(`traefik pod ${view.pod}: ${problems.join('; ')}`);
      const report = inspectRoutes(view, publicEntryPoints(view, service), hosts, routes);
      if (report.foreign.length > 0) refuse(`traefik pod ${view.pod} serves the public hosts through ${report.foreign.join(', ')}`);
      return report;
    });
    routeReports([]);

    if (!isReady(json(['get', 'clusterissuer', 'letsencrypt'], 'ClusterIssuer letsencrypt'), false)) refuse('ClusterIssuer letsencrypt is not Ready');
    apply(toYaml(select(manifests, TLS_OBJECTS)), 'the certificate and its HTTP-01 solver policy');
    const certificateReady = await retry(tools, 120, () =>
      isReady(json(['-n', NAMESPACE, 'get', 'certificate', 'together-app-tls'], 'Certificate together-app-tls'), true));
    if (!certificateReady) refuse('Certificate together-app-tls did not become Ready, so nothing is published');
    const issued = kubectl(['-n', NAMESPACE, 'get', 'secret', TLS_SECRET, '-o', 'jsonpath={.data.tls\\.crt}']);
    if (issued.status !== 0) refuse(`could not read the certificate in Secret ${TLS_SECRET}: ${issued.stderr.trim()}`);
    const issuedLeaf = leafFingerprint(issued.stdout.trim());

    const appEndpoints = readyAppEndpoints(json(['-n', NAMESPACE, 'get', 'endpointslices', '-l', 'kubernetes.io/service-name=together-app'], 'the app endpoints'));
    if (appEndpoints.length === 0) refuse(`Service together-app has no ready endpoint on port ${String(APP_PORT)}, so a blocked probe would prove nothing`);
    const headers = new Set<string>();
    for (const pod of [...new Set(appEndpoints.map((endpoint) => endpoint.pod))]) {
      const exec = (script: string) => kubectl(['-n', NAMESPACE, 'exec', `pod/${pod}`, '-c', 'app', '--', 'node', '-e', script]);
      if (exec(`fetch('http://127.0.0.1:${String(APP_PORT)}/api/health').then((r) => process.exit(r.status === 200 ? 0 : 1), () => process.exit(1))`).status !== 0) {
        refuse(`the app in pod ${pod} does not answer its own health check, so a blocked probe would prove nothing`);
      }
      const settings = exec(APP_SETTINGS_PROBE);
      if (settings.status !== 0) refuse(`could not read the effective settings of the app process in pod ${pod}: ${settings.stderr.trim()}`);
      headers.add(trustedHeader(pod, settings.stdout));
    }
    const [header] = [...headers];
    if (header === undefined || headers.size !== 1) refuse(`the app pods trust different proxy headers: ${[...headers].join(', ')}`);
    const cases = echoCases(header);

    const nonce = randomBytes(6).toString('hex');
    const probe = echoProbe(nonce, image, hosts, header);
    const removeProbe = removing('edge probe', ['delete', '--ignore-not-found', '--wait=false', '-f', '-'], probe.yaml);
    cleanups.push(removeProbe);
    apply(probe.yaml, 'the edge probe');
    if (kubectl(['-n', NAMESPACE, 'wait', '--for=condition=Ready', `pod/${probe.name}`, '--timeout=180s']).status !== 0) refuse('the edge probe did not become ready');
    let probeShapes: RouteShape[] = [];
    if (!await retry(tools, 24, () => {
      const reports = routeReports([probe.route]);
      probeShapes = reports.flatMap((report) => report.shapes);
      return reports.every((report) => report.missing.length === 0);
    })) refuse('traefik did not pick up the edge probe routers');
    const probeShape = checkProbeShapes(probeShapes);
    for (const { host, addresses } of edge) {
      for (const address of addresses) {
        for (const echoCase of cases) {
          const label = `${echoCase.name} through ${host} at ${address}`;
          let body = '';
          await retry(tools, 12, () => {
            const response = tools.run('curl', [
              '--silent', '--show-error', '--fail', '--max-time', '10', '--proto', '=https',
              '--resolve', `${host}:443:${urlHost(address)}`,
              ...echoCase.headers.flatMap((line) => ['--header', line]),
              `https://${host}${probe.path}`,
            ]);
            body = response.status === 0 ? response.stdout : '';
            return body !== '';
          });
          checkEcho(body, header, clientFor(address), label);
        }
      }
    }
    if (removeProbe.run() !== null) refuse('the edge probe could not be removed');
    cleanups.splice(cleanups.indexOf(removeProbe), 1);

    const reachProbe = `together-reach-probe-${nonce}`;
    const removeReachProbe = removing('reachability probe', ['-n', 'default', 'delete', 'pod', reachProbe, '--ignore-not-found', '--wait=false']);
    cleanups.push(removeReachProbe);
    const reach = kubectl(['-n', 'default', 'run', reachProbe, `--image=${image}`, '--restart=Never', '--rm', '-i', '--quiet',
      `--labels=${PROBE_LABEL}=${nonce}`, '--pod-running-timeout=3m',
      '--overrides', JSON.stringify({ spec: { activeDeadlineSeconds: REACH_DEADLINE_SECONDS, automountServiceAccountToken: false, securityContext: hardenedPod } }),
      '--command', '--', 'node', '-e', REACHABILITY_PROBE,
      `together-app.${NAMESPACE}.svc.cluster.local:${String(APP_PORT)}`,
      ...appEndpoints.map((endpoint) => `${urlHost(endpoint.address)}:${String(APP_PORT)}`)]);
    if (reach.status !== 0) refuse(`the reachability probe did not run: ${reach.stderr.trim()}`);
    tools.log(`App port from outside the namespace: ${checkReachability(reach.stdout).join(', ')}`);
    if (removeReachProbe.run() !== null) refuse('the reachability probe could not be removed');
    cleanups.splice(cleanups.indexOf(removeReachProbe), 1);

    const renderedPolicies = manifests.filter((manifest) => manifest.kind === 'NetworkPolicy');
    const appliedPolicies = z.object({ items: z.array(z.object({ metadata: z.object({ name: z.string() }) })) })
      .parse(json(['-n', NAMESPACE, 'get', 'networkpolicy'], 'the applied NetworkPolicies')).items.map((item) => item.metadata.name);
    checkPolicyNames(appliedPolicies, renderedPolicies.map((manifest) => manifest.metadata.name));
    const diff = kubectl(['diff', '-f', '-'], toYaml(renderedPolicies));
    if (diff.status === 1) refuse(`the applied NetworkPolicies differ from the overlay:\n${diff.stdout}`);
    if (diff.status !== 0) refuse(`could not compare the applied NetworkPolicies: ${diff.stderr.trim()}`);

    apply(toYaml([publicIngress(hosts, { cluster, verifiedAt: tools.now() })]), 'the public Ingress');
    const appRoute = expectedRoute(PUBLIC_INGRESS, hosts, '/', 'Prefix');
    let appShapes: RouteShape[] = [];
    if (!await retry(tools, 24, () => {
      const reports = routeReports([appRoute]);
      appShapes = reports.flatMap((report) => report.shapes);
      return reports.every((report) => report.missing.length === 0);
    })) refuse('traefik did not pick up the public Ingress');
    const drifted = appShapes.filter((shape) => JSON.stringify(shape) !== JSON.stringify(probeShape));
    if (drifted.length > 0) refuse(`the app routers ${JSON.stringify(drifted)} differ from the observed probe router ${JSON.stringify(probeShape)}`);

    for (const { host, addresses } of edge) {
      for (const address of addresses) {
        const where = `${host} at ${address}`;
        const https = (path: string, extra: readonly string[] = []) => tools.run('curl', [
          '--silent', '--max-time', '10', '--proto', '=https', '--output', '/dev/null', '--write-out', '%{http_code}',
          '--resolve', `${host}:443:${urlHost(address)}`, ...extra, `https://${host}${path}`,
        ]).stdout.trim();
        if (!await retry(tools, 12, async () => https('/api/health') === '200' && await tools.servedCertificate(host, address).then((leaf) => leaf === issuedLeaf, () => false))) {
          refuse(`${where} does not answer /api/health over HTTPS with the certificate issued into Secret ${TLS_SECRET}`);
        }
        const plain = tools.run('curl', ['--silent', '--max-time', '10', '--output', '/dev/null', '--write-out', '%{http_code}',
          '--resolve', `${host}:80:${urlHost(address)}`, `http://${host}/api/health`]).stdout.trim();
        if (/^2/u.test(plain)) refuse(`${where} serves the app over plain HTTP`);
        for (const echoCase of cases) {
          const status = https('/api/internal/secret-fingerprints', echoCase.headers.flatMap((line) => ['--header', line]));
          if (status !== '404') refuse(`${where} answers /api/internal/ ${echoCase.name} with ${status} instead of 404`);
        }
      }
    }
    cleanups.splice(cleanups.indexOf(unpublishCleanup), 1);
    tools.log(`Published ${hosts.join(', ')}`);
  } catch (cause) {
    failure = cause;
  } finally {
    release();
  }
  const notes = cleanUp();
  if (failure === null) {
    for (const note of notes) tools.log(note);
    return;
  }
  const reason = failure instanceof Error ? failure.message : String(failure);
  throw new EdgeRefusal([reason.replace(/\.?$/u, '.'), ...notes].join(' '));
};

const resolver = new Resolver();
const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;
const systemTools: Tools = {
  run: (program, args, input) => {
    const result = spawnSync(program, args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
    return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr || (result.error?.message ?? '') };
  },
  resolve: async (host, type) => {
    try {
      return type === 'A' ? await resolver.resolve4(host) : await resolver.resolve6(host);
    } catch (cause) {
      if (cause instanceof Error && 'code' in cause && ['ENODATA', 'ENOTFOUND'].includes(String(cause.code))) return [];
      throw cause;
    }
  },
  servedCertificate: (host, address) => new Promise((resolve, reject) => {
    const socket = connect({ host: address, port: 443, servername: host, timeout: 10_000 }, () => {
      const leaf = socket.getPeerCertificate().fingerprint256;
      socket.end();
      resolve(leaf);
    });
    socket.on('error', reject);
    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error(`TLS to ${address} timed out`));
    });
  }),
  sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  now: () => new Date(),
  log: (message) => process.stdout.write(`${message}\n`),
  onInterrupt: (cleanUp) => {
    const handlers = Object.entries(SIGNAL_EXIT_CODES).map(([signal, code]) => {
      const handler = () => {
        process.stderr.write(`Not published: interrupted by ${signal}. ${cleanUp().join(' ')}\n`);
        process.exit(code);
      };
      process.once(signal, handler);
      return () => process.off(signal, handler);
    });
    return () => {
      for (const off of handlers) off();
    };
  },
};

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  const overlay = join(import.meta.dirname, '../../deploy/k8s/overlays/staging-public');
  const run = async () => publish(parseArguments(process.argv.slice(2)), systemTools, overlay);
  run().then(() => {
    process.exitCode = 0;
  }, (cause: unknown) => {
    process.stderr.write(`Not published: ${cause instanceof Error ? cause.message : String(cause)}\n`);
    process.exitCode = 1;
  });
}
