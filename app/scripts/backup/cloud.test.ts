import { once } from 'node:events';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { disableSharedAwsConfig, publishAlert, s3Client, s3Reader, s3Writer } from './cloud.js';
import type { Settings } from './contracts.js';

const settings: Settings = {
  bucket: 'fake-backup-bucket', region: 'zz-test-1', prefix: 'ovh', coreTables: ['tenants'],
  accessKeyId: 'fake-access-id', secretAccessKey: 'fake-access-secret', endpoint: undefined, rehearsal: false,
};
const signal = new AbortController().signal;
const modified = new Date('2026-03-02T03:00:00Z');
const key = 'ovh/2026-03-02/backup--20260302T023700Z.dump.age';

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of stream) values.push(value);
  return values;
}

describe('S3 permissions by interface', () => {
  it('only exposes and sends read commands for monitor, integrity and retention-check', async () => {
    const allowed = new Set(['ListObjectsV2Command', 'GetObjectCommand']);
    const send = vi.fn().mockImplementation(async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (!allowed.has(command.constructor.name)) throw new Error('not a read command');
      if (command.constructor.name === 'GetObjectCommand') return { Body: Readable.from(['test']) };
      if (command.input['ContinuationToken']) return { Contents: [{ Key: key, Size: 4, LastModified: modified }] };
      return { IsTruncated: true, NextContinuationToken: 'next-page' };
    });
    const reader = s3Reader(settings, { send }, signal);
    expect(Object.keys(reader).sort()).toEqual(['get', 'list']);
    expect(await collect(reader.list())).toEqual([{ key, size: 4 }]);
    const body = await reader.get(key);
    expect(await collect(body)).toEqual(['test']);
    expect(send.mock.calls.map(([command]) => [command.constructor.name, command.input])).toEqual([
      ['ListObjectsV2Command', { Bucket: settings.bucket, Prefix: 'ovh/', ContinuationToken: undefined }],
      ['ListObjectsV2Command', { Bucket: settings.bucket, Prefix: 'ovh/', ContinuationToken: 'next-page' }],
      ['GetObjectCommand', { Bucket: settings.bucket, Key: key }],
    ]);
  });

  it('rejects empty or repeated page tokens rather than looping forever', async () => {
    const send = vi.fn().mockResolvedValue({ IsTruncated: true, NextContinuationToken: 'same-token' });
    const reader = s3Reader(settings, { send }, signal);
    await expect(collect(reader.list())).rejects.toThrow('did not paginate correctly');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('only exposes PutObject for backup and returns the checksum echoed by S3', async () => {
    const send = vi.fn().mockResolvedValue({ ChecksumSHA256: 'echoed' });
    const writer = s3Writer(settings, { send }, signal);
    expect(Object.keys(writer)).toEqual(['put']);
    expect(await writer.put(key, { text: 'sample' }, 'sha256-base64')).toBe('echoed');
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: {
      Bucket: settings.bucket, Key: key, IfNoneMatch: '*', Body: 'sample', ContentLength: 6,
      ChecksumAlgorithm: 'SHA256', ChecksumSHA256: 'sha256-base64',
    } }), { abortSignal: signal });
    expect(send.mock.calls[0]?.[0].constructor.name).toBe('PutObjectCommand');
  });
});

it.each(['upload', 'listing', 'download'] as const)('preserves the SDK diagnostic for an S3 403 during %s', async (action) => {
  const received = vi.fn();
  const stub = createServer((request, response) => {
    received(request.method);
    request.resume();
    response.writeHead(403, { 'content-type': 'application/xml' });
    response.end('<Error><Code>AccessDenied</Code><Message>Access Denied for backup objects</Message></Error>');
  });
  stub.listen(0, '127.0.0.1');
  await once(stub, 'listening');
  const address = stub.address();
  if (!address || typeof address === 'string') throw new Error('test expected a TCP endpoint');
  const client = s3Client({ ...settings, endpoint: `http://127.0.0.1:${address.port}` });
  try {
    const reader = s3Reader(settings, client, signal);
    const result = action === 'upload' ? s3Writer(settings, client, signal).put(key, { text: 'sample' }, 'sha256-base64')
      : action === 'listing' ? collect(reader.list()) : reader.get(key);
    await expect(result).rejects.toMatchObject({ message: `S3 ${action} failed`, diagnostics: {
      errorName: 'AccessDenied', httpStatus: 403, detail: 'Access Denied for backup objects',
    } });
    expect(received).toHaveBeenCalledTimes(1);
  } finally {
    client.destroy();
    await new Promise<void>((resolve) => { stub.close(() => resolve()); });
  }
});

it('disables shared AWS config files and ambient S3 endpoints', () => {
  const env = { AWS_CONFIG_FILE: '/test/example-config', AWS_SHARED_CREDENTIALS_FILE: '/test/example-credentials' };
  disableSharedAwsConfig(env);
  expect(env).toEqual({ AWS_CONFIG_FILE: '/dev/null', AWS_SHARED_CREDENTIALS_FILE: '/dev/null' });
  const client = s3Client(settings);
  try {
    expect(client.config.ignoreConfiguredEndpointUrls).toBe(true);
  } finally {
    client.destroy();
  }
});

