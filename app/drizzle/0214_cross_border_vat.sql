ALTER TABLE "tenants" ADD COLUMN "cross_border_vat" jsonb;
--> statement-breakpoint
CREATE TABLE "order_vat_decisions" (
  "order_id" text PRIMARY KEY,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "mode" text NOT NULL,
  "status" text NOT NULL,
  "tax_year" integer NOT NULL,
  "decided_at" timestamp with time zone NOT NULL,
  "threshold_net_pln_cents" bigint,
  "threshold_exceeded" boolean NOT NULL DEFAULT false,
  "domestic" boolean NOT NULL,
  "business_buyer" boolean NOT NULL,
  "decision" jsonb NOT NULL,
  "sequence" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  CONSTRAINT "order_vat_decisions_tenant_order_fk" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders"("tenant_id", "id"),
  CONSTRAINT "order_vat_decisions_mode_check" CHECK ("mode" IN ('live', 'test')),
  CONSTRAINT "order_vat_decisions_status_check" CHECK ("status" IN ('decided', 'manual', 'pending')),
  CONSTRAINT "order_vat_decisions_decision_object_check" CHECK (jsonb_typeof("decision") = 'object'),
  CONSTRAINT "order_vat_decisions_threshold_check" CHECK ("threshold_net_pln_cents" IS NULL OR "threshold_net_pln_cents" >= 0),
  CONSTRAINT "order_vat_decisions_pending_check" CHECK (("status" = 'pending') = ("threshold_net_pln_cents" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "order_vat_decisions_tenant_mode_year_idx" ON "order_vat_decisions" ("tenant_id", "mode", "tax_year", "sequence");
