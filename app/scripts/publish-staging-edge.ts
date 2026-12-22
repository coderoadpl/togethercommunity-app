import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseAllDocuments, stringify } from 'yaml';
import { z } from 'zod';

export const NAMESPACE = 'together';
export const APP_PORT = 48730;
export const EVIDENCE_MAX_AGE_MS = 15 * 60_000;
export const VERIFIED_KEYS = [
  'TRAEFIK_IGNORES_CLIENT_FORWARDED_HEADERS',
  'TRAEFIK_RECEIVES_CLIENT_ADDRESS',
  'HOSTS_RESOLVE_TO_TRAEFIK',
  'APP_PORT_REACHABLE_ONLY_FROM_TRAEFIK',
  'CLUSTER_ISSUER_READY',
  'CERTIFICATE_READY',
] as const;
export const TLS_OBJECTS = ['NetworkPolicy/staging-acme-solver-ingress', 'Certificate/together-app-tls'] as const;
export const PUBLIC_OBJECTS = ['ConfigMap/together-edge-prerequisites', 'Ingress/together-app'] as const;
const TRAEFIK_ALLOWED_MOUNTS = ['/data', '/tmp'];
const TLS_ONLY_ANNOTATIONS = {
  'traefik.ingress.kubernetes.io/router.entrypoints': 'websecure',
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
  sleep(milliseconds: number): Promise<void>;
  now(): Date;
  log(message: string): void;
  onInterrupt(cleanUp: () => void): () => void;
};
export type PublishOptions = { context: string; clientIpv4: string; clientIpv6: string | null };
export type Paths = { tlsOverlay: string; publicOverlay: string; evidence: string };

export class EdgeRefusal extends Error {}
function refuse(message: string): never {
  throw new EdgeRefusal(message);
}

export const canonicalAddress = (address: string): string =>
  isIP(address) === 6 ? new URL(`http://[${address}]`).hostname.slice(1, -1) : address;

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

const containerSchema = z.object({
  name: z.string(),
  command: z.array(z.string()).default([]),
  args: z.array(z.string()).default([]),
  workingDir: z.string().optional(),
  env: z.array(z.object({
    name: z.string(),
    value: z.string().optional(),
    valueFrom: z.object({ fieldRef: z.unknown().optional() }).passthrough().optional(),
  })).default([]),
  envFrom: z.array(z.unknown()).default([]),
  volumeMounts: z.array(z.object({ mountPath: z.string() })).default([]),
});
const traefikDeploymentSchema = z.object({
  spec: z.object({ template: z.object({ spec: z.object({ containers: z.array(containerSchema).min(1) }) }) }),
});

export const inspectTraefik = (deployment: unknown): string[] => {
  const parsed = traefikDeploymentSchema.safeParse(deployment);
  if (!parsed.success) return ['the traefik Deployment has no containers to inspect'];
  const problems: string[] = [];
  const containers = parsed.data.spec.template.spec.containers;
  for (const container of containers) {
    const where = `traefik container ${container.name}`;
    if (container.envFrom.length > 0) problems.push(`${where} loads environment through envFrom, which this check cannot inspect`);
    if (container.workingDir !== undefined) problems.push(`${where} sets workingDir, where traefik looks for a configuration file`);
    for (const variable of container.env) {
      if (variable.valueFrom !== undefined && Object.keys(variable.valueFrom).some((key) => key !== 'fieldRef')) {
        problems.push(`${where} reads ${variable.name} from a reference this check cannot inspect`);
      }
      if (['HOME', 'XDG_CONFIG_HOME'].includes(variable.name)) {
        problems.push(`${where} sets ${variable.name}, which moves the directories traefik searches for a configuration file`);
      }
    }
    for (const mount of container.volumeMounts) {
      if (!TRAEFIK_ALLOWED_MOUNTS.includes(mount.mountPath)) {
        problems.push(`${where} mounts ${mount.mountPath}, which may hold a configuration file this check cannot inspect`);
      }
    }
    const configuration = [...container.command, ...container.args, ...container.env.map((variable) => `${variable.name}=${variable.value ?? ''}`)];
    for (const entry of configuration) {
      if (/forwardedheaders|proxyprotocol|configfile/iu.test(entry)) {
        problems.push(`${where} is configured with ${entry.split('=')[0] ?? entry}, so traefik may trust client forwarding headers or read a configuration file`);
      }
    }
  }
  if (!containers.some((container) => container.args.some((arg) => /^--entrypoints\.websecure\.address=/iu.test(arg)))) {
    problems.push('traefik has no websecure entrypoint, so the Ingress could not be served over TLS only');
  }
  return problems;
};

