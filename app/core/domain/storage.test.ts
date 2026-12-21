import { describe, expect, it } from 'vitest';

import {
  inheritedStorageConfiguration,
  inheritedStorageUsable,
  organizationRootStorageConfiguration,
  organizationStorageConfigurationInputSchema,
  parseOrganizationStorageConfiguration,
  resolvedStorageConfigurationSchema,
  sameStorageLocation,
  scopedStorageKey,
  storageFolderInputSchema,
  storageFolderSchema,
  type OrganizationStorageConfiguration,
  type StorageConfiguration,
} from './storage.js';
import { organizationWorkspaceStorageSourceInputSchema, workspaceStorageSourceInputSchema } from './workspace-storage-source.js';

const connection: StorageConfiguration = {
  provider: 'cloudflare_r2',
  endpoint: 'https://account.r2.example.test',
  region: 'auto',
  bucket: 'holding-files',
  accessKeyId: 'organization-key-id',
  secretAccessKey: 'organization-secret',
};

const organization: OrganizationStorageConfiguration = { ...connection, rootPrefix: null };

const prefixOf = (rootPrefix: string | null, subfolder: string | null, workspaceId: string): string | undefined =>
  inheritedStorageConfiguration({ ...organization, rootPrefix }, { workspaceId, subfolder }).keyPrefix;

describe('storage folders', () => {
  it.each([
    'acme',
    'acme-shop',
    'shops/acme',
    'a/b/c/d',
    'v1.2_final',
    'Shops/Acme',
  ])('accepts %s', (folder) => {
    expect(storageFolderSchema.safeParse(folder).success).toBe(true);
  });

  it.each([
    ['a parent segment', '..'],
    ['a parent segment inside a path', 'acme/../studio'],
    ['a parent segment at the end', 'acme/..'],
    ['two dots inside a segment', 'acme..studio'],
    ['a current-directory segment', './acme'],
    ['a segment starting with a dot', '.hidden'],
    ['an encoded parent segment', '%2e%2e/studio'],
    ['an encoded slash', 'acme%2Fstudio'],
    ['a null byte', 'acme\u0000studio'],
    ['a line break', 'acme\nstudio'],
    ['a backslash', 'acme\\studio'],
    ['a full address', 'https://storage.example.test/acme'],
    ['a query string', 'acme?versionId=1'],
    ['a fragment', 'acme#studio'],
    ['a space', 'acme shop'],
    ['a wildcard', 'acme*'],
    ['a non-ASCII letter', 'acmé'],
    ['an empty segment', 'acme//studio'],
    ['the reserved workspace segment', 'workspaces'],
    ['the reserved workspace segment in another case', 'acme/WorkSpaces'],
    ['the reserved workspace segment with an id', 'workspaces/tenant-studio'],
    ['five segments', 'a/b/c/d/e'],
    ['a segment of 64 characters', 'a'.repeat(64)],
    ['more than 128 characters', `${'a'.repeat(63)}/${'b'.repeat(63)}/c`],
  ])('rejects %s', (_name, folder) => {
    expect(storageFolderSchema.safeParse(folder).success).toBe(false);
    expect(storageFolderInputSchema.safeParse(folder).success).toBe(false);
  });

  it.each(['/acme', 'acme/', '', '//storage.example.test/acme'])('rejects the stored folder "%s" that was not normalized', (folder) => {
    expect(storageFolderSchema.safeParse(folder).success).toBe(false);
  });

  it('normalizes surrounding whitespace and slashes and reads a blank folder as none', () => {
    expect(storageFolderInputSchema.parse('  /shops/acme/  ')).toBe('shops/acme');
    expect(storageFolderInputSchema.parse('///')).toBeNull();
    expect(storageFolderInputSchema.parse('   ')).toBeNull();
    expect(storageFolderInputSchema.parse(null)).toBeNull();
    expect(storageFolderInputSchema.parse(undefined)).toBeNull();
  });

  it('reads a scheme-relative address as folder names only', () => {
    expect(storageFolderInputSchema.parse('//storage.example.test/acme')).toBe('storage.example.test/acme');
  });

  it('does not let surrounding slashes hide a traversal', () => {
    expect(storageFolderInputSchema.safeParse('/../studio/').success).toBe(false);
    expect(storageFolderInputSchema.safeParse('/acme/../../studio').success).toBe(false);
  });
});

