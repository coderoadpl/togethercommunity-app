ALTER TABLE "tenant_audit_events" ADD COLUMN "related_member_id" text;
--> statement-breakpoint
ALTER TABLE "product_grants" ADD COLUMN "transferred_from_member_id" text;
