CREATE INDEX suppressions_erasure_tenant_email_hmac_idx ON suppressions (tenant_id, email_hmac) WHERE reason = 'erasure';
