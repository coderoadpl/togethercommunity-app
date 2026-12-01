import { parseArgs } from 'node:util';
import { z } from 'zod';

import { createEmailHmac } from '#adapters/crypto/email-hmac.js';
import { closeDb, createDb } from '#adapters/db/client.js';
import { backfillSendOwnership } from '#adapters/db/send-ownership-backfill.js';

const { values } = parseArgs({ options: {
  tenant: { type: 'string' },
  apply: { type: 'boolean', default: false },
  'batch-size': { type: 'string' },
} });
const options = z.object({ tenant: z.string().min(1), apply: z.boolean(), 'batch-size': z.coerce.number().int().min(1).max(1000).default(250) }).parse(values);
const environment = z.object({ DATABASE_URL: z.string().url(), SECRETS_MASTER_KEY: z.string().min(1) }).parse(process.env);
const hmac = createEmailHmac(environment.SECRETS_MASTER_KEY);
const db = createDb('node-postgres', environment.DATABASE_URL);
try {
  const tenant = await db.query.tenants.findFirst({ columns: { id: true }, where: (table, { eq }) => eq(table.id, options.tenant) });
  if (tenant === undefined) throw new Error('Tenant id was not found');
  const result = await backfillSendOwnership(db, tenant.id, hmac, { apply: options.apply, batchSize: options['batch-size'], at: new Date().toISOString() });
  console.log(JSON.stringify({ tenantId: tenant.id, mode: options.apply ? 'apply' : 'dry-run', ...result }));
} finally {
  await closeDb(db);
}
