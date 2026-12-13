import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { publishAlert, s3Reader, s3Writer } from './cloud.js';
import type { Settings } from './contracts.js';

const settings: Settings = {
  bucket: 'fake-backup-bucket', region: 'test-region', prefix: 'ovh', coreTables: ['tenants'],
  accessKeyId: 'fake-access-id', secretAccessKey: 'fake-access-secret', endpoint: undefined,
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
    expect(await collect(reader.list())).toEqual([{ key, size: 4, modified }]);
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
      Bucket: settings.bucket, Key: key, Body: 'sample', ContentLength: 6, ChecksumAlgorithm: 'SHA256', ChecksumSHA256: 'sha256-base64',
    } }), { abortSignal: signal });
    expect(send.mock.calls[0]?.[0].constructor.name).toBe('PutObjectCommand');
  });
});

describe('SNS alert', () => {
  const alertEnv = {
    ALERT_SMS_PHONE: 'fake-phone-for-mock', ALERT_AWS_ACCESS_KEY_ID: 'fake-sns-id', ALERT_AWS_SECRET_ACCESS_KEY: 'fake-sns-secret',
    ALERT_SNS_ENDPOINT: 'http://sns.example.invalid',
  };

  it('publishes directly to the configured SMS number with separate SNS credentials', async () => {
    const send = vi.fn().mockResolvedValue({});
    const destroy = vi.fn();
    const factory = vi.fn(() => ({ send, destroy }));
    await publishAlert(alertEnv, 'backup failed', factory);
    expect(factory).toHaveBeenCalledExactlyOnceWith({
      region: 'eu-central-1', credentials: { accessKeyId: 'fake-sns-id', secretAccessKey: 'fake-sns-secret' },
      endpoint: alertEnv.ALERT_SNS_ENDPOINT, maxAttempts: 1,
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: {
      PhoneNumber: alertEnv.ALERT_SMS_PHONE, Message: 'backup failed',
      MessageAttributes: { 'AWS.SNS.SMS.SMSType': { DataType: 'String', StringValue: 'Transactional' } },
    } }), { abortSignal: expect.any(AbortSignal) });
    expect(send.mock.calls[0]?.[0].constructor.name).toBe('PublishCommand');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('does not retry silently when sending the SMS fails', async () => {
    const send = vi.fn().mockRejectedValue(new Error('mock SNS error'));
    const destroy = vi.fn();
    await expect(publishAlert(alertEnv, 'backup failed', () => ({ send, destroy }))).rejects.toThrow('mock SNS error');
    expect(send).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});
