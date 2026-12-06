SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SET LOCAL statement_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "order_shipments"
  DROP CONSTRAINT "order_shipments_provider_check",
  ADD CONSTRAINT "order_shipments_provider_check" CHECK ("provider" IN ('inpost_shipx', 'furgonetka')),
  ADD COLUMN "furgonetka_stage" jsonb,
  ADD COLUMN "furgonetka_charge" jsonb,
  ADD COLUMN "tracking_refresh_due_at" timestamptz,
  ADD COLUMN "tracking_observed_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "order_shipment_events"
  DROP CONSTRAINT "order_shipment_events_provider_check",
  ADD CONSTRAINT "order_shipment_events_provider_check" CHECK ("provider" IN ('inpost_shipx', 'furgonetka')),
  DROP CONSTRAINT "order_shipment_events_type_check",
  ADD CONSTRAINT "order_shipment_events_type_check" CHECK ("type" IN ('attempt_claimed', 'attempt_marked', 'shipment_adopted', 'shipment_created', 'offer_bought', 'payment_failed', 'attempt_released', 'attempt_discarded', 'lease_taken_over', 'label_fetched', 'status_refreshed', 'operation_finished', 'charge_intended'));
--> statement-breakpoint
CREATE UNIQUE INDEX "order_shipments_furgonetka_package_uidx" ON "order_shipments" ("tenant_id", "environment", "organization_id", "provider_shipment_id") WHERE "provider" = 'furgonetka' AND "provider_shipment_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "order_shipments_furgonetka_due_idx" ON "order_shipments" ("tracking_refresh_due_at") WHERE "provider" = 'furgonetka' AND "tracking_refresh_due_at" IS NOT NULL;
--> statement-breakpoint
SET LOCAL statement_timeout = DEFAULT;
--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
