import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  EdgeRefusal,
  EVIDENCE_MAX_AGE_MS,
  formatEvidence,
  parseArguments,
  parseManifests,
  publish,
  toYaml,
  validateEvidence,
  writeEvidenceAtomically,
  type CommandResult,
  type Tools,
} from './publish-staging-edge.js';

const root = mkdtempSync(join(tmpdir(), 'publish-staging-edge-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const CLUSTER = 'cluster-uid-1';
const DOMAIN = 'staging.example.test';
const CLIENT = '203.0.113.50';
const CLIENT_V6 = '2001:db8:1::50';
const NOW = new Date('2026-12-22T10:00:00Z');
const POLICIES = [
  'staging-default-deny', 'staging-dns', 'staging-database-client', 'staging-database-ingress',
  'staging-mail-client', 'staging-mail-sink-ingress', 'staging-app-ingress', 'staging-acme-solver-ingress',
];
const tlsRender = toYaml([
  { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'together-site-config' }, data: { APP_BASE_DOMAIN: DOMAIN } },
  { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'together-app' }, spec: { template: { spec: { containers: [{ image: 'registry.example/app@sha256:0' }] } } } },
  { apiVersion: 'cert-manager.io/v1', kind: 'Certificate', metadata: { name: 'together-app-tls' }, spec: {} },
  ...POLICIES.map((name) => ({ apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata: { name }, spec: {} })),
]);

type Cluster = {
  traefik: unknown;
  service: unknown;
  records: Record<string, { A: string[]; AAAA: string[] }>;
  issuerReady: boolean;
  certificate: unknown;
  endpoints: unknown;
  health: number;
  echo: (headers: string[], client: string) => string;
  reach: string;
  appliedPolicies: string[];
  diff: number;
  traefikPods: unknown[];
  https: string;
  plain: string;
  internal: string;
};
const ready = { status: { conditions: [{ type: 'Ready', status: 'True', observedGeneration: 2 }] }, metadata: { generation: 2 } };
const healthy = (): Cluster => ({
  traefik: { spec: { template: { spec: { containers: [{
    name: 'traefik',
    args: ['--entrypoints.web.address=:8000/tcp', '--entrypoints.websecure.address=:8443/tcp', '--providers.kubernetesingress'],
    env: [{ name: 'POD_NAME', valueFrom: { fieldRef: { fieldPath: 'metadata.name' } } }],
    volumeMounts: [{ mountPath: '/data' }, { mountPath: '/tmp' }],
  }] } } } },
  service: { spec: { type: 'LoadBalancer', externalTrafficPolicy: 'Local' }, status: { loadBalancer: { ingress: [{ ip: '192.0.2.10' }, { ip: '2001:db8::10' }] } } },
  records: Object.fromEntries([DOMAIN, `acme.${DOMAIN}`, `start.${DOMAIN}`].map((host) => [host, { A: ['192.0.2.10'], AAAA: [] }])),
  issuerReady: true,
  certificate: ready,
  endpoints: { items: [{ ports: [{ port: 48730 }], endpoints: [{ addresses: ['10.42.0.7'], conditions: { ready: true } }] }] },
  health: 0,
  echo: (_headers, client) => JSON.stringify({ forwardedFor: [client] }),
  reach: '{"control":true,"targets":[{"target":"together-app.together.svc.cluster.local:48730","reachable":false},{"target":"10.42.0.7:48730","reachable":false}]}',
  appliedPolicies: POLICIES,
  diff: 0,
  traefikPods: [{ metadata: { name: 'traefik-0' } }],
  https: '200',
  plain: '404',
  internal: '404',
});

