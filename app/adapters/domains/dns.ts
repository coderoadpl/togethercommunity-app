import { randomBytes } from 'node:crypto';
import { domainOwnershipName, normalizeDnsCustomDomain } from '#core/domain/custom-domain.js';
import { unavailable, validation } from '#core/domain/errors.js';
import { err, ok } from '#core/domain/result.js';
import type { DomainProvisioner, DomainProvisionState } from '#core/server/ports.js';
import { verifyDomainRouting } from '../crypto/domain-routing-hmac.js';
import { createDomainDnsQueries, type DomainDnsQueries } from './dns-query.js';
import { createDomainRoutingProbe, type DomainRoutingProbe } from './dns-routing-http.js';

const PUBLISH_TXT = 'Publish the TXT record shown below.';
const DNS_UNAVAILABLE = 'DNS could not be checked. Try again shortly.';
const PUBLIC_ADDRESS_REQUIRED = 'The domain does not resolve to a supported public address.';
const HTTP_NOT_VERIFIED = 'The HTTP routing check did not reach this platform. Check your DNS and redirect settings.';

interface DnsProvisionerOptions {
  target: string;
  apexAddress?: string | undefined;
  secret: string;
  dns?: DomainDnsQueries;
  http?: DomainRoutingProbe;
}

const ownershipRecord = (host: string, value: string) => ({ type: 'TXT' as const, name: domainOwnershipName(host), value });

export const createDnsDomainProvisioner = (options: DnsProvisionerOptions): DomainProvisioner => {
  const dns = options.dns ?? createDomainDnsQueries();
  const http = options.http ?? createDomainRoutingProbe();
  const observe: DomainProvisioner['verify'] = async (input, call) => {
    const normalized = normalizeDnsCustomDomain(input, null);
    if (!normalized.ok) return normalized;
    const host = normalized.value;
    const token = call?.ownershipToken;
    const signal = call?.signal;
    if (token === undefined) return err(validation('This domain is missing its ownership record. Remove and add it again.'));
    const txt = ownershipRecord(host, token);
    const proof = (ownership: boolean, pendingMessage: string | null): DomainProvisionState => ({
      records: [],
      verified: pendingMessage === null,
      misconfigured: pendingMessage !== null,
      verification: ownership ? [] : [txt],
      dnsProof: { ownership, routing: pendingMessage === null, pendingMessage },
    });
    const ownership = await dns.ownership(txt.name, token, signal);
    if (signal?.aborted) return err(unavailable(DNS_UNAVAILABLE));
    if (ownership !== 'match') return ok(proof(false, ownership === 'missing' ? PUBLISH_TXT : DNS_UNAVAILABLE));
    const nonce = randomBytes(16).toString('hex');
    const destination = await dns.routingAddress(host, signal);
    if (signal?.aborted) return err(unavailable(DNS_UNAVAILABLE));
    if (destination.kind !== 'address') return ok(proof(true, destination.kind === 'unsafe' ? PUBLIC_ADDRESS_REQUIRED : DNS_UNAVAILABLE));
    const signature = await http(destination.address, host, nonce, signal);
    if (signal?.aborted) return err(unavailable(DNS_UNAVAILABLE));
    return ok(proof(true, signature !== null && verifyDomainRouting(options.secret, host, nonce, signature) ? null : HTTP_NOT_VERIFIED));
  };
  return {
    provider: 'dns',
    add: async (input, call) => {
      const normalized = normalizeDnsCustomDomain(input, null);
      if (!normalized.ok) return normalized;
      const host = normalized.value;
      const apex = await dns.apex(host, call?.signal);
      if (apex === null || call?.signal?.aborted) {
        return err(unavailable('The authoritative DNS zone could not be found. Establish public delegation and try again.'));
      }
      if (apex && options.apexAddress === undefined) {
        return err(validation('Apex domains are not supported by this deployment. Use a subdomain such as courses.example.org.'));
      }
      const token = randomBytes(32).toString('base64url');
      const txt = ownershipRecord(host, token);
      return ok({
        ownershipToken: token,
        verified: false,
        verification: [txt],
        records: [
          { type: apex ? 'A' : 'CNAME', name: host, value: (apex ? options.apexAddress : undefined) ?? options.target, purpose: 'routing' },
          { ...txt, purpose: 'ownership' },
        ],
      });
    },
    status: observe,
    verify: observe,
    remove: async () => ok(undefined),
  };
};
