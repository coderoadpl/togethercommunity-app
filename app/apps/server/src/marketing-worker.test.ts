import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const INTERVAL_MS = 60_000;

const harness = vi.hoisted(() => {
  const tick = vi.fn<(trigger: string) => Promise<unknown>>();
  return {
    tick,
    createDeps: vi.fn(() => ({ marketing: { dispatchScheduledMarketing: tick } })),
    loadEnv: vi.fn(async () => ({ MARKETING_WORKER_INTERVAL_MS: 60_000 })),
  };
});

vi.mock('./composition.js', () => ({ createDeps: harness.createDeps }));
vi.mock('./env.js', () => ({ loadEnv: harness.loadEnv }));

const recipient = 'reader@example.test';

const deadlock = () => new Error(
  `Failed query: update "marketing_email_outbox" set "state" = $1 where "email" = $2\nparams: claimed,${recipient}`,
  { cause: Object.assign(new Error('deadlock detected'), { code: '40P01' }) },
);

const after = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

let logged: string[];
let signalHandlers: Map<string | symbol, () => void>;

const startWorker = async (firstTick: () => Promise<unknown>) => {
  const outcome = vi.fn<(reason: string) => void>();
  await new Promise<void>((firstTickStarted) => {
    harness.tick.mockImplementationOnce(() => {
      firstTickStarted();
      return firstTick();
    });
    void import('./marketing-worker.js').catch((error: unknown) => {
      outcome(error instanceof Error ? error.message : String(error));
    });
  });
  await vi.advanceTimersByTimeAsync(0);
  return outcome;
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  harness.tick.mockReset().mockResolvedValue({ ok: true, value: {} });
  logged = [];
  signalHandlers = new Map();
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    logged.push(String(chunk));
    return true;
  });
  vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${String(code)}`); });
  vi.spyOn(process, 'once').mockImplementation((event: string | symbol, handler: () => void) => {
    signalHandlers.set(event, handler);
    return process;
  });
});

afterEach(async () => {
  signalHandlers.get('SIGTERM')?.();
  await vi.advanceTimersByTimeAsync(INTERVAL_MS);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('standalone marketing worker', () => {
  it('keeps running after a tick throws, logs the failure once and ticks again after the interval', async () => {
    const outcome = await startWorker(() => Promise.reject(deadlock()));

    expect(outcome).not.toHaveBeenCalled();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/^\[marketing-worker\] tick failed: .*deadlock detected.*40P01.*\n$/);
    expect(logged[0]).not.toContain(recipient);

    await vi.advanceTimersByTimeAsync(INTERVAL_MS - 1);
    expect(harness.tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.tick).toHaveBeenCalledTimes(2);
    expect(logged).toHaveLength(1);
  });

  it('waits the whole interval after each throw, even when the failed tick outlasted it', async () => {
    const failSlowly = async () => {
      await after(INTERVAL_MS * 2);
      throw deadlock();
    };
    await startWorker(failSlowly);
    harness.tick.mockImplementation(failSlowly);

    for (const ticks of [1, 2, 3]) {
      await vi.advanceTimersByTimeAsync(INTERVAL_MS * 2);
      expect(logged).toHaveLength(ticks);
      await vi.advanceTimersByTimeAsync(INTERVAL_MS - 1);
      expect(harness.tick).toHaveBeenCalledTimes(ticks);
      await vi.advanceTimersByTimeAsync(1);
      expect(harness.tick).toHaveBeenCalledTimes(ticks + 1);
    }
  });

  it('starts the next tick at once when a tick that returned outlasted the interval', async () => {
    await startWorker(() => after(INTERVAL_MS));

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(harness.tick).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['SIGTERM', 'returned', () => Promise.resolve()],
    ['SIGINT', 'threw', () => Promise.reject(deadlock())],
  ])('ends on %s without waiting out the interval after a tick that %s', async (signal, _outcome, firstTick) => {
    const outcome = await startWorker(firstTick);

    signalHandlers.get(signal)?.();
    await vi.advanceTimersByTimeAsync(0);

    expect(outcome).toHaveBeenCalledExactlyOnceWith('exit 0');
    expect(harness.tick).toHaveBeenCalledTimes(1);
  });

  it('lets a running tick settle before it ends on a stop request', async () => {
    const outcome = await startWorker(async () => {
      await after(5_000);
      throw deadlock();
    });

    signalHandlers.get('SIGTERM')?.();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(outcome).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(outcome).toHaveBeenCalledExactlyOnceWith('exit 0');
    expect(logged).toHaveLength(1);
    expect(harness.tick).toHaveBeenCalledTimes(1);
  });
});
