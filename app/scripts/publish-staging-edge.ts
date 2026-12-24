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
export const KUBECTL_REQUEST_TIMEOUT = '--request-timeout=30s';
export const COMMAND_DEADLINE_MS = 90_000;
export const TIMED_OUT = 124;
export const DIRECT_CURL = ['--disable', '--noproxy', '*'] as const;
export const TRAEFIK_NOT_FOUND = '404 page not found\n';
const PLAIN_WRITE_OUT = '\n%{http_code} %{redirect_url}';
const PAGE_SIZE = 100;
const PAGE_LIMIT = 6400;
const SNAPSHOT_ATTEMPTS = 3;
const PAST_LAST_PAGE = /^Error from server \(BadRequest\):/u;
const ALREADY_EXISTS = /^Error from server \(AlreadyExists\):/u;
const REMOVAL_CHECKS = 30;
const REMOVAL_PAUSE_MS = 2000;
const SOLVER_NAME = /^cm-acme-http-solver-[a-z0-9]+$/u;
const SOLVER_PORT = 8089;
const PROBE_NONCE = /^[0-9a-f]{12}$/u;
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
  pause(milliseconds: number): void;
  now(): Date;
  log(message: string): void;
  onInterrupt(cleanUp: () => readonly string[]): () => void;
};
export type PublishOptions = { context: string; cluster: string; clientIpv4: string; clientIpv6: string | null };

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
    if (!['--context', '--cluster', '--client-ipv4', '--client-ipv6'].includes(flag) || value === undefined || values.has(flag)) {
      refuse('usage: publish-staging-edge.ts --context <kube-context> --cluster <kube-system namespace UID> --client-ipv4 <address> [--client-ipv6 <address>]');
    }
    values.set(flag, value);
  }
  const context = values.get('--context') ?? '';
  const cluster = values.get('--cluster') ?? '';
  const clientIpv4 = values.get('--client-ipv4') ?? '';
  const clientIpv6 = values.get('--client-ipv6') ?? null;
  if (context === '') refuse('--context must name the kube context of the staging cluster');
  if (cluster === '') refuse('--cluster must be the recorded UID of the kube-system namespace of the staging cluster');
  if (isIP(clientIpv4) !== 4) refuse('--client-ipv4 must be the public IPv4 address this machine connects from');
  if (clientIpv6 !== null && isIP(clientIpv6) !== 6) refuse('--client-ipv6 must be the public IPv6 address this machine connects from');
  return { context, cluster, clientIpv4, clientIpv6: clientIpv6 === null ? null : canonicalAddress(clientIpv6) };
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

const nodeSchema = z.object({ metadata: z.object({ name: z.string().min(1) }), status: z.unknown() });
const nodeStatusSchema = z.object({ addresses: z.array(z.object({ address: z.string() })) });
export const nodeAddresses = (nodes: unknown): string[] =>
  z.object({ items: z.array(nodeSchema) }).parse(nodes).items.flatMap((node) => {
    const addresses = (nodeStatusSchema.safeParse(node.status).data?.addresses ?? []).map((entry) => entry.address).filter((address) => isIP(address) !== 0);
    if (addresses.length === 0) {
      refuse(`node ${node.metadata.name} reports no IP address, so a client address equal to one of its addresses could not be recognised`);
    }
    return addresses.map(canonicalAddress);
  });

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
  name: z.string().min(1),
  address: z.string().min(1),
  forwardedHeaders: trustSchema,
  proxyProtocol: trustSchema.optional(),
}).passthrough();
const routerSchema = z.object({
  name: z.string().min(1),
  provider: z.string().min(1),
  rule: z.string().min(1),
  service: z.string().min(1),
  entryPoints: z.array(z.string()).optional(),
  using: z.array(z.string()).optional(),
  middlewares: z.array(z.string()).optional(),
  tls: z.unknown().optional(),
  status: z.string().min(1),
}).passthrough();
const tcpRouterSchema = z.object({
  name: z.string().min(1),
  rule: z.string().min(1),
  entryPoints: z.array(z.string()).optional(),
  using: z.array(z.string()).optional(),
}).passthrough();
const routerCountSchema = z.object({ routers: z.object({ total: z.number().int().nonnegative() }) });
const overviewSchema = z.object({ http: routerCountSchema, tcp: routerCountSchema });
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
type Routed = { name: string; entryPoints?: string[] | undefined; using?: string[] | undefined };
const entryPointsOf = (router: Routed): string[] => {
  const entryPoints = router.using ?? router.entryPoints ?? [];
  if (entryPoints.length === 0) refuse(`traefik reports no entry point for router ${router.name}, so where it serves is unknown`);
  return entryPoints;
};

export type ExpectedRoute = { ingress: string; service: string; rules: Map<string, string> };
export const expectedRoute = (ingress: string, hosts: readonly string[], path: string, pathType: 'Prefix' | 'Exact'): ExpectedRoute => ({
  ingress,
  service: `${NAMESPACE}-${ingress}-http`,
  rules: new Map(hosts.map((host) => [host, ingressRule(host, path, pathType)])),
});
const isExpected = (router: Router, route: ExpectedRoute, host: string) =>
  router.provider === 'kubernetes'
  && router.name.startsWith(`${NAMESPACE}-${route.ingress}-`)
  && router.service.replace(/@kubernetes$/u, '') === route.service
  && normalizedRule(router.rule) === route.rules.get(host);

