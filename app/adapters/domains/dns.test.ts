import { describe, expect, it, vi } from 'vitest';
import { signDomainRouting } from '../crypto/domain-routing-hmac.js';
import type { DomainDnsQueries } from './dns-query.js';
import type { DomainRoutingProbe } from './dns-routing-http.js';
import { createDnsDomainProvisioner } from './dns.js';

const secret = 'synthetic-domain-key'.repeat(2);
const host = 'shop.example.net';
const target = 'edge.example.org';
const proofName = `_together.${host}`;
const ownershipToken = 'synthetic-ownership-token';
const destination = '192.0.2.1';

const harness = (input: Partial<DomainDnsQueries> & { http?: DomainRoutingProbe; apexAddress?: string } = {}) => {
  const apex = vi.fn<DomainDnsQueries['apex']>(input.apex ?? (async () => false));
  const ownership = vi.fn<DomainDnsQueries['ownership']>(input.ownership ?? (async () => 'match'));
  const routingAddress = vi.fn<DomainDnsQueries['routingAddress']>(input.routingAddress ??
    (async () => ({ kind: 'address', address: destination })));
  const http = vi.fn<DomainRoutingProbe>(input.http ?? (async (_peer, name, nonce) => Buffer.from(signDomainRouting(secret, name, nonce))));
  return {
    provisioner: createDnsDomainProvisioner({ target, secret, dns: { apex, ownership, routingAddress }, http, apexAddress: input.apexAddress }),
    apex, ownership, routingAddress, http,
  };
};

