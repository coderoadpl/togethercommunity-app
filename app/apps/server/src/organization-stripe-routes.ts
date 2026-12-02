import type { Hono } from 'hono';

import { API_PATHS, organizationStripeConfigureInputSchema } from '#core/contract/index.js';
import { err, stripeModeSchema, validation } from '#core/domain/index.js';
import {
  configureOrganizationStripe, getOrganizationStripeStatus, removeOrganizationStripeMode,
  organizationContext, type OrganizationStripeDeps,
} from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { respond } from './respond.js';

export const registerOrganizationStripeRoutes = (
  app: Hono<AppVars>, deps: OrganizationStripeDeps & Parameters<typeof organizationContext>[2],
): void => {
  app.post(API_PATHS.organizationStripeConfigure, async (c) => {
    const organizationId = c.req.param('organizationId');
    const octx = await organizationContext(ctxOf(c), organizationId, deps);
    if (!octx.ok) return respond(octx);
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = organizationStripeConfigureInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid organization Stripe configuration')));
    return respond(await configureOrganizationStripe(octx.value, { organizationId, ...parsed.data }, deps));
  });
  app.get(API_PATHS.organizationStripeStatus, async (c) => {
    const organizationId = c.req.param('organizationId');
    const octx = await organizationContext(ctxOf(c), organizationId, deps);
    return respond(octx.ok ? await getOrganizationStripeStatus(octx.value, { organizationId }, deps) : octx);
  });
  app.delete(API_PATHS.organizationStripeRemove, async (c) => {
    const organizationId = c.req.param('organizationId');
    const octx = await organizationContext(ctxOf(c), organizationId, deps);
    if (!octx.ok) return respond(octx);
    const mode = stripeModeSchema.safeParse(c.req.param('mode'));
    if (!mode.success) return respond(err(validation('Invalid organization Stripe mode')));
    return respond(await removeOrganizationStripeMode(octx.value, { organizationId, mode: mode.data }, deps));
  });
};
