CREATE TABLE "account_email_change_requests" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "new_email" text NOT NULL,
  "language" text NOT NULL,
  "token_hash" text NOT NULL,
  "created_at" timestamptz NOT NULL,
  "expires_at" timestamptz NOT NULL,
  CONSTRAINT "account_email_change_requests_language_check" CHECK ("language" IN ('pl', 'en')),
  CONSTRAINT "account_email_change_requests_token_hash_check" CHECK ("token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "account_email_change_requests_token_hash_uidx" ON "account_email_change_requests" ("token_hash");
--> statement-breakpoint
CREATE INDEX "account_email_change_requests_user_idx" ON "account_email_change_requests" ("user_id");
--> statement-breakpoint
CREATE INDEX "account_email_change_requests_tenant_idx" ON "account_email_change_requests" ("tenant_id");
