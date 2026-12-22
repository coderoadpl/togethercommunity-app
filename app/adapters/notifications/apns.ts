import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { connect, constants, type ClientHttp2Session } from 'node:http2';

import type { OrderPaidPushPayload, PushDevice, PushDeviceEnvironment } from '#core/domain/index.js';
import type { PushDeliveryOutcome, PushSenderPort } from '#core/server/index.js';

export interface ApnsCredentials {
  keyId: string;
  teamId: string;
  privateKeyP8: string;
}

export interface ApnsSenderOptions {
  credentials: ApnsCredentials | undefined;
  bundleId?: string | undefined;
  nowMs?: () => number;
  origins?: Readonly<Record<PushDeviceEnvironment, string>>;
  requestTimeoutMs?: number;
  log?: ((message: string) => void) | undefined;
}

const APNS_ORIGINS: Readonly<Record<PushDeviceEnvironment, string>> = {
  sandbox: 'https://api.sandbox.push.apple.com',
  production: 'https://api.push.apple.com',
};

/** Apple rejects provider tokens older than an hour and throttles refreshes more often than every 20 minutes. */
export const APNS_TOKEN_LIFETIME_MS = 50 * 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const IDLE_SESSION_TIMEOUT_MS = 5 * 60 * 1000;

const base64Url = (value: Buffer | string): string => Buffer.from(value).toString('base64url');

const PEM_HEADER = '-----BEGIN';

export const decodeApnsPrivateKey = (value: string): KeyObject => {
  const trimmed = value.trim();
  const pem = trimmed.startsWith(PEM_HEADER) ? trimmed : Buffer.from(trimmed, 'base64').toString('utf8');
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('APNS_KEY_P8 must be a P-256 (ES256) private key');
  }
  return key;
};

