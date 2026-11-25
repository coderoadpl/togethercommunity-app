import type { Hono } from 'hono';

import {
  API_PATHS,
  organizationWorkspacePaymentSourceInputSchema,
  workspacePaymentSourceInputSchema,
} from '#core/contract/index.js';
import { err, validation } from '#core/domain/index.js';
import {
  getWorkspacePaymentSources,
  organizationContext,
  restoreWorkspacePaymentSource,
  switchOrganizationWorkspacePaymentSource,
  type WorkspacePaymentSourceDeps,
} from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { respond } from './respond.js';

export const registerWorkspacePaymentSourceRoutes = (
  app: Hono<AppVars>,
  deps: WorkspacePaymentSourceDeps & Parameters<typeof organizationContext>[2],
): void => {
  app.post(API_PATHS.organizationWorkspaceSourceSet, async (c) => {
    const organizationId = c.req.param('organizationId');
    const tenantId = c.req.param('tenantId');
    const octx = await organizationContext(ctxOf(c), organizationId, deps);
    if (!octx.ok) return respond(octx);
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = organizationWorkspacePaymentSourceInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid payment source change')));
    return respond(await switchOrganizationWorkspacePaymentSource(octx.value, { organizationId, tenantId, ...parsed.data }, deps));
  });
  app.get(API_PATHS.tenantConfigSources, async (c) => respond(await getWorkspacePaymentSources(ctxOf(c), deps)));
  app.post(API_PATHS.tenantConfigSourceSet, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = workspacePaymentSourceInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid payment source change')));
    return respond(await restoreWorkspacePaymentSource(ctxOf(c), parsed.data, deps));
  });
};
