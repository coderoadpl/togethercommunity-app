import type { Hono } from 'hono';

import {
  API_PATHS,
  organizationWorkspaceInvoicingSourceInputSchema,
  workspaceInvoicingSourceInputSchema,
} from '#core/contract/index.js';
import { err, validation } from '#core/domain/index.js';
import {
  getWorkspaceInvoicingSource,
  organizationContext,
  restoreWorkspaceInvoicingSource,
  switchOrganizationWorkspaceInvoicingSource,
  type WorkspaceInvoicingSourceDeps,
} from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { respond } from './respond.js';

export const registerWorkspaceInvoicingSourceRoutes = (
  app: Hono<AppVars>,
  deps: WorkspaceInvoicingSourceDeps & Parameters<typeof organizationContext>[2],
): void => {
  app.post(API_PATHS.organizationWorkspaceInvoicingSourceSet, async (c) => {
    const organizationId = c.req.param('organizationId');
    const tenantId = c.req.param('tenantId');
    const octx = await organizationContext(ctxOf(c), organizationId, deps);
    if (!octx.ok) return respond(octx);
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = organizationWorkspaceInvoicingSourceInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid invoicing source change', parsed.error.flatten())));
    return respond(await switchOrganizationWorkspaceInvoicingSource(octx.value, { organizationId, tenantId, ...parsed.data }, deps));
  });
  app.get(API_PATHS.tenantInvoicingSource, async (c) => respond(await getWorkspaceInvoicingSource(ctxOf(c), deps)));
  app.post(API_PATHS.tenantInvoicingSourceSet, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = workspaceInvoicingSourceInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid invoicing source change')));
    return respond(await restoreWorkspaceInvoicingSource(ctxOf(c), parsed.data, deps));
  });
};
