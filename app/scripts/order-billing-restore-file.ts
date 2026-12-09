import { open, readFile, stat } from 'node:fs/promises';
import { z } from 'zod';

import type { OrderBillingRestoreEntry } from '#adapters/db/order-billing-repair.js';

const restoreFileSchema = z.object({
  kind: z.literal('order-billing-repair'),
  version: z.literal(1),
  tenantId: z.string().min(1),
  createdAt: z.string().min(1),
  orders: z.array(z.object({
    id: z.string().min(1),
    status: z.string().min(1),
    billing: z.record(z.unknown()).nullable(),
    invoiceRequested: z.boolean().nullable(),
  })),
});

export const writeOrderBillingRestoreFile = async (path: string, tenantId: string, createdAt: string, orders: OrderBillingRestoreEntry[]) => {
  const text = `${JSON.stringify(restoreFileSchema.parse({ kind: 'order-billing-repair', version: 1, tenantId, createdAt, orders }), null, 2)}\n`;
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.chmod(0o600);
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (((await stat(path)).mode & 0o777) !== 0o600) throw new Error('Restore file permissions are not 0600');
  const written = await readFile(path, 'utf8');
  if (written !== text || restoreFileSchema.parse(JSON.parse(written)).orders.length !== orders.length) {
    throw new Error('Restore file did not read back identically');
  }
};

export const readOrderBillingRestoreFile = async (path: string, tenantId: string): Promise<OrderBillingRestoreEntry[]> => {
  const file = restoreFileSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  if (file.tenantId !== tenantId) throw new Error('Restore file belongs to a different tenant');
  return file.orders;
};
