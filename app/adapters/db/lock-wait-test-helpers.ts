import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import type { ChangeProposalBounds } from './change-proposal-bounds.js';
import type { Db } from './client.js';
import * as schema from './schema.js';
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

  const repeatableReadWaiter = async <T>(
    connectionString: string,
    uncommitted: (tx: Db) => Promise<unknown>,
    waiting: (db: Db) => Promise<T>,
  ): Promise<T> => {
    const holder = new pg.Client({ connectionString });
    const observer = new pg.Client({ connectionString });
    const pool = new pg.Pool({ connectionString, options: '-c default_transaction_isolation=repeatable\\ read' });
    try {
      await Promise.all([holder.connect(), observer.connect()]);
      const holderPid = (await holder.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid;
      if (holderPid === undefined) throw new Error('The holding session has no process id');
      const settled = await drizzle(holder, { schema }).transaction(async (tx) => {
        await uncommitted(tx);
        const outcome = Promise.allSettled([waiting(drizzle(pool, { schema }))]);
        await Promise.race([
          untilBlockedBy(observer, holderPid),
          outcome.then(([result]) => { throw new Error('The operation ended without waiting', { cause: result }); }),
        ]);
        return { outcome };
      }, { isolationLevel: 'read committed' });
      const [result] = await settled.outcome;
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    } finally {
      await Promise.all([holder.end(), observer.end(), pool.end()]);
    }
  };

  return {
    until,
    repeatableReadWaiter,
    untilLockWaiters: async (observer: pg.Client, count: number): Promise<void> => { await untilSessions(observer, count, WAITING_SESSIONS, []); },
    untilBlockedBy,
  };
};
