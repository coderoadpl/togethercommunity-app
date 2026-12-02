import { context, propagation, SpanStatusCode, trace, type Exception, type Span } from '@opentelemetry/api';
import {
  ATTR_HTTP_ROUTE,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
} from '@opentelemetry/semantic-conventions';
import { type Context, type Next } from 'hono';
import { matchedRoutes } from 'hono/route';

import type { AppError, Identity, ImpersonationPrincipal } from '#core/domain/index.js';
import type { ShopKeyAttribution } from '#core/server/index.js';
import { safeLogMessage } from '#core/server/log-safety.js';

export type ApiKeyAttribution = (ShopKeyAttribution | { match: 'switch_off' | 'mixed_credentials' }) & { tenantId?: string };

type TelemetryVars = {
  Variables: {
    identity?: Identity;
    impersonation?: ImpersonationPrincipal;
    apiKeyAttribution?: ApiKeyAttribution;
  };
};

const tracer = trace.getTracer('apps/server');

const SERVER_ERROR_STATUS = 500;

/**
 * Fold a resolved `AppError` into the active request span. Called from the
 * response path, so the wide event carries the taxonomy code even on the
 * returned-envelope failures that never throw.
 */
export const recordAppError = (error: AppError): void => {
  const span = trace.getActiveSpan();
  if (!span) return;
  span.setAttribute('app.error.code', error.code);
  span.setStatus({ code: SpanStatusCode.ERROR, message: safeLogMessage(error.message) });
};

const FALLBACK_EXCEPTION_TYPE = 'Error';

const withoutQueryParams = (text: string): string | undefined =>
  safeLogMessage(text) === text ? text : undefined;

const isExceptionCode = (value: unknown): value is string | number =>
  (typeof value === 'string' || typeof value === 'number') && Boolean(value);

/** Same priority as the tracing SDK: a non-empty code wins over the name. */
const exceptionType = (error: Error): unknown => {
  const code: unknown = 'code' in error ? error.code : undefined;
  return isExceptionCode(code) ? String(code) : error.name;
};

const traceSafeType = (error: Error): string => {
  const type = exceptionType(error);
  if (typeof type !== 'string' || type === '') return FALLBACK_EXCEPTION_TYPE;
  return withoutQueryParams(type) ?? FALLBACK_EXCEPTION_TYPE;
};

const traceSafeStack = (stack: unknown, message: string | undefined, safeMessage: string | undefined): string | undefined => {
  if (typeof stack !== 'string') return undefined;
  if (message === undefined || safeMessage === undefined || safeMessage === message) return withoutQueryParams(stack);
  return stack.includes(message) ? withoutQueryParams(stack.split(message).join(safeMessage)) : undefined;
};

const readTraceSafeException = (thrown: unknown): Exception => {
  const error = thrown instanceof Error ? thrown : new Error(String(thrown));
  const rawMessage: unknown = error.message;
  const message = typeof rawMessage === 'string' ? rawMessage : undefined;
  const safeMessage = message === undefined ? undefined : safeLogMessage(message);
  const stack = traceSafeStack(error.stack, message, safeMessage);
  return {
    name: traceSafeType(error),
    ...(safeMessage ? { message: safeMessage } : {}),
    ...(stack ? { stack } : {}),
  };
};

/** A failure while reading the thrown value must not replace the answer the error handler is building. */
const traceSafeException = (thrown: unknown): Exception => {
  try {
    return readTraceSafeException(thrown);
  } catch {
    return { name: FALLBACK_EXCEPTION_TYPE };
  }
};

/** Attach an unhandled exception to the active request span. */
export const recordException = (error: unknown): void => {
  const span = trace.getActiveSpan();
  if (!span) return;
  span.recordException(traceSafeException(error));
  span.setStatus({ code: SpanStatusCode.ERROR });
};

const annotateIdentity = (span: Span, identity: Identity): void => {
  span.setAttribute('app.user.id', identity.userId);
  span.setAttribute('app.user.email', identity.email);
  if (identity.tenantId) span.setAttribute('app.tenant.id', identity.tenantId);
  if (identity.tenantSlug) span.setAttribute('app.tenant.slug', identity.tenantSlug);
};

/** `identity` resolves to the subject under impersonation, so the operator needs its own attributes. */
const annotateImpersonation = (span: Span, impersonation: ImpersonationPrincipal): void => {
  span.setAttribute('app.impersonation.id', impersonation.id);
  span.setAttribute('app.impersonation.actor.id', impersonation.actorUserId);
  span.setAttribute('app.impersonation.actor.email', impersonation.actorEmail);
};

const annotateApiKey = (span: Span, attribution: ApiKeyAttribution): void => {
  span.setAttribute('app.api_key.match', attribution.match);
  if (attribution.tenantId !== undefined) span.setAttribute('app.tenant.id', attribution.tenantId);
  if (attribution.match !== 'matched') return;
  span.setAttribute('app.api_key.id', attribution.apiKeyId);
  span.setAttribute('app.api_key.issuer.id', attribution.issuerUserId);
};

const matchedConcreteRoutePath = (c: Context<TelemetryVars>): string | undefined => {
  const routes = matchedRoutes(c);
  for (let index = routes.length - 1; index >= 0; index -= 1) {
    const path = routes[index]?.path;
    if (path && !path.includes('*')) return path;
  }
  return undefined;
};

/**
 * The one request-scoped wide event. Opens a single span, continues an
 * incoming W3C `traceparent`, accrues infra context as the request runs and
 * emits the event exactly once in `finally`. A no-op until an OTel SDK is
 * registered in the composition root — no SDK, no spans, no network.
 */
export const telemetryMiddleware = async (c: Context<TelemetryVars>, next: Next): Promise<void> => {
  const carrier = Object.fromEntries(c.req.raw.headers);
  const parent = propagation.extract(context.active(), carrier);
  const startedAt = Date.now();
  const method = c.req.method;

  await tracer.startActiveSpan(method, {}, parent, async (span) => {
    try {
      await next();
    } finally {
      const status = c.res.status;
      const routeTemplate = matchedConcreteRoutePath(c);
      span.updateName(routeTemplate ? `${method} ${routeTemplate}` : method);
      span.setAttribute(ATTR_HTTP_REQUEST_METHOD, method);
      if (routeTemplate) span.setAttribute(ATTR_HTTP_ROUTE, routeTemplate);
      span.setAttribute(ATTR_HTTP_RESPONSE_STATUS_CODE, status);
      span.setAttribute('http.server.duration_ms', Date.now() - startedAt);
      const identity = c.get('identity');
      if (identity) annotateIdentity(span, identity);
      const impersonation = c.get('impersonation');
      if (impersonation) annotateImpersonation(span, impersonation);
      const apiKeyAttribution = c.get('apiKeyAttribution');
      if (apiKeyAttribution) annotateApiKey(span, apiKeyAttribution);
      if (status >= SERVER_ERROR_STATUS) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    }
  });
};
