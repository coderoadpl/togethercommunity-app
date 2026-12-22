ALTER TABLE "products"
  ADD COLUMN IF NOT EXISTS "variant_position" integer;
--> statement-breakpoint
ALTER TABLE "products"
  ADD CONSTRAINT "products_variant_position_check" CHECK ("variant_position" IS NULL OR "variant_position" BETWEEN 0 AND 9999);
