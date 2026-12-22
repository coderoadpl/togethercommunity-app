import type { Hono } from 'hono';

import { API_PATHS, TENANT_HEADER } from '#core/contract/index.js';
import { err, tenantNotFound } from '#core/domain/index.js';
import { confirmAccountEmailChange, requestMyEmailChange, resolveTenant } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import type { AppDeps } from './composition.js';
import { ctxOf } from './ctx-of.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';

type AccountEmailChangeRouteDeps = Pick<AppDeps,
  | 'accountEmailChange' | 'authPort' | 'rateLimitBuckets' | 'tenants' | 'tenantDomains' | 'emailOutbox' | 'dispatchEmail'
  | 'ids' | 'clock' | 'appBaseUrl' | 'baseDomain' | 'platformHost' | 'singleTenantMode'>;

const limiterOf = (deps: AccountEmailChangeRouteDeps) => ({ buckets: deps.rateLimitBuckets, clock: deps.clock });

export const registerAccountEmailChangeRequestRoute = (app: Hono<AppVars>, deps: AccountEmailChangeRouteDeps): void => {
  app.post(API_PATHS.accountEmailChangeRequest, async (c) => respond(await requestMyEmailChange(ctxOf(c), await readJson(c.req.raw), {
    ...deps.accountEmailChange,
    accounts: deps.authPort,
    limiter: limiterOf(deps),
    tenantDomains: deps.tenantDomains,
    appBaseUrl: deps.appBaseUrl,
    baseDomain: deps.baseDomain,
    singleTenantMode: deps.singleTenantMode,
    ids: deps.ids,
    clock: deps.clock,
  })));
};

export const registerAccountEmailChangeConfirmRoute = (app: Hono<AppVars>, deps: AccountEmailChangeRouteDeps): void => {
  app.post(API_PATHS.accountEmailChangeConfirm, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respond(tenant);
    if (!tenant.value) return respond(err(tenantNotFound()));
    return respond(await confirmAccountEmailChange(await readJson(c.req.raw), { tenantId: tenant.value.tenant.id }, {
      requests: deps.accountEmailChange.requests,
      tokens: deps.accountEmailChange.tokens,
      limiter: limiterOf(deps),
      tenants: deps.tenants,
      emailOutbox: deps.emailOutbox,
      dispatchEmail: () => deps.dispatchEmail(),
      ids: deps.ids,
      clock: deps.clock,
    }));
  });
};
