CREATE INDEX "suppressions_tenant_email_hmac_idx" ON "suppressions" ("tenant_id", "email_hmac");
--> statement-breakpoint
CREATE INDEX "members_tenant_live_email_idx" ON "members" ("tenant_id", lower(btrim("email"))) WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE TABLE "erased_contact_addresses" (
  "tenant_id" text NOT NULL REFERENCES "tenants" ("id") ON DELETE CASCADE,
  "contact_id" text NOT NULL,
  "email_hmac" text NOT NULL,
  "erased_at" timestamptz NOT NULL,
  CONSTRAINT "erased_contact_addresses_tenant_id_contact_id_erased_at_pk" PRIMARY KEY ("tenant_id", "contact_id", "erased_at")
);
--> statement-breakpoint
CREATE INDEX "erased_contact_addresses_tenant_email_hmac_idx" ON "erased_contact_addresses" ("tenant_id", "email_hmac");
--> statement-breakpoint
INSERT INTO "erased_contact_addresses" ("tenant_id", "contact_id", "email_hmac", "erased_at")
SELECT event."tenant_id", event."subject_id", contact."email_hmac", event."occurred_at"::timestamptz
FROM "marketing_directory_events" AS event
JOIN "marketing_contacts" AS contact
  ON contact."tenant_id" = event."tenant_id" AND contact."id" = event."subject_id"
  AND contact."updated_at" = event."occurred_at"
WHERE event."subject_kind" = 'contact' AND event."type" = 'contact_erased'
ON CONFLICT ("tenant_id", "contact_id", "erased_at") DO NOTHING;
