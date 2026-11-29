ALTER TABLE "email_outbox"
  ADD COLUMN "owner_member_id" text,
  ADD COLUMN "owner_contact_id" text,
  ADD COLUMN "owner_recorded_at" timestamp with time zone,
  ADD COLUMN "redacted_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_tenant_owner_member_fk" FOREIGN KEY ("tenant_id","owner_member_id") REFERENCES "public"."members"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "email_outbox_tenant_owner_member_created_id_idx" ON "email_outbox" USING btree ("tenant_id","owner_member_id","created_at","id") WHERE "email_outbox"."owner_member_id" is not null;
--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_tenant_owner_contact_fk" FOREIGN KEY ("tenant_id","owner_contact_id") REFERENCES "public"."marketing_contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "email_outbox_tenant_owner_contact_created_id_idx" ON "email_outbox" USING btree ("tenant_id","owner_contact_id","created_at","id") WHERE "email_outbox"."owner_contact_id" is not null;
--> statement-breakpoint
ALTER TABLE "campaign_sends"
  ADD COLUMN "owner_member_id" text,
  ADD COLUMN "owner_contact_id" text,
  ADD COLUMN "owner_recorded_at" timestamp with time zone,
  ADD COLUMN "redacted_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "campaign_sends" ADD CONSTRAINT "campaign_sends_tenant_owner_member_fk" FOREIGN KEY ("tenant_id","owner_member_id") REFERENCES "public"."members"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "campaign_sends_tenant_owner_member_created_id_idx" ON "campaign_sends" USING btree ("tenant_id","owner_member_id","created_at","id") WHERE "campaign_sends"."owner_member_id" is not null;
--> statement-breakpoint
ALTER TABLE "campaign_sends" ADD CONSTRAINT "campaign_sends_tenant_owner_contact_fk" FOREIGN KEY ("tenant_id","owner_contact_id") REFERENCES "public"."marketing_contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "campaign_sends_tenant_owner_contact_created_id_idx" ON "campaign_sends" USING btree ("tenant_id","owner_contact_id","created_at","id") WHERE "campaign_sends"."owner_contact_id" is not null;
