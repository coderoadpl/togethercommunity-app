import { randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { promises as dns } from 'node:dns';
import { createConnection, isIP } from 'node:net';
import packet from 'dns-packet';
import { z } from 'zod';
import { canonicalPublicDnsHost } from '#core/domain/custom-domain.js';
import { publicDomainIpv4, publicDomainIpv6, safeDomainLookupName } from './dns-public-address.js';

type QueryType = 'SOA' | 'TXT';
type WirePeer = { address: string; port: number };
type WireMode = 'udp' | 'tcp';
type WireExchange = (peer: WirePeer, mode: WireMode, query: Buffer, signal: AbortSignal) => Promise<Buffer>;
interface DnsResolver {
  resolveNs(name: string): Promise<string[]>;
  resolve4(name: string): Promise<string[]>;
  resolve6(name: string): Promise<string[]>;
  getServers(): string[];
  cancel(): void;
}

export interface DomainDnsTransports {
  resolver(): DnsResolver;
  exchange: WireExchange;
}

export interface DomainDnsQueries {
  apex(host: string, signal?: AbortSignal): Promise<boolean | null | 'unavailable'>;
  ownership(name: string, token: string, signal?: AbortSignal): Promise<'match' | 'missing' | 'unavailable'>;
  routingAddress(host: string, signal?: AbortSignal): Promise<{ kind: 'address'; address: string } | { kind: 'unsafe' | 'unavailable' }>;
}

const AUTHORITY_BUDGET_MS = 4_000;
const WIRE_BUDGET_MS = 750;
const ROUTING_DNS_BUDGET_MS = 2_000;
const DNS_PORT = 53;
const MAX_AUTHORITY_ADDRESSES = 4;
const MAX_AUTHORITY_NAMES = 8;
const MAX_ZONE_PARENTS = 8;
const DNS_HEADER_BYTES = 12;
const TCP_FRAME_BYTES = 2;
const MAX_TCP_PACKET = 65_535;
const MAX_UDP_PACKET = 512;
const FAILURE = 'DNS exchange failed';

const absolute = (name: string): string => `${name.replace(/\.$/, '').replace(/[A-Z]/g, (char) => char.toLowerCase())}.`;
const within = (name: string, zone: string): boolean => name === zone || name.endsWith(`.${zone}`);
const deadline = (ms: number, caller?: AbortSignal): AbortSignal => {
  const timer = AbortSignal.timeout(ms);
  return caller === undefined ? timer : AbortSignal.any([timer, caller]);
};

const abortable = <T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> => new Promise((resolve, reject) => {
  signal.throwIfAborted();
  const abort = () => reject(new Error(FAILURE));
  signal.addEventListener('abort', abort, { once: true });
  const clean = () => signal.removeEventListener('abort', abort);
  Promise.resolve().then(() => {
    signal.throwIfAborted();
    return work();
  }).then((result) => {
    clean();
    if (signal.aborted) abort();
    else resolve(result);
  }, (cause: unknown) => {
    clean();
    reject(cause);
  });
});

const wireUdp: WireExchange = (peer, _mode, query, signal) => new Promise((resolve, reject) => {
  signal.throwIfAborted();
  const socket = createSocket(isIP(peer.address) === 6 ? 'udp6' : 'udp4');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', fail);
    socket.close();
  };
  const fail = () => {
    close();
    reject(new Error(FAILURE));
  };
  signal.addEventListener('abort', fail, { once: true });
  socket.on('error', () => { if (!signal.aborted) fail(); });
  socket.on('message', (message, source) => {
    const remote = socket.remoteAddress();
    if (source.address !== remote.address || source.port !== remote.port) return;
    if (message.length > MAX_UDP_PACKET) return;
    close();
    resolve(message);
  });
  socket.connect(peer.port, peer.address, () => {
    if (signal.aborted) return;
    socket.send(query, (cause) => { if (cause && !signal.aborted) fail(); });
  });
});

