import { describe, expect, it } from 'vitest';

import { createSesMarketingSender, readSesQuota, type RawSesClient } from './marketing-ses.js';

describe('SES marketing sender', () => {
  it('sends a hygienic raw MIME message with tenant credentials and wrapped lines', async () => {
    let raw = '';
    const client: RawSesClient = {
      sendRaw: async (input) => {
        raw = new TextDecoder().decode(input.raw);
        return { messageId: 'ses-1' };
      },
      getQuota: async () => ({ maxSendRate: 14, max24HourSend: 50_000, sentLast24Hours: 12 }),
    };
    const sender = createSesMarketingSender(() => client);
    const result = await sender.send({
      credentials: { accessKeyId: 'AKIA', secretAccessKey: 'secret', region: 'eu-central-1' },
      from: { address: 'news@example.test', name: 'Example' },
      to: 'member@example.test',
      replyTo: 'reply@example.test',
      subject: 'A'.repeat(180),
      html: `<p>${'hello '.repeat(80)}</p>`,
      text: 'hello',
      headers: {
        'List-Unsubscribe': '<https://example.test/u/token>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      configurationSet: 'marketing',
    });

    expect(result).toEqual({ ok: true, value: { messageId: 'ses-1' } });
    expect(raw).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n');
    expect(raw).toContain('Reply-To: reply@example.test\r\n');
    expect(raw).toContain('Content-Type: text/plain; charset=UTF-8');
    expect(raw).toContain('Content-Type: text/html; charset=UTF-8');
    expect(raw).toContain(Buffer.from('hello').toString('base64'));
    const headerBlock = raw.split('\r\n\r\n')[0] ?? '';
    expect(headerBlock).not.toContain('\r\n\r\n');
    expect(raw.split('\r\n').every((line) => line.length <= 998)).toBe(true);
  });

  it('rejects header injection before contacting SES', async () => {
    let called = false;
    const client: RawSesClient = {
      sendRaw: async () => { called = true; return { messageId: 'bad' }; },
      getQuota: async () => ({ maxSendRate: 1, max24HourSend: 1, sentLast24Hours: 0 }),
    };
    const result = await createSesMarketingSender(() => client).send({
      credentials: { accessKeyId: 'a', secretAccessKey: 'b', region: 'eu-central-1' },
      from: { address: 'news@example.test', name: 'Example' },
      to: 'member@example.test', subject: 'subject', html: '<p>x</p>', text: 'x',
      headers: { 'X-Test': 'safe\r\nBcc: stolen@example.test' }, configurationSet: null,
    });
    expect(result).toMatchObject({ ok: false, error: { kind: 'rejected' } });
    expect(called).toBe(false);
  });

  const message = {
    credentials: { accessKeyId: 'a', secretAccessKey: 'b', region: 'eu-central-1' },
    from: { address: 'news@example.test', name: 'Example' },
    to: 'member@example.test', subject: 'subject', html: '<p>x</p>', text: 'x',
    headers: {}, configurationSet: null,
  };
  const quota = async () => ({ maxSendRate: 1, max24HourSend: 1, sentLast24Hours: 0 });

  it('passes the send timeout to the SES client', async () => {
    let timeoutMs: number | undefined;
    const client: RawSesClient = {
      sendRaw: async (input) => { timeoutMs = input.timeoutMs; return { messageId: 'ses-2' }; },
      getQuota: quota,
    };
    await createSesMarketingSender(() => client).send({ ...message, timeoutMs: 4000 });
    expect(timeoutMs).toBe(4000);
  });

  it('treats a response without a message ID as possibly accepted', async () => {
    const client: RawSesClient = { sendRaw: async () => ({ messageId: null }), getQuota: quota };
    await expect(createSesMarketingSender(() => client).send(message)).resolves.toMatchObject({ ok: false, error: { kind: 'ambiguous', cause: 'no_message_id' } });
  });

  it('classifies what the SES client throws', async () => {
    const thrown = (error: Error): RawSesClient => ({ sendRaw: async () => { throw error; }, getQuota: quota });
    const sender = (error: Error) => createSesMarketingSender(() => thrown(error));
    await expect(sender(Object.assign(new Error('bad key'), { name: 'InvalidClientTokenId', $fault: 'client', $metadata: { httpStatusCode: 403 } })).send(message))
      .resolves.toMatchObject({ ok: false, error: { kind: 'blocked', cause: 'auth' } });
    await expect(sender(Object.assign(new Error('aborted'), { name: 'TimeoutError' })).send(message))
      .resolves.toMatchObject({ ok: false, error: { kind: 'ambiguous', cause: 'timeout' } });
    await expect(sender(Object.assign(new Error('Maximum sending rate exceeded.'), { name: 'Throttling', $fault: 'client', $metadata: { httpStatusCode: 400 } })).send(message))
      .resolves.toMatchObject({ ok: false, error: { kind: 'throttled', scope: 'rate' } });
  });

  it.each(['Throttling', 'ThrottlingException'])('recognizes a daily quota refusal from %s', async (name) => {
    const client: RawSesClient = {
      sendRaw: async () => { throw Object.assign(new Error('Daily message quota exceeded.'), { name, $fault: 'client', $metadata: { httpStatusCode: 400 } }); },
      getQuota: quota,
    };
    await expect(createSesMarketingSender(() => client).send(message)).resolves.toMatchObject({
      ok: false, error: { kind: 'throttled', scope: 'daily_quota' },
    });
  });

  it('derives the cached throttle values and sandbox state from GetSendQuota', async () => {
    const client: RawSesClient = {
      sendRaw: async () => ({ messageId: 'unused' }),
      getQuota: async () => ({ maxSendRate: 2.5, max24HourSend: 200, sentLast24Hours: 7.9 }),
    };
    await expect(readSesQuota(
      { accessKeyId: 'a', secretAccessKey: 'b', region: 'eu-central-1' },
      () => client,
    )).resolves.toEqual({
      ok: true,
      value: { ratePerSecond: 2.5, daily: 200, sentLast24Hours: 7, inSandbox: true },
    });
  });
});
