ALTER TABLE "marketing_outbox"
  ADD COLUMN "uncertain_at" timestamptz,
  ADD COLUMN "uncertain_cause" text,
  ADD COLUMN "transient_failures" integer NOT NULL DEFAULT 0,
  ADD COLUMN "resolution" text,
  ADD COLUMN "resolved_at" timestamptz,
  ADD COLUMN "resolved_by" text,
  ADD COLUMN "operator_retries" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE "marketing_outbox" SET "uncertain_at" = "updated_at", "uncertain_cause" = 'legacy' WHERE "status" = 'uncertain';
--> statement-breakpoint
CREATE INDEX "marketing_outbox_uncertain_idx" ON "marketing_outbox" ("tenant_id", "uncertain_at") WHERE "status" = 'uncertain';
--> statement-breakpoint
CREATE INDEX "marketing_outbox_resolution_idx" ON "marketing_outbox" ("tenant_id", "resolution") WHERE "resolution" IS NOT NULL;
