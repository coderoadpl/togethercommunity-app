import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { API_KEY_HEADER, SHIPX_ROUTES } from '#core/contract/index.js';
import { shipxEnvironmentSchema } from '#core/domain/index.js';
import { readShipxWebhook, receiveShipxWebhook, rotateShipxWebhook, type ShipxWebhookDeps } from '#core/server/usecases/shipx.js';
import type { FurgonetkaBrowser } from '#core/server/furgonetka-browser.js';
import type { AppVars } from './app-vars.js';
import { trustedClientIp } from './auth-network.js';
import { SHIPX_WEBHOOK_BODY_LIMIT } from './body-limits.js';
import { ctxOf } from './ctx-of.js';
import { readJson, requireJsonContentType } from './read-json.js';
import { respond } from './respond.js';

const browserSessionFor = (c: Context<AppVars>): FurgonetkaBrowser | null => {
  const sessionId = c.get('sessionId');
  const origin = c.req.header('origin');
  if (sessionId === undefined
    || c.req.header('cookie') === undefined
    || c.req.header('authorization') !== undefined
    || c.req.header(API_KEY_HEADER) !== undefined
    || (c.req.method === 'POST' && origin === undefined)) return null;
  return { host: new URL(c.req.url).host, origin, sessionId };
};

const readBody = async (request: Request): Promise<string> => {
  requireJsonContentType(request);
  const reader = request.body?.getReader();
  if (reader === undefined) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.length;
    if (size > SHIPX_WEBHOOK_BODY_LIMIT) {
      await reader.cancel();
      throw new HTTPException(413);
    }
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new HTTPException(400);
  }
};

export const registerShipxWebhookReceiver = (app: Hono<AppVars>, deps: ShipxWebhookDeps | undefined, proxyHeader: string | null): void => {
  app.get(SHIPX_ROUTES.shipxWebhookProbe.path, async (c) => {
    c.header('Cache-Control', 'no-store');
    if (deps === undefined) return c.body(null, 404);
    const result = await receiveShipxWebhook(c.req.param('capability'), trustedClientIp(c, proxyHeader) ?? 'unattributed', { probe: true }, deps);
    if (!result.ok) return respond(result);
    return c.body(null, result.value ? 200 : 404);
  });
  app.post(SHIPX_ROUTES.shipxWebhookReceiver.path, async (c) => {
    if (deps === undefined) return c.body(null, 404);
    const timestamp = c.req.header('x-inpost-timestamp');
    const signature = c.req.header('x-inpost-signature');
    const result = await receiveShipxWebhook(c.req.param('capability'), trustedClientIp(c, proxyHeader) ?? 'unattributed', {
      body: await readBody(c.req.raw),
      ...(timestamp === undefined ? {} : { timestamp }),
      ...(signature === undefined ? {} : { signature }),
    }, deps);
    if (!result.ok) return respond(result);
    return result.value ? c.json({ status: 'OK' }) : c.body(null, 404);
  });
};

export const registerShipxWebhookSettings = (app: Hono<AppVars>, deps: ShipxWebhookDeps | undefined): void => {
  app.on(['GET', 'POST'], SHIPX_ROUTES.shipxWebhook.path, async (c) => {
    if (deps === undefined) return c.body(null, 404);
    c.header('Cache-Control', 'no-store');
    const browser = browserSessionFor(c);
    if (browser === null) return c.body(null, 403);
    const input: unknown = c.req.method === 'POST'
      ? await readJson(c.req.raw)
      : { environment: c.req.query('environment') };
    const parsed = z.object({ environment: shipxEnvironmentSchema }).strict().safeParse(input);
    if (!parsed.success) return c.body(null, 400);
    const result = c.req.method === 'POST'
      ? await rotateShipxWebhook(ctxOf(c), browser, parsed.data.environment, deps)
      : await readShipxWebhook(ctxOf(c), browser, parsed.data.environment, deps);
    return respond(result);
  });
};
