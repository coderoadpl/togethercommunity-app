import { describe, expect, it } from 'vitest';
import { createSesEmailPort } from './ses.js';
import { createSmtpEmailPort } from './smtp.js';
import { createResendEmailPort } from './resend.js';

const message = { to: 'recipient@example.test', subject: 'Receipt', html: '<p>Paid</p>', text: 'Paid' };

describe('typed transactional provider failures', () => {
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