const wireTcp: WireExchange = (peer, _mode, query, signal) => new Promise((resolve, reject) => {
  signal.throwIfAborted();
  const socket = createConnection({ host: peer.address, port: peer.port, family: isIP(peer.address) });
  const frame = Buffer.allocUnsafe(TCP_FRAME_BYTES + MAX_TCP_PACKET);
  let received = 0;
  const close = () => {
    signal.removeEventListener('abort', fail);
    socket.destroy();
  };
  const fail = () => {
    close();
    reject(new Error(FAILURE));
  };
  signal.addEventListener('abort', fail, { once: true });
  socket.once('error', fail);
  socket.once('end', fail);
  socket.once('connect', () => {
    const framedQuery = Buffer.allocUnsafe(TCP_FRAME_BYTES + query.length);
    framedQuery.writeUInt16BE(query.length);
    query.copy(framedQuery, TCP_FRAME_BYTES);
    socket.write(framedQuery);
  });
  socket.on('data', (chunk: Buffer) => {
    if (received + chunk.length > frame.length) return fail();
    chunk.copy(frame, received);
    received += chunk.length;
    if (received < TCP_FRAME_BYTES) return;
    const expected = TCP_FRAME_BYTES + frame.readUInt16BE();
    if (received > expected) return fail();
    if (received === expected) {
      close();
      resolve(frame.subarray(TCP_FRAME_BYTES, received));
    }
  });
});

const nodeTransports: DomainDnsTransports = {
  resolver: () => new dns.Resolver({ timeout: 1_000, tries: 2 }),
  exchange: (peer, mode, query, signal) => (mode === 'udp' ? wireUdp : wireTcp)(peer, mode, query, signal),
};

interface WireDecoder<T, Options extends unknown[]> {
  decode: { (message: Buffer, offset: number, ...options: Options): T; bytes: number };
}
const wireDecoder = <T, Options extends unknown[]>(part: 'name' | 'answer') =>
  z.custom<WireDecoder<T, Options>>((value) =>
    typeof value === 'object' && value !== null && 'decode' in value && typeof value.decode === 'function',
  ).parse(Reflect.get(packet, part));
const wireName = wireDecoder<string, [{ mail: true }]>('name');
const wireAnswer = wireDecoder<packet.Answer, []>('answer');

const wireOwner = (message: Buffer, offset: number) => {
  const name = wireName.decode(message, offset, { mail: true });
  return { name, end: offset + wireName.decode.bytes };
};

const responseEnvelope = (message: Buffer, id: number, name: string, type: QueryType) => {
  if (message.length < DNS_HEADER_BYTES || message.length > MAX_TCP_PACKET || message.readUInt16BE(0) !== id) return null;
  const flags = message.readUInt16BE(2);
  const rcode = flags & 0x0f;
  if ((flags & 0xf840) !== 0x8000 || (rcode !== 0 && rcode !== 3) || message.readUInt16BE(4) !== 1) return null;
  const question = wireOwner(message, DNS_HEADER_BYTES);
  if (question.name.includes('\\') || absolute(question.name) !== name || question.end + 4 > message.length) return null;
  if (message.readUInt16BE(question.end) !== (type === 'SOA' ? 6 : 16) || message.readUInt16BE(question.end + 2) !== 1) return null;
  return { flags, rcode, answerStart: question.end + 4 };
};

const decodeSections = (message: Buffer, start: number) => {
  let offset = start;
  const readSection = (count: number): packet.Answer[] => {
    const records: packet.Answer[] = [];
    for (let index = 0; index < count; index += 1) {
      const owner = wireOwner(message, offset);
      if (owner.name.includes('\\') || owner.end + 10 > message.length) throw new Error(FAILURE);
      const end = owner.end + 10 + message.readUInt16BE(owner.end + 8);
      if (end > message.length) throw new Error(FAILURE);
      const record = wireAnswer.decode(message, offset);
      if (wireAnswer.decode.bytes !== end - offset) throw new Error(FAILURE);
      records.push(record);
      offset = end;
    }
    return records;
  };
  const answers = readSection(message.readUInt16BE(6));
  const authorities = readSection(message.readUInt16BE(8));
  const additionals = readSection(message.readUInt16BE(10));
  if (offset !== message.length || additionals.some((rr) => rr.type === 'OPT' && rr.extendedRcode !== 0)) throw new Error(FAILURE);
  return { answers, authorities };
};

const queryPeer = async (
  transport: WireExchange,
  peer: WirePeer,
  name: string,
  type: QueryType,
  recursive: boolean,
  signal: AbortSignal,
) => {
  const id = randomInt(65_536);
  const query = packet.encode({ type: 'query', id, flags: recursive ? packet.RECURSION_DESIRED : 0,
    questions: [{ name, type, class: 'IN' }] });
  try {
    const exchange = (mode: WireMode) => {
      const attempt = deadline(WIRE_BUDGET_MS, signal);
      return abortable(attempt, () => transport(peer, mode, query, attempt));
    };
    let message = await exchange('udp');
    let envelope = responseEnvelope(message, id, name, type);
    if (envelope !== null && (envelope.flags & packet.TRUNCATED_RESPONSE) !== 0) {
      message = await exchange('tcp');
      envelope = responseEnvelope(message, id, name, type);
    }
    if (envelope === null || (envelope.flags & packet.TRUNCATED_RESPONSE) !== 0 ||
      (!recursive && (envelope.flags & packet.AUTHORITATIVE_ANSWER) === 0)) return null;
    return { reply: decodeSections(message, envelope.answerStart), negative: envelope.rcode === 3 };
  } catch {
    return null;
  }
};