const traefikServiceSchema = z.object({
  spec: z.object({ type: z.string().optional(), externalTrafficPolicy: z.string().optional() }),
  status: z.object({ loadBalancer: z.object({ ingress: z.array(z.object({ ip: z.string().optional() })).default([]) }).default({}) }).default({}),
});

export const traefikAddresses = (service: unknown): string[] => {
  const parsed = traefikServiceSchema.parse(service);
  const shape = `${parsed.spec.type ?? ''}/${parsed.spec.externalTrafficPolicy ?? ''}`;
  if (shape !== 'LoadBalancer/Local') {
    refuse(`the traefik Service is ${shape} instead of LoadBalancer/Local, so traefik would see a node address instead of the client`);
  }
  const addresses = parsed.status.loadBalancer.ingress.flatMap((entry) => entry.ip === undefined ? [] : [canonicalAddress(entry.ip)]);
  if (addresses.length === 0) refuse('the traefik Service has no load-balancer address');
  return addresses;
};

export type HostRecords = { host: string; a: string[]; aaaa: string[] };
export const edgeAddresses = (records: readonly HostRecords[], loadBalancer: readonly string[], clientIpv6: string | null): string[] => {
  const edge = new Set<string>();
  for (const { host, a, aaaa } of records) {
    if (a.length === 0) refuse(`${host} has no A record`);
    for (const address of [...a, ...aaaa].map(canonicalAddress)) {
      if (!loadBalancer.includes(address)) {
        refuse(`${host} resolves to ${address}, which is not a traefik load-balancer address, so another proxy may stand in front`);
      }
      edge.add(address);
    }
    if (aaaa.length > 0 && clientIpv6 === null) {
      refuse(`${host} has an AAAA record; pass --client-ipv6 so the IPv6 edge is observed too`);
    }
  }
  return [...edge];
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

const endpointSlicesSchema = z.object({
  items: z.array(z.object({
    ports: z.array(z.object({ port: z.number().optional() })).nullable().default([]),
    endpoints: z.array(z.object({
      addresses: z.array(z.string()),
      conditions: z.object({ ready: z.boolean().optional() }).default({}),
    })).nullable().default([]),
  })),
});

export const readyAppAddresses = (slices: unknown): string[] => {
  const parsed = endpointSlicesSchema.parse(slices);
  return parsed.items
    .filter((slice) => (slice.ports ?? []).some((port) => port.port === APP_PORT))
    .flatMap((slice) => (slice.endpoints ?? []).filter((endpoint) => endpoint.conditions.ready === true).flatMap((endpoint) => endpoint.addresses));
};

export const ECHO_CASES = [
  { name: 'without a forwarding header', headers: [] },
  { name: 'with a forged forwarding header', headers: ['X-Forwarded-For: 198.51.100.77'] },
  { name: 'with a forged forwarding chain', headers: ['X-Forwarded-For: 198.51.100.77, 203.0.113.9'] },
  { name: 'with repeated forwarding headers', headers: ['X-Forwarded-For: 198.51.100.77', 'x-forwarded-for: 203.0.113.9'] },
] as const;

export const echoedForwardedFor = (body: string): string[] | null => {
  try {
    const parsed = z.object({ forwardedFor: z.array(z.string()) }).safeParse(JSON.parse(body));
    return parsed.success ? parsed.data.forwardedFor : null;
  } catch {
    return null;
  }
};

export const checkEcho = (body: string, client: string, label: string): void => {
  const seen = echoedForwardedFor(body);
  if (seen === null) refuse(`the edge probe gave no readable answer ${label}`);
  if (seen.length !== 1 || canonicalAddress(seen[0] ?? '') !== client) {
    refuse(`a request ${label} reached the backend with X-Forwarded-For ${JSON.stringify(seen)} instead of exactly ${client}`);
  }
};

const reachabilitySchema = z.object({
  control: z.boolean(),
  targets: z.array(z.object({ target: z.string(), reachable: z.boolean() })).min(1),
});

export const checkReachability = (output: string): void => {
  let answer: unknown = null;
  try {
    answer = JSON.parse(output.trim().split('\n').at(-1) ?? '');
  } catch {
    refuse('the reachability probe gave no readable answer');
  }
  const parsed = reachabilitySchema.safeParse(answer);
  if (!parsed.success) refuse('the reachability probe gave no readable answer');
  if (!parsed.data.control) refuse('the reachability probe could not reach cluster DNS, so a blocked app port proves nothing');
  const reached = parsed.data.targets.filter((target) => target.reachable).map((target) => target.target);
  if (reached.length > 0) refuse(`a pod outside the together namespace reached ${reached.join(', ')}`);
};

export const checkPolicyNames = (applied: readonly string[], rendered: readonly string[]): void => {
  const extra = applied.filter((name) => !rendered.includes(name));
  const missing = rendered.filter((name) => !applied.includes(name));
  if (extra.length > 0) refuse(`NetworkPolicy ${extra.join(', ')} is not part of the overlay and may admit other clients to the app port`);
  if (missing.length > 0) refuse(`NetworkPolicy ${missing.join(', ')} is rendered but not applied`);
};

export type Binding = { cluster: string; baseDomain: string };
export const formatEvidence = (recordedAt: Date, binding: Binding): string => {
  const verified = `verified ${recordedAt.toISOString().replace(/\.\d{3}Z$/u, 'Z')}`;
  return [
    ...VERIFIED_KEYS.map((key) => `${key}=${verified}`),
    `RECORDED_CLUSTER=${binding.cluster}`,
    `RECORDED_BASE_DOMAIN=${binding.baseDomain}`,
    '',
  ].join('\n');
};

export const validateEvidence = (text: string, binding: Binding, now: Date): void => {
  const entries = new Map<string, string>();
  for (const line of text.split('\n').filter((entry) => entry !== '')) {
    const separator = line.indexOf('=');
    const key = separator < 0 ? line : line.slice(0, separator);
    if (separator < 0 || entries.has(key)) refuse(`the evidence line ${JSON.stringify(key)} is malformed or repeated`);
    entries.set(key, line.slice(separator + 1));
  }
  const expected = [...VERIFIED_KEYS, 'RECORDED_CLUSTER', 'RECORDED_BASE_DOMAIN'];
  const unexpected = [...entries.keys()].filter((key) => !expected.includes(key));
  if (unexpected.length > 0 || entries.size !== expected.length) refuse('the evidence does not hold exactly the recorded prerequisites');
  const stamps = new Set(VERIFIED_KEYS.map((key) => entries.get(key)));
  const stamp = /^verified (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)$/u.exec([...stamps][0] ?? '')?.[1];
  if (stamps.size !== 1 || stamp === undefined) refuse('the evidence was not recorded in one run of this command');
  const age = now.getTime() - Date.parse(stamp);
  if (!(age >= 0 && age <= EVIDENCE_MAX_AGE_MS)) refuse('the evidence is stale or from the future; record it again');
  if (entries.get('RECORDED_CLUSTER') !== binding.cluster) refuse('the evidence was recorded on another cluster');
  if (entries.get('RECORDED_BASE_DOMAIN') !== binding.baseDomain) refuse('the evidence was recorded for another base domain');
};

export const writeEvidenceAtomically = (file: string, text: string): void => {
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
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

const hardenedPod = { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } };
const hardenedContainer = { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } };
const ECHO_SERVER = [
  "require('node:http').createServer((request, response) => {",
  '  const forwardedFor = [];',
  '  for (let index = 0; index < request.rawHeaders.length; index += 2) {',
  "    if (request.rawHeaders[index].toLowerCase() === 'x-forwarded-for') forwardedFor.push(request.rawHeaders[index + 1]);",
  '  }',
  "  response.setHeader('content-type', 'application/json');",
  '  response.end(JSON.stringify({ forwardedFor }));',
  '}).listen(8080);',
].join('\n');

