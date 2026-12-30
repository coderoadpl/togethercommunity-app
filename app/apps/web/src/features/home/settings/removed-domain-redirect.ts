import { isLocalHostname } from '#core/domain/network.js';
import { parsedUrl } from '#core/domain/web-address.js';

const normalizeHostname = (hostname: string): string => hostname.toLowerCase().replace(/\.$/, '');

export const isOnDomain = (location: Pick<Location, 'hostname'>, domain: string): boolean =>
  normalizeHostname(location.hostname) === normalizeHostname(domain);

export const resolveRemovedDomainRedirect = (
  location: Pick<Location, 'hostname' | 'pathname' | 'search' | 'hash'>,
  removedDomain: string,
  canonicalOrigin: string,
): string | null => {
  if (!isOnDomain(location, removedDomain)) return null;
  if (!/^https?:\/\/[^/\\?#@\s]+\/?$/i.test(canonicalOrigin)) return null;

  const target = parsedUrl(canonicalOrigin);
  if (target === null) return null;
  if (target.protocol === 'http:' && !isLocalHostname(target.hostname)) return null;
  if (isOnDomain(target, removedDomain)) return null;

  target.pathname = location.pathname;
  target.search = location.search;
  target.hash = location.hash;
  return target.href;
};
