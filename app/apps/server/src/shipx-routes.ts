import type { Hono } from 'hono';
import { z } from 'zod';
import { API_PATHS } from '#core/contract/index.js';
import { err, internal, validation } from '#core/domain/index.js';
import {
  configureShipx,
  createInpostShipment,
  discardInpostShipmentAttempt,
  getInpostShipment,
  getShipxSettings,
  inpostShipmentLabel,
  refreshInpostShipment,
  getShipmentTrackingHistory,
  type InpostLabelFile,
  type ProductBatchReader,
  type ShipOrderDeps,
} from '#core/server/index.js';
import type { AppDeps } from './composition.js';
import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';

const bodySchema = z.object({}).passthrough();

const attachmentName = (filename: string): string => filename.replace(/[^A-Za-z0-9._-]/g, '_');

type ShipxRouteDeps = Omit<ShipOrderDeps, 'fulfilment' | 'orderDetails'>
  & Pick<AppDeps, 'orderFulfilment' | 'orderDetails' | 'tenantSecrets' | 'secretCrypto' | 'shipxIntegration'>
  & { products: ProductBatchReader };

export const shipxOrderDeps = (deps: ShipxRouteDeps) => {
  if (deps.shipxIntegration === undefined || deps.orderDetails === undefined) return null;
  return {
    orderDetails: deps.orderDetails,
    products: deps.products,
    shipxShipments: deps.shipxIntegration.shipxShipments,
    shipxConfig: deps.shipxIntegration.shipxConfig,
    secretCrypto: deps.secretCrypto,
    shipx: deps.shipxIntegration.shipx,
    clock: deps.clock,
    tracking: deps.shipxIntegration.tracking,
    dispatchCarrier: deps.shipxIntegration.dispatchCarrier,
  };
};

export const shipmentLabelResponse = (file: Omit<InpostLabelFile, 'contentType'> & { contentType: string }): Response =>
  new Response(Uint8Array.from(file.bytes).buffer, {
    headers: {
      'content-type': file.contentType,
      'content-disposition': `attachment; filename="${attachmentName(file.filename)}"`,
      'content-length': String(file.bytes.byteLength),
      'cache-control': 'private, no-store',
    },
  });

export const registerShipxRoutes = (app: Hono<AppVars>, deps: ShipxRouteDeps): void => {
  const orderDeps = () => shipxOrderDeps(deps);
  const unavailable = () => respond(err(internal('InPost ShipX is unavailable')));

  app.get(API_PATHS.shipxSettings, async (c) => {
    if (deps.shipxIntegration === undefined) return unavailable();
    return respond(await getShipxSettings(ctxOf(c), deps.shipxIntegration));
  });
  app.post(API_PATHS.shipxConfigure, async (c) => {
    if (deps.shipxIntegration === undefined) return unavailable();
    const body = bodySchema.safeParse(await readJson(c.req.raw));
    return respond(await configureShipx(ctxOf(c), body.success ? body.data : {}, {
      shipxSettings: deps.shipxIntegration.shipxSettings,
      shipxConfig: deps.shipxIntegration.shipxConfig,
      secretCrypto: deps.secretCrypto,
      ids: deps.ids,
      clock: deps.clock,
    }));
  });
  app.get(API_PATHS.shipxShipment, async (c) => {
    const shipxDeps = orderDeps();
    if (shipxDeps === null) return unavailable();
    return respond(await getInpostShipment(ctxOf(c), { orderId: c.req.param('orderId') ?? '' }, shipxDeps));
  });
  app.get(API_PATHS.shipmentTrackingHistory, async (c) => {
    if (deps.orderDetails === undefined || deps.shipxIntegration === undefined) return unavailable();
    return respond(await getShipmentTrackingHistory(ctxOf(c), { orderId: c.req.param('orderId') ?? '' }, {
      orderDetails: deps.orderDetails,
      tracking: deps.shipxIntegration.tracking,
    }));
  });
  app.post(API_PATHS.shipxRefresh, async (c) => {
    const shipxDeps = orderDeps();
    if (shipxDeps === null) return unavailable();
    return respond(await refreshInpostShipment(ctxOf(c), { orderId: c.req.param('orderId') ?? '' }, shipxDeps));
  });
  app.post(API_PATHS.shipxCreate, async (c) => {
    const shipxDeps = orderDeps();
    if (shipxDeps === null || deps.orderFulfilment === undefined || deps.shipxIntegration === undefined) return unavailable();
    const body = bodySchema.safeParse(c.req.raw.body === null ? {} : await readJson(c.req.raw));
    if (!body.success) return respond(err(validation('Invalid InPost shipment request', body.error.flatten())));
    return respond(await createInpostShipment(ctxOf(c), { ...body.data, orderId: c.req.param('orderId') ?? '' }, {
      ...shipxDeps,
      ids: deps.ids,
      wait: deps.shipxIntegration.wait,
      ship: { ...deps, fulfilment: deps.orderFulfilment, orderDetails: shipxDeps.orderDetails },
    }));
  });
  app.post(API_PATHS.shipxDiscard, async (c) => {
    const shipxDeps = orderDeps();
    if (shipxDeps === null) return unavailable();
    return respond(await discardInpostShipmentAttempt(ctxOf(c), { orderId: c.req.param('orderId') ?? '' }, shipxDeps));
  });
  app.post(API_PATHS.shipxLabel, async (c) => {
    const shipxDeps = orderDeps();
    if (shipxDeps === null) return unavailable();
    const result = await inpostShipmentLabel(ctxOf(c), { orderId: c.req.param('orderId') ?? '' }, shipxDeps);
    return result.ok ? shipmentLabelResponse(result.value) : respond(result);
  });
};
