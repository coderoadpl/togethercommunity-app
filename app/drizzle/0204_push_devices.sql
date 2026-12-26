CREATE TABLE "push_devices" (
  "token" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "platform" text NOT NULL,
  "environment" text NOT NULL,
  "bundle_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "push_devices_tenant_idx" ON "push_devices" ("tenant_id");
--> statement-breakpoint
CREATE INDEX "push_devices_user_tenant_idx" ON "push_devices" ("user_id", "tenant_id");
