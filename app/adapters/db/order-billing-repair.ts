import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import { nipSchema, type AppError, type checkoutBillingFromStripe, type Result } from '#core/domain/index.js';

import type { Db } from './client.js';
import { invoices, orders } from './schema.js';

const COMPLETED_STATUSES = ['paid', 'partially_refunded', 'refunded'] as const;

interface CheckoutBillingLookup {
  directCheckout: boolean;
  billing: ReturnType<typeof checkoutBillingFromStripe>;
}

interface CheckoutBillingReader {
  read(tenantId: string, mode: 'live' | 'test', checkoutSessionId: string): Promise<Result<CheckoutBillingLookup, AppError>>;
}

type Lookups = ReadonlyMap<string, Result<CheckoutBillingLookup, AppError>>;

interface OrderRow {
  id: string;
  status: string;
  mode: 'live' | 'test';
  provider: 'stripe' | 'simulated';
  checkoutSession: string | null;
  salesLinkId: string | null;
  billing: unknown;
  billingCorrection: unknown;
  invoiceRequested: boolean | null;
  invoiced: boolean;
}

interface OrderChange {
  id: string;
  status: string;
  previousBilling: Record<string, unknown> | null;
  previousInvoiceRequested: boolean | null;
  billingChanged: boolean;
  billing: unknown;
  invoiceRequested: boolean | null;
}

