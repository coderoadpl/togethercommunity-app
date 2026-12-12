ALTER TABLE "sign_in_clients"
  ADD COLUMN "host_challenge_hash" text,
  ADD COLUMN "host_challenge_expires_at" timestamp with time zone,
  ADD COLUMN "pending_host_verified_at" timestamp with time zone,
  ADD COLUMN "host_proof_method" text,
  ADD COLUMN "activated_by_user_id" text REFERENCES "user"("id") ON DELETE SET NULL,
  ADD CONSTRAINT "sign_in_clients_host_proof_method_check" CHECK ("host_proof_method" IN ('dns_txt', 'operator_attested')),
  DROP CONSTRAINT "sign_in_clients_activation_check",
  DROP CONSTRAINT "sign_in_clients_lifecycle_check";
--> statement-breakpoint
ALTER TABLE "sign_in_clients" ADD CONSTRAINT "sign_in_clients_lifecycle_check" CHECK ((
  "state" IN ('pending_activation', 'active') AND "retired_at" IS NULL
  AND "name" IS NOT NULL AND char_length("name") BETWEEN 1 AND 120
  AND cardinality("redirect_uris") BETWEEN 1 AND 5 AND array_position("redirect_uris", NULL) IS NULL
  AND "secret_hash" IS NOT NULL AND "secret_hash" ~ '^v1:[A-Za-z0-9_-]{43}$'
  AND "secret_expires_at" IS NOT NULL
  AND ((
    "state" = 'pending_activation' AND "activated_at" IS NULL AND "host_verified_at" IS NULL
    AND (("pending_host_verified_at" IS NULL) = ("host_proof_method" IS NULL))
  ) OR (
    "state" = 'active' AND "host_verified_at" IS NOT NULL AND "pending_host_verified_at" IS NULL
    AND "host_proof_method" IS NOT NULL AND "activated_at" IS NOT NULL
  ))
) OR (
  "state" = 'retired' AND "retired_at" IS NOT NULL
  AND "name" IS NULL AND cardinality("redirect_uris") = 0
  AND "secret_hash" IS NULL AND "secret_expires_at" IS NULL
));
--> statement-breakpoint
ALTER TABLE "sign_in_client_events"
  ADD COLUMN "actor_user_id" text REFERENCES "user"("id") ON DELETE SET NULL,
  ADD COLUMN "detail" text,
  ADD CONSTRAINT "sign_in_client_events_detail_check" CHECK (char_length("detail") <= 500),
  DROP CONSTRAINT "sign_in_client_events_kind_check",
  DROP CONSTRAINT "sign_in_client_events_actor_check";
--> statement-breakpoint
ALTER TABLE "sign_in_client_events"
  ADD CONSTRAINT "sign_in_client_events_kind_check" CHECK ("kind" IN ('created', 'secret_rotated', 'retired', 'activation_requested', 'host_verified', 'host_attested', 'activation_rejected', 'activated')),
  ADD CONSTRAINT "sign_in_client_events_actor_check" CHECK ("actor_kind" IN ('direct_owner', 'platform_owner'));
--> statement-breakpoint
CREATE TABLE "oauth_subjects" (
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "subject" text NOT NULL CONSTRAINT "oauth_subjects_subject_key" UNIQUE,
  "created_at" timestamp with time zone NOT NULL,
  CONSTRAINT "oauth_subjects_pkey" PRIMARY KEY ("tenant_id", "user_id")
);
--> statement-breakpoint
CREATE TABLE "oauth_grants" (
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "client_id" text NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "scopes" text[] NOT NULL,
  "granted_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  CONSTRAINT "oauth_grants_pkey" PRIMARY KEY ("tenant_id", "client_id", "user_id"),
  CONSTRAINT "oauth_grants_client_fk" FOREIGN KEY ("tenant_id", "client_id") REFERENCES "sign_in_clients"("tenant_id", "client_id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE "oauth_authorization_requests" (
  "id" text PRIMARY KEY,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "client_id" text NOT NULL,
  "user_id" text REFERENCES "user"("id") ON DELETE CASCADE,
  "session_id" text REFERENCES "session"("id") ON DELETE CASCADE,
  "redirect_uri" text NOT NULL,
  "scopes" text[] NOT NULL,
  "nonce" text NOT NULL,
  "state" text NOT NULL,
  "code_challenge" text NOT NULL,
  "prompt" text[] NOT NULL,
  "max_age" integer,
  "created_at" timestamp with time zone NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  CONSTRAINT "oauth_authorization_requests_client_fk" FOREIGN KEY ("tenant_id", "client_id") REFERENCES "sign_in_clients"("tenant_id", "client_id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE "oauth_authorization_codes" (
  "code_hash" text PRIMARY KEY,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "client_id" text NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "session_id" text REFERENCES "session"("id") ON DELETE SET NULL,
  "redirect_uri" text NOT NULL,
  "scopes" text[] NOT NULL,
  "nonce" text NOT NULL,
  "code_challenge" text NOT NULL,
  "auth_time" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "consumed_at" timestamp with time zone,
  CONSTRAINT "oauth_authorization_codes_client_fk" FOREIGN KEY ("tenant_id", "client_id") REFERENCES "sign_in_clients"("tenant_id", "client_id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE "oauth_access_tokens" (
  "token_hash" text PRIMARY KEY,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "client_id" text NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "authorization_code_hash" text NOT NULL,
  "scopes" text[] NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  CONSTRAINT "oauth_access_tokens_client_fk" FOREIGN KEY ("tenant_id", "client_id") REFERENCES "sign_in_clients"("tenant_id", "client_id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX "oauth_grants_client_idx" ON "oauth_grants" ("tenant_id", "client_id");
--> statement-breakpoint
CREATE INDEX "oauth_grants_user_idx" ON "oauth_grants" ("user_id");
--> statement-breakpoint
CREATE INDEX "oauth_authorization_requests_expires_idx" ON "oauth_authorization_requests" ("expires_at");
--> statement-breakpoint
CREATE INDEX "oauth_authorization_codes_client_idx" ON "oauth_authorization_codes" ("tenant_id", "client_id");
--> statement-breakpoint
CREATE INDEX "oauth_authorization_codes_user_idx" ON "oauth_authorization_codes" ("user_id");
--> statement-breakpoint
CREATE INDEX "oauth_authorization_codes_expires_idx" ON "oauth_authorization_codes" ("expires_at");
--> statement-breakpoint
CREATE INDEX "oauth_access_tokens_client_idx" ON "oauth_access_tokens" ("tenant_id", "client_id");
--> statement-breakpoint
CREATE INDEX "oauth_access_tokens_user_idx" ON "oauth_access_tokens" ("user_id");
--> statement-breakpoint
CREATE INDEX "oauth_access_tokens_code_idx" ON "oauth_access_tokens" ("authorization_code_hash");
