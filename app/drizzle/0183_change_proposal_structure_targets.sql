SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SET LOCAL statement_timeout = '15s';
--> statement-breakpoint
ALTER TABLE "change_proposals" DROP CONSTRAINT "change_proposals_target_kind_check";
--> statement-breakpoint
ALTER TABLE "change_proposals" ADD CONSTRAINT "change_proposals_target_kind_check" CHECK (
  "target_kind" IN ('product', 'price', 'sales-link', 'settings', 'course', 'lesson', 'module')
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "change_proposals" VALIDATE CONSTRAINT "change_proposals_target_kind_check";
--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
--> statement-breakpoint
SET LOCAL statement_timeout = DEFAULT;
