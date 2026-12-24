import { closeDb, createDb } from './client.js';
import { countSeededAccountsAcceptingDemoPassword } from './seeded-account-credentials.js';

const { readFileSync } = process.getBuiltinModule('node:fs');
const { join } = process.getBuiltinModule('node:path');

const DATABASE_LIMITS = { max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 10_000, query_timeout: 10_000 };
const DATABASE_SETTING = 'DATABASE_URL=';

type DemoPasswordAccounts = { command: string[]; count: number | null };

const nulSeparated = (file: string) => readFileSync(file, 'utf8').split('\0').filter(Boolean);

export const countDemoPasswordAccountsOfProcess = async (processDirectory: string): Promise<DemoPasswordAccounts> => {
  const command = nulSeparated(join(processDirectory, 'cmdline'));
  const databaseUrl = nulSeparated(join(processDirectory, 'environ'))
    .find((entry) => entry.startsWith(DATABASE_SETTING))
    ?.slice(DATABASE_SETTING.length);
  if (databaseUrl === undefined || databaseUrl === '') return { command, count: null };
  const db = createDb('node-postgres', databaseUrl, DATABASE_LIMITS);
  try {
    const count = await db.transaction((tx) => countSeededAccountsAcceptingDemoPassword(tx), { accessMode: 'read only' });
    return { command, count };
  } finally {
    await closeDb(db);
  }
};
