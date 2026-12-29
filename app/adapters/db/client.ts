import { neon } from '@neondatabase/serverless';
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http';
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';

import { serializeErrorChain } from '#core/server/log-safety.js';

import * as schema from './schema.js';

export type DbDriver = 'node-postgres' | 'neon-http';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export const normalizeDatabaseConnectionString = (connectionString: string): string =>
  connectionString.replace(/([?&]sslmode=)(?:require|prefer|verify-ca)(?=&|#|$)/gi, '$1verify-full');

export const createDb = (
  driver: DbDriver,
  connectionString: string,
  options?: {
    connectionTimeoutMillis?: number;
    idleTimeoutMillis?: number;
    max?: number;
    statement_timeout?: number;
    query_timeout?: number;
  },
): Db => {
  const normalizedConnectionString = normalizeDatabaseConnectionString(connectionString);
  switch (driver) {
    case 'neon-http':
      return drizzleNeonHttp(neon(normalizedConnectionString), { schema });
    case 'node-postgres': {
      const pool = new pg.Pool({
        connectionString: normalizedConnectionString,
        idleTimeoutMillis: 30_000,
        keepAlive: true,
        connectionTimeoutMillis: 10_000,
        allowExitOnIdle: true,
        ...options,
      });
      pool.on('error', (error) => {
        console.error(`[database-pool] Idle client removed: ${serializeErrorChain(error)} total=${String(pool.totalCount)} idle=${String(pool.idleCount)} waiting=${String(pool.waitingCount)}`);
      });
      return drizzleNodePg(pool, { schema });
    }
  }
};

const independentSessions = new WeakMap<pg.Pool, Set<Promise<void>>>();
const MAX_INDEPENDENT_SESSIONS = 2;

export const withIndependentConnection = async <T>(db: Db, operation: (connection: Db) => Promise<T>): Promise<T> => {
  if (!('$client' in db) || !(db.$client instanceof pg.Pool)) return operation(db);
  const active = independentSessions.get(db.$client) ?? new Set<Promise<void>>();
  independentSessions.set(db.$client, active);
  while (active.size >= MAX_INDEPENDENT_SESSIONS) await Promise.race(active);
  const client = new pg.Client(db.$client.options);
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  active.add(held);
  client.on('error', (error) => {
    console.error(`[database-session] ${serializeErrorChain(error)}`);
  });
  try {
    await client.connect();
    return await operation(drizzleNodePg(client, { schema }));
  } finally {
    try { await client.end(); } finally { active.delete(held); release(); }
  }
};

export const closeDb = async (db: Db): Promise<void> => {
  if ('$client' in db && db.$client instanceof pg.Pool && !db.$client.ended) await db.$client.end();
};
