import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { API_ROUTES, SHOP_ORDER_ROUTES } from '#core/contract/index.js';
import { err, forbidden, integrationNotConfigured, validation, type AppError, type Result } from '#core/domain/index.js';
import type { Ctx } from '#core/server/context.js';
import { quoteFurgonetkaShipment } from '#core/server/usecases/furgonetka-fulfilment.js';
import { acceptFurgonetkaRegulations, buyFurgonetkaShipment, discardFurgonetkaShipment, getFurgonetkaSendingCode, getFurgonetkaShipment, readFurgonetkaLabel, refreshFurgonetkaShipment, type FurgonetkaPurchaseDeps } from '#core/server/usecases/furgonetka-purchase.js';
import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { furgonetkaBrowserFor } from './furgonetka-routes.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';
import type { ShopMachineRoute } from './shop-machine-auth.js';
import { shipmentLabelResponse } from './shipx-routes.js';

const disabled = () => respond(err(integrationNotConfigured('Furgonetka fulfilment is not enabled.')));
const invalid = () => respond(err(validation('Invalid Furgonetka shipment request')));
const input = async (c: Context<AppVars>) => {
  const orderId = c.req.param('orderId') ?? '';
  if (c.req.raw.body === null) return { orderId };
  const parsed = z.record(z.unknown()).safeParse(await readJson(c.req.raw));
  return parsed.success ? { ...parsed.data, orderId } : null;
};
const action = <T>(deps: FurgonetkaPurchaseDeps | undefined,
  run: (ctx: Ctx, input: unknown, deps: FurgonetkaPurchaseDeps) => Promise<Result<T, AppError>>) => async (c: Context<AppVars>, ctx: Ctx) => {
  if (deps === undefined) return disabled();
  const body = await input(c);
  return body === null ? invalid() : respond(await run(ctx, body, deps));
};
const label = (deps: FurgonetkaPurchaseDeps | undefined) => async (c: Context<AppVars>, ctx: Ctx) => {
  if (deps === undefined) return disabled();
  const body = await input(c);
  if (body === null) return invalid();
  const file = await readFurgonetkaLabel(ctx, body, deps);
  if (!file.ok) return respond(file);
  return file.value === null ? new Response(null, { status: 204, headers: { 'cache-control': 'private, no-store' } }) : shipmentLabelResponse(file.value);
};

export const registerFurgonetkaOrderRoutes = (app: Hono<AppVars>, deps: FurgonetkaPurchaseDeps | undefined): void => {
  const routes = API_ROUTES;
  const session = (handle: (c: Context<AppVars>, ctx: Ctx) => Promise<Response>) => (c: Context<AppVars>) => handle(c, ctxOf(c));
  app.get(routes.furgonetkaShipment.path, session(action(deps, getFurgonetkaShipment)));
  app.post(routes.furgonetkaQuote.path, session(action(deps, quoteFurgonetkaShipment)));
  app.post(routes.furgonetkaBuy.path, session(action(deps, buyFurgonetkaShipment)));
  app.post(routes.furgonetkaRefresh.path, session(action(deps, refreshFurgonetkaShipment)));
  app.post(routes.furgonetkaDiscard.path, session(action(deps, discardFurgonetkaShipment)));
  app.post(routes.furgonetkaLabel.path, session(label(deps)));
  app.post(routes.furgonetkaSendingCode.path, async (c) => {
    if (furgonetkaBrowserFor(c, true) === null) return respond(err(forbidden('A same-origin Studio browser session is required.')));
    c.header('cache-control', 'private, no-store');
    return action(deps, getFurgonetkaSendingCode)(c, ctxOf(c));
  });
  app.post(routes.furgonetkaConsent.path, async (c) => {
    if (deps === undefined) return disabled();
    const browser = furgonetkaBrowserFor(c, true);
    if (browser === null) return respond(err(forbidden('A same-origin owner browser session is required.')));
    const body = await input(c);
    return body === null ? invalid() : respond(await acceptFurgonetkaRegulations(ctxOf(c), body, browser, deps));
  });
};

export const furgonetkaOrderMachineRoutes = (deps: FurgonetkaPurchaseDeps | undefined): readonly ShopMachineRoute[] => {
  const routes = SHOP_ORDER_ROUTES;
  const machine = (handle: (c: Context<AppVars>, ctx: Ctx) => Promise<Response>): ShopMachineRoute['handler'] => (c, { ctx }) => handle(c, ctx);
  const sideEffect = { kind: 'refuse', reason: 'side-effect' } as const;
  return [
    { ...routes.furgonetkaShipment, handler: machine(action(deps, getFurgonetkaShipment)) },
    { ...routes.furgonetkaQuote, proposeMode: sideEffect, handler: machine(action(deps, quoteFurgonetkaShipment)) },
    { ...routes.furgonetkaBuy, proposeMode: sideEffect, handler: machine(action(deps, buyFurgonetkaShipment)) },
    { ...routes.furgonetkaRefresh, proposeMode: sideEffect, handler: machine(action(deps, refreshFurgonetkaShipment)) },
    { ...routes.furgonetkaDiscard, proposeMode: sideEffect, handler: machine(action(deps, discardFurgonetkaShipment)) },
    { ...routes.furgonetkaLabel, proposeMode: sideEffect, handler: machine(label(deps)) },
  ];
};
