import { Hono } from 'hono';
import { z } from 'zod';

import type { CertificateAdmissionDirectory, Clock, PublicRateLimitRepository, TenantDomainRepository, TenantRepository } from '#core/server/index.js';
import { createCertificateAdmission } from '#core/server/certificate-admission.js';

const domainSchema = z.string().trim().min(1).max(253).regex(/^[a-z0-9.-]+$/);

export interface CaddyDomainCheckConfig {
  appBaseUrl: string;
  baseDomain: string;
  singleTenantMode: boolean;
}

export const buildCaddyDomainCheckApp = (
  tenantDomains: Pick<TenantDomainRepository, 'findByDomain'>,
  tenants: Pick<TenantRepository, 'findBySlug'>,
  config: CaddyDomainCheckConfig,
  deps: {
    clock: Clock;
    buckets: Pick<PublicRateLimitRepository, 'claim'>;
    directory: CertificateAdmissionDirectory;
    logger: { error(message: string): void };
  },
) => {
  const app = new Hono();
  const admits = createCertificateAdmission(tenantDomains, tenants, config, deps);

  app.get('/internal/domain-check', async (context) => {
    const parsed = domainSchema.safeParse(context.req.query('domain')?.toLowerCase());
    if (!parsed.success) return context.body(null, 400);
    return context.body(null, await admits(parsed.data) ? 204 : 404);
  });

  return app;
};
