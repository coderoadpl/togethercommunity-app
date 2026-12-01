SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SET LOCAL statement_timeout = '15s';
--> statement-breakpoint
ALTER TABLE "shop_management_keys" DROP CONSTRAINT "shop_management_keys_scopes_check";
--> statement-breakpoint
ALTER TABLE "shop_management_keys" ADD CONSTRAINT "shop_management_keys_scopes_check" CHECK (
  jsonb_typeof("scopes") = 'array'
  AND "scopes" <> '[]'::jsonb
  AND "scopes" <@ '["shop:catalog:read", "shop:catalog:write", "shop:orders:read", "shop:fulfilment:write", "shop:settings:read", "shop:settings:write", "shop:integrations:read", "shop:integrations:write", "shop:courses:read", "shop:courses:write", "shop:coupons:read", "shop:coupons:write"]'::jsonb
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "shop_management_keys" VALIDATE CONSTRAINT "shop_management_keys_scopes_check";
--> statement-breakpoint
ALTER TABLE "shop_management_keys" ADD CONSTRAINT "shop_management_keys_direct_coupons_write_check" CHECK (
  "mode" <> 'direct' OR NOT ("scopes" ? 'shop:coupons:write')
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "shop_management_keys" VALIDATE CONSTRAINT "shop_management_keys_direct_coupons_write_check";
--> statement-breakpoint
ALTER TABLE "shop_management_keys" DROP CONSTRAINT "shop_management_keys_propose_read_scopes_check";
--> statement-breakpoint
ALTER TABLE "shop_management_keys" ADD CONSTRAINT "shop_management_keys_propose_read_scopes_check" CHECK (
  "mode" <> 'propose'
  OR (
    (NOT "scopes" ? 'shop:catalog:write' OR "scopes" ? 'shop:catalog:read')
    AND (NOT "scopes" ? 'shop:settings:write' OR "scopes" ? 'shop:settings:read')
    AND (NOT "scopes" ? 'shop:courses:write' OR "scopes" ? 'shop:courses:read')
    AND (NOT "scopes" ? 'shop:coupons:write' OR ("scopes" ? 'shop:coupons:read' AND "scopes" ? 'shop:catalog:read'))
  )
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "shop_management_keys" VALIDATE CONSTRAINT "shop_management_keys_propose_read_scopes_check";
--> statement-breakpoint
ALTER TABLE "change_proposals" DROP CONSTRAINT "change_proposals_target_kind_check";
--> statement-breakpoint
ALTER TABLE "change_proposals" ADD CONSTRAINT "change_proposals_target_kind_check" CHECK (
  "target_kind" IN ('product', 'price', 'sales-link', 'settings', 'course', 'lesson', 'module', 'coupon')
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "change_proposals" VALIDATE CONSTRAINT "change_proposals_target_kind_check";
--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
--> statement-breakpoint
SET LOCAL statement_timeout = DEFAULT;
