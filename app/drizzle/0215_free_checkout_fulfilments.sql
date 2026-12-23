CREATE TABLE "free_checkout_fulfilments" (
  "event_id" text NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "checkout_snapshot_id" text,
  "event" jsonb NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL CONSTRAINT "free_checkout_fulfilments_status_check" CHECK ("status" IN ('pending', 'completed', 'failed')),
  "attempts" integer DEFAULT 0 NOT NULL CONSTRAINT "free_checkout_fulfilments_attempts_check" CHECK ("attempts" >= 0),
  "next_attempt_at" timestamp with time zone,
  "locked_at" timestamp with time zone,
  "last_error" text,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL,
  CONSTRAINT "free_checkout_fulfilments_tenant_id_event_id_pk" PRIMARY KEY ("tenant_id", "event_id")
);
--> statement-breakpoint
CREATE INDEX "free_checkout_fulfilments_due_idx" ON "free_checkout_fulfilments" ("status", "next_attempt_at");
--> statement-breakpoint
CREATE INDEX "free_checkout_fulfilments_tenant_idx" ON "free_checkout_fulfilments" ("tenant_id");
