import { foreignKey, index, integer, pgTable, primaryKey, text, timestamp, type AnyPgColumn } from 'drizzle-orm/pg-core';

import type { OAuth2Prompt, OAuth2Scope } from '#core/domain/oauth2.js';

import { tenants } from './app-schema.js';
import { session, user } from './auth-schema.js';
import { signInClients } from './sign-in-client-schema.js';

const instant = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });
const tenantId = () => text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' });
const userId = () => text('user_id').references(() => user.id, { onDelete: 'cascade' });
const scopes = () => text('scopes').array().$type<OAuth2Scope[]>().notNull();
const clientForeignKey = (name: string, table: { tenantId: AnyPgColumn; clientId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [table.tenantId, table.clientId],
    foreignColumns: [signInClients.tenantId, signInClients.clientId],
  }).onDelete('cascade');
const clientId = () => text('client_id').notNull();

export const oauthSubjects = pgTable('oauth_subjects', {
  tenantId: tenantId(),
  userId: userId().notNull(),
  subject: text('subject').notNull().unique('oauth_subjects_subject_key'),
  createdAt: instant('created_at').notNull(),
}, (table) => [primaryKey({ name: 'oauth_subjects_pkey', columns: [table.tenantId, table.userId] })]);

export const oauthGrants = pgTable('oauth_grants', {
  tenantId: tenantId(),
  clientId: clientId(),
  userId: userId().notNull(),
  scopes: scopes(),
  grantedAt: instant('granted_at').notNull(),
  updatedAt: instant('updated_at').notNull(),
}, (table) => [
  primaryKey({ name: 'oauth_grants_pkey', columns: [table.tenantId, table.clientId, table.userId] }),
  clientForeignKey('oauth_grants_client_fk', table),
  index('oauth_grants_client_idx').on(table.tenantId, table.clientId),
  index('oauth_grants_user_idx').on(table.userId),
]);

export const oauthAuthorizationRequests = pgTable('oauth_authorization_requests', {
  id: text('id').primaryKey(),
  tenantId: tenantId(),
  clientId: clientId(),
  userId: userId(),
  sessionId: text('session_id').references(() => session.id, { onDelete: 'cascade' }),
  redirectUri: text('redirect_uri').notNull(),
  scopes: scopes(),
  nonce: text('nonce').notNull(),
  state: text('state').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  prompt: text('prompt').array().$type<OAuth2Prompt[]>().notNull(),
  maxAge: integer('max_age'),
  createdAt: instant('created_at').notNull(),
  expiresAt: instant('expires_at').notNull(),
}, (table) => [
  clientForeignKey('oauth_authorization_requests_client_fk', table),
  index('oauth_authorization_requests_expires_idx').on(table.expiresAt),
]);

export const oauthAuthorizationCodes = pgTable('oauth_authorization_codes', {
  codeHash: text('code_hash').primaryKey(),
  tenantId: tenantId(),
  clientId: clientId(),
  userId: userId().notNull(),
  sessionId: text('session_id').references(() => session.id, { onDelete: 'set null' }),
  redirectUri: text('redirect_uri').notNull(),
  scopes: scopes(),
  nonce: text('nonce').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  authTime: instant('auth_time').notNull(),
  createdAt: instant('created_at').notNull(),
  expiresAt: instant('expires_at').notNull(),
  consumedAt: instant('consumed_at'),
}, (table) => [
  clientForeignKey('oauth_authorization_codes_client_fk', table),
  index('oauth_authorization_codes_client_idx').on(table.tenantId, table.clientId),
  index('oauth_authorization_codes_user_idx').on(table.userId),
  index('oauth_authorization_codes_expires_idx').on(table.expiresAt),
]);

export const oauthAccessTokens = pgTable('oauth_access_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  tenantId: tenantId(),
  clientId: clientId(),
  userId: userId().notNull(),
  authorizationCodeHash: text('authorization_code_hash').notNull(),
  scopes: scopes(),
  createdAt: instant('created_at').notNull(),
  expiresAt: instant('expires_at').notNull(),
  revokedAt: instant('revoked_at'),
}, (table) => [
  clientForeignKey('oauth_access_tokens_client_fk', table),
  index('oauth_access_tokens_client_idx').on(table.tenantId, table.clientId),
  index('oauth_access_tokens_user_idx').on(table.userId),
  index('oauth_access_tokens_code_idx').on(table.authorizationCodeHash),
]);
