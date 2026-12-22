import type { Hono } from 'hono';

import {
  API_PATHS,
  organizationWorkspaceEmailSourceInputSchema,
  workspaceEmailSourceInputSchema,
} from '#core/contract/index.js';
import { err, validation } from '#core/domain/index.js';
import {
  getWorkspaceEmailSource,
  organizationContext,
  restoreWorkspaceEmailSource,
  switchOrganizationWorkspaceEmailSource,
  type WorkspaceEmailSourceDeps,
} from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { respond } from './respond.js';

export const registerWorkspaceEmailSourceRoutes = (
  app: Hono<AppVars>,
  deps: WorkspaceEmailSourceDeps & Parameters<typeof organizationContext>[2],
): void => {
  app.post(API_PATHS.organizationWorkspaceEmailSourceSet, async (c) => {
    const organizationId = c.req.param('organizationId');
    const tenantId = c.req.param('tenantId');
    const octx = await organizationContext(ctxOf(c), organizationId, deps);
    if (!octx.ok) return respond(octx);
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = organizationWorkspaceEmailSourceInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid e-mail source change')));
    return respond(await switchOrganizationWorkspaceEmailSource(octx.value, { organizationId, tenantId, ...parsed.data }, deps));
  });
  app.get(API_PATHS.tenantEmailSource, async (c) => respond(await getWorkspaceEmailSource(ctxOf(c), deps)));
  app.post(API_PATHS.tenantEmailSourceSet, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = workspaceEmailSourceInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid e-mail source change')));
    return respond(await restoreWorkspaceEmailSource(ctxOf(c), parsed.data, deps));
  });
};
