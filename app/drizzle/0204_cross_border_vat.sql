ALTER TABLE "tenants" ADD COLUMN "cross_border_vat" jsonb;
--> statement-breakpoint
CREATE TABLE "order_vat_decisions" (
  "order_id" text PRIMARY KEY REFERENCES "orders"("id"),
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "tax_year" integer NOT NULL,
  "decided_at" timestamp with time zone NOT NULL,
  "threshold_net_pln_cents" bigint,
  "decision" jsonb NOT NULL,
  CONSTRAINT "order_vat_decisions_decision_object_check" CHECK (jsonb_typeof("decision") = 'object'),
  CONSTRAINT "order_vat_decisions_threshold_check" CHECK ("threshold_net_pln_cents" IS NULL OR "threshold_net_pln_cents" >= 0)
);
--> statement-breakpoint
CREATE INDEX "order_vat_decisions_tenant_year_idx" ON "order_vat_decisions" ("tenant_id", "tax_year");
