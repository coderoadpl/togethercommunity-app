import { describe, expect, it } from 'vitest';

import {
  err,
  integrationUnavailable,
  notFound,
  ok,
  STORAGE_CONFIG_GROUP,
  type AppError,
  type Identity,
  type OrganizationWorkspaceStorageSourceInput,
  type ResolvedStorageConfiguration,
  type Result,
  type StorageListInput,
  type WorkspaceStorageSourceInput,
} from '#core/domain/index.js';

import type { Ctx, OrganizationCtx } from '../context.js';
import type {
  TenantSecretResolver,
  WorkspaceStorageSourceChange,
  WorkspaceStorageSourceRefusal,
  WorkspaceStorageSourceRepository,
  WorkspaceStorageSourceSnapshot,
} from '../ports.js';
import {
  getWorkspaceStorageSource,
  restoreWorkspaceStorageSource,
  switchOrganizationWorkspaceStorageSource,
  type WorkspaceStorageSourceDeps,
} from './workspace-storage-source.js';

const at = '2026-12-18T12:00:00.000Z';
const organization = { id: 'org-1', slug: 'holding', name: 'Holding' };

const workspaceStorage: ResolvedStorageConfiguration = {
  provider: 'aws_s3', endpoint: 'https://s3.eu-central-1.amazonaws.com', region: 'eu-central-1', bucket: 'workspace-bucket',
  accessKeyId: 'workspace-access', secretAccessKey: 'workspace-secret',
};
const inheritedStorage: ResolvedStorageConfiguration = {
  ...workspaceStorage, bucket: 'organization-bucket', keyPrefix: 'shops/workspaces/workspace-1',
};

const octx = (
  role: 'owner' | 'admin' = 'owner',
  organizationStatus: 'active' | 'suspended' = 'active',
  organizationId = 'org-1',
): OrganizationCtx => ({
  identity: { userId: 'org-owner', email: 'org-owner@example.test', emailVerified: true },
  membership: { organizationId, role, organizationStatus },
});

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: 'workspace-owner',
  email: 'workspace-owner@example.test',
  name: 'Workspace Owner',
  emailVerified: true,
  image: null,
  tenantAccess: 'staff',
  tenantId: 'workspace-1',
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole: 'owner',
  staffGrantSource: 'direct',
  memberId: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: null,
  ...overrides,
});

const impersonation = {
  id: 'view-1',
  actorUserId: 'workspace-owner',
  actorEmail: 'workspace-owner@example.test',
  actorName: 'Workspace Owner',
  actorStaffRole: 'owner',
  subjectMemberId: 'member-1',
  subjectName: 'Member',
  expiresAt: at,
} as const;

interface Scenario {
  snapshot?: WorkspaceStorageSourceSnapshot;
  result?: { status: 'changed' } | { status: 'unchanged' } | WorkspaceStorageSourceRefusal;
  stored?: Result<ResolvedStorageConfiguration, AppError>;
  objectsUnder?: string[];
  listing?: 'answers' | 'fails';
}

const harness = (scenario: Scenario = {}) => {
  const snapshot = scenario.snapshot ?? { source: 'workspace', subfolder: null, organization };
  const stored = scenario.stored ?? ok(workspaceStorage);
  const changes: Array<{ tenantId: string; input: WorkspaceStorageSourceChange }> = [];
  const reads: string[] = [];
  const listings: StorageListInput[] = [];
  const resolved: Array<{ tenantId: string; key: string }> = [];
  let next = 0;
  const secretResolver: TenantSecretResolver = {
    resolve: async (tenantId, key) => {
      resolved.push({ tenantId, key });
      return stored.ok ? ok(JSON.stringify(stored.value)) : stored;
    },
  };
  const repository: WorkspaceStorageSourceRepository = {
    read: async (tenantId) => {
      reads.push(tenantId);
      return snapshot;
    },
    change: async (tenantId, input) => {
      const blocked = input.storedObjectsCheck === null ? null : await input.storedObjectsCheck(secretResolver);
      if (blocked !== null) return { status: blocked };
      changes.push({ tenantId, input });
      return scenario.result ?? { status: 'changed' };
    },
  };
  const deps: WorkspaceStorageSourceDeps = {
    workspaceStorageSources: repository,
    storage: {
      list: async (input) => {
        listings.push(input);
        if (scenario.listing === 'fails') return err(integrationUnavailable('S3 object listing is unavailable.'));
        const found = (scenario.objectsUnder ?? []).includes(input.prefix);
        return ok({
          objects: found ? [{ key: `${input.prefix}object`, sizeBytes: 1, lastModified: at }] : [],
          continuationToken: null,
        });
      },
    },
    secretResolver,
    clock: { nowIso: () => at },
    ids: { nextId: () => `id-${String(++next)}` },
  };
  return { deps, changes, reads, listings, resolved };
};

