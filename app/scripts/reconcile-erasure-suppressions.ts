import { parseArgs } from 'node:util';
import { z } from 'zod';

import { createEmailHmac } from '#adapters/crypto/email-hmac.js';
import { closeDb, createDb } from '#adapters/db/client.js';
import { ErasureReconcileHmacMismatch, reconcileErasureSuppressions } from '#adapters/db/reconcile-erasure-suppressions.js';

const run = async () => {
  const { values } = parseArgs({ options: { tenant: { type: 'string' }, apply: { type: 'boolean', default: false } } });
  const { tenant, apply } = z.object({ tenant: z.string().min(1).optional(), apply: z.boolean() }).parse(values);
  const { DATABASE_URL: url, SECRETS_MASTER_KEY } = z.object({
    DATABASE_URL: z.string().url(), SECRETS_MASTER_KEY: z.string().min(1).optional(),
  }).parse(process.env);
  const key = SECRETS_MASTER_KEY === undefined ? {} : { hmac: createEmailHmac(SECRETS_MASTER_KEY) };
  const db = createDb('node-postgres', url);
  try {
    const counts = await reconcileErasureSuppressions(db, { ...(tenant === undefined ? {} : { tenantId: tenant }), apply, ...key });
    console.log(JSON.stringify(counts));
  } finally {
    await closeDb(db);
  }
};

await run().catch((cause: unknown) => {
  console.error('Could not reconcile erasure suppressions. Check DATABASE_URL, SECRETS_MASTER_KEY, and tenant selection.');
  if (cause instanceof ErasureReconcileHmacMismatch) console.error('Reason: hmac-key-mismatch');
  process.exitCode = 1;
});