type Call = { program: string; args: string[]; input?: string };
const harness = (cluster: Cluster, options: { interruptDuringEcho?: boolean } = {}) => {
  const directory = mkdtempSync(join(root, 'run-'));
  const paths = { tlsOverlay: join(directory, 'tls'), publicOverlay: directory, evidence: join(directory, '.env.edge-prerequisites') };
  const calls: Call[] = [];
  let interrupt: (() => void) | null = null;
  const ok = (stdout: string): CommandResult => ({ status: 0, stdout, stderr: '' });
  const curl = (args: readonly string[]): CommandResult => {
    const resolveAt = args.indexOf('--resolve');
    if (resolveAt >= 0) {
      if (options.interruptDuringEcho === true) interrupt?.();
      const address = (args[resolveAt + 1] ?? '').split(':443:')[1] ?? '';
      const headers = args.flatMap((arg, index) => args[index - 1] === '--header' ? [arg] : []);
      return ok(cluster.echo(headers, address.startsWith('[') ? CLIENT_V6 : CLIENT));
    }
    const url = args.at(-1) ?? '';
    if (url.startsWith('http://')) return ok(cluster.plain);
    return ok(url.includes('/api/internal/') ? cluster.internal : cluster.https);
  };
  const kubectl = (args: readonly string[], input?: string): CommandResult => {
    if (args[0] === 'kustomize') {
      if (args[1] === paths.tlsOverlay) return ok(tlsRender);
      const evidence = readFileSync(paths.evidence, 'utf8');
      const recordedCluster = /^RECORDED_CLUSTER=(.*)$/mu.exec(evidence)?.[1] ?? '';
      return ok(`${tlsRender}---\n${toYaml([
        { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'together-edge-prerequisites' }, data: {} },
        { apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: { name: 'together-app', annotations: { 'togethercommunity.app/recorded-cluster': recordedCluster } } },
      ])}`);
    }
    const command = args.slice(2).join(' ');
    const json = (value: unknown) => ok(JSON.stringify(value));
    if (command === 'get namespace kube-system -o json') return json({ metadata: { uid: CLUSTER } });
    if (command === '-n kube-system get deployment traefik -o json') return json(cluster.traefik);
    if (command === '-n kube-system get service traefik -o json') return json(cluster.service);
    if (command === 'get clusterissuer letsencrypt -o json') return json(cluster.issuerReady ? ready : {});
    if (command === '-n together get certificate together-app-tls -o json') return json(cluster.certificate);
    if (command.startsWith('-n together get endpointslices')) return json(cluster.endpoints);
    if (command.startsWith('-n together exec deployment/together-app')) return { status: cluster.health, stdout: '', stderr: '' };
    if (command.startsWith('-n together wait')) return ok('');
    if (command.startsWith('-n default run')) return ok(cluster.reach);
    if (command === '-n together get networkpolicy -o json') return json({ items: cluster.appliedPolicies.map((name) => ({ metadata: { name } })) });
    if (command === 'diff -f -') return { status: cluster.diff, stdout: cluster.diff === 1 ? 'policy differs' : '', stderr: '' };
    if (command.startsWith('-n kube-system get pods')) return json({ items: cluster.traefikPods });
    if (command === 'apply -f -' || command.includes('delete')) return ok(input === undefined ? '' : 'done');
    throw new Error(`unexpected kubectl ${command}`);
  };
  const tools: Tools = {
    run: (program, args, input) => {
      calls.push({ program, args: [...args], ...(input === undefined ? {} : { input }) });
      return program === 'curl' ? curl(args) : kubectl(args, input);
    },
    resolve: (host, type) => Promise.resolve(cluster.records[host]?.[type] ?? []),
    sleep: () => Promise.resolve(),
    now: () => NOW,
    log: () => undefined,
    onInterrupt: (cleanUp) => {
      interrupt = cleanUp;
      return () => {
        interrupt = null;
      };
    },
  };
  const applied = () => calls.filter((call) => call.args.includes('apply'))
    .flatMap((call) => parseManifests(call.input ?? '').map((manifest) => `${manifest.kind}/${manifest.metadata.name}`));
  const run = (clientIpv6: string | null = null) => publish({ context: 'staging-1', clientIpv4: CLIENT, clientIpv6 }, tools, paths);
  return { calls, applied, run, paths, directory };
};

const withCluster = (change: (cluster: Cluster) => void) => {
  const cluster = healthy();
  change(cluster);
  return cluster;
};
const traefikWith = (container: Record<string, unknown>) => ({ spec: { template: { spec: { containers: [{
  name: 'traefik', args: ['--entrypoints.websecure.address=:8443/tcp'], ...container,
}] } } } });

