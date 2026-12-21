import { describe, expect, it } from 'vitest';

import {
  CONFIG_GROUP_POLICY,
  CONFIG_GROUPS,
  err,
  notFound,
  ok,
  organizationSecretKeySchema,
  tenantSecretKeySchema,
  type ConfigGroup,
  type OrganizationSecret,
  type OrganizationSecretKey,
  type OrganizationStorageConfiguration,
} from '#core/domain/index.js';
import type { EffectiveTenantConfigReader, InheritedStorage, SecretCrypto, StorageInEffect, TenantSecretResolver } from '#core/server/index.js';

import { createEffectiveTenantSecretResolver } from './effective-tenant-secret-resolver.js';

const workspaceSecrets: TenantSecretResolver = {
  resolve: async (tenantId, key) => key === 'bunny.apiKey' ? err(notFound('absent')) : ok(`workspace:${tenantId}:${key}`),
};

const crypto: SecretCrypto = {
  encrypt: () => ({ ciphertext: 'x', iv: 'y', authTag: 'z' }),
  decrypt: ({ ciphertext }) => ok(`decrypted:${ciphertext}`),
};

const organizationSecret = (key: OrganizationSecretKey): OrganizationSecret => ({
  id: `org-secret-${key}`, organizationId: 'org-1', key, ciphertext: `org:${key}`, iv: 'iv', authTag: 'tag',
  maskedPreview: '***', updatedAt: '2026-11-15T10:00:00.000Z',
});

const readerFor = (
  sources: ReadonlySet<ConfigGroup>,
  secrets: ReadonlySet<OrganizationSecretKey>,
  calls: OrganizationSecretKey[] = [],
): Pick<EffectiveTenantConfigReader, 'findInheritedSecret' | 'findStorageInEffect'> => ({
  findStorageInEffect: async () => ({ source: 'workspace' }),
  findInheritedSecret: async (_tenantId, key) => {
    calls.push(key);
    const group = CONFIG_GROUP_POLICY[key];
    if (group === 'workspace' || !sources.has(group)) return { source: 'workspace' };
    return { source: 'organization', value: secrets.has(key) ? organizationSecret(key) : null };
  },
});

const allGroups: ReadonlySet<ConfigGroup> = new Set(CONFIG_GROUPS);