describe('SNS alert', () => {
  const alertEnv = {
    ALERT_SMS_PHONE: 'fake-phone-for-mock', ALERT_AWS_ACCESS_KEY_ID: 'fake-sns-id', ALERT_AWS_SECRET_ACCESS_KEY: 'fake-sns-secret',
    ALERT_SNS_ENDPOINT: 'http://sns.example.invalid', BACKUP_REHEARSAL: 'true',
  };

  it('publishes directly to the configured SMS number with separate SNS credentials', async () => {
    const send = vi.fn().mockResolvedValue({});
    const destroy = vi.fn();
    const factory = vi.fn(() => ({ send, destroy }));
    await publishAlert({ ...alertEnv, ALERT_AWS_REGION: '  \t' }, 'backup failed', factory);
    expect(factory).toHaveBeenCalledExactlyOnceWith({
      region: 'eu-central-1', credentials: { accessKeyId: 'fake-sns-id', secretAccessKey: 'fake-sns-secret' },
      endpoint: alertEnv.ALERT_SNS_ENDPOINT, ignoreConfiguredEndpointUrls: true, maxAttempts: 1, retryMode: 'standard',
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: {
      PhoneNumber: alertEnv.ALERT_SMS_PHONE, Message: 'backup failed',
      MessageAttributes: { 'AWS.SNS.SMS.SMSType': { DataType: 'String', StringValue: 'Transactional' } },
    } }), { abortSignal: expect.any(AbortSignal) });
    expect(send.mock.calls[0]?.[0].constructor.name).toBe('PublishCommand');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('trims an alert region before publishing', async () => {
    const send = vi.fn().mockResolvedValue({});
    const factory = vi.fn(() => ({ send, destroy: vi.fn() }));
    await publishAlert({ ...alertEnv, ALERT_AWS_REGION: '  zz-test-1\t' }, 'backup failed', factory);
    expect(factory).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ region: 'zz-test-1' }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('never sends a failure alert to a forbidden endpoint', async () => {
    const factory = vi.fn(() => ({ send: vi.fn().mockResolvedValue({}), destroy: vi.fn() }));
    await publishAlert({ ...alertEnv, BACKUP_REHEARSAL: 'false' }, 'backup failed', factory);
    expect(factory.mock.calls).toEqual([[expect.not.objectContaining({ endpoint: expect.anything() })]]);
  });

  it('propagates a final SDK failure instead of publishing a second alert', async () => {
    const send = vi.fn().mockRejectedValue(new Error('mock SNS error'));
    const destroy = vi.fn();
    await expect(publishAlert(alertEnv, 'backup failed', () => ({ send, destroy }))).rejects.toThrow('mock SNS error');
    expect(send).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('attempts a publish only once on a retryable SNS response', async () => {
    const received = vi.fn();
    const stub = createServer((request, response) => {
      received(request.method);
      request.resume();
      response.writeHead(503, { 'content-type': 'text/xml' });
      response.end('<ErrorResponse><Error><Code>ServiceUnavailable</Code><Message>test</Message></Error></ErrorResponse>');
    });
    stub.listen(0, '127.0.0.1');
    try {
      await once(stub, 'listening');
      const address = stub.address();
      if (!address || typeof address === 'string') throw new Error('test expected a TCP endpoint');
      await expect(publishAlert({ ...alertEnv, ALERT_SNS_ENDPOINT: `http://127.0.0.1:${address.port}` }, 'backup failed'))
        .rejects.toMatchObject({ $metadata: { attempts: 1 } });
      expect(received.mock.calls).toEqual([['POST']]);
    } finally {
      await new Promise<void>((resolve) => { stub.close(() => resolve()); });
    }
  });

  it('rejects without retrying when the response is lost after the request body arrives', async () => {
    const received = vi.fn();
    const stub = createServer((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => { body += chunk; });
      request.on('end', () => {
        received(request.method, body);
        response.destroy();
      });
    });
    stub.listen(0, '127.0.0.1');
    try {
      await once(stub, 'listening');
      const address = stub.address();
      if (!address || typeof address === 'string') throw new Error('test expected a TCP endpoint');
      await expect(publishAlert({ ...alertEnv, ALERT_SNS_ENDPOINT: `http://127.0.0.1:${address.port}` }, 'backup failed'))
        .rejects.toMatchObject({ $metadata: { attempts: 1 } });
      expect(received).toHaveBeenCalledExactlyOnceWith('POST', expect.stringContaining('Action=Publish'));
    } finally {
      await new Promise<void>((resolve) => { stub.close(() => resolve()); });
    }
  });

  it('aborts the entire publish after ten seconds even if the SDK has not settled', async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn().mockImplementation(() => new Promise<never>(() => undefined));
      const destroy = vi.fn();
      const result = expect(publishAlert(alertEnv, 'backup failed', () => ({ send, destroy }))).rejects.toThrow('SNS alert timed out');
      const { abortSignal } = send.mock.calls[0]?.[1] ?? {};
      await vi.advanceTimersByTimeAsync(9_999);
      expect(abortSignal?.aborted).toBe(false);
      expect(destroy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await result;
      expect(abortSignal?.aborted).toBe(true);
      expect(destroy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
