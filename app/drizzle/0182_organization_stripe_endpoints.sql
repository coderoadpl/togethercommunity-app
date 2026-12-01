CREATE TABLE "organization_stripe_endpoints" (
  "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "mode" text NOT NULL,
  "endpoint_id" text NOT NULL,
  "ciphertext" text NOT NULL,
  "iv" text NOT NULL,
  "auth_tag" text NOT NULL,
  "previous_ciphertext" text,
  "previous_iv" text,
  "previous_auth_tag" text,
  "previous_expires_at" text,
  "api_version" text NOT NULL,
  "updated_at" text NOT NULL,
  "updated_by_user_id" text NOT NULL,
  CONSTRAINT "organization_stripe_endpoints_organization_id_mode_pk" PRIMARY KEY ("organization_id", "mode"),
  CONSTRAINT "organization_stripe_endpoints_mode_check" CHECK ("mode" IN ('live', 'test')),
  CONSTRAINT "organization_stripe_endpoints_previous_secret_check" CHECK (
    ("previous_ciphertext" IS NULL AND "previous_iv" IS NULL AND "previous_auth_tag" IS NULL AND "previous_expires_at" IS NULL)
    OR
    ("previous_ciphertext" IS NOT NULL AND "previous_iv" IS NOT NULL AND "previous_auth_tag" IS NOT NULL AND "previous_expires_at" IS NOT NULL)
  )
);
