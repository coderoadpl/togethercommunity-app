import { parseArgs } from 'node:util';
import { z } from 'zod';

import { createEffectiveTenantSecretResolver } from '#adapters/crypto/effective-tenant-secret-resolver.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSecretResolver } from '#adapters/crypto/tenant-secret-resolver.js';
import { closeDb, createDb } from '#adapters/db/client.js';
import { applyOrderBillingRepair, previewOrderBillingRepair, restoreOrderBillingRepair } from '#adapters/db/order-billing-repair.js';
import { createEffectiveTenantConfigReader } from '#adapters/db/organizations.js';
import { createTenantSecretRepository } from '#adapters/db/repositories.js';
import { createStripeCheckoutBillingReader } from '#adapters/payment/stripe-checkout-billing.js';

import { readOrderBillingRestoreFile, writeOrderBillingRestoreFile } from './order-billing-restore-file.js';

const { values } = parseArgs({ options: {
  tenant: { type: 'string' },
  apply: { type: 'boolean', default: false },
  'restore-file': { type: 'string' },
  'expect-max': { type: 'string' },
  restore: { type: 'string' },
} });
const options = z.object({
  tenant: z.string().min(1),
  apply: z.boolean(),
  'restore-file': z.string().min(1).optional(),
  'expect-max': z.coerce.number().int().min(0).optional(),
  restore: z.string().min(1).optional(),
}).superRefine((value, context) => {
  if (value.apply && value['restore-file'] === undefined) context.addIssue({ code: 'custom', path: ['restore-file'], message: '--apply needs --restore-file <path>' });
  if (value.restore !== undefined && (value.apply || value['restore-file'] !== undefined || value['expect-max'] !== undefined)) {
    context.addIssue({ code: 'custom', path: ['restore'], message: '--restore runs alone with --tenant' });
  }
  if (!value.apply && value.restore === undefined && (value['restore-file'] !== undefined || value['expect-max'] !== undefined)) {
    context.addIssue({ code: 'custom', path: ['apply'], message: '--restore-file and --expect-max need --apply' });
  }
}).parse(values);
const environment = z.object({ DATABASE_URL: z.string().url(), SECRETS_MASTER_KEY: z.string().min(1) }).parse(process.env);
const db = createDb('node-postgres', environment.DATABASE_URL);
try {
  const tenant = await db.query.tenants.findFirst({ columns: { id: true }, where: (table, { eq }) => eq(table.id, options.tenant) });
  if (tenant === undefined) throw new Error('Tenant id was not found');
  const secretCrypto = createSecretCrypto(environment.SECRETS_MASTER_KEY);
  const reader = createStripeCheckoutBillingReader({
    resolver: createEffectiveTenantSecretResolver(
      createTenantSecretResolver(createTenantSecretRepository(db), secretCrypto), createEffectiveTenantConfigReader(db), secretCrypto,
    ),
  });
  if (options.restore !== undefined) {
    console.log(JSON.stringify({ tenantId: tenant.id, mode: 'restore', ...await restoreOrderBillingRepair(db, tenant.id, await readOrderBillingRestoreFile(options.restore, tenant.id)) }));
  } else if (options.apply && options['restore-file'] !== undefined) {
    const restoreFile = options['restore-file'];
    const result = await applyOrderBillingRepair(db, tenant.id, reader, {
      saveRestorePoint: (entries) => writeOrderBillingRestoreFile(restoreFile, tenant.id, new Date().toISOString(), entries),
      ...(options['expect-max'] === undefined ? {} : { expectMax: options['expect-max'] }),
    });
    console.log(JSON.stringify({ tenantId: tenant.id, mode: 'apply', ...result }));
  } else {
    console.log(JSON.stringify({ tenantId: tenant.id, mode: 'dry-run', planned: await previewOrderBillingRepair(db, tenant.id, reader) }));
  }
} finally {
  await closeDb(db);
}
