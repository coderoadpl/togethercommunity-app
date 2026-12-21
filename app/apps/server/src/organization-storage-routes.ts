import type { Context, Hono } from 'hono';

import { API_PATHS } from '#core/contract/index.js';
import {
  configureOrganizationStorage,
  getOrganizationStorage,
  getWorkspaceStorageSource,
  organizationContext,
  probeOrganizationStorage,
  type OrganizationStorageDeps,
  type WorkspaceStorageSourceDeps,
} from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';

export const registerOrganizationStorageRoutes = (
  app: Hono<AppVars>,
  deps: OrganizationStorageDeps & WorkspaceStorageSourceDeps & Parameters<typeof organizationContext>[2],
): void => {
  const withOrganization = async (c: Context<AppVars>) => {
    const organizationId = c.req.param('organizationId') ?? '';
    return { organizationId, octx: await organizationContext(ctxOf(c), organizationId, deps) };
  };

  app.get(API_PATHS.organizationStorage, async (c) => {
    const { organizationId, octx } = await withOrganization(c);
    return respond(octx.ok ? await getOrganizationStorage(octx.value, { organizationId }, deps) : octx);
  });

  app.post(API_PATHS.organizationStorageProbe, async (c) => {
    const { organizationId, octx } = await withOrganization(c);
    if (!octx.ok) return respond(octx);
    return respond(await probeOrganizationStorage(octx.value, { organizationId, configuration: await readJson(c.req.raw) }, deps));
  });

  app.post(API_PATHS.organizationStorageConfigure, async (c) => {
    const { organizationId, octx } = await withOrganization(c);
    if (!octx.ok) return respond(octx);
    return respond(await configureOrganizationStorage(octx.value, { organizationId, configuration: await readJson(c.req.raw) }, deps));
  });

  app.get(API_PATHS.tenantStorageSource, async (c) => respond(await getWorkspaceStorageSource(ctxOf(c), deps)));
};
