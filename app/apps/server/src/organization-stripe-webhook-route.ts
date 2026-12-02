import type { Hono } from 'hono';

import { API_PATHS } from '#core/contract/index.js';
import { routeOrganizationStripeWebhook, type OrganizationStripeWebhookDeps } from '#core/server/usecases/organization-stripe-webhook.js';

import type { AppVars } from './app-vars.js';
import { respond } from './respond.js';

export const registerOrganizationStripeWebhookRoute = (app: Hono<AppVars>, deps: OrganizationStripeWebhookDeps): void => {
  app.post(API_PATHS.organizationStripeWebhook, async (c) => respond(await routeOrganizationStripeWebhook({
    organizationId: c.req.param('organizationId'),
    mode: c.req.query('mode') === 'test' ? 'test' : 'live',
    payloadRaw: await c.req.text(),
    signatureHeader: c.req.header('stripe-signature') ?? '',
  }, deps).catch(() => { throw new Error('Organization webhook processing failed'); })));
};
