import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  APP_SETTINGS_PROBE,
  EdgeRefusal,
  namedHosts,
  parseArguments,
  parseManifests,
  publish,
  toYaml,
  type CommandResult,
  type Tools,
} from './publish-staging-edge.js';

const CONTEXT = 'staging-1';
const CLUSTER_UID = 'cluster-uid-1';
const DOMAIN = 'staging.example.test';
const HOSTS = [DOMAIN, `acme.${DOMAIN}`, `start.${DOMAIN}`];
const CLIENT = '203.0.113.50';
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
  metadata: z.object({ name: z.string() }),
  spec: z.object({ activeDeadlineSeconds: z.number(), containers: z.array(z.object({ env: z.array(z.object({ name: z.string(), value: z.string() })) })) }),
});
type Pod = z.infer<typeof podSchema>;
const labelsSchema = z.object({ metadata: z.object({ labels: z.record(z.string(), z.string()) }) });

type AppPod = { address: string; health: number; command: string[]; settings: Record<string, string | null> };
type Json = Record<string, unknown>;
type Cluster = {
  service: Json;
  nodes: string[];
  records: Record<string, { A: string[]; AAAA: string[] }>;
  issuerReady: boolean;
  certificate: Json;
  secretCertificate: string;
  appPods: Record<string, AppPod>;
  traefikPods: Json[];
  api: boolean;
  entryPoints: Json[];
  quote: '"' | '`';
  entryPointMiddlewares: string[];
  routersAppear: (ingress: string) => boolean;
  routerChange: (router: Json, ingress: string) => Json;
  otherRouters: Json[];
  tcpRouters: Json[];
  echo: (observedHeader: string, forged: readonly string[], client: string) => string;
  reach: string;
  reachStatus: number;
  appliedPolicies: string[];
  diff: number;
  health: string;
  servedLeaf: string;
  plain: string;
  internal: (forged: readonly string[]) => string;
  leftovers: { together: string[]; default: string[] };
  ingressRemoval: 'works' | 'errors' | 'is ignored';
  probeRemovalStatus: number;
  ingresses: Map<string, Ingress>;
  probePods: Map<string, Pod>;
};

const traefikEcho = (observedHeader: string, forged: readonly string[], client: string) => {
  if (['x-forwarded-for', 'x-real-ip'].includes(observedHeader)) return JSON.stringify({ header: observedHeader, values: [client] });
  const values = forged.filter((line) => line.toLowerCase().startsWith(`${observedHeader}:`)).map((line) => line.slice(line.indexOf(':') + 1).trim());
  return JSON.stringify({ header: observedHeader, values });
};
const ready = { metadata: { generation: 2 }, status: { conditions: [{ type: 'Ready', status: 'True', observedGeneration: 2 }] } };
const appPod = (address: string, header: string | null = 'x-forwarded-for'): AppPod => ({
  address,
  health: 0,
  command: APP_COMMAND,
  settings: { AUTH_TRUSTED_PROXY_HEADER: header, INTERNAL_ROUTES: 'unproxied-only', DEPLOYMENT_EXPOSURE: 'public' },
});
const traefikServiceSpec = (externalTrafficPolicy: string, ports: readonly Json[]) => ({
  spec: { type: 'LoadBalancer', externalTrafficPolicy, ports },
  status: { loadBalancer: { ingress: [{ ip: EDGE }, { ip: EDGE_V6 }] } },
});

const healthy = (): Cluster => ({
  service: traefikServiceSpec('Local', [{ port: 80, targetPort: 'web' }, { port: 443, targetPort: 'websecure' }]),
  nodes: [NODE, '10.0.0.21'],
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
    {
      name: 'together-cm-acme-http-solver-x7k2p-staging-example-test@kubernetes', provider: 'kubernetes',
      rule: `Host("${DOMAIN}") && PathPrefix("/.well-known/acme-challenge/Zt9-token")`,
      service: 'together-cm-acme-http-solver-x7k2p-8089', entryPoints: ['web', 'websecure'], status: 'enabled',
    },
  ],
  tcpRouters: [],
  echo: traefikEcho,
  reach: JSON.stringify({ control: 'connected', targets: [
    { target: 'together-app.together.svc.cluster.local:48730', outcome: 'timed out' },
    { target: '10.42.0.7:48730', outcome: 'refused' },
  ] }),
  reachStatus: 0,
  appliedPolicies: POLICIES,
  diff: 0,
  health: '200',
  servedLeaf: ISSUED_LEAF,
  plain: '404',
  internal: () => '404',
  leftovers: { together: [], default: [] },
  ingressRemoval: 'works',
  probeRemovalStatus: 0,
  ingresses: new Map(),
  probePods: new Map(),
});

