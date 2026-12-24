import { randomBytes } from 'node:crypto';
import { domainOwnershipName, normalizeDnsCustomDomain } from '#core/domain/custom-domain.js';
import { DNS_DOMAIN_REASONS } from '#core/domain/dns-domain-reasons.js';
import { unavailable, validation, type AppError } from '#core/domain/errors.js';
import { err, ok, type Result } from '#core/domain/result.js';
import type { DomainProvisioner, DomainProvisionState } from '#core/server/ports.js';
import { verifyDomainRouting } from '../crypto/domain-routing-hmac.js';
import { createDomainDnsQueries, type DomainDnsQueries } from './dns-query.js';
import { createDomainRoutingProbe, type DomainRoutingProbe } from './dns-routing-http.js';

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
  const routingFailure = async (host: string, signal: AbortSignal | undefined): Promise<Result<string | null, AppError>> => {
    const nonce = randomBytes(16).toString('hex');
    const destination = await dns.routingAddress(host, signal);
    if (signal?.aborted) return err(unavailable(DNS_DOMAIN_REASONS.unavailable));
    if (destination.kind !== 'address') return ok(destination.kind === 'unsafe' ? DNS_DOMAIN_REASONS.publicAddressRequired : DNS_DOMAIN_REASONS.unavailable);
    const signature = await http(destination.address, host, nonce, signal);
    if (signal?.aborted) return err(unavailable(DNS_DOMAIN_REASONS.unavailable));
    return ok(signature !== null && verifyDomainRouting(options.secret, host, nonce, signature) ? null : DNS_DOMAIN_REASONS.httpNotVerified);
  };
  const observe: DomainProvisioner['verify'] = async (input, call) => {
    const normalized = normalizeDnsCustomDomain(input, null);
    if (!normalized.ok) return normalized;
    const host = normalized.value;
    const token = call?.ownershipToken;
    const signal = call?.signal;
    if (token === undefined) return err(validation(DNS_DOMAIN_REASONS.missingOwnershipRecord));
    const txt = ownershipRecord(host, token);
    const proof = (ownership: boolean, pendingMessage: string | null): DomainProvisionState => ({
      records: [],
      verified: pendingMessage === null,
      misconfigured: pendingMessage !== null,
      verification: ownership ? [] : [txt],
      dnsProof: { ownership, routing: pendingMessage === null, pendingMessage },
    });
    const ownership = await dns.ownership(txt.name, token, signal);
    if (signal?.aborted) return err(unavailable(DNS_DOMAIN_REASONS.unavailable));
    if (ownership !== 'match') return ok(proof(false, ownership === 'missing' ? DNS_DOMAIN_REASONS.publishTxt : DNS_DOMAIN_REASONS.unavailable));
    const failure = await routingFailure(host, signal);
    return failure.ok ? ok(proof(true, failure.value)) : failure;
  };
  return {
    provider: 'dns',
    add: async (input, call) => {
      const normalized = normalizeDnsCustomDomain(input, null);
      if (!normalized.ok) return normalized;
      const host = normalized.value;
      const apex = await dns.apex(host, call?.signal);
      if (apex === 'unavailable' || call?.signal?.aborted) {
        return err(unavailable(DNS_DOMAIN_REASONS.unavailable));
      }
      if (apex === null) return err(unavailable(DNS_DOMAIN_REASONS.delegationRequired));
      if (apex && options.apexAddress === undefined) {
        return err(validation(DNS_DOMAIN_REASONS.apexUnsupported));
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
    reaches: async (input, call) => {
      const normalized = normalizeDnsCustomDomain(input, null);
      if (!normalized.ok) return normalized;
      const failure = await routingFailure(normalized.value, call?.signal);
      return failure.ok ? ok(failure.value === null) : failure;
    },
  };
};
