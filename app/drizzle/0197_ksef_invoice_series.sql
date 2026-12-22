CREATE TABLE "ksef_invoice_series" (
  "series" text PRIMARY KEY,
  "tenant_id" text CONSTRAINT "ksef_invoice_series_tenant_id_key" UNIQUE REFERENCES "tenants"("id") ON DELETE SET NULL,
  "reserved_at" text NOT NULL,
  "reserved_by_user_id" text NOT NULL,
  CONSTRAINT "ksef_invoice_series_series_check" CHECK ("series" ~ '^[A-Z0-9]{1,12}$')
);