describe('inherited storage prefix', () => {
  it('places every workspace under its own folder of the organization storage', () => {
    expect(prefixOf(null, null, 'tenant-acme')).toBe('workspaces/tenant-acme');
    expect(prefixOf(null, 'acme-shop', 'tenant-acme')).toBe('acme-shop/workspaces/tenant-acme');
    expect(prefixOf('shops', null, 'tenant-acme')).toBe('shops/workspaces/tenant-acme');
    expect(prefixOf('shops/eu', 'acme-shop', 'tenant-acme')).toBe('shops/eu/acme-shop/workspaces/tenant-acme');
  });

  it('keeps the organization connection and drops the root prefix field', () => {
    expect(inheritedStorageConfiguration({ ...organization, rootPrefix: 'shops' }, { workspaceId: 'tenant-acme', subfolder: 'acme-shop' }))
      .toEqual({ ...connection, keyPrefix: 'shops/acme-shop/workspaces/tenant-acme' });
  });

  it('never gives two workspaces the same or a nested prefix, whatever folders they were given', () => {
    const folders = [null, 'shared', 'shared/eu', 'acme', 'tenant-acme', 'tenant-studio'];
    const workspaces = ['tenant-acme', 'tenant-studio', 'tenant-akademia', 'tenant-acme-2'];
    const prefixes = folders.flatMap((rootPrefix) => folders.flatMap((subfolder) => workspaces.map((workspaceId) => ({
      workspaceId,
      objects: `${prefixOf(rootPrefix, subfolder, workspaceId) ?? ''}/`,
    }))));
    for (const left of prefixes) {
      for (const right of prefixes) {
        if (left.workspaceId === right.workspaceId) continue;
        expect(left.objects.startsWith(right.objects)).toBe(false);
      }
    }
  });

  it.each([
    ['a parent segment', '..'],
    ['a path', 'tenant-acme/../tenant-studio'],
    ['a slash', 'tenant-acme/tenant-studio'],
    ['a dot', 'tenant.acme'],
    ['an empty id', ''],
    ['a null byte', 'tenant-acme\u0000'],
    ['an encoded slash', 'tenant-acme%2Ftenant-studio'],
  ])('is unusable for a workspace id with %s', (_name, workspaceId) => {
    expect(inheritedStorageUsable(organization, { workspaceId, subfolder: null })).toBe(false);
  });

  it.each([
    ['a traversal', '../tenant-studio'],
    ['the reserved segment', 'workspaces/tenant-studio'],
    ['an absolute address', 'https://storage.example.test'],
  ])('is unusable for a stored subfolder with %s', (_name, subfolder) => {
    expect(inheritedStorageUsable(organization, { workspaceId: 'tenant-acme', subfolder })).toBe(false);
  });

  it('is usable for a plain workspace id with or without folders', () => {
    expect(inheritedStorageUsable(organization, { workspaceId: 'tenant-acme', subfolder: null })).toBe(true);
    expect(inheritedStorageUsable({ ...organization, rootPrefix: 'shops' }, { workspaceId: 'tenant_acme-1', subfolder: 'acme/eu' })).toBe(true);
  });

  it.each([
    'workspaces',
    'workspaces/tenant-acme/extra',
    'workspaces/tenant-acme/workspaces/tenant-studio',
    'acme/../workspaces/tenant-studio',
    '../workspaces/tenant-studio',
    'workspaces/..',
    '/workspaces/tenant-acme',
    'workspaces/tenant-acme/',
    '',
  ])('rejects the resolved key prefix %s', (keyPrefix) => {
    expect(resolvedStorageConfigurationSchema.safeParse({ ...connection, keyPrefix }).success).toBe(false);
  });

  it('probes the organization connection under its root prefix only', () => {
    expect(organizationRootStorageConfiguration(organization)).not.toHaveProperty('keyPrefix');
    expect(organizationRootStorageConfiguration({ ...organization, rootPrefix: 'shops' })).toMatchObject({ keyPrefix: 'shops' });
  });
});