export interface OrderBillingRestoreEntry {
  id: string;
  status: string;
  billing: Record<string, unknown> | null;
  invoiceRequested: boolean | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

type StoredBilling =
  | { kind: 'none' }
  | { kind: 'unreadable' }
  | { kind: 'nip' | 'address' | 'bogus'; value: Record<string, unknown> };

const blank = (value: unknown) => value === null || value === undefined || (typeof value === 'string' && value.trim() === '');

const classifyBilling = (raw: unknown): StoredBilling => {
  if (raw === null) return { kind: 'none' };
  if (!isRecord(raw)) return { kind: 'unreadable' };
  const { nip, address, postalCode, city } = raw;
  if ([nip, address, postalCode, city].some((field) => !blank(field) && typeof field !== 'string')) return { kind: 'unreadable' };
  if (!blank(nip)) return { kind: 'nip', value: raw };
  return { kind: [address, postalCode, city].every(blank) ? 'bogus' : 'address', value: raw };
};

const needsProviderRead = (order: OrderRow): order is OrderRow & { checkoutSession: string } =>
  order.provider === 'stripe' && order.checkoutSession !== null && order.salesLinkId !== null
  && ['none', 'bogus', 'address'].includes(classifyBilling(order.billing).kind);

const loadOrders = async (db: Db, tenantId: string, lock: boolean): Promise<OrderRow[]> => {
  const query = db.select({
    id: orders.id, status: orders.status, mode: orders.mode, provider: orders.provider, providerObjectIds: orders.providerObjectIds,
    salesLinkId: orders.salesLinkId, billing: orders.billing, billingCorrection: orders.billingCorrection, invoiceRequested: orders.invoiceRequested,
  }).from(orders).where(and(
    eq(orders.tenantId, tenantId),
    inArray(orders.status, [...COMPLETED_STATUSES]),
    or(isNull(orders.invoiceRequested), isNull(orders.billing), sql`nullif(${orders.billing}->>'nip', '') is null`),
  )).orderBy(orders.id);
  const rows = await (lock ? query.for('update') : query);
  const invoiced = new Set((await db.selectDistinct({ orderId: invoices.orderId }).from(invoices)
    .where(eq(invoices.tenantId, tenantId))).map((row) => row.orderId));
  return rows.map(({ providerObjectIds, ...row }) => ({
    ...row, checkoutSession: providerObjectIds['checkoutSession'] ?? null, invoiced: invoiced.has(row.id),
  }));
};

const maskNip = (nip: string) => `${'*'.repeat(Math.max(nip.length - 3, 0))}${nip.slice(-3)}`;

interface ReportLists {
  taxIdRestored: { orderId: string; nip: string }[];
  bogusBillingCleared: string[];
  invoiceRequestedYes: string[];
  invoiceRequestedNo: string[];
  skipped: { unverified: string[]; invoiced: string[]; directCheckoutAddressOnly: string[]; unreadable: string[] };
}

const emptyReport = (): ReportLists => ({
  taxIdRestored: [], bogusBillingCleared: [], invoiceRequestedYes: [], invoiceRequestedNo: [],
  skipped: { unverified: [], invoiced: [], directCheckoutAddressOnly: [], unreadable: [] },
});

const planOrder = (order: OrderRow, lookups: Lookups, report: ReportLists): OrderChange | null => {
  const stored = classifyBilling(order.billing);
  if (stored.kind === 'unreadable') {
    report.skipped.unreadable.push(order.id);
    return null;
  }
  const lookup = needsProviderRead(order) ? lookups.get(order.id) : undefined;
  const verified = !needsProviderRead(order) || lookup?.ok === true;
  const checkout = lookup?.ok === true ? lookup.value : null;
  const change = (billingChanged: boolean, billing: unknown, invoiceRequested: boolean | null): OrderChange => ({
    id: order.id, status: order.status, previousBilling: stored.kind === 'none' ? null : stored.value, previousInvoiceRequested: order.invoiceRequested,
    billingChanged, billing, invoiceRequested,
  });

  const providerNip = nipSchema.safeParse(checkout?.billing?.nip);
  if (checkout?.directCheckout === true && providerNip.success && checkout.billing !== null
    && order.billingCorrection === null && !order.invoiced) {
    report.taxIdRestored.push({ orderId: order.id, nip: maskNip(providerNip.data) });
    const billing = stored.kind === 'none' ? { ...checkout.billing, nip: providerNip.data } : { ...stored.value, nip: providerNip.data };
    return change(true, billing, true);
  }

  if (stored.kind === 'bogus') {
    if (order.invoiced) report.skipped.invoiced.push(order.id);
    else if (!verified) report.skipped.unverified.push(order.id);
    else {
      report.bogusBillingCleared.push(order.id);
      return change(true, null, false);
    }
    return null;
  }

  if (order.invoiceRequested !== null) return null;
  if (stored.kind === 'nip') {
    report.invoiceRequestedYes.push(order.id);
    return change(false, order.billing, true);
  }
  if (!verified) {
    report.skipped.unverified.push(order.id);
    return null;
  }
  if (stored.kind === 'address') {
    if (checkout?.directCheckout === true) {
      report.skipped.directCheckoutAddressOnly.push(order.id);
      return null;
    }
    report.invoiceRequestedYes.push(order.id);
    return change(false, order.billing, true);
  }
  if (order.invoiced) {
    report.skipped.invoiced.push(order.id);
    return null;
  }
  report.invoiceRequestedNo.push(order.id);
  return change(false, order.billing, false);
};

const plan = (rows: readonly OrderRow[], lookups: Lookups) => {
  const lists = emptyReport();
  const changes = rows.flatMap((row) => planOrder(row, lookups, lists) ?? []);
  const ids = (list: readonly string[]) => ({ count: list.length, orderIds: list });
  return {
    changes,
    report: {
      changedOrders: changes.length,
      taxIdRestored: { count: lists.taxIdRestored.length, orders: lists.taxIdRestored },
      bogusBillingCleared: ids(lists.bogusBillingCleared),
      invoiceRequestedYes: ids(lists.invoiceRequestedYes),
      invoiceRequestedNo: ids(lists.invoiceRequestedNo),
      skipped: {
        unverified: ids(lists.skipped.unverified),
        invoiced: ids(lists.skipped.invoiced),
        directCheckoutAddressOnly: ids(lists.skipped.directCheckoutAddressOnly),
        unreadable: ids(lists.skipped.unreadable),
      },
    },
  };
};

const readCheckouts = async (db: Db, tenantId: string, reader: CheckoutBillingReader): Promise<Lookups> => {
  const lookups = new Map<string, Result<CheckoutBillingLookup, AppError>>();
  for (const order of await loadOrders(db, tenantId, false)) {
    if (needsProviderRead(order)) lookups.set(order.id, await reader.read(tenantId, order.mode, order.checkoutSession));
  }
  return lookups;
};

const canonical = (value: unknown): string => JSON.stringify(value, (_key, entry: unknown) =>
  entry !== null && typeof entry === 'object' && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => left.localeCompare(right)))
    : entry);

const jsonb = (value: unknown) => value === null ? null : sql`${JSON.stringify(value)}::jsonb`;

