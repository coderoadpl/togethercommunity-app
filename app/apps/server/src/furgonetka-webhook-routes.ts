import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { FURGONETKA_PATHS, FURGONETKA_WEBHOOK_PREFIX, furgonetkaSlotInputSchema } from '#core/contract/furgonetka.js';
import { err, forbidden, integrationNotConfigured, validation } from '#core/domain/index.js';
import { readFurgonetkaWebhook, receiveFurgonetkaWebhook, rotateFurgonetkaWebhook, type FurgonetkaWebhookDeps } from '#core/server/usecases/furgonetka-webhook.js';
import type { AppVars } from './app-vars.js';
import { trustedClientIp } from './auth-network.js';
import { FURGONETKA_WEBHOOK_BODY_LIMIT } from './body-limits.js';
import { ctxOf } from './ctx-of.js';
import { furgonetkaBrowserFor } from './furgonetka-routes.js';
import { readJson, requireJsonContentType } from './read-json.js';
import { respond } from './respond.js';

const readNotification = async (request: Request): Promise<unknown> => {
  requireJsonContentType(request);
  const reader = request.body?.getReader();
  if (reader === undefined) return null;
  const bytes = new Uint8Array(FURGONETKA_WEBHOOK_BODY_LIMIT);
  let size = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (size + chunk.value.length > bytes.length) {
      await reader.cancel();
      throw new HTTPException(413);
    }
    bytes.set(chunk.value, size);
    size += chunk.value.length;
  }
  try {
    const decoded: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
    return decoded;
  } catch {
    return null;
  }
};

export const registerFurgonetkaWebhookReceiver = (app: Hono<AppVars>, deps: FurgonetkaWebhookDeps | undefined, proxyHeader: string | null) => {
  app.post(FURGONETKA_PATHS.webhookReceiver, async (c) => {
    if (deps === undefined) return c.body(null, 404);
    const result = await receiveFurgonetkaWebhook(c.req.param('capability'), trustedClientIp(c, proxyHeader) ?? 'unattributed', () => readNotification(c.req.raw), deps);
    if (!result.ok) return respond(result);
    return result.value ? c.json({ status: 'OK' }) : c.body(null, 404);
  });
};

export const registerFurgonetkaWebhookSettings = (app: Hono<AppVars>, deps: FurgonetkaWebhookDeps | undefined) => {
  app.on(['GET', 'POST'], FURGONETKA_PATHS.webhook, async (c) => {
    if (deps === undefined) return respond(err(integrationNotConfigured('Furgonetka tracking notifications are not enabled.')));
    const rotate = c.req.method === 'POST';
    const browser = furgonetkaBrowserFor(c, rotate);
    if (browser === null) return respond(err(forbidden('A same-origin owner browser session is required.')));
    const slot = furgonetkaSlotInputSchema.safeParse(rotate ? await readJson(c.req.raw) : c.req.query());
    if (!slot.success) return respond(err(validation('Select a Furgonetka slot.')));
    const action = rotate ? rotateFurgonetkaWebhook : readFurgonetkaWebhook;
    return respond(await action(ctxOf(c), browser, slot.data.slot, FURGONETKA_WEBHOOK_PREFIX, deps));
  });
};
