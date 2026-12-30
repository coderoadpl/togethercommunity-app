import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

import { tenants } from './app-schema.js';

export const checkoutTestTokens = pgTable('checkout_test_tokens', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull(),
  checkoutHost: text('checkout_host').notNull(),
  userId: text('user_id').notNull(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
}, (table) => [
  uniqueIndex('checkout_test_tokens_token_hash_uidx').on(table.tokenHash),
  index('checkout_test_tokens_tenant_idx').on(table.tenantId),
  index('checkout_test_tokens_expires_idx').on(table.expiresAt),
  check('checkout_test_tokens_token_hash_check', sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
]);
