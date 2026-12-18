import { z } from 'zod';

export type SesSendFailure =
  | { kind: 'throttled'; scope: 'rate' | 'daily_quota'; detail: string }
  | { kind: 'transient'; detail: string }
  | { kind: 'rejected'; detail: string }
  | { kind: 'blocked'; cause: 'auth' | 'account_paused' | 'identity' | 'configuration'; detail: string }
  | { kind: 'ambiguous'; cause: 'timeout' | 'connection_lost' | 'gateway_error' | 'no_message_id' | 'unknown'; detail: string };

export type SesBlockedCause = Extract<SesSendFailure, { kind: 'blocked' }>['cause'];
export type SesAmbiguousCause = Extract<SesSendFailure, { kind: 'ambiguous' }>['cause'];

export const SES_PRESEND_VALIDATION_ERROR = 'SesPresendValidationError';
export const SES_MISSING_MESSAGE_ID_ERROR = 'SesMissingMessageId';

const AUTH_ERRORS = new Set([
  'CredentialsProviderError', 'InvalidClientTokenId', 'SignatureDoesNotMatch', 'UnrecognizedClientException',
  'ExpiredToken', 'ExpiredTokenException', 'AccessDenied', 'AccessDeniedException', 'IncompleteSignature',
  'MissingAuthenticationToken', 'OptInRequired',
]);
const PAUSED_ERRORS = new Set(['AccountSendingPausedException', 'ConfigurationSetSendingPausedException']);
const CONFIGURATION_ERRORS = new Set(['ConfigurationSetDoesNotExist', 'ConfigurationSetDoesNotExistException']);
const THROTTLING_ERRORS = new Set(['Throttling', 'ThrottlingException', 'TooManyRequestsException']);
const REJECTED_ERRORS = new Set(['MessageRejected', 'InvalidParameterValue']);
const SERVICE_ERRORS = new Set([
  'ServiceUnavailable', 'ServiceUnavailableException', 'InternalFailure', 'InternalServerError',
]);
const CONNECT_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID',
]);
const CONNECTION_LOST_CODES = new Set(['ECONNRESET', 'EPIPE', 'ERR_SOCKET_CLOSED', 'UND_ERR_SOCKET']);

const optionalString = z.string().optional().catch(undefined);
const causeShape = z.object({
  name: optionalString,
  message: optionalString,
  code: optionalString,
  $fault: optionalString,
  $metadata: z.object({ httpStatusCode: z.number().optional().catch(undefined) }).optional().catch(undefined),
  cause: z.object({ code: optionalString }).optional().catch(undefined),
});

const DETAIL_LIMIT = 500;
const describe = (name: string, message: string): string =>
  (message === '' ? name : `${name}: ${message}`).slice(0, DETAIL_LIMIT);

export const classifySesSendError = (cause: unknown): SesSendFailure => {
  const parsed = causeShape.safeParse(cause);
  if (!parsed.success) {
    return { kind: 'ambiguous', cause: 'unknown', detail: typeof cause === 'string' ? cause.slice(0, DETAIL_LIMIT) : 'Non-error value thrown' };
  }
  const name = parsed.data.name ?? 'UnknownError';
  const message = parsed.data.message ?? '';
  const code = parsed.data.code ?? parsed.data.cause?.code;
  const status = parsed.data.$metadata?.httpStatusCode;
  const detail = describe(name, message);
  if (name === SES_PRESEND_VALIDATION_ERROR) return { kind: 'rejected', detail };
  if (AUTH_ERRORS.has(name)) return { kind: 'blocked', cause: 'auth', detail };
  if (PAUSED_ERRORS.has(name)) return { kind: 'blocked', cause: 'account_paused', detail };
  if (name === 'MailFromDomainNotVerifiedException') return { kind: 'blocked', cause: 'identity', detail };
  if (CONFIGURATION_ERRORS.has(name)) return { kind: 'blocked', cause: 'configuration', detail };
  if (THROTTLING_ERRORS.has(name)) {
    return { kind: 'throttled', scope: message.includes('Daily message quota') ? 'daily_quota' : 'rate', detail };
  }
  if (REJECTED_ERRORS.has(name)) return { kind: 'rejected', detail };
  if (status !== undefined && status >= 500 && SERVICE_ERRORS.has(name)) return { kind: 'transient', detail };
  if (status !== undefined && status >= 400 && status < 500 && parsed.data.$fault === 'client') return { kind: 'rejected', detail };
  if (status === undefined && code !== undefined && CONNECT_CODES.has(code)) return { kind: 'transient', detail: describe(name, `${code} ${message}`.trim()) };
  if (status !== undefined && status >= 500) return { kind: 'ambiguous', cause: 'gateway_error', detail };
  if (name === 'TimeoutError' || name === 'AbortError' || code === 'ETIMEDOUT') return { kind: 'ambiguous', cause: 'timeout', detail };
  if (code !== undefined && CONNECTION_LOST_CODES.has(code)) return { kind: 'ambiguous', cause: 'connection_lost', detail: describe(name, `${code} ${message}`.trim()) };
  if (status !== undefined && status >= 200 && status < 300) return { kind: 'ambiguous', cause: 'no_message_id', detail };
  return { kind: 'ambiguous', cause: 'unknown', detail };
};
