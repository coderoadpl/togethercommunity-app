import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import {
  orderBillingDataSchema, nipSchema, placeholderOrderBillingSchema, repairInstantSchema, storedOrderBillingSchema,
  type AppError, type checkoutBillingFromStripe, type Result, type StoredOrderBilling,
} from '#core/domain/index.js';

import type { Db } from './client.js';
import { erasedMemberImports, invoices, members, orders } from './schema.js';

const COMPLETED_STATUSES = ['paid', 'partially_refunded', 'refunded'] as const;

export const MAX_REPAIR_ENTRIES = 5000;

export class RepairRefusal extends Error {
  constructor(name: string, message: string) {
    super(message);
    this.name = name;
  }
}

interface CheckoutBillingLookup {
  directCheckout: boolean;
  billing: ReturnType<typeof checkoutBillingFromStripe>;
}

interface CheckoutBillingReader {
  read(tenantId: string, mode: 'live' | 'test', checkoutSessionId: string): Promise<Result<CheckoutBillingLookup, AppError>>;
}

interface CheckoutRead {
  checkoutSession: string;
  mode: 'live' | 'test';
  result: Result<CheckoutBillingLookup, AppError>;
}

type Lookups = ReadonlyMap<string, CheckoutRead>;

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
  memberErased: boolean;
  createdAt: number | null;
}

export interface RepairPlanOptions {
  recordingBegan?: string;
}

export interface OrderBillingImage {
  billing: Record<string, unknown> | null;
  invoiceRequested: boolean | null;
}

export interface OrderBillingRestoreEntry {
  id: string;
  before: OrderBillingImage;
  after: OrderBillingImage;
}

interface OrderChange extends OrderBillingRestoreEntry {
  status: string;
}

type StoredBilling =
  | { kind: 'none' | 'unreadable' | 'invalidTaxId' }
  | { kind: 'nip' | 'placeholder' | 'address'; value: StoredOrderBilling };

const isBlank = (value: string | null | undefined) => value === null || value === undefined || value.trim() === '';

const classifyBilling = (raw: unknown): StoredBilling => {
  if (raw === null) return { kind: 'none' };
  const stored = storedOrderBillingSchema.safeParse(raw);
  if (!stored.success) return { kind: 'unreadable' };
  const value = stored.data;
  if (!isBlank(value.nip)) return nipSchema.safeParse(value.nip).success ? { kind: 'nip', value } : { kind: 'invalidTaxId' };
  if (placeholderOrderBillingSchema.safeParse(raw).success) return { kind: 'placeholder', value };
  return [value.address, value.postalCode, value.city].some((field) => !isBlank(field)) ? { kind: 'address', value } : { kind: 'unreadable' };
};

const needsCheckoutContext = (order: OrderRow, stored: StoredBilling) =>
  order.provider === 'stripe' && order.salesLinkId !== null && ['none', 'placeholder', 'address'].includes(stored.kind);

const billingChangeBlocked = (order: Pick<OrderRow, 'invoiced' | 'billingCorrection'>) => order.invoiced || order.billingCorrection !== null;

const invoicedOrderIds = async (db: Db, tenantId: string) => new Set((await db.selectDistinct({ orderId: invoices.orderId }).from(invoices)
  .where(eq(invoices.tenantId, tenantId))).map((row) => row.orderId));

const erasedMemberIds = async (db: Db, tenantId: string) => {
  const deleted = await db.select({ memberId: members.id }).from(members).where(and(eq(members.tenantId, tenantId), isNotNull(members.deletedAt)));
  const recorded = await db.select({ memberId: erasedMemberImports.memberId }).from(erasedMemberImports).where(eq(erasedMemberImports.tenantId, tenantId));
  return new Set([...deleted, ...recorded].map((row) => row.memberId));
};

const instant = (value: string) => {
  const parsed = repairInstantSchema.safeParse(value);
  return parsed.success ? Date.parse(parsed.data) : null;
};