describe('DNS domain provisioner', () => {
  it('creates fresh ownership challenges and stores both instructions without probing ownership or routing', async () => {
    const { provisioner, apex, ownership, routingAddress, http } = harness();
    const first = await provisioner.add(' HTTPS://SHOP.EXAMPLE.NET.:80/settings ');
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const token = first.value.ownershipToken ?? '';
    expect(token).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    expect(first.value).toEqual({ verified: false, ownershipToken: token,
      verification: [{ type: 'TXT', name: proofName, value: token }],
      records: [
        { type: 'CNAME', name: host, purpose: 'routing', value: target },
        { type: 'TXT', name: proofName, purpose: 'ownership', value: token },
      ],
    });
    expect(await provisioner.remove(host)).toEqual({ ok: true, value: undefined });
    const second = await provisioner.add(host);
    expect(second.ok && second.value.ownershipToken).not.toBe(token);
    expect(apex.mock.calls.map(([name]) => name)).toEqual([host, host]);
    expect(ownership).not.toHaveBeenCalled();
    expect(routingAddress).not.toHaveBeenCalled();
    expect(http).not.toHaveBeenCalled();
  });

  it('uses A only for a confirmed apex, even for a delegated multi-label zone', async () => {
    const apex = async () => true;
    const { provisioner } = harness({ apex, apexAddress: destination });
    expect(await provisioner.add(host)).toMatchObject({ ok: true, value: {
      records: [{ type: 'A', name: host, value: destination }, { type: 'TXT', name: proofName }],
    } });
    expect(await harness({ apex }).provisioner.add(host)).toMatchObject({ ok: false, error: { message: expect.stringContaining('Use a subdomain') } });
    expect(await harness({ apex: async () => null }).provisioner.add(host)).toMatchObject({
      ok: false, error: { message: expect.stringContaining('Establish public delegation') },
    });
  });

  it('reports a temporary add failure without asking for delegation when DNS is unavailable', async () => {
    const { provisioner, ownership, routingAddress, http } = harness({ apex: async () => 'unavailable' });
    expect(await provisioner.add(host)).toMatchObject({
      ok: false, error: { code: 'unavailable', message: 'DNS could not be checked. Try again shortly.' },
    });
    expect(ownership).not.toHaveBeenCalled();
    expect(routingAddress).not.toHaveBeenCalled();
    expect(http).not.toHaveBeenCalled();
  });

  it('reports a temporary add failure when the caller aborts even after an apex result', async () => {
    const controller = new AbortController();
    const { provisioner } = harness({ apex: async () => {
      controller.abort();
      return false;
    } });
    expect(await provisioner.add(host, { signal: controller.signal })).toMatchObject({
      ok: false, error: { code: 'unavailable', message: 'DNS could not be checked. Try again shortly.' },
    });
  });

  it.each([
    ['missing', 'Publish the TXT record shown below.'],
    ['unavailable', 'DNS could not be checked. Try again shortly.'],
  ] as const)('makes no routing request when the DNS ownership result is %s', async (state, pendingMessage) => {
    const { provisioner, ownership, routingAddress, http } = harness({ ownership: async () => state });
    expect(await provisioner.verify(host, { ownershipToken })).toMatchObject({
      ok: true, value: { verified: false, dnsProof: { ownership: false, routing: false, pendingMessage } },
    });
    expect(ownership).toHaveBeenCalledWith(proofName, ownershipToken, undefined);
    expect(routingAddress).not.toHaveBeenCalled();
    expect(http).not.toHaveBeenCalled();
  });

  it('keeps TXT progress without routing on unsupported addresses or DNS failure', async () => {
    for (const [kind, pendingMessage] of [
      ['unsafe', 'The domain does not resolve to a supported public address.'],
      ['unavailable', 'DNS could not be checked. Try again shortly.'],
    ] as const) {
      const { provisioner, http } = harness({ routingAddress: async () => ({ kind }) });
      expect(await provisioner.verify(host, { ownershipToken })).toMatchObject({
        ok: true, value: { verified: false, dnsProof: { ownership: true, routing: false, pendingMessage }, verification: [] },
      });
      expect(http).not.toHaveBeenCalled();
    }
  });

  it('accepts a valid signature but not a copied TXT token or a valid signature from an older observation', async () => {
    const { provisioner, http } = harness();
    expect(await provisioner.status(host, { ownershipToken })).toMatchObject({
      ok: true, value: { verified: true, dnsProof: { ownership: true, routing: true, pendingMessage: null } },
    });
    const firstNonce = http.mock.calls[0]?.[2] ?? '';
    http.mockResolvedValueOnce(Buffer.from(signDomainRouting(secret, host, firstNonce)));
    http.mockResolvedValueOnce(Buffer.from(ownershipToken));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await provisioner.verify(host, { ownershipToken })).toMatchObject({
        ok: true, value: { verified: false, dnsProof: { ownership: true, routing: false,
          pendingMessage: 'The HTTP routing check did not reach this platform. Check your DNS and redirect settings.' } },
      });
    }
    expect(firstNonce).toMatch(/^[a-f0-9]{32}$/);
    expect(new Set(http.mock.calls.map(([, , nonce]) => nonce)).size).toBe(3);
    expect(http.mock.calls.every(([peer]) => peer === destination)).toBe(true);
  });

  it('reports whether a host answers the signed challenge without asking for its ownership record', async () => {
    const { provisioner, ownership, http } = harness();
    expect(await provisioner.reaches?.(host)).toEqual({ ok: true, value: true });
    expect(http).toHaveBeenCalledWith(destination, host, expect.stringMatching(/^[a-f0-9]{32}$/), undefined);
    expect(ownership).not.toHaveBeenCalled();
  });

  it.each<{ name: string; input: Parameters<typeof harness>[0] }>([
    { name: 'no answer', input: { http: async () => null } },
    { name: 'a foreign signature', input: { http: async (_peer, name, nonce) => Buffer.from(signDomainRouting('another-key'.repeat(4), name, nonce)) } },
    { name: 'an unsafe address', input: { routingAddress: async () => ({ kind: 'unsafe' }) } },
    { name: 'no address', input: { routingAddress: async () => ({ kind: 'unavailable' }) } },
  ])('reports a host as not reached on $name', async ({ input }) => {
    expect(await harness(input).provisioner.reaches?.(host)).toEqual({ ok: true, value: false });
  });

  it('reports no reachability result when the caller aborted the request', async () => {
    const controller = new AbortController();
    const { provisioner } = harness({ http: async () => {
      controller.abort();
      return null;
    } });
    expect(await provisioner.reaches?.(host, { signal: controller.signal })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  });

  it('does not continue to routing when the caller aborted during ownership', async () => {
    const controller = new AbortController();
    const { provisioner, routingAddress } = harness({ ownership: async () => {
      controller.abort();
      return 'match';
    } });
    expect(await provisioner.verify(host, { ownershipToken, signal: controller.signal })).toMatchObject({ ok: false });
    expect(routingAddress).not.toHaveBeenCalled();
  });
});
