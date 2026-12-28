import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import type { Db } from './client.js';
import * as schema from './schema.js';

interface PgTimeouts {
  statementMs: number;
  lockMs: number;
}

export const withSweepTimeoutProbe = async <T>(
  signal: AbortSignal,
  connectionString: string,
  matches: (query: string) => boolean,
  run: (db: Db) => Promise<T>,
): Promise<{ outcome: T; timeouts: PgTimeouts[] }> => {
  const client = new pg.Client({ connectionString });
  const samples: Array<Promise<{ timeouts: PgTimeouts[] } | { error: unknown }>> = [];
  const db = drizzle(client, { schema, logger: { logQuery(query) {
    if (!matches(query)) return;
    samples.push(client.query<PgTimeouts>(`select
      (select setting::int from pg_settings where name = 'statement_timeout') as "statementMs",
      (select setting::int from pg_settings where name = 'lock_timeout') as "lockMs"`)
      .then(({ rows }) => ({ timeouts: rows }), (error: unknown) => ({ error })));
  } } });
  await client.connect();
  const running = Promise.resolve().then(() => run(db));
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  try {
    const outcome = await Promise.race([running, aborted]);
    const timeouts = (await Promise.all(samples)).flatMap((sample) => {
      if ('error' in sample) throw sample.error;
      return sample.timeouts;
    });
    return { outcome, timeouts };
  } finally {
    await Promise.allSettled([client.end(), running]);
  }
};