const recursivePeer = (server: string): WirePeer | null => {
  if (isIP(server) !== 0) return { address: server, port: DNS_PORT };
  const match = /^(?:\[([^\]]+)\]|([0-9.]+)):([0-9]+)$/.exec(server);
  const address = match?.[1] ?? match?.[2] ?? '';
  const port = Number(match?.[3]);
  return isIP(address) !== 0 && port >= 1 && port <= 65535 ? { address, port } : null;
};

const isAlias = (rr: packet.Answer): boolean => rr.type === 'CNAME' || rr.type === 'DNAME';
const internetClass = (rr: packet.Answer): boolean => 'class' in rr && rr.class === 'IN' && rr.flush === false;
const discoverZone = async (
  name: string,
  resolver: DnsResolver,
  transport: WireExchange,
  signal: AbortSignal,
): Promise<{ kind: 'zone'; name: string } | { kind: 'missing' | 'unavailable' }> => {
  const labels = name.slice(0, -1).split('.');
  const peers = resolver.getServers().map(recursivePeer).filter((peer) => peer !== null);
  for (let offset = 0; offset <= MAX_ZONE_PARENTS && labels.length - offset >= 2 && !signal.aborted; offset += 1) {
    const candidate = absolute(labels.slice(offset).join('.'));
    let answered = false;
    for (const peer of peers) {
      const result = await queryPeer(transport, peer, candidate, 'SOA', true, signal);
      if (result === null) continue;
      answered = true;
      const answers = result.reply.answers ?? [];
      if (answers.some(isAlias)) break;
      const soaOwners = (records: packet.Answer[]) => records
        .filter((rr) => rr.type === 'SOA' && internetClass(rr))
        .map((rr) => absolute(rr.name))
        .filter((owner) => owner.slice(0, -1).includes('.') && within(candidate, owner));
      if (!result.negative && soaOwners(answers).includes(candidate)) return { kind: 'zone', name: candidate };
      const closest = [
        ...soaOwners(result.reply.authorities ?? []),
        ...(result.negative ? [] : soaOwners(answers)),
      ].sort((a, b) => b.length - a.length)[0];
      if (closest !== undefined) return { kind: 'zone', name: closest };
      break;
    }
    if (!answered) return { kind: 'unavailable' };
  }
  return { kind: signal.aborted ? 'unavailable' : 'missing' };
};

const noRecord = z.object({ code: z.enum(['ENODATA', 'ENOTFOUND']) });
const resolveAddresses = async (resolver: DnsResolver, absoluteName: string) => {
  const outcomes = await Promise.allSettled([resolver.resolve4(absoluteName), resolver.resolve6(absoluteName)]);
  const emptyOnNegative = (outcome: PromiseSettledResult<string[]> | undefined): string[] | null =>
    outcome?.status === 'fulfilled' ? outcome.value
      : outcome?.status === 'rejected' && noRecord.safeParse(outcome.reason).success ? [] : null;
  const ipv4 = emptyOnNegative(outcomes[0]);
  const ipv6 = emptyOnNegative(outcomes[1]);
  if (ipv4 === null || ipv6 === null) return { kind: 'unavailable' } as const;
  if (ipv4.some((address) => !publicDomainIpv4(address)) || ipv6.some((address) => !publicDomainIpv6(address))) {
    return { kind: 'unsafe' } as const;
  }
  return { kind: 'addresses', ipv4 } as const;
};

const authorityPeers = async (zone: string, resolver: DnsResolver, signal: AbortSignal): Promise<WirePeer[]> => {
  const names = [...new Set((await resolver.resolveNs(zone)).map(canonicalPublicDnsHost)
    .filter((name) => name !== null).filter(safeDomainLookupName).map(absolute))].sort().slice(0, MAX_AUTHORITY_NAMES);
  const grouped: string[][] = [];
  const primaryAddresses = new Set<string>();
  for (let offset = 0; offset < names.length && primaryAddresses.size < MAX_AUTHORITY_ADDRESSES && !signal.aborted; offset += MAX_AUTHORITY_ADDRESSES) {
    const candidates = await Promise.all(names.slice(offset, offset + MAX_AUTHORITY_ADDRESSES)
      .map((name) => resolveAddresses(resolver, name)));
    for (const candidate of candidates) {
      if (candidate.kind !== 'addresses') continue;
      const addresses = [...new Set(candidate.ipv4)].sort().slice(0, MAX_AUTHORITY_ADDRESSES);
      if (addresses[0] !== undefined) {
        primaryAddresses.add(addresses[0]);
        grouped.push(addresses);
      }
    }
  }
  const addresses = new Set<string>();
  for (let index = 0; index < MAX_AUTHORITY_ADDRESSES && addresses.size < MAX_AUTHORITY_ADDRESSES; index += 1) {
    for (const ips of grouped) {
      const address = ips[index];
      if (address !== undefined) addresses.add(address);
      if (addresses.size === MAX_AUTHORITY_ADDRESSES) break;
    }
  }
  return [...addresses].map((address) => ({ address, port: DNS_PORT }));
};

