import { classifySesSendError, SES_PRESEND_VALIDATION_ERROR, type EmailSendFailure } from '#core/domain/index.js';

const field = (value: unknown, key: string): unknown => typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
const codeOf = (value: unknown): unknown => field(value, 'originalCode') ?? field(field(value, 'cause'), 'code') ?? field(value, 'code');
const failedBeforeSubmission = (value: unknown): boolean => {
  const code = String(codeOf(value));
  if (['EHOSTUNREACH', 'ENETUNREACH'].includes(code)) {
    const syscall = field(value, 'syscall') ?? field(field(value, 'cause'), 'syscall');
    return syscall === 'connect';
  }
  return ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID'].includes(code);
};

export const sesSendFailure = (value: unknown): EmailSendFailure => {
  const status = field(field(value, '$metadata'), 'httpStatusCode');
  if (typeof status === 'number' && status >= 500) return { kind: 'ambiguous' };
  if (status === 408 || ['TimeoutError', 'RequestTimeout', 'RequestTimeoutException', 'AbortError'].includes(String(field(value, 'name')))) return { kind: 'ambiguous' };
  if (status === 401) return { kind: 'blocked', scope: 'account' };
  if (['AccessDenied', 'AccessDeniedException'].includes(String(field(value, 'name')))) return { kind: 'blocked', scope: 'message' };
  if (['AuthFailure', 'InvalidSignatureException', 'EventDestinationDoesNotExistException', 'RequestExpired', 'RequestInTheFuture', 'RequestTimeTooSkewed'].includes(String(field(value, 'name')))) return { kind: 'blocked', scope: 'account' };
  const classified = classifySesSendError(value);
  const sdkThrottling = ['BandwidthLimitExceeded', 'EC2ThrottledException', 'LimitExceededException', 'PriorRequestNotComplete',
    'ProvisionedThroughputExceededException', 'RequestLimitExceeded', 'RequestThrottled', 'RequestThrottledException', 'SlowDown',
    'ThrottledException', 'TransactionInProgressException'].includes(String(field(value, 'name'))) || field(field(value, '$retryable'), 'throttling') === true;
  if (classified.kind === 'throttled' || sdkThrottling || status === 429) {
    const message = field(value, 'message');
    return { kind: 'retry_later', reason: typeof message === 'string' && message.includes('Daily message quota') ? 'daily_quota' : 'rate', scope: 'account' };
  }
  if (classified.kind === 'blocked') return { kind: 'blocked', scope: 'account' };
  const definiteMessageRejection = ['MessageRejected', 'InvalidParameterValue', SES_PRESEND_VALIDATION_ERROR].includes(String(field(value, 'name')));
  if (!definiteMessageRejection && (field(value, '$retryable') !== undefined || field(field(value, '$metadata'), 'clockSkewCorrected') === true)) return { kind: 'ambiguous' };
  if (classified.kind === 'rejected' && (status !== 403 || definiteMessageRejection)) return { kind: 'rejected' };
  if (status === 403) return { kind: 'blocked', scope: 'message' };
  if (failedBeforeSubmission(value)) return { kind: 'retry_later', reason: 'connection', scope: 'account' };
  if (field(value, 'name') === 'CredentialsProviderError') return { kind: 'blocked', scope: 'account' };
  return { kind: 'ambiguous' };
};

export const smtpSendFailure = (value: unknown): EmailSendFailure => {
  const status = field(value, 'responseCode');
  const response = field(value, 'response') ?? field(value, 'message');
  const dailyQuota = typeof response === 'string' && (response.includes('Daily message quota exceeded')
    || status === 550 && /\b5\.4\.5\b/.test(response) && /daily (?:user sending|SMTP relay) limit exceeded/i.test(response)
    || status === 550 && /\b5\.7\.1\b/.test(response) && /daily SMTP relay sending limit exceeded for this customer/i.test(response));
  if (dailyQuota) return { kind: 'retry_later', reason: 'daily_quota', scope: 'account' };
  if (status === 530 || status === 535 || status === 534 || status === 538) return { kind: 'blocked', scope: 'account' };
  if (typeof status === 'number' && status >= 400 && status < 500) {
    const command = field(value, 'command');
    return { kind: 'retry_later', reason: 'rate', scope: command === 'CONN' || command === 'EHLO' || command === 'HELO' || command === 'STARTTLS' || command === 'MAIL FROM'
      || typeof command === 'string' && command.startsWith('AUTH') ? 'account' : 'message' };
  }
  if (field(value, 'code') === 'EAUTH') return { kind: 'blocked', scope: 'account' };
  if (typeof status === 'number' && status >= 500 && status < 600) return { kind: 'rejected' };
  if (failedBeforeSubmission(value)) return { kind: 'retry_later', reason: 'connection', scope: 'account' };
  return { kind: 'ambiguous' };
};

export const resendSendFailure = (status: number, body: unknown): EmailSendFailure => {
  if (status === 408 || status >= 500) return { kind: 'ambiguous' };
  const name = field(body, 'name');
  if (name === 'daily_quota_exceeded') return { kind: 'retry_later', reason: 'daily_quota', scope: 'account' };
  if (['concurrent_idempotent_requests', 'resource_locked'].includes(String(name))) return { kind: 'retry_later', reason: 'rate', scope: 'message' };
  if (status === 429 || ['rate_limit_exceeded', 'monthly_quota_exceeded'].includes(String(name))) return { kind: 'retry_later', reason: 'rate', scope: 'account' };
  if (status === 401 || ['missing_api_key', 'invalid_api_key', 'restricted_api_key'].includes(String(name))) return { kind: 'blocked', scope: 'account' };
  if (status === 403) return { kind: 'blocked', scope: 'message' };
  return { kind: 'rejected' };
};

export const httpConnectionSendFailure = (value: unknown): EmailSendFailure => failedBeforeSubmission(value)
  ? { kind: 'retry_later', reason: 'connection', scope: 'account' }
  : { kind: 'ambiguous' };
