CREATE UNIQUE INDEX "tenant_domains_verified_domain_uidx" ON "tenant_domains" ("domain") WHERE "verified" = true;
--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_domains_tenant_domain_uidx" ON "tenant_domains" ("tenant_id", "domain");
--> statement-breakpoint
CREATE INDEX "tenant_domains_domain_idx" ON "tenant_domains" ("domain");
--> statement-breakpoint
CREATE INDEX "tenant_domains_expiry_idx" ON "tenant_domains" ("created_at") WHERE "kind" = 'custom' AND "verified" = false;
--> statement-breakpoint
DROP INDEX "tenant_domains_domain_uidx";
