import type { Hono } from 'hono';

import { API_PATHS, TENANT_HEADER, checkoutInlineRetireRequestSchema } from '#core/contract/index.js';
import { err, tenantNotFound, validation, type AppError, type Result } from '#core/domain/index.js';
import { resolveTenant, retireCheckoutInlineAttempt } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import type { AppDeps } from './composition.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';

const respondRetire = <T>(result: Result<T, AppError>): Response =>
  respond(result, { cacheControl: 'no-store', headers: { vary: `Host, ${TENANT_HEADER}` } });

export const registerCheckoutInlineRetireRoute = (app: Hono<AppVars>, deps: AppDeps): void => {
  app.post(API_PATHS.checkoutInlineRetire, async (c) => {
    if (deps.stripeElementsEnabled !== true) return respondRetire(err(validation('Inline checkout is not enabled')));
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondRetire(tenant);
    if (!tenant.value) return respondRetire(err(tenantNotFound()));
    const parsed = checkoutInlineRetireRequestSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respondRetire(err(validation('Invalid inline checkout attempt', parsed.error.flatten())));
    return respondRetire(await retireCheckoutInlineAttempt(tenant.value.tenant.id, parsed.data, deps));
  });
};
