import { describe, expect, it } from 'vitest';

import { classifySesSendError, SES_MISSING_MESSAGE_ID_ERROR, SES_PRESEND_VALIDATION_ERROR } from './marketing-ses-outcome.js';

const sdkError = (name: string, input: { message?: string; status?: number; fault?: 'client' | 'server'; code?: string } = {}) =>
  Object.assign(new Error(input.message ?? ''), {
    name,
    ...(input.code === undefined ? {} : { code: input.code }),
    ...(input.fault === undefined ? {} : { $fault: input.fault }),
    ...(input.status === undefined ? {} : { $metadata: { httpStatusCode: input.status } }),
  });

describe('classifySesSendError', () => {
  it('rejects a message that failed validation before it was sent', () => {
    expect(classifySesSendError(sdkError(SES_PRESEND_VALIDATION_ERROR, { message: 'Subject is empty' }))).toEqual({ kind: 'rejected', detail: `${SES_PRESEND_VALIDATION_ERROR}: Subject is empty` });
  });

  it.each([
    ['InvalidClientTokenId', 403],
    ['SignatureDoesNotMatch', 403],
    ['AccessDeniedException', 403],
    ['ExpiredToken', 400],
    ['CredentialsProviderError', undefined],
  ])('blocks the campaign on the credential error %s', (name, status) => {
    expect(classifySesSendError(sdkError(name, status === undefined ? { fault: 'client' } : { status, fault: 'client' }))).toMatchObject({ kind: 'blocked', cause: 'auth' });
  });

  it.each(['AccountSendingPausedException', 'ConfigurationSetSendingPausedException'])('blocks the campaign when SES paused sending with %s', (name) => {
    expect(classifySesSendError(sdkError(name, { status: 400, fault: 'client' }))).toMatchObject({ kind: 'blocked', cause: 'account_paused' });
  });

  it('blocks the campaign when the MAIL FROM domain is not verified', () => {
    expect(classifySesSendError(sdkError('MailFromDomainNotVerifiedException', { status: 400, fault: 'client' }))).toMatchObject({ kind: 'blocked', cause: 'identity' });
  });

  it('blocks the campaign when the configuration set is missing', () => {
    expect(classifySesSendError(sdkError('ConfigurationSetDoesNotExistException', { status: 400, fault: 'client' }))).toMatchObject({ kind: 'blocked', cause: 'configuration' });
  });

  it('tells a daily quota throttle from a rate throttle', () => {
    expect(classifySesSendError(sdkError('Throttling', { status: 400, fault: 'client', message: 'Daily message quota exceeded.' }))).toMatchObject({ kind: 'throttled', scope: 'daily_quota' });
    expect(classifySesSendError(sdkError('TooManyRequestsException', { status: 429, fault: 'client', message: 'Maximum sending rate exceeded.' }))).toMatchObject({ kind: 'throttled', scope: 'rate' });
  });

  it.each(['MessageRejected', 'InvalidParameterValue'])('rejects one message on %s', (name) => {
    expect(classifySesSendError(sdkError(name, { status: 400, fault: 'client' }))).toMatchObject({ kind: 'rejected' });
  });

  it('retries a service error that SES reports with a 5xx status', () => {
    expect(classifySesSendError(sdkError('ServiceUnavailable', { status: 503, fault: 'server' }))).toMatchObject({ kind: 'transient' });
  });

  it('rejects any other client fault with a 4xx status', () => {
    expect(classifySesSendError(sdkError('ValidationError', { status: 400, fault: 'client', message: 'Bad header' }))).toEqual({ kind: 'rejected', detail: 'ValidationError: Bad header' });
  });

  it('retries a failure to open the connection, because the request never left the host', () => {
    expect(classifySesSendError(sdkError('Error', { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }))).toEqual({ kind: 'transient', detail: 'Error: ECONNREFUSED connect ECONNREFUSED' });
    expect(classifySesSendError(Object.assign(new Error('getaddrinfo'), { cause: { code: 'ENOTFOUND' } }))).toMatchObject({ kind: 'transient' });
  });

  it('treats an unexpected 5xx response as possibly accepted', () => {
    expect(classifySesSendError(sdkError('UnknownError', { status: 502, fault: 'server' }))).toMatchObject({ kind: 'ambiguous', cause: 'gateway_error' });
  });

  it.each([
    sdkError('TimeoutError'),
    sdkError('AbortError'),
    sdkError('Error', { code: 'ETIMEDOUT' }),
  ])('treats a timeout after submission as possibly accepted', (error) => {
    expect(classifySesSendError(error)).toMatchObject({ kind: 'ambiguous', cause: 'timeout' });
  });

  it('treats a connection lost after submission as possibly accepted', () => {
    expect(classifySesSendError(sdkError('Error', { code: 'ECONNRESET', message: 'socket hang up' }))).toEqual({ kind: 'ambiguous', cause: 'connection_lost', detail: 'Error: ECONNRESET socket hang up' });
  });

  it('treats a successful response without a message ID as possibly accepted', () => {
    expect(classifySesSendError(sdkError(SES_MISSING_MESSAGE_ID_ERROR, { status: 200 }))).toMatchObject({ kind: 'ambiguous', cause: 'no_message_id' });
  });

  it('treats anything else as possibly accepted', () => {
    expect(classifySesSendError(new Error('boom'))).toEqual({ kind: 'ambiguous', cause: 'unknown', detail: 'Error: boom' });
    expect(classifySesSendError('plain failure')).toEqual({ kind: 'ambiguous', cause: 'unknown', detail: 'plain failure' });
    expect(classifySesSendError(null)).toEqual({ kind: 'ambiguous', cause: 'unknown', detail: 'Non-error value thrown' });
  });

  it('bounds the stored detail', () => {
    const failure = classifySesSendError(sdkError('MessageRejected', { status: 400, fault: 'client', message: 'x'.repeat(2000) }));
    expect(failure.detail).toHaveLength(500);
  });
});
