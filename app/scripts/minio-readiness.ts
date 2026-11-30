import type { IncomingMessage } from 'node:http';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';

// /live and /ready answer 200 while S3 calls still fail with XMinioServerNotInitialized;
// /cluster answers 200 only once the object layer, IAM and bucket metadata are initialized.
export const MINIO_READINESS_PATH = '/minio/health/cluster';
export const MINIO_READINESS_DEADLINE_MS = 60000;
export const MINIO_READINESS_POLL_MS = 250;
const PROBE_TIMEOUT_MS = 2000;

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
  probe: () => Promise<ReadinessProbe>,
  deadlineMs: number,
  clock: ReadinessClock,
): Promise<ReadinessResult> => {
  const deadline = clock.now() + deadlineMs;
  let lastError = 'no readiness probe completed before the deadline';
  while (clock.now() < deadline) {
    try {
      const outcome = await probe();
      if (outcome.status === 200) return { ready: true };
      lastError = describeProbe(outcome);
    } catch (cause) {
      lastError = String(cause);
    }
    await clock.sleep(MINIO_READINESS_POLL_MS);
  }
  return { ready: false, lastError };
};

export const probeMinioReadiness = (endpoint: string): Promise<ReadinessProbe> =>
  new Promise((resolve, reject) => {
    const url = new URL(MINIO_READINESS_PATH, endpoint);
    const onResponse = (response: IncomingMessage): void => {
      response.resume();
      const header = response.headers['x-minio-server-status'];
      resolve({
        status: response.statusCode ?? 0,
        serverStatus: Array.isArray(header) ? header.join(', ') : header,
      });
    };
    const request =
      url.protocol === 'https:'
        ? httpsGet(url, { rejectUnauthorized: false, timeout: PROBE_TIMEOUT_MS }, onResponse)
        : httpGet(url, { timeout: PROBE_TIMEOUT_MS }, onResponse);
    request.on('timeout', () => {
      request.destroy(new Error(`no answer from ${url.toString()} within ${String(PROBE_TIMEOUT_MS)} ms`));
    });
    request.on('error', reject);
  });

export const waitForMinioInitialized = (endpoint: string): Promise<ReadinessResult> =>
  pollUntilReady(() => probeMinioReadiness(endpoint), MINIO_READINESS_DEADLINE_MS, {
    now: Date.now,
    sleep,
  });
