import { accountCustomHostsOf, resolveTenant, type ResolveTenantDeps, type SurfaceOriginDeps } from '#core/server/index.js';

export type AccountHostDeps = ResolveTenantDeps & { surfaceOrigins: SurfaceOriginDeps };

const accountCustomHostsServing = async (host: string, deps: AccountHostDeps): Promise<string[]> => {
  const resolved = await resolveTenant(host, null, deps);
  if (!resolved.ok || resolved.value === null) return [];
  return accountCustomHostsOf(resolved.value.tenant, deps.surfaceOrigins);
};

export const createTrustedOrigins = (deps: {
  configuredOrigins: readonly string[];
  customDomainOrigins: (domains: readonly string[]) => readonly string[];
  hosts: AccountHostDeps;
}): ((request?: Request) => Promise<string[]>) => async (request) => {
  if (request === undefined) return [...new Set(deps.configuredOrigins)];
  const host = request.headers.get('host') ?? new URL(request.url).host;
  const domains = await accountCustomHostsServing(host, deps.hosts);
  return [...new Set([...deps.configuredOrigins, ...deps.customDomainOrigins(domains)])];
};
