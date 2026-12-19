import type { Context, Hono } from 'hono';
import { API_PATHS } from '#core/contract/index.js';
import {
  FURGONETKA_WEBHOOK_PREFIX,
  furgonetkaCallbackSchema,
  furgonetkaOAuthStartSchema,
  furgonetkaSlotInputSchema,
} from '#core/contract/furgonetka.js';
import { err, forbidden, integrationNotConfigured, validation } from '#core/domain/index.js';
import { organizationContext } from '#core/server/index.js';
import {
  configureOrganizationFurgonetka,
  disconnectOrganizationFurgonetka,
  finishOrganizationFurgonetkaOAuth,
  getOrganizationFurgonetkaSettings,
  listOrganizationFurgonetkaServices,
  startOrganizationFurgonetkaOAuth,
  type FurgonetkaSettingsDeps,
} from '#core/server/usecases/furgonetka-settings.js';
import {
  readOrganizationFurgonetkaWebhook,
  rotateOrganizationFurgonetkaWebhook,
  type FurgonetkaWebhookDeps,
} from '#core/server/usecases/furgonetka-webhook.js';
import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { furgonetkaBrowserFor } from './furgonetka-routes.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';

const disabled = () => respond(err(integrationNotConfigured('Organization Furgonetka is not enabled.')));
const invalidSlot = () => respond(err(validation('Select a Furgonetka slot.')));
const browserRequired = () => respond(err(forbidden('A same-origin organization owner browser session is required.')));

type OrganizationFurgonetkaRouteDeps = Parameters<typeof organizationContext>[2] & {
  furgonetka?: FurgonetkaSettingsDeps;
  furgonetkaWebhook?: FurgonetkaWebhookDeps;
};

export const registerOrganizationFurgonetkaRoutes = (
  app: Hono<AppVars>,
  deps: OrganizationFurgonetkaRouteDeps,
): void => {
  const withOrg = async (c: Context<AppVars>) => {
    const organizationId = c.req.param('organizationId') ?? '';
    const octx = await organizationContext(ctxOf(c), organizationId, deps);
    return { organizationId, octx };
  };

  app.get(API_PATHS.organizationFurgonetkaSettings, async (c) => {
    const { organizationId, octx } = await withOrg(c);
    if (!octx.ok) return respond(octx);
    return deps.furgonetka === undefined
      ? disabled()
      : respond(await getOrganizationFurgonetkaSettings(octx.value, organizationId, deps.furgonetka));
  });

  app.post(API_PATHS.organizationFurgonetkaConfigure, async (c) => {
    const { organizationId, octx } = await withOrg(c);
    if (!octx.ok) return respond(octx);
    return deps.furgonetka === undefined
      ? disabled()
      : respond(await configureOrganizationFurgonetka(octx.value, organizationId, await readJson(c.req.raw), deps.furgonetka));
  });

  app.get(API_PATHS.organizationFurgonetkaServices, async (c) => {
    const { organizationId, octx } = await withOrg(c);
    if (!octx.ok) return respond(octx);
    if (deps.furgonetka === undefined) return disabled();
    const slot = furgonetkaSlotInputSchema.safeParse(c.req.query());
    return slot.success
      ? respond(await listOrganizationFurgonetkaServices(octx.value, organizationId, slot.data.slot, deps.furgonetka))
      : invalidSlot();
  });

  app.post(API_PATHS.organizationFurgonetkaOAuthStart, async (c) => {
    c.set('noReferrer', true);
    const { organizationId, octx } = await withOrg(c);
    if (!octx.ok) return respond(octx);
    if (deps.furgonetka === undefined) return disabled();
    const browser = furgonetkaBrowserFor(c, true);
    if (browser === null) return browserRequired();
    const body = furgonetkaOAuthStartSchema.safeParse(await readJson(c.req.raw));
    return body.success
      ? respond(await startOrganizationFurgonetkaOAuth(octx.value, browser, organizationId, body.data.slot, body.data.replaceCompany === true, deps.furgonetka))
      : invalidSlot();
  });

  app.get(API_PATHS.organizationFurgonetkaOAuthCallback, async (c) => {
    const redirect = (status: string) => c.redirect(`/panel/integrations?furgonetka=${status}#carriers`, 303);
    if (deps.furgonetka === undefined) return redirect('failed');
    const { organizationId, octx } = await withOrg(c);
    if (!octx.ok) return redirect('failed');
    const browser = furgonetkaBrowserFor(c, false);
    if (browser === null || c.req.url.length > 8192) return redirect('failed');
    const query = [...new URL(c.req.url).searchParams];
    if (new Set(query.map(([key]) => key)).size !== query.length) return redirect('failed');
    const parsed = furgonetkaCallbackSchema.safeParse(Object.fromEntries(query));
    if (!parsed.success) return redirect('failed');
    const result = await finishOrganizationFurgonetkaOAuth(octx.value, browser, organizationId, parsed.data, deps.furgonetka);
    return redirect(result.ok ? result.value.status : 'failed');
  });

  app.post(API_PATHS.organizationFurgonetkaDisconnect, async (c) => {
    const { organizationId, octx } = await withOrg(c);
    if (!octx.ok) return respond(octx);
    if (deps.furgonetka === undefined) return disabled();
    const browser = furgonetkaBrowserFor(c, true);
    if (browser === null) return browserRequired();
    const parsed = furgonetkaSlotInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return invalidSlot();
    return respond(await disconnectOrganizationFurgonetka(octx.value, browser, organizationId, parsed.data.slot, deps.furgonetka));
  });

  app.on(['GET', 'POST'], API_PATHS.organizationFurgonetkaWebhook, async (c) => {
    const { organizationId, octx } = await withOrg(c);
    if (!octx.ok) return respond(octx);
    if (deps.furgonetkaWebhook === undefined) {
      return respond(err(integrationNotConfigured('Furgonetka tracking notifications are not enabled.')));
    }
    const rotate = c.req.method === 'POST';
    const browser = furgonetkaBrowserFor(c, rotate);
    if (browser === null) return browserRequired();
    const slot = furgonetkaSlotInputSchema.safeParse(rotate ? await readJson(c.req.raw) : c.req.query());
    if (!slot.success) return invalidSlot();
    const action = rotate ? rotateOrganizationFurgonetkaWebhook : readOrganizationFurgonetkaWebhook;
    return respond(await action(octx.value, browser, organizationId, slot.data.slot, FURGONETKA_WEBHOOK_PREFIX, deps.furgonetkaWebhook));
  });
};
