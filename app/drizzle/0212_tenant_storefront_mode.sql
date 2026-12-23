ALTER TABLE "tenants"
  ADD COLUMN IF NOT EXISTS "storefront_mode" text NOT NULL DEFAULT 'builtin',
  ADD COLUMN IF NOT EXISTS "storefront_external_origin" text;
--> statement-breakpoint
ALTER TABLE "tenants"
  DROP CONSTRAINT IF EXISTS "tenants_storefront_mode_check",
  ADD CONSTRAINT "tenants_storefront_mode_check" CHECK ("storefront_mode" IN ('builtin', 'external'));
--> statement-breakpoint
ALTER TABLE "tenants"
  DROP CONSTRAINT IF EXISTS "tenants_storefront_external_origin_check",
  ADD CONSTRAINT "tenants_storefront_external_origin_check" CHECK ("storefront_mode" = 'external' OR "storefront_external_origin" IS NULL);
--> statement-breakpoint
UPDATE "tenants" SET "storefront_mode" = 'external' WHERE jsonb_array_length("checkout_return_origins") > 0;
