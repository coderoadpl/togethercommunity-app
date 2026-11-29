import { parseArgs } from 'node:util';
import { z } from 'zod';

import { scrubErasedBuyerConversations } from '#adapters/db/buyer-conversation-erasure.js';
import { closeDb, createDb } from '#adapters/db/client.js';

const { values } = parseArgs({ options: { tenant: { type: 'string' }, apply: { type: 'boolean', default: false } } });
const { tenant, apply } = z.object({ tenant: z.string().min(1), apply: z.boolean() }).parse(values);
const databaseUrl = z.string().url().parse(process.env['DATABASE_URL']);
const db = createDb('node-postgres', databaseUrl);
try {
  const result = await scrubErasedBuyerConversations(db, tenant, { apply, now: new Date().toISOString() });
  if (result === null) throw new Error('Tenant id was not found');
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', ...result }));
} finally {
  await closeDb(db);
}
