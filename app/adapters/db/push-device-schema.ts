import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

import { tenants } from './app-schema.js';
import { user } from './auth-schema.js';

export const pushDevices = pgTable('push_devices', {
  token: text('token').primaryKey(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  platform: text('platform').notNull(),
  environment: text('environment').notNull(),
  bundleId: text('bundle_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, (table) => [
  index('push_devices_tenant_idx').on(table.tenantId),
  index('push_devices_user_tenant_idx').on(table.userId, table.tenantId),
]);
