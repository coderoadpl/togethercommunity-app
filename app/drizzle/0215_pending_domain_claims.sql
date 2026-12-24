CREATE INDEX "tenant_domains_expiry_idx" ON "tenant_domains" ("created_at") WHERE "kind" = 'custom' AND "verified" = false;