const audits = (userId: string, email: string) => ({
  organizationAudit: {
    id: 'id-1', kind: 'config_source.changed', actorUserId: userId, actorEmail: email, actorKeyId: null,
    subjectTenantId: 'workspace-1', subjectUserId: null, at,
  },
  tenantAudit: { id: 'id-2', kind: 'config_source.changed', actorUserId: userId, actorEmail: email, subjectMemberId: null, at },
});

describe('switchOrganizationWorkspaceStorageSource', () => {
  const input = (
    overrides: Partial<OrganizationWorkspaceStorageSourceInput> = {},
  ): { organizationId: string; tenantId: string } & OrganizationWorkspaceStorageSourceInput => ({
    organizationId: 'org-1',
    tenantId: 'workspace-1',
    group: STORAGE_CONFIG_GROUP,
    source: 'organization',
    subfolder: 'acme-shop',
    ...overrides,
  });

  const refusals: ReadonlyArray<readonly [string, OrganizationCtx, string]> = [
    ['an organization admin', octx('admin'), 'forbidden'],
    ['an owner of another organization', octx('owner', 'active', 'org-2'), 'not_found'],
    ['an owner while the organization is suspended', octx('owner', 'suspended'), 'forbidden'],
    ['a non-member', { ...octx(), membership: null }, 'not_found'],
  ];

  it.each(refusals)('refuses %s before reading the workspace or its storage', async (_label, context, code) => {
    const h = harness();
    expect(await switchOrganizationWorkspaceStorageSource(context, input(), h.deps)).toMatchObject({ ok: false, error: { code } });
    expect(h.reads).toEqual([]);
    expect(h.listings).toEqual([]);
    expect(h.changes).toEqual([]);
  });

  it.each([
    ['a workspace of another organization', { ...organization, id: 'org-2' }],
    ['a workspace outside any organization', null],
  ])('answers not found for %s without listing its storage', async (_label, owner) => {
    const h = harness({ snapshot: { source: 'workspace', subfolder: null, organization: owner } });
    expect(await switchOrganizationWorkspaceStorageSource(octx(), input(), h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.resolved).toEqual([]);
    expect(h.listings).toEqual([]);
    expect(h.changes).toEqual([]);
  });

  it('switches an empty workspace to the organization storage under its subfolder', async () => {
    const h = harness();
    expect(await switchOrganizationWorkspaceStorageSource(octx(), input({ subfolder: ' /acme-shop/ ' }), h.deps)).toEqual(ok({ changed: true }));
    expect(h.listings.map((listing) => listing.prefix)).toEqual([
      'image-assets/workspace-1/',
      'image-asset-candidates/workspace-1/',
      'image-asset-quarantine/workspace-1/',
      'workspace-1/',
    ]);
    for (const listing of h.listings) expect(listing).toMatchObject({ configuration: workspaceStorage, continuationToken: null, limit: 1 });
    expect(h.changes).toEqual([{
      tenantId: 'workspace-1',
      input: {
        organizationId: 'org-1',
        expected: { source: 'workspace', subfolder: null },
        target: { source: 'organization', subfolder: 'acme-shop' },
        storedObjectsCheck: expect.any(Function),
        actor: { side: 'organization', userId: 'org-owner' },
        ...audits('org-owner', 'org-owner@example.test'),
      },
    }]);
  });

  it('switches a workspace that has no storage of its own without listing anything', async () => {
    const h = harness({ stored: err(notFound('No secret')) });
    expect(await switchOrganizationWorkspaceStorageSource(octx(), input({ subfolder: null }), h.deps)).toEqual(ok({ changed: true }));
    expect(h.listings).toEqual([]);
    expect(h.changes[0]?.input.target).toEqual({ source: 'organization', subfolder: null });
  });

  it.each([
    'image-assets/workspace-1/',
    'image-asset-candidates/workspace-1/',
    'image-asset-quarantine/workspace-1/',
    'workspace-1/',
  ])('refuses the switch while the current storage holds an object under %s', async (prefix) => {
    const h = harness({ objectsUnder: [prefix] });
    expect(await switchOrganizationWorkspaceStorageSource(octx(), input(), h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stored_objects_present' } } });
    expect(h.changes).toEqual([]);
  });

  it('refuses the switch when the current storage cannot be listed', async () => {
    const h = harness({ listing: 'fails' });
    expect(await switchOrganizationWorkspaceStorageSource(octx(), input(), h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stored_objects_unverified' } } });
    expect(h.changes).toEqual([]);
  });

  it('refuses the switch when the current storage connection cannot be read', async () => {
    const h = harness({ stored: err(integrationUnavailable('The secret store is unavailable.')) });
    expect(await switchOrganizationWorkspaceStorageSource(octx(), input(), h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stored_objects_unverified' } } });
    expect(h.changes).toEqual([]);
  });

  it('skips the stored-object check once the objects are confirmed as copied', async () => {
    const h = harness({ objectsUnder: ['workspace-1/'], listing: 'fails' });
    expect(await switchOrganizationWorkspaceStorageSource(octx(), input({ objectsCopied: true }), h.deps)).toEqual(ok({ changed: true }));
    expect(h.listings).toEqual([]);
    expect(h.changes.map((change) => change.input.storedObjectsCheck)).toEqual([null]);
  });

  it('checks the storage in force when the subfolder of an inheriting workspace changes', async () => {
    const h = harness({
      snapshot: { source: 'organization', subfolder: 'acme-shop', organization },
      stored: ok(inheritedStorage),
      objectsUnder: ['image-assets/workspace-1/'],
    });
    expect(await switchOrganizationWorkspaceStorageSource(octx(), input({ subfolder: 'renamed' }), h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stored_objects_present' } } });
    expect(h.listings[0]?.configuration).toEqual(inheritedStorage);
  });

  it('asks the repository without listing when the requested source is already in force', async () => {
    const h = harness({
      snapshot: { source: 'organization', subfolder: 'acme-shop', organization },
      result: { status: 'unchanged' },
      objectsUnder: ['workspace-1/'],
    });
    expect(await switchOrganizationWorkspaceStorageSource(octx(), input(), h.deps)).toEqual(ok({ changed: false }));
    expect(h.listings).toEqual([]);
    expect(h.changes.map((change) => change.input.storedObjectsCheck)).toEqual([null]);
  });

  const repositoryRefusals: ReadonlyArray<readonly [WorkspaceStorageSourceRefusal, string, string | undefined]> = [
    [{ status: 'organization_storage_unconfigured' }, 'conflict', 'organization_storage_unconfigured'],
    [{ status: 'configuration_changed' }, 'conflict', 'configuration_changed'],
    [{ status: 'stored_objects_present' }, 'conflict', 'stored_objects_present'],
    [{ status: 'stored_objects_unverified' }, 'conflict', 'stored_objects_unverified'],
    [{ status: 'storage_busy' }, 'integration_unavailable', undefined],
    [{ status: 'not_in_organization' }, 'not_found', undefined],
    [{ status: 'organization_owner_required' }, 'forbidden', undefined],
    [{ status: 'workspace_owner_required' }, 'forbidden', undefined],
    [{ status: 'organization_suspended' }, 'forbidden', undefined],
  ];

  it.each(repositoryRefusals)('maps repository refusal %o to %s', async (refused, code, reason) => {
    const h = harness({ result: refused });
    expect(await switchOrganizationWorkspaceStorageSource(octx(), input(), h.deps)).toMatchObject({
      ok: false,
      error: { code, ...(reason === undefined ? {} : { details: { reason } }) },
    });
  });

  it.each([
    ['a blank workspace id', { tenantId: '   ' }],
    ['a traversing subfolder', { subfolder: '../studio' }],
    ['a subfolder naming the workspace segment', { subfolder: 'workspaces/workspace-2' }],
    ['a subfolder holding a full address', { subfolder: 'https://storage.example.test/bucket' }],
    ['a subfolder for the workspace source', { source: 'workspace' as const, subfolder: 'acme-shop' }],
  ])('rejects %s before reading the workspace', async (_label, overrides) => {
    const h = harness();
    expect(await switchOrganizationWorkspaceStorageSource(octx(), { ...input(), ...overrides }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.reads).toEqual([]);
    expect(h.changes).toEqual([]);
  });
});

describe('restoreWorkspaceStorageSource', () => {
  const input: WorkspaceStorageSourceInput = { group: STORAGE_CONFIG_GROUP, source: 'workspace' };
  const inheriting: Scenario = { snapshot: { source: 'organization', subfolder: 'acme-shop', organization }, stored: ok(inheritedStorage) };

  const refused: ReadonlyArray<readonly [string, Ctx, string]> = [
    ['a workspace admin', { identity: identity({ staffRole: 'admin' }) }, 'forbidden'],
    ['a workspace member', { identity: identity({ staffRole: null, tenantAccess: 'member', memberId: 'member-1' }) }, 'forbidden'],
    ['an owner derived from the organization', { identity: identity({ staffGrantSource: 'organization' }) }, 'forbidden'],
    ['an unverified direct owner', { identity: identity({ emailVerified: false }) }, 'forbidden'],
    ['a shop management key', { identity: identity(), machineActor: { kind: 'shop_management_key', apiKeyId: 'key-1', mode: 'direct' } }, 'forbidden'],
    ['an impersonated view', { identity: identity({ staffRole: null, tenantAccess: 'member', memberId: 'member-1' }), impersonation }, 'impersonation_read_only'],
  ];

  it.each(refused)('refuses %s before reading the workspace or its storage', async (_label, ctx, code) => {
    const h = harness(inheriting);
    expect(await restoreWorkspaceStorageSource(ctx, input, h.deps)).toMatchObject({ ok: false, error: { code } });
    expect(h.reads).toEqual([]);
    expect(h.listings).toEqual([]);
    expect(h.changes).toEqual([]);
  });

  it('switches an empty inheriting workspace back for a direct verified owner', async () => {
    const h = harness(inheriting);
    expect(await restoreWorkspaceStorageSource({ identity: identity() }, input, h.deps)).toEqual(ok({ changed: true }));
    expect(h.listings).toHaveLength(4);
    for (const listing of h.listings) expect(listing.configuration).toEqual(inheritedStorage);
    expect(h.changes).toEqual([{
      tenantId: 'workspace-1',
      input: {
        organizationId: null,
        expected: { source: 'organization', subfolder: 'acme-shop' },
        target: { source: 'workspace', subfolder: null },
        storedObjectsCheck: expect.any(Function),
        actor: { side: 'workspace', userId: 'workspace-owner' },
        ...audits('workspace-owner', 'workspace-owner@example.test'),
      },
    }]);
  });

  it('refuses to switch back while the organization storage holds objects of the workspace', async () => {
    const h = harness({ ...inheriting, objectsUnder: ['workspace-1/'] });
    expect(await restoreWorkspaceStorageSource({ identity: identity() }, input, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stored_objects_present' } } });
    expect(h.changes).toEqual([]);
    expect(await restoreWorkspaceStorageSource({ identity: identity() }, { ...input, objectsCopied: true }, h.deps)).toEqual(ok({ changed: true }));
  });
});

describe('getWorkspaceStorageSource', () => {
  it('reports the source, its subfolder and whether a usable storage answers', async () => {
    const h = harness({ snapshot: { source: 'organization', subfolder: 'acme-shop', organization }, stored: ok(inheritedStorage) });
    expect(await getWorkspaceStorageSource({ identity: identity() }, h.deps)).toEqual(ok({
      source: 'organization',
      subfolder: 'acme-shop',
      organization: { slug: 'holding', name: 'Holding' },
      configured: true,
    }));
    expect(h.reads).toEqual(['workspace-1']);
  });

  it('reports an inheriting workspace as unconfigured while the organization has no usable storage', async () => {
    const h = harness({
      snapshot: { source: 'organization', subfolder: null, organization },
      stored: err(notFound("No usable storage is configured for this tenant's organization")),
    });
    expect(await getWorkspaceStorageSource({ identity: identity() }, h.deps)).toMatchObject({ ok: true, value: { source: 'organization', configured: false } });
  });

  it('never returns a credential or the key prefix', async () => {
    const h = harness({ snapshot: { source: 'organization', subfolder: null, organization }, stored: ok(inheritedStorage) });
    const status = await getWorkspaceStorageSource({ identity: identity() }, h.deps);
    const serialized = JSON.stringify(status);
    for (const hidden of ['workspace-access', 'workspace-secret', 'organization-bucket', 'shops/workspaces', 'org-1']) {
      expect(serialized.includes(hidden)).toBe(false);
    }
  });

  it('refuses a member', async () => {
    const h = harness();
    expect(await getWorkspaceStorageSource({ identity: identity({ staffRole: null, tenantAccess: 'member', memberId: 'member-1' }) }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(h.reads).toEqual([]);
  });
});
