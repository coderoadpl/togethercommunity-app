import { integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import { tenants } from './app-schema.js';

export const checkoutInlineAttempts = pgTable('checkout_inline_attempts', {
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  attemptId: text('attempt_id').notNull(),
  generation: integer('generation').notNull(),
  providerSessionId: text('provider_session_id'),
  providerSessionMode: text('provider_session_mode', { enum: ['live', 'test'] }),
  unrecordedSince: text('unrecorded_since'),
  updatedAt: text('updated_at').notNull(),
}, (table) => [primaryKey({ columns: [table.tenantId, table.attemptId] })]);
