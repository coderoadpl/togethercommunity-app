WITH canonical AS (
  SELECT DISTINCT ON (tenant_id) tenant_id, id,
    date_trunc('milliseconds', COALESCE(verified_at, created_at)) AS assigned_at
  FROM tenant_domains
  WHERE kind = 'custom' AND verified = true
    AND NOT EXISTS (
      SELECT 1 FROM surface_assignments
      WHERE surface_assignments.tenant_id = tenant_domains.tenant_id
    )
  ORDER BY tenant_id, assigned_at, convert_to(domain, 'UTF8')
), inserted AS (
  INSERT INTO surface_assignments (tenant_id, role, domain_id, updated_at)
  SELECT tenant_id, 'main', id, assigned_at FROM canonical
  WHERE NOT EXISTS (
    SELECT 1 FROM surface_assignment_events
    WHERE surface_assignment_events.id = 'surface-main-first-verified:' || canonical.tenant_id
  )
  ON CONFLICT (tenant_id, role) DO NOTHING
  RETURNING tenant_id, domain_id, updated_at
)
INSERT INTO surface_assignment_events (id, tenant_id, role, previous_domain_id, new_domain_id, actor_user_id, at)
SELECT 'surface-main-first-verified:' || tenant_id, tenant_id, 'main', NULL, domain_id, NULL, updated_at
FROM inserted
ORDER BY tenant_id
ON CONFLICT (id) DO NOTHING;
