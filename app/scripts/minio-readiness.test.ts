import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import {
  MINIO_READINESS_DEADLINE_MS,
  MINIO_READINESS_PATH,
  MINIO_READINESS_POLL_MS,
  MINIO_READINESS_PROBE_TIMEOUT_MS,
  pollUntilReady,
  probeMinioReadiness,
  type ReadinessClock,
  type ReadinessProbe,
} from './minio-readiness.js';

const fakeClock = (): ReadinessClock & { sleeps: number[]; advance: (milliseconds: number) => void } => {
  let current = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    advance: (milliseconds) => {
      current += milliseconds;
    },
    now: () => current,
    sleep: async (milliseconds) => {
      sleeps.push(milliseconds);
      current += milliseconds;
    },
  };
};

const scripted = (outcomes: (ReadinessProbe | Error)[]): (() => Promise<ReadinessProbe>) => {
  let index = 0;
  return async () => {
    const outcome = outcomes[Math.min(index, outcomes.length - 1)];
    index += 1;
    if (outcome === undefined) throw new Error('no scripted outcome');
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
};

describe('pollUntilReady', () => {
  it('resolves once the probe answers 200 after refused connections and 503s', async () => {
    const clock = fakeClock();
    const result = await pollUntilReady(
      scripted([
        new Error('connect ECONNREFUSED'),
        { status: 503, serverStatus: 'offline' },
        { status: 503, serverStatus: 'iam-offline' },
        { status: 200, serverStatus: undefined },
      ]),
      MINIO_READINESS_DEADLINE_MS,
      clock,
    );

    expect(result).toEqual({ ready: true });
    expect(clock.sleeps).toEqual([MINIO_READINESS_POLL_MS, MINIO_READINESS_POLL_MS, MINIO_READINESS_POLL_MS]);
  });

  it('stops at the deadline and reports the last probe outcome', async () => {
    const clock = fakeClock();
    const result = await pollUntilReady(
      scripted([new Error('connect ECONNREFUSED'), { status: 503, serverStatus: 'bucket-metadata-offline' }]),
      1000,
      clock,
    );

    expect(result).toEqual({
      ready: false,
      lastError: 'HTTP 503 (x-minio-server-status: bucket-metadata-offline)',
    });
    expect(clock.now()).toBe(1000);
  });

  it('reports a thrown probe error and an answer without a server status', async () => {
    const thrown = await pollUntilReady(scripted([new Error('socket hang up')]), 250, fakeClock());
    const plain = await pollUntilReady(scripted([{ status: 404, serverStatus: undefined }]), 250, fakeClock());

    expect(thrown).toEqual({ ready: false, lastError: 'Error: socket hang up' });
    expect(plain).toEqual({ ready: false, lastError: 'HTTP 404' });
  });

  it('gives each probe no more than the time left and ends at the deadline', async () => {
    const clock = fakeClock();
    const budgets: number[] = [];
    const result = await pollUntilReady(
      async (timeoutMs) => {
        budgets.push(timeoutMs);
        clock.advance(timeoutMs);
        throw new Error(`no answer within ${String(timeoutMs)} ms`);
      },
      MINIO_READINESS_PROBE_TIMEOUT_MS + 1000,
      clock,
    );

    expect(result).toEqual({ ready: false, lastError: 'Error: no answer within 750 ms' });
    expect(budgets).toEqual([MINIO_READINESS_PROBE_TIMEOUT_MS, 750]);
    expect(clock.sleeps).toEqual([MINIO_READINESS_POLL_MS, 0]);
    expect(clock.now()).toBe(MINIO_READINESS_PROBE_TIMEOUT_MS + 1000);
  });

  it('never probes when the deadline has already passed', async () => {
    const result = await pollUntilReady(scripted([{ status: 200, serverStatus: undefined }]), 0, fakeClock());

    expect(result).toEqual({ ready: false, lastError: 'no readiness probe completed before the deadline' });
  });
});

describe('probeMinioReadiness', () => {
  let server: Server | null = null;

  afterEach(async () => {
    const running = server;
    server = null;
    if (running !== null) await new Promise((resolve) => running.close(resolve));
  });

  const serve = async (handler: Parameters<typeof createServer>[1]): Promise<string> => {
    const started = createServer(handler);
    server = started;
    await new Promise<void>((resolve) => started.listen(0, '127.0.0.1', resolve));
    const address: AddressInfo | string | null = started.address();
    if (address === null || typeof address === 'string') throw new Error('no TCP address');
    return `http://127.0.0.1:${String(address.port)}`;
  };

  it('asks the cluster health path and returns the status with the server status header', async () => {
    const paths: (string | undefined)[] = [];
    const endpoint = await serve((request, response) => {
      paths.push(request.url);
      response.writeHead(503, { 'x-minio-server-status': 'iam-offline' });
      response.end();
    });

    await expect(probeMinioReadiness(endpoint)).resolves.toEqual({ status: 503, serverStatus: 'iam-offline' });
    expect(paths).toEqual([MINIO_READINESS_PATH]);
  });

  it('returns 200 without a server status once the cluster is initialized', async () => {
    const endpoint = await serve((_request, response) => {
      response.writeHead(200);
      response.end();
    });

    await expect(probeMinioReadiness(endpoint)).resolves.toEqual({ status: 200, serverStatus: undefined });
  });

  it('gives up on a server that accepts the connection and never answers', async () => {
    const endpoint = await serve(() => undefined);

    await expect(probeMinioReadiness(endpoint, 50)).rejects.toThrow(/within 50 ms/);
  });

  it('rejects when nothing listens', async () => {
    await expect(probeMinioReadiness('http://127.0.0.1:1')).rejects.toThrow(/ECONNREFUSED/);
  });
});

describe('MinIO e2e suites', () => {
  const suites = ['image-assets-e2e.ts', 'storage-e2e.ts'] as const;

  it('waits on the initialized signal, not on process liveness', () => {
    expect(MINIO_READINESS_PATH).toBe('/minio/health/cluster');
    for (const suite of suites) {
      const source = readFileSync(new URL(`./${suite}`, import.meta.url), 'utf8');
      const waitIndex = source.indexOf('await waitForMinioInitialized(');
      const aliasIndex = Math.max(source.indexOf("'alias',"), source.indexOf('mc alias set'));
      expect(source, suite).not.toMatch(/\/minio\/health\/(?:live|ready)/);
      expect(waitIndex, suite).toBeGreaterThan(-1);
      expect(source, suite).toContain('if (!readiness.ready)');
      expect(aliasIndex, suite).toBeGreaterThan(waitIndex);
    }
  });

  it('verifies the TLS server against the certificate the suite generates', () => {
    const probe = readFileSync(new URL('./minio-readiness.ts', import.meta.url), 'utf8');
    const tlsSuite = readFileSync(new URL('./image-assets-e2e.ts', import.meta.url), 'utf8');

    expect(probe).not.toContain('rejectUnauthorized');
    expect(tlsSuite).toContain("await waitForMinioInitialized(endpoint, readFileSync(certificatePath, 'utf8'))");
  });
});