const loadOrders = async (db: Db, tenantId: string, lock: boolean): Promise<OrderRow[]> => {
  const query = db.select({
    id: orders.id, memberId: orders.memberId, status: orders.status, mode: orders.mode, provider: orders.provider, providerObjectIds: orders.providerObjectIds,
    salesLinkId: orders.salesLinkId, billing: orders.billing, billingCorrection: orders.billingCorrection, invoiceRequested: orders.invoiceRequested,
    createdAt: orders.createdAt,
  }).from(orders).where(and(
    eq(orders.tenantId, tenantId),
    inArray(orders.status, [...COMPLETED_STATUSES]),
    or(isNull(orders.invoiceRequested), isNull(orders.billing), sql`coalesce(${orders.billing}->>'nip', '') !~ '[0-9]'`),
  )).orderBy(orders.id);
  const rows = await (lock ? query.for('update') : query);
  const invoiced = await invoicedOrderIds(db, tenantId);
  const erased = await erasedMemberIds(db, tenantId);
  return rows
    .map(({ providerObjectIds, createdAt, memberId, ...row }) => ({
      ...row, checkoutSession: providerObjectIds['checkoutSession'] ?? null, invoiced: invoiced.has(row.id), memberErased: erased.has(memberId),
      createdAt: instant(createdAt),
    }))
    .sort((left, right) => Number(left.id > right.id) - Number(left.id < right.id));
};

const maskNip = (nip: string) => `${'*'.repeat(Math.max(nip.length - 3, 0))}${nip.slice(-3)}`;

interface ReportLists {
  taxIdRestored: { orderId: string; nip: string }[];
  bogusBillingCleared: string[];
  invoiceRequestedYes: string[];
  invoiceRequestedNo: string[];
  skipped: {
    erasedMember: string[]; unverified: string[]; invoiced: string[]; directCheckoutAddressOnly: string[]; unreadable: string[]; invalidTaxId: string[];
    invalidBilling: string[];
  };
}

const emptyReport = (): ReportLists => ({
  taxIdRestored: [], bogusBillingCleared: [], invoiceRequestedYes: [], invoiceRequestedNo: [],
  skipped: { erasedMember: [], unverified: [], invoiced: [], directCheckoutAddressOnly: [], unreadable: [], invalidTaxId: [], invalidBilling: [] },
});

const verifiedCheckout = (order: OrderRow, read: CheckoutRead | undefined) =>
  order.checkoutSession !== null && read !== undefined && read.checkoutSession === order.checkoutSession && read.mode === order.mode && read.result.ok
    ? read.result.value
    : null;

const fillBlank = (stored: string | undefined, provider: string) => isBlank(stored) && provider !== '' ? provider : stored;

const planOrder = (order: OrderRow, lookups: Lookups, recordingBegan: number | null, report: ReportLists): OrderChange | null => {
  if (order.memberErased) {
    report.skipped.erasedMember.push(order.id);
    return null;
  }
  const stored = classifyBilling(order.billing);
  if (stored.kind === 'unreadable' || stored.kind === 'invalidTaxId') {
    report.skipped[stored.kind].push(order.id);
    return null;
  }
  const storedValue = 'value' in stored ? stored.value : null;
  let checkout: CheckoutBillingLookup | null = null;
  if (needsCheckoutContext(order, stored)) {
    checkout = verifiedCheckout(order, lookups.get(order.id));
    if (checkout === null) {
      report.skipped.unverified.push(order.id);
      return null;
    }
  }
  const change = (billing: Record<string, unknown> | null, invoiceRequested: boolean | null): OrderChange => ({
    id: order.id, status: order.status, before: { billing: storedValue, invoiceRequested: order.invoiceRequested }, after: { billing, invoiceRequested },
  });
  const directCheckout = checkout?.directCheckout === true;
  const platformForm = order.provider === 'stripe' && order.checkoutSession !== null && (order.salesLinkId === null || checkout?.directCheckout === false);
  const formBeforeRecording = platformForm && recordingBegan !== null && order.createdAt !== null && order.createdAt < recordingBegan;

  const provided = checkout?.billing ?? null;
  if (directCheckout && provided !== null && provided.nip !== null && !billingChangeBlocked(order)) {
    const merged = stored.kind === 'placeholder' ? {
      ...stored.value,
      address: fillBlank(stored.value.address, provided.address),
      postalCode: fillBlank(stored.value.postalCode, provided.postalCode),
      city: fillBlank(stored.value.city, provided.city),
    } : storedValue ?? provided;
    const billing = orderBillingDataSchema.safeParse({ ...merged, nip: provided.nip });
    if (!billing.success) {
      report.skipped.invalidBilling.push(order.id);
      return null;
    }
    report.taxIdRestored.push({ orderId: order.id, nip: maskNip(provided.nip) });
    return change(billing.data, true);
  }

  if (stored.kind === 'placeholder') {
    if (order.invoiced) {
      report.skipped.invoiced.push(order.id);
      return null;
    }
    report.bogusBillingCleared.push(order.id);
    return change(null, formBeforeRecording ? false : null);
  }

  if (order.invoiceRequested !== null) return null;
  if (stored.kind === 'address' && directCheckout) {
    report.skipped.directCheckoutAddressOnly.push(order.id);
    return null;
  }
  if (stored.kind === 'nip' || stored.kind === 'address') {
    report.invoiceRequestedYes.push(order.id);
    return change(storedValue, true);
  }
  if (!formBeforeRecording) return null;
  if (order.invoiced) {
    report.skipped.invoiced.push(order.id);
    return null;
  }
  report.invoiceRequestedNo.push(order.id);
  return change(null, false);
};