export const echoProbe = (nonce: string, image: string, host: string) => {
  const name = `together-edge-probe-${nonce}`;
  const labels = { 'app.kubernetes.io/name': 'together-edge-probe', 'togethercommunity.app/probe': nonce };
  const metadata = { name, namespace: NAMESPACE, labels };
  const path = `/.well-known/together-edge-probe/${nonce}`;
  const manifests = [
    {
      apiVersion: 'v1', kind: 'Pod', metadata,
      spec: {
        automountServiceAccountToken: false,
        restartPolicy: 'Never',
        securityContext: hardenedPod,
        containers: [{
          name: 'echo', image, command: ['node', '-e', ECHO_SERVER],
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
    {
      apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: { ...metadata, annotations: TLS_ONLY_ANNOTATIONS },
      spec: {
        ingressClassName: 'traefik',
        tls: [{ hosts: [host], secretName: 'together-app-tls' }],
        rules: [{ host, http: { paths: [{ path, pathType: 'Exact', backend: { service: { name, port: { name: 'http' } } } }] } }],
      },
    },
  ];
  return { name, path, yaml: toYaml(manifests) };
};

export const REACHABILITY_PROBE = [
  "const net = require('node:net');",
  'const reach = (target) => new Promise((resolve) => {',
  "  const separator = target.lastIndexOf(':');",
  "  const host = target.slice(0, separator).replace(/^\\[|\\]$/g, '');",
  '  const socket = net.connect({ host, port: Number(target.slice(separator + 1)), timeout: 3000 });',
  "  socket.on('connect', () => { socket.destroy(); resolve(true); });",
  "  socket.on('timeout', () => { socket.destroy(); resolve(false); });",
  "  socket.on('error', () => resolve(false));",
  '});',
  '(async () => {',
  "  const control = await reach('kube-dns.kube-system.svc.cluster.local:53');",
  '  const targets = [];',
  '  for (const target of process.argv.slice(1)) targets.push({ target, reachable: await reach(target) });',
  '  console.log(JSON.stringify({ control, targets }));',
  '})();',
].join('\n');

const curlStatus = (tools: Tools, url: string, extra: readonly string[] = []) =>
  tools.run('curl', ['--silent', '--max-time', '10', '--output', '/dev/null', '--write-out', '%{http_code}', ...extra, url]).stdout.trim();

const retry = async (tools: Tools, attempts: number, attempt: () => boolean): Promise<boolean> => {
  for (let index = 0; index < attempts; index += 1) {
    if (attempt()) return true;
    await tools.sleep(5000);
  }
  return false;
};

export const publish = async (options: PublishOptions, tools: Tools, paths: Paths): Promise<void> => {
  const cleanups: (() => void)[] = [];
  const cleanUp = () => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    rmSync(paths.evidence, { force: true });
  };
  const release = tools.onInterrupt(cleanUp);
  const kubectl = (args: readonly string[], input?: string) => tools.run('kubectl', ['--context', options.context, ...args], input);
  const json = (args: readonly string[], what: string): unknown => {
    const result = kubectl([...args, '-o', 'json']);
    if (result.status !== 0) refuse(`could not read ${what}: ${result.stderr.trim()}`);
    return JSON.parse(result.stdout);
  };
  const apply = (manifests: readonly unknown[], what: string) => {
    const result = kubectl(['apply', '-f', '-'], toYaml(manifests));
    if (result.status !== 0) refuse(`could not apply ${what}: ${result.stderr.trim()}`);
  };
  const render = (directory: string) => {
    const result = tools.run('kubectl', ['kustomize', directory]);
    if (result.status !== 0) refuse(`could not render ${directory}: ${result.stderr.trim()}`);
    return parseManifests(result.stdout);
  };

  try {
    const tlsRender = render(paths.tlsOverlay);
    const { baseDomain, image } = renderedSite(tlsRender);
    const hosts = [baseDomain, `acme.${baseDomain}`, `start.${baseDomain}`];
    const cluster = z.object({ metadata: z.object({ uid: z.string().min(1) }) }).parse(json(['get', 'namespace', 'kube-system'], 'the cluster identity')).metadata.uid;
    tools.log(`Publishing ${baseDomain} on cluster ${cluster} (context ${options.context})`);

    const traefikProblems = inspectTraefik(json(['-n', 'kube-system', 'get', 'deployment', 'traefik'], 'the traefik Deployment'));
    if (traefikProblems.length > 0) refuse(traefikProblems.join('; '));
    const loadBalancer = traefikAddresses(json(['-n', 'kube-system', 'get', 'service', 'traefik'], 'the traefik Service'));
    const records = await Promise.all(hosts.map(async (host) => ({ host, a: await tools.resolve(host, 'A'), aaaa: await tools.resolve(host, 'AAAA') })));
    const edge = edgeAddresses(records, loadBalancer, options.clientIpv6);
    if (!isReady(json(['get', 'clusterissuer', 'letsencrypt'], 'ClusterIssuer letsencrypt'), false)) refuse('ClusterIssuer letsencrypt is not Ready');

    apply(select(tlsRender, TLS_OBJECTS), 'the certificate and its HTTP-01 solver policy');
    const certificateReady = await retry(tools, 120, () =>
      isReady(json(['-n', NAMESPACE, 'get', 'certificate', 'together-app-tls'], 'Certificate together-app-tls'), true));
    if (!certificateReady) refuse('Certificate together-app-tls did not become Ready, so nothing is published');

    const appAddresses = readyAppAddresses(json(['-n', NAMESPACE, 'get', 'endpointslices', '-l', 'kubernetes.io/service-name=together-app'], 'the app endpoints'));
    if (appAddresses.length === 0) refuse(`Service together-app has no ready endpoint on port ${String(APP_PORT)}, so a blocked probe would prove nothing`);
    const health = kubectl(['-n', NAMESPACE, 'exec', 'deployment/together-app', '-c', 'app', '--', 'node', '-e',
      `fetch('http://127.0.0.1:${String(APP_PORT)}/api/health').then((r) => process.exit(r.status === 200 ? 0 : 1), () => process.exit(1))`]);
    if (health.status !== 0) refuse('the app does not answer its own health check, so a blocked probe would prove nothing');

    const nonce = randomBytes(6).toString('hex');
    const probe = echoProbe(nonce, image, baseDomain);
    const removeProbe = () => {
      kubectl(['delete', '--ignore-not-found', '--wait=false', '-f', '-'], probe.yaml);
    };
    cleanups.push(removeProbe);
    const created = kubectl(['apply', '-f', '-'], probe.yaml);
    if (created.status !== 0) refuse(`could not create the edge probe: ${created.stderr.trim()}`);
    if (kubectl(['-n', NAMESPACE, 'wait', '--for=condition=Ready', `pod/${probe.name}`, '--timeout=180s']).status !== 0) refuse('the edge probe did not become ready');
    for (const address of edge) {
      const client = isIP(address) === 6 ? options.clientIpv6 ?? '' : options.clientIpv4;
      const via = isIP(address) === 6 ? `[${address}]` : address;
      for (const echoCase of ECHO_CASES) {
        const label = `${echoCase.name} through ${address}`;
        let body = '';
        await retry(tools, 12, () => {
          const response = tools.run('curl', [
            '--silent', '--show-error', '--fail', '--max-time', '10', '--proto', '=https',
            '--resolve', `${baseDomain}:443:${via}`,
            ...echoCase.headers.flatMap((header) => ['--header', header]),
            `https://${baseDomain}${probe.path}`,
          ]);
          body = response.status === 0 ? response.stdout : '';
          return body !== '';
        });
        checkEcho(body, client, label);
      }
    }
    removeProbe();

    const reachProbe = `together-reach-probe-${nonce}`;
    const removeReachProbe = () => {
      kubectl(['-n', 'default', 'delete', 'pod', reachProbe, '--ignore-not-found', '--wait=false']);
    };
    cleanups.push(removeReachProbe);
    const reach = kubectl(['-n', 'default', 'run', reachProbe, `--image=${image}`, '--restart=Never', '--rm', '-i', '--quiet',
      '--pod-running-timeout=3m', '--overrides', JSON.stringify({ spec: { automountServiceAccountToken: false, securityContext: hardenedPod } }),
      '--command', '--', 'node', '-e', REACHABILITY_PROBE,
      `together-app.${NAMESPACE}.svc.cluster.local:${String(APP_PORT)}`,
      ...appAddresses.map((address) => `${isIP(address) === 6 ? `[${address}]` : address}:${String(APP_PORT)}`)]);
    if (reach.status !== 0) refuse(`the reachability probe did not run: ${reach.stderr.trim()}`);
    checkReachability(reach.stdout);
    removeReachProbe();

    const renderedPolicies = tlsRender.filter((manifest) => manifest.kind === 'NetworkPolicy');
    const appliedPolicies = z.object({ items: z.array(z.object({ metadata: z.object({ name: z.string() }) })) })
      .parse(json(['-n', NAMESPACE, 'get', 'networkpolicy'], 'the applied NetworkPolicies')).items.map((item) => item.metadata.name);
    checkPolicyNames(appliedPolicies, renderedPolicies.map((manifest) => manifest.metadata.name));
    const diff = kubectl(['diff', '-f', '-'], toYaml(renderedPolicies));
    if (diff.status === 1) refuse(`the applied NetworkPolicies differ from the overlay:\n${diff.stdout}`);
    if (diff.status !== 0) refuse(`could not compare the applied NetworkPolicies: ${diff.stderr.trim()}`);
    const traefikPods = z.object({ items: z.array(z.unknown()) })
      .parse(json(['-n', 'kube-system', 'get', 'pods', '-l', 'app.kubernetes.io/name=traefik'], 'the traefik pods')).items;
    if (traefikPods.length === 0) refuse('no traefik pod carries app.kubernetes.io/name=traefik, so staging-app-ingress would admit nobody');

    writeEvidenceAtomically(paths.evidence, formatEvidence(tools.now(), { cluster, baseDomain }));
    validateEvidence(readFileSync(paths.evidence, 'utf8'), { cluster, baseDomain }, tools.now());
    const publicObjects = select(render(paths.publicOverlay), PUBLIC_OBJECTS);
    const ingress = z.object({ metadata: z.object({ annotations: z.record(z.string()) }) }).parse(publicObjects.find((manifest) => manifest.kind === 'Ingress'));
    if (ingress.metadata.annotations['togethercommunity.app/recorded-cluster'] !== cluster) refuse('the rendered Ingress does not carry this run\'s evidence');
    apply(publicObjects, 'the Ingress');

    const unpublish = () => {
      kubectl(['-n', NAMESPACE, 'delete', 'ingress', 'together-app', '--ignore-not-found']);
    };
    for (const host of hosts) {
      if (!await retry(tools, 12, () => curlStatus(tools, `https://${host}/api/health`, ['--proto', '=https']) === '200')) {
        unpublish();
        refuse(`https://${host}/api/health does not answer 200 over a verified certificate; the Ingress was removed`);
      }
      if (curlStatus(tools, `http://${host}/api/health`) === '200') {
        unpublish();
        refuse(`http://${host} serves the app without TLS; the Ingress was removed`);
      }
      if (curlStatus(tools, `https://${host}/api/internal/secret-fingerprints`, ['--proto', '=https']) !== '404') {
        unpublish();
        refuse(`https://${host}/api/internal/ is reachable through the edge; the Ingress was removed`);
      }
    }
    tools.log(`Published ${hosts.join(', ')}`);
  } finally {
    release();
    cleanUp();
  }
};

const resolver = new Resolver();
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
  sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  now: () => new Date(),
  log: (message) => process.stdout.write(`${message}\n`),
  onInterrupt: (cleanUp) => {
    const interrupted = () => {
      cleanUp();
      process.exit(130);
    };
    process.once('SIGINT', interrupted);
    process.once('SIGTERM', interrupted);
    return () => {
      process.off('SIGINT', interrupted);
      process.off('SIGTERM', interrupted);
    };
  },
};

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  const overlay = join(import.meta.dirname, '../../deploy/k8s/overlays/staging-public');
  const paths = { tlsOverlay: join(overlay, 'tls'), publicOverlay: overlay, evidence: join(overlay, '.env.edge-prerequisites') };
  const run = async () => publish(parseArguments(process.argv.slice(2)), systemTools, paths);
  run().then(() => {
    process.exitCode = 0;
  }, (cause: unknown) => {
    process.stderr.write(`Not published: ${cause instanceof Error ? cause.message : String(cause)}\n`);
    process.exitCode = 1;
  });
}
