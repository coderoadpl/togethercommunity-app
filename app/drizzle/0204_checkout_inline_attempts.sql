CREATE TABLE IF NOT EXISTS "checkout_inline_attempts" (
  "tenant_id" text NOT NULL,
  "attempt_id" text NOT NULL,
  "generation" integer NOT NULL,
  "provider_session_id" text,
  "provider_session_mode" text,
  "unrecorded_since" text,
  "updated_at" text NOT NULL,
  CONSTRAINT "checkout_inline_attempts_tenant_id_attempt_id_pk" PRIMARY KEY("tenant_id","attempt_id"),
  CONSTRAINT "checkout_inline_attempts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action,
  CONSTRAINT "checkout_inline_attempts_session_mode_check" CHECK (("provider_session_id" IS NULL) = ("provider_session_mode" IS NULL) AND ("provider_session_mode" IS NULL OR "provider_session_mode" IN ('live', 'test')))
);
