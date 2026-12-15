import packet from 'dns-packet';
import { describe, expect, it, vi } from 'vitest';
import { createDomainDnsQueries, type DomainDnsTransports } from './dns-query.js';
import type * as addressPolicy from './dns-public-address.js';

vi.mock('./dns-public-address.js', async (importOriginal) => {
  const actual = await importOriginal<typeof addressPolicy>();
  return {
    ...actual,
    publicDomainIpv4: (address: string) => /^192\.0\.2\.[1-9]$/.test(address) || actual.publicDomainIpv4(address),
    publicDomainIpv6: (address: string) => address === '2001:db8::1' || actual.publicDomainIpv6(address),
  };
});

const host = 'shop.example.net.';
const proof = `_together.${host}`;
const resolverPeer = '192.0.2.53';
const token = 'example-ownership-token';

const soa = (name: string): packet.Answer => ({
  type: 'SOA', name, data: {
    mname: 'ns1.example.org.', rname: 'hostmaster.example.org.', serial: 1, refresh: 60, retry: 60, expire: 600, minimum: 30,
  },
});
const txt = (data: packet.TxtData, name = proof): packet.Answer => ({ type: 'TXT', name, data });
const reply = (query: packet.DecodedPacket, overrides: packet.Packet) => packet.encode({
  type: 'response', id: query.id, questions: query.questions,
  flags: packet.AUTHORITATIVE_ANSWER, ...overrides,
});
const negative = () => Promise.reject(new Error('synthetic no answer'));
const noData = () => Promise.reject(Object.assign(new Error('synthetic no records'), { code: 'ENODATA' }));

type Exchange = DomainDnsTransports['exchange'];
const harness = (options?: {
  recursive?: (query: packet.DecodedPacket) => Buffer | Promise<Buffer>;
  direct?: (query: packet.DecodedPacket, peer: Parameters<Exchange>[0], mode: Parameters<Exchange>[1]) => Buffer | Promise<Buffer>;
  resolver?: Partial<ReturnType<DomainDnsTransports['resolver']>>;
}) => {
  const resolver = {
    getServers: vi.fn(() => [`${resolverPeer}:5353`]),
    resolveNs: vi.fn(async () => ['ns2.example.org', 'NS1.example.org.']),
    resolve4: vi.fn(async (name: string) => name === 'ns1.example.org.' ? ['192.0.2.2', '192.0.2.1'] : ['192.0.2.3']),
    resolve6: vi.fn(noData),
    cancel: vi.fn(),
    ...options?.resolver,
  };
  const exchange = vi.fn<Exchange>(async (peer, mode, wire) => {
    const query = packet.decode(wire);
    if (peer.address === resolverPeer) return options?.recursive?.(query) ?? reply(query, { authorities: [soa('example.net.')] });
    return options?.direct?.(query, peer, mode) ?? reply(query, { answers: [txt(token)] });
  });
  const createResolver = vi.fn(() => resolver);
  return { queries: createDomainDnsQueries({ resolver: createResolver, exchange }), exchange, resolver, createResolver };
};

