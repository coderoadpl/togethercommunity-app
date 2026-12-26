CREATE TABLE IF NOT EXISTS "order_shipment_tracking_events" (
  "id" text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "sequence" bigserial NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "order_id" text NOT NULL,
  "provider" text NOT NULL,
  "provider_shipment_id" text,
  "provider_event_id" text NOT NULL,
  "raw_status" text NOT NULL,
  "status" text NOT NULL,
  "occurred_at" timestamptz NOT NULL,
  "received_at" timestamptz NOT NULL,
  "details" jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT "order_shipment_tracking_events_provider_check" CHECK ("provider" IN ('inpost_shipx', 'furgonetka'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "order_shipment_tracking_events_provider_event_uidx"
  ON "order_shipment_tracking_events" ("provider", "provider_event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "order_shipment_tracking_events_tenant_order_occurred_idx"
  ON "order_shipment_tracking_events" ("tenant_id", "order_id", "occurred_at", "sequence");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shipx_tracking_webhooks" (
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "environment" text NOT NULL,
  "organization_id" text NOT NULL,
  "nonce" text NOT NULL,
  "hash" text NOT NULL,
  "generation" text NOT NULL,
  "updated_at" timestamptz NOT NULL,
  CONSTRAINT "shipx_tracking_webhooks_environment_check" CHECK ("environment" IN ('sandbox', 'production'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shipx_tracking_webhooks_tenant_slot_uidx"
  ON "shipx_tracking_webhooks" ("tenant_id", "environment");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shipx_tracking_webhooks_hash_uidx"
  ON "shipx_tracking_webhooks" ("hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "order_shipments_shipx_due_idx"
  ON "order_shipments" ("tracking_refresh_due_at")
  WHERE "provider" = 'inpost_shipx' AND "tracking_refresh_due_at" IS NOT NULL AND "bought_at" IS NOT NULL;
