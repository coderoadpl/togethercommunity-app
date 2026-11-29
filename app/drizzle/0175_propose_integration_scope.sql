SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "shop_management_keys" DROP CONSTRAINT "shop_management_keys_propose_scopes_check";
--> statement-breakpoint
ALTER TABLE "shop_management_keys" ADD CONSTRAINT "shop_management_keys_propose_scopes_check" CHECK (
  "mode" <> 'propose'
  OR NOT (
    "scopes" ? 'shop:fulfilment:write'
    OR ("scopes" ? 'shop:integrations:read' AND "scopes" ? 'shop:integrations:write')
  )
);
