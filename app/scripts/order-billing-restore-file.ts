import { open, readFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';

import { MAX_REPAIR_ENTRIES, RepairRefusal, type OrderBillingRestoreEntry } from '#adapters/db/order-billing-repair.js';
import { storedOrderBillingSchema } from '#core/domain/index.js';

const RESTORE_FILE_KIND = 'order-billing-repair';
const RESTORE_FILE_VERSION = 2;

const billingSchema = z.record(z.unknown())
  .refine((billing) => storedOrderBillingSchema.safeParse(billing).success, 'Billing must be a stored order billing')
  .nullable();

const imageSchema = z.object({ billing: billingSchema, invoiceRequested: z.boolean().nullable() }).strict();

const restoreFileSchema = z.object({
  kind: z.literal(RESTORE_FILE_KIND),
  version: z.literal(RESTORE_FILE_VERSION),
  tenantId: z.string().min(1),
  createdAt: z.string().min(1),
  orders: z.array(z.object({ id: z.string().min(1), before: imageSchema, after: imageSchema }).strict())
    .max(MAX_REPAIR_ENTRIES)
    .refine((orders) => new Set(orders.map((order) => order.id)).size === orders.length, 'Order ids must be unique'),
}).strict();

const restoreFileHeaderSchema = z.object({ kind: z.literal(RESTORE_FILE_KIND), version: z.literal(RESTORE_FILE_VERSION) });

const parseRestoreFile = (text: string) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RepairRefusal('RestoreFileNotJson', 'Restore file is not valid JSON');
  }
  if (!restoreFileHeaderSchema.safeParse(parsed).success) {
    throw new RepairRefusal('RestoreFileUnsupportedFormat', 'Restore file format is not supported');
  }
  return restoreFileSchema.parse(parsed);
};

const syncDirectory = async (path: string) => {
  const directory = await open(dirname(path), 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
};

export const writeOrderBillingRestoreFile = async (path: string, tenantId: string, createdAt: string, orders: OrderBillingRestoreEntry[]) => {
  const file = restoreFileSchema.parse({ kind: RESTORE_FILE_KIND, version: RESTORE_FILE_VERSION, tenantId, createdAt, orders });
  const text = `${JSON.stringify(file, null, 2)}\n`;
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.chmod(0o600);
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await syncDirectory(path);
  if (((await stat(path)).mode & 0o777) !== 0o600) throw new RepairRefusal('RestoreFilePermissions', 'Restore file permissions are not 0600');
  const written = await readFile(path, 'utf8');
  if (written !== text || parseRestoreFile(written).orders.length !== orders.length) {
    throw new RepairRefusal('RestoreFileReadBack', 'Restore file did not read back identically');
  }
};

export const readOrderBillingRestoreFile = async (path: string, tenantId: string): Promise<OrderBillingRestoreEntry[]> => {
  const file = parseRestoreFile(await readFile(path, 'utf8'));
  if (file.tenantId !== tenantId) throw new RepairRefusal('RestoreFileTenantMismatch', 'Restore file belongs to a different tenant');
  return file.orders;
};