describe('publish-staging-edge', () => {
  it('records the evidence and applies the Ingress only after every check passed, then removes the evidence and the probes', async () => {
    const { calls, applied, run, paths } = harness(healthy());
    await run();
    expect(applied().filter((key) => !key.includes('probe'))).toEqual([
      'NetworkPolicy/staging-acme-solver-ingress', 'Certificate/together-app-tls',
      'ConfigMap/together-edge-prerequisites', 'Ingress/together-app',
    ]);
    const kubectlCalls = calls.filter((call) => call.program === 'kubectl' && call.args[0] !== 'kustomize');
    expect(kubectlCalls.every((call) => call.args[0] === '--context' && call.args[1] === 'staging-1')).toBe(true);
    const ingressApply = calls.findIndex((call) => call.input?.includes('together-edge-prerequisites') === true);
    const certificateRead = calls.findIndex((call) => call.args.includes('certificate'));
    expect(certificateRead).toBeGreaterThan(-1);
    expect(certificateRead).toBeLessThan(ingressApply);
    expect(calls.some((call) => call.args.includes('delete') && call.input?.includes('together-edge-probe-') === true)).toBe(true);
    expect(calls.some((call) => call.args.includes('delete') && call.args.some((arg) => arg.startsWith('together-reach-probe-')))).toBe(true);
    expect(existsSync(paths.evidence)).toBe(false);
  });

  it('sends every forged forwarding header through each edge address and over verified TLS only', async () => {
    const { calls, run } = harness(healthy());
    await run();
    const echoes = calls.filter((call) => call.args.includes('--resolve'));
    expect(echoes).toHaveLength(4);
    for (const call of echoes) expect(call.args).toEqual(expect.arrayContaining(['--fail', '--proto', '=https', '--resolve', `${DOMAIN}:443:192.0.2.10`]));
    expect(echoes.map((call) => call.args.filter((arg) => arg.startsWith('X-') || arg.startsWith('x-')))).toEqual([
      [], ['X-Forwarded-For: 198.51.100.77'], ['X-Forwarded-For: 198.51.100.77, 203.0.113.9'], ['X-Forwarded-For: 198.51.100.77', 'x-forwarded-for: 203.0.113.9'],
    ]);
    expect(calls.filter((call) => call.program === 'curl' && !call.args.includes('--resolve') && (call.args.at(-1) ?? '').startsWith('https://'))
      .every((call) => call.args.includes('--proto'))).toBe(true);
  });

  it('observes the IPv6 edge when a host publishes an AAAA record', async () => {
    const cluster = withCluster((value) => {
      for (const record of Object.values(value.records)) record.AAAA = ['2001:db8:0:0::10'];
    });
    const { calls, run } = harness(cluster);
    await run(CLIENT_V6);
    expect(calls.filter((call) => call.args.includes(`${DOMAIN}:443:[2001:db8::10]`))).toHaveLength(4);
  });

  it.each<[string, (cluster: Cluster) => void, string]>([
    ['traefik loads environment through envFrom', (cluster) => {
      cluster.traefik = traefikWith({ envFrom: [{ configMapRef: { name: 'traefik-env' } }] });
    }, 'envFrom'],
    ['traefik reads a variable from a Secret', (cluster) => {
      cluster.traefik = traefikWith({ env: [{ name: 'TRAEFIK_LOG', valueFrom: { secretKeyRef: { name: 'x', key: 'y' } } }] });
    }, 'cannot inspect'],
    ['traefik trusts forwarded headers', (cluster) => {
      cluster.traefik = traefikWith({ args: ['--entrypoints.websecure.address=:8443/tcp', '--entryPoints.websecure.forwardedHeaders.trustedIPs=0.0.0.0/0'] });
    }, 'forwardedHeaders'],
    ['traefik accepts the PROXY protocol through its environment', (cluster) => {
      cluster.traefik = traefikWith({ env: [{ name: 'TRAEFIK_ENTRYPOINTS_WEBSECURE_PROXYPROTOCOL_INSECURE', value: 'true' }] });
    }, 'PROXYPROTOCOL'],
    ['traefik reads a named configuration file', (cluster) => {
      cluster.traefik = traefikWith({ args: ['--entrypoints.websecure.address=:8443/tcp', '--configFile=/config/traefik.yaml'] });
    }, 'configFile'],
    ['traefik mounts a directory that may hold a default configuration file', (cluster) => {
      cluster.traefik = traefikWith({ volumeMounts: [{ mountPath: '/etc/traefik' }] });
    }, '/etc/traefik'],
    ['traefik moves its configuration search path', (cluster) => {
      cluster.traefik = traefikWith({ env: [{ name: 'XDG_CONFIG_HOME', value: '/data' }] });
    }, 'XDG_CONFIG_HOME'],
    ['traefik has no TLS entrypoint', (cluster) => {
      cluster.traefik = traefikWith({ args: ['--entrypoints.web.address=:8000/tcp'] });
    }, 'websecure'],
    ['traefik sees node addresses', (cluster) => {
      cluster.service = { spec: { type: 'LoadBalancer', externalTrafficPolicy: 'Cluster' }, status: { loadBalancer: { ingress: [{ ip: '192.0.2.10' }] } } };
    }, 'LoadBalancer/Local'],
    ['a host has no A record', (cluster) => {
      cluster.records[`acme.${DOMAIN}`] = { A: [], AAAA: [] };
    }, 'no A record'],
    ['an A record points elsewhere', (cluster) => {
      cluster.records[`start.${DOMAIN}`] = { A: ['192.0.2.10', '198.51.100.4'], AAAA: [] };
    }, '198.51.100.4'],
    ['an AAAA record points elsewhere', (cluster) => {
      cluster.records[DOMAIN] = { A: ['192.0.2.10'], AAAA: ['2001:db8::99'] };
    }, '2001:db8::99'],
    ['an AAAA record exists without an IPv6 client address', (cluster) => {
      cluster.records[DOMAIN] = { A: ['192.0.2.10'], AAAA: ['2001:db8::10'] };
    }, '--client-ipv6'],
    ['the issuer is not ready', (cluster) => {
      cluster.issuerReady = false;
    }, 'ClusterIssuer letsencrypt is not Ready'],
    ['the certificate never becomes ready', (cluster) => {
      cluster.certificate = { status: { conditions: [{ type: 'Ready', status: 'False' }] } };
    }, 'did not become Ready'],
    ['the certificate is ready only for an earlier generation', (cluster) => {
      cluster.certificate = { metadata: { generation: 3 }, status: { conditions: [{ type: 'Ready', status: 'True', observedGeneration: 2 }] } };
    }, 'did not become Ready'],
    ['the app Service has no ready endpoint', (cluster) => {
      cluster.endpoints = { items: [{ ports: [{ port: 48730 }], endpoints: [{ addresses: ['10.42.0.7'], conditions: { ready: false } }] }] };
    }, 'no ready endpoint'],
    ['the app is down', (cluster) => {
      cluster.health = 1;
    }, 'does not answer its own health check'],
    ['a forged header reaches the backend', (cluster) => {
      cluster.echo = (headers, client) => JSON.stringify({ forwardedFor: headers.length === 0 ? [client] : [`198.51.100.77, ${client}`] });
    }, 'instead of exactly'],
    ['the proxy does not set the header', (cluster) => {
      cluster.echo = () => JSON.stringify({ forwardedFor: [] });
    }, 'instead of exactly'],
    ['the backend sees another address than the client', (cluster) => {
      cluster.echo = () => JSON.stringify({ forwardedFor: ['10.42.0.1'] });
    }, 'instead of exactly'],
    ['the edge probe never answers', (cluster) => {
      cluster.echo = () => 'gateway timeout';
    }, 'no readable answer'],
    ['another namespace reaches the app port', (cluster) => {
      cluster.reach = '{"control":true,"targets":[{"target":"10.42.0.7:48730","reachable":true}]}';
    }, 'reached 10.42.0.7:48730'],
    ['the reachability probe has no network at all', (cluster) => {
      cluster.reach = '{"control":false,"targets":[{"target":"10.42.0.7:48730","reachable":false}]}';
    }, 'could not reach cluster DNS'],
    ['the reachability probe answers nothing readable', (cluster) => {
      cluster.reach = 'Error from server';
    }, 'no readable answer'],
    ['a foreign policy is applied', (cluster) => {
      cluster.appliedPolicies = [...POLICIES, 'allow-same-namespace'];
    }, 'allow-same-namespace'],
    ['an overlay policy is missing', (cluster) => {
      cluster.appliedPolicies = POLICIES.filter((name) => name !== 'staging-app-ingress');
    }, 'staging-app-ingress'],
    ['an applied policy spec differs from the render', (cluster) => {
      cluster.diff = 1;
    }, 'differ from the overlay'],
    ['no traefik pod carries the admitted label', (cluster) => {
      cluster.traefikPods = [];
    }, 'admit nobody'],
  ])('publishes nothing when %s', async (_case, change, message) => {
    const { applied, run, paths, calls } = harness(withCluster(change));
    const failure: unknown = await run().then(() => null, (cause: unknown) => cause);
    expect(failure).toBeInstanceOf(EdgeRefusal);
    expect(failure instanceof Error ? failure.message : '').toContain(message);
    expect(applied()).not.toContain('Ingress/together-app');
    expect(existsSync(paths.evidence)).toBe(false);
    const probeCreated = calls.some((call) => call.args.includes('apply') && call.input?.includes('together-edge-probe-') === true);
    const probeDeleted = calls.some((call) => call.args.includes('delete') && call.input?.includes('together-edge-probe-') === true);
    expect(probeDeleted).toBe(probeCreated);
  });

  it.each<[string, (cluster: Cluster) => void, string]>([
    ['a host does not answer over verified TLS', (cluster) => {
      cluster.https = '000';
    }, 'does not answer 200'],
    ['plain HTTP serves the app', (cluster) => {
      cluster.plain = '200';
    }, 'without TLS'],
    ['an internal route answers through the edge', (cluster) => {
      cluster.internal = '401';
    }, 'reachable through the edge'],
  ])('removes the Ingress again when %s', async (_case, change, message) => {
    const { calls, run, paths } = harness(withCluster(change));
    await expect(run()).rejects.toThrow(message);
    expect(calls.some((call) => call.args.join(' ').endsWith('delete ingress together-app --ignore-not-found'))).toBe(true);
    expect(existsSync(paths.evidence)).toBe(false);
  });

  it('removes the edge probe and the evidence when interrupted', async () => {
    const { calls, run, paths } = harness(healthy(), { interruptDuringEcho: true });
    await run();
    expect(existsSync(paths.evidence)).toBe(false);
    const firstEcho = calls.findIndex((call) => call.args.includes('--resolve'));
    const deletion = calls.findIndex((call) => call.args.includes('delete') && call.input?.includes('together-edge-probe-') === true);
    expect(deletion).toBe(firstEcho + 1);
  });
});

