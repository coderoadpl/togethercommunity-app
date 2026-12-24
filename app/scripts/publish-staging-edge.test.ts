import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  APP_SETTINGS_PROBE,
  checkPlainHttp,
  DEMO_PASSWORD_CHECK,
  DEMO_PASSWORD_REMEDY,
  DIRECT_CURL,
  directEnvironment,
  EdgeRefusal,
  namedHosts,
  parseArguments,
  parseManifests,
  publish,
  runCommand,
  systemRun,
  TIMED_OUT,
  toYaml,
  TRAEFIK_NOT_FOUND,
  type CommandResult,
  type Tools,
} from './publish-staging-edge.js';

const CONTEXT = 'staging-context';
const CLUSTER_UID = 'cluster-uid-1';
const DOMAIN = 'staging.example.test';
const HOSTS = [DOMAIN, `acme.${DOMAIN}`, `start.${DOMAIN}`];
const CLIENT = '203.0.113.50';
const BAD_REQUEST = 'Error from server (BadRequest): the server rejected our request for an unknown reason';
const CLIENT_V6 = '2001:db8:1::50';
const EDGE = '192.0.2.10';
const EDGE_V6 = '2001:db8::10';
const NODE = '192.0.2.21';
const NOW = new Date('2026-12-22T10:00:00.123Z');
const OVERLAY = '/repository/deploy/k8s/overlays/staging-public';
const MANUAL_REMOVAL = `kubectl --context ${CONTEXT} -n together delete ingress together-app`;
const CERTIFICATE_PEM = [
  '-----BEGIN CERTIFICATE-----',
  'MIIBczCCARigAwIBAgIUQDZMQUtF2CrbsfXm5JS+nf0EUsowCgYIKoZIzj0EAwIw',
  'HzEdMBsGA1UEAwwUc3RhZ2luZy5leGFtcGxlLnRlc3QwHhcNMjYxMjIyMTkwMDE5',
  'WhcNMzYxMjE5MTkwMDE5WjAfMR0wGwYDVQQDDBRzdGFnaW5nLmV4YW1wbGUudGVz',
  'dDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABF6k/31naCNKAg1YSXnOBH/DNI7O',
  'pSc9IJcBOvr6wpzfE+2XhforbnPV2yAF/te7ewz4QDxtOFKS0mgi2rCOejejMjAw',
  'MB0GA1UdDgQWBBRLsyAPJ/0/eW1hwv3Pb/ohyzFKvjAPBgNVHRMBAf8EBTADAQH/',
  'MAoGCCqGSM49BAMCA0kAMEYCIQC2Y8etfoLs9REMc/as0rk1pPmozc+gkZxFljyk',
  '+GS7VgIhAMiHO2FImiE5d+cRZIQu9ub1o7Isj2IrCt1q4tzvCCGF',
  '-----END CERTIFICATE-----',
  '',
].join('\n');
const ISSUED_LEAF = '79:F3:73:19:EB:07:07:98:93:4D:EB:F0:E3:3C:38:F1:DA:AA:6D:51:5E:4B:6A:16:23:34:EA:7D:01:AD:8C:9E';
const APP_COMMAND = ['node', 'apps/server/src/entry.node.js'];
const POLICIES = [
  'staging-default-deny', 'staging-dns', 'staging-database-client', 'staging-database-ingress',
  'staging-mail-client', 'staging-mail-sink-ingress', 'staging-app-ingress', 'staging-acme-solver-ingress',
];
const RENDER = toYaml([
  { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'together-site-config' }, data: { APP_BASE_DOMAIN: DOMAIN } },
  { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'together-app' }, spec: { template: { spec: { containers: [{ image: 'registry.example/app@sha256:0' }] } } } },
  { apiVersion: 'cert-manager.io/v1', kind: 'Certificate', metadata: { name: 'together-app-tls' }, spec: {} },
  ...POLICIES.map((name) => ({ apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata: { name }, spec: {} })),
]);

const ingressSchema = z.object({
  kind: z.literal('Ingress'),
  metadata: z.object({
    name: z.string(),
    labels: z.record(z.string(), z.string()).default({}),
    annotations: z.record(z.string(), z.string()).default({}),
  }),
  spec: z.object({
    rules: z.array(z.object({
      host: z.string(),
      http: z.object({ paths: z.array(z.object({ path: z.string(), pathType: z.string(), backend: z.object({ service: z.object({ name: z.string() }) }) })) }),
    })),
  }),
});
type Ingress = z.infer<typeof ingressSchema>;
const podSchema = z.object({
  kind: z.literal('Pod'),
  metadata: z.object({ name: z.string(), labels: z.record(z.string(), z.string()) }),
  spec: z.object({
    activeDeadlineSeconds: z.number(),
    terminationGracePeriodSeconds: z.number(),
    containers: z.array(z.object({ command: z.array(z.string()), env: z.array(z.object({ name: z.string(), value: z.string() })).default([]) })),
  }),
});
const labelsSchema = z.object({ metadata: z.object({ labels: z.record(z.string(), z.string()) }) });
const storedSchema = z.object({
  kind: z.string(),
  metadata: z.object({ name: z.string(), namespace: z.string().optional(), labels: z.record(z.string(), z.string()).default({}) }).passthrough(),
}).passthrough();
type Stored = z.infer<typeof storedSchema>;

type AppPod = { address: string; health: number; command: string[]; settings: Record<string, string | null>; demoPasswordCheck: CommandResult; containers: (read: number) => Json[] };
type Json = Record<string, unknown>;
type Removal = 'works' | 'errors' | 'is ignored';
type Paging = 'honours per_page' | 'caps per_page' | 'truncates pages' | 'ignores per_page' | 'ignores page' | 'answers an empty page past the end' | 'fails past the end' | 'rejects every page' | 'rejects page 2' | 'reorders the page that confirms the end';
type TraefikList = '/api/entrypoints' | '/api/http/routers' | '/api/tcp/routers';
const TRAEFIK_LISTS: readonly TraefikList[] = ['/api/entrypoints', '/api/http/routers', '/api/tcp/routers'];
type RouterTotals = { http: number; tcp: number };
type ReachPod = 'created' | 'replaced' | 'missing';
type Cluster = {
  service: Json;
  nodes: string[];
  nodeItems: Json[] | null;
  records: Record<string, { A: string[]; AAAA: string[] }>;
  issuerReady: boolean;
  certificate: Json;
  secretCertificate: string;
  appPods: Record<string, AppPod>;
  traefikPods: Json[];
  api: boolean;
  paging: Paging;
  pagedLists: readonly TraefikList[];
  refusedFrom: number;
  beforeList: (path: TraefikList, query: URLSearchParams) => void;
  overview: (totals: RouterTotals, read: number) => unknown;
  entryPoints: Json[];
  quote: '"' | '`';
  entryPointMiddlewares: string[];
  routersAppear: (ingress: string) => boolean;
  routerChange: (router: Json, ingress: string) => Json;
  otherRouters: Json[];
  tcpRouters: Json[];
  solverIngresses: Json[];
  challenges: Json[];
  echo: (observedHeader: string, forged: readonly string[], client: string) => string;
  echoReady: boolean;
  reach: string;
  reachPhase: string;
  reachPod: (read: number) => ReachPod;
  appliedPolicies: string[];
  diff: number;
  health: string;
  servedLeaf: string;
  plain: (host: string) => CommandResult;
  internal: (forged: readonly string[]) => string;
  ingressRemoval: Removal;
  probeRemoval: Removal;
  takenBeforeCreate: (kind: string, name: string) => boolean;
  createTimesOut: (kind: string, name: string) => boolean;
  objects: Map<string, Stored>;
};

const traefikEcho = (observedHeader: string, forged: readonly string[], client: string) => {
  if (['x-forwarded-for', 'x-real-ip'].includes(observedHeader)) return JSON.stringify({ header: observedHeader, values: [client] });
  const values = forged.filter((line) => line.toLowerCase().startsWith(`${observedHeader}:`)).map((line) => line.slice(line.indexOf(':') + 1).trim());
  return JSON.stringify({ header: observedHeader, values });
};
const ready = { metadata: { generation: 2 }, status: { conditions: [{ type: 'Ready', status: 'True', observedGeneration: 2 }] } };
const demoPasswordAnswer = (count: number | null): CommandResult => ({ status: 0, stdout: `${JSON.stringify({ command: APP_COMMAND, count })}\n`, stderr: '' });
const isDemoPasswordCheck = (call: Call) => call.program === 'kubectl' && call.args.slice(-DEMO_PASSWORD_CHECK.length).join(' ') === DEMO_PASSWORD_CHECK.join(' ');
const isAppPodRead = (call: Call) => /^-n together get pod together-app-[a-z0-9-]+ -o json$/u.test(call.args.slice(3).join(' '));
const appPod = (address: string, header: string | null = 'x-forwarded-for'): AppPod => ({
  address,
  health: 0,
  command: APP_COMMAND,
  settings: { AUTH_TRUSTED_PROXY_HEADER: header, INTERNAL_ROUTES: 'unproxied-only', DEPLOYMENT_EXPOSURE: 'public' },
  demoPasswordCheck: demoPasswordAnswer(0),
  containers: () => [{ name: 'app', containerID: 'containerd://app-1', restartCount: 0 }],
});
const traefikServiceSpec = (externalTrafficPolicy: string, ports: readonly Json[]) => ({
  spec: { type: 'LoadBalancer', externalTrafficPolicy, ports },
  status: { loadBalancer: { ingress: [{ ip: EDGE }, { ip: EDGE_V6 }] } },
});
const plainAnswer = (code: string, body = '', location = ''): CommandResult => ({ status: 0, stdout: `${body}\n${code} ${location}`, stderr: '' });
const SOLVER_TOKEN = 'Zt9-token';
const solverIngress = (owner: Json = { apiVersion: 'acme.cert-manager.io/v1', kind: 'Challenge', name: 'together-app-tls-1-2345', uid: 'challenge-uid-1' }) => ({
  metadata: { name: 'cm-acme-http-solver-x7k2p', labels: { 'acme.cert-manager.io/http01-solver': 'true' }, ownerReferences: [owner] },
  spec: { rules: [{ host: DOMAIN, http: { paths: [{
    path: `/.well-known/acme-challenge/${SOLVER_TOKEN}`, pathType: 'ImplementationSpecific',
    backend: { service: { name: 'cm-acme-http-solver-q4m8n', port: { number: 8089 } } },
  }] } }] },
});
const challenge = (spec: Json = {}) => ({
  metadata: { name: 'together-app-tls-1-2345', uid: 'challenge-uid-1' },
  spec: { type: 'HTTP-01', dnsName: DOMAIN, token: SOLVER_TOKEN, issuerRef: { group: 'cert-manager.io', kind: 'ClusterIssuer', name: 'letsencrypt' }, ...spec },
});
const SOLVER_ROUTER = {
  name: 'together-cm-acme-http-solver-x7k2p-staging-example-test-well-known-acme-challenge-Zt9-token@kubernetes', provider: 'kubernetes',
  rule: `Host("${DOMAIN}") && PathPrefix("/.well-known/acme-challenge/${SOLVER_TOKEN}")`,
  service: 'together-cm-acme-http-solver-q4m8n-8089', entryPoints: ['web', 'websecure'], status: 'enabled',
};

const healthy = (): Cluster => ({
  service: traefikServiceSpec('Local', [{ port: 80, targetPort: 'web' }, { port: 443, targetPort: 'websecure' }]),
  nodes: [NODE, '10.0.0.21'],
  nodeItems: null,
  records: Object.fromEntries(HOSTS.map((host) => [host, { A: [EDGE], AAAA: [] }])),
  issuerReady: true,
  certificate: ready,
  secretCertificate: Buffer.from(CERTIFICATE_PEM).toString('base64'),
  appPods: { 'together-app-7d9-abcde': appPod('10.42.0.7') },
  traefikPods: [{
    metadata: { name: 'traefik-0' },
    spec: { containers: [{ ports: [{ name: 'traefik', containerPort: 9000 }, { name: 'web', containerPort: 8000 }, { name: 'websecure', containerPort: 8443 }] }] },
    status: { phase: 'Running' },
  }],
  api: true,
  paging: 'honours per_page',
  pagedLists: TRAEFIK_LISTS,
  refusedFrom: Number.POSITIVE_INFINITY,
  beforeList: () => undefined,
  overview: (totals) => ({ http: { routers: { total: totals.http } }, tcp: { routers: { total: totals.tcp } } }),
  entryPoints: [
    { name: 'traefik', address: ':9000/tcp', forwardedHeaders: {} },
    { name: 'web', address: ':8000/tcp', forwardedHeaders: {} },
    { name: 'websecure', address: ':8443/tcp', forwardedHeaders: {} },
  ],
  quote: '"',
  entryPointMiddlewares: [],
  routersAppear: () => true,
  routerChange: (router) => router,
  otherRouters: [
    { name: 'dashboard@internal', provider: 'internal', rule: 'PathPrefix(`/dashboard`)', service: 'dashboard@internal', entryPoints: ['traefik'], status: 'enabled' },
    SOLVER_ROUTER,
  ],
  tcpRouters: [],
  solverIngresses: [solverIngress()],
  challenges: [challenge()],
  echo: traefikEcho,
  echoReady: true,
  reach: JSON.stringify({ control: 'connected', targets: [
    { target: 'together-app.together.svc.cluster.local:48730', outcome: 'timed out' },
    { target: '10.42.0.7:48730', outcome: 'refused' },
  ] }),
  reachPhase: 'Succeeded',
  reachPod: () => 'created',
  appliedPolicies: POLICIES,
  diff: 0,
  health: '200',
  servedLeaf: ISSUED_LEAF,
  plain: () => plainAnswer('404', TRAEFIK_NOT_FOUND),
  internal: () => '404',
  ingressRemoval: 'works',
  probeRemoval: 'works',
  takenBeforeCreate: () => false,
  createTimesOut: () => false,
  objects: new Map(),
});

