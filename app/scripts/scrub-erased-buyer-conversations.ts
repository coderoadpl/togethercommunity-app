import { parseArgs } from 'node:util';
import { z } from 'zod';

import { scrubErasedBuyerConversations } from '#adapters/db/buyer-conversation-erasure.js';
import { closeDb, createDb } from '#adapters/db/client.js';

const scrub = async () => {
  const { values } = parseArgs({ options: { tenant: { type: 'string' }, apply: { type: 'boolean', default: false } } });
  const { tenant, apply } = z.object({ tenant: z.string().min(1), apply: z.boolean() }).parse(values);
  const databaseUrl = z.string().url().parse(process.env['DATABASE_URL']);
  const db = createDb('node-postgres', databaseUrl);
  try {
    const result = await scrubErasedBuyerConversations(db, tenant, { apply, now: new Date().toISOString() });
    if (result === null) throw new Error('Tenant not found');
    return { mode: apply ? 'apply' : 'dry-run', ...result };
  } finally {
    await closeDb(db);
  }
};

try {
  console.log(JSON.stringify(await scrub()));
} catch {
  console.error('Buyer conversation scrub failed.');
  process.exitCode = 1;
}
