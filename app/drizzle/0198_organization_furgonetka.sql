CREATE TABLE "organization_furgonetka_slots" (
  "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "slot" text NOT NULL,
  "generation" text NOT NULL,
  "attempt" text,
  "company_id" bigint,
  "defaults" jsonb,
  "grant" jsonb,
  "expires_at" bigint,
  "refresh_version" integer NOT NULL DEFAULT 0,
  "refresh_claim_until" bigint,
  "reconnect_required" boolean NOT NULL DEFAULT false,
  "webhook_nonce" text,
  "webhook_hash" text,
  "webhook_generation" text,
  CONSTRAINT "organization_furgonetka_slots_organization_id_slot_pk" PRIMARY KEY ("organization_id", "slot"),
  CONSTRAINT "organization_furgonetka_slots_slot_check" CHECK ("slot" IN ('sandbox', 'production'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "organization_furgonetka_slots_webhook_hash_uidx" ON "organization_furgonetka_slots" ("webhook_hash") WHERE "webhook_hash" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE "organization_furgonetka_oauth_states" (
  "organization_id" text NOT NULL,
  "slot" text NOT NULL,
  "hash" text NOT NULL,
  "session_id" text NOT NULL,
  "actor_id" text NOT NULL,
  "redirect_uri" text NOT NULL,
  "generation" text NOT NULL,
  "replace_company" boolean NOT NULL,
  "expires_at" bigint NOT NULL,
  CONSTRAINT "organization_furgonetka_oauth_states_organization_id_slot_pk" PRIMARY KEY ("organization_id", "slot"),
  CONSTRAINT "organization_furgonetka_oauth_states_slot_fk" FOREIGN KEY ("organization_id", "slot") REFERENCES "organization_furgonetka_slots"("organization_id", "slot") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX "organization_furgonetka_oauth_states_org_hash_uidx" ON "organization_furgonetka_oauth_states" ("organization_id", "hash");
--> statement-breakpoint
ALTER TABLE "tenant_config_sources"
  DROP CONSTRAINT "tenant_config_sources_config_group_check",
  ADD CONSTRAINT "tenant_config_sources_config_group_check" CHECK ("config_group" IN ('payments_live', 'payments_test', 'invoicing', 'email_transport', 'telemetry', 'shipping_carrier', 'shipping_furgonetka'));
