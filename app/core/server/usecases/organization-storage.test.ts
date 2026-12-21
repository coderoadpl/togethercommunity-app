import { describe, expect, it } from 'vitest';

import {
  err,
  integrationUnavailable,
  ok,
  validation,
  type AppError,
  type OrganizationSecret,
  type OrganizationStorageConfigureInput,
  type ProviderDiagnostic,
  type ResolvedStorageConfiguration,
  type Result,
} from '#core/domain/index.js';

import type { OrganizationCtx } from '../context.js';
import type { OrganizationStorageRepository, OrganizationStorageState } from '../ports.js';
import {
  configureOrganizationStorage,
  getOrganizationStorage,
  probeOrganizationStorage,
  type OrganizationStorageDeps,
} from './organization-storage.js';

const at = '2026-12-18T12:00:00.000Z';
const diagnostic: ProviderDiagnostic = { code: 'storage.available', message: 'Storage completed the write, read and delete probe.' };

const configuration: OrganizationStorageConfigureInput = {
  provider: 'cloudflare_r2', endpoint: 'https://account.r2.cloudflarestorage.com', region: 'auto', bucket: 'organization-bucket',
  accessKeyId: 'organization-access', secretAccessKey: 'organization-secret', rootPrefix: ' /shops/ ',
};
const connection = {
  provider: 'cloudflare_r2', endpoint: 'https://account.r2.cloudflarestorage.com', region: 'auto', bucket: 'organization-bucket',
  accessKeyId: 'organization-access', secretAccessKey: 'organization-secret',
};
const stored = { ...connection, rootPrefix: 'shops' };
const location = {
  provider: 'cloudflare_r2', endpoint: 'https://account.r2.cloudflarestorage.com', region: 'auto', bucket: 'organization-bucket', rootPrefix: 'shops',
};

const octx = (
  role: 'owner' | 'admin' = 'owner',
  organizationStatus: 'active' | 'suspended' = 'active',
  organizationId = 'org-1',
): OrganizationCtx => ({
  identity: { userId: 'org-owner', email: 'org-owner@example.test', emailVerified: true },
  membership: { organizationId, role, organizationStatus },
});

const secret = (plaintext: string): OrganizationSecret => ({
  id: 'secret-1', organizationId: 'org-1', key: 's3.configuration', ciphertext: plaintext, iv: 'iv', authTag: 'tag', maskedPreview: '••••', updatedAt: at,
});

type Configure = OrganizationStorageRepository['configure'];

const harness = (scenario: {
  state?: OrganizationStorageState;
  result?: Awaited<ReturnType<Configure>>;
  probe?: Result<ProviderDiagnostic, AppError>;
  decrypt?: Result<string, AppError>;
} = {}) => {
  const configured: Array<{ organizationId: string; input: Parameters<Configure>[1] }> = [];
  const probed: ResolvedStorageConfiguration[] = [];
  const reads: string[] = [];
  let next = 0;
  const deps: OrganizationStorageDeps = {
    organizationStorage: {
      read: async (organizationId) => {
        reads.push(organizationId);
        return scenario.state ?? { secret: null, inheritingWorkspaces: 0 };
      },
      configure: async (organizationId, input) => {
        configured.push({ organizationId, input });
        return scenario.result ?? { status: 'configured', inheritingWorkspaces: 2 };
      },
    },
    storage: {
      probe: async (input) => {
        probed.push(input);
        return scenario.probe ?? ok(diagnostic);
      },
    },
    secretCrypto: {
      encrypt: (plaintext) => ({ ciphertext: plaintext, iv: 'iv', authTag: 'tag' }),
      decrypt: ({ ciphertext }) => scenario.decrypt ?? ok(ciphertext),
    },
    clock: { nowIso: () => at },
    ids: { nextId: () => `id-${String(++next)}` },
  };
  return { deps, configured, probed, reads };
};

const refusals: ReadonlyArray<readonly [string, OrganizationCtx, string]> = [
  ['an organization admin', octx('admin'), 'forbidden'],
  ['an owner of another organization', octx('owner', 'active', 'org-2'), 'not_found'],
  ['a non-member', { ...octx(), membership: null }, 'not_found'],
];

