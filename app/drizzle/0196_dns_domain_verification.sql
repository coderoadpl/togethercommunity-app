ALTER TABLE "tenant_domains"
  ADD COLUMN "ownership_token" text,
  ADD COLUMN "ownership_verified_at" timestamptz,
  ADD COLUMN "routing_verified_at" timestamptz,
  ADD CONSTRAINT "tenant_domains_dns_proofs_check" CHECK (
    "provider" <> 'dns' OR (
      "kind" = 'custom' AND "ownership_token" IS NOT NULL
      AND ("routing_verified_at" IS NULL OR "ownership_verified_at" IS NOT NULL)
      AND (NOT "verified" OR (
        "verified_at" IS NOT NULL AND "ownership_verified_at" IS NOT NULL AND "routing_verified_at" IS NOT NULL
      ))
    )
  ) NOT VALID;