const observeAuthority = async <T>(
  zone: string,
  name: string,
  type: QueryType,
  resolver: DnsResolver,
  transport: WireExchange,
  signal: AbortSignal,
  interpret: (answer: packet.Answer[], negative: boolean) => T,
  accepted: (observation: T) => boolean,
): Promise<T | null> => {
  const peers = await authorityPeers(zone, resolver, signal);
  let observation: T | null = null;
  for (const peer of peers) {
    if (signal.aborted) break;
    const result = await queryPeer(transport, peer, name, type, false, signal);
    if (result === null) continue;
    const answers = result.reply.answers ?? [];
    const aliases = answers.some((rr) => isAlias(rr) &&
      (absolute(rr.name) === name || (rr.type === 'DNAME' && within(name, absolute(rr.name)))));
    if (aliases) {
      observation = interpret([], true);
      continue;
    }
    if (answers.some((rr) => absolute(rr.name) !== name)) continue;
    observation = interpret(answers.filter(internetClass), result.negative);
    if (accepted(observation)) return observation;
  }
  return observation;
};

export const createDomainDnsQueries = (transports: DomainDnsTransports = nodeTransports): DomainDnsQueries => {
  const run = async <T>(
    ms: number,
    caller: AbortSignal | undefined,
    fallback: T,
    work: (resolver: DnsResolver, signal: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    const signal = deadline(ms, caller);
    const resolver = transports.resolver();
    try {
      return await abortable(signal, () => work(resolver, signal));
    } catch {
      return fallback;
    } finally {
      resolver.cancel();
    }
  };

  return {
    apex: (host, caller) => run<Awaited<ReturnType<DomainDnsQueries['apex']>>>(AUTHORITY_BUDGET_MS, caller, 'unavailable', async (resolver, signal) => {
      const name = absolute(host);
      const zone = await discoverZone(name, resolver, transports.exchange, signal);
      if (zone.kind !== 'zone') return zone.kind === 'unavailable' ? 'unavailable' : null;
      if (zone.name !== name) return (await authorityPeers(zone.name, resolver, signal)).length > 0 ? false : null;
      const confirmed = await observeAuthority(zone.name, name, 'SOA', resolver, transports.exchange, signal,
        (answers, negative) => !negative && answers.some((rr) => rr.type === 'SOA'), (found) => found);
      return confirmed === null ? 'unavailable' : confirmed ? true : null;
    }),
    ownership: (host, token, caller) => run<'match' | 'missing' | 'unavailable'>(AUTHORITY_BUDGET_MS, caller, 'unavailable', async (resolver, signal) => {
      const name = absolute(host);
      const zone = await discoverZone(name, resolver, transports.exchange, signal);
      if (zone.kind !== 'zone') return 'unavailable';
      const expected = Buffer.from(token, 'utf8');
      const found = await observeAuthority(zone.name, name, 'TXT', resolver, transports.exchange, signal, (answers, negative) =>
        !negative && answers.some((rr) => rr.type === 'TXT' &&
          Buffer.concat((Array.isArray(rr.data) ? rr.data : [rr.data]).map((chunk) =>
            typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)).equals(expected)), (matched) => matched);
      return found === null ? 'unavailable' : found ? 'match' : 'missing';
    }),
    routingAddress: (host, caller) => run<Awaited<ReturnType<DomainDnsQueries['routingAddress']>>>(
      ROUTING_DNS_BUDGET_MS, caller, { kind: 'unavailable' }, async (resolver) => {
        if (canonicalPublicDnsHost(host) === null || !safeDomainLookupName(host)) return { kind: 'unsafe' };
        const result = await resolveAddresses(resolver, absolute(host));
        if (result.kind !== 'addresses') return { kind: result.kind };
        const address = result.ipv4[0];
        return address === undefined ? { kind: 'unsafe' } : { kind: 'address', address };
      },
    ),
  };
};
