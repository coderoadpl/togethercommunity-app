import { isLocalHostname } from '#core/domain/network.js';

const normalizeHostname = (hostname: string): string => hostname.toLowerCase().replace(/\.$/, '');

export const resolveRemovedDomainRedirect = (
  location: Pick<Location, 'hostname' | 'pathname' | 'search' | 'hash'>,
  removedDomain: string,
  canonicalOrigin: string,
): string | null => {
  const removedHost = normalizeHostname(removedDomain);
  if (normalizeHostname(location.hostname) !== removedHost) return null;
  if (!/^https?:\/\/[^/\\?#@\s]+\/?$/i.test(canonicalOrigin) || !URL.canParse(canonicalOrigin)) return null;

  const target = new URL(canonicalOrigin);
  if (target.protocol === 'http:' && !isLocalHostname(target.hostname)) return null;
  if (normalizeHostname(target.hostname) === removedHost) return null;

  target.pathname = location.pathname;
  target.search = location.search;
  target.hash = location.hash;
  return target.href;
};