const routersOf = (cluster: Cluster): Json[] => [...cluster.ingresses.values()]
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
type HarnessOptions = { interruptAfter?: (call: Call) => boolean; failAfter?: (call: Call) => boolean };
const headerArguments = (call: Call) => call.args.flatMap((arg, index) => call.args[index - 1] === '--header' ? [arg] : []);
const isEcho = (call: Call) => call.program === 'curl' && (call.args.at(-1) ?? '').includes('/.well-known/together-edge-probe/');
const isIngressRemoval = (call: Call) => call.args.join(' ').endsWith('delete ingress together-app --ignore-not-found --request-timeout=30s');
const isProbeApply = (call: Call) => call.args.includes('apply') && call.input?.includes('together-edge-probe-') === true;
const isProbeRemoval = (call: Call) => call.args.includes('delete') && call.input?.includes('together-edge-probe-') === true;
const isReachRun = (call: Call) => call.args.includes('run');
const isPublicApply = (call: Call) => call.args.includes('apply') && call.input?.includes('edge-verified-at') === true;

const harness = (cluster: Cluster, options: HarnessOptions = {}) => {
  const calls: Call[] = [];
  const afterExit: Call[] = [];
  const logs: string[] = [];
  const certificateChecks: string[] = [];
  let handler: (() => readonly string[]) | null = null;
  let exitNotes: readonly string[] | null = null;
  let released = false;
  const ok = (stdout = ''): CommandResult => ({ status: 0, stdout, stderr: '' });
  const failed = (stderr: string): CommandResult => ({ status: 1, stdout: '', stderr });
  const json = (value: unknown) => ok(JSON.stringify(value));
  const published = () => cluster.ingresses.has('together-app');

  const traefikApi = (path: string): CommandResult => {
    if (!cluster.api) return failed('the server could not find the requested resource');
    if (path === '/api/entrypoints') return json(cluster.entryPoints);
    if (path === '/api/http/routers') return json([...cluster.otherRouters, ...routersOf(cluster)]);
    if (path === '/api/tcp/routers') return json(cluster.tcpRouters);
    return failed(`unexpected traefik path ${path}`);
  };

  const removeIngress = (): CommandResult => {
    if (!published()) return ok();
    if (cluster.ingressRemoval === 'errors') return failed('the server is currently unable to handle the request');
    if (cluster.ingressRemoval === 'works') cluster.ingresses.delete('together-app');
    return ok('ingress.networking.k8s.io/together-app');
  };

  const applyManifests = (input: string) => {
    for (const manifest of parseManifests(input)) {
      const ingress = ingressSchema.safeParse(manifest);
      if (ingress.success) cluster.ingresses.set(ingress.data.metadata.name, ingress.data);
      const pod = podSchema.safeParse(manifest);
      if (pod.success) cluster.probePods.set(pod.data.metadata.name, pod.data);
    }
    return ok('configured');
  };

  const deleteManifests = (input: string) => {
    if (cluster.probeRemovalStatus !== 0) return failed('forbidden');
    for (const manifest of parseManifests(input)) {
      cluster.ingresses.delete(manifest.metadata.name);
      cluster.probePods.delete(manifest.metadata.name);
    }
    return ok('deleted');
  };

  const kubectl = (args: readonly string[], input?: string): CommandResult => {
    if (args[0] === 'kustomize') return args[1] === OVERLAY ? ok(RENDER) : failed(`unexpected overlay ${args[1] ?? ''}`);
    if (args[0] !== '--context' || args[1] !== CONTEXT) throw new Error(`kubectl without --context ${CONTEXT}: ${args.join(' ')}`);
    const rest = args.slice(2);
    if (rest[2] === 'exec') {
      const pod = cluster.appPods[(rest[3] ?? '').replace(/^pod\//u, '')];
      if (pod === undefined) return failed('pod not found');
      if (rest.at(-1) === APP_SETTINGS_PROBE) return ok(`${JSON.stringify({ command: pod.command, settings: pod.settings })}\n`);
      return { status: pod.health, stdout: '', stderr: '' };
    }
    if (rest[2] === 'run') return { status: cluster.reachStatus, stdout: cluster.reach, stderr: cluster.reachStatus === 0 ? '' : 'pod timed out' };
    const command = rest.join(' ');
    const raw = /^get --raw \/api\/v1\/namespaces\/kube-system\/pods\/traefik-0:9000\/proxy(\/.+)$/u.exec(command);
    if (raw !== null) return traefikApi(raw[1] ?? '');
    switch (command) {
      case 'get namespace kube-system -o json': return json({ metadata: { uid: CLUSTER_UID } });
      case 'get nodes -o json': return json({ items: [{ status: { addresses: cluster.nodes.map((address) => ({ type: 'InternalIP', address })) } }] });
      case '-n kube-system get service traefik -o json': return json(cluster.service);
      case '-n kube-system get pods -l app.kubernetes.io/name=traefik -o json': return json({ items: cluster.traefikPods });
      case 'get clusterissuer letsencrypt -o json': return json(cluster.issuerReady ? ready : {});
      case '-n together get certificate together-app-tls -o json': return json(cluster.certificate);
      case '-n together get secret together-app-tls -o jsonpath={.data.tls\\.crt}': return ok(cluster.secretCertificate);
      case '-n together get endpointslices -l kubernetes.io/service-name=together-app -o json': return json({ items: [{
        ports: [{ port: 48730 }],
        endpoints: Object.entries(cluster.appPods).map(([name, pod]) => ({ addresses: [pod.address], conditions: { ready: true }, targetRef: { kind: 'Pod', name } })),
      }] });
      case '-n together get networkpolicy -o json': return json({ items: cluster.appliedPolicies.map((name) => ({ metadata: { name } })) });
      case 'diff -f -': return { status: cluster.diff, stdout: cluster.diff === 1 ? 'policy differs' : '', stderr: '' };
      case '-n together delete ingress together-app --ignore-not-found --request-timeout=30s': return removeIngress();
      case '-n together get ingress together-app --ignore-not-found -o name --request-timeout=30s':
        return ok(published() ? 'ingress.networking.k8s.io/together-app' : '');
      case '-n together delete pod,service,networkpolicy,ingress -l togethercommunity.app/edge-probe --ignore-not-found --wait=false -o name':
        return ok(cluster.leftovers.together.join('\n'));
      case '-n default delete pod -l togethercommunity.app/edge-probe --ignore-not-found --wait=false -o name':
        return ok(cluster.leftovers.default.join('\n'));
      case 'apply -f -': return applyManifests(input ?? '');
      case 'delete --ignore-not-found --wait=false -f -': return deleteManifests(input ?? '');
      default:
        if (/^-n together wait --for=condition=Ready pod\/together-edge-probe-[0-9a-f]{12} --timeout=180s$/u.test(command)) return ok();
        if (/^-n default delete pod together-reach-probe-[0-9a-f]{12} --ignore-not-found --wait=false$/u.test(command)) return ok();
        throw new Error(`unexpected kubectl ${command}`);
    }
  };

  const curl = (args: readonly string[]): CommandResult => {
    const url = args.at(-1) ?? '';
    const resolved = args[args.indexOf('--resolve') + 1] ?? '';
    const client = resolved.includes('[') ? CLIENT_V6 : CLIENT;
    const forged = headerArguments({ program: 'curl', args: [...args] });
    const { host, pathname } = new URL(url);
    if (!resolved.startsWith(`${host}:${url.startsWith('https:') ? '443' : '80'}:`)) throw new Error(`curl without --resolve for ${url}`);
    if (pathname.startsWith('/.well-known/together-edge-probe/')) {
      const probe = [...cluster.probePods.values()][0];
      const routed = [...cluster.ingresses.values()].some((ingress) => ingress.spec.rules.some((rule) => rule.http.paths.some((path) => path.path === pathname)));
      if (probe === undefined || !routed) return { status: 22, stdout: '', stderr: 'The requested URL returned error: 404' };
      return ok(cluster.echo(probe.spec.containers[0]?.env[0]?.value ?? '', forged, client));
    }
    if (url.startsWith('http://')) return ok(cluster.plain);
    if (!published()) return ok('404');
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
      return Promise.resolve(published() ? cluster.servedLeaf : 'TRAEFIK DEFAULT CERT');
    },
    sleep: () => Promise.resolve(),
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

  const run = (clientIpv6: string | null = null, clientIpv4 = CLIENT) => publish({ context: CONTEXT, clientIpv4, clientIpv6 }, tools, OVERLAY);
  const refusal = async (clientIpv6: string | null = null, clientIpv4 = CLIENT): Promise<string> => {
    const failure: unknown = await run(clientIpv6, clientIpv4).then(() => null, (cause: unknown) => cause);
    expect(failure).toBeInstanceOf(EdgeRefusal);
    return failure instanceof Error ? failure.message : '';
  };
  const applied = () => calls.filter((call) => call.args.includes('apply'))
    .flatMap((call) => parseManifests(call.input ?? '').map((manifest) => `${manifest.kind}/${manifest.metadata.name.replace(/[0-9a-f]{12}$/u, '*')}`));
  const indexOf = (predicate: (call: Call) => boolean) => calls.findIndex(predicate);
  return {
    calls, afterExit, logs, certificateChecks, applied, indexOf, run, refusal,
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
  cluster.ingresses.set('together-app', ingressSchema.parse({
    kind: 'Ingress',
    metadata: { name: 'together-app' },
    spec: { rules: HOSTS.map((host) => ({ host, http: { paths: [{ path: '/', pathType: 'Prefix', backend: { service: { name: 'together-app' } } }] } })) },
  }));
};
const forgedHeaderNames = (call: Call) => headerArguments(call).map((line) => line.slice(0, line.indexOf(':')));

describe('publish-staging-edge', () => {
  it('publishes the Ingress last, built in memory, with every kubectl call pinned to the context', async () => {
    const cluster = healthy();
    const { calls, applied, indexOf, run, released } = harness(cluster);
    await run();
    expect(applied()).toEqual([
      'NetworkPolicy/staging-acme-solver-ingress', 'Certificate/together-app-tls',
      'Pod/together-edge-probe-*', 'Service/together-edge-probe-*', 'NetworkPolicy/together-edge-probe-*', 'Ingress/together-edge-probe-*',
      'Ingress/together-app',
    ]);
    expect([...cluster.ingresses.keys()]).toEqual(['together-app']);
    expect(cluster.ingresses.get('together-app')?.metadata.annotations).toEqual({
      'traefik.ingress.kubernetes.io/router.entrypoints': 'websecure',
      'traefik.ingress.kubernetes.io/router.tls': 'true',
      'togethercommunity.app/edge-verified-at': '2026-12-22T10:00:00Z',
      'togethercommunity.app/edge-verified-cluster': CLUSTER_UID,
    });
    expect(cluster.probePods.size).toBe(0);
    const kubectlCalls = calls.filter((call) => call.program === 'kubectl');
    expect(kubectlCalls.filter((call) => call.args[0] === 'kustomize')).toEqual([{ program: 'kubectl', args: ['kustomize', OVERLAY] }]);
    expect(kubectlCalls.filter((call) => call.args[0] !== 'kustomize').every((call) => call.args[0] === '--context' && call.args[1] === CONTEXT)).toBe(true);
    expect(indexOf((call) => call.args.includes('certificate'))).toBeLessThan(indexOf(isPublicApply));
    expect(indexOf(isReachRun)).toBeLessThan(indexOf(isPublicApply));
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

  it('proves the published route for every host and address: issued leaf, no app over plain HTTP, internal route refused with forged headers', async () => {
    const { calls, certificateChecks, indexOf, run } = harness(healthy());
    await run();
    const afterPublication = calls.slice(indexOf(isPublicApply) + 1);
    expect(certificateChecks).toEqual(HOSTS.map((host) => `${host} ${EDGE}`));
    for (const host of HOSTS) {
      expect(afterPublication.filter((call) => call.args.at(-1) === `http://${host}/api/health` && call.args.includes(`${host}:80:${EDGE}`))).toHaveLength(1);
      expect(afterPublication.filter((call) => call.args.at(-1) === `https://${host}/api/internal/secret-fingerprints`).map(forgedHeaderNames))
        .toEqual([[], ['x-forwarded-for'], ['x-forwarded-for'], ['x-forwarded-for', 'X-FORWARDED-FOR']]);
    }
  });

  it('accepts the router rules of both traefik major versions', async () => {
    const { run } = harness(withCluster((value) => {
      value.quote = '`';
    }));
    await expect(run()).resolves.toBeUndefined();
  });

  it('removes leftovers of earlier runs at start and says what it removed', async () => {
    const cluster = withCluster((value) => {
      value.leftovers = {
        together: ['pod/together-edge-probe-0a1b2c3d4e5f', 'ingress.networking.k8s.io/together-edge-probe-0a1b2c3d4e5f'],
        default: ['pod/together-reach-probe-0a1b2c3d4e5f'],
      };
      earlierIngress(value);
    });
    const { logs, indexOf, run } = harness(cluster);
    await run();
    expect(logs).toEqual(expect.arrayContaining([
      'Removed the public Ingress of an earlier run; it returns only if every check below passes',
      'Removed probes of earlier runs in together: pod/together-edge-probe-0a1b2c3d4e5f, ingress.networking.k8s.io/together-edge-probe-0a1b2c3d4e5f',
      'Removed probes of earlier runs in default: pod/together-reach-probe-0a1b2c3d4e5f',
    ]));
    expect(indexOf(isIngressRemoval)).toBeLessThan(indexOf((call) => call.args.includes('service') && call.args.includes('traefik')));
  });

  it('labels every probe, bounds its life and removes the edge probe right after the observation', async () => {
    const { calls, indexOf, run } = harness(healthy());
    await run();
    const manifests = parseManifests(calls.find(isProbeApply)?.input ?? '');
    expect(manifests.map((manifest) => labelsSchema.parse(manifest).metadata.labels['togethercommunity.app/edge-probe']))
      .toEqual(Array.from({ length: 4 }, () => expect.stringMatching(/^[0-9a-f]{12}$/u)));
    expect(podSchema.parse(manifests[0]).spec.activeDeadlineSeconds).toBe(600);
    expect(indexOf(isProbeRemoval)).toBe(calls.findLastIndex(isEcho) + 1);
    const reach = calls.find(isReachRun)?.args ?? [];
    expect(reach).toEqual(expect.arrayContaining([expect.stringMatching(/^--labels=togethercommunity\.app\/edge-probe=[0-9a-f]{12}$/u)]));
    const overrides = z.object({ spec: z.object({ activeDeadlineSeconds: z.number() }) }).parse(JSON.parse(reach[reach.indexOf('--overrides') + 1] ?? '{}'));
    expect(overrides.spec.activeDeadlineSeconds).toBe(300);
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
    expect(calls.findLastIndex((call) => call.args.join(' ').includes('-n default delete pod together-reach-probe-')))
      .toBeGreaterThan(calls.findIndex(isReachRun));
  });

  it.each<[string, (cluster: Cluster) => void, string, { clientIpv4?: string }?]>([
    ['the traefik API cannot be read', (cluster) => {
      cluster.api = false;
    }, 'does not serve its API at /api/entrypoints'],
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
    ['a TCP router passes TLS through for every host', (cluster) => {
      cluster.tcpRouters = [{ name: 'passthrough@kubernetescrd', rule: 'HostSNI(`*`)', entryPoints: ['websecure'] }];
    }, 'TCP router passthrough@kubernetescrd'],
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
    ['the edge probe cannot be removed', (cluster) => {
      cluster.probeRemovalStatus = 1;
    }, 'the edge probe could not be removed'],
    ['another namespace reaches the app port', (cluster) => {
      cluster.reach = JSON.stringify({ control: 'connected', targets: [{ target: '10.42.0.7:48730', outcome: 'connected' }] });
    }, 'reached 10.42.0.7:48730'],
    ['the reachability probe has no network at all', (cluster) => {
      cluster.reach = JSON.stringify({ control: 'timed out', targets: [{ target: '10.42.0.7:48730', outcome: 'timed out' }] });
    }, 'could not reach cluster DNS'],
    ['the reachability probe does not run', (cluster) => {
      cluster.reachStatus = 1;
    }, 'did not run: pod timed out'],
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
    expect(cluster.ingresses.has('together-app')).toBe(false);
    expect(calls.some(isProbeRemoval)).toBe(calls.some(isProbeApply));
  });

  it.each<[string, (cluster: Cluster) => void, string]>([
    ['the edge serves another certificate', (cluster) => {
      cluster.servedLeaf = 'AA:BB';
    }, 'does not answer /api/health over HTTPS with the certificate issued into Secret together-app-tls'],
    ['the app does not answer over HTTPS', (cluster) => {
      cluster.health = '502';
    }, 'does not answer /api/health over HTTPS'],
    ['plain HTTP serves the app', (cluster) => {
      cluster.plain = '200';
    }, 'serves the app over plain HTTP'],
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
    expect(cluster.ingresses.size).toBe(0);
    expect(calls.findLastIndex(isIngressRemoval)).toBeGreaterThan(indexOf(isPublicApply));
  });

  it('removes the published Ingress when the process is interrupted right after the apply, then exits', async () => {
    const cluster = healthy();
    const { afterExit, exitNotes, run } = harness(cluster, { interruptAfter: isPublicApply });
    await run().catch(() => undefined);
    expect(cluster.ingresses.size).toBe(0);
    expect(exitNotes()).toEqual(['The public Ingress was removed.']);
    expect(afterExit).toEqual([]);
  });

  it('removes the edge probe when the process is interrupted during the observation, then exits', async () => {
    const cluster = healthy();
    const { afterExit, exitNotes, run } = harness(cluster, { interruptAfter: isEcho });
    await run().catch(() => undefined);
    expect(cluster.ingresses.size).toBe(0);
    expect(cluster.probePods.size).toBe(0);
    expect(exitNotes()).toEqual(['No public Ingress exists.']);
    expect(afterExit).toEqual([]);
  });

  it('removes the published Ingress when an unexpected error follows the apply', async () => {
    const cluster = healthy();
    const reason = await harness(cluster, { failAfter: isPublicApply }).refusal();
    expect(reason).toContain('lost the connection to the API server.');
    expect(reason).toContain('The public Ingress was removed.');
    expect(cluster.ingresses.size).toBe(0);
  });

  it.each<['errors' | 'is ignored']>([['errors'], ['is ignored']])('names the manual command and claims no removal when deleting the Ingress %s', async (removal) => {
    const cluster = withCluster((value) => {
      value.plain = '200';
      value.ingressRemoval = removal;
    });
    const { calls, indexOf, refusal } = harness(cluster);
    const reason = await refusal();
    expect(reason).toContain('serves the app over plain HTTP.');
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
    expect(cluster.ingresses.size).toBe(0);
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
  it('requires a pinned context and the public client address', () => {
    expect(parseArguments(['--context', CONTEXT, '--client-ipv4', CLIENT, '--client-ipv6', '2001:DB8:1:0::50']))
      .toEqual({ context: CONTEXT, clientIpv4: CLIENT, clientIpv6: CLIENT_V6 });
    expect(() => parseArguments(['--client-ipv4', CLIENT])).toThrow('--context');
    expect(() => parseArguments(['--context', CONTEXT])).toThrow('--client-ipv4');
    expect(() => parseArguments(['--context', CONTEXT, '--client-ipv4', '2001:db8::1'])).toThrow('--client-ipv4');
    expect(() => parseArguments(['--context', 'a', '--context', 'b', '--client-ipv4', CLIENT])).toThrow('usage');
  });
});