describe('createEffectiveTenantSecretResolver', () => {
  it('returns the organization value for every inheritable key of a switched group', async () => {
    const resolver = createEffectiveTenantSecretResolver(
      workspaceSecrets, readerFor(allGroups, new Set(organizationSecretKeySchema.options)), crypto,
    );
    const blockedInherited = new Set(['shipx.organizationId', 'shipx.token']);
    for (const key of organizationSecretKeySchema.options.filter((candidate) => !blockedInherited.has(candidate) && !candidate.startsWith('ses.') && !candidate.startsWith('furgonetka.') && candidate !== 's3.configuration')) {
      expect(await resolver.resolve('acme', key)).toEqual(ok(`decrypted:org:${key}`));
    }
    for (const key of ['shipx.organizationId', 'shipx.token'] as const) {
      expect(await resolver.resolve('acme', key)).toEqual(err(notFound('Inherited single-connection ShipX secret is not available')));
    }
    for (const key of ['furgonetka.sandbox.clientId', 'furgonetka.sandbox.clientSecret', 'furgonetka.production.clientId', 'furgonetka.production.clientSecret'] as const) {
      expect(await resolver.resolve('acme', key)).toEqual(err(notFound('Inherited Furgonetka secret is not available')));
    }
  });

  it('refuses inherited SES credentials even when organization and workspace rows both exist', async () => {
    const resolver = createEffectiveTenantSecretResolver(workspaceSecrets, readerFor(allGroups, new Set(organizationSecretKeySchema.options)), crypto);
    for (const key of ['ses.accessKeyId', 'ses.secretAccessKey', 'ses.region'] as const) {
      expect(await resolver.resolve('acme', key)).toEqual(err(notFound('Inherited SES is not available')));
    }
  });

  it('answers not_found instead of the workspace row when the organization has no value', async () => {
    const resolver = createEffectiveTenantSecretResolver(workspaceSecrets, readerFor(allGroups, new Set()), crypto);
    expect(await resolver.resolve('acme', 'stripe.restrictedKey')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await resolver.resolve('acme', 'ifirma.invoiceApiKey')).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('keeps every never-inherit key on the workspace without asking for the organization', async () => {
    const calls: OrganizationSecretKey[] = [];
    const resolver = createEffectiveTenantSecretResolver(
      workspaceSecrets, readerFor(allGroups, new Set(organizationSecretKeySchema.options), calls), crypto,
    );
    const neverInherited = tenantSecretKeySchema.options.filter((key) => CONFIG_GROUP_POLICY[key] === 'workspace');
    for (const key of neverInherited) {
      expect(await resolver.resolve('acme', key)).toEqual(await workspaceSecrets.resolve('acme', key));
    }
    expect(await resolver.resolve('acme', 'stripe.webhookSecret')).toEqual(ok('workspace:acme:stripe.webhookSecret'));
    expect(calls).toEqual([]);
  });

  it('inherits only the groups that have a source row', async () => {
    const resolver = createEffectiveTenantSecretResolver(
      workspaceSecrets, readerFor(new Set(['payments_live']), new Set(organizationSecretKeySchema.options)), crypto,
    );
    expect(await resolver.resolve('acme', 'stripe.restrictedKey')).toEqual(ok('decrypted:org:stripe.restrictedKey'));
    expect(await resolver.resolve('acme', 'stripe.testRestrictedKey')).toEqual(ok('workspace:acme:stripe.testRestrictedKey'));
    expect(await resolver.resolve('acme', 'smtp.host')).toEqual(ok('workspace:acme:smtp.host'));
  });
});

const organizationStorage: OrganizationStorageConfiguration = {
  provider: 'cloudflare_r2',
  endpoint: 'https://account.r2.example.test',
  region: 'auto',
  bucket: 'holding-files',
  accessKeyId: 'organization-key-id',
  secretAccessKey: 'organization-secret',
  rootPrefix: 'shops',
};

const storageSecret = (stored: string): OrganizationSecret => ({ ...organizationSecret('s3.configuration'), ciphertext: stored });

const plainCrypto: SecretCrypto = {
  encrypt: () => ({ ciphertext: 'x', iv: 'y', authTag: 'z' }),
  decrypt: ({ ciphertext }) => ok(ciphertext),
};

const storageResolver = (storageOf: (tenantId: string) => StorageInEffect, secretLookups: OrganizationSecretKey[] = []) =>
  createEffectiveTenantSecretResolver(
    workspaceSecrets,
    {
      findStorageInEffect: async (tenantId) => storageOf(tenantId),
      findInheritedSecret: async (_tenantId, key) => {
        secretLookups.push(key);
        return { source: 'organization', value: storageSecret(JSON.stringify(organizationStorage)) };
      },
    },
    plainCrypto,
  );

const inheriting = (subfolder: string | null, stored: string | null = JSON.stringify(organizationStorage)): InheritedStorage => ({
  source: 'organization',
  subfolder,
  switchedAt: '2026-12-01T10:00:00.000Z',
  secret: stored === null ? null : storageSecret(stored),
});

const resolvedStorage = async (resolver: TenantSecretResolver, tenantId: string): Promise<unknown> => {
  const resolved = await resolver.resolve(tenantId, 's3.configuration');
  return resolved.ok ? JSON.parse(resolved.value) : resolved;
};

describe('createEffectiveTenantSecretResolver storage', () => {
  it("resolves the organization connection under the workspace's own prefix", async () => {
    const resolver = storageResolver(() => inheriting('acme-shop'));
    expect(await resolvedStorage(resolver, 'tenant-acme')).toEqual({
      provider: 'cloudflare_r2',
      endpoint: 'https://account.r2.example.test',
      region: 'auto',
      bucket: 'holding-files',
      accessKeyId: 'organization-key-id',
      secretAccessKey: 'organization-secret',
      keyPrefix: 'shops/acme-shop/workspaces/tenant-acme',
    });
  });

  it('gives two workspaces separate prefixes without a subfolder and with the same subfolder', async () => {
    const withoutSubfolder = storageResolver(() => inheriting(null));
    expect(await resolvedStorage(withoutSubfolder, 'tenant-acme')).toMatchObject({ keyPrefix: 'shops/workspaces/tenant-acme' });
    expect(await resolvedStorage(withoutSubfolder, 'tenant-studio')).toMatchObject({ keyPrefix: 'shops/workspaces/tenant-studio' });
    const sameSubfolder = storageResolver(() => inheriting('shared'));
    expect(await resolvedStorage(sameSubfolder, 'tenant-acme')).toMatchObject({ keyPrefix: 'shops/shared/workspaces/tenant-acme' });
    expect(await resolvedStorage(sameSubfolder, 'tenant-studio')).toMatchObject({ keyPrefix: 'shops/shared/workspaces/tenant-studio' });
  });

  it("uses the workspace's own connection while the workspace does not inherit, also when the organization has one", async () => {
    const lookups: OrganizationSecretKey[] = [];
    const resolver = storageResolver(() => ({ source: 'workspace' }), lookups);
    expect(await resolver.resolve('tenant-acme', 's3.configuration')).toEqual(ok('workspace:tenant-acme:s3.configuration'));
    expect(lookups).toEqual([]);
  });

  it.each([
    ['is missing', null],
    ['is not JSON', 'not json'],
    ['has an unsafe root prefix', JSON.stringify({ ...organizationStorage, rootPrefix: '../other' })],
    ['has no root prefix field', JSON.stringify({ ...organizationStorage, rootPrefix: undefined })],
  ])('answers not_found and never the saved workspace connection when the organization connection %s', async (_name, stored) => {
    const resolver = storageResolver(() => inheriting(null, stored));
    expect(await resolver.resolve('tenant-acme', 's3.configuration'))
      .toEqual(err(notFound("No usable storage is configured for this tenant's organization")));
  });

  it.each([
    ['a traversing subfolder', 'tenant-acme', '../tenant-studio'],
    ['a subfolder naming another workspace folder', 'tenant-acme', 'workspaces/tenant-studio'],
    ['a workspace id that is a path', '../tenant-studio', null],
  ])('answers not_found for %s', async (_name, tenantId, subfolder) => {
    const resolver = storageResolver(() => inheriting(subfolder));
    expect(await resolver.resolve(tenantId, 's3.configuration')).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('passes a decryption failure through', async () => {
    const failure = err(notFound('undecryptable'));
    const resolver = createEffectiveTenantSecretResolver(
      workspaceSecrets,
      { findStorageInEffect: async () => inheriting(null), findInheritedSecret: async () => ({ source: 'workspace' }) },
      { ...plainCrypto, decrypt: () => failure },
    );
    expect(await resolver.resolve('tenant-acme', 's3.configuration')).toEqual(failure);
  });

  it("never returns the organization's access keys as separate secrets", async () => {
    const lookups: OrganizationSecretKey[] = [];
    const resolver = storageResolver(() => inheriting('acme-shop'), lookups);
    expect(await resolver.resolve('tenant-acme', 's3.accessKeyId')).toEqual(ok('workspace:tenant-acme:s3.accessKeyId'));
    expect(await resolver.resolve('tenant-acme', 's3.secretAccessKey')).toEqual(ok('workspace:tenant-acme:s3.secretAccessKey'));
    expect(lookups).toEqual([]);
  });
});