describe('getOrganizationStorage', () => {
  it.each(refusals.filter(([, context]) => context.membership?.role !== 'admin'))('refuses %s before reading the organization', async (_label, context, code) => {
    const h = harness();
    expect(await getOrganizationStorage(context, { organizationId: 'org-1' }, h.deps)).toMatchObject({ ok: false, error: { code } });
    expect(h.reads).toEqual([]);
  });

  it('reports an organization without storage', async () => {
    const h = harness();
    expect(await getOrganizationStorage(octx(), { organizationId: 'org-1' }, h.deps))
      .toEqual(ok({ connection: null, updatedAt: null, inheritingWorkspaces: 0 }));
  });

  it('lets an organization admin read where the storage is', async () => {
    const h = harness({ state: { secret: secret(JSON.stringify(stored)), inheritingWorkspaces: 1 } });
    expect(await getOrganizationStorage(octx('admin'), { organizationId: 'org-1' }, h.deps))
      .toEqual(ok({ connection: location, updatedAt: at, inheritingWorkspaces: 1 }));
  });

  it('returns where the storage is and never its access keys', async () => {
    const h = harness({ state: { secret: secret(JSON.stringify(stored)), inheritingWorkspaces: 3 } });
    const status = await getOrganizationStorage(octx(), { organizationId: 'org-1' }, h.deps);
    expect(status).toEqual(ok({ connection: location, updatedAt: at, inheritingWorkspaces: 3 }));
    expect(JSON.stringify(status).includes('organization-access')).toBe(false);
    expect(JSON.stringify(status).includes('organization-secret')).toBe(false);
  });

  it.each([
    ['cannot be decrypted', { decrypt: err(validation('Cannot decrypt')) }],
    ['is not a storage connection', { state: { secret: secret('{"bucket":"organization-bucket"}'), inheritingWorkspaces: 1 } }],
    ['carries an unsafe root prefix', { state: { secret: secret(JSON.stringify({ ...stored, rootPrefix: '../other' })), inheritingWorkspaces: 1 } }],
  ])('reports no connection when the stored value %s', async (_label, scenario) => {
    const h = harness({ state: { secret: secret(JSON.stringify(stored)), inheritingWorkspaces: 1 }, ...scenario });
    expect(await getOrganizationStorage(octx(), { organizationId: 'org-1' }, h.deps))
      .toMatchObject({ ok: true, value: { connection: null, updatedAt: at } });
  });
});