const ownerSchema = z.object({ apiVersion: z.string(), kind: z.string(), name: z.string(), uid: z.string() });
const solverIngressSchema = z.object({
  metadata: z.object({ name: z.string(), ownerReferences: z.array(ownerSchema).default([]) }),
  spec: z.object({
    rules: z.array(z.object({
      host: z.string(),
      http: z.object({ paths: z.array(z.object({
        path: z.string(),
        pathType: z.string(),
        backend: z.object({ service: z.object({ name: z.string(), port: z.object({ number: z.number() }) }) }),
      })) }),
    })),
  }),
});
const challengeSchema = z.object({
  metadata: z.object({ name: z.string(), uid: z.string() }),
  spec: z.object({ type: z.string(), dnsName: z.string(), token: z.string(), issuerRef: z.object({ name: z.string(), kind: z.string() }) }),
});
const itemsSchema = z.object({ items: z.array(z.unknown()) });
const parsedItems = <S extends z.ZodTypeAny>(list: unknown, schema: S): z.infer<S>[] =>
  itemsSchema.parse(list).items.flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
type Challenge = z.infer<typeof challengeSchema>;
type SolverIngress = z.infer<typeof solverIngressSchema>;

const isOurChallenge = (challenge: Challenge, hosts: readonly string[]) =>
  challenge.spec.type === 'HTTP-01'
  && hosts.includes(challenge.spec.dnsName)
  && challenge.spec.issuerRef.name === 'letsencrypt'
  && challenge.spec.issuerRef.kind === 'ClusterIssuer';

const solverRoute = (ingress: SolverIngress, challenges: readonly Challenge[]): ExpectedRoute | null => {
  const [owner, ...otherOwners] = ingress.metadata.ownerReferences;
  if (!SOLVER_NAME.test(ingress.metadata.name) || owner === undefined || otherOwners.length > 0) return null;
  if (owner.apiVersion !== 'acme.cert-manager.io/v1' || owner.kind !== 'Challenge') return null;
  const challenge = challenges.find((candidate) => candidate.metadata.uid === owner.uid && candidate.metadata.name === owner.name);
  const [rule, ...otherRules] = ingress.spec.rules;
  const [path, ...otherPaths] = rule?.http.paths ?? [];
  if (challenge === undefined || rule === undefined || path === undefined || otherRules.length > 0 || otherPaths.length > 0) return null;
  const backend = path.backend.service;
  if (rule.host !== challenge.spec.dnsName || path.path !== `/.well-known/acme-challenge/${challenge.spec.token}`) return null;
  if (!SOLVER_NAME.test(backend.name) || backend.port.number !== SOLVER_PORT) return null;
  return {
    ingress: ingress.metadata.name,
    service: `${NAMESPACE}-${backend.name}-${String(SOLVER_PORT)}`,
    rules: new Map([[rule.host, ingressRule(rule.host, path.path, path.pathType === 'Exact' ? 'Exact' : 'Prefix')]]),
  };
};

export const acmeSolverRoutes = (ingresses: unknown, challenges: unknown, hosts: readonly string[]): ExpectedRoute[] => {
  const live = parsedItems(challenges, challengeSchema).filter((challenge) => isOurChallenge(challenge, hosts));
  return parsedItems(ingresses, solverIngressSchema).flatMap((ingress) => solverRoute(ingress, live) ?? []);
};

export type RouteShape = { entryPoints: string[]; middlewares: string[]; tls: unknown; status: string };
export const routeShape = (router: Router): RouteShape => ({
  entryPoints: [...entryPointsOf(router)].sort(),
  middlewares: router.middlewares ?? [],
  tls: router.tls ?? null,
  status: router.status,
});

