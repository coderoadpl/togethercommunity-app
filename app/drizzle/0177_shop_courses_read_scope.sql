SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SET LOCAL statement_timeout = '15s';
--> statement-breakpoint
ALTER TABLE "shop_management_keys" DROP CONSTRAINT "shop_management_keys_scopes_check";
--> statement-breakpoint
ALTER TABLE "shop_management_keys" ADD CONSTRAINT "shop_management_keys_scopes_check" CHECK (
  jsonb_typeof("scopes") = 'array'
  AND "scopes" <> '[]'::jsonb
  AND "scopes" <@ '["shop:catalog:read", "shop:catalog:write", "shop:orders:read", "shop:fulfilment:write", "shop:settings:read", "shop:settings:write", "shop:integrations:read", "shop:integrations:write", "shop:courses:read"]'::jsonb
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "shop_management_keys" VALIDATE CONSTRAINT "shop_management_keys_scopes_check";
--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
--> statement-breakpoint
SET LOCAL statement_timeout = DEFAULT;
