import { createHash } from 'node:crypto';
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';

import {
  isSesCredentialKey,
  SES_CREDENTIAL_KEYS,
  type EmailTransportSource,
} from '#core/domain/index.js';

import type { Db } from './client.js';
import { tenantConfigSources, tenants, tenantSecrets } from './app-schema.js';
import { organizations, organizationSecrets } from './organization-schema.js';

interface SecretFingerprintRow {
  key: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  updatedAt: string;
}

export const sesStateFingerprintOf = (
  source: EmailTransportSource,
  sourceUpdatedAt: string | null,
  rows: ReadonlyArray<SecretFingerprintRow | null>,
): string => {
  const byKey = new Map<string, string>();
  for (const row of rows) {
    if (row === null || !isSesCredentialKey(row.key)) continue;
    byKey.set(row.key, `${row.updatedAt}:${row.iv}:${row.authTag}:${row.ciphertext}`);
  }
  const parts = [source, sourceUpdatedAt ?? '', ...SES_CREDENTIAL_KEYS.map((key) => byKey.get(key) ?? '')];
  return createHash('sha256').update(parts.join('\0')).digest('hex');
};

export const readSesVerificationState = async (
  db: Db,
  tenantId: string,
): Promise<{ source: EmailTransportSource; sesStateFingerprint: string }> => {
  const rows = await db.select({
    source: tenantConfigSources.source,
    sourceUpdatedAt: tenantConfigSources.updatedAt,
    workspace: tenantSecrets,
    organization: organizationSecrets,
  }).from(tenants)
    .leftJoin(tenantConfigSources, and(eq(tenantConfigSources.tenantId, tenants.id), eq(tenantConfigSources.configGroup, 'email_transport')))
    .leftJoin(organizations, eq(organizations.id, tenants.organizationId))
    .leftJoin(tenantSecrets, and(isNull(tenantConfigSources.source), eq(tenantSecrets.tenantId, tenants.id), inArray(tenantSecrets.key, SES_CREDENTIAL_KEYS)))
    .leftJoin(organizationSecrets, and(isNotNull(tenantConfigSources.source), eq(organizations.status, 'active'),
      eq(organizationSecrets.organizationId, tenants.organizationId), inArray(organizationSecrets.key, SES_CREDENTIAL_KEYS)))
    .where(eq(tenants.id, tenantId));
  const source: EmailTransportSource = rows[0]?.source ?? 'workspace';
  const sourceUpdatedAt = rows[0]?.sourceUpdatedAt ?? null;
  const secretRows = rows.map((row) => (source === 'organization' ? row.organization : row.workspace));
  return {
    source,
    sesStateFingerprint: sesStateFingerprintOf(source, sourceUpdatedAt, secretRows),
  };
};