export type RouteReport = { foreign: string[]; missing: string[]; shapes: RouteShape[] };
export const inspectRoutes = (
  view: TraefikView,
  publicPoints: readonly string[],
  hosts: readonly string[],
  routes: readonly ExpectedRoute[],
  tolerated: readonly ExpectedRoute[],
): RouteReport => {
  const servesPublicHosts = (router: Routed & { rule: string }) =>
    claims(normalizedRule(router.rule), hosts) && entryPointsOf(router).some((entryPoint) => publicPoints.includes(entryPoint));
  const foreign: string[] = [];
  const found = new Map<string, Router[]>();
  for (const router of view.routers.filter(servesPublicHosts)) {
    const match = routes.flatMap((route) => hosts.filter((host) => isExpected(router, route, host)).map((host) => `${route.ingress} ${host}`))[0];
    if (match !== undefined) found.set(match, [...(found.get(match) ?? []), router]);
    else if (!tolerated.some((route) => hosts.some((host) => isExpected(router, route, host)))) foreign.push(`router ${router.name} (${normalizedRule(router.rule)})`);
  }
  for (const router of view.tcpRouters.filter(servesPublicHosts)) {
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

export const DEMO_PASSWORD_CHECK = ['node', '--max-old-space-size=48', 'adapters/db/demo-password-check.js'] as const;
export const DEMO_PASSWORD_REMEDY = 'run the smoke-tenant reseed with configured passwords (see "Reseeding the smoke tenant" in app/docs/observability.md), then publish again';
const demoPasswordAnswerSchema = z.strictObject({ command: z.array(z.string()), count: z.number().int().nonnegative().nullable() });

const checkDemoPasswordAccounts = (pod: string, result: CommandResult): void => {
  const unproven = (problem: string): never =>
    refuse(`${problem}, so it is not established that no seeded account accepts the shared demo password; ${DEMO_PASSWORD_REMEDY}`);
  const check = `the demo password check in pod ${pod}`;
  if (result.status === TIMED_OUT) unproven(`${check} did not finish within ${String(COMMAND_DEADLINE_MS / 1000)} s`);
  if (result.status !== 0) unproven(`${check} exited with status ${String(result.status)}`);
  let answer: unknown = null;
  try {
    answer = JSON.parse(result.stdout.trim());
  } catch {
    unproven(`${check} gave no readable answer`);
  }
  const parsed = demoPasswordAnswerSchema.safeParse(answer);
  if (!parsed.success) return unproven(`${check} gave no readable answer`);
  if (JSON.stringify(parsed.data.command) !== JSON.stringify(APP_COMMAND)) unproven(`process 1 in pod ${pod} was not the app server during ${check}`);
  if (parsed.data.count === null) return unproven(`the app process in pod ${pod} has no DATABASE_URL`);
  if (parsed.data.count > 0) {
    refuse(`${String(parsed.data.count)} seeded accounts in the database of the app in pod ${pod} accept the shared demo password; ${DEMO_PASSWORD_REMEDY}`);
  }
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

const REDIRECT_CODES = ['301', '302', '307', '308'];
export const plainHttpArguments = (host: string, address: string): string[] => [
  '--silent', '--show-error', '--max-time', '10', '--proto', '=http', '--write-out', PLAIN_WRITE_OUT,
  '--resolve', `${host}:80:${urlHost(address)}`, `http://${host}/api/health`,
];

export const checkPlainHttp = (result: CommandResult, host: string, where: string): string => {
  if (result.status !== 0) refuse(`${where} gave no HTTP answer over plain HTTP (curl exit ${String(result.status)}: ${result.stderr.trim()})`);
  const split = result.stdout.lastIndexOf('\n');
  const body = split < 0 ? '' : result.stdout.slice(0, split);
  const [code = '', location = ''] = result.stdout.slice(split + 1).split(' ');
  if (code === '404' && body === TRAEFIK_NOT_FOUND) return 'the edge answers 404 itself';
  if (REDIRECT_CODES.includes(code) && [`https://${host}/api/health`, `https://${host}:443/api/health`].includes(location)) {
    return `${code} redirect to https://${host}/api/health`;
  }
  const answer = location === '' ? code : `${code} to ${location}`;
  refuse(`${where} answers plain HTTP with ${answer || 'nothing readable'} instead of the edge's own 404 or a redirect to https://${host}/api/health`);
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
export const reachLabels = (nonce: string) => ({ 'app.kubernetes.io/name': 'together-reach-probe', [PROBE_LABEL]: nonce });
const OWNED_KINDS = ['Pod', 'Service', 'NetworkPolicy', 'Ingress'] as const;
const ownedKindSchema = z.enum(OWNED_KINDS);
type OwnedKind = z.infer<typeof ownedKindSchema>;
export type Owned = { kind: OwnedKind; name: string; uid: string };
const RESOURCE_PATHS: Record<OwnedKind, string> = {
  Pod: '/api/v1/namespaces/{namespace}/pods/',
  Service: '/api/v1/namespaces/{namespace}/services/',
  NetworkPolicy: '/apis/networking.k8s.io/v1/namespaces/{namespace}/networkpolicies/',
  Ingress: '/apis/networking.k8s.io/v1/namespaces/{namespace}/ingresses/',
};
const objectPath = (namespace: string, object: Owned) => `${RESOURCE_PATHS[object.kind].replace('{namespace}', namespace)}${object.name}`;
const ownedRef = (object: Owned) => `${object.kind.toLowerCase()}/${object.name}`;
const ownedSchema = z.object({ kind: ownedKindSchema, metadata: z.object({ name: z.string().min(1), uid: z.string().min(1) }) });
const ECHO_PROBE_KINDS: readonly OwnedKind[] = OWNED_KINDS;
const echoProbePath = (nonce: string) => `/.well-known/together-edge-probe/${nonce}`;

type ProbeKind = { namespace: string; prefix: string; kinds: readonly OwnedKind[]; labels: (nonce: string) => Record<string, string> };
const PROBE_KINDS: readonly ProbeKind[] = [
  { namespace: NAMESPACE, prefix: 'together-edge-probe-', kinds: ECHO_PROBE_KINDS, labels: probeLabels },
  { namespace: 'default', prefix: 'together-reach-probe-', kinds: ['Pod'], labels: reachLabels },
];
const labelledSchema = z.object({
  kind: z.string(),
  metadata: z.object({
    name: z.string(),
    uid: z.string().min(1),
    labels: z.record(z.string(), z.string()).default({}),
    ownerReferences: z.array(z.unknown()).default([]),
  }),
  spec: z.unknown(),
});
const probeIngressSpecSchema = z.object({
  rules: z.array(z.object({ http: z.object({ paths: z.array(z.object({ path: z.string(), backend: z.object({ service: z.object({ name: z.string() }) }) })) }) })).min(1),
});
const sameLabels = (actual: Record<string, string>, expected: Record<string, string>) =>
  Object.keys(actual).length === Object.keys(expected).length && Object.entries(expected).every(([key, value]) => actual[key] === value);
const routesOnlyItsProbePath = (spec: unknown, name: string, nonce: string) => {
  const parsed = probeIngressSpecSchema.safeParse(spec);
  return parsed.success && parsed.data.rules.every((rule) => rule.http.paths.length > 0
    && rule.http.paths.every((path) => path.path === echoProbePath(nonce) && path.backend.service.name === name));
};

export type Leftovers = { namespace: string; objects: Owned[]; foreign: string[]; nonces: string[] };
export const classifyLeftovers = (namespace: string, list: unknown): Leftovers => {
  const kind = PROBE_KINDS.find((candidate) => candidate.namespace === namespace);
  if (kind === undefined) refuse(`no probe is ever created in namespace ${namespace}`);
  const leftovers: Leftovers = { namespace, objects: [], foreign: [], nonces: [] };
  for (const item of z.object({ items: z.array(labelledSchema) }).parse(list).items) {
    const nonce = item.metadata.labels[PROBE_LABEL] ?? '';
    const name = `${kind.prefix}${nonce}`;
    const ownedKind = kind.kinds.find((candidate) => candidate === item.kind);
    const ours = PROBE_NONCE.test(nonce)
      && ownedKind !== undefined
      && item.metadata.name === name
      && sameLabels(item.metadata.labels, kind.labels(nonce))
      && item.metadata.ownerReferences.length === 0
      && (item.kind !== 'Ingress' || routesOnlyItsProbePath(item.spec, name, nonce));
    if (!ours) leftovers.foreign.push(`${item.kind}/${item.metadata.name} in ${namespace}`);
    else {
      leftovers.objects.push({ kind: ownedKind, name, uid: item.metadata.uid });
      if (item.kind === 'Ingress') leftovers.nonces.push(nonce);
    }
  }
  return leftovers;
};

export const echoProbe = (nonce: string, image: string, hosts: readonly string[], header: string) => {
  const name = `together-edge-probe-${nonce}`;
  const labels = probeLabels(nonce);
  const metadata = { name, namespace: NAMESPACE, labels };
  const path = echoProbePath(nonce);
  const manifests = [
    {
      apiVersion: 'v1', kind: 'Pod', metadata,
      spec: {
        activeDeadlineSeconds: ECHO_DEADLINE_SECONDS,
        automountServiceAccountToken: false,
        restartPolicy: 'Never',
        terminationGracePeriodSeconds: 1,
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
  return { name, path, manifests, route: expectedRoute(name, hosts, path, 'Exact') };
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

export const reachProbe = (nonce: string, image: string, targets: readonly string[]) => {
  const name = `together-reach-probe-${nonce}`;
  const pod = {
    apiVersion: 'v1', kind: 'Pod',
    metadata: { name, namespace: 'default', labels: reachLabels(nonce) },
    spec: {
      activeDeadlineSeconds: REACH_DEADLINE_SECONDS,
      automountServiceAccountToken: false,
      restartPolicy: 'Never',
      terminationGracePeriodSeconds: 1,
      securityContext: hardenedPod,
      containers: [{
        name: 'probe', image, command: ['node', '-e', REACHABILITY_PROBE, ...targets],
        resources: { requests: { cpu: '10m', memory: '32Mi' }, limits: { cpu: '100m', memory: '64Mi' } },
        securityContext: hardenedContainer,
      }],
    },
  };
  return { name, manifest: pod };
};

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

const zodProblems = (error: z.ZodError) => error.issues.map((issue) => `${issue.path.join('.') || '(root)'} ${issue.message}`).join('; ');
const podIdentitySchema = z.object({ metadata: z.object({ uid: z.string().min(1) }), status: z.object({ phase: z.string().optional() }).optional() });
const appContainerSchema = z.object({
  metadata: z.object({ uid: z.string().min(1) }),
  status: z.object({ containerStatuses: z.array(z.object({ name: z.string(), containerID: z.string().min(1).optional(), restartCount: z.number().int() })) }),
});
const appContainerIdentity = (output: string): string | null => {
  let pod: unknown = null;
  try {
    pod = JSON.parse(output);
  } catch {
    return null;
  }
  const read = appContainerSchema.safeParse(pod);
  const container = read.data?.status.containerStatuses.find((status) => status.name === 'app');
  if (read.data === undefined || container?.containerID === undefined) return null;
  return JSON.stringify([read.data.metadata.uid, container.containerID, container.restartCount]);
};
const DELETE_OPTIONS_KIND = { apiVersion: 'v1', kind: 'DeleteOptions' } as const;

export const publish = async (options: PublishOptions, tools: Tools, overlay: string): Promise<void> => {
  const kubectl = (args: readonly string[], input?: string) =>
    tools.run('kubectl', ['--context', options.context, KUBECTL_REQUEST_TIMEOUT, ...args], input);
  const curl = (args: readonly string[]) => tools.run('curl', [...DIRECT_CURL, ...args]);
  const manualRemoval = `kubectl --context ${options.context} -n ${NAMESPACE} delete ingress ${PUBLIC_INGRESS}`;
  const unpublish = (): 'removed' | 'absent' | 'failed' => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const deleted = kubectl(['-n', NAMESPACE, 'delete', 'ingress', PUBLIC_INGRESS, '--ignore-not-found']);
      const left = kubectl(['-n', NAMESPACE, 'get', 'ingress', PUBLIC_INGRESS, '--ignore-not-found', '-o', 'name']);
      if (deleted.status === 0 && left.status === 0 && left.stdout.trim() === '') return deleted.stdout.trim() === '' ? 'absent' : 'removed';
    }
    return 'failed';
  };
  const stillHeld = (namespace: string, object: Owned) => {
    const read = kubectl(['-n', namespace, 'get', ownedRef(object), '--ignore-not-found', '-o', 'json']);
    if (read.status !== 0) return true;
    if (read.stdout.trim() === '') return false;
    const uid = ownedSchema.safeParse(JSON.parse(read.stdout)).data?.metadata.uid;
    return uid === undefined || uid === object.uid;
  };
  const remove = (namespace: string, objects: readonly Owned[]): string[] => {
    let left = [...objects];
    for (let check = 0; check < REMOVAL_CHECKS && left.length > 0; check += 1) {
      if (check > 0) tools.pause(REMOVAL_PAUSE_MS);
      for (const object of left) {
        kubectl(['delete', '--raw', objectPath(namespace, object), '-f', '-'], JSON.stringify({ ...DELETE_OPTIONS_KIND, preconditions: { uid: object.uid } }));
      }
      left = left.filter((object) => stillHeld(namespace, object));
    }
    return left.map(ownedRef);
  };
  const create = (manifest: unknown, what: string): Owned => {
    const result = kubectl(['create', '-f', '-', '-o', 'json'], toYaml([manifest]));
    if (result.status !== 0) {
      refuse(ALREADY_EXISTS.test(result.stderr.trim())
        ? `could not create ${what}, and an object already under its name is left untouched: ${result.stderr.trim()}`
        : `could not tell whether ${what} was created, and an object left behind is removed by the next run: ${result.stderr.trim()}`);
    }
    const created = ownedSchema.safeParse(JSON.parse(result.stdout));
    if (!created.success) refuse(`could not tell which object was created as ${what}: ${zodProblems(created.error)}`);
    return { kind: created.data.kind, name: created.data.metadata.name, uid: created.data.metadata.uid };
  };
  const unpublishCleanup: Cleanup = {
    name: 'public Ingress',
    run: () => ({
      removed: 'The public Ingress was removed.',
      absent: 'No public Ingress exists.',
      failed: `The public Ingress could NOT be removed and may still serve the app; remove it by hand: ${manualRemoval}`,
    })[unpublish()],
  };
  const cleanups: Cleanup[] = [];
  const cleanUp = (): string[] => cleanups.splice(0).reverse().flatMap((cleanup) => {
    const note = cleanup.run();
    return note === null ? [] : [note];
  });
  const removing = (name: string, namespace: string, objects: readonly Owned[]): Cleanup => ({
    name,
    run: () => {
      const left = remove(namespace, objects);
      return left.length === 0 ? null : `The ${name} was not confirmed removed; still present in ${namespace}: ${left.join(', ')}. Its pod stops at its deadline and the next run removes what is left.`;
    },
  });
  const release = tools.onInterrupt(cleanUp);

  const json = (args: readonly string[], what: string): unknown => {
    const result = kubectl([...args, '-o', 'json']);
    if (result.status !== 0) refuse(`could not read ${what}: ${result.stderr.trim()}`);
    return JSON.parse(result.stdout);
  };
  const appContainer = (pod: string): string => {
    const read = kubectl(['-n', NAMESPACE, 'get', 'pod', pod, '-o', 'json']);
    const identity = read.status === 0 ? appContainerIdentity(read.stdout) : null;
    if (identity === null) refuse(`could not tell which app container runs in pod ${pod}; ${DEMO_PASSWORD_REMEDY}`);
    return identity;
  };
  const apply = (yaml: string, what: string) => {
    const result = kubectl(['apply', '-f', '-'], yaml);
    if (result.status !== 0) refuse(`could not apply ${what}: ${result.stderr.trim()}`);
  };
  const traefikApi = (pod: string, port: number, path: string) =>
    kubectl(['get', '--raw', `/api/v1/namespaces/kube-system/pods/${pod}:${String(port)}/proxy${path}`]);
  const unservedApi = (pod: string, path: string, result: CommandResult): never =>
    refuse(`traefik pod ${pod} does not serve its API at ${path} on its internal entry point, so its effective configuration cannot be checked: ${result.stderr.trim()}`);
  const refusesPastEnd = (result: CommandResult) => result.status !== 0 && PAST_LAST_PAGE.test(result.stderr.trim());
  const namesAt = (pod: string, port: number, path: string, page: number, size: number) => {
    const result = traefikApi(pod, port, `${path}?page=${String(page)}&per_page=${String(size)}`);
    return result.status === 0 ? z.array(z.object({ name: z.string() })).safeParse(JSON.parse(result.stdout)).data?.map((entry) => entry.name) : undefined;
  };
  const endProblem = (pod: string, port: number, path: string, names: readonly string[]): string | null => {
    const whole = namesAt(pod, port, path, 1, names.length + 1);
    if (JSON.stringify(whole) !== JSON.stringify(names)) {
      return `${path} ended after ${String(names.length)} entries page by page, but one page of ${String(names.length + 1)} entries did not hold exactly those entries in order`;
    }
    const last = names.at(-1);
    if (last === undefined) return null;
    if (JSON.stringify(namesAt(pod, port, path, names.length, 1)) !== JSON.stringify([last]) || !refusesPastEnd(traefikApi(pod, port, `${path}?page=${String(names.length + 1)}&per_page=1`))) {
      return `${path} ended after ${String(names.length)} entries page by page, but at one entry a page, page ${String(names.length)} did not hold only ${last} or page ${String(names.length + 1)} was not refused`;
    }
    return null;
  };
  const traefikList = <S extends z.ZodType<{ name: string }, z.ZodTypeDef, unknown>>(pod: string, port: number, path: string, item: S): z.infer<S>[] | string => {
    const entries: z.infer<S>[] = [];
    const names = new Set<string>();
    for (let page = 1; ; page += 1) {
      const result = traefikApi(pod, port, `${path}?page=${String(page)}&per_page=${String(PAGE_SIZE)}`);
      if (result.status !== 0) {
        if (page > 1 && PAST_LAST_PAGE.test(result.stderr.trim())) return endProblem(pod, port, path, entries.map((entry) => entry.name)) ?? entries;
        unservedApi(pod, path, result);
      }
      const parsed = z.array(item).safeParse(JSON.parse(result.stdout));
      if (!parsed.success) refuse(`traefik pod ${pod} answered ${path} in an unknown shape: ${zodProblems(parsed.error)}`);
      if (page > 1 && parsed.data.length === 0) return `${path} answered page ${String(page)} with an empty page instead of refusing it`;
      for (const entry of parsed.data) {
        if (names.has(entry.name)) return `${path} listed ${entry.name} again on page ${String(page)}`;
        names.add(entry.name);
        entries.push(entry);
      }
      if (entries.length > PAGE_LIMIT) refuse(`traefik pod ${pod} lists more than ${String(PAGE_LIMIT)} entries at ${path}, so the list cannot be proven complete`);
    }
  };
  const routerTotals = (pod: string, port: number) => {
    const result = traefikApi(pod, port, '/api/overview');
    if (result.status !== 0) unservedApi(pod, '/api/overview', result);
    const parsed = overviewSchema.safeParse(JSON.parse(result.stdout));
    if (!parsed.success) refuse(`traefik pod ${pod} answered /api/overview in an unknown shape: ${zodProblems(parsed.error)}`);
    return { http: parsed.data.http.routers.total, tcp: parsed.data.tcp.routers.total };
  };

  let failure: unknown = null;
  try {
    const render = tools.run('kubectl', ['kustomize', overlay]);
    if (render.status !== 0) refuse(`could not render ${overlay}: ${render.stderr.trim()}`);
    const manifests = parseManifests(render.stdout);
    const { baseDomain, image } = renderedSite(manifests);
    const hosts = publicHosts(baseDomain);
    const cluster = z.object({ metadata: z.object({ uid: z.string().min(1) }) }).parse(json(['get', 'namespace', 'kube-system'], 'the cluster identity')).metadata.uid;
    if (cluster !== options.cluster) {
      refuse(`context ${options.context} reaches the cluster whose kube-system namespace is ${cluster}, not ${options.cluster} given with --cluster; nothing was changed`);
    }
    tools.log(`Publishing ${baseDomain} on cluster ${cluster} (context ${options.context})`);

    const leftovers = PROBE_KINDS.map(({ namespace, kinds }) => classifyLeftovers(namespace, json(
      ['-n', namespace, 'get', kinds.map((kind) => kind.toLowerCase()).join(','), '-l', PROBE_LABEL],
      `objects labelled ${PROBE_LABEL} in ${namespace}`,
    )));
    const foreign = leftovers.flatMap((found) => found.foreign);
    if (foreign.length > 0) {
      refuse(`${foreign.join(', ')} carries the label ${PROBE_LABEL} but is not a probe this command creates; it was left untouched and nothing was changed`);
    }

    cleanups.push(unpublishCleanup);
    const earlier = unpublish();
    if (earlier === 'failed') refuse('the public Ingress of an earlier run could not be removed before the checks');
    if (earlier === 'removed') tools.log('Removed the public Ingress of an earlier run; it returns only if every check below passes');
    const retired: ExpectedRoute[] = [];
    for (const { namespace, objects, nonces } of leftovers.filter((found) => found.objects.length > 0)) {
      const left = remove(namespace, objects);
      if (left.length > 0) refuse(`probes of earlier runs in ${namespace} were not confirmed removed; still present: ${left.join(', ')}`);
      tools.log(`Removed probes of earlier runs in ${namespace}: ${objects.map(ownedRef).join(', ')}`);
      retired.push(...nonces.map((nonce) => expectedRoute(`together-edge-probe-${nonce}`, hosts, echoProbePath(nonce), 'Exact')));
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
    const traefikLists = (name: string, port: number): Omit<TraefikView, 'pod'> | string => {
      const entryPoints = traefikList(name, port, '/api/entrypoints', entryPointSchema);
      if (typeof entryPoints === 'string') return entryPoints;
      const routers = traefikList(name, port, '/api/http/routers', routerSchema);
      if (typeof routers === 'string') return routers;
      const tcpRouters = traefikList(name, port, '/api/tcp/routers', tcpRouterSchema);
      if (typeof tcpRouters === 'string') return tcpRouters;
      return { entryPoints, routers, tcpRouters };
    };
    const podSnapshot = (name: string, port: number): TraefikView | string => {
      let mismatch = '';
      for (let attempt = 0; attempt < SNAPSHOT_ATTEMPTS; attempt += 1) {
        if (attempt > 0) tools.pause(REMOVAL_PAUSE_MS);
        const before = routerTotals(name, port);
        const first = traefikLists(name, port);
        const second = typeof first === 'string' ? first : traefikLists(name, port);
        const after = routerTotals(name, port);
        if (typeof first === 'string' || typeof second === 'string') mismatch = typeof first === 'string' ? first : String(second);
        else if (JSON.stringify(first) !== JSON.stringify(second)) mismatch = 'two consecutive walks listed different entries';
        else {
          const listed = { http: second.routers.length, tcp: second.tcpRouters.length };
          if (JSON.stringify(before) === JSON.stringify(after) && JSON.stringify(listed) === JSON.stringify(before)) return { pod: name, ...second };
          mismatch = `/api/overview counted routers as ${JSON.stringify(before)} before the lists and ${JSON.stringify(after)} after, but the lists held ${JSON.stringify(listed)}`;
        }
      }
      return `the lists of traefik pod ${name} could not be proven complete in ${String(SNAPSHOT_ATTEMPTS)} reads, as they may have changed while they were read; in the last read ${mismatch}`;
    };
    const readTraefik = (): TraefikView[] | string => {
      const views: TraefikView[] = [];
      for (const { name, port } of traefikPods) {
        if (port === undefined) refuse(`traefik pod ${name} has no port named traefik for its internal entry point`);
        const snapshot = podSnapshot(name, port);
        if (typeof snapshot === 'string') return snapshot;
        views.push(snapshot);
      }
      return views;
    };
    const solverRoutes = () => acmeSolverRoutes(
      json(['-n', NAMESPACE, 'get', 'ingress', '-l', 'acme.cert-manager.io/http01-solver=true'], 'the HTTP-01 solver Ingresses'),
      json(['-n', NAMESPACE, 'get', 'challenges.acme.cert-manager.io'], 'the ACME challenges'),
      hosts,
    );
    const routeReports = (routes: readonly ExpectedRoute[]) => {
      const tolerated = [...retired, ...solverRoutes()];
      const views = readTraefik();
      if (typeof views === 'string') return views;
      return views.map((view) => {
        const problems = entryPointTrustProblems(view.entryPoints.find((entryPoint) => entryPoint.name === APP_ENTRYPOINT));
        if (problems.length > 0) refuse(`traefik pod ${view.pod}: ${problems.join('; ')}`);
        const report = inspectRoutes(view, publicEntryPoints(view, service), hosts, routes, tolerated);
        if (report.foreign.length > 0) refuse(`traefik pod ${view.pod} serves the public hosts through ${report.foreign.join(', ')}`);
        return report;
      });
    };
    const unprovenAtStart = routeReports([]);
    if (typeof unprovenAtStart === 'string') refuse(unprovenAtStart);
    const awaitRoutes = async (routes: readonly ExpectedRoute[], what: string): Promise<RouteShape[]> => {
      let shapes: RouteShape[] = [];
      let unproven = '';
      const picked = await retry(tools, 24, () => {
        const reports = routeReports(routes);
        if (typeof reports === 'string') {
          unproven = reports;
          return false;
        }
        unproven = '';
        shapes = reports.flatMap((report) => report.shapes);
        return reports.every((report) => report.missing.length === 0);
      });
      if (!picked) refuse(unproven === '' ? `traefik did not pick up ${what}` : `traefik did not pick up ${what}: ${unproven}`);
      return shapes;
    };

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
      const inspected = appContainer(pod);
      const settings = exec(APP_SETTINGS_PROBE);
      if (settings.status !== 0) refuse(`could not read the effective settings of the app process in pod ${pod}: ${settings.stderr.trim()}`);
      headers.add(trustedHeader(pod, settings.stdout));
      checkDemoPasswordAccounts(pod, kubectl(['-n', NAMESPACE, 'exec', `pod/${pod}`, '-c', 'app', '--', ...DEMO_PASSWORD_CHECK]));
      if (appContainer(pod) !== inspected) {
        refuse(`the app container in pod ${pod} changed between its settings and the demo password check, so the count may come from another process; ${DEMO_PASSWORD_REMEDY}`);
      }
      tools.log(`Seeded accounts accepting the shared demo password in the database of the app in pod ${pod}: 0`);
    }
    const [header] = [...headers];
    if (header === undefined || headers.size !== 1) refuse(`the app pods trust different proxy headers: ${[...headers].join(', ')}`);
    const cases = echoCases(header);

    const nonce = randomBytes(6).toString('hex');
    const probe = echoProbe(nonce, image, hosts, header);
    const probeObjects: Owned[] = [];
    const removeProbe = removing('edge probe', NAMESPACE, probeObjects);
    cleanups.push(removeProbe);
    for (const manifest of probe.manifests) probeObjects.push(create(manifest, `the edge probe ${manifest.kind}`));
    if (!await retry(tools, 36, () => isReady(json(['-n', NAMESPACE, 'get', 'pod', probe.name], `pod ${probe.name}`), false))) {
      refuse('the edge probe did not become ready within three minutes');
    }
    const probeShape = checkProbeShapes(await awaitRoutes([probe.route], 'the edge probe routers'));
    for (const { host, addresses } of edge) {
      for (const address of addresses) {
        for (const echoCase of cases) {
          const label = `${echoCase.name} through ${host} at ${address}`;
          let body = '';
          await retry(tools, 12, () => {
            const response = curl([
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
    cleanups.splice(cleanups.indexOf(removeProbe), 1);
    const probeLeft = removeProbe.run();
    if (probeLeft !== null) refuse(probeLeft);
    retired.push(probe.route);

    const reach = reachProbe(nonce, image, [
      `together-app.${NAMESPACE}.svc.cluster.local:${String(APP_PORT)}`,
      ...appEndpoints.map((endpoint) => `${urlHost(endpoint.address)}:${String(APP_PORT)}`),
    ]);
    const reachObjects: Owned[] = [];
    const removeReachProbe = removing('reachability probe', 'default', reachObjects);
    cleanups.push(removeReachProbe);
    const { uid: reachUid } = create(reach.manifest, `the reachability probe pod ${reach.name}`);
    reachObjects.push({ kind: 'Pod', name: reach.name, uid: reachUid });
    const reachPhase = () => {
      const pod = podIdentitySchema.parse(json(['-n', 'default', 'get', 'pod', reach.name], `the reachability probe pod ${reach.name} this run created`));
      if (pod.metadata.uid !== reachUid) {
        refuse(`pod ${reach.name} is now ${pod.metadata.uid}, not the pod ${reachUid} this run created, so its answer is not this run's`);
      }
      return pod.status?.phase ?? '';
    };
    let phase = '';
    await retry(tools, 60, () => {
      phase = reachPhase();
      return phase === 'Succeeded' || phase === 'Failed';
    });
    if (phase !== 'Succeeded') refuse(`the reachability probe did not complete (phase ${phase || 'unknown'})`);
    const reachLog = kubectl(['-n', 'default', 'logs', `pod/${reach.name}`, '-c', 'probe']);
    if (reachLog.status !== 0) refuse(`could not read the reachability probe's answer: ${reachLog.stderr.trim()}`);
    if (reachPhase() !== 'Succeeded') refuse(`the reachability probe pod ${reach.name} changed while its answer was read`);
    tools.log(`App port from outside the namespace: ${checkReachability(reachLog.stdout).join(', ')}`);
    cleanups.splice(cleanups.indexOf(removeReachProbe), 1);
    const reachLeft = removeReachProbe.run();
    if (reachLeft !== null) refuse(reachLeft);

    const renderedPolicies = manifests.filter((manifest) => manifest.kind === 'NetworkPolicy');
    const appliedPolicies = z.object({ items: z.array(z.object({ metadata: z.object({ name: z.string() }) })) })
      .parse(json(['-n', NAMESPACE, 'get', 'networkpolicy'], 'the applied NetworkPolicies')).items.map((item) => item.metadata.name);
    checkPolicyNames(appliedPolicies, renderedPolicies.map((manifest) => manifest.metadata.name));
    const diff = kubectl(['diff', '-f', '-'], toYaml(renderedPolicies));
    if (diff.status === 1) refuse(`the applied NetworkPolicies differ from the overlay:\n${diff.stdout}`);
    if (diff.status !== 0) refuse(`could not compare the applied NetworkPolicies: ${diff.stderr.trim()}`);

    apply(toYaml([publicIngress(hosts, { cluster, verifiedAt: tools.now() })]), 'the public Ingress');
    const appRoute = expectedRoute(PUBLIC_INGRESS, hosts, '/', 'Prefix');
    const appShapes = await awaitRoutes([appRoute], 'the public Ingress');
    const drifted = appShapes.filter((shape) => JSON.stringify(shape) !== JSON.stringify(probeShape));
    if (drifted.length > 0) refuse(`the app routers ${JSON.stringify(drifted)} differ from the observed probe router ${JSON.stringify(probeShape)}`);

    for (const { host, addresses } of edge) {
      for (const address of addresses) {
        const where = `${host} at ${address}`;
        const https = (path: string, extra: readonly string[] = []) => curl([
          '--silent', '--max-time', '10', '--proto', '=https', '--output', '/dev/null', '--write-out', '%{http_code}',
          '--resolve', `${host}:443:${urlHost(address)}`, ...extra, `https://${host}${path}`,
        ]).stdout.trim();
        if (!await retry(tools, 12, async () => https('/api/health') === '200' && await tools.servedCertificate(host, address).then((leaf) => leaf === issuedLeaf, () => false))) {
          refuse(`${where} does not answer /api/health over HTTPS with the certificate issued into Secret ${TLS_SECRET}`);
        }
        tools.log(`Plain HTTP at ${where}: ${checkPlainHttp(curl(plainHttpArguments(host, address)), host, where)}`);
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

const PROXY_VARIABLE = /^(?:all|ftp|https?|no)_proxy$/iu;
export const directEnvironment = (environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(environment).filter(([key]) => !PROXY_VARIABLE.test(key)));

export type CommandOptions = { input?: string | undefined; deadlineMs: number; environment: NodeJS.ProcessEnv };
export const runCommand = (program: string, args: readonly string[], options: CommandOptions): CommandResult => {
  const result = spawnSync(program, args, {
    encoding: 'utf8',
    input: options.input,
    env: options.environment,
    timeout: options.deadlineMs,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error !== undefined && 'code' in result.error && result.error.code === 'ETIMEDOUT') {
    return { status: TIMED_OUT, stdout: '', stderr: `${program} did not finish within ${String(options.deadlineMs / 1000)} s and was stopped` };
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr || (result.error?.message ?? '') };
};

export const systemRun = (program: 'kubectl' | 'curl', args: readonly string[], input?: string, environment: NodeJS.ProcessEnv = process.env): CommandResult =>
  runCommand(program, args, { input, deadlineMs: COMMAND_DEADLINE_MS, environment: program === 'curl' ? directEnvironment(environment) : environment });

const resolver = new Resolver();
const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;
const systemTools: Tools = {
  run: (program, args, input) => systemRun(program, args, input),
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
  pause: (milliseconds) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
  },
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