describe('authoritative domain DNS queries', () => {
  it('uses the independently delegated proof zone, ignores glue and concatenates chunks only inside one RR', async () => {
    const test = harness({
      recursive: (query) => reply(query, { answers: [soa(proof)], additionals: [{ type: 'A', name: 'ns1.example.org', data: '203.0.113.1' }] }),
      direct: (query) => reply(query, { answers: [txt('unrelated'), txt([token.slice(0, 7), token.slice(7)], proof.toUpperCase())] }),
    });
    expect(await test.queries.ownership('_Together.Shop.Example.Net', token)).toBe('match');
    expect(test.resolver.resolveNs).toHaveBeenCalledWith(proof);
    expect(test.resolver.resolve4).toHaveBeenCalledWith('ns1.example.org.');
    const exchanges = test.exchange.mock.calls.map(([peer, mode, wire]) => [peer, mode, packet.decode(wire)] as const);
    expect(exchanges).toMatchObject([
      [{ address: resolverPeer, port: 5353 }, 'udp', { flag_rd: true, questions: [{ name: proof.slice(0, -1), type: 'SOA' }] }],
      [{ address: '192.0.2.1', port: 53 }, 'udp', { flag_rd: false, questions: [{ name: proof.slice(0, -1), type: 'TXT' }] }],
    ]);
    expect(test.resolver.cancel).toHaveBeenCalledOnce();
  });

  it.each([
    [txt(token.toUpperCase())], [txt(` ${token}`)], [txt(token.slice(0, 7)), txt(token.slice(7))], [],
    [{ type: 'CNAME', name: proof, data: 'alias.example.org.' }, txt(token)],
    [{ type: 'DNAME', name: proof, data: 'alias.example.org.' }, txt(token)],
  ] satisfies packet.Answer[][])('requires exact case-sensitive TXT in one valid RR, not %j', async (...answers) => {
    const { queries } = harness({ direct: (query) => reply(query, { answers }) });
    expect(await queries.ownership(proof, token)).toBe('missing');
  });

  it('never counts a response for another owner or falls back to recursive TXT', async () => {
    const { queries, exchange } = harness({ direct: (query) => reply(query, { answers: [txt(token, 'other.example.net.')] }) });
    expect(await queries.ownership(proof, token)).toBe('unavailable');
    expect(exchange.mock.calls.filter(([peer]) => peer.address === resolverPeer).map(([, , wire]) =>
      packet.decode(wire).questions?.[0]?.type)).toEqual(['SOA']);
  });

  it('treats authoritative NXDOMAIN as pending and ignores a non-authoritative answer before trying the next NS', async () => {
    const { queries, exchange } = harness({ direct: (query, peer) => peer.address === '192.0.2.1'
      ? reply(query, { flags: 0, answers: [txt(token)] })
      : reply(query, { flags: packet.AUTHORITATIVE_ANSWER | 3 }),
    });
    expect(await queries.ownership(proof, token)).toBe('missing');
    expect(exchange.mock.calls.map(([peer]) => peer.address)).toEqual([resolverPeer, '192.0.2.1', '192.0.2.3', '192.0.2.2']);
  });

  it('retries truncated UDP over TCP, then prefers a later validated positive to an earlier stale negative', async () => {
    const { queries, exchange } = harness({ direct: (query, peer, mode) =>
      peer.address === '192.0.2.1' ? reply(query, {}) : mode === 'udp'
        ? reply(query, { flags: packet.TRUNCATED_RESPONSE })
        : reply(query, { answers: [txt(token)] }),
    });
    expect(await queries.ownership(proof, token)).toBe('match');
    expect(exchange.mock.calls.map(([peer, mode]) => [peer.address, mode])).toEqual([
      [resolverPeer, 'udp'], ['192.0.2.1', 'udp'], ['192.0.2.3', 'udp'], ['192.0.2.3', 'tcp'],
    ]);
  });

  it('ignores mismatched IDs, classes, questions and malformed payloads', async () => {
    for (const invalid of [
      (query: packet.DecodedPacket) => reply(query, { id: ((query.id ?? 0) + 1) % 65_536, answers: [txt(token)] }),
      (query: packet.DecodedPacket) => reply(query, { questions: [{ name: proof, type: 'TXT', class: 'CH' }], answers: [txt(token)] }),
      (query: packet.DecodedPacket) => reply(query, { questions: [{ name: proof, type: 'SOA' }], answers: [txt(token)] }),
      (query: packet.DecodedPacket) => reply(query, { answers: [txt(token)] }).subarray(0, -1),
    ]) {
      const { queries } = harness({ direct: invalid });
      expect(await queries.ownership(proof, token)).toBe('unavailable');
    }
  });

  it('confirms an exact multi-label apex directly and never treats an alias SOA as the apex', async () => {
    const { queries, exchange } = harness({
      recursive: (query) => reply(query, { answers: [soa(host)], authorities: [soa('example.net.')] }),
      direct: (query) => reply(query, { answers: [soa(host)] }),
    });
    expect(await queries.apex(host)).toBe(true);
    expect(exchange.mock.calls.map(([peer]) => peer.address)).toEqual([resolverPeer, '192.0.2.1']);
    const alias = harness({ recursive: (query) => reply(query, query.questions?.[0]?.name === 'shop.example.net'
      ? { answers: [{ name: host, type: 'CNAME', data: 'elsewhere.example.org' }, soa('elsewhere.example.org')] }
      : { answers: [soa('example.net.')] }),
    });
    expect(await alias.queries.apex(host)).toBe(false);
    expect(alias.exchange.mock.calls.map(([, , wire]) => packet.decode(wire).questions?.[0]?.name)).toEqual(['shop.example.net', 'example.net']);
  });

  it('does not walk to a healthy parent when every resolver fails for the candidate', async () => {
    const test = harness({ recursive: (query) => {
      if (query.questions?.[0]?.name === 'shop.example.net') throw new Error('synthetic resolver failure');
      return reply(query, { answers: [soa('example.net.')] });
    } });
    expect(await test.queries.apex(host)).toBe('unavailable');
    expect(test.exchange).toHaveBeenCalledOnce();
    expect(test.resolver.resolveNs).not.toHaveBeenCalled();
  });

  it('reports temporary unavailability when none of the recursive peers answers', async () => {
    const test = harness({ recursive: negative, resolver: { getServers: () => [resolverPeer, `${resolverPeer}:5353`] } });
    expect(await test.queries.apex(host)).toBe('unavailable');
    expect(test.exchange).toHaveBeenCalledTimes(2);
    expect(test.resolver.resolveNs).not.toHaveBeenCalled();
  });

  it.each([0, 3])('completes a walk without a zone after valid negative replies with rcode %s', async (rcode) => {
    const test = harness({ recursive: (query) => reply(query, { flags: rcode }) });
    expect(await test.queries.apex(host)).toBeNull();
    expect(test.exchange.mock.calls.map(([, , wire]) => packet.decode(wire).questions?.[0]?.name))
      .toEqual(['shop.example.net', 'example.net']);
    expect(test.resolver.resolveNs).not.toHaveBeenCalled();
  });

  it.each(['caller', 'budget'] as const)('reports temporary unavailability when the apex %s aborts', async (source) => {
    const controller = new AbortController();
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const test = harness({ recursive: () => new Promise<Buffer>(() => { markStarted(); }) });
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    if (source === 'budget') timeout.mockReturnValueOnce(controller.signal);
    try {
      const result = test.queries.apex(host, source === 'caller' ? controller.signal : undefined);
      await started;
      expect(timeout).toHaveBeenCalledWith(4_000);
      controller.abort();
      expect(await result).toBe('unavailable');
      expect(test.resolver.cancel).toHaveBeenCalledOnce();
      expect(test.exchange).toHaveBeenCalledOnce();
      expect(test.exchange.mock.calls[0]?.[3].aborted).toBe(true);
    } finally {
      timeout.mockRestore();
    }
  });

  it.each([0, 3])('walks to the parent after a valid negative reply with rcode %s', async (rcode) => {
    const test = harness({ recursive: (query) => reply(query, query.questions?.[0]?.name === 'shop.example.net'
      ? { flags: rcode } : { answers: [soa('example.net.')] }) });
    expect(await test.queries.apex(host)).toBe(false);
    expect(test.exchange.mock.calls.map(([, , wire]) => packet.decode(wire).questions?.[0]?.name))
      .toEqual(['shop.example.net', 'example.net']);
  });

  it('bounds name-server address lookups when all listed names lack addresses', async () => {
    const resolve4 = vi.fn(noData);
    const resolve6 = vi.fn(noData);
    const test = harness({ resolver: {
      resolveNs: async () => Array.from({ length: 100 }, (_, index) => `ns${index}.example.org`),
      resolve4, resolve6,
    } });
    expect(await test.queries.ownership(proof, token)).toBe('unavailable');
    expect(resolve4).toHaveBeenCalledTimes(8);
    expect(resolve6).toHaveBeenCalledTimes(8);
  });

  it('limits parent search and refuses to guess an apex without direct confirmation', async () => {
    const test = harness({ recursive: (query) => reply(query, { authorities: [soa('net.')] }) });
    expect(await test.queries.apex(`${'x.'.repeat(12)}example.net`)).toBeNull();
    expect(test.exchange).toHaveBeenCalledTimes(9);
    expect(test.resolver.resolveNs).not.toHaveBeenCalled();
    const exact = harness({ recursive: (query) => reply(query, { answers: [soa(host)] }), direct: negative });
    expect(await exact.queries.apex(host)).toBe('unavailable');
  });

  it('does not publish CNAME instructions when no usable NS could be discovered for the parent zone', async () => {
    const { queries, exchange, resolver } = harness({ resolver: { resolveNs: async () => [] } });
    expect(await queries.apex(host)).toBeNull();
    expect(exchange).toHaveBeenCalledOnce();
    expect(resolver.resolve4).not.toHaveBeenCalled();
  });

  it('skips an authority with mixed addresses and never dials an IPv6-only authority', async () => {
    const { queries, exchange } = harness({ resolver: {
      resolve4: async (name) => name === 'ns1.example.org.' ? ['192.0.2.1', '203.0.113.1'] : [],
      resolve6: async () => ['2001:db8::1'],
    } });
    expect(await queries.ownership(proof, token)).toBe('unavailable');
    expect(exchange).toHaveBeenCalledOnce();
  });

  it('bounds a single wire exchange and falls through to the next authority when it expires', async () => {
    const expired = new AbortController();
    const dnsTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timer = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => dnsTimeout(ms));
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const { queries, exchange } = harness({ direct: (query, peer) => peer.address === '192.0.2.1'
      ? new Promise<Buffer>(() => { markStarted(); })
      : reply(query, { answers: [txt(token)] }),
    });
    timer.mockImplementationOnce(dnsTimeout).mockImplementationOnce(dnsTimeout).mockReturnValueOnce(expired.signal);
    try {
      const result = queries.ownership(proof, token);
      await started;
      expect(timer.mock.calls.slice(0, 3)).toEqual([[4_000], [750], [750]]);
      expired.abort();
      expect(await result).toBe('match');
      expect(exchange.mock.calls.map(([peer]) => peer.address)).toEqual([resolverPeer, '192.0.2.1', '192.0.2.3']);
    } finally {
      timer.mockRestore();
    }
  });

  it('uses one bounded authoritative operation, and caller abort cancels the resolver and discards late results', async () => {
    const controller = new AbortController();
    const { queries, resolver, exchange } = harness();
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    exchange.mockImplementationOnce((_peer, _mode, _wire, signal) => new Promise<Buffer>((_resolve, reject) => {
      markStarted();
      signal.addEventListener('abort', () => reject(new Error('synthetic cancellation')), { once: true });
    }));
    const result = queries.ownership(proof, token, controller.signal);
    await started;
    controller.abort();
    expect(await result).toBe('unavailable');
    expect(resolver.cancel).toHaveBeenCalledOnce();
    expect(exchange.mock.calls[0]?.[3].aborted).toBe(true);
    expect(exchange).toHaveBeenCalledOnce();
  });
});

