import { safeLogMessage, serializeErrorChain } from '#core/server/log-safety.js';

import { createDeps } from './composition.js';
import { loadEnv } from './env.js';

const env = await loadEnv();
const deps = createDeps(env);
let stopped = false;
let endSleep = (): void => undefined;

const stop = (): void => {
  stopped = true;
  endSleep();
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
  endSleep = resolve;
  setTimeout(resolve, ms);
});

const runTick = async (): Promise<'returned' | 'threw'> => {
  try {
    const result = await deps.marketing?.dispatchScheduledMarketing('manual');
    if (result !== undefined && !result.ok) process.stderr.write(`${safeLogMessage(result.error.message)}\n`);
    return 'returned';
  } catch (error) {
    process.stderr.write(`[marketing-worker] tick failed: ${serializeErrorChain(error)}\n`);
    return 'threw';
  }
};

process.once('SIGTERM', stop);
process.once('SIGINT', stop);
while (!stopped) {
  const startedAt = Date.now();
  const outcome = await runTick();
  if (stopped) break;
  const elapsed = outcome === 'threw' ? 0 : Date.now() - startedAt;
  const delay = Math.max(0, env.MARKETING_WORKER_INTERVAL_MS - elapsed);
  if (delay > 0) await sleep(delay);
}
process.exit(0);
