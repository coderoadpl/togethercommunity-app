import { canonicalPublicDnsHost } from './custom-domain.js';

export const DOMAIN_ROUTING_CHECK_PATH = '/.well-known/together-domain-check';
export const DOMAIN_ROUTING_MIN_SECRET_BYTES = 32;

export const domainRoutingNonce = (query: string): string | null =>
  query.length === 38 && /^nonce=[0-9a-f]{32}$/.test(query) ? query.slice(6) : null;

export const domainRoutingHost = (authority: string): string | null => {
  if (authority.length > 260) return null;
  const colon = authority.indexOf(':');
  if (colon === -1) return canonicalPublicDnsHost(authority);
  const port = authority.slice(colon + 1);
  if (port === '' || /\D/.test(port)) return null;
  const portNumber = Number(port);
  if (portNumber < 1 || portNumber > 65535) return null;
  return canonicalPublicDnsHost(authority.slice(0, colon));
};
