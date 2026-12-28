import { createServer, type Server } from 'node:net';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import nodemailer from 'nodemailer';
import { createSmtpEmailPort } from './smtp.js';
import { resendSendFailure, sesSendFailure, smtpSendFailure } from './send-failure.js';

const message = { to: 'recipient@example.test', subject: 'Receipt', html: '<p>Paid</p>', text: 'Paid' };
const listen = async (server: Server) => {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Missing local address');
  return address.port;
};
const close = (server: Server) => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));

describe('real SMTP failure evidence', () => {
  it('keeps real closed-port nodemailer originalCode clean', async () => {
    const server = createServer(); const port = await listen(server); await close(server);
    let observed: unknown;
    const email = createSmtpEmailPort({ host: '127.0.0.1', port, secure: false, from: 'sender@example.test' }, (settings) => {
      const transport = nodemailer.createTransport(settings);
      return { verify: () => transport.verify(), sendMail: async (input) => {
        try { return await transport.sendMail(input); } catch (error) { observed = error; throw error; }
      } };
    });
    expect(await email.send(message)).toMatchObject({ ok: false, error: { sendFailure: { kind: 'retry_later', reason: 'connection' } } });
    expect(observed).toMatchObject({ code: 'ESOCKET', originalCode: 'ECONNREFUSED', command: 'CONN' });
  });

  it('keeps real reserved invalid-domain resolution clean', async () => {
    const email = createSmtpEmailPort({ host: 'smtp.example.invalid', port: 587, secure: false, from: 'sender@example.test' });
    expect(await email.send(message)).toMatchObject({ ok: false, error: { sendFailure: { kind: 'retry_later', reason: 'connection' } } });
  });

  it('keeps a real connection dropped after DATA ambiguous', async () => {
    let submitted = false;
    const server = createServer((socket) => {
      socket.setEncoding('utf8'); socket.write('220 localhost ESMTP\r\n');
      let buffer = ''; let data = false;
      socket.on('data', (chunk) => {
        buffer += chunk;
        if (data) {
          if (buffer.includes('\r\n.\r\n')) { submitted = true; socket.destroy(); }
          return;
        }
        while (buffer.includes('\r\n')) {
          const end = buffer.indexOf('\r\n'); const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
          if (line.startsWith('EHLO') || line.startsWith('HELO')) socket.write('250 localhost\r\n');
          else if (line === 'DATA') { data = true; socket.write('354 Send message\r\n'); }
          else socket.write('250 OK\r\n');
        }
      });
    });
    const port = await listen(server);
    try {
      const email = createSmtpEmailPort({ host: '127.0.0.1', port, secure: false, from: 'sender@example.test' });
      expect(await email.send(message)).toMatchObject({ ok: false, error: { sendFailure: { kind: 'ambiguous' } } });
      expect(submitted).toBe(true);
    } finally { await close(server); }
  });

  it.each(['EHOSTUNREACH', 'ENETUNREACH'])('requires connect-phase proof for %s', (originalCode) => {
    expect(smtpSendFailure({ code: 'ESOCKET', originalCode, command: 'CONN' })).toMatchObject({ kind: 'retry_later', reason: 'connection' });
    expect(smtpSendFailure({ code: 'ESOCKET', originalCode, command: 'DATA' })).toEqual({ kind: 'ambiguous' });
    expect(sesSendFailure({ code: originalCode })).toEqual({ kind: 'ambiguous' });
  });

  it.each(['RCPT TO', 'DATA'])('marks SMTP %s refusal as message-scoped except documented quota', (command) => {
    expect(smtpSendFailure({ responseCode: 450, command, response: '450 4.1.2 Domain not found' })).toMatchObject({ kind: 'retry_later', scope: 'message' });
    expect(smtpSendFailure({ responseCode: 454, command, response: '454 Daily message quota exceeded' })).toMatchObject({ kind: 'retry_later', reason: 'daily_quota', scope: 'account' });
  });

  it('distinguishes Resend request locks from account rates and SES account throttling', () => {
    expect(resendSendFailure(409, { name: 'resource_locked' })).toMatchObject({ scope: 'message' });
    expect(resendSendFailure(409, { name: 'concurrent_idempotent_requests' })).toMatchObject({ scope: 'message' });
    expect(resendSendFailure(429, { name: 'rate_limit_exceeded' })).toMatchObject({ scope: 'account' });
    expect(sesSendFailure({ name: 'ThrottlingException' })).toMatchObject({ scope: 'account' });
    expect(sesSendFailure({ name: 'MessageRejected' })).toEqual({ kind: 'rejected' });
    expect(sesSendFailure({ name: 'AccessDeniedException', $metadata: { httpStatusCode: 403 } })).toMatchObject({ scope: 'message' });
    expect(resendSendFailure(403, { name: 'validation_error' })).toMatchObject({ scope: 'message' });
  });

  it('recognizes Gmail daily quota and authentication required', () => {
    expect(smtpSendFailure({ responseCode: 550, command: 'DATA', response: '550 5.4.5 Daily user sending limit exceeded' })).toMatchObject({ kind: 'retry_later', reason: 'daily_quota', scope: 'account' });
    expect(smtpSendFailure({ responseCode: 550, command: 'DATA', response: '550 5.4.5 Daily SMTP relay limit exceeded for user' })).toMatchObject({ kind: 'retry_later', reason: 'daily_quota', scope: 'account' });
    expect(smtpSendFailure({ responseCode: 530, response: '530 5.7.0 Authentication Required' })).toMatchObject({ kind: 'blocked', scope: 'account' });
  });
});
