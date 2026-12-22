ALTER TABLE "order_shipment_tracking_events"
  ADD COLUMN IF NOT EXISTS "environment" text NOT NULL DEFAULT 'production';
--> statement-breakpoint
ALTER TABLE "order_shipment_tracking_events"
  DROP CONSTRAINT IF EXISTS "order_shipment_tracking_events_environment_check";
--> statement-breakpoint
ALTER TABLE "order_shipment_tracking_events"
  ADD CONSTRAINT "order_shipment_tracking_events_environment_check" CHECK ("environment" IN ('sandbox', 'production'));
--> statement-breakpoint
DROP INDEX IF EXISTS "order_shipment_tracking_events_provider_event_uidx";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shipment_tracking_tenant_env_provider_event_uidx"
  ON "order_shipment_tracking_events" ("tenant_id", "environment", "provider", "provider_event_id");
--> statement-breakpoint
ALTER TABLE "order_shipment_tracking_events"
  ALTER COLUMN "environment" DROP DEFAULT;
--> statement-breakpoint
UPDATE "order_shipments"
SET "tracking_refresh_due_at" = CURRENT_TIMESTAMP
WHERE "provider" = 'inpost_shipx'
  AND "bought_at" IS NOT NULL AND "provider_shipment_id" IS NOT NULL
  AND "tracking_refresh_due_at" IS NULL
  AND "status" NOT IN ('delivered', 'returned', 'returned_to_sender', 'canceled', 'cancelled');
