SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SET LOCAL statement_timeout = '30s';
--> statement-breakpoint
ALTER TABLE "furgonetka_slots"
  ADD COLUMN "webhook_nonce" text,
  ADD COLUMN "webhook_hash" text,
  ADD COLUMN "webhook_generation" text;
--> statement-breakpoint
CREATE UNIQUE INDEX "furgonetka_slots_webhook_hash_uidx" ON "furgonetka_slots" ("webhook_hash") WHERE "webhook_hash" IS NOT NULL;
--> statement-breakpoint
SET LOCAL statement_timeout = DEFAULT;
--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
