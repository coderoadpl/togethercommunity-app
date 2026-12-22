import type { Clock, PublicRateLimitRepository, TenantDomainRepository, TenantRepository } from './ports.js';

const POSITIVE_TTL_MS = 60_000;
const NEGATIVE_TTL_MS = 30_000;
const LOOKUP_WINDOW_MS = 60_000;
const LOOKUP_LIMIT = 120;
const CACHE_CAPACITY = 512;

interface AdmissionConfig {
  appBaseUrl: string;
  baseDomain: string;
  singleTenantMode: boolean;
}

interface AdmissionDeps {
  clock: Clock;
  buckets: Pick<PublicRateLimitRepository, 'claim'>;
}

const remember = (cache: Map<string, number>, host: string, expiresAt: number, now: number): void => {
  for (const [name, expiry] of cache) {
    if (expiry <= now) cache.delete(name);
  }
  if (expiresAt <= now) return;
  if (cache.size >= CACHE_CAPACITY) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(host, expiresAt);
};

export const createCertificateAdmission = (
  tenantDomains: Pick<TenantDomainRepository, 'findByDomain'>,
  tenants: Pick<TenantRepository, 'findBySlug'>,
  config: AdmissionConfig,
  deps: AdmissionDeps,
): ((host: string) => Promise<boolean>) => {
  const configuredHost = new URL(config.appBaseUrl).hostname.toLowerCase();
  const baseDomain = config.baseDomain.toLowerCase();
  const positives = new Map<string, number>();
  const negatives = new Map<string, number>();
  let exhaustedUntil = Number.NEGATIVE_INFINITY;
  let pending: { host: string; answer: Promise<boolean> } | undefined;
  const now = () => Date.parse(deps.clock.nowIso());

  const lookup = async (host: string, startedAt: number): Promise<boolean> => {
    const windowStartedAt = Math.floor(startedAt / LOOKUP_WINDOW_MS) * LOOKUP_WINDOW_MS;
    const windowEnd = windowStartedAt + LOOKUP_WINDOW_MS;
    let claimed: boolean;
    try {
      claimed = await deps.buckets.claim({
        scope: 'certificate-admission',
        key: 'unknown-hosts',
        windowStartedAt: new Date(windowStartedAt).toISOString(),
        expiresAt: new Date(windowEnd).toISOString(),
        limit: LOOKUP_LIMIT,
      });
    } catch {
      exhaustedUntil = windowEnd;
      return false;
    }
    if (!claimed) {
      exhaustedUntil = windowEnd;
      return false;
    }
    const suffix = `.${baseDomain}`;
    const slug = !config.singleTenantMode && host.endsWith(suffix)
      ? host.slice(0, -suffix.length) : null;
    const admitted = slug !== null && slug.length > 0 && !slug.includes('.')
      ? await tenants.findBySlug(slug) !== null
      : (await tenantDomains.findByDomain(host))?.verified === true;
    const expiresAt = startedAt + (admitted ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS);
    const finishedAt = now();
    remember(admitted ? positives : negatives, host, expiresAt, finishedAt);
    return admitted && finishedAt < expiresAt;
  };

  return async (host) => {
    if (host === configuredHost || (!config.singleTenantMode && host === baseDomain)) return true;
    const at = now();
    const positiveExpiry = positives.get(host);
    if (positiveExpiry !== undefined && at < positiveExpiry) return true;
    positives.delete(host);
    const negativeExpiry = negatives.get(host);
    if (negativeExpiry !== undefined && at < negativeExpiry) return false;
    negatives.delete(host);
    if (pending?.host === host) return pending.answer;
    if (at < exhaustedUntil || pending !== undefined) return false;
    const answer = lookup(host, at);
    pending = { host, answer };
    try {
      return await answer;
    } finally {
      pending = undefined;
    }
  };
};
