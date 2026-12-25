import { sql } from 'drizzle-orm';
import pg from 'pg';

import type { ChangeProposalBounds } from './change-proposal-bounds.js';
import type { Db } from './client.js';
import { waitForTestCondition } from './test-condition.js';

// Longer than any test may run, so no bound decides an outcome; finite, so a session an aborted test leaves behind still ends.
export const PATIENT_BOUNDS: Readonly<ChangeProposalBounds> = {
  lockWaitMs: 120_000,
  dryRunStatementMs: 120_000,
  approvalStatementMs: 120_000,
  notificationMs: 120_000,
};

const WAITING_SESSIONS = `select pid from pg_stat_activity
  where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`;

const SESSIONS_BLOCKED_BY = `select pid from pg_stat_activity
  where datname = current_database() and $1 = any(pg_blocking_pids(pid))`;

type BeforeEach = (hook: (context: { signal: AbortSignal }) => void) => void;

export const createLockWaitWatch = (beforeEach: BeforeEach) => {
  let signal = AbortSignal.abort(new Error('A lock wait can only be watched inside a test'));
  beforeEach((context) => { signal = context.signal; });

  const until = (condition: () => boolean | Promise<boolean>): Promise<void> => waitForTestCondition(signal, condition);

  const untilSessions = async (observer: pg.Client, count: number, statement: string, values: number[]): Promise<number[]> => {
    let pids: number[] = [];
    await until(async () => {
      pids = (await observer.query<{ pid: number }>(statement, values)).rows.map((row) => row.pid);
      return pids.length >= count;
    });
    return pids;
  };

  const untilBlockedBy = (observer: pg.Client, blockerPid: number, count = 1): Promise<number[]> =>
    untilSessions(observer, count, SESSIONS_BLOCKED_BY, [blockerPid]);

  const commitWhileBlocking = async <T>(
    database: { db: Db; url: string },
    writeFirst: (tx: Db) => Promise<unknown>,
    waitThenWrite: () => Promise<T>,
  ): Promise<T> => {
    const observer = new pg.Client({ connectionString: database.url });
    await observer.connect();
    try {
      const { waiting } = await database.db.transaction(async (tx) => {
        await writeFirst(tx);
        const [session] = await tx.select({ pid: sql<number>`pid` }).from(sql`(select pg_backend_pid() as pid) as backend`);
        if (session === undefined) throw new Error('Missing backend pid');
        const started = waitThenWrite();
        await Promise.race([
          untilBlockedBy(observer, session.pid),
          started.then((result) => { throw new Error(`Finished without waiting: ${JSON.stringify(result)}`); }),
        ]);
        return { waiting: started };
      });
      return await waiting;
    } finally {
      await observer.end();
    }
  };

  return {
    until,
    untilLockWaiters: async (observer: pg.Client, count: number): Promise<void> => { await untilSessions(observer, count, WAITING_SESSIONS, []); },
    untilBlockedBy,
    commitWhileBlocking,
  };
};
