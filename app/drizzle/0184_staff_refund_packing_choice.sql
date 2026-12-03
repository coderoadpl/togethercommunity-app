SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "order_staff_refunds" ADD COLUMN "packing_choice_offered" boolean;
--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
