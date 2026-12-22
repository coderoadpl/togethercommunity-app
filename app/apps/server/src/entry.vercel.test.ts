import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import deployment from '../../../vercel.json' with { type: 'json' };

const harness = vi.hoisted(() => {
  const app = { fetch: vi.fn(), get: vi.fn() };
  const deps = { auth: { flushAuthEmails: vi.fn() }, marker: 'deps' };
  const flush = vi.fn();
  const listener = vi.fn();
  const request = { marker: 'request' };
  const response = { marker: 'response' };
  return {
    app,
    deps,
    flush,
    listener,
    request,
    response,
    serveStatic: vi.fn(() => async () => undefined),
    completeFlush: vi.fn(),
    buildApp: vi.fn(() => app),
    createDeps: vi.fn(() => deps),
    getRequestListener: vi.fn(() => listener),
    loadEnv: vi.fn(() => ({ marker: 'env', PERSONALISATION_MAX_BYTES: 20 * 1024 * 1024 })),
    startServerObservability: vi.fn(() => flush),
  };
});

vi.mock('@hono/node-server', () => ({
  getRequestListener: harness.getRequestListener,
}));
vi.mock('@hono/node-server/serve-static', () => ({ serveStatic: harness.serveStatic }));
vi.mock('./app.js', () => ({ buildApp: harness.buildApp }));
vi.mock('./composition.js', () => ({ createDeps: harness.createDeps }));
vi.mock('./env.js', () => ({ loadEnv: harness.loadEnv }));
vi.mock('./observability.js', () => ({
  startServerObservability: harness.startServerObservability,
}));

const importEntry = () => import('./entry.vercel.js');

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('entry.vercel composition', () => {
  it('creates the request listener from app.fetch', async () => {
    await importEntry();

    expect(harness.getRequestListener).toHaveBeenCalledOnce();
    expect(harness.getRequestListener).toHaveBeenCalledWith(harness.app.fetch);
  });

  it('adds only an exact root fallback after server composition and bundles its document', async () => {
    await importEntry();
    expect(harness.serveStatic).toHaveBeenCalledWith({ path: 'dist/web/index.html' });
    expect(harness.app.get).toHaveBeenCalledExactlyOnceWith('/', expect.any(Function));
    expect(harness.buildApp.mock.invocationCallOrder[0]).toBeLessThan(harness.app.get.mock.invocationCallOrder[0] ?? 0);
    expect(deployment.functions['api/index.ts'].includeFiles).toBe('dist/web/index.html');
  });

  it('passes keepAlive into dependency composition for coalesced runs and background work', async () => {
    const entry = await importEntry();

    expect(harness.createDeps).toHaveBeenCalledOnce();
    expect(harness.createDeps).toHaveBeenCalledWith(
      { marker: 'env', PERSONALISATION_MAX_BYTES: 4 * 1024 * 1024 },
      { keepAlive: entry.keepAlive, trackBackgroundWork: entry.keepAlive },
    );
  });

  it('preserves a configured ceiling below the platform cap', async () => {
    harness.loadEnv.mockReturnValueOnce({ marker: 'env', PERSONALISATION_MAX_BYTES: 1024 });
    await importEntry();
    expect(harness.createDeps).toHaveBeenCalledWith(
      { marker: 'env', PERSONALISATION_MAX_BYTES: 1024 }, expect.anything(),
    );
  });

  it('does not throw when keepAlive runs outside a Vercel request context', async () => {
    vi.stubEnv('VERCEL', '1');
    const { keepAlive } = await importEntry();

    expect(() => { keepAlive(Promise.resolve()); }).not.toThrow();
  });

  it('awaits the observability flush when the listener rejects', async () => {
    const listenerError = new Error('listener failed');
    const flushResult = new Promise<undefined>((resolve) => {
      harness.completeFlush.mockImplementation(() => resolve(undefined));
    });
    harness.listener.mockRejectedValueOnce(listenerError);
    harness.flush.mockReturnValueOnce(flushResult);
    const { default: handler } = await importEntry();

    const result = Reflect.apply(handler, undefined, [harness.request, harness.response]);
    let settled = false;
    void result.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await vi.waitFor(() => {
      expect(harness.flush).toHaveBeenCalledOnce();
    });

    expect(harness.listener).toHaveBeenCalledWith(harness.request, harness.response);
    expect(settled).toBe(false);

    harness.completeFlush();
    await expect(result).rejects.toBe(listenerError);
  });

  it('drains pending auth emails before the observability flush', async () => {
    const calls: string[] = [];
    harness.deps.auth.flushAuthEmails.mockImplementationOnce(async () => {
      calls.push('auth');
    });
    harness.flush.mockImplementationOnce(async () => {
      calls.push('observability');
    });
    const { default: handler } = await importEntry();

    await Reflect.apply(handler, undefined, [harness.request, harness.response]);

    expect(calls).toEqual(['auth', 'observability']);
  });

  it('caps the auth email drain before flushing observability', async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      harness.deps.auth.flushAuthEmails.mockReturnValueOnce(new Promise(() => undefined));
      harness.flush.mockImplementationOnce(async () => {
        calls.push('observability');
      });
      const { default: handler } = await importEntry();

      const result = Reflect.apply(handler, undefined, [harness.request, harness.response]);
      await vi.advanceTimersByTimeAsync(25_000);

      await expect(result).resolves.toBeUndefined();
      expect(calls).toEqual(['observability']);
    } finally {
      vi.useRealTimers();
    }
  });
});
