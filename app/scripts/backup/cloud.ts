import { createReadStream } from 'node:fs';
import { Readable, addAbortSignal } from 'node:stream';

import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { PublishCommand, SNSClient, type SNSClientConfig } from '@aws-sdk/client-sns';

import { AWS_REGION, BackupFailure, optional, rehearsalEndpoint, required } from './contracts.js';
import type { Env, Reader, Settings, Writer } from './contracts.js';

export function disableSharedAwsConfig(env: NodeJS.ProcessEnv): void {
  env['AWS_CONFIG_FILE'] = '/dev/null';
  env['AWS_SHARED_CREDENTIALS_FILE'] = '/dev/null';
}

export function s3Client(settings: Settings): S3Client {
  return new S3Client({
    region: settings.region,
    credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
    ...(settings.endpoint ? { endpoint: settings.endpoint, forcePathStyle: true } : {}),
    ignoreConfiguredEndpointUrls: true,
    maxAttempts: 1,
  });
}

async function s3Request<T>(action: string, send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch {
    throw new BackupFailure(`S3 ${action} failed`);
  }
}

function preconditionFailed(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'PreconditionFailed') return true;
  if (!('$metadata' in error)) return false;
  const metadata = error.$metadata;
  return typeof metadata === 'object' && metadata !== null && 'httpStatusCode' in metadata && metadata.httpStatusCode === 412;
}

export function s3Writer(settings: Settings, client: Pick<S3Client, 'send'>, signal: AbortSignal): Writer {
  return {
    async put(key, body, checksum) {
      signal.throwIfAborted();
      const upload = 'path' in body ? addAbortSignal(signal, createReadStream(body.path)) : body.text;
      try {
        const result = await client.send(new PutObjectCommand({
          Bucket: settings.bucket, Key: key, IfNoneMatch: '*',
          Body: upload,
          ContentLength: 'text' in body ? Buffer.byteLength(body.text) : body.size,
          ChecksumAlgorithm: 'SHA256', ChecksumSHA256: checksum,
        }), { abortSignal: signal });
        return result.ChecksumSHA256;
      } catch (error) {
        if (preconditionFailed(error)) throw new BackupFailure('S3 backup object already exists');
        throw new BackupFailure('S3 upload failed');
      } finally {
        if (typeof upload !== 'string') upload.destroy();
      }
    },
  };
}

export function s3Reader(settings: Settings, client: Pick<S3Client, 'send'>, signal: AbortSignal): Reader {
  return {
    async *list() {
      let token: string | undefined;
      const tokens = new Set<string>();
      do {
        signal.throwIfAborted();
        const page = await s3Request('listing', () => client.send(new ListObjectsV2Command({
          Bucket: settings.bucket, Prefix: `${settings.prefix}/`, ContinuationToken: token,
        }), { abortSignal: signal }));
        for (const object of page.Contents ?? []) {
          if (!object.Key || object.Size === undefined || !Number.isSafeInteger(object.Size) || object.Size < 0) {
            throw new BackupFailure('S3 returned invalid backup object metadata');
          }
          yield { key: object.Key, size: object.Size };
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
        if (page.IsTruncated && (!token || tokens.has(token))) throw new BackupFailure('S3 listing did not paginate correctly');
        if (token) tokens.add(token);
      } while (token);
    },
    async get(key) {
      signal.throwIfAborted();
      const { Body } = await s3Request('download', () => client.send(new GetObjectCommand({
        Bucket: settings.bucket, Key: key,
      }), { abortSignal: signal }));
      if (!(Body instanceof Readable)) throw new BackupFailure('S3 returned no readable object body');
      return addAbortSignal(signal, Body);
    },
  };
}

const DEFAULT_ALERT_REGION = 'eu-central-1';
type AlertWarning = { level: 'warn'; event: 'invalid-alert-region'; region: string };

export async function publishAlert(
  env: Env, message: string, log: (event: AlertWarning) => void,
  createClient: (config: SNSClientConfig) => Pick<SNSClient, 'send' | 'destroy'> = (config) => new SNSClient(config),
): Promise<void> {
  const configuredRegion = optional(env, 'ALERT_AWS_REGION');
  const region = configuredRegion && AWS_REGION.test(configuredRegion) ? configuredRegion : DEFAULT_ALERT_REGION;
  if (configuredRegion && region !== configuredRegion) log({ level: 'warn', event: 'invalid-alert-region', region });
  const phone = required(env, 'ALERT_SMS_PHONE');
  const endpoint = rehearsalEndpoint(env, 'ALERT_SNS_ENDPOINT');
  const client = createClient({
    region,
    credentials: {
      accessKeyId: required(env, 'ALERT_AWS_ACCESS_KEY_ID'),
      secretAccessKey: required(env, 'ALERT_AWS_SECRET_ACCESS_KEY'),
    },
    ...(endpoint ? { endpoint } : {}),
    ignoreConfiguredEndpointUrls: true,
    maxAttempts: 3,
    retryMode: 'standard',
  });
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new BackupFailure('SNS alert timed out')), 10_000);
  const timedOut = new Promise<never>((_, reject) => {
    deadline.signal.addEventListener('abort', () => reject(deadline.signal.reason), { once: true });
  });
  try {
    const publish = client.send(new PublishCommand({
      PhoneNumber: phone,
      Message: message,
      MessageAttributes: { 'AWS.SNS.SMS.SMSType': { DataType: 'String', StringValue: 'Transactional' } },
    }), { abortSignal: deadline.signal });
    await Promise.race([publish, timedOut]);
  } finally {
    clearTimeout(timer);
    client.destroy();
  }
}
