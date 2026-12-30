import type { Context, Hono } from 'hono';

import { PLATFORM_SIGN_IN_CLIENT_ROUTES, signInClientIdSchema } from '#core/contract/index.js';
import { platformSignInClientAttestHostBodySchema, platformSignInClientDecisionBodySchema } from '#core/contract/sign-in-client-activation.js';
import { err, ok, validation } from '#core/domain/index.js';
import {
  approvePlatformSignInClient,
  attestPlatformSignInClientHost,
  listPendingPlatformSignInClients,
  rejectPlatformSignInClient,
} from '#core/server/index.js';
import type { SessionAuthenticationReader } from '#core/server/session-authentication.js';

import type { AppVars } from './app-vars.js';
import type { AppDeps } from './composition.js';
import { ctxOf } from './ctx-of.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';

const invalidRequest = () => respond(err(validation('Invalid sign-in client request')));

const readAuthentication = (c: Context<AppVars>, reader: SessionAuthenticationReader) => async () => {
  const sessionId = c.get('sessionId');
  return sessionId === undefined ? null : reader.read(c.req.raw.headers, sessionId);
};

export const registerPlatformSignInClientRoutes = (
  app: Hono<AppVars>, { signInClientActivation, sessionAuthentication }: Pick<AppDeps, 'signInClientActivation' | 'sessionAuthentication'>,
): void => {
  const auth = (c: Context<AppVars>) => readAuthentication(c, sessionAuthentication);
  app.get(PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientsPending.path, async (c) =>
    respond(await listPendingPlatformSignInClients(ctxOf(c), auth(c), signInClientActivation)));

  app.post(PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientAttestHost.path, async (c) => {
    const id = signInClientIdSchema.safeParse(c.req.param('id'));
    const body = platformSignInClientAttestHostBodySchema.safeParse(await readJson(c.req.raw));
    if (!id.success || !body.success) return invalidRequest();
    const result = await attestPlatformSignInClientHost(ctxOf(c), { id: id.data, ...body.data }, auth(c), signInClientActivation);
    return respond(result.ok ? ok({ client: result.value }) : result);
  });

  const decision = (useCase: typeof approvePlatformSignInClient) => async (c: Context<AppVars>) => {
    const id = signInClientIdSchema.safeParse(c.req.param('id'));
    const body = platformSignInClientDecisionBodySchema.safeParse(c.req.raw.body === null ? {} : await readJson(c.req.raw));
    if (!id.success || !body.success) return invalidRequest();
    const result = await useCase(ctxOf(c), { id: id.data }, auth(c), signInClientActivation);
    return respond(result.ok ? ok({ client: result.value }) : result);
  };
  app.post(PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientApprove.path, decision(approvePlatformSignInClient));
  app.post(PLATFORM_SIGN_IN_CLIENT_ROUTES.platformSignInClientReject.path, decision(rejectPlatformSignInClient));
};
