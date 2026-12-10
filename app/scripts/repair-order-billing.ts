import { parseArgs } from 'node:util';
import { z, ZodError } from 'zod';

import { createEffectiveTenantSecretResolver } from '#adapters/crypto/effective-tenant-secret-resolver.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSecretResolver } from '#adapters/crypto/tenant-secret-resolver.js';
import { closeDb, createDb, type Db } from '#adapters/db/client.js';
import { applyOrderBillingRepair, previewOrderBillingRepair, RepairRefusal, restoreOrderBillingRepair } from '#adapters/db/order-billing-repair.js';
import { createEffectiveTenantConfigReader } from '#adapters/db/organizations.js';
import { createTenantSecretRepository } from '#adapters/db/repositories.js';
import { createStripeCheckoutBillingReader } from '#adapters/payment/stripe-checkout-billing.js';
import { repairInstantSchema } from '#core/domain/index.js';

import { readOrderBillingRestoreFile, writeOrderBillingRestoreFile } from './order-billing-restore-file.js';

type Stage = 'arguments' | 'environment' | 'restore-file' | 'database' | 'provider';

class StageFailure extends Error {
  readonly stage: Stage;
  readonly step: string;
  readonly failure: unknown;

  constructor(stage: Stage, step: string, failure: unknown) {
    super('Order billing repair failed');
    this.name = 'StageFailure';
    this.stage = stage;
    this.step = step;
    this.failure = failure;
  }
}

const atStage = async <T>(stage: Stage, step: string, work: () => Promise<T> | T): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof StageFailure) throw error;
    throw new StageFailure(stage, step, error);
  }
};

const sqlStateSchema = z.object({ code: z.string().regex(/^(?=.*\d)[0-9A-Z]{5}$/) });

const sqlState = (error: unknown): string | undefined => {
  const own = sqlStateSchema.safeParse(error);
  if (own.success) return own.data.code;
  const cause = error instanceof Error ? sqlStateSchema.safeParse(error.cause) : null;
  return cause?.success === true ? cause.data.code : undefined;
};

const describeFailure = ({ stage, step, failure }: StageFailure) => {
  const code = sqlState(failure);
  return JSON.stringify({ error: {
    stage,
    name: failure instanceof Error ? failure.name : 'UnknownFailure',
    ...(code === undefined ? {} : { code }),
    step,
    ...(failure instanceof ZodError ? { issues: failure.issues.map(({ path, code: issue }) => ({ path, code: issue })) } : {}),
  } });
};

const optionsSchema = z.object({
  tenant: z.string().min(1),
  apply: z.boolean(),
  'restore-file': z.string().min(1).optional(),
  'expect-max': z.coerce.number().int().min(0).optional(),
  restore: z.string().min(1).optional(),
  'recording-began': repairInstantSchema.optional(),
}).superRefine((value, context) => {
  if (value.apply && value['restore-file'] === undefined) context.addIssue({ code: 'custom', path: ['restore-file'], message: '--apply needs --restore-file <path>' });
  if (value.restore !== undefined
    && (value.apply || value['restore-file'] !== undefined || value['expect-max'] !== undefined || value['recording-began'] !== undefined)) {
    context.addIssue({ code: 'custom', path: ['restore'], message: '--restore runs alone with --tenant' });
  }
  if (!value.apply && value.restore === undefined && (value['restore-file'] !== undefined || value['expect-max'] !== undefined)) {
    context.addIssue({ code: 'custom', path: ['apply'], message: '--restore-file and --expect-max need --apply' });
  }
});

const environmentSchema = z.object({ DATABASE_URL: z.string().url(), SECRETS_MASTER_KEY: z.string().min(1) });

type Options = z.output<typeof optionsSchema>;
type Environment = z.output<typeof environmentSchema>;

const repair = async (db: Db, options: Options, environment: Environment) => {
  const tenant = await atStage('database', 'tenant', async () => {
    const found = await db.query.tenants.findFirst({ columns: { id: true }, where: (table, { eq }) => eq(table.id, options.tenant) });
    if (found === undefined) throw new RepairRefusal('TenantNotFound', 'Tenant id was not found');
    return found;
  });
  if (options.restore !== undefined) {
    const restoreFile = options.restore;
    const entries = await atStage('restore-file', 'read', () => readOrderBillingRestoreFile(restoreFile, tenant.id));
    const restored = await atStage('database', 'restore', () => restoreOrderBillingRepair(db, tenant.id, entries));
    console.log(JSON.stringify({ tenantId: tenant.id, mode: 'restore', ...restored }));
    return;
  }
  const provider = await atStage('environment', 'secrets-master-key', () => {
    const secretCrypto = createSecretCrypto(environment.SECRETS_MASTER_KEY);
    return createStripeCheckoutBillingReader({
      resolver: createEffectiveTenantSecretResolver(
        createTenantSecretResolver(createTenantSecretRepository(db), secretCrypto), createEffectiveTenantConfigReader(db), secretCrypto,
      ),
    });
  });
  const reader = {
    read: (tenantId: string, mode: 'live' | 'test', checkoutSessionId: string) =>
      atStage('provider', 'read', () => provider.read(tenantId, mode, checkoutSessionId)),
  };
  const recordingBegan = options['recording-began'] === undefined ? null : new Date(options['recording-began']).toISOString();
  const planOptions = recordingBegan === null ? {} : { recordingBegan };
  const restoreFile = options['restore-file'];
  if (options.apply && restoreFile !== undefined) {
    const result = await atStage('database', 'apply', () => applyOrderBillingRepair(db, tenant.id, reader, {
      saveRestorePoint: (entries) => atStage('restore-file', 'write', () => writeOrderBillingRestoreFile(restoreFile, tenant.id, new Date().toISOString(), entries)),
      ...(options['expect-max'] === undefined ? {} : { expectMax: options['expect-max'] }),
      ...planOptions,
    }));
    console.log(JSON.stringify({ tenantId: tenant.id, mode: 'apply', recordingBegan, ...result }));
    return;
  }
  const planned = await atStage('database', 'dry-run', () => previewOrderBillingRepair(db, tenant.id, reader, planOptions));
  console.log(JSON.stringify({ tenantId: tenant.id, mode: 'dry-run', recordingBegan, planned }));
};

const run = async () => {
  const options = await atStage('arguments', 'parse', () => optionsSchema.parse(parseArgs({ options: {
    tenant: { type: 'string' },
    apply: { type: 'boolean', default: false },
    'restore-file': { type: 'string' },
    'expect-max': { type: 'string' },
    restore: { type: 'string' },
    'recording-began': { type: 'string' },
  } }).values));
  const environment = await atStage('environment', 'parse', () => environmentSchema.parse(process.env));
  const db = await atStage('database', 'connect', () => createDb('node-postgres', environment.DATABASE_URL));
  try {
    await repair(db, options, environment);
  } catch (error) {
    await closeDb(db).catch(() => undefined);
    throw error;
  }
  await atStage('database', 'close', () => closeDb(db));
};

try {
  await run();
} catch (error) {
  console.error(describeFailure(error instanceof StageFailure ? error : new StageFailure('database', 'unexpected', error)));
  process.exitCode = 1;
}
