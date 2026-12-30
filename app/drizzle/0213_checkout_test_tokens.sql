CREATE TABLE "checkout_test_tokens" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "token_hash" text NOT NULL,
  "checkout_host" text NOT NULL,
  "user_id" text NOT NULL,
  "email" text NOT NULL,
  "created_at" timestamptz NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "redeemed_at" timestamptz,
  CONSTRAINT "checkout_test_tokens_token_hash_check" CHECK ("token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "checkout_test_tokens_token_hash_uidx" ON "checkout_test_tokens" ("token_hash");
--> statement-breakpoint
CREATE INDEX "checkout_test_tokens_tenant_idx" ON "checkout_test_tokens" ("tenant_id");
--> statement-breakpoint
CREATE INDEX "checkout_test_tokens_expires_idx" ON "checkout_test_tokens" ("expires_at");
