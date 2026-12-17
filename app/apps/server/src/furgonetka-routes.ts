import type { Context, Hono } from 'hono';
import { API_KEY_HEADER, SHOP_INTEGRATION_ROUTES } from '#core/contract/index.js';
import { FURGONETKA_PATHS as paths, furgonetkaCallbackSchema, furgonetkaOAuthStartSchema, furgonetkaSlotInputSchema } from '#core/contract/furgonetka.js';
import { err, forbidden, integrationNotConfigured, validation } from '#core/domain/index.js';
import { configureFurgonetka, createFurgonetkaMapClient, disconnectFurgonetka, finishFurgonetkaOAuth, getFurgonetkaSettings, listFurgonetkaServices, startFurgonetkaOAuth, type FurgonetkaSettingsDeps } from '#core/server/usecases/furgonetka-settings.js';
import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';
import type { ShopMachineRoute } from './shop-machine-auth.js';

const disabled = () => respond(err(integrationNotConfigured('Furgonetka is not enabled.')));
const invalidSlot = () => respond(err(validation('Select a Furgonetka slot.')));
const browserRequired = () => respond(err(forbidden('A same-origin owner browser session is required.')));
export const furgonetkaBrowserFor = (c: Context<AppVars>, csrf: boolean) => {
  const sessionId = c.get('sessionId');
  const host = new URL(c.req.url).host;
  const origin = csrf ? c.req.header('origin') : undefined;
  if (sessionId === undefined || c.req.header('cookie') === undefined || c.req.header('authorization') !== undefined || c.req.header(API_KEY_HEADER) !== undefined) return null;
  if (csrf && origin === undefined) return null;
  return { host, origin, sessionId };
};

export const registerFurgonetkaRoutes = (app: Hono<AppVars>, deps: FurgonetkaSettingsDeps | undefined): void => {
  app.get(paths.settings, async (c) => {
    return deps === undefined ? disabled() : respond(await getFurgonetkaSettings(ctxOf(c), deps));
  });
  app.post(paths.configure, async (c) => deps === undefined ? disabled() : respond(await configureFurgonetka(ctxOf(c), await readJson(c.req.raw), deps)));
  app.get(paths.services, async (c) => {
    if (deps === undefined) return disabled();
    const slot = furgonetkaSlotInputSchema.safeParse(c.req.query());
    return slot.success ? respond(await listFurgonetkaServices(ctxOf(c), slot.data.slot, deps)) : invalidSlot();
  });
  app.post(paths.start, async (c) => {
    c.set('noReferrer', true);
    if (deps === undefined) return disabled();
    const browser = furgonetkaBrowserFor(c, true);
    if (browser === null) return browserRequired();
    const body = furgonetkaOAuthStartSchema.safeParse(await readJson(c.req.raw));
    return body.success ? respond(await startFurgonetkaOAuth(ctxOf(c), browser, body.data.slot, body.data.replaceCompany === true, deps)) : invalidSlot();
  });
  app.get(paths.callback, async (c) => {
    const redirect = (status: string) => c.redirect(`/panel/integrations?furgonetka=${status}#carriers`, 303);
    if (deps === undefined) return redirect('failed');
    const browser = furgonetkaBrowserFor(c, false);
    if (browser === null || c.req.url.length > 8192) return redirect('failed');
    const query = [...new URL(c.req.url).searchParams];
    if (new Set(query.map(([key]) => key)).size !== query.length) return redirect('failed');
    const parsed = furgonetkaCallbackSchema.safeParse(Object.fromEntries(query));
    if (!parsed.success) return redirect('failed');
    const result = await finishFurgonetkaOAuth(ctxOf(c), browser, parsed.data, deps);
    return redirect(result.ok ? result.value.status : 'failed');
  });
  const ownerAction = (action: typeof disconnectFurgonetka | typeof createFurgonetkaMapClient) => async (c: Context<AppVars>) => {
    if (deps === undefined) return disabled();
    const browser = furgonetkaBrowserFor(c, true);
    if (browser === null) return browserRequired();
    const parsed = furgonetkaSlotInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return invalidSlot();
    const result = await action(ctxOf(c), browser, parsed.data.slot, deps);
    return result.ok ? respond({ ok: true, value: result.value }) : respond(result);
  };
  app.post(paths.disconnect, ownerAction(disconnectFurgonetka));
  app.post(paths.mapClient, ownerAction(createFurgonetkaMapClient));
};

export const furgonetkaMachineRoutes = (deps: FurgonetkaSettingsDeps | undefined): readonly ShopMachineRoute[] => [
  { ...SHOP_INTEGRATION_ROUTES.furgonetkaSettings, handler: async (_c, { ctx }) => deps === undefined ? disabled() : respond(await getFurgonetkaSettings(ctx, deps)) },
  {
    ...SHOP_INTEGRATION_ROUTES.furgonetkaConfigure,
    proposeMode: { kind: 'refuse', reason: 'secret' },
    resourceIdField: 'slot', resourceIdSchema: furgonetkaSlotInputSchema.shape.slot,
    handler: async (c, { ctx }) => deps === undefined ? disabled() : respond(await configureFurgonetka(ctx, await readJson(c.req.raw), deps)),
  },
  { ...SHOP_INTEGRATION_ROUTES.furgonetkaServices, handler: async (c, { ctx }) => {
    if (deps === undefined) return disabled();
    const slot = furgonetkaSlotInputSchema.safeParse(c.req.query());
    return slot.success ? respond(await listFurgonetkaServices(ctx, slot.data.slot, deps)) : invalidSlot();
  } },
];
