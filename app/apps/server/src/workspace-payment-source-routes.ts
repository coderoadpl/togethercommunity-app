import type { Hono } from 'hono';

import {
  API_PATHS,
  organizationWorkspaceFurgonetkaSourceInputSchema,
  organizationWorkspacePaymentSourceInputSchema,
  organizationWorkspaceShippingSourceInputSchema,
  organizationWorkspaceStorageSourceInputSchema,
  storageSourceGroupSchema,
  workspaceFurgonetkaSourceInputSchema,
  workspacePaymentSourceInputSchema,
  workspaceShippingSourceInputSchema,
  workspaceStorageSourceInputSchema,
} from '#core/contract/index.js';
import { err, validation } from '#core/domain/index.js';
import {
  getWorkspacePaymentSources,
  organizationContext,
  restoreWorkspaceFurgonetkaSource,
  restoreWorkspacePaymentSource,
  restoreWorkspaceShippingSource,
  restoreWorkspaceStorageSource,
  switchOrganizationWorkspaceFurgonetkaSource,
  switchOrganizationWorkspacePaymentSource,
  switchOrganizationWorkspaceShippingSource,
  switchOrganizationWorkspaceStorageSource,
  type WorkspaceFurgonetkaSourceDeps,
  type WorkspacePaymentSourceDeps,
  type WorkspaceShippingSourceDeps,
  type WorkspaceStorageSourceDeps,
} from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { respond } from './respond.js';

const invalidStorageChange = (details: unknown) => respond(err(validation('Invalid storage source change', details)));

export const registerWorkspacePaymentSourceRoutes = (
  app: Hono<AppVars>,
  deps: WorkspacePaymentSourceDeps & WorkspaceShippingSourceDeps & WorkspaceFurgonetkaSourceDeps & WorkspaceStorageSourceDeps & Parameters<typeof organizationContext>[2],
): void => {
  app.post(API_PATHS.organizationWorkspaceSourceSet, async (c) => {
    const organizationId = c.req.param('organizationId');
    const tenantId = c.req.param('tenantId');
    const octx = await organizationContext(ctxOf(c), organizationId, deps);
    if (!octx.ok) return respond(octx);
    const body: unknown = await c.req.json().catch(() => null);
    if (storageSourceGroupSchema.safeParse(body).success) {
      const storage = organizationWorkspaceStorageSourceInputSchema.safeParse(body);
      return storage.success
        ? respond(await switchOrganizationWorkspaceStorageSource(octx.value, { organizationId, tenantId, ...storage.data }, deps))
        : invalidStorageChange(storage.error.flatten());
    }
    const furgonetka = organizationWorkspaceFurgonetkaSourceInputSchema.safeParse(body);
    if (furgonetka.success) return respond(await switchOrganizationWorkspaceFurgonetkaSource(octx.value, { organizationId, tenantId, ...furgonetka.data }, deps));
    const shipping = organizationWorkspaceShippingSourceInputSchema.safeParse(body);
    if (shipping.success) return respond(await switchOrganizationWorkspaceShippingSource(octx.value, { organizationId, tenantId, ...shipping.data }, deps));
    const parsed = organizationWorkspacePaymentSourceInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid payment source change')));
    return respond(await switchOrganizationWorkspacePaymentSource(octx.value, { organizationId, tenantId, ...parsed.data }, deps));
  });
  app.get(API_PATHS.tenantConfigSources, async (c) => respond(await getWorkspacePaymentSources(ctxOf(c), deps)));
  app.post(API_PATHS.tenantConfigSourceSet, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    if (storageSourceGroupSchema.safeParse(body).success) {
      const storage = workspaceStorageSourceInputSchema.safeParse(body);
      return storage.success
        ? respond(await restoreWorkspaceStorageSource(ctxOf(c), storage.data, deps))
        : invalidStorageChange(storage.error.flatten());
    }
    const furgonetka = workspaceFurgonetkaSourceInputSchema.safeParse(body);
    if (furgonetka.success) return respond(await restoreWorkspaceFurgonetkaSource(ctxOf(c), furgonetka.data, deps));
    const shipping = workspaceShippingSourceInputSchema.safeParse(body);
    if (shipping.success) return respond(await restoreWorkspaceShippingSource(ctxOf(c), shipping.data, deps));
    const parsed = workspacePaymentSourceInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid payment source change')));
    return respond(await restoreWorkspacePaymentSource(ctxOf(c), parsed.data, deps));
  });
};
