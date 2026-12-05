CREATE FUNCTION "clear_member_sign_in_proofs"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public."member_sign_in_proofs" WHERE "tenant_id" = OLD."tenant_id" AND "member_id" = OLD."id";
  NEW."sign_in_incarnation" := gen_random_uuid();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "clear_account_sign_in_proofs"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public."member_sign_in_proofs" WHERE "user_id" = OLD."id";
  NEW."sign_in_incarnation" := gen_random_uuid();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
LOCK TABLE "tenants" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
--> statement-breakpoint
CREATE TABLE "application_keys" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "key_hash" text NOT NULL,
  "scopes" jsonb NOT NULL,
  "product_ids" jsonb,
  "issued_by_user_id" text NOT NULL,
  "created_at" timestamp(3) with time zone NOT NULL,
  "expires_at" timestamp(3) with time zone NOT NULL,
  "revoked_at" timestamp(3) with time zone,
  CONSTRAINT "application_keys_scopes_check" CHECK (
    jsonb_typeof("scopes") = 'array'
    AND "scopes" ? 'entitlements:check'
    AND "scopes" <@ '["entitlements:check", "entitlements:members:read"]'::jsonb
  ),
  CONSTRAINT "application_keys_product_ids_check" CHECK (
    "product_ids" IS NULL
    OR (jsonb_typeof("product_ids") = 'array' AND jsonb_array_length("product_ids") BETWEEN 1 AND 50)
  )
);
--> statement-breakpoint
CREATE INDEX "application_keys_tenant_created_id_idx" ON "application_keys" ("tenant_id", "created_at", "id");
--> statement-breakpoint
CREATE UNIQUE INDEX "application_keys_key_hash_uidx" ON "application_keys" ("key_hash");
--> statement-breakpoint
CREATE TABLE "application_key_rate_limit_buckets" (
  "api_key_id" text NOT NULL REFERENCES "application_keys"("id") ON DELETE CASCADE,
  "period" text NOT NULL CONSTRAINT "application_key_rate_limit_buckets_period_check" CHECK ("period" IN ('minute', 'day')),
  "window_started_at" timestamp with time zone NOT NULL,
  "count" integer NOT NULL,
  CONSTRAINT "application_key_rate_limit_buckets_api_key_id_period_pk" PRIMARY KEY ("api_key_id", "period")
);
--> statement-breakpoint
LOCK TABLE "member_events" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
--> statement-breakpoint
LOCK TABLE "members", "user" IN ACCESS EXCLUSIVE MODE NOWAIT;
--> statement-breakpoint
CREATE TABLE "member_sign_in_proofs" (
  "tenant_id" text NOT NULL,
  "event_id" text NOT NULL,
  "member_id" text NOT NULL,
  "user_id" text NOT NULL,
  CONSTRAINT "member_sign_in_proofs_tenant_id_event_id_pk" PRIMARY KEY ("tenant_id", "event_id"),
  CONSTRAINT "member_sign_in_proofs_event_fk"
    FOREIGN KEY ("tenant_id", "event_id") REFERENCES "member_events"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "member_sign_in_proofs_member_fk"
    FOREIGN KEY ("tenant_id", "member_id") REFERENCES "members"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "member_sign_in_proofs_account_fk"
    FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX "member_sign_in_proofs_member_account_idx" ON "member_sign_in_proofs" ("tenant_id", "member_id", "user_id");
--> statement-breakpoint
CREATE INDEX "member_sign_in_proofs_account_idx" ON "member_sign_in_proofs" ("user_id");
--> statement-breakpoint
ALTER TABLE "members"
  ADD COLUMN "sign_in_incarnation" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid,
  ALTER COLUMN "sign_in_incarnation" SET DEFAULT gen_random_uuid();
--> statement-breakpoint
ALTER TABLE "user"
  ADD COLUMN "sign_in_incarnation" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid,
  ALTER COLUMN "sign_in_incarnation" SET DEFAULT gen_random_uuid();
--> statement-breakpoint
CREATE TRIGGER "clear_member_sign_in_proofs_on_membership_change"
  BEFORE UPDATE ON "members" FOR EACH ROW
  WHEN (OLD."tenant_id" IS DISTINCT FROM NEW."tenant_id"
    OR OLD."id" IS DISTINCT FROM NEW."id"
    OR OLD."user_id" IS DISTINCT FROM NEW."user_id"
    OR OLD."deleted_at" IS DISTINCT FROM NEW."deleted_at")
  EXECUTE FUNCTION "clear_member_sign_in_proofs"();
--> statement-breakpoint
CREATE TRIGGER "clear_account_sign_in_proofs_on_account_id_change"
  BEFORE UPDATE ON "user" FOR EACH ROW
  WHEN (OLD."id" IS DISTINCT FROM NEW."id")
  EXECUTE FUNCTION "clear_account_sign_in_proofs"();
