import { FURGONETKA_CALLBACK_PATH } from '#core/domain/furgonetka.js';
import { err, forbidden, ok, type AppError, type Result } from '#core/domain/index.js';
import { requireDirectGrant } from './authorize.js';
import type { Ctx } from './context.js';

export type FurgonetkaBrowser = { host: string; origin?: string | undefined; sessionId: string };

export const verifyFurgonetkaOwner = async (ctx: Ctx, browser: FurgonetkaBrowser, deps: { origin(tenantId: string): Promise<string> }, allowed: Result<string, AppError>) => {
  const tenant = requireDirectGrant(ctx, allowed, 'A directly granted workspace owner is required.');
  if (!tenant.ok) return tenant;
  if (ctx.identity.staffRole !== 'owner' || !ctx.identity.emailVerified || browser.sessionId === '') return err(forbidden('A verified workspace owner browser session is required.'));
  const origin = await deps.origin(tenant.value);
  if (new URL(origin).host !== browser.host || (browser.origin !== undefined && origin !== browser.origin)) return err(forbidden('Open Studio on the canonical workspace origin.'));
  return ok({ tenantId: tenant.value, origin, redirectUri: `${origin}${FURGONETKA_CALLBACK_PATH}` });
};
