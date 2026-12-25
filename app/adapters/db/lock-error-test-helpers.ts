import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import type { Db } from './client.js';
import { createLockWaitWatch } from './lock-wait-test-helpers.js';
import * as schema from './schema.js';

export interface LockOrder { firstRow: string; touchFirstRow: string; secondRow: string }

const pidOf = async (client: pg.Client): Promise<number> => {
  const [row] = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows;
  if (row === undefined) throw new Error('The session reported no backend');
  return row.pid;
};

const finishedWithoutWaiting = async (request: Promise<unknown>): Promise<never> => {
  throw new Error(`The request finished without waiting: ${JSON.stringify(await request)}`);
};

export const createLockErrorScenarios = (beforeEach: Parameters<typeof createLockWaitWatch>[0], databaseUrl: () => string) => {
  const { untilBlockedBy } = createLockWaitWatch(beforeEach);

  const connect = async (): Promise<pg.Client> => {
    const client = new pg.Client({ connectionString: databaseUrl() });
    await client.connect();
    return client;
  };

  const withSessions = async <T>(requestOptions: string, use: (sessions: {
    db: Db; holder: pg.Client; competitor: pg.Client; observer: pg.Client;
  }) => Promise<T>): Promise<T> => {
    const pool = new pg.Pool({ connectionString: databaseUrl(), options: requestOptions });
    const clients = await Promise.all([connect(), connect(), connect()]);
    const [holder, competitor, observer] = clients;
    try {
      return await use({ db: drizzle(pool, { schema }), holder, competitor, observer });
    } finally {
      await Promise.all(clients.map((client) => client.end()));
      await pool.end();
    }
  };

  return {
    duringALockTimeout: <T>(lock: string, request: (db: Db) => Promise<T>): Promise<T> =>
      withSessions('-c lock_timeout=100ms', async ({ db, holder }) => {
        await holder.query('begin');
        await holder.query(lock);
        const answer = await request(db);
        await holder.query('rollback');
        return answer;
      }),

    duringASerializationFailure: <T>({ touchFirstRow }: LockOrder, request: (db: Db) => Promise<T>): Promise<T> =>
      withSessions('-c default_transaction_isolation=repeatable\\ read', async ({ db, holder, observer }) => {
        await holder.query('begin');
        await holder.query(touchFirstRow);
        const answer = request(db);
        await Promise.race([untilBlockedBy(observer, await pidOf(holder)), finishedWithoutWaiting(answer)]);
        await holder.query('commit');
        return answer;
      }),

    asTheDeadlockVictim: <T>({ firstRow, secondRow }: LockOrder, request: (db: Db) => Promise<T>): Promise<T> =>
      withSessions('-c deadlock_timeout=100ms', async ({ db, holder, competitor, observer }) => {
        await holder.query('begin');
        await holder.query(firstRow);
        await competitor.query('begin');
        // Only the session that looks for the deadlock first is ended, so the competitor must never look.
        await competitor.query("set local deadlock_timeout = '10min'");
        await competitor.query(secondRow);
        const answer = request(db);
        const [requestPid] = await Promise.race([untilBlockedBy(observer, await pidOf(holder)), finishedWithoutWaiting(answer)]);
        if (requestPid === undefined) throw new Error('No session waits for the holder');
        const crossing = competitor.query(firstRow);
        await untilBlockedBy(observer, requestPid);
        await holder.query('rollback');
        const answered = await answer;
        await crossing;
        await competitor.query('rollback');
        return answered;
      }),
  };
};