export const signApnsProviderToken = (key: KeyObject, keyId: string, teamId: string, issuedAtSeconds: number): string => {
  const header = base64Url(JSON.stringify({ alg: 'ES256', kid: keyId }));
  const claims = base64Url(JSON.stringify({ iss: teamId, iat: issuedAtSeconds }));
  const signingInput = `${header}.${claims}`;
  const signature = sign('sha256', Buffer.from(signingInput), { key, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${base64Url(signature)}`;
};

const createProviderTokenCache = (credentials: ApnsCredentials, key: KeyObject, nowMs: () => number) => {
  let cached: { token: string; issuedAtMs: number } | undefined;
  return {
    current: (): string => {
      const now = nowMs();
      if (cached === undefined || now - cached.issuedAtMs >= APNS_TOKEN_LIFETIME_MS || now < cached.issuedAtMs) {
        cached = { token: signApnsProviderToken(key, credentials.keyId, credentials.teamId, Math.floor(now / 1000)), issuedAtMs: now };
      }
      return cached.token;
    },
    invalidate: (): void => {
      cached = undefined;
    },
  };
};

const createSessionPool = () => {
  const sessions = new Map<string, ClientHttp2Session>();
  const forget = (origin: string, session: ClientHttp2Session): void => {
    if (sessions.get(origin) === session) sessions.delete(origin);
  };
  return {
    get: (origin: string): ClientHttp2Session => {
      const existing = sessions.get(origin);
      if (existing !== undefined && !existing.closed && !existing.destroyed) return existing;
      const session = connect(origin);
      session.setTimeout(IDLE_SESSION_TIMEOUT_MS, () => session.close());
      session.on('error', () => forget(origin, session));
      session.on('goaway', () => forget(origin, session));
      session.on('close', () => forget(origin, session));
      session.unref();
      sessions.set(origin, session);
      return session;
    },
    discard: (origin: string): void => {
      const session = sessions.get(origin);
      if (session === undefined) return;
      sessions.delete(origin);
      session.destroy();
    },
  };
};

interface ApnsResponse {
  status: number;
  reason: string | undefined;
}

const REASON_PATTERN = /"reason"\s*:\s*"([A-Za-z]+)"/;

const reasonOf = (body: string): string | undefined => REASON_PATTERN.exec(body)?.[1];

const MAX_RESPONSE_BODY_CHARS = 4096;

const postNotification = (
  session: ClientHttp2Session,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
): Promise<ApnsResponse> => new Promise((resolve, reject) => {
  const stream = session.request({ ':method': 'POST', ...headers });
  let status = 0;
  let responseBody = '';
  const settle = (outcome: () => void): void => {
    clearTimeout(deadline);
    outcome();
  };
  const abort = (message: string): void => settle(() => {
    stream.close(constants.NGHTTP2_CANCEL);
    reject(new Error(message));
  });
  const deadline = setTimeout(() => abort(`APNs request timed out after ${timeoutMs} ms`), timeoutMs);
  stream.setEncoding('utf8');
  stream.on('response', (responseHeaders) => {
    status = responseHeaders[':status'] ?? 0;
  });
  stream.on('data', (chunk: string) => {
    responseBody += chunk;
    if (responseBody.length > MAX_RESPONSE_BODY_CHARS) abort(`APNs response body exceeded ${MAX_RESPONSE_BODY_CHARS} characters`);
  });
  stream.on('end', () => settle(() => resolve({ status, reason: reasonOf(responseBody) })));
  stream.on('error', (error) => settle(() => reject(error)));
  stream.end(body);
});

const STALE_TOKEN_REASONS: ReadonlySet<string> = new Set(['BadDeviceToken', 'Unregistered']);
const PROVIDER_TOKEN_REASONS: ReadonlySet<string> = new Set(['ExpiredProviderToken', 'InvalidProviderToken']);

const outcomeOf = (response: ApnsResponse): PushDeliveryOutcome => {
  if (response.status === 200) return 'delivered';
  if (response.status === 410) return 'unregistered';
  if (response.status === 400 && response.reason !== undefined && STALE_TOKEN_REASONS.has(response.reason)) return 'unregistered';
  return 'failed';
};

const unconfiguredSender = (bundleId: string | undefined): PushSenderPort => ({
  configured: false,
  acceptsBundleId: (candidate) => bundleId === undefined || candidate === bundleId,
  send: () => Promise.resolve('failed'),
});

const shortToken = (token: string): string => `${token.slice(0, 8)}…`;

export const createApnsSender = (options: ApnsSenderOptions): PushSenderPort => {
  const log = options.log ?? (() => undefined);
  const { credentials, bundleId } = options;
  if (credentials === undefined) {
    log('[apns] APNS_KEY_ID, APNS_TEAM_ID and APNS_KEY_P8 are not set; paid-order push notifications are disabled');
    return unconfiguredSender(bundleId);
  }
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const origins = options.origins ?? APNS_ORIGINS;
  const providerToken = createProviderTokenCache(credentials, decodeApnsPrivateKey(credentials.privateKeyP8), options.nowMs ?? Date.now);
  const sessions = createSessionPool();
  const acceptsBundleId = (candidate: string): boolean => bundleId === undefined || candidate === bundleId;

  const send = async (
    device: Pick<PushDevice, 'token' | 'environment' | 'bundleId'>,
    payload: OrderPaidPushPayload,
  ): Promise<PushDeliveryOutcome> => {
    if (!acceptsBundleId(device.bundleId)) return 'failed';
    const origin = origins[device.environment];
    try {
      const response = await postNotification(sessions.get(origin), {
        ':path': `/3/device/${device.token}`,
        authorization: `bearer ${providerToken.current()}`,
        'apns-topic': bundleId ?? device.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'content-type': 'application/json',
      }, JSON.stringify(payload), requestTimeoutMs);
      if (response.status === 403 && response.reason !== undefined && PROVIDER_TOKEN_REASONS.has(response.reason)) {
        providerToken.invalidate();
      }
      const outcome = outcomeOf(response);
      if (outcome === 'failed') {
        log(`[apns] delivery to ${shortToken(device.token)} failed with status ${response.status} (${response.reason ?? 'no reason'})`);
      }
      return outcome;
    } catch (error) {
      sessions.discard(origin);
      log(`[apns] delivery to ${shortToken(device.token)} failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      return 'failed';
    }
  };

  return { configured: true, acceptsBundleId, send };
};
