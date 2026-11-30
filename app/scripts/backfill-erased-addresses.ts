import { parseArgs } from 'node:util';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { createEmailHmac } from '#adapters/crypto/email-hmac.js';
import { backfillErasedAddresses, checkBackfillAddressKey, InvalidErasureTimestampError } from '#adapters/db/backfill-erased-addresses.js';
import { closeDb, createDb } from '#adapters/db/client.js';
import { tenants } from '#adapters/db/schema.js';

class BackfillKeyMismatchError extends Error {
  constructor() { super('SECRETS_MASTER_KEY does not match stored address keys'); }
}

const fail = (message: string, tenantId?: string): void => {
  const tenant = tenantId === undefined ? '' : ` (tenant: ${JSON.stringify(tenantId)})`;
  process.stderr.write(`backfill-erased-addresses: ${message}${tenant}\n`);
  process.exitCode = 1;
};

const readOptions = () => {
  try {
    const { values } = parseArgs({ options: { tenant: { type: 'string' }, apply: { type: 'boolean', default: false } } });
    return z.object({ tenant: z.string().min(1).optional(), apply: z.boolean() }).parse(values);
  } catch {
    return null;
  }
};

const readEnvironment = () => {
  const parsed = z.object({ DATABASE_URL: z.string().url(), SECRETS_MASTER_KEY: z.string() }).safeParse(process.env);
  if (!parsed.success) return null;
  try {
    return { databaseUrl: parsed.data.DATABASE_URL, hmac: createEmailHmac(parsed.data.SECRETS_MASTER_KEY) };
  } catch {
    return null;
  }
};

const options = readOptions();
const environment = readEnvironment();
if (options === null) {
  fail('Usage: backfill-erased-addresses [--tenant <id>] [--apply]');
} else if (environment === null) {
  fail('Set a valid DATABASE_URL and the original SECRETS_MASTER_KEY');
} else {
  let activeTenantId: string | undefined;
  try {
    const db = createDb('node-postgres', environment.databaseUrl);
    const summary = await (async () => {
      try {
        const workspaces = await db.select({ id: tenants.id }).from(tenants)
          .where(options.tenant === undefined ? undefined : eq(tenants.id, options.tenant)).orderBy(tenants.id);
        if (options.tenant !== undefined && workspaces.length === 0) return null;
        const unverifiedTenantIds: string[] = [];
        for (const workspace of workspaces) {
          activeTenantId = workspace.id;
          const keyCheck = await checkBackfillAddressKey(db, workspace.id, environment.hmac);
          if (keyCheck === 'mismatch') throw new BackfillKeyMismatchError();
          if (keyCheck === 'unverified') unverifiedTenantIds.push(workspace.id);
        }
        const totals = { mode: options.apply ? 'apply' : 'dry-run', tenants: workspaces.length, unverifiedTenantIds,
          addressKeys: 0, suppressionsToScrub: 0, receiptsToScrub: 0, eventsToScrub: 0, written: 0 };
        for (const workspace of workspaces) {
          activeTenantId = workspace.id;
          const result = await backfillErasedAddresses(db, workspace.id, environment.hmac, options.apply);
          totals.addressKeys += result.addressKeys;
          totals.suppressionsToScrub += result.suppressionsToScrub;
          totals.receiptsToScrub += result.receiptsToScrub;
          totals.eventsToScrub += result.eventsToScrub;
        }
        if (options.apply) totals.written = totals.suppressionsToScrub + totals.receiptsToScrub + totals.eventsToScrub;
        activeTenantId = undefined;
        return totals;
      } finally {
        await closeDb(db);
      }
    })();
    if (summary === null) fail('Tenant id was not found');
    else process.stdout.write(`${JSON.stringify(summary)}\n`);
  } catch (error) {
    fail(error instanceof BackfillKeyMismatchError || error instanceof InvalidErasureTimestampError ? error.message
      : 'Database backfill failed; check connectivity and schema, then rerun the dry run', activeTenantId);
  }
}