describe('scoped storage keys', () => {
  const inherited = inheritedStorageConfiguration(organization, { workspaceId: 'tenant-acme', subfolder: 'acme-shop' });

  it('prefixes a key of an inheriting workspace', () => {
    expect(scopedStorageKey(inherited, 'image-assets/tenant-acme/product-image/cover.jpg'))
      .toBe('acme-shop/workspaces/tenant-acme/image-assets/tenant-acme/product-image/cover.jpg');
    expect(scopedStorageKey(inherited, '')).toBe('acme-shop/workspaces/tenant-acme/');
  });

  it("leaves a key in the workspace's own storage unchanged", () => {
    expect(scopedStorageKey(connection, 'image-assets/tenant-acme/product-image/cover.jpg'))
      .toBe('image-assets/tenant-acme/product-image/cover.jpg');
    expect(scopedStorageKey(connection, 'tenant-acme/../legacy.pdf')).toBe('tenant-acme/../legacy.pdf');
  });

  it.each([
    '../tenant-studio/image-assets/tenant-studio/product-image/cover.jpg',
    '../../workspaces/tenant-studio/cover.jpg',
    'image-assets/../../tenant-studio/cover.jpg',
    'image-assets/tenant-acme/..',
    '..',
    '.',
    './cover.jpg',
    'image-assets/./cover.jpg',
  ])('refuses to scope the key %s', (key) => {
    expect(() => scopedStorageKey(inherited, key)).toThrow('dot segment');
  });

  it('keeps dots that are not a whole segment', () => {
    expect(scopedStorageKey(inherited, 'tenant-acme/files/report..final.v2.pdf'))
      .toBe('acme-shop/workspaces/tenant-acme/tenant-acme/files/report..final.v2.pdf');
  });
});

describe('organization storage configuration', () => {
  it('normalizes the root prefix of the input', () => {
    expect(organizationStorageConfigurationInputSchema.parse({ ...organization, rootPrefix: '/shops/' }).rootPrefix).toBe('shops');
    expect(organizationStorageConfigurationInputSchema.parse(connection).rootPrefix).toBeNull();
  });

  it('rejects an unsafe root prefix and unknown fields', () => {
    expect(organizationStorageConfigurationInputSchema.safeParse({ ...organization, rootPrefix: '../other' }).success).toBe(false);
    expect(organizationStorageConfigurationInputSchema.safeParse({ ...organization, rootPrefix: 'workspaces' }).success).toBe(false);
    expect(organizationStorageConfigurationInputSchema.safeParse({ ...organization, keyPrefix: 'workspaces/tenant-studio' }).success).toBe(false);
  });

  it('reads a stored configuration and ignores anything that is not one', () => {
    expect(parseOrganizationStorageConfiguration(JSON.stringify(organization))).toEqual(organization);
    expect(parseOrganizationStorageConfiguration('not json')).toBeNull();
    expect(parseOrganizationStorageConfiguration(JSON.stringify({ ...organization, rootPrefix: '../other' }))).toBeNull();
    expect(parseOrganizationStorageConfiguration(JSON.stringify(connection))).toBeNull();
  });

  it('treats a change of provider, endpoint, bucket or root prefix as another location', () => {
    expect(sameStorageLocation(organization, { ...organization })).toBe(true);
    expect(sameStorageLocation(organization, { ...organization, provider: 'minio' })).toBe(false);
    expect(sameStorageLocation(organization, { ...organization, endpoint: 'https://other.r2.example.test' })).toBe(false);
    expect(sameStorageLocation(organization, { ...organization, bucket: 'other-files' })).toBe(false);
    expect(sameStorageLocation(organization, { ...organization, rootPrefix: 'shops' })).toBe(false);
  });
});

describe('storage source input', () => {
  it('normalizes the subfolder of an organization switch', () => {
    expect(organizationWorkspaceStorageSourceInputSchema.parse({ group: 'storage', source: 'organization', subfolder: '/acme-shop/' }))
      .toEqual({ group: 'storage', source: 'organization', subfolder: 'acme-shop' });
    expect(organizationWorkspaceStorageSourceInputSchema.parse({ group: 'storage', source: 'organization' }))
      .toEqual({ group: 'storage', source: 'organization', subfolder: null });
  });

  it.each([
    ['a traversing subfolder', { group: 'storage', source: 'organization', subfolder: '../studio' }],
    ['the reserved segment', { group: 'storage', source: 'organization', subfolder: 'workspaces/tenant-studio' }],
    ['a subfolder for the workspace source', { group: 'storage', source: 'workspace', subfolder: 'acme-shop' }],
    ['another group', { group: 'shipping_carrier', source: 'organization' }],
    ['an unknown field', { group: 'storage', source: 'organization', workspaceId: 'tenant-studio' }],
  ])('rejects %s', (_name, input) => {
    expect(organizationWorkspaceStorageSourceInputSchema.safeParse(input).success).toBe(false);
  });

  it('lets a workspace only return to its own storage', () => {
    expect(workspaceStorageSourceInputSchema.safeParse({ group: 'storage', source: 'workspace' }).success).toBe(true);
    expect(workspaceStorageSourceInputSchema.safeParse({ group: 'storage', source: 'organization' }).success).toBe(false);
    expect(workspaceStorageSourceInputSchema.safeParse({ group: 'storage', source: 'workspace', subfolder: 'acme-shop' }).success).toBe(false);
  });
});
