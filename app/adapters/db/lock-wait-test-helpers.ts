import { sql } from 'drizzle-orm';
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

export const SESSION_DEFAULTS = ['read committed', 'repeatable read'] as const;

const WAITING_SESSIONS = `select pid from pg_stat_activity
  where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`;

const SESSIONS_BLOCKED_BY = `select pid from pg_stat_activity
  where datname = current_database() and $1 = any(pg_blocking_pids(pid))`;

export const openTestSession = async (databaseUrl: string): Promise<pg.Client> => {
  const session = new pg.Client({ connectionString: databaseUrl });
  await session.connect();
  return session;
};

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

  const untilLockWaiters = async (observer: pg.Client, count: number): Promise<void> => { await untilSessions(observer, count, WAITING_SESSIONS, []); };

  const queueBehindRowLock = async (
    databaseUrl: string,
    lock: { statement: string; values: string[] },
    operations: readonly (() => Promise<unknown>)[],
  ): Promise<PromiseSettledResult<unknown>[]> => {
    const blocker = new pg.Client({ connectionString: databaseUrl });
    const observer = new pg.Client({ connectionString: databaseUrl });
    try {
      await Promise.all([blocker.connect(), observer.connect()]);
      await blocker.query('BEGIN');
      await blocker.query(lock.statement, lock.values);
      const queued: Promise<unknown>[] = [];
      for (const operation of operations) {
        queued.push(operation());
        await untilLockWaiters(observer, queued.length);
      }
      await blocker.query('COMMIT');
      return await Promise.allSettled(queued);
    } finally {
      await Promise.all([blocker.end(), observer.end()]);
    }
  };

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
      }, { isolationLevel: 'read committed' });
      return await waiting;
    } finally {
      await observer.end();
    }
  };

  const takeAfterHolderCommits = async <T>({ databaseUrl, sessionDefault, hold, take }: {
    databaseUrl: string;
    sessionDefault: (typeof SESSION_DEFAULTS)[number];
    hold: (tx: Db) => Promise<unknown>;
    take: (db: Db) => Promise<T>;
  }): Promise<T> => {
    const holder = new pg.Client({ connectionString: databaseUrl });
    const observer = new pg.Client({ connectionString: databaseUrl });
    const takers = new pg.Pool({
      connectionString: databaseUrl,
      options: `-c default_transaction_isolation=${sessionDefault.replace(' ', '\\ ')}`,
    });
    try {
      await Promise.all([holder.connect(), observer.connect()]);
      const { rows: [backend] } = await holder.query<{ pid: number }>('select pg_backend_pid() as pid');
      if (backend === undefined) throw new Error('The holder reported no backend');
      const { taking } = await drizzle(holder, { schema }).transaction(async (tx) => {
        await hold(tx);
        const started = take(drizzle(takers, { schema }));
        await Promise.race([
          untilBlockedBy(observer, backend.pid),
          started.then(() => { throw new Error('The taker finished without waiting for the holder'); }),
        ]);
        return { taking: started };
      }, { isolationLevel: 'read committed' });
      return await taking;
    } finally {
      await holder.end();
      await Promise.all([observer.end(), takers.end()]);
    }
  };

  return {
    until,
    untilLockWaiters,
    queueBehindRowLock,
    untilBlockedBy,
    commitWhileBlocking,
    takeAfterHolderCommits,
  };
};
