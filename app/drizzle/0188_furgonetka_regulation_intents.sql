SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SET LOCAL statement_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "order_shipments" ADD COLUMN "furgonetka_consent" jsonb;
--> statement-breakpoint
ALTER TABLE "order_shipment_events"
  DROP CONSTRAINT "order_shipment_events_type_check",
  ADD CONSTRAINT "order_shipment_events_type_check" CHECK ("type" IN ('attempt_claimed', 'attempt_marked', 'shipment_adopted', 'shipment_created', 'offer_bought', 'payment_failed', 'attempt_released', 'attempt_discarded', 'lease_taken_over', 'label_fetched', 'status_refreshed', 'operation_finished', 'charge_intended', 'regulations_intended', 'regulations_accepted'));
--> statement-breakpoint
SET LOCAL statement_timeout = DEFAULT;
--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