describe('probeOrganizationStorage', () => {
  it.each([...refusals, ['an owner while the organization is suspended', octx('owner', 'suspended'), 'forbidden'] as const])(
    'refuses %s before probing',
    async (_label, context, code) => {
      const h = harness();
      expect(await probeOrganizationStorage(context, { organizationId: 'org-1', configuration }, h.deps)).toMatchObject({ ok: false, error: { code } });
      expect(h.probed).toEqual([]);
    },
  );

  it('probes under the root prefix of the organization', async () => {
    const h = harness();
    expect(await probeOrganizationStorage(octx(), { organizationId: 'org-1', configuration }, h.deps)).toEqual(ok({ diagnostic }));
    expect(h.probed).toEqual([{ ...connection, keyPrefix: 'shops' }]);
  });

  it('probes the bucket root when no root prefix is set', async () => {
    const h = harness();
    await probeOrganizationStorage(octx(), { organizationId: 'org-1', configuration: { ...configuration, rootPrefix: null } }, h.deps);
    expect(h.probed[0]).not.toHaveProperty('keyPrefix');
  });

  it.each([
    ['a traversing root prefix', { ...configuration, rootPrefix: 'shops/../other' }],
    ['a root prefix naming the workspace segment', { ...configuration, rootPrefix: 'workspaces' }],
    ['a root prefix holding a full address', { ...configuration, rootPrefix: 'https://storage.example.test/bucket' }],
    ['a key prefix chosen by the caller', { ...configuration, keyPrefix: 'workspaces/workspace-2' }],
    ['a missing secret access key', { ...configuration, secretAccessKey: '' }],
    ['a value that is not an object', 'organization-bucket'],
  ])('rejects %s without probing', async (_label, invalid) => {
    const h = harness();
    expect(await probeOrganizationStorage(octx(), { organizationId: 'org-1', configuration: invalid }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.probed).toEqual([]);
  });
});

describe('configureOrganizationStorage', () => {
  it.each([...refusals, ['an owner while the organization is suspended', octx('owner', 'suspended'), 'forbidden'] as const])(
    'refuses %s before probing or storing',
    async (_label, context, code) => {
      const h = harness();
      expect(await configureOrganizationStorage(context, { organizationId: 'org-1', configuration }, h.deps)).toMatchObject({ ok: false, error: { code } });
      expect(h.probed).toEqual([]);
      expect(h.configured).toEqual([]);
    },
  );

  it('stores the probed connection encrypted and audits its location without the access keys', async () => {
    const h = harness();
    expect(await configureOrganizationStorage(octx(), { organizationId: 'org-1', configuration }, h.deps)).toEqual(ok({
      diagnostic,
      status: { connection: location, updatedAt: at, inheritingWorkspaces: 2 },
    }));
    expect(h.probed).toEqual([{ ...connection, keyPrefix: 'shops' }]);
    expect(JSON.parse(h.configured[0]?.input.secret.ciphertext ?? 'null')).toEqual(stored);
    expect(h.configured).toEqual([{
      organizationId: 'org-1',
      input: {
        secret: { id: 'id-1', key: 's3.configuration', ciphertext: expect.any(String), iv: 'iv', authTag: 'tag', maskedPreview: '••••', updatedAt: at },
        location,
        objectsCopied: false,
        audit: {
          id: 'id-2', kind: 'storage.configured', actorUserId: 'org-owner', actorEmail: 'org-owner@example.test', actorKeyId: null,
          subjectTenantId: null, subjectUserId: null, at,
        },
      },
    }]);
    const [call] = h.configured;
    expect(JSON.stringify([call?.input.location, call?.input.audit, call?.input.secret.maskedPreview]).includes('organization-secret')).toBe(false);
    expect(JSON.stringify([call?.input.location, call?.input.audit]).includes('organization-access')).toBe(false);
  });

  it('passes the objects-copied confirmation to the repository and keeps it out of the stored connection', async () => {
    const h = harness();
    await configureOrganizationStorage(octx(), { organizationId: 'org-1', configuration: { ...configuration, objectsCopied: true } }, h.deps);
    expect(h.configured[0]?.input.objectsCopied).toBe(true);
    expect(h.configured[0]?.input.secret.ciphertext.includes('objectsCopied')).toBe(false);
  });

  it('stores nothing when the probe fails', async () => {
    const h = harness({ probe: err(integrationUnavailable('Could not reach S3.')) });
    expect(await configureOrganizationStorage(octx(), { organizationId: 'org-1', configuration }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expect(h.configured).toEqual([]);
  });

  it('refuses a move of the bucket location while workspaces store their files there', async () => {
    const h = harness({ result: { status: 'inheriting_workspaces_present' } });
    expect(await configureOrganizationStorage(octx(), { organizationId: 'org-1', configuration }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'inheriting_workspaces_present' } } });
  });

  it('reports a suspension the repository observed', async () => {
    const h = harness({ result: { status: 'organization_suspended' } });
    expect(await configureOrganizationStorage(octx(), { organizationId: 'org-1', configuration }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it.each([
    ['a traversing root prefix', { ...configuration, rootPrefix: '..' }],
    ['a root prefix naming the workspace segment', { ...configuration, rootPrefix: 'shops/Workspaces' }],
    ['a key prefix chosen by the caller', { ...configuration, keyPrefix: 'workspaces/workspace-2' }],
    ['an unknown field', { ...configuration, subfolder: 'acme-shop' }],
  ])('rejects %s without probing or storing', async (_label, invalid) => {
    const h = harness();
    expect(await configureOrganizationStorage(octx(), { organizationId: 'org-1', configuration: invalid }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.probed).toEqual([]);
    expect(h.configured).toEqual([]);
  });
});