const objectKey = (namespace: string, kind: string, name: string) => `${namespace}/${kind.toLowerCase()}/${name}`;
let storedObjects = 0;
const store = (cluster: Cluster, manifest: unknown): string => {
  const stored = storedSchema.parse(manifest);
  storedObjects += 1;
  const uid = typeof stored.metadata['uid'] === 'string' ? stored.metadata['uid'] : `uid-${String(storedObjects)}`;
  cluster.objects.set(objectKey(stored.metadata.namespace ?? 'together', stored.kind, stored.metadata.name), { ...stored, metadata: { ...stored.metadata, uid } });
  return uid;
};
const uidOf = (cluster: Cluster, key: string) => {
  const uid = cluster.objects.get(key)?.metadata['uid'];
  return typeof uid === 'string' ? uid : null;
};
const ANOTHER_OBJECT = 'uid-of-another-object';
const CREATE_TIMEOUT = 'Error from server (Timeout): the server was unable to return a response in the time allotted, but may still be processing the request (post services)';
const LATER_POD = 'uid-of-a-later-pod';
const storedIn = (cluster: Cluster, namespace: string, kind: string) => [...cluster.objects.entries()]
  .filter(([key]) => key.startsWith(`${namespace}/${kind.toLowerCase()}/`)).map(([, value]) => value);
const ingressesOf = (cluster: Cluster): Ingress[] => storedIn(cluster, 'together', 'Ingress').map((value) => ingressSchema.parse(value));
const isPublished = (cluster: Cluster) => cluster.objects.has('together/ingress/together-app');
const isProbing = (cluster: Cluster) => [...cluster.objects.keys()].some((key) => key.startsWith('together/ingress/together-edge-probe-'));
const probesOf = (cluster: Cluster) => [...cluster.objects.keys()].filter((key) => /-(?:edge|reach)-probe-/u.test(key));

const routersOf = (cluster: Cluster): Json[] => ingressesOf(cluster)
  .filter((ingress) => cluster.routersAppear(ingress.metadata.name))
  .flatMap((ingress) => ingress.spec.rules.flatMap((rule) => rule.http.paths.map((path) => {
    const quoted = (value: string) => `${cluster.quote}${value}${cluster.quote}`;
    const entryPoints = (ingress.metadata.annotations['traefik.ingress.kubernetes.io/router.entrypoints'] ?? 'web,websecure').split(',');
    const tls = ingress.metadata.annotations['traefik.ingress.kubernetes.io/router.tls'] === 'true' ? { tls: {} } : {};
    return cluster.routerChange({
      name: `${`together-${ingress.metadata.name}-${rule.host}${path.path}`.replaceAll(/[^a-z0-9-]/gu, '-')}@kubernetes`,
      provider: 'kubernetes',
      rule: `Host(${quoted(rule.host)}) && ${path.pathType === 'Exact' ? 'Path' : 'PathPrefix'}(${quoted(path.path)})`,
      service: `together-${path.backend.service.name}-http`,
      entryPoints,
      using: entryPoints,
      middlewares: cluster.entryPointMiddlewares,
      ...tls,
      status: 'enabled',
    }, ingress.metadata.name);
  })));

type Call = { program: string; args: string[]; input?: string };
const RESOURCE_PATH = /^\/(api\/v1|apis\/networking\.k8s\.io\/v1)\/namespaces\/(together|default)\/([a-z]+)\/([a-z0-9-]+)$/u;
const RESOURCE_KINDS: Record<string, { group: string; kind: string } | undefined> = {
  pods: { group: 'api/v1', kind: 'Pod' },
  services: { group: 'api/v1', kind: 'Service' },
  networkpolicies: { group: 'apis/networking.k8s.io/v1', kind: 'NetworkPolicy' },
  ingresses: { group: 'apis/networking.k8s.io/v1', kind: 'Ingress' },
};
const deleteOptionsSchema = z.object({ apiVersion: z.literal('v1'), kind: z.literal('DeleteOptions'), preconditions: z.object({ uid: z.string().min(1) }) }).strict();
type HarnessOptions = {
  interruptAfter?: (call: Call) => boolean;
  failAfter?: (call: Call) => boolean;
  hangAt?: (call: Call) => boolean;
  cluster?: string;
};
const KUBECTL_PREFIX = ['--context', CONTEXT, '--request-timeout=30s'];
const headerArguments = (call: Call) => call.args.flatMap((arg, index) => call.args[index - 1] === '--header' ? [arg] : []);
const isEcho = (call: Call) => call.program === 'curl' && (call.args.at(-1) ?? '').includes('/.well-known/together-edge-probe/');
const isIngressRemoval = (call: Call) => call.args.join(' ').endsWith('-n together delete ingress together-app --ignore-not-found');
const isDelete = (call: Call) => call.program === 'kubectl' && call.args.includes('delete');
const writesManifests = (call: Call) => call.args.includes('apply') || call.args.includes('create');
const isProbeApply = (call: Call) => writesManifests(call) && call.input?.includes('together-edge-probe-') === true;
const isProbeRemoval = (call: Call) => isDelete(call) && call.args.some((arg) => arg.startsWith('/api/v1/namespaces/together/pods/together-edge-probe-'));
const isReachApply = (call: Call) => writesManifests(call) && call.input?.includes('together-reach-probe-') === true;
const isReachRemoval = (call: Call) => isDelete(call) && call.args.some((arg) => arg.startsWith('/api/v1/namespaces/default/pods/together-reach-probe-'));
const preconditionUid = (call: Call) => z.object({ preconditions: z.object({ uid: z.string() }) }).parse(JSON.parse(call.input ?? '{}')).preconditions.uid;
const isReachRead = (call: Call) => /^-n default get pod together-reach-probe-[0-9a-f]{12} -o json$/u.test(call.args.slice(3).join(' '));
const isReachLog = (call: Call) => call.args.includes('logs');
const isPublicApply = (call: Call) => call.args.includes('apply') && call.input?.includes('edge-verified-at') === true;
const rawPaths = (calls: readonly Call[]) => calls.flatMap((call) => {
  const raw = call.args[call.args.indexOf('--raw') + 1];
  return call.args.includes('--raw') && raw?.includes('/proxy/') === true ? [raw.replace(/^.*\/proxy/u, '')] : [];
});