describe('edge evidence', () => {
  const binding = { cluster: CLUSTER, baseDomain: DOMAIN };
  const recorded = formatEvidence(NOW, binding);

  it('accepts evidence this command just recorded for the same cluster and domain', () => {
    expect(() => {
      validateEvidence(recorded, binding, new Date(NOW.getTime() + 60_000));
    }).not.toThrow();
  });

  it.each([
    ['stale', recorded, new Date(NOW.getTime() + EVIDENCE_MAX_AGE_MS + 1000), 'stale'],
    ['from the future', recorded, new Date(NOW.getTime() - 60_000), 'stale'],
    ['from another cluster', formatEvidence(NOW, { ...binding, cluster: 'cluster-uid-2' }), NOW, 'another cluster'],
    ['for another domain', formatEvidence(NOW, { ...binding, baseDomain: 'other.example.test' }), NOW, 'another base domain'],
    ['hand-written', recorded.replace('CERTIFICATE_READY=verified 2026-12-22T10:00:00Z', 'CERTIFICATE_READY=yes'), NOW, 'one run'],
    ['missing a prerequisite', recorded.replace(/^CERTIFICATE_READY=.*\n/mu, ''), NOW, 'exactly'],
    ['carrying an extra entry', `${recorded}EXTRA=1\n`, NOW, 'exactly'],
    ['repeating an entry', `${recorded}RECORDED_CLUSTER=${CLUSTER}\n`, NOW, 'repeated'],
  ])('refuses evidence %s', (_case, text, now, message) => {
    expect(() => {
      validateEvidence(text, binding, now);
    }).toThrow(message);
  });

  it('replaces the evidence file in one rename and leaves no temporary file', () => {
    const directory = mkdtempSync(join(root, 'evidence-'));
    const file = join(directory, '.env.edge-prerequisites');
    writeFileSync(file, 'old');
    writeEvidenceAtomically(file, recorded);
    expect(readFileSync(file, 'utf8')).toBe(recorded);
    expect(readdirSync(directory)).toEqual(['.env.edge-prerequisites']);
  });
});

describe('arguments', () => {
  it('requires a pinned context and the public client address', () => {
    expect(parseArguments(['--context', 'staging-1', '--client-ipv4', CLIENT, '--client-ipv6', '2001:DB8:1:0::50']))
      .toEqual({ context: 'staging-1', clientIpv4: CLIENT, clientIpv6: CLIENT_V6 });
    expect(() => parseArguments(['--client-ipv4', CLIENT])).toThrow('--context');
    expect(() => parseArguments(['--context', 'staging-1'])).toThrow('--client-ipv4');
    expect(() => parseArguments(['--context', 'staging-1', '--client-ipv4', '2001:db8::1'])).toThrow('--client-ipv4');
    expect(() => parseArguments(['--context', 'a', '--context', 'b', '--client-ipv4', CLIENT])).toThrow('usage');
  });
});