describe('routing DNS address selection', () => {
  it('looks up both absolute records and keeps the first validated IPv4', async () => {
    const test = harness({ resolver: { resolve4: async () => ['192.0.2.3', '192.0.2.1'] } });
    expect(await test.queries.routingAddress(host)).toEqual({ kind: 'address', address: '192.0.2.3' });
    expect(test.resolver.resolve6).toHaveBeenCalledWith(host);
    expect(test.exchange).not.toHaveBeenCalled();
  });

  it.each([
    [['192.0.2.1', '203.0.113.1'], []], [['192.0.2.1'], ['2001:db8::2']],
    [['192.0.2.1'], ['::ffff:192.0.2.1']], [['192.0.2.1'], ['malformed']],
    [[], ['2001:db8::1']], [[], []],
  ])('refuses unsupported or mixed answers %j and %j', async (ipv4, ipv6) => {
    const { queries } = harness({ resolver: { resolve4: async () => ipv4, resolve6: async () => ipv6 } });
    expect(await queries.routingAddress(host)).toEqual({ kind: 'unsafe' });
  });

  it('does not treat an AAAA failure as a normal negative', async () => {
    const { queries } = harness({ resolver: { resolve6: negative } });
    expect(await queries.routingAddress(host)).toEqual({ kind: 'unavailable' });
  });
});