const harness = (cluster: Cluster, options: HarnessOptions = {}) => {
  const calls: Call[] = [];
  const afterExit: Call[] = [];
  const logs: string[] = [];
  const certificateChecks: string[] = [];
  let handler: (() => readonly string[]) | null = null;
  let exitNotes: readonly string[] | null = null;
  let released = false;
  const ok = (stdout = ''): CommandResult => ({ status: 0, stdout, stderr: '' });
  const failed = (stderr: string, status = 1): CommandResult => ({ status, stdout: '', stderr });
  const json = (value: unknown) => ok(JSON.stringify(value));

  let overviewReads = 0;
  const appPodReads = new Map<string, number>();
  const sleeps: { ms: number; afterCall: number }[] = [];
  const pageSize = (requested: number) => {
    if (cluster.paging === 'caps per_page') return Math.min(requested, 40);
    if (cluster.paging === 'ignores per_page') return 25;
    return requested;
  };
  const page = (path: TraefikList, list: readonly unknown[], query: URLSearchParams): CommandResult => {
    cluster.beforeList(path, query);
    const paging = cluster.pagedLists.includes(path) ? cluster.paging : 'honours per_page';
    const number = Number(query.get('page') ?? '1');
    const requested = Number(query.get('per_page') ?? '100');
    if (!(requested > 0) || !(number > 0) || paging === 'rejects every page' || (paging === 'rejects page 2' && number === 2)) return failed(BAD_REQUEST);
    const size = paging === 'honours per_page' ? requested : pageSize(requested);
    const start = paging === 'ignores page' ? 0 : (number - 1) * size;
    if (start !== 0 && (start >= list.length || (cluster.pagedLists.includes(path) && start >= cluster.refusedFrom))) {
      if (paging === 'answers an empty page past the end') return json([]);
      if (paging === 'fails past the end') return failed('Error from server (ServiceUnavailable): the server is currently unable to handle the request');
      return failed(BAD_REQUEST);
    }
    const answer = list.slice(start, start + (paging === 'truncates pages' ? Math.min(size, 40) : size));
    return json(paging === 'reorders the page that confirms the end' && number === 1 && ![1, 100].includes(requested) ? answer.toReversed() : answer);
  };
  const httpRouters = () => [...cluster.otherRouters, ...routersOf(cluster)];
  const traefikApi = (path: string): CommandResult => {
    if (!cluster.api) return failed('the server could not find the requested resource');
    const url = new URL(path, 'http://traefik.test');
    if (url.pathname === '/api/overview' && url.search === '') {
      overviewReads += 1;
      return json(cluster.overview({ http: httpRouters().length, tcp: cluster.tcpRouters.length }, overviewReads));
    }
    if (url.pathname === '/api/entrypoints') return page(url.pathname, cluster.entryPoints, url.searchParams);
    if (url.pathname === '/api/http/routers') return page(url.pathname, httpRouters(), url.searchParams);
    if (url.pathname === '/api/tcp/routers') return page(url.pathname, cluster.tcpRouters, url.searchParams);
    return failed(`unexpected traefik path ${path}`);
  };

  const removeIngress = (): CommandResult => {
    if (!isPublished(cluster)) return ok();
    if (cluster.ingressRemoval === 'errors') return failed('the server is currently unable to handle the request');
    if (cluster.ingressRemoval === 'works') cluster.objects.delete('together/ingress/together-app');
    return ok('ingress.networking.k8s.io/together-app');
  };
  const deleteObject = (path: string, input: string) => {
    const target = RESOURCE_PATH.exec(path);
    const kind = RESOURCE_KINDS[target?.[3] ?? ''];
    if (target === null || kind === undefined || kind.group !== target[1]) throw new Error(`unexpected resource path ${path}`);
    const { preconditions } = deleteOptionsSchema.parse(JSON.parse(input));
    if (cluster.probeRemoval === 'errors') return failed('Error from server (Forbidden): forbidden');
    const key = objectKey(target[2] ?? '', kind.kind, target[4] ?? '');
    const uid = uidOf(cluster, key);
    if (uid === null) return failed(`Error from server (NotFound): ${target[3] ?? ''} "${target[4] ?? ''}" not found`);
    if (uid !== preconditions.uid) return failed(`Error from server (Conflict): Precondition failed: UID in precondition: ${preconditions.uid}, UID in object meta: ${uid}`);
    if (cluster.probeRemoval === 'works') cluster.objects.delete(key);
    return ok('{"kind":"Status","status":"Success"}');
  };
  const readObject = (namespace: string, kind: string, name: string) => {
    if (cluster.probeRemoval === 'errors') return failed('Error from server (Forbidden): forbidden');
    const object = cluster.objects.get(objectKey(namespace, kind, name));
    return object === undefined ? ok('') : json(object);
  };
  const labelled = (namespace: string, kinds: string) => json({ items: kinds.split(',')
    .flatMap((kind) => storedIn(cluster, namespace, kind))
    .filter((object) => 'togethercommunity.app/edge-probe' in object.metadata.labels) });
  let reachReads = 0;
  const reachStatus = (name: string) => {
    reachReads += 1;
    const key = objectKey('default', 'Pod', name);
    const pod = cluster.reachPod(reachReads);
    const stored = cluster.objects.get(key);
    if (pod === 'missing' || stored === undefined) {
      cluster.objects.delete(key);
      return failed(`Error from server (NotFound): pods "${name}" not found`);
    }
    if (pod === 'replaced') {
      cluster.objects.set(key, { ...stored, metadata: { ...stored.metadata, uid: LATER_POD } });
      return json({ metadata: { name, uid: LATER_POD }, status: { phase: 'Succeeded' } });
    }
    return json({ metadata: { name, uid: uidOf(cluster, key) }, status: { phase: cluster.reachPhase } });
  };
  const podStatus = (namespace: string, name: string) => {
    const pod = cluster.objects.get(objectKey(namespace, 'Pod', name));
    if (pod === undefined) return failed(`pods "${name}" not found`);
    if (namespace === 'default') return reachStatus(name);
    return json({ status: { phase: 'Running', conditions: [{ type: 'Ready', status: cluster.echoReady ? 'True' : 'False' }] } });
  };
  const applyManifests = (input: string) => {
    for (const manifest of parseManifests(input)) store(cluster, manifest);
    return ok('configured');
  };
  const createManifest = (input: string) => {
    const manifests = parseManifests(input);
    const [manifest] = manifests;
    if (manifest === undefined || manifests.length !== 1) throw new Error('kubectl create expects exactly one object');
    const stored = storedSchema.parse(manifest);
    const key = objectKey(stored.metadata.namespace ?? 'together', stored.kind, stored.metadata.name);
    if (!cluster.objects.has(key) && cluster.takenBeforeCreate(stored.kind, stored.metadata.name)) {
      store(cluster, { ...stored, metadata: { ...stored.metadata, uid: ANOTHER_OBJECT } });
    }
    if (cluster.objects.has(key)) return failed(`Error from server (AlreadyExists): ${stored.kind} "${stored.metadata.name}" already exists`);
    const uid = store(cluster, manifest);
    if (cluster.createTimesOut(stored.kind, stored.metadata.name)) return failed(CREATE_TIMEOUT);
    return json({ ...stored, metadata: { ...stored.metadata, uid } });
  };

  const kubectl = (args: readonly string[], input?: string): CommandResult => {
    if (args[0] === 'kustomize') return args[1] === OVERLAY ? ok(RENDER) : failed(`unexpected overlay ${args[1] ?? ''}`);
    if (JSON.stringify(args.slice(0, 3)) !== JSON.stringify(KUBECTL_PREFIX)) throw new Error(`kubectl without ${KUBECTL_PREFIX.join(' ')}: ${args.join(' ')}`);
    const rest = args.slice(3);
    const namespace = rest[0] === '-n' ? rest[1] ?? '' : '';
    if (rest[2] === 'exec') {
      const pod = cluster.appPods[(rest[3] ?? '').replace(/^pod\//u, '')];
      if (pod === undefined) return failed('pod not found');
      if (rest.at(-1) === APP_SETTINGS_PROBE) return ok(`${JSON.stringify({ command: pod.command, settings: pod.settings })}\n`);
      if (rest.slice(-DEMO_PASSWORD_CHECK.length).join(' ') === DEMO_PASSWORD_CHECK.join(' ')) return pod.demoPasswordCheck;
      return { status: pod.health, stdout: '', stderr: '' };
    }
    const command = rest.join(' ');
    const raw = /^get --raw \/api\/v1\/namespaces\/kube-system\/pods\/traefik-0:9000\/proxy(\/.+)$/u.exec(command);
    if (raw !== null) return traefikApi(raw[1] ?? '');
    const removal = /^delete --raw (\S+) -f -$/u.exec(command);
    if (removal !== null) return deleteObject(removal[1] ?? '', input ?? '');
    const owned = /^-n (together|default) get (pod|service|networkpolicy|ingress)\/([a-z0-9-]+) --ignore-not-found -o json$/u.exec(command);
    if (owned !== null) return readObject(namespace, owned[2] ?? '', owned[3] ?? '');
    const pod = /^-n (together|default) get pod (together-(?:edge|reach)-probe-[0-9a-f]{12}) -o json$/u.exec(command);
    if (pod !== null) return podStatus(namespace, pod[2] ?? '');
    const appPodRead = /^-n together get pod (together-app-[a-z0-9-]+) -o json$/u.exec(command);
    if (appPodRead !== null) {
      const name = appPodRead[1] ?? '';
      const read = appPodReads.get(name) ?? 0;
      appPodReads.set(name, read + 1);
      const found = cluster.appPods[name];
      return found === undefined ? failed(`pods "${name}" not found`) : json({ metadata: { name, uid: `uid-${name}` }, status: { containerStatuses: found.containers(read) } });
    }
    if (/^-n default logs pod\/together-reach-probe-[0-9a-f]{12} -c probe$/u.test(command)) return ok(`${cluster.reach}\n`);
    switch (command) {
      case 'get namespace kube-system -o json': return json({ metadata: { uid: CLUSTER_UID } });
      case 'get nodes -o json': return json({ items: cluster.nodeItems ?? [{ metadata: { name: 'node-1' }, status: { addresses: cluster.nodes.map((address) => ({ type: 'InternalIP', address })) } }] });
      case '-n kube-system get service traefik -o json': return json(cluster.service);
      case '-n kube-system get pods -l app.kubernetes.io/name=traefik -o json': return json({ items: cluster.traefikPods });
      case '-n together get ingress -l acme.cert-manager.io/http01-solver=true -o json': return json({ items: cluster.solverIngresses });
      case '-n together get challenges.acme.cert-manager.io -o json': return json({ items: cluster.challenges });
      case 'get clusterissuer letsencrypt -o json': return json(cluster.issuerReady ? ready : {});
      case '-n together get certificate together-app-tls -o json': return json(cluster.certificate);
      case '-n together get secret together-app-tls -o jsonpath={.data.tls\\.crt}': return ok(cluster.secretCertificate);
      case '-n together get endpointslices -l kubernetes.io/service-name=together-app -o json': return json({ items: [{
        ports: [{ port: 48730 }],
        endpoints: Object.entries(cluster.appPods).map(([name, appPodValue]) => ({ addresses: [appPodValue.address], conditions: { ready: true }, targetRef: { kind: 'Pod', name } })),
      }] });
      case '-n together get networkpolicy -o json': return json({ items: cluster.appliedPolicies.map((name) => ({ metadata: { name } })) });
      case '-n together get pod,service,networkpolicy,ingress -l togethercommunity.app/edge-probe -o json': return labelled('together', 'pod,service,networkpolicy,ingress');
      case '-n default get pod -l togethercommunity.app/edge-probe -o json': return labelled('default', 'pod');
      case 'diff -f -': return { status: cluster.diff, stdout: cluster.diff === 1 ? 'policy differs' : '', stderr: '' };
      case '-n together delete ingress together-app --ignore-not-found': return removeIngress();
      case '-n together get ingress together-app --ignore-not-found -o name': return ok(isPublished(cluster) ? 'ingress.networking.k8s.io/together-app' : '');
      case 'apply -f -': return applyManifests(input ?? '');
      case 'create -f - -o json': return createManifest(input ?? '');
      default: throw new Error(`unexpected kubectl ${command}`);
    }
  };

  const curl = (allArgs: readonly string[]): CommandResult => {
    if (JSON.stringify(allArgs.slice(0, DIRECT_CURL.length)) !== JSON.stringify(DIRECT_CURL)) {
      throw new Error(`curl may read a proxy from .curlrc or the environment: ${allArgs.join(' ')}`);
    }
    const args = allArgs.slice(DIRECT_CURL.length);
    const url = args.at(-1) ?? '';
    const resolved = args[args.indexOf('--resolve') + 1] ?? '';
    const client = resolved.includes('[') ? CLIENT_V6 : CLIENT;
    const forged = headerArguments({ program: 'curl', args: [...args] });
    const { host, pathname } = new URL(url);
    if (!resolved.startsWith(`${host}:${url.startsWith('https:') ? '443' : '80'}:`)) throw new Error(`curl without --resolve for ${url}`);
    if (pathname.startsWith('/.well-known/together-edge-probe/')) {
      const probe = podSchema.safeParse(storedIn(cluster, 'together', 'Pod').find((pod) => pod.metadata.name.startsWith('together-edge-probe-')));
      const routed = ingressesOf(cluster).some((ingress) => ingress.spec.rules.some((rule) => rule.http.paths.some((path) => path.path === pathname)));
      if (!probe.success || !routed) return { status: 22, stdout: '', stderr: 'The requested URL returned error: 404' };
      return ok(cluster.echo(probe.data.spec.containers[0]?.env[0]?.value ?? '', forged, client));
    }
    if (url.startsWith('http://')) return cluster.plain(host);
    if (!isPublished(cluster)) return ok('404');
    if (pathname === '/api/health') return ok(cluster.health);
    if (pathname.startsWith('/api/internal/')) return ok(cluster.internal(forged));
    throw new Error(`unexpected curl ${url}`);
  };

  const tools: Tools = {
    run: (program, args, input) => {
      const call: Call = { program, args: [...args], ...(input === undefined ? {} : { input }) };
      if (exitNotes !== null) {
        afterExit.push(call);
        throw new Error('the process has exited');
      }
      calls.push(call);
      if (options.hangAt?.(call) === true) return failed(`${program} did not finish within 90 s and was stopped`, TIMED_OUT);
      const result = program === 'curl' ? curl(args) : kubectl(args, input);
      if (options.failAfter?.(call) === true) throw new Error('lost the connection to the API server');
      if (handler !== null && options.interruptAfter?.(call) === true) {
        const cleanUp = handler;
        handler = null;
        exitNotes = cleanUp();
        throw new Error('the process has exited');
      }
      return result;
    },
    resolve: (host, type) => Promise.resolve(cluster.records[host]?.[type] ?? []),
    servedCertificate: (host, address) => {
      certificateChecks.push(`${host} ${address}`);
      return Promise.resolve(isPublished(cluster) ? cluster.servedLeaf : 'TRAEFIK DEFAULT CERT');
    },
    sleep: (ms) => {
      sleeps.push({ ms, afterCall: calls.length });
      return Promise.resolve();
    },
    pause: () => undefined,
    now: () => NOW,
    log: (message) => {
      logs.push(message);
    },
    onInterrupt: (cleanUp) => {
      handler = cleanUp;
      return () => {
        released = true;
        handler = null;
      };
    },
  };

  const run = (clientIpv6: string | null = null, clientIpv4 = CLIENT) =>
    publish({ context: CONTEXT, cluster: options.cluster ?? CLUSTER_UID, clientIpv4, clientIpv6 }, tools, OVERLAY);
  const refusal = async (clientIpv6: string | null = null, clientIpv4 = CLIENT): Promise<string> => {
    const failure: unknown = await run(clientIpv6, clientIpv4).then(() => null, (cause: unknown) => cause);
    expect(failure).toBeInstanceOf(EdgeRefusal);
    return failure instanceof Error ? failure.message : '';
  };
  const applied = () => calls.filter(writesManifests)
    .flatMap((call) => parseManifests(call.input ?? '').map((manifest) => `${manifest.kind}/${manifest.metadata.name.replace(/[0-9a-f]{12}$/u, '*')}`));
  const indexOf = (predicate: (call: Call) => boolean) => calls.findIndex(predicate);
  return {
    calls, afterExit, logs, certificateChecks, applied, indexOf, run, refusal, sleeps,
    exitNotes: () => exitNotes,
    released: () => released,
  };
};

const withCluster = (change: (cluster: Cluster) => void) => {
  const cluster = healthy();
  change(cluster);
  return cluster;
};
const earlierIngress = (cluster: Cluster) => {
  store(cluster, {
    kind: 'Ingress',
    metadata: { name: 'together-app', namespace: 'together' },
    spec: { rules: HOSTS.map((host) => ({ host, http: { paths: [{ path: '/', pathType: 'Prefix', backend: { service: { name: 'together-app' } } }] } })) },
  });
};
const LEFTOVER = '0a1b2c3d4e5f';
const leftoverEchoProbe = (cluster: Cluster) => {
  const name = `together-edge-probe-${LEFTOVER}`;
  const labels = { 'app.kubernetes.io/name': 'together-edge-probe', 'togethercommunity.app/edge-probe': LEFTOVER };
  for (const kind of ['Pod', 'Service', 'NetworkPolicy']) store(cluster, { kind, metadata: { name, namespace: 'together', labels } });
  store(cluster, {
    kind: 'Ingress',
    metadata: { name, namespace: 'together', labels },
    spec: { rules: HOSTS.map((host) => ({ host, http: { paths: [{ path: `/.well-known/together-edge-probe/${LEFTOVER}`, pathType: 'Exact', backend: { service: { name } } }] } })) },
  });
  store(cluster, {
    kind: 'Pod',
    metadata: { name: `together-reach-probe-${LEFTOVER}`, namespace: 'default', labels: { 'app.kubernetes.io/name': 'together-reach-probe', 'togethercommunity.app/edge-probe': LEFTOVER } },
  });
};
const removalOf = (namespace: string, name: string) => [
  `delete --raw /api/v1/namespaces/${namespace}/pods/${name} -f -`,
  `delete --raw /api/v1/namespaces/${namespace}/services/${name} -f -`,
  `delete --raw /apis/networking.k8s.io/v1/namespaces/${namespace}/networkpolicies/${name} -f -`,
  `delete --raw /apis/networking.k8s.io/v1/namespaces/${namespace}/ingresses/${name} -f -`,
  ...['pod', 'service', 'networkpolicy', 'ingress'].map((kind) => `-n ${namespace} get ${kind}/${name} --ignore-not-found -o json`),
];
const listWalk = (list: string, count: number) => [
  ...Array.from({ length: Math.max(Math.ceil(count / 100), 1) + 1 }, (_, index) => `/api/${list}?page=${String(index + 1)}&per_page=100`),
  `/api/${list}?page=1&per_page=${String(count + 1)}`,
  ...count === 0 ? [] : [`/api/${list}?page=${String(count)}&per_page=1`, `/api/${list}?page=${String(count + 1)}&per_page=1`],
];
const snapshotPaths = (entryPoints: number, routers: number, tcpRouters: number) => {
  const walk = [...listWalk('entrypoints', entryPoints), ...listWalk('http/routers', routers), ...listWalk('tcp/routers', tcpRouters)];
  return ['/api/overview', ...walk, ...walk, '/api/overview'];
};
const extraEntryPoints = (count: number) => Array.from({ length: count }, (_, index) => ({ name: `extra-${String(index)}`, address: `:${String(10000 + index)}/tcp`, forwardedHeaders: {} }));
const unrelatedTcpRouters = (count: number) => Array.from({ length: count }, (_, index) => ({
  name: `unrelated-${String(index)}@kubernetescrd`, rule: `HostSNI(\`db-${String(index)}.example.org\`)`, entryPoints: ['websecure'],
}));
const forgedHeaderNames = (call: Call) => headerArguments(call).map((line) => line.slice(0, line.indexOf(':')));

const without = (object: Json, field: string): Json => Object.fromEntries(Object.entries(object).filter(([key]) => key !== field));
const UNPROVEN = 'the lists of traefik pod traefik-0 could not be proven complete in 3 reads, as they may have changed while they were read; in the last read ';
const shadowAfter = (cluster: Cluster, count: number) => {
  cluster.otherRouters.push(...unrelatedRouters(count), { name: 'shadow@file', provider: 'file', rule: `Host(\`${DOMAIN}\`)`, service: 'shadow@file', entryPoints: ['websecure'], status: 'enabled' });
};
const unrelatedRouters = (count: number) => Array.from({ length: count }, (_, index) => ({
  name: `unrelated-${String(index)}@file`, provider: 'file', rule: `Host(\`site-${String(index)}.example.org\`)`,
  service: 'unrelated@file', entryPoints: ['websecure'], status: 'enabled',
}));
const leftoverRouter = {
  name: `together-together-edge-probe-${LEFTOVER}-staging-example-test--well-known-together-edge-probe-${LEFTOVER}@kubernetes`, provider: 'kubernetes',
  rule: `Host("${DOMAIN}") && Path("/.well-known/together-edge-probe/${LEFTOVER}")`,
  service: `together-together-edge-probe-${LEFTOVER}-http`, entryPoints: ['websecure'], using: ['websecure'], tls: {}, status: 'enabled',
};

describe('publish-staging-edge', () => {
  it('publishes the Ingress last, built in memory, with every kubectl call pinned to the context and a deadline', async () => {
    const cluster = healthy();
    const { calls, applied, indexOf, run, released } = harness(cluster);
    await run();
    expect(applied()).toEqual([
      'NetworkPolicy/staging-acme-solver-ingress', 'Certificate/together-app-tls',
      'Pod/together-edge-probe-*', 'Service/together-edge-probe-*', 'NetworkPolicy/together-edge-probe-*', 'Ingress/together-edge-probe-*',
      'Pod/together-reach-probe-*',
      'Ingress/together-app',
    ]);
    expect(ingressesOf(cluster).map((ingress) => ingress.metadata.name)).toEqual(['together-app']);
    expect(ingressesOf(cluster)[0]?.metadata.annotations).toEqual({
      'traefik.ingress.kubernetes.io/router.entrypoints': 'websecure',
      'traefik.ingress.kubernetes.io/router.tls': 'true',
      'togethercommunity.app/edge-verified-at': '2026-12-22T10:00:00Z',
      'togethercommunity.app/edge-verified-cluster': CLUSTER_UID,
    });
    expect(probesOf(cluster)).toEqual([]);
    const kubectlCalls = calls.filter((call) => call.program === 'kubectl');
    expect(kubectlCalls.filter((call) => call.args[0] === 'kustomize')).toEqual([{ program: 'kubectl', args: ['kustomize', OVERLAY] }]);
    expect(kubectlCalls.filter((call) => call.args[0] !== 'kustomize').every((call) => JSON.stringify(call.args.slice(0, 3)) === JSON.stringify(KUBECTL_PREFIX))).toBe(true);
    expect(calls.filter((call) => call.program === 'curl').every((call) => JSON.stringify(call.args.slice(0, 3)) === JSON.stringify(['--disable', '--noproxy', '*']))).toBe(true);
    expect(indexOf((call) => call.args.includes('certificate'))).toBeLessThan(indexOf(isPublicApply));
    expect(indexOf(isReachApply)).toBeLessThan(indexOf(isPublicApply));
    expect(released()).toBe(true);
  });

  it('sends every forged form of the header the app trusts through each host and edge address', async () => {
    const cluster = withCluster((value) => {
      value.appPods = { 'together-app-7d9-abcde': appPod('10.42.0.7', 'x-real-ip') };
    });
    const { calls, run } = harness(cluster);
    await run();
    expect(calls.filter(isEcho)).toHaveLength(HOSTS.length * 4);
    for (const host of HOSTS) {
      const echoes = calls.filter((call) => isEcho(call) && call.args.includes(`${host}:443:${EDGE}`));
      expect(echoes.map(headerArguments)).toEqual([
        [], ['x-real-ip: 198.51.100.77'], ['x-real-ip: 198.51.100.77, 203.0.113.9'], ['x-real-ip: 198.51.100.77', 'X-REAL-IP: 203.0.113.9'],
      ]);
      for (const call of echoes) expect(call.args).toEqual(expect.arrayContaining(['--fail', '--proto', '=https']));
    }
  });

  it('observes every IPv6 edge address when the hosts publish AAAA records', async () => {
    const cluster = withCluster((value) => {
      for (const record of Object.values(value.records)) record.AAAA = ['2001:db8:0:0::10'];
    });
    const { calls, certificateChecks, run } = harness(cluster);
    await run(CLIENT_V6);
    for (const host of HOSTS) {
      expect(calls.filter((call) => isEcho(call) && call.args.includes(`${host}:443:[${EDGE_V6}]`))).toHaveLength(4);
      expect(calls.filter((call) => call.args.includes(`${host}:80:[${EDGE_V6}]`))).toHaveLength(1);
    }
    expect(certificateChecks.sort()).toEqual(HOSTS.flatMap((host) => [`${host} ${EDGE}`, `${host} ${EDGE_V6}`]).sort());
  });

  it('proves the published route for every host and address: issued leaf, the edge answering plain HTTP itself, internal route refused with forged headers', async () => {
    const { calls, certificateChecks, indexOf, logs, run } = harness(healthy());
    await run();
    const afterPublication = calls.slice(indexOf(isPublicApply) + 1);
    expect(certificateChecks).toEqual(HOSTS.map((host) => `${host} ${EDGE}`));
    for (const host of HOSTS) {
      expect(afterPublication.filter((call) => call.args.at(-1) === `http://${host}/api/health` && call.args.includes(`${host}:80:${EDGE}`))).toHaveLength(1);
      expect(afterPublication.filter((call) => call.args.at(-1) === `https://${host}/api/internal/secret-fingerprints`).map(forgedHeaderNames))
        .toEqual([[], ['x-forwarded-for'], ['x-forwarded-for'], ['x-forwarded-for', 'X-FORWARDED-FOR']]);
      expect(logs).toContain(`Plain HTTP at ${host} at ${EDGE}: the edge answers 404 itself`);
    }
  });

  it('accepts a redirect to HTTPS on plain HTTP', async () => {
    const { logs, run } = harness(withCluster((value) => {
      value.plain = (host) => plainAnswer('308', '', `https://${host}/api/health`);
    }));
    await run();
    for (const host of HOSTS) expect(logs).toContain(`Plain HTTP at ${host} at ${EDGE}: 308 redirect to https://${host}/api/health`);
  });

  it('accepts the router rules of both traefik major versions', async () => {
    const { run } = harness(withCluster((value) => {
      value.quote = '`';
    }));
    await expect(run()).resolves.toBeUndefined();
  });

  it('removes the probes of earlier runs it recognises, confirms they are gone and says what it removed', async () => {
    const cluster = withCluster((value) => {
      leftoverEchoProbe(value);
      earlierIngress(value);
    });
    const { calls, logs, indexOf, run } = harness(cluster);
    await run();
    expect(logs).toEqual(expect.arrayContaining([
      'Removed the public Ingress of an earlier run; it returns only if every check below passes',
      `Removed probes of earlier runs in together: pod/together-edge-probe-${LEFTOVER}, service/together-edge-probe-${LEFTOVER}, `
        + `networkpolicy/together-edge-probe-${LEFTOVER}, ingress/together-edge-probe-${LEFTOVER}`,
      `Removed probes of earlier runs in default: pod/together-reach-probe-${LEFTOVER}`,
    ]));
    expect(probesOf(cluster)).toEqual([]);
    const leftoverRemoval = indexOf((call) => isDelete(call) && call.args.includes(`/api/v1/namespaces/together/pods/together-edge-probe-${LEFTOVER}`));
    expect(calls.slice(leftoverRemoval, leftoverRemoval + 8).map((call) => call.args.slice(3).join(' '))).toEqual(removalOf('together', `together-edge-probe-${LEFTOVER}`));
    expect(new Set(calls.slice(leftoverRemoval, leftoverRemoval + 4).map(preconditionUid)).size).toBe(4);
    expect(indexOf((call) => call.args.includes('-l') && call.args.includes('togethercommunity.app/edge-probe'))).toBeLessThan(indexOf(isIngressRemoval));
    expect(indexOf(isIngressRemoval)).toBeLessThan(leftoverRemoval);
    expect(leftoverRemoval).toBeLessThan(indexOf((call) => call.args.includes('service') && call.args.includes('traefik')));
  });

  it('tolerates the router of a probe it just removed while traefik catches up, and nothing else', async () => {
    const lagging = withCluster((value) => {
      leftoverEchoProbe(value);
      value.otherRouters.push(leftoverRouter);
    });
    await expect(harness(lagging).run()).resolves.toBeUndefined();
    const unknown = withCluster((value) => {
      value.otherRouters.push(leftoverRouter);
    });
    expect(await harness(unknown).refusal()).toContain(`router ${leftoverRouter.name}`);
  });

  it.each<[string, (cluster: Cluster) => void, string]>([
    ['a Service named like a probe', (cluster) => {
      store(cluster, { kind: 'Service', metadata: { name: 'together-edge-probe-cache', namespace: 'together', labels: { 'togethercommunity.app/edge-probe': 'cache' } } });
    }, 'Service/together-edge-probe-cache in together'],
    ['a probe-shaped Pod owned by a controller', (cluster) => {
      store(cluster, {
        kind: 'Pod',
        metadata: {
          name: `together-edge-probe-${LEFTOVER}`, namespace: 'together',
          labels: { 'app.kubernetes.io/name': 'together-edge-probe', 'togethercommunity.app/edge-probe': LEFTOVER },
          ownerReferences: [{ apiVersion: 'apps/v1', kind: 'ReplicaSet', name: 'other', uid: 'replica-uid' }],
        },
      });
    }, `Pod/together-edge-probe-${LEFTOVER} in together`],
    ['a probe-named Ingress that routes the site', (cluster) => {
      store(cluster, {
        kind: 'Ingress',
        metadata: { name: `together-edge-probe-${LEFTOVER}`, namespace: 'together', labels: { 'app.kubernetes.io/name': 'together-edge-probe', 'togethercommunity.app/edge-probe': LEFTOVER } },
        spec: { rules: [{ host: DOMAIN, http: { paths: [{ path: '/', pathType: 'Prefix', backend: { service: { name: 'together-app' } } }] } }] },
      });
    }, `Ingress/together-edge-probe-${LEFTOVER} in together`],
    ['a reach-probe Pod with an extra label', (cluster) => {
      store(cluster, {
        kind: 'Pod',
        metadata: {
          name: `together-reach-probe-${LEFTOVER}`, namespace: 'default',
          labels: { 'app.kubernetes.io/name': 'together-reach-probe', 'togethercommunity.app/edge-probe': LEFTOVER, team: 'platform' },
        },
      });
    }, `Pod/together-reach-probe-${LEFTOVER} in default`],
  ])('stops before any change and names %s that carries the probe label', async (_case, change, named) => {
    const cluster = withCluster((value) => {
      earlierIngress(value);
      change(value);
    });
    const before = [...cluster.objects.keys()];
    const { calls, refusal } = harness(cluster);
    const reason = await refusal();
    expect(reason).toContain(`${named} carries the label togethercommunity.app/edge-probe but is not a probe this command creates; it was left untouched and nothing was changed.`);
    expect(calls.filter(isDelete)).toEqual([]);
    expect(calls.filter((call) => call.args.includes('apply'))).toEqual([]);
    expect([...cluster.objects.keys()]).toEqual(before);
  });

  it('stops before any change when the context reaches another cluster than --cluster names', async () => {
    const cluster = withCluster(earlierIngress);
    const { calls, refusal } = harness(cluster, { cluster: 'cluster-uid-2' });
    const reason = await refusal();
    expect(reason).toBe(`context ${CONTEXT} reaches the cluster whose kube-system namespace is ${CLUSTER_UID}, not cluster-uid-2 given with --cluster; nothing was changed.`);
    expect(calls.filter((call) => call.program === 'kubectl' && call.args[0] !== 'kustomize').map((call) => call.args.slice(3).join(' ')))
      .toEqual(['get namespace kube-system -o json']);
    expect(isPublished(cluster)).toBe(true);
  });

  it('refuses when probes of earlier runs are not confirmed removed', async () => {
    const cluster = withCluster((value) => {
      leftoverEchoProbe(value);
      value.probeRemoval = 'is ignored';
    });
    const reason = await harness(cluster).refusal();
    expect(reason).toContain(`probes of earlier runs in together were not confirmed removed; still present: pod/together-edge-probe-${LEFTOVER}, `
      + `service/together-edge-probe-${LEFTOVER}, networkpolicy/together-edge-probe-${LEFTOVER}, ingress/together-edge-probe-${LEFTOVER}.`);
    expect(reason).toContain('No public Ingress exists.');
  });

  it('labels every probe, bounds its life and removes the edge probe right after the observation', async () => {
    const { calls, indexOf, run } = harness(healthy());
    await run();
    const creates = calls.filter(isProbeApply);
    expect(creates.map((call) => call.args.slice(3))).toEqual(Array.from({ length: 4 }, () => ['create', '-f', '-', '-o', 'json']));
    const manifests = creates.flatMap((call) => parseManifests(call.input ?? ''));
    const nonces = manifests.map((manifest) => labelsSchema.parse(manifest).metadata.labels['togethercommunity.app/edge-probe']);
    expect(nonces).toEqual(Array.from({ length: 4 }, () => expect.stringMatching(/^[0-9a-f]{12}$/u)));
    const echo = podSchema.parse(manifests[0]);
    expect(echo.spec.activeDeadlineSeconds).toBe(600);
    expect(echo.spec.terminationGracePeriodSeconds).toBe(1);
    const removal = indexOf(isProbeRemoval);
    expect(removal).toBe(calls.findLastIndex(isEcho) + 1);
    expect(calls.slice(removal, removal + 8).map((call) => call.args.slice(3).join(' '))).toEqual(removalOf('together', echo.metadata.name));
    const reach = podSchema.parse(parseManifests(calls.find(isReachApply)?.input ?? '')[0]);
    expect(reach.metadata.labels).toEqual({ 'app.kubernetes.io/name': 'together-reach-probe', 'togethercommunity.app/edge-probe': nonces[0] });
    expect(reach.spec.activeDeadlineSeconds).toBe(300);
    expect(reach.spec.terminationGracePeriodSeconds).toBe(1);
    expect(reach.spec.containers[0]?.command.slice(-2)).toEqual(['together-app.together.svc.cluster.local:48730', '10.42.0.7:48730']);
    const reachRemoval = indexOf(isReachRemoval);
    expect(calls.slice(reachRemoval, reachRemoval + 2).map((call) => call.args.slice(3).join(' '))).toEqual([
      `delete --raw /api/v1/namespaces/default/pods/${reach.metadata.name} -f -`,
      `-n default get pod/${reach.metadata.name} --ignore-not-found -o json`,
    ]);
  });

  it('reports whether the app port refused or dropped the probe from outside the namespace', async () => {
    const { logs, run } = harness(healthy());
    await run();
    expect(logs).toContain('App port from outside the namespace: together-app.together.svc.cluster.local:48730 timed out, 10.42.0.7:48730 refused');
  });

  it('removes the reachability probe when its answer refuses', async () => {
    const cluster = withCluster((value) => {
      value.reach = JSON.stringify({ control: 'connected', targets: [{ target: '10.42.0.7:48730', outcome: 'connected' }] });
    });
    const { calls, refusal } = harness(cluster);
    await refusal();
    expect(calls.findLastIndex(isReachRemoval)).toBeGreaterThan(calls.findIndex(isReachApply));
    expect(probesOf(cluster)).toEqual([]);
  });

  it.each<[string, (cluster: Cluster) => void, string, { clientIpv4?: string }?]>([
    ['the traefik API cannot be read', (cluster) => {
      cluster.api = false;
    }, 'does not serve its API at /api/overview'],
    ['no running traefik pod exists', (cluster) => {
      cluster.traefikPods = [];
    }, 'no running traefik pod'],
    ['the websecure entry point trusts forwarded headers from anyone', (cluster) => {
      cluster.entryPoints = cluster.entryPoints.map((entryPoint) => entryPoint.name === 'websecure' ? { ...entryPoint, forwardedHeaders: { insecure: true } } : entryPoint);
    }, 'trusts forwardedHeaders from any client'],
    ['the websecure entry point accepts the PROXY protocol from a network', (cluster) => {
      cluster.entryPoints = cluster.entryPoints.map((entryPoint) => entryPoint.name === 'websecure' ? { ...entryPoint, proxyProtocol: { trustedIPs: ['10.0.0.0/8'] } } : entryPoint);
    }, 'trusts proxyProtocol from 10.0.0.0/8'],
    ['port 443 does not reach the websecure entry point', (cluster) => {
      cluster.service = traefikServiceSpec('Local', [{ port: 443, targetPort: 'web' }]);
    }, 'does not serve port 443'],
    ['a Service port has no entry point', (cluster) => {
      cluster.service = traefikServiceSpec('Local', [{ port: 443, targetPort: 'websecure' }, { port: 8080, targetPort: 8080 }]);
    }, 'no entry point for Service port 8080'],
    ['another router may match any host', (cluster) => {
      cluster.otherRouters.push({ name: 'catch-all@file', provider: 'file', rule: 'HostRegexp(`{any:.+}`)', service: 'other', entryPoints: ['websecure'], status: 'enabled' });
    }, 'router catch-all@file'],
    ['another Ingress serves a public host', (cluster) => {
      cluster.otherRouters.push({
        name: 'together-legacy-start-staging-example-test@kubernetes', provider: 'kubernetes',
        rule: `Host("start.${DOMAIN}")`, service: 'together-legacy-http', entryPoints: ['web'], status: 'enabled',
      });
    }, 'router together-legacy-start-staging-example-test@kubernetes'],
    ['a router for a public host sits beyond the first page of the API', (cluster) => {
      cluster.otherRouters.push(...unrelatedRouters(100), { name: 'shadow@file', provider: 'file', rule: `Host(\`${DOMAIN}\`)`, service: 'shadow@file', entryPoints: ['websecure'], status: 'enabled' });
    }, 'router shadow@file'],
    ['the API lists more routers than can be read completely', (cluster) => {
      cluster.otherRouters.push(...unrelatedRouters(6400));
    }, 'lists more than 6400 entries at /api/http/routers, so the list cannot be proven complete'],
    ['the API caps per_page and a router for a public host sits on a later page', (cluster) => {
      cluster.paging = 'caps per_page';
      shadowAfter(cluster, 100);
    }, `${UNPROVEN}/api/http/routers ended after 103 entries page by page, but one page of 104 entries did not hold exactly those entries in order`],
    ['the API ignores per_page and a router for a public host sits on a later page', (cluster) => {
      cluster.paging = 'ignores per_page';
      shadowAfter(cluster, 100);
    }, `${UNPROVEN}/api/entrypoints ended after 3 entries page by page, but at one entry a page, page 3 did not hold only websecure or page 4 was not refused`],
    ['the API refuses a later page of the entry points for another reason than its end', (cluster) => {
      cluster.entryPoints.push(...extraEntryPoints(98));
      cluster.paging = 'rejects page 2';
      cluster.pagedLists = ['/api/entrypoints'];
    }, `${UNPROVEN}/api/entrypoints ended after 100 entries page by page, but one page of 101 entries did not hold exactly those entries in order`],
    ['the API ignores page on the HTTP routers only and a router for a public host sits beyond the first page', (cluster) => {
      cluster.paging = 'ignores page';
      cluster.pagedLists = ['/api/http/routers'];
      shadowAfter(cluster, 100);
    }, `${UNPROVEN}/api/http/routers listed dashboard@internal again on page 2`],
    ['the API ignores page on the TCP routers only', (cluster) => {
      cluster.paging = 'ignores page';
      cluster.pagedLists = ['/api/tcp/routers'];
      cluster.tcpRouters = unrelatedTcpRouters(1);
    }, `${UNPROVEN}/api/tcp/routers listed unrelated-0@kubernetescrd again on page 2`],
    ['a TCP router passes TLS through for every host beyond the first page of TCP routers', (cluster) => {
      cluster.tcpRouters = [...unrelatedTcpRouters(150), { name: 'passthrough@kubernetescrd', rule: 'HostSNI(`*`)', entryPoints: ['websecure'] }];
    }, 'TCP router passthrough@kubernetescrd'],
    ['the overview counts more routers after the lists than before while the lists match the first count', (cluster) => {
      cluster.overview = (totals, read) => ({ http: { routers: { total: totals.http + (read % 2 === 0 ? 1 : 0) } }, tcp: { routers: { total: totals.tcp } } });
    }, `${UNPROVEN}/api/overview counted routers as {"http":2,"tcp":0} before the lists and {"http":3,"tcp":0} after, but the lists held {"http":2,"tcp":0}`],
    ['the lists change between two walks in every read', (cluster) => {
      cluster.beforeList = (path, query) => {
        const [first] = cluster.otherRouters;
        if (path === '/api/entrypoints' && query.get('page') === '1' && query.get('per_page') === '100' && first !== undefined) {
          cluster.otherRouters[0] = { ...first, name: first.name === 'dashboard@internal' ? 'dashboard-next@internal' : 'dashboard@internal' };
        }
      };
    }, `${UNPROVEN}two consecutive walks listed different entries`],
    ['the API ignores page and a router for a public host sits beyond the first page', (cluster) => {
      cluster.paging = 'ignores page';
      shadowAfter(cluster, 100);
    }, `${UNPROVEN}/api/entrypoints listed traefik again on page 2`],
    ['the API answers pages shorter than per_page and so skips a router for a public host', (cluster) => {
      cluster.paging = 'truncates pages';
      shadowAfter(cluster, 48);
    }, `${UNPROVEN}/api/http/routers ended after 40 entries page by page, but at one entry a page, page 40 did not hold only unrelated-37@file or page 41 was not refused`],
    ['the API answers an empty page past the end of a list', (cluster) => {
      cluster.paging = 'answers an empty page past the end';
    }, `${UNPROVEN}/api/entrypoints answered page 2 with an empty page instead of refusing it`],
    ['the page that confirms the end of a list holds the names read in another order', (cluster) => {
      cluster.paging = 'reorders the page that confirms the end';
    }, `${UNPROVEN}/api/entrypoints ended after 3 entries page by page, but one page of 4 entries did not hold exactly those entries in order`],
    ['the API rejects the first page of a list', (cluster) => {
      cluster.paging = 'rejects every page';
    }, 'does not serve its API at /api/entrypoints on its internal entry point, so its effective configuration cannot be checked: Error from server (BadRequest)'],
    ['the API fails in another way past the end of a list', (cluster) => {
      cluster.paging = 'fails past the end';
    }, 'does not serve its API at /api/entrypoints on its internal entry point, so its effective configuration cannot be checked: Error from server (ServiceUnavailable)'],
    ['the overview counts more routers than the lists hold in every read', (cluster) => {
      cluster.overview = (totals) => ({ http: { routers: { total: totals.http + 1 } }, tcp: { routers: { total: totals.tcp } } });
    }, `${UNPROVEN}/api/overview counted routers as {"http":3,"tcp":0} before the lists and {"http":3,"tcp":0} after, but the lists held {"http":2,"tcp":0}`],
    ['an incomplete list of TCP routers ends at exactly 100 entries behind an API that refuses every later offset', (cluster) => {
      cluster.tcpRouters = [...unrelatedTcpRouters(150), { name: 'passthrough@kubernetescrd', rule: 'HostSNI(`*`)', entryPoints: ['websecure'] }];
      cluster.refusedFrom = 100;
    }, `${UNPROVEN}/api/tcp/routers ended after 100 entries page by page, but one page of 101 entries did not hold exactly those entries in order`],
    ['an incomplete list of HTTP routers ends at exactly 200 entries behind an API that refuses every later offset', (cluster) => {
      shadowAfter(cluster, 248);
      cluster.refusedFrom = 200;
    }, `${UNPROVEN}/api/http/routers ended after 200 entries page by page, but one page of 201 entries did not hold exactly those entries in order`],
    ['an incomplete list of entry points ends at exactly 100 entries behind an API that refuses every later offset', (cluster) => {
      cluster.entryPoints.push(...extraEntryPoints(147));
      cluster.refusedFrom = 100;
    }, `${UNPROVEN}/api/entrypoints ended after 100 entries page by page, but one page of 101 entries did not hold exactly those entries in order`],
    ['an incomplete list of entry points ends at exactly 200 entries behind an API that refuses every later offset', (cluster) => {
      cluster.entryPoints.push(...extraEntryPoints(297));
      cluster.refusedFrom = 200;
    }, `${UNPROVEN}/api/entrypoints ended after 200 entries page by page, but one page of 201 entries did not hold exactly those entries in order`],
    ['the overview reports no router total', (cluster) => {
      cluster.overview = (totals) => ({ http: { routers: {} }, tcp: { routers: { total: totals.tcp } } });
    }, 'answered /api/overview in an unknown shape: http.routers.total Required'],
    ['a node reports no status', (cluster) => {
      cluster.nodeItems = [{ metadata: { name: 'node-1' } }];
    }, 'node node-1 reports no IP address'],
    ['a node reports no addresses', (cluster) => {
      cluster.nodeItems = [{ metadata: { name: 'node-1' }, status: {} }];
    }, 'node node-1 reports no IP address'],
    ['a node reports an empty address list', (cluster) => {
      cluster.nodeItems = [{ metadata: { name: 'node-1' }, status: { addresses: [{ type: 'InternalIP', address: NODE }] } }, { metadata: { name: 'node-2' }, status: { addresses: [] } }];
    }, 'node node-2 reports no IP address'],
    ['a node reports only a host name', (cluster) => {
      cluster.nodeItems = [
        { metadata: { name: 'node-1' }, status: { addresses: [{ type: 'InternalIP', address: NODE }] } },
        { metadata: { name: 'node-2' }, status: { addresses: [{ type: 'Hostname', address: 'node-2' }] } },
      ];
    }, 'node node-2 reports no IP address, so a client address equal to one of its addresses could not be recognised'],
    ['a router for a public host reports no entry point', (cluster) => {
      cluster.otherRouters.push({ name: 'stray@file', provider: 'file', rule: `Host(\`${DOMAIN}\`)`, service: 'stray@file', status: 'enabled' });
    }, 'traefik reports no entry point for router stray@file'],
    ['a router for a public host reports an empty entry point list', (cluster) => {
      cluster.otherRouters.push({ name: 'stray@file', provider: 'file', rule: `Host(\`${DOMAIN}\`)`, service: 'stray@file', entryPoints: [], using: [], status: 'enabled' });
    }, 'traefik reports no entry point for router stray@file'],
    ['a TCP router passes TLS through for every host', (cluster) => {
      cluster.tcpRouters = [{ name: 'passthrough@kubernetescrd', rule: 'HostSNI(`*`)', entryPoints: ['websecure'] }];
    }, 'TCP router passthrough@kubernetescrd'],
    ['a TCP router for every host reports no entry point', (cluster) => {
      cluster.tcpRouters = [{ name: 'passthrough@kubernetescrd', rule: 'HostSNI(`*`)' }];
    }, 'traefik reports no entry point for router passthrough@kubernetescrd'],
    ['an HTTP-01 solver router has no live challenge behind it', (cluster) => {
      cluster.challenges = [];
    }, `router ${SOLVER_ROUTER.name}`],
    ['the solver challenge belongs to another issuer', (cluster) => {
      cluster.challenges = [challenge({ issuerRef: { kind: 'Issuer', name: 'letsencrypt' } })];
    }, `router ${SOLVER_ROUTER.name}`],
    ['the solver challenge is for another token', (cluster) => {
      cluster.challenges = [challenge({ token: 'other-token' })];
    }, `router ${SOLVER_ROUTER.name}`],
    ['the solver challenge is for a host outside the site', (cluster) => {
      cluster.challenges = [challenge({ dnsName: 'other.example.org' })];
    }, `router ${SOLVER_ROUTER.name}`],
    ['the solver Ingress is owned by another object of that name', (cluster) => {
      cluster.solverIngresses = [solverIngress({ apiVersion: 'acme.cert-manager.io/v1', kind: 'Challenge', name: 'together-app-tls-1-2345', uid: 'challenge-uid-2' })];
    }, `router ${SOLVER_ROUTER.name}`],
    ['the solver Ingress is not a cert-manager solver', (cluster) => {
      const shadow = solverIngress();
      cluster.solverIngresses = [{ ...shadow, metadata: { ...shadow.metadata, name: 'site-shadow' } }];
    }, `router ${SOLVER_ROUTER.name}`],
    ['the entry point runs a middleware before the probe', (cluster) => {
      cluster.entryPointMiddlewares = ['rewrite-headers@file'];
    }, 'runs middlewares rewrite-headers@file'],
    ['the probe routers also listen on plain HTTP', (cluster) => {
      cluster.routerChange = (router, ingress) =>
        ingress.startsWith('together-edge-probe-') ? { ...router, entryPoints: ['web', 'websecure'], using: ['web', 'websecure'] } : router;
    }, 'instead of enabled with TLS on websecure only'],
    ['traefik never picks up the probe', (cluster) => {
      cluster.routersAppear = () => false;
    }, 'did not pick up the edge probe routers'],
    ['the edge probe never becomes ready', (cluster) => {
      cluster.echoReady = false;
    }, 'the edge probe did not become ready within three minutes'],
    ['traefik sees node addresses', (cluster) => {
      cluster.service = traefikServiceSpec('Cluster', []);
    }, 'LoadBalancer/Local'],
    ['the client address belongs to a node', () => undefined, 'is an address of the cluster itself', { clientIpv4: NODE }],
    ['the client address is the load balancer', () => undefined, 'is an address of the cluster itself', { clientIpv4: EDGE }],
    ['a host has no A record', (cluster) => {
      cluster.records[`acme.${DOMAIN}`] = { A: [], AAAA: [] };
    }, 'no A record'],
    ['an A record points elsewhere', (cluster) => {
      cluster.records[`start.${DOMAIN}`] = { A: [EDGE, '198.51.100.4'], AAAA: [] };
    }, '198.51.100.4'],
    ['an AAAA record points elsewhere', (cluster) => {
      cluster.records[DOMAIN] = { A: [EDGE], AAAA: ['2001:db8::99'] };
    }, '2001:db8::99'],
    ['an AAAA record exists without an IPv6 client address', (cluster) => {
      cluster.records[DOMAIN] = { A: [EDGE], AAAA: [EDGE_V6] };
    }, '--client-ipv6'],
    ['the issuer is not ready', (cluster) => {
      cluster.issuerReady = false;
    }, 'ClusterIssuer letsencrypt is not Ready'],
    ['the certificate is ready only for an earlier generation', (cluster) => {
      cluster.certificate = { metadata: { generation: 3 }, status: { conditions: [{ type: 'Ready', status: 'True', observedGeneration: 2 }] } };
    }, 'did not become Ready'],
    ['the Secret holds no certificate', (cluster) => {
      cluster.secretCertificate = Buffer.from('not a certificate').toString('base64');
    }, 'holds no readable certificate'],
    ['the app Service has no ready endpoint', (cluster) => {
      cluster.appPods = {};
    }, 'no ready endpoint'],
    ['the app is down', (cluster) => {
      cluster.appPods = { 'together-app-7d9-abcde': { ...appPod('10.42.0.7'), health: 1 } };
    }, 'does not answer its own health check'],
    ['process 1 is not the app server', (cluster) => {
      cluster.appPods = { 'together-app-7d9-abcde': { ...appPod('10.42.0.7'), command: ['sh', '-c', 'node apps/server/src/entry.node.js'] } };
    }, 'not the app server'],
    ['the app serves internal routes through the proxy', (cluster) => {
      const pod = appPod('10.42.0.7');
      cluster.appPods = { 'together-app-7d9-abcde': { ...pod, settings: { ...pod.settings, INTERNAL_ROUTES: 'all' } } };
    }, 'INTERNAL_ROUTES=all instead of unproxied-only'],
    ['the app trusts no proxy header', (cluster) => {
      cluster.appPods = { 'together-app-7d9-abcde': appPod('10.42.0.7', null) };
    }, 'trusts no proxy header'],
    ['the app pods trust different headers', (cluster) => {
      cluster.appPods = { 'together-app-7d9-abcde': appPod('10.42.0.7'), 'together-app-7d9-fghij': appPod('10.42.0.8', 'x-real-ip') };
    }, 'trust different proxy headers: x-forwarded-for, x-real-ip'],
    ['the app trusts a header the proxy passes through', (cluster) => {
      cluster.appPods = { 'together-app-7d9-abcde': appPod('10.42.0.7', 'x-client-ip') };
    }, 'instead of exactly 203.0.113.50'],
    ['a forged header reaches the backend', (cluster) => {
      cluster.echo = (header, forged, client) => JSON.stringify({ header, values: [forged.length === 0 ? client : `198.51.100.77, ${client}`] });
    }, 'instead of exactly'],
    ['the backend sees another address than the client', (cluster) => {
      cluster.echo = (header) => JSON.stringify({ header, values: ['10.42.0.1'] });
    }, 'instead of exactly'],
    ['the probe observes another header than the app trusts', (cluster) => {
      cluster.echo = (_header, _forged, client) => JSON.stringify({ header: 'x-real-ip', values: [client] });
    }, 'observed x-real-ip instead of x-forwarded-for'],
    ['the edge probe never answers', (cluster) => {
      cluster.echo = () => 'gateway timeout';
    }, 'no readable answer'],
    ['the edge probe removal errors', (cluster) => {
      cluster.probeRemoval = 'errors';
    }, 'The edge probe was not confirmed removed; still present in together: pod/together-edge-probe-'],
    ['the edge probe removal is ignored', (cluster) => {
      cluster.probeRemoval = 'is ignored';
    }, 'networkpolicy/together-edge-probe-'],
    ['another namespace reaches the app port', (cluster) => {
      cluster.reach = JSON.stringify({ control: 'connected', targets: [{ target: '10.42.0.7:48730', outcome: 'connected' }] });
    }, 'reached 10.42.0.7:48730'],
    ['the reachability probe has no network at all', (cluster) => {
      cluster.reach = JSON.stringify({ control: 'timed out', targets: [{ target: '10.42.0.7:48730', outcome: 'timed out' }] });
    }, 'could not reach cluster DNS'],
    ['the reachability probe fails', (cluster) => {
      cluster.reachPhase = 'Failed';
    }, 'the reachability probe did not complete (phase Failed)'],
    ['the reachability probe never finishes', (cluster) => {
      cluster.reachPhase = 'Pending';
    }, 'the reachability probe did not complete (phase Pending)'],
    ['a foreign policy is applied', (cluster) => {
      cluster.appliedPolicies = [...POLICIES, 'allow-same-namespace'];
    }, 'allow-same-namespace'],
    ['an overlay policy is missing', (cluster) => {
      cluster.appliedPolicies = POLICIES.filter((name) => name !== 'staging-app-ingress');
    }, 'staging-app-ingress'],
    ['an applied policy differs from the render', (cluster) => {
      cluster.diff = 1;
    }, 'differ from the overlay'],
  ])('publishes nothing when %s', async (_case, change, message, clients = {}) => {
    const cluster = withCluster(change);
    const { applied, calls, refusal } = harness(cluster);
    const reason = await refusal(null, clients.clientIpv4 ?? CLIENT);
    expect(reason).toContain(message);
    expect(reason).toContain('No public Ingress exists.');
    expect(applied()).not.toContain('Ingress/together-app');
    expect(isPublished(cluster)).toBe(false);
    expect(calls.some(isProbeRemoval)).toBe(calls.some(isProbeApply));
    if (cluster.probeRemoval === 'works') expect(probesOf(cluster)).toEqual([]);
  });

  it('counts the seeded accounts on the demo password in every app pod, between two reads of the same container, before the Ingress', async () => {
    const cluster = withCluster((value) => {
      value.appPods = { 'together-app-7d9-abcde': appPod('10.42.0.7'), 'together-app-7d9-fghij': appPod('10.42.0.8') };
    });
    const { calls, indexOf, logs, run } = harness(cluster);
    await run();
    expect(isPublished(cluster)).toBe(true);
    const checks = calls.filter(isDemoPasswordCheck);
    expect(checks.map((call) => call.args.slice(3).join(' '))).toEqual(['together-app-7d9-abcde', 'together-app-7d9-fghij'].map((pod) =>
      `-n together exec pod/${pod} -c app -- node --max-old-space-size=48 adapters/db/demo-password-check.js`));
    for (const check of checks) {
      const at = calls.indexOf(check);
      const pod = (check.args[6] ?? '').replace(/^pod\//u, '');
      const reads = calls.flatMap((call, index) => isAppPodRead(call) && call.args.includes(pod) ? [index] : []);
      const settings = calls.findIndex((call) => call.args.at(-1) === APP_SETTINGS_PROBE && call.args.includes(`pod/${pod}`));
      expect(reads).toHaveLength(2);
      expect(reads[0]).toBeLessThan(settings);
      expect(settings).toBeLessThan(at);
      expect(reads[1]).toBeGreaterThan(at);
      expect(at).toBeLessThan(indexOf(isPublicApply));
    }
    expect(logs).toContain('Seeded accounts accepting the shared demo password in the database of the app in pod together-app-7d9-fghij: 0');
  });

  it.each<[string, Partial<AppPod>, string]>([
    ['one seeded account accepts the demo password', { demoPasswordCheck: demoPasswordAnswer(1) }, '1 seeded accounts in the database of the app in pod together-app-7d9-abcde accept the shared demo password'],
    ['several seeded accounts accept the demo password', { demoPasswordCheck: demoPasswordAnswer(4) }, '4 seeded accounts in the database of the app in pod together-app-7d9-abcde accept the shared demo password'],
    ['the check prints no JSON', { demoPasswordCheck: { status: 0, stdout: 'counted\n', stderr: '' } }, 'the demo password check in pod together-app-7d9-abcde gave no readable answer'],
    ['the check prints a field it does not own', { demoPasswordCheck: { status: 0, stdout: `${JSON.stringify({ command: APP_COMMAND, count: 0, accounts: [] })}\n`, stderr: '' } }, 'gave no readable answer'],
    ['the check prints a negative count', { demoPasswordCheck: demoPasswordAnswer(-1) }, 'gave no readable answer'],
    ['the check does not finish in time', { demoPasswordCheck: { status: TIMED_OUT, stdout: '', stderr: 'kubectl did not finish within 90 s and was stopped' } }, 'the demo password check in pod together-app-7d9-abcde did not finish within 90 s'],
    ['the check exits with an error', { demoPasswordCheck: { status: 1, stdout: '', stderr: 'The demo password check could not count the seeded accounts' } }, 'the demo password check in pod together-app-7d9-abcde exited with status 1'],
    ['the check runs out of its heap', { demoPasswordCheck: { status: 134, stdout: '', stderr: 'JavaScript heap out of memory' } }, 'the demo password check in pod together-app-7d9-abcde exited with status 134'],
    ['the app process has no database setting', { demoPasswordCheck: demoPasswordAnswer(null) }, 'the app process in pod together-app-7d9-abcde has no DATABASE_URL'],
    ['process 1 is another program during the check', { demoPasswordCheck: { status: 0, stdout: `${JSON.stringify({ command: ['sh'], count: 0 })}\n`, stderr: '' } }, 'process 1 in pod together-app-7d9-abcde was not the app server during the demo password check'],
    ['the app container restarts between the settings and the check', { containers: (read) => [{ name: 'app', containerID: `containerd://app-${String(read)}`, restartCount: read }] }, 'the app container in pod together-app-7d9-abcde changed between its settings and the demo password check'],
    ['the app container is gone after the check', { containers: (read) => read === 0 ? [{ name: 'app', containerID: 'containerd://app-1', restartCount: 0 }] : [] }, 'could not tell which app container runs in pod together-app-7d9-abcde'],
  ])('publishes nothing when %s', async (_case, change, message) => {
    const cluster = withCluster((value) => {
      value.appPods = { 'together-app-7d9-abcde': { ...appPod('10.42.0.7'), ...change } };
    });
    const { applied, calls, refusal } = harness(cluster);
    const reason = await refusal();
    expect(reason).toContain(message);
    expect(reason).toContain(`; ${DEMO_PASSWORD_REMEDY}. No public Ingress exists.`);
    expect(applied()).not.toContain('Ingress/together-app');
    expect(calls.some(isPublicApply)).toBe(false);
    expect(isPublished(cluster)).toBe(false);
  });

  it('ends the run with the remedy when kubectl itself stops at the demo password check', async () => {
    const cluster = healthy();
    const reason = await harness(cluster, { hangAt: isDemoPasswordCheck }).refusal();
    expect(reason).toBe(`the demo password check in pod together-app-7d9-abcde did not finish within 90 s, so it is not established that no seeded account accepts the shared demo password; ${DEMO_PASSWORD_REMEDY}. No public Ingress exists.`);
    expect(isPublished(cluster)).toBe(false);
  });

  const LEAKED = ['postgres://together:hunter2@db.internal.example.test:5432/together', '$scrypt$N=16384$c2FsdA$aGFzaA', 'Example Seeded Creator', 'creator@example.test'];
  it.each<[string, CommandResult]>([
    ['a failing check', { status: 1, stdout: '', stderr: LEAKED.join(' ') }],
    ['an unreadable answer', { status: 0, stdout: `${LEAKED.join(' ')}\n`, stderr: LEAKED.join(' ') }],
    ['a non-zero count', { status: 0, stdout: `${JSON.stringify({ command: APP_COMMAND, count: 2 })}\n`, stderr: LEAKED.join(' ') }],
  ])('keeps the database address, hashes, names and emails out of the run output on %s', async (_case, demoPasswordCheck) => {
    const cluster = withCluster((value) => {
      value.appPods = { 'together-app-7d9-abcde': { ...appPod('10.42.0.7'), demoPasswordCheck } };
    });
    const { calls, logs, refusal } = harness(cluster);
    const output = [await refusal(), ...logs, ...calls.flatMap((call) => [...call.args, call.input ?? ''])].join('\n');
    for (const value of LEAKED) expect(output).not.toContain(value);
    expect(isPublished(cluster)).toBe(false);
  });

  it.each<[string, (router: Json) => Json, string]>([
    ['name', (router) => without(router, 'name'), '0.name'],
    ['provider', (router) => without(router, 'provider'), '0.provider'],
    ['rule', (router) => without(router, 'rule'), '0.rule'],
    ['service', (router) => without(router, 'service'), '0.service'],
    ['status', (router) => without(router, 'status'), '0.status'],
    ['an empty rule', (router) => ({ ...router, rule: '' }), '0.rule'],
  ])('refuses a router whose %s is missing instead of assuming a default', async (_field, change, path) => {
    const cluster = withCluster((value) => {
      value.otherRouters = value.otherRouters.map((router, index) => index === 0 ? change(router) : router);
    });
    const reason = await harness(cluster).refusal();
    expect(reason).toContain(`answered /api/http/routers in an unknown shape: ${path}`);
    expect(reason).toContain('No public Ingress exists.');
  });

  it.each<[string, string]>([['name', '1.name'], ['address', '1.address'], ['forwardedHeaders', '1.forwardedHeaders']])(
    'refuses an entry point whose %s is missing',
    async (field, path) => {
      const cluster = withCluster((value) => {
        value.entryPoints = value.entryPoints.map((entryPoint, index) => index === 1 ? without(entryPoint, field) : entryPoint);
      });
      expect(await harness(cluster).refusal()).toContain(`answered /api/entrypoints in an unknown shape: ${path}`);
    },
  );

  it.each<[string]>([['name'], ['rule']])('refuses a TCP router whose %s is missing', async (field) => {
    const cluster = withCluster((value) => {
      value.tcpRouters = [without({ name: 'database@kubernetescrd', rule: 'HostSNI(`db.example.org`)', entryPoints: ['postgres'] }, field)];
    });
    expect(await harness(cluster).refusal()).toContain(`answered /api/tcp/routers in an unknown shape: 0.${field}`);
  });

  it.each<[string, (cluster: Cluster) => void]>([
    ['a router without entry points serves only other hosts', (cluster) => {
      cluster.otherRouters.push({ name: 'other-site@file', provider: 'file', rule: 'Host(`other.example.org`)', service: 'other@file', status: 'enabled' });
    }],
    ['routers report no middlewares field', (cluster) => {
      cluster.routerChange = (router) => without(router, 'middlewares');
    }],
    ['routers report only entryPoints and not using', (cluster) => {
      cluster.routerChange = (router) => without(router, 'using');
    }],
    ['a hundred unrelated routers fill the first page', (cluster) => {
      cluster.otherRouters.push(...unrelatedRouters(100));
    }],
    ['more entry points than fit on a page exist', (cluster) => {
      cluster.entryPoints.push(...extraEntryPoints(98));
    }],
    ['exactly one TCP router exists', (cluster) => {
      cluster.tcpRouters = unrelatedTcpRouters(1);
    }],
    ['exactly 100 TCP routers exist', (cluster) => {
      cluster.tcpRouters = unrelatedTcpRouters(100);
    }],
    ['exactly 200 TCP routers exist', (cluster) => {
      cluster.tcpRouters = unrelatedTcpRouters(200);
    }],
    ['exactly 100 entry points exist', (cluster) => {
      cluster.entryPoints.push(...extraEntryPoints(97));
    }],
    ['exactly 200 entry points exist', (cluster) => {
      cluster.entryPoints.push(...extraEntryPoints(197));
    }],
    ['the lists change between two walks once', (cluster) => {
      let reads = 0;
      cluster.beforeList = (path, query) => {
        const [first] = cluster.otherRouters;
        reads += path === '/api/entrypoints' && query.get('page') === '1' && query.get('per_page') === '100' ? 1 : 0;
        if (reads === 2 && first !== undefined) cluster.otherRouters[0] = { ...first, name: 'dashboard-next@internal' };
      };
    }],
  ])('publishes when %s', async (_case, change) => {
    const cluster = withCluster(change);
    const { calls, run } = harness(cluster);
    await run();
    expect(isPublished(cluster)).toBe(true);
    expect(rawPaths(calls).filter((path) => path !== '/api/overview').every((path) => /\?page=[1-9]\d*&per_page=[1-9]\d*$/u.test(path))).toBe(true);
    const ends = [cluster.entryPoints.length, routersOf(cluster).length + cluster.otherRouters.length, cluster.tcpRouters.length];
    expect(ends.map((count, index) => rawPaths(calls).includes(`/api/${['entrypoints', 'http/routers', 'tcp/routers'][index] ?? ''}?page=1&per_page=${String(count + 1)}`))).toEqual([true, true, true]);
  });

  it('walks each list page by page until Traefik refuses the page past its end, between two overview reads', async () => {
    const cluster = withCluster((value) => {
      value.otherRouters.push(...unrelatedRouters(250));
    });
    const { calls, run } = harness(cluster);
    await run();
    const snapshot = snapshotPaths(3, 252, 0);
    expect(rawPaths(calls).slice(0, snapshot.length)).toEqual(snapshot);
    expect(snapshot.slice(1, 16)).toEqual([
      '/api/entrypoints?page=1&per_page=100',
      '/api/entrypoints?page=2&per_page=100',
      '/api/entrypoints?page=1&per_page=4',
      '/api/entrypoints?page=3&per_page=1',
      '/api/entrypoints?page=4&per_page=1',
      '/api/http/routers?page=1&per_page=100',
      '/api/http/routers?page=2&per_page=100',
      '/api/http/routers?page=3&per_page=100',
      '/api/http/routers?page=4&per_page=100',
      '/api/http/routers?page=1&per_page=253',
      '/api/http/routers?page=252&per_page=1',
      '/api/http/routers?page=253&per_page=1',
      '/api/tcp/routers?page=1&per_page=100',
      '/api/tcp/routers?page=2&per_page=100',
      '/api/tcp/routers?page=1&per_page=1',
    ]);
  });

  it('walks the TCP routers page by page and confirms their end', async () => {
    const cluster = withCluster((value) => {
      value.tcpRouters = unrelatedTcpRouters(250);
    });
    const { calls, run } = harness(cluster);
    await run();
    expect(isPublished(cluster)).toBe(true);
    const snapshot = snapshotPaths(3, 2, 250);
    expect(rawPaths(calls).slice(0, snapshot.length)).toEqual(snapshot);
    expect(listWalk('tcp/routers', 250)).toEqual([
      ...[1, 2, 3, 4].map((page) => `/api/tcp/routers?page=${String(page)}&per_page=100`),
      '/api/tcp/routers?page=1&per_page=251',
      '/api/tcp/routers?page=250&per_page=1',
      '/api/tcp/routers?page=251&per_page=1',
    ]);
  });

  it.each<[string, number, string]>([
    ['the edge probe routers', 3, 'traefik did not pick up the edge probe routers'],
    ['the public Ingress', 5, 'traefik did not pick up the public Ingress'],
  ])('waits for %s while the lists cannot be proven complete and names why when that lasts', async (_case, firstWaitRead, message) => {
    const settles = withCluster((value) => {
      value.overview = (totals, read) => ({ http: { routers: { total: totals.http + (read >= firstWaitRead && read < firstWaitRead + 6 ? 1 : 0) } }, tcp: { routers: { total: totals.tcp } } });
    });
    await harness(settles).run();
    expect(isPublished(settles)).toBe(true);
    const lasts = withCluster((value) => {
      value.overview = (totals, read) => ({ http: { routers: { total: totals.http + (read >= firstWaitRead ? 1 : 0) } }, tcp: { routers: { total: totals.tcp } } });
    });
    const { calls, refusal } = harness(lasts);
    expect(await refusal()).toMatch(new RegExp(`${message}: ${UNPROVEN}/api/overview counted routers as \\{"http":\\d+,"tcp":0\\} before the lists and \\{"http":\\d+,"tcp":0\\} after, but the lists held \\{"http":\\d+,"tcp":0\\}\\. `, 'u'));
    expect(rawPaths(calls).filter((path) => path === '/api/overview')).toHaveLength(firstWaitRead - 1 + 24 * 6);
    expect(isPublished(lasts)).toBe(false);
  });

  const addRouterAtFirstSingleEntryPage = (cluster: Cluster, during: (cluster: Cluster) => boolean, persists: boolean) => {
    const added: string[] = [];
    cluster.beforeList = (path, query) => {
      if (path !== '/api/http/routers' || query.get('per_page') !== '1' || !during(cluster) || (!persists && added.length > 0)) return;
      const name = `added-${String(added.length)}@file`;
      cluster.otherRouters.push({ name, provider: 'file', rule: `Host(\`added-${String(added.length)}.example.org\`)`, service: 'unrelated@file', entryPoints: ['websecure'], status: 'enabled' });
      added.push(name);
    };
    return added;
  };
  const DURING_WAITS: [string, (cluster: Cluster) => boolean, string][] = [
    ['the edge probe wait', (cluster) => isProbing(cluster) && !isPublished(cluster), 'traefik did not pick up the edge probe routers'],
    ['the public Ingress wait', isPublished, 'traefik did not pick up the public Ingress'],
  ];
  const UNPROVEN_SINGLE_PAGE = String.raw`/api/http/routers ended after \d+ entries page by page, but at one entry a page, page \d+ did not hold only \S+ or page \d+ was not refused\. `;

  it.each(DURING_WAITS)('publishes when a router is added at the first one-entry-a-page request during %s, once the list settles', async (_case, during) => {
    const cluster = withCluster(() => undefined);
    const added = addRouterAtFirstSingleEntryPage(cluster, during, false);
    await harness(cluster).run();
    expect(added).toEqual(['added-0@file']);
    expect(isPublished(cluster)).toBe(true);
  });

  it.each(DURING_WAITS)('refuses and names why when a router is added at every one-entry-a-page request during %s until the deadline', async (_case, during, message) => {
    const cluster = withCluster(() => undefined);
    const added = addRouterAtFirstSingleEntryPage(cluster, during, true);
    expect(await harness(cluster).refusal()).toMatch(new RegExp(`^${message}: ${UNPROVEN}${UNPROVEN_SINGLE_PAGE}`, 'u'));
    expect(added.length).toBeGreaterThan(24);
    expect(isPublished(cluster)).toBe(false);
  });

  it('refuses at once when a router is added at every one-entry-a-page request of the read before any change', async () => {
    const cluster = withCluster(() => undefined);
    const added = addRouterAtFirstSingleEntryPage(cluster, () => true, true);
    const { calls, refusal } = harness(cluster);
    const reason = await refusal();
    expect(reason).toMatch(new RegExp(`^${UNPROVEN}${UNPROVEN_SINGLE_PAGE}`, 'u'));
    expect(reason).toContain('No public Ingress exists.');
    expect(added).toHaveLength(6);
    expect(calls.filter(isProbeApply)).toEqual([]);
    expect(rawPaths(calls).filter((path) => path === '/api/overview')).toHaveLength(6);
  });

  it('reads the lists again when the overview changed while they were read', async () => {
    const cluster = withCluster((value) => {
      value.overview = (totals, read) => ({ http: { routers: { total: totals.http + (read === 2 ? 1 : 0) } }, tcp: { routers: { total: totals.tcp } } });
    });
    const { calls, run } = harness(cluster);
    await run();
    expect(isPublished(cluster)).toBe(true);
    const snapshot = snapshotPaths(3, 2, 0);
    expect(rawPaths(calls).slice(0, 2 * snapshot.length)).toEqual([...snapshot, ...snapshot]);
  });

  it.each<[string, string, (read: number) => ReachPod]>([
    ['while it runs', 'Running', (read) => read === 1 ? 'created' : 'replaced'],
    ['before its answer is read', 'Succeeded', (read) => read === 1 ? 'replaced' : 'created'],
    ['after its answer is read', 'Succeeded', (read) => read === 2 ? 'replaced' : 'created'],
  ])('refuses the reachability answer of a pod that replaced the probe under its name %s', async (_case, reachPhase, reachPod) => {
    const cluster = withCluster((value) => {
      value.reachPhase = reachPhase;
      value.reachPod = reachPod;
    });
    const { calls, refusal } = harness(cluster);
    expect(await refusal()).toMatch(/pod together-reach-probe-[0-9a-f]{12} is now uid-of-a-later-pod, not the pod uid-\d+ this run created, so its answer is not this run's/u);
    expect(calls.filter(isPublicApply)).toEqual([]);
    expect(storedIn(cluster, 'default', 'Pod').map((pod) => pod.metadata['uid'])).toEqual([LATER_POD]);
    expect(calls.filter(isReachRemoval).map(preconditionUid)).toEqual([expect.stringMatching(/^uid-\d+$/u)]);
    expect(isPublished(cluster)).toBe(false);
  });

  it.each<[string, string, string, string, string]>([
    ['the reachability probe pod', 'Pod', 'together-reach-probe-', 'default', 'could not create the reachability probe pod together-reach-probe-'],
    ['the edge probe Service', 'Service', 'together-edge-probe-', 'together', 'could not create the edge probe Service'],
  ])('leaves an object that already holds the name of %s in place and removes only what this run created', async (_case, kind, prefix, namespace, message) => {
    const cluster = withCluster((value) => {
      value.takenBeforeCreate = (created, name) => created === kind && name.startsWith(prefix);
    });
    const { calls, refusal } = harness(cluster);
    const reason = await refusal();
    expect(reason).toContain(message);
    expect(reason).toContain(`, and an object already under its name is left untouched: Error from server (AlreadyExists): ${kind} "${prefix}`);
    expect(storedIn(cluster, namespace, kind).map((object) => object.metadata['uid'])).toEqual([ANOTHER_OBJECT]);
    expect(probesOf(cluster)).toEqual([expect.stringMatching(new RegExp(`^${namespace}/${kind.toLowerCase()}/${prefix}[0-9a-f]{12}$`, 'u'))]);
    const removals = calls.filter((call) => isDelete(call) && call.args.includes('--raw'));
    expect(removals.map(preconditionUid)).not.toContain(ANOTHER_OBJECT);
    expect(removals.some((call) => call.args.some((arg) => arg.startsWith(`/api/v1/namespaces/${namespace}/${kind.toLowerCase()}s/`)))).toBe(false);
    expect(isPublished(cluster)).toBe(false);
  });

  it('says the outcome is unknown when creating the edge probe Service times out after the server created it, and the next run removes it', async () => {
    const cluster = withCluster((value) => {
      value.createTimesOut = (kind) => kind === 'Service';
    });
    const reason = await harness(cluster).refusal();
    expect(reason).toContain(`could not tell whether the edge probe Service was created, and an object left behind is removed by the next run: ${CREATE_TIMEOUT}`);
    expect(reason).not.toContain('left untouched');
    expect(probesOf(cluster)).toEqual([expect.stringMatching(/^together\/service\/together-edge-probe-[0-9a-f]{12}$/u)]);
    cluster.createTimesOut = () => false;
    await harness(cluster).run();
    expect(isPublished(cluster)).toBe(true);
    expect(probesOf(cluster)).toEqual([]);
  });

  it('leaves a pod that replaced the reachability probe in place when the process is interrupted', async () => {
    const cluster = withCluster((value) => {
      value.reachPod = () => 'replaced';
    });
    const { exitNotes, run } = harness(cluster, { interruptAfter: isReachRead });
    await run().catch(() => undefined);
    expect(exitNotes()).toEqual(['No public Ingress exists.']);
    expect(storedIn(cluster, 'default', 'Pod').map((pod) => pod.metadata['uid'])).toEqual([LATER_POD]);
    expect(probesOf(cluster)).toEqual([expect.stringMatching(/^default\/pod\/together-reach-probe-[0-9a-f]{12}$/u)]);
  });

  it('refuses the reachability answer when the probe pod is gone after its answer is read', async () => {
    const cluster = withCluster((value) => {
      value.reachPod = (read) => read === 2 ? 'missing' : 'created';
    });
    const { calls, refusal } = harness(cluster);
    expect(await refusal()).toContain('could not read the reachability probe pod together-reach-probe-');
    expect(calls.findLastIndex(isReachRead)).toBeGreaterThan(calls.findIndex(isReachLog));
    expect(isPublished(cluster)).toBe(false);
  });

  it.each<[string, (call: Call) => boolean, string]>([
    ['the edge API', (call) => rawPaths([call]).some((path) => path.startsWith('/api/entrypoints')), 'kubectl did not finish within 90 s and was stopped'],
    ['the public Ingress apply', isPublicApply, 'could not apply the public Ingress: kubectl did not finish within 90 s and was stopped'],
    ['the plain HTTP check', (call) => call.program === 'curl' && (call.args.at(-1) ?? '').startsWith('http://'), 'gave no HTTP answer over plain HTTP (curl exit 124: curl did not finish within 90 s'],
  ])('ends the run with a refusal when a command at %s does not return in time', async (_case, hangAt, message) => {
    const cluster = healthy();
    const reason = await harness(cluster, { hangAt }).refusal();
    expect(reason).toContain(message);
    expect(isPublished(cluster)).toBe(false);
    expect(probesOf(cluster)).toEqual([]);
  });

  it.each<[string, (cluster: Cluster) => void, string]>([
    ['the edge serves another certificate', (cluster) => {
      cluster.servedLeaf = 'AA:BB';
    }, 'does not answer /api/health over HTTPS with the certificate issued into Secret together-app-tls'],
    ['the app does not answer over HTTPS', (cluster) => {
      cluster.health = '502';
    }, 'does not answer /api/health over HTTPS'],
    ['plain HTTP serves the app', (cluster) => {
      cluster.plain = () => plainAnswer('200', 'ok');
    }, `answers plain HTTP with 200 instead of the edge's own 404 or a redirect to https://${DOMAIN}/api/health`],
    ['plain HTTP redirects to plain HTTP', (cluster) => {
      cluster.plain = () => plainAnswer('301', '', `http://${DOMAIN}/api/health`);
    }, `answers plain HTTP with 301 to http://${DOMAIN}/api/health`],
    ['plain HTTP gets no answer', (cluster) => {
      cluster.plain = () => ({ status: 7, stdout: '\n000 ', stderr: 'Failed to connect' });
    }, 'gave no HTTP answer over plain HTTP (curl exit 7: Failed to connect)'],
    ['an internal route answers once a forwarding header is forged', (cluster) => {
      cluster.internal = (forged) => forged.length > 0 ? '401' : '404';
    }, 'answers /api/internal/ with a forged x-forwarded-for with 401 instead of 404'],
    ['traefik gives the app routers another shape than the observed probe', (cluster) => {
      cluster.routerChange = (router, ingress) => ingress === 'together-app' ? { ...router, middlewares: ['compress@kubernetescrd'] } : router;
    }, 'differ from the observed probe router'],
    ['traefik never picks up the public Ingress', (cluster) => {
      cluster.routersAppear = (ingress) => ingress !== 'together-app';
    }, 'did not pick up the public Ingress'],
  ])('removes the published Ingress again when %s', async (_case, change, message) => {
    const cluster = withCluster(change);
    const { calls, indexOf, refusal } = harness(cluster);
    const reason = await refusal();
    expect(reason).toContain(message);
    expect(reason).toContain('The public Ingress was removed.');
    expect(ingressesOf(cluster)).toEqual([]);
    expect(calls.findLastIndex(isIngressRemoval)).toBeGreaterThan(indexOf(isPublicApply));
  });

  it('makes 24 tries and sleeps 5000 ms after each of them, the last included, when the public Ingress routers never appear', async () => {
    const cluster = withCluster((value) => {
      value.routersAppear = (ingress) => ingress !== 'together-app';
    });
    const { calls, indexOf, refusal, sleeps } = harness(cluster);
    expect(await refusal()).toContain('traefik did not pick up the public Ingress');
    const applied = indexOf(isPublicApply);
    const wait = calls.slice(applied, calls.findLastIndex(isIngressRemoval));
    expect(rawPaths(wait).filter((path) => path === '/api/overview')).toHaveLength(24 * 2);
    const waitSleeps = sleeps.filter((sleep) => sleep.afterCall > applied);
    expect(waitSleeps.map((sleep) => sleep.ms)).toEqual(Array.from({ length: 24 }, () => 5000));
    expect(waitSleeps.at(-1)?.afterCall).toBe(applied + wait.length);
  });

  it('removes the published Ingress when the process is interrupted right after the apply, then exits', async () => {
    const cluster = healthy();
    const { afterExit, exitNotes, run } = harness(cluster, { interruptAfter: isPublicApply });
    await run().catch(() => undefined);
    expect(ingressesOf(cluster)).toEqual([]);
    expect(exitNotes()).toEqual(['The public Ingress was removed.']);
    expect(afterExit).toEqual([]);
  });

  it('removes the edge probe when the process is interrupted during the observation, then exits', async () => {
    const cluster = healthy();
    const { afterExit, exitNotes, run } = harness(cluster, { interruptAfter: isEcho });
    await run().catch(() => undefined);
    expect(ingressesOf(cluster)).toEqual([]);
    expect(probesOf(cluster)).toEqual([]);
    expect(exitNotes()).toEqual(['No public Ingress exists.']);
    expect(afterExit).toEqual([]);
  });

  it('names what is left when the reachability probe cannot be confirmed removed on interruption', async () => {
    const cluster = healthy();
    const { exitNotes, run } = harness(cluster, {
      interruptAfter: (call) => {
        if (isReachRead(call)) cluster.probeRemoval = 'is ignored';
        return isReachRead(call);
      },
    });
    await run().catch(() => undefined);
    expect(exitNotes()).toEqual([
      expect.stringMatching(/^The reachability probe was not confirmed removed; still present in default: pod\/together-reach-probe-[0-9a-f]{12}\. Its pod stops at its deadline/u),
      'No public Ingress exists.',
    ]);
  });

  it('removes the published Ingress when an unexpected error follows the apply', async () => {
    const cluster = healthy();
    const reason = await harness(cluster, { failAfter: isPublicApply }).refusal();
    expect(reason).toContain('lost the connection to the API server.');
    expect(reason).toContain('The public Ingress was removed.');
    expect(ingressesOf(cluster)).toEqual([]);
  });

  it.each<['errors' | 'is ignored']>([['errors'], ['is ignored']])('names the manual command and claims no removal when deleting the Ingress %s', async (removal) => {
    const cluster = withCluster((value) => {
      value.plain = () => plainAnswer('200', 'ok');
      value.ingressRemoval = removal;
    });
    const { calls, indexOf, refusal } = harness(cluster);
    const reason = await refusal();
    expect(reason).toContain('answers plain HTTP with 200');
    expect(reason).toContain(`The public Ingress could NOT be removed and may still serve the app; remove it by hand: ${MANUAL_REMOVAL}`);
    expect(reason).not.toContain('was removed');
    expect(calls.slice(indexOf(isPublicApply)).filter(isIngressRemoval)).toHaveLength(3);
  });

  it('refuses before any check when the public Ingress of an earlier run cannot be removed', async () => {
    const cluster = withCluster((value) => {
      earlierIngress(value);
      value.ingressRemoval = 'errors';
    });
    const { applied, refusal } = harness(cluster);
    const reason = await refusal();
    expect(reason).toContain('the public Ingress of an earlier run could not be removed before the checks.');
    expect(reason).toContain(`remove it by hand: ${MANUAL_REMOVAL}`);
    expect(applied()).toEqual([]);
  });

  it('leaves no public Ingress behind when a run that found one refuses', async () => {
    const cluster = withCluster((value) => {
      earlierIngress(value);
      value.issuerReady = false;
    });
    const reason = await harness(cluster).refusal();
    expect(reason).toContain('ClusterIssuer letsencrypt is not Ready. No public Ingress exists.');
    expect(ingressesOf(cluster)).toEqual([]);
  });
});

describe('plain HTTP answer', () => {
  const where = `${DOMAIN} at ${EDGE}`;
  it.each<[string, CommandResult, string]>([
    ['the edge 404', plainAnswer('404', TRAEFIK_NOT_FOUND), 'the edge answers 404 itself'],
    ['a permanent redirect to HTTPS', plainAnswer('308', '', `https://${DOMAIN}/api/health`), `308 redirect to https://${DOMAIN}/api/health`],
    ['a redirect to HTTPS with the explicit port', plainAnswer('301', '<html>moved</html>', `https://${DOMAIN}:443/api/health`), `301 redirect to https://${DOMAIN}/api/health`],
    ['a temporary redirect to HTTPS', plainAnswer('307', '', `https://${DOMAIN}/api/health`), `307 redirect to https://${DOMAIN}/api/health`],
  ])('accepts %s', (_case, result, summary) => {
    expect(checkPlainHttp(result, DOMAIN, where)).toBe(summary);
  });

  it.each<[string, CommandResult, string]>([
    ['the app health answer', plainAnswer('200', 'ok'), 'answers plain HTTP with 200 instead'],
    ['a 404 with another body', plainAnswer('404', '{"error":"not found"}'), 'answers plain HTTP with 404 instead'],
    ['a 404 without a body', plainAnswer('404'), 'answers plain HTTP with 404 instead'],
    ['a redirect to plain HTTP', plainAnswer('302', '', `http://${DOMAIN}/api/health`), `with 302 to http://${DOMAIN}/api/health`],
    ['a redirect to another host', plainAnswer('301', '', 'https://other.example.org/api/health'), 'with 301 to https://other.example.org/api/health'],
    ['a redirect to another path', plainAnswer('301', '', `https://${DOMAIN}/`), `with 301 to https://${DOMAIN}/ instead`],
    ['a 303 to HTTPS', plainAnswer('303', '', `https://${DOMAIN}/api/health`), 'with 303 to'],
    ['an unavailable edge', plainAnswer('503', 'no available server'), 'answers plain HTTP with 503'],
    ['no write-out at all', { status: 0, stdout: '', stderr: '' }, 'answers plain HTTP with nothing readable'],
    ['a refused connection', { status: 7, stdout: '\n000 ', stderr: 'Failed to connect' }, 'gave no HTTP answer over plain HTTP (curl exit 7: Failed to connect)'],
    ['a timeout', { status: 28, stdout: '\n000 ', stderr: 'Operation timed out' }, 'gave no HTTP answer over plain HTTP (curl exit 28: Operation timed out)'],
  ])('refuses %s', (_case, result, message) => {
    expect(() => checkPlainHttp(result, DOMAIN, where)).toThrow(message);
  });
});

describe('router host claims', () => {
  it.each<[string, string[] | null]>([
    [`Host(\`${DOMAIN}\`) && PathPrefix(\`/\`)`, [DOMAIN]],
    [`Host("${DOMAIN}", "start.${DOMAIN}")`, [DOMAIN, `start.${DOMAIN}`]],
    ['HostSNI(`*`)', null],
    ['HostRegexp(`{subdomain:[a-z]+}.example.test`)', null],
    [`Host(\`${DOMAIN}\`) || PathPrefix(\`/\`)`, null],
    ['PathPrefix(`/`)', null],
  ])('reads %s as %j', (rule, hosts) => {
    expect(namedHosts(rule)).toEqual(hosts);
  });
});

describe('arguments', () => {
  it('requires a pinned context, the recorded cluster and the public client address', () => {
    expect(parseArguments(['--context', CONTEXT, '--cluster', CLUSTER_UID, '--client-ipv4', CLIENT, '--client-ipv6', '2001:DB8:1:0::50']))
      .toEqual({ context: CONTEXT, cluster: CLUSTER_UID, clientIpv4: CLIENT, clientIpv6: CLIENT_V6 });
    expect(() => parseArguments(['--cluster', CLUSTER_UID, '--client-ipv4', CLIENT])).toThrow('--context');
    expect(() => parseArguments(['--context', CONTEXT, '--client-ipv4', CLIENT])).toThrow('--cluster must be the recorded UID');
    expect(() => parseArguments(['--context', CONTEXT, '--cluster', CLUSTER_UID])).toThrow('--client-ipv4');
    expect(() => parseArguments(['--context', CONTEXT, '--cluster', CLUSTER_UID, '--client-ipv4', '2001:db8::1'])).toThrow('--client-ipv4');
    expect(() => parseArguments(['--context', 'a', '--context', 'b', '--cluster', CLUSTER_UID, '--client-ipv4', CLIENT])).toThrow('usage');
  });
});

describe('commands', () => {
  it('stops a command that does not return within its deadline', () => {
    const started = Date.now();
    const result = runCommand(process.execPath, ['-e', 'setTimeout(() => undefined, 1e6)'], { deadlineMs: 500, environment: process.env });
    expect(result.status).toBe(TIMED_OUT);
    expect(result.stderr).toContain('did not finish within 0.5 s and was stopped');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('keeps proxy variables away from curl only', () => {
    const environment = { PATH: '/usr/bin', http_proxy: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', All_Proxy: 'x', no_proxy: '', KUBECONFIG: '/kube' };
    expect(directEnvironment(environment)).toEqual({ PATH: '/usr/bin', KUBECONFIG: '/kube' });
  });

  it('sends curl straight to the address it resolves even when the environment and .curlrc send it elsewhere', async () => {
    const servers = spawn(process.execPath, ['-e', [
      "const http = require('node:http');",
      "const serve = (answer) => new Promise((resolve) => { const server = http.createServer((_request, response) => response.end(answer)); server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });",
      "Promise.all([serve('direct'), serve('proxy')]).then(([direct, proxy]) => console.log(JSON.stringify({ direct, proxy })));",
    ].join('\n')], { stdio: ['ignore', 'pipe', 'inherit'] });
    const home = mkdtempSync(join(tmpdir(), 'curl-home-'));
    try {
      const ports = z.object({ direct: z.number(), proxy: z.number() }).parse(JSON.parse(await new Promise<string>((resolve) => {
        servers.stdout.once('data', (chunk: Buffer) => resolve(chunk.toString()));
      })));
      const proxy = `http://127.0.0.1:${String(ports.proxy)}`;
      writeFileSync(join(home, '.curlrc'), `connect-to = "::127.0.0.1:${String(ports.proxy)}"\n`);
      const clean = directEnvironment(process.env);
      const proxyVariables = { http_proxy: proxy, ALL_PROXY: proxy, all_proxy: proxy, no_proxy: '', NO_PROXY: '' };
      const curlrcOnly = { ...clean, CURL_HOME: home, HOME: home, XDG_CONFIG_HOME: home };
      const hostile = { ...curlrcOnly, ...proxyVariables };
      const args = ['--silent', '--max-time', '5', '--resolve', `edge.test:${String(ports.direct)}:127.0.0.1`, `http://edge.test:${String(ports.direct)}/`];
      const answer = (result: CommandResult) => `${String(result.status)} ${result.stdout}`;
      expect(answer(runCommand('curl', args, { deadlineMs: 10_000, environment: { ...clean, ...proxyVariables } }))).toBe('0 proxy');
      expect(answer(runCommand('curl', args, { deadlineMs: 10_000, environment: curlrcOnly }))).toBe('0 proxy');
      expect(answer(systemRun('curl', args, undefined, hostile))).toBe('0 proxy');
      expect(answer(systemRun('curl', [...DIRECT_CURL, ...args], undefined, hostile))).toBe('0 direct');
    } finally {
      servers.kill();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
