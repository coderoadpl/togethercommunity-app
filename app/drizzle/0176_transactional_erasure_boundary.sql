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
LOCK TABLE public.marketing_directory_events IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
CREATE INDEX "members_tenant_live_email_idx" ON "members" ("tenant_id", lower(btrim("email"))) WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "suppressions_tenant_email_hmac_idx" ON "suppressions" ("tenant_id", "email_hmac");
--> statement-breakpoint
CREATE FUNCTION public.record_erased_contact_address() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public.erased_contact_addresses (tenant_id, contact_id, email_hmac, erased_at)
  SELECT NEW.tenant_id, NEW.subject_id, contact.email_hmac, NEW.occurred_at::timestamptz
  FROM public.marketing_contacts AS contact
  WHERE contact.tenant_id = NEW.tenant_id AND contact.id = NEW.subject_id
  ON CONFLICT (tenant_id, contact_id, erased_at) DO NOTHING;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER marketing_directory_events_record_erased_contact_address
AFTER INSERT ON public.marketing_directory_events
FOR EACH ROW WHEN (NEW.subject_kind = 'contact' AND NEW.type = 'contact_erased')
EXECUTE FUNCTION public.record_erased_contact_address();
--> statement-breakpoint
INSERT INTO "erased_contact_addresses" ("tenant_id", "contact_id", "email_hmac", "erased_at")
SELECT event."tenant_id", event."subject_id", contact."email_hmac", event."occurred_at"::timestamptz
FROM "marketing_directory_events" AS event
JOIN "marketing_contacts" AS contact
  ON contact."tenant_id" = event."tenant_id" AND contact."id" = event."subject_id"
  AND contact."updated_at" = event."occurred_at"
WHERE event."subject_kind" = 'contact' AND event."type" = 'contact_erased'
ON CONFLICT ("tenant_id", "contact_id", "erased_at") DO NOTHING;
