import type { Hono } from 'hono';

import { API_PATHS } from '#core/contract/index.js';
import { registerPushDevice, removePushDevice } from '#core/server/index.js';

import type { AppDeps } from './composition.js';
import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';

export const registerPushDeviceRoutes = (app: Hono<AppVars>, deps: Pick<AppDeps, 'pushDevices' | 'pushSender' | 'clock'>): void => {
  app.post(API_PATHS.registerPushDevice, async (c) => respond(await registerPushDevice(ctxOf(c), await readJson(c.req.raw), deps)));
  app.post(API_PATHS.removePushDevice, async (c) => respond(await removePushDevice(ctxOf(c), await readJson(c.req.raw), deps)));
};
