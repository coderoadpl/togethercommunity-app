SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SET LOCAL statement_timeout = '30s';
--> statement-breakpoint
CREATE TABLE "furgonetka_slots" (
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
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
  "map" jsonb,
  CONSTRAINT "furgonetka_slots_tenant_id_slot_pk" PRIMARY KEY ("tenant_id", "slot"),
  CONSTRAINT "furgonetka_slots_slot_check" CHECK ("slot" IN ('sandbox', 'production'))
);
--> statement-breakpoint
CREATE TABLE "furgonetka_oauth_states" (
  "tenant_id" text NOT NULL,
  "slot" text NOT NULL,
  "hash" text NOT NULL,
  "session_id" text NOT NULL,
  "actor_id" text NOT NULL,
  "redirect_uri" text NOT NULL,
  "generation" text NOT NULL,
  "replace_company" boolean NOT NULL,
  "expires_at" bigint NOT NULL,
  CONSTRAINT "furgonetka_oauth_states_tenant_id_slot_pk" PRIMARY KEY ("tenant_id", "slot"),
  CONSTRAINT "furgonetka_oauth_states_slot_fk" FOREIGN KEY ("tenant_id", "slot") REFERENCES "furgonetka_slots"("tenant_id", "slot") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX "furgonetka_oauth_states_tenant_hash_uidx" ON "furgonetka_oauth_states" ("tenant_id", "hash");
--> statement-breakpoint
SET LOCAL statement_timeout = DEFAULT;
--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