const plan = (rows: readonly OrderRow[], lookups: Lookups, options: RepairPlanOptions) => {
  const lists = emptyReport();
  const recordingBegan = options.recordingBegan === undefined ? null : Date.parse(repairInstantSchema.parse(options.recordingBegan));
  const changes = rows.flatMap((row) => planOrder(row, lookups, recordingBegan, lists) ?? []);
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
        erasedMember: ids(lists.skipped.erasedMember),
        unverified: ids(lists.skipped.unverified),
        invoiced: ids(lists.skipped.invoiced),
        directCheckoutAddressOnly: ids(lists.skipped.directCheckoutAddressOnly),
        unreadable: ids(lists.skipped.unreadable),
        invalidTaxId: ids(lists.skipped.invalidTaxId),
        invalidBilling: ids(lists.skipped.invalidBilling),
      },
    },
  };
};

const readCheckouts = async (db: Db, tenantId: string, reader: CheckoutBillingReader): Promise<Lookups> => {
  const lookups = new Map<string, CheckoutRead>();
  for (const order of await loadOrders(db, tenantId, false)) {
    if (order.memberErased || order.checkoutSession === null || !needsCheckoutContext(order, classifyBilling(order.billing))) continue;
    const { checkoutSession, mode } = order;
    lookups.set(order.id, { checkoutSession, mode, result: await reader.read(tenantId, mode, checkoutSession) });
  }
  return lookups;
};

const canonical = (value: unknown): string => JSON.stringify(value, (_key, entry: unknown) =>
  entry !== null && typeof entry === 'object' && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => left.localeCompare(right)))
    : entry);

const sameImage = (left: { billing: unknown; invoiceRequested: boolean | null }, right: OrderBillingImage) =>
  left.invoiceRequested === right.invoiceRequested && canonical(left.billing) === canonical(right.billing);

const jsonb = (value: unknown) => value === null ? null : sql`${JSON.stringify(value)}::jsonb`;

const expectOneRow = (rows: readonly unknown[]) => {
  if (rows.length !== 1) throw new RepairRefusal('OrderUpdateMismatch', 'Order update did not match exactly one row');
};

// The paid-order billing trigger rejects a billing change only while the old status is paid, so a paid order first
// leaves paid and then takes its billing, flag and paid status in one statement instead of disabling the trigger.
const writeOrder = async (tx: Db, tenantId: string, change: OrderChange) => {
  const order = and(eq(orders.tenantId, tenantId), eq(orders.id, change.id));
  const billingChanged = canonical(change.before.billing) !== canonical(change.after.billing);
  const values = billingChanged
    ? { billing: jsonb(change.after.billing), invoiceRequested: change.after.invoiceRequested }
    : { invoiceRequested: change.after.invoiceRequested };
  if (billingChanged && change.status === 'paid') {
    expectOneRow(await tx.update(orders).set({ status: 'pending' }).where(and(order, eq(orders.status, 'paid'))).returning({ id: orders.id }));
    expectOneRow(await tx.update(orders).set({ ...values, status: 'paid' }).where(and(order, eq(orders.status, 'pending'))).returning({ id: orders.id }));
    return;
  }
  expectOneRow(await tx.update(orders).set(values).where(order).returning({ id: orders.id }));
};

