CREATE TABLE IF NOT EXISTS "surface_assignments" (
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "role" text NOT NULL,
  "domain_id" text NOT NULL REFERENCES "tenant_domains"("id") ON DELETE CASCADE,
  "updated_at" timestamptz NOT NULL,
  CONSTRAINT "surface_assignments_tenant_id_role_pk" PRIMARY KEY ("tenant_id", "role"),
  CONSTRAINT "surface_assignments_role_check" CHECK ("role" IN ('main', 'studio', 'member', 'storefront', 'checkout'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "surface_assignments_domain_idx" ON "surface_assignments" ("tenant_id", "domain_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "surface_assignment_events" (
  "id" text PRIMARY KEY,
  "sequence" bigserial NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "role" text NOT NULL,
  "previous_domain_id" text,
  "new_domain_id" text,
  "actor_user_id" text,
  "at" timestamptz NOT NULL,
  CONSTRAINT "surface_assignment_events_role_check" CHECK ("role" IN ('main', 'studio', 'member', 'storefront', 'checkout')),
  CONSTRAINT "surface_assignment_events_change_check" CHECK ("previous_domain_id" IS DISTINCT FROM "new_domain_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "surface_assignment_events_tenant_sequence_idx" ON "surface_assignment_events" ("tenant_id", "sequence");
--> statement-breakpoint
WITH canonical AS (
  SELECT DISTINCT ON (tenant_id) tenant_id, id,
    date_trunc('milliseconds', COALESCE(verified_at, created_at)) AS assigned_at
  FROM tenant_domains
  WHERE kind = 'custom' AND verified = true
  ORDER BY tenant_id, assigned_at, convert_to(domain, 'UTF8')
), inserted AS (
  INSERT INTO surface_assignments (tenant_id, role, domain_id, updated_at)
  SELECT tenant_id, 'main', id, assigned_at FROM canonical
  WHERE NOT EXISTS (
    SELECT 1 FROM surface_assignment_events
    WHERE surface_assignment_events.id = 'surface-main-backfill:' || canonical.tenant_id
  )
  ON CONFLICT (tenant_id, role) DO NOTHING
  RETURNING tenant_id, domain_id, updated_at
)
INSERT INTO surface_assignment_events (id, tenant_id, role, previous_domain_id, new_domain_id, actor_user_id, at)
SELECT 'surface-main-backfill:' || tenant_id, tenant_id, 'main', NULL, domain_id, NULL, updated_at
FROM inserted
ORDER BY tenant_id
ON CONFLICT (id) DO NOTHING;
