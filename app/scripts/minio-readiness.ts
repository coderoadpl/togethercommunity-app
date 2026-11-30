import type { IncomingMessage } from 'node:http';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';

// /live and /ready answer 200 while S3 calls still fail with XMinioServerNotInitialized;
// /cluster answers 200 only once the object layer, IAM and bucket metadata are initialized.
export const MINIO_READINESS_PATH = '/minio/health/cluster';
export const MINIO_READINESS_DEADLINE_MS = 60000;
export const MINIO_READINESS_POLL_MS = 250;
export const MINIO_READINESS_PROBE_TIMEOUT_MS = 2000;

export interface ReadinessProbe {
  status: number;
  serverStatus: string | undefined;
}

export type ReadinessResult = { ready: true } | { ready: false; lastError: string };

export interface ReadinessClock {
  now: () => number;
  sleep: (milliseconds: number) => Promise<unknown>;
}

const describeProbe = (probe: ReadinessProbe): string =>
  probe.serverStatus === undefined
    ? `HTTP ${String(probe.status)}`
    : `HTTP ${String(probe.status)} (x-minio-server-status: ${probe.serverStatus})`;

export const pollUntilReady = async (
  probe: (timeoutMs: number) => Promise<ReadinessProbe>,
  deadlineMs: number,
  clock: ReadinessClock,
): Promise<ReadinessResult> => {
  const deadline = clock.now() + deadlineMs;
  let lastError = 'no readiness probe completed before the deadline';
  for (let remaining = deadlineMs; remaining > 0; remaining = deadline - clock.now()) {
    try {
      const outcome = await probe(Math.min(MINIO_READINESS_PROBE_TIMEOUT_MS, remaining));
      if (outcome.status === 200) return { ready: true };
      lastError = describeProbe(outcome);
    } catch (cause) {
      lastError = String(cause);
    }
    await clock.sleep(Math.min(MINIO_READINESS_POLL_MS, Math.max(0, deadline - clock.now())));
  }
  return { ready: false, lastError };
};

export const probeMinioReadiness = (
  endpoint: string,
  timeoutMs: number = MINIO_READINESS_PROBE_TIMEOUT_MS,
  certificateAuthority?: string,
): Promise<ReadinessProbe> =>
  new Promise((resolve, reject) => {
    const url = new URL(MINIO_READINESS_PATH, endpoint);
    const request =
      url.protocol === 'https:'
        ? httpsGet(url, certificateAuthority === undefined ? {} : { ca: certificateAuthority })
        : httpGet(url);
    const elapsed = setTimeout(() => {
      request.destroy(new Error(`no answer from ${url.toString()} within ${String(timeoutMs)} ms`));
    }, timeoutMs);
    request.on('response', (response: IncomingMessage) => {
      clearTimeout(elapsed);
      response.resume();
      const header = response.headers['x-minio-server-status'];
      resolve({
        status: response.statusCode ?? 0,
        serverStatus: Array.isArray(header) ? header.join(', ') : header,
      });
    });
    request.on('error', (cause) => {
      clearTimeout(elapsed);
      reject(cause);
    });
  });

export const waitForMinioInitialized = (endpoint: string, certificateAuthority?: string): Promise<ReadinessResult> =>
  pollUntilReady(
    (timeoutMs) => probeMinioReadiness(endpoint, timeoutMs, certificateAuthority),
    MINIO_READINESS_DEADLINE_MS,
    { now: Date.now, sleep },
  );