export const previewOrderBillingRepair = async (db: Db, tenantId: string, reader: CheckoutBillingReader, options: RepairPlanOptions = {}) => {
  const lookups = await readCheckouts(db, tenantId, reader);
  return plan(await loadOrders(db, tenantId, false), lookups, options).report;
};

export const applyOrderBillingRepair = async (
  db: Db, tenantId: string, reader: CheckoutBillingReader,
  options: RepairPlanOptions & { expectMax?: number; saveRestorePoint: (entries: OrderBillingRestoreEntry[]) => Promise<void> },
) => {
  const lookups = await readCheckouts(db, tenantId, reader);
  const applied = await db.transaction(async (tx) => {
    const planned = plan(await loadOrders(tx, tenantId, true), lookups, options);
    if (planned.changes.length > MAX_REPAIR_ENTRIES) {
      throw new RepairRefusal('EntryLimitExceeded', `Refusing to apply: more than ${String(MAX_REPAIR_ENTRIES)} orders would change`);
    }
    if (options.expectMax !== undefined && planned.changes.length > options.expectMax) {
      throw new RepairRefusal(
        'ExpectMaxExceeded',
        `Refusing to apply: ${String(planned.changes.length)} orders would change, more than --expect-max ${String(options.expectMax)}`,
      );
    }
    await options.saveRestorePoint(planned.changes.map(({ id, before, after }) => ({ id, before, after })));
    for (const change of planned.changes) await writeOrder(tx, tenantId, change);
    return planned.report;
  }, { isolationLevel: 'read committed' });
  return { applied };
};

export const restoreOrderBillingRepair = async (db: Db, tenantId: string, entries: readonly OrderBillingRestoreEntry[]) =>
  db.transaction(async (tx) => {
    const ids = entries.map((entry) => entry.id);
    const current = ids.length === 0 ? [] : await tx.select({
      id: orders.id, memberId: orders.memberId, status: orders.status, billing: orders.billing, billingCorrection: orders.billingCorrection,
      invoiceRequested: orders.invoiceRequested,
    }).from(orders).where(and(eq(orders.tenantId, tenantId), inArray(orders.id, ids))).orderBy(orders.id).for('update');
    const invoiced = await invoicedOrderIds(tx, tenantId);
    const erased = await erasedMemberIds(tx, tenantId);
    const byId = new Map(current.map((row) => [row.id, row]));
    const lists: Record<'restored' | 'unchanged' | 'erasedMember' | 'invoicedSinceApply' | 'changedSinceApply' | 'missing', string[]> = {
      restored: [], unchanged: [], erasedMember: [], invoicedSinceApply: [], changedSinceApply: [], missing: [],
    };
    for (const entry of entries) {
      const row = byId.get(entry.id);
      if (row === undefined) {
        lists.missing.push(entry.id);
        continue;
      }
      if (erased.has(row.memberId)) {
        lists.erasedMember.push(entry.id);
        continue;
      }
      const now = { billing: row.billing, invoiceRequested: row.invoiceRequested };
      if (sameImage(now, entry.before)) {
        lists.unchanged.push(entry.id);
      } else if (!sameImage(now, entry.after)) {
        lists.changedSinceApply.push(entry.id);
      } else if (canonical(entry.before.billing) !== canonical(entry.after.billing)
        && billingChangeBlocked({ invoiced: invoiced.has(entry.id), billingCorrection: row.billingCorrection })) {
        lists.invoicedSinceApply.push(entry.id);
      } else {
        await writeOrder(tx, tenantId, { id: entry.id, status: row.status, before: entry.after, after: entry.before });
        lists.restored.push(entry.id);
      }
    }
    const report = (list: readonly string[]) => ({ count: list.length, orderIds: list });
    return {
      restored: report(lists.restored),
      unchanged: report(lists.unchanged),
      erasedMember: report(lists.erasedMember),
      invoicedSinceApply: report(lists.invoicedSinceApply),
      changedSinceApply: report(lists.changedSinceApply),
      missing: report(lists.missing),
    };
  }, { isolationLevel: 'read committed' });
