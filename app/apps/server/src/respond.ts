import { HTTP_STATUS_BY_ERROR_CODE, toEnvelope } from '#core/contract/index.js';
import { internal, type AppError, type Result } from '#core/domain/index.js';
import { safeLogMessage } from '#core/server/log-safety.js';

import { recordAppError } from './telemetry.js';

type ResponseOptions = {
  cacheControl?: string;
  headers?: HeadersInit;
  successStatus?: number;
};

export const PUBLIC_REVALIDATED_CACHE_CONTROL = 'public, no-cache';

export const respond = <T>(
  result: Result<T, AppError>,
  options: ResponseOptions = {},
): Response => {
  const envelope = toEnvelope(result);
  if (!envelope.ok) recordAppError(envelope.error);
  const headers = new Headers(options.headers);
  headers.set('content-type', 'application/json');
  headers.set('cache-control', envelope.ok ? options.cacheControl ?? 'no-store' : 'no-store');
  return new Response(JSON.stringify(envelope), {
    status: envelope.ok
      ? options.successStatus ?? 200
      : HTTP_STATUS_BY_ERROR_CODE[envelope.error.code],
    headers,
  });
};

export const plainInternalError = (error: AppError, logger: { error(message: string): void }, context: string): AppError => {
  if (error.code !== 'internal') return error;
  logger.error(`${context} error=internal:${safeLogMessage(error.message)}`);
  return internal();
};

export const retryAfterHeaders = (error: AppError): HeadersInit => {
  if (error.code !== 'rate_limited' && error.code !== 'unavailable') return {};
  const seconds = Reflect.get(error.details ?? {}, 'retryAfterSeconds');
  return typeof seconds === 'number' ? { 'retry-after': String(seconds) } : {};
};

export const respondNotModified = (headers: HeadersInit = {}): Response => {
  const responseHeaders = new Headers(headers);
  responseHeaders.set('cache-control', PUBLIC_REVALIDATED_CACHE_CONTROL);
  return new Response(null, { status: 304, headers: responseHeaders });
};
