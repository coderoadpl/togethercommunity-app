import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { loadEnv } from './env.js';
import { forwardedPathNotFound } from './forwarded-paths.js';
import {
  applyConnectionTimeouts,
  createPendingWork,
  createSignalHandler,
  drainable,
  shutdownGracefully,
  startBackgroundTickers,
  trackRequests,
} from './graceful-shutdown.js';
import { SHUTDOWN_DRAIN_TIMEOUT_MS, SHUTDOWN_RELEASE_TIMEOUT_MS } from './node-server-limits.js';

export const startAuthE2eLoopback = async (): Promise<void> => {
  const env = await loadEnv();
  const database = new URL(env.DATABASE_URL);
  const appUrl = new URL(env.APP_BASE_URL);
  if (env.NODE_ENV !== 'test' || env.APP_ENV !== undefined || env.INTERNAL_PORT !== undefined
    || database.protocol !== 'postgres:' || database.hostname !== '127.0.0.1' || database.port === ''
    || database.search !== '' || database.hash !== '' || !/^\/together_auth_e2e_[a-f0-9]{16}$/u.test(database.pathname)
    || env.WEB_DIST_DIR !== `dist${database.pathname}` || env.APP_BASE_DOMAIN !== 'localhost'
    || !appUrl.hostname.endsWith('.localhost') || env.APP_BASE_URL !== `http://${appUrl.hostname}:${String(env.PORT)}`) {
    throw new Error('Invalid loopback auth E2E configuration');
  }

  const work = createPendingWork();
  const deps = createDeps(env, { keepAlive: work.track, trackBackgroundWork: work.track });
  const app = buildApp(deps);
  app.use('*', serveStatic({ root: env.WEB_DIST_DIR }));
  app.get('*', forwardedPathNotFound);
  app.get('*', serveStatic({ path: `${env.WEB_DIST_DIR}/index.html` }));

  const server = serve({ fetch: trackRequests(app.fetch, work), port: env.PORT, hostname: '127.0.0.1' });
  applyConnectionTimeouts(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', () => {
      const address = server.address();
      if (address === null || typeof address === 'string' || address.family !== 'IPv4'
        || address.address !== '127.0.0.1' || address.port !== env.PORT) {
        server.close();
        reject(new Error('Auth E2E listener did not bind to the configured IPv4 loopback'));
        return;
      }
      resolve();
    });
  });
  process.stdout.write('auth-e2e: verified loopback listener\n');

  const log = (line: string): void => { process.stderr.write(`${line}\n`); };
  const shutdown = createSignalHandler(() => shutdownGracefully({
    servers: [drainable(server)],
    tickers: startBackgroundTickers([]),
    work,
    release: [
      { name: 'auth e-mail flush', run: () => deps.auth.flushAuthEmails() },
      { name: 'database connections', run: () => deps.close() },
    ],
    drainTimeoutMs: SHUTDOWN_DRAIN_TIMEOUT_MS,
    releaseTimeoutMs: SHUTDOWN_RELEASE_TIMEOUT_MS,
    log,
  }).then(() => process.exit(0), () => process.exit(1)), log);
  const onSignal = (signal: NodeJS.Signals): void => { void shutdown(signal); };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
};
