import { parseArgs } from 'node:util';
import { z } from 'zod';

import { closeDb, createDb } from '#adapters/db/client.js';
import { reconcileErasureSuppressions } from '#adapters/db/reconcile-erasure-suppressions.js';

const run = async () => {
  const { values } = parseArgs({ options: { tenant: { type: 'string' }, apply: { type: 'boolean', default: false } } });
  const { tenant, apply } = z.object({ tenant: z.string().min(1).optional(), apply: z.boolean() }).parse(values);
  const { DATABASE_URL: url } = z.object({ DATABASE_URL: z.string().url() }).parse(process.env);
  const db = createDb('node-postgres', url);
  try {
    const counts = await reconcileErasureSuppressions(db, { ...(tenant === undefined ? {} : { tenantId: tenant }), apply });
    console.log(JSON.stringify(counts));
  } finally {
    await closeDb(db);
  }
};

await run().catch(() => {
  console.error('Could not reconcile erasure suppressions. Check the database connection and tenant selection.');
  process.exitCode = 1;
});
