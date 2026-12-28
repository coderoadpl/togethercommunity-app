import { describe, expect, it } from 'vitest';
import { createSesEmailPort } from './ses.js';
import { createSmtpEmailPort } from './smtp.js';
import { createResendEmailPort } from './resend.js';
import { resendSendFailure, sesSendFailure, smtpSendFailure } from './send-failure.js';

const message = { to: 'recipient@example.test', subject: 'Receipt', html: '<p>Paid</p>', text: 'Paid' };

describe('typed transactional provider failures', () => {
  it('keeps SES RequestExpired clock skew repairable at account scope', () => {
    expect(sesSendFailure({ name: 'RequestExpired', $fault: 'client', $metadata: { httpStatusCode: 400 } }))
      .toEqual({ kind: 'blocked', scope: 'account' });
  });

  it('scopes a real nodemailer STARTTLS 454 refusal to the account', () => {
    expect(smtpSendFailure({ responseCode: 454, command: 'STARTTLS', response: '454 TLS temporarily unavailable' }))
      .toEqual({ kind: 'retry_later', reason: 'rate', scope: 'account' });
  });

  it('keeps Resend HTTP 408 ambiguous rather than rejecting the message', () => {
    expect(resendSendFailure(408, { name: 'request_timeout', message: 'Request timed out' })).toEqual({ kind: 'ambiguous' });
  });

  it.each(['ThrottlingException', 'UnlistedQuotaError'])('preserves SES daily quota evidence on an HTTP 429 response (%s)', (name) => {
    expect(sesSendFailure({ name, message: 'Daily message quota exceeded.', $metadata: { httpStatusCode: 429 } }))
      .toEqual({ kind: 'retry_later', reason: 'daily_quota', scope: 'account' });
  });

  it.each(['EHOSTUNREACH', 'ENETUNREACH'])('does not trust nodemailer CONN for a read %s after DATA', (originalCode) => {
    expect(smtpSendFailure({ code: 'ESOCKET', originalCode, syscall: 'read', command: 'CONN' })).toEqual({ kind: 'ambiguous' });
    expect(smtpSendFailure({ code: 'ESOCKET', originalCode, command: 'CONN' })).toEqual({ kind: 'ambiguous' });
    expect(smtpSendFailure({ code: 'ESOCKET', originalCode, syscall: 'connect', command: 'CONN' }))
      .toEqual({ kind: 'retry_later', reason: 'connection', scope: 'account' });
  });

  it.each([421, 454].flatMap((responseCode) => ['AUTH PLAIN', 'AUTH LOGIN', 'AUTH XOAUTH2'].map((command) => ({ responseCode, command }))))(
    'scopes SMTP $responseCode during $command to the account', ({ responseCode, command }) => {
      expect(smtpSendFailure({ responseCode, command })).toEqual({ kind: 'retry_later', reason: 'rate', scope: 'account' });
    },
  );

  it('recognizes the daily customer relay limit without changing other 550 5.7.1 refusals', () => {
    expect(smtpSendFailure({ responseCode: 550, command: 'MAIL FROM', response: '550 5.7.1 Daily SMTP relay sending limit exceeded for this customer' }))
      .toEqual({ kind: 'retry_later', reason: 'daily_quota', scope: 'account' });
    expect(smtpSendFailure({ responseCode: 550, command: 'DATA', response: '550 5.7.1 Message rejected by policy' }))
      .toEqual({ kind: 'rejected' });
  });

  it('keeps unlisted SES 403 client faults repairable without deferring other messages', () => {
    expect(sesSendFailure({ name: 'UnlistedPermissionError', $fault: 'client', $metadata: { httpStatusCode: 403 } }))
      .toEqual({ kind: 'blocked', scope: 'message' });
    expect(sesSendFailure({ name: 'MessageRejected', $fault: 'client', $metadata: { httpStatusCode: 403 } })).toEqual({ kind: 'rejected' });
    expect(sesSendFailure({ name: 'InvalidClientTokenId', $fault: 'client', $metadata: { httpStatusCode: 403 } }))
      .toEqual({ kind: 'blocked', scope: 'account' });
    expect(sesSendFailure({ name: 'UnlistedValidationError', $fault: 'client', $metadata: { httpStatusCode: 400 } }))
      .toEqual({ kind: 'rejected' });
  });

  it.each([421, 450, 454])('scopes SMTP %i at MAIL FROM to the account and RCPT TO to the message', (responseCode) => {
    expect(smtpSendFailure({ responseCode, command: 'MAIL FROM' })).toEqual({ kind: 'retry_later', reason: 'rate', scope: 'account' });
    expect(smtpSendFailure({ responseCode, command: 'RCPT TO' })).toEqual({ kind: 'retry_later', reason: 'rate', scope: 'message' });
  });

  it.each([
    { error: { name: 'Throttling', message: 'Daily message quota exceeded.' }, expected: { kind: 'retry_later', reason: 'daily_quota' } },
    { error: { name: 'ThrottlingException' }, expected: { kind: 'retry_later', reason: 'rate' } },
    { error: { code: 'ECONNREFUSED' }, expected: { kind: 'retry_later', reason: 'connection' } },
    { error: { name: 'InvalidClientTokenId' }, expected: { kind: 'blocked' } },
    { error: { name: 'ConfigurationSetDoesNotExistException' }, expected: { kind: 'blocked' } },
    { error: { name: 'AccountSendingPausedException' }, expected: { kind: 'blocked' } },
    { error: { name: 'MessageRejected' }, expected: { kind: 'rejected' } },
    { error: { name: 'ServiceUnavailable', $metadata: { httpStatusCode: 503 } }, expected: { kind: 'ambiguous' } },
    { error: { name: 'InternalFailure', $metadata: { httpStatusCode: 500 } }, expected: { kind: 'ambiguous' } },
    { error: { name: 'Throttling', $metadata: { httpStatusCode: 500 } }, expected: { kind: 'ambiguous' } },
    { error: { code: 'ETIMEDOUT' }, expected: { kind: 'ambiguous' } },
    { error: { code: 'ECONNRESET' }, expected: { kind: 'ambiguous' } },
  ])('classifies SES $error as $expected', async ({ error, expected }) => {
    const port = createSesEmailPort({ from: 'sender@example.test' }, { healthcheck: async () => undefined, send: async () => { throw error; } });
    expect(await port.send(message)).toMatchObject({ ok: false, error: { sendFailure: expected } });
  });

  it.each([
    { error: { responseCode: 421 }, expected: { kind: 'retry_later' } },
    { error: { responseCode: 454, response: '454 Throttling failure: Daily message quota exceeded' }, expected: { kind: 'retry_later', reason: 'daily_quota' } },
    { error: { responseCode: 454, code: 'EAUTH' }, expected: { kind: 'retry_later' } },
    { error: { responseCode: 535, code: 'EAUTH' }, expected: { kind: 'blocked' } },
    { error: { responseCode: 550 }, expected: { kind: 'rejected' } },
    { error: { code: 'ECONNREFUSED' }, expected: { kind: 'retry_later' } },
    { error: { code: 'ESOCKET', command: 'CONN', originalCode: 'ECONNREFUSED' }, expected: { kind: 'retry_later', reason: 'connection', scope: 'account' } },
    { error: { code: 'ETIMEDOUT', command: 'DATA' }, expected: { kind: 'ambiguous' } },
    { error: { code: 'ECONNRESET' }, expected: { kind: 'ambiguous' } },
  ])('classifies SMTP $error as $expected', async ({ error, expected }) => {
    const port = createSmtpEmailPort({ host: 'smtp.example.test', port: 587, secure: false, from: 'sender@example.test' }, () => ({
      verify: async () => undefined, sendMail: async () => { throw error; },
    }));
    expect(await port.send(message)).toMatchObject({ ok: false, error: { sendFailure: expected } });
  });

  it.each([
    { status: 429, name: 'daily_quota_exceeded', expected: { kind: 'retry_later', reason: 'daily_quota' } },
    { status: 429, name: 'monthly_quota_exceeded', expected: { kind: 'retry_later', reason: 'rate' } },
    { status: 409, name: 'concurrent_idempotent_requests', expected: { kind: 'retry_later' } },
    { status: 409, name: 'resource_locked', expected: { kind: 'retry_later' } },
    { status: 403, name: 'restricted_api_key', expected: { kind: 'blocked' } },
    { status: 400, name: 'validation_error', expected: { kind: 'rejected' } },
    { status: 500, name: 'application_error', expected: { kind: 'ambiguous' } },
    { status: 503, name: 'service_unavailable', expected: { kind: 'ambiguous' } },
  ])('classifies Resend $status $name as $expected', async ({ status, name, expected }) => {
    const port = createResendEmailPort({ from: 'sender@example.test', apiKey: 'test-key' }, { request: async () => ({ ok: false, status, json: async () => ({ name, message: 'Provider refusal' }) }) });
    expect(await port.send(message)).toMatchObject({ ok: false, error: { sendFailure: expected } });
  });

  it('passes the no-hidden-retries instruction only for worker sends', async () => {
    const options: Array<{ disableRetries: boolean } | undefined> = [];
    const port = createSesEmailPort({ from: 'sender@example.test' }, {
      healthcheck: async () => undefined,
      send: async (_command, input) => { options.push(input); return { MessageId: 'accepted', $metadata: {} }; },
    });
    await port.send(message);
    await port.send({ ...message, disableProviderRetries: true });
    expect(options).toEqual([{ disableRetries: false }, { disableRetries: true }]);
  });
});
