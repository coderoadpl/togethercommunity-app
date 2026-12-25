import { sql } from 'drizzle-orm';

import type { Db } from './client.js';

export const rolledBack = async (db: Db, act: (tx: Db) => Promise<void>): Promise<void> => {
  const undo = new Error('Undo the stored rows');
  try {
    await db.transaction(async (tx) => {
      await act(tx);
      throw undo;
    }, { isolationLevel: 'read committed' });
  } catch (cause) {
    if (cause !== undo) throw cause;
  }
};

export const whileUncommitted = <T>(
  db: Db,
  hold: (holder: Db) => Promise<unknown>,
  act: (other: Db) => Promise<T>,
): Promise<T> => db.transaction(async (holder) => {
  await hold(holder);
  return db.transaction(async (other) => {
    await other.execute(sql`set local lock_timeout = '1s'`);
    return act(other);
  }, { isolationLevel: 'read committed' });
}, { isolationLevel: 'read committed' });
