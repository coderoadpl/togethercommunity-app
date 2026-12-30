import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

import { FREE_CHECKOUT_FULFILMENT_STATUSES } from '#core/domain/index.js';

import { tenants } from './app-schema.js';

export const freeCheckoutFulfilments = pgTable('free_checkout_fulfilments', {
  eventId: text('event_id').notNull(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  checkoutSnapshotId: text('checkout_snapshot_id'),
  event: jsonb('event').notNull(),
  status: text('status', { enum: FREE_CHECKOUT_FULFILMENT_STATUSES }).notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'string' }),
  lockedAt: timestamp('locked_at', { withTimezone: true, mode: 'string' }),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.eventId] }),
  index('free_checkout_fulfilments_due_idx').on(table.status, table.nextAttemptAt),
  index('free_checkout_fulfilments_tenant_idx').on(table.tenantId),
  check('free_checkout_fulfilments_attempts_check', sql`${table.attempts} >= 0`),
  check('free_checkout_fulfilments_status_check', sql`${table.status} IN ('pending', 'completed', 'failed')`),
]);
