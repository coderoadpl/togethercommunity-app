ALTER TABLE "tenant_config_sources" ADD COLUMN "subfolder" text;
--> statement-breakpoint
ALTER TABLE "tenant_config_sources"
  DROP CONSTRAINT "tenant_config_sources_config_group_check",
  ADD CONSTRAINT "tenant_config_sources_config_group_check" CHECK ("config_group" IN ('payments_live', 'payments_test', 'invoicing', 'email_transport', 'telemetry', 'shipping_carrier', 'shipping_furgonetka', 'storage')),
  ADD CONSTRAINT "tenant_config_sources_subfolder_check" CHECK ("subfolder" IS NULL OR (
    "config_group" = 'storage'
    AND length("subfolder") <= 128
    AND "subfolder" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,62}(/[A-Za-z0-9][A-Za-z0-9._-]{0,62}){0,3}$'
    AND position('..' in "subfolder") = 0
    AND "subfolder" !~* '(^|/)workspaces(/|$)'
  ));