const expectOneRow = (rows: readonly unknown[], step: string) => {
  if (rows.length !== 1) throw new Error(`Order update did not match exactly one row (${step})`);
};

// The paid-order billing trigger fires only when billing is in the SET list of a row whose old status is paid, so the
// row is moved out of paid and back inside the same transaction instead of disabling the trigger for the table.
const writeOrder = async (tx: Db, tenantId: string, change: Pick<OrderChange, 'id' | 'status' | 'billingChanged' | 'billing' | 'invoiceRequested'>) => {
  const order = and(eq(orders.tenantId, tenantId), eq(orders.id, change.id));
  const passTrigger = change.billingChanged && change.status === 'paid';
  if (passTrigger) {
    expectOneRow(await tx.update(orders).set({ status: 'pending' }).where(and(order, eq(orders.status, 'paid'))).returning({ id: orders.id }), 'leave paid');
  }
  expectOneRow(await tx.update(orders)
    .set(change.billingChanged ? { billing: jsonb(change.billing), invoiceRequested: change.invoiceRequested } : { invoiceRequested: change.invoiceRequested })
    .where(order).returning({ id: orders.id }), 'billing');
  if (passTrigger) {
    expectOneRow(await tx.update(orders).set({ status: 'paid' }).where(and(order, eq(orders.status, 'pending'))).returning({ id: orders.id }), 'return to paid');
  }
};

export const previewOrderBillingRepair = async (db: Db, tenantId: string, reader: CheckoutBillingReader) => {
  const lookups = await readCheckouts(db, tenantId, reader);
  return plan(await loadOrders(db, tenantId, false), lookups).report;
};

export const applyOrderBillingRepair = async (
  db: Db, tenantId: string, reader: CheckoutBillingReader,
  options: { expectMax?: number; saveRestorePoint: (entries: OrderBillingRestoreEntry[]) => Promise<void> },
) => {
  const lookups = await readCheckouts(db, tenantId, reader);
  const applied = await db.transaction(async (tx) => {
    const planned = plan(await loadOrders(tx, tenantId, true), lookups);
    if (options.expectMax !== undefined && planned.changes.length > options.expectMax) {
      throw new Error(`Refusing to apply: ${String(planned.changes.length)} orders would change, more than --expect-max ${String(options.expectMax)}`);
    }
    await options.saveRestorePoint(planned.changes.map((change) => ({
      id: change.id, status: change.status, billing: change.previousBilling, invoiceRequested: change.previousInvoiceRequested,
    })));
    for (const change of planned.changes) await writeOrder(tx, tenantId, change);
    return planned.report;
  });
  return { applied, after: plan(await loadOrders(db, tenantId, false), lookups).report };
};

export const restoreOrderBillingRepair = async (db: Db, tenantId: string, entries: readonly OrderBillingRestoreEntry[]) => {
  const result = await db.transaction(async (tx) => {
    const ids = entries.map((entry) => entry.id);
    const current = ids.length === 0 ? [] : await tx.select({
      id: orders.id, status: orders.status, billing: orders.billing, invoiceRequested: orders.invoiceRequested,
    }).from(orders).where(and(eq(orders.tenantId, tenantId), inArray(orders.id, ids))).for('update');
    const byId = new Map(current.map((row) => [row.id, row]));
    const restored: string[] = [];
    const unchanged: string[] = [];
    const missing: string[] = [];
    for (const entry of entries) {
      const row = byId.get(entry.id);
      if (row === undefined) {
        missing.push(entry.id);
        continue;
      }
      const billingChanged = canonical(row.billing) !== canonical(entry.billing);
      if (!billingChanged && row.invoiceRequested === entry.invoiceRequested) {
        unchanged.push(entry.id);
        continue;
      }
      await writeOrder(tx, tenantId, { id: entry.id, status: row.status, billingChanged, billing: entry.billing, invoiceRequested: entry.invoiceRequested });
      restored.push(entry.id);
    }
    return {
      restored: { count: restored.length, orderIds: restored },
      unchanged: { count: unchanged.length, orderIds: unchanged },
      missing: { count: missing.length, orderIds: missing },
    };
  });
  return { ...result, after: plan(await loadOrders(db, tenantId, false), new Map()).report };
};
