import type { HttpBindings, ServerType } from '@hono/node-server';

import { safeErrorMessage } from '#core/server/log-safety.js';

import type { Env } from './env.js';
import { SERVER_HEADERS_TIMEOUT_MS, SERVER_KEEP_ALIVE_TIMEOUT_MS } from './node-server-limits.js';

export interface BackgroundTicker {
  intervalMs: number;
  run(): Promise<void>;
}

export interface BackgroundTickers {
  stop(): Promise<void>;
}

export const selectBackgroundTickers = (
  nodeEnv: Env['NODE_ENV'],
  enabled: Env['NODE_BACKGROUND_TICKERS_ENABLED'],
  tickers: readonly BackgroundTicker[],
): readonly BackgroundTicker[] => nodeEnv === 'test' || enabled === 'false' ? [] : tickers;

export const startBackgroundTickers = (tickers: readonly BackgroundTicker[]): BackgroundTickers => {
  const inFlight = new Set<Promise<void>>();
  const timers = tickers.map((ticker) => setInterval(() => {
    const running: Promise<void> = ticker.run()
      .catch(() => undefined)
      .finally(() => {
        inFlight.delete(running);
      });
    inFlight.add(running);
  }, ticker.intervalMs).unref());
  return {
    stop: async () => {
      for (const timer of timers) clearInterval(timer);
      await Promise.all(inFlight);
    },
  };
};

export interface PendingWork {
  track(task: Promise<unknown>): void;
  settled(): Promise<void>;
}

export const createPendingWork = (): PendingWork => {
  const pending = new Set<Promise<void>>();
  return {
    track: (task) => {
      const tracked: Promise<void> = task
        .then(() => undefined, () => undefined)
        .finally(() => {
          pending.delete(tracked);
        });
      pending.add(tracked);
    },
    settled: async () => {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
};

export const trackRequests = <Args extends unknown[], Result>(
  fetch: (...args: Args) => Result,
  work: PendingWork,
): ((...args: Args) => Result) => (...args) => {
  const response = fetch(...args);
  work.track(Promise.resolve(response));
  return response;
};

export const applyConnectionTimeouts = (server: ServerType): void => {
  if (!('keepAliveTimeout' in server)) return;
  server.keepAliveTimeout = SERVER_KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = SERVER_HEADERS_TIMEOUT_MS;
};

export interface DrainableServer {
  server: ServerType;
  stopReusingConnections(): void;
}

type Outgoing = HttpBindings['outgoing'];
type Connection = HttpBindings['incoming']['socket'];

export const drainable = (server: ServerType): DrainableServer => {
  if (!('closeIdleConnections' in server)) return { server, stopReusingConnections: () => undefined };
  const unanswered = new Map<Connection, Set<Outgoing>>();
  let draining = false;
  const closeAfter = (response: Outgoing): void => {
    if (!response.headersSent) response.shouldKeepAlive = false;
    response.once('finish', () => {
      server.closeIdleConnections();
    });
  };
  const refuse = (response: Outgoing): void => {
    response.shouldKeepAlive = false;
    response.statusCode = 503;
    response.end();
  };
  const remember = (socket: Connection, response: Outgoing): void => {
    const responses = unanswered.get(socket) ?? new Set<Outgoing>();
    if (!unanswered.has(socket)) {
      unanswered.set(socket, responses);
      socket.once('close', () => {
        unanswered.delete(socket);
      });
    }
    responses.add(response);
    const forget = (): void => {
      responses.delete(response);
    };
    response.once('finish', forget);
    response.once('close', forget);
  };
  const handlers = server.listeners('request');
  server.removeAllListeners('request');
  server.on('request', (request, response) => {
    const earlier = unanswered.get(request.socket);
    // Draining closes this connection after the earlier response, so a pipelined answer could never be delivered.
    if (draining && earlier !== undefined && earlier.size > 0) {
      refuse(response);
      return;
    }
    remember(request.socket, response);
    if (draining) closeAfter(response);
    for (const handler of handlers) Reflect.apply(handler, server, [request, response]);
  });
  return {
    server,
    stopReusingConnections: () => {
      draining = true;
      for (const responses of unanswered.values()) {
        const last = [...responses].at(-1);
        if (last !== undefined) closeAfter(last);
      }
    },
  };
};

export const createSignalHandler = (
  shutdown: () => Promise<void>,
  log: (line: string) => void,
): ((signal: NodeJS.Signals) => Promise<void>) => {
  let running: Promise<void> | undefined;
  return (signal) => {
    if (running !== undefined) {
      log(`[shutdown] ${signal} received again; still draining`);
      return running;
    }
    log(`[shutdown] ${signal} received; draining`);
    running = shutdown();
    return running;
  };
};

export interface ShutdownPlan {
  servers: readonly DrainableServer[];
  tickers: BackgroundTickers;
  work: PendingWork;
  release: readonly { name: string; run(): Promise<void> }[];
  drainTimeoutMs: number;
  releaseTimeoutMs: number;
  log(line: string): void;
}

const closeServer = ({ server, stopReusingConnections }: DrainableServer): Promise<void> =>
  new Promise((resolve) => {
    stopReusingConnections();
    server.close(() => {
      resolve();
    });
    if ('closeIdleConnections' in server) server.closeIdleConnections();
  });

const withinDeadline = async <T>(work: Promise<T>, timeoutMs: number): Promise<T | 'timeout'> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
          resolve('timeout');
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

export const shutdownGracefully = async (plan: ShutdownPlan): Promise<void> => {
  const serversClosed = Promise.all(plan.servers.map(closeServer));
  const drained = await withinDeadline(
    Promise.all([serversClosed, plan.tickers.stop()]).then(() => plan.work.settled()),
    plan.drainTimeoutMs,
  );
  if (drained === 'timeout') {
    plan.log(`[shutdown] work still running after ${String(plan.drainTimeoutMs)} ms; closing remaining connections`);
    for (const { server } of plan.servers) {
      if ('closeAllConnections' in server) server.closeAllConnections();
    }
  }
  for (const step of plan.release) {
    const released = await withinDeadline(
      step.run().then(() => 'done' as const, (cause: unknown) => cause),
      plan.releaseTimeoutMs,
    );
    if (released === 'timeout') plan.log(`[shutdown] ${step.name} did not finish within ${String(plan.releaseTimeoutMs)} ms`);
    else if (released !== 'done') plan.log(`[shutdown] ${step.name} failed: ${safeErrorMessage(released)}`);
  }
};
