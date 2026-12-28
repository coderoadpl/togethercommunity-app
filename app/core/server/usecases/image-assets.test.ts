import { describe, expect, it, vi } from 'vitest';

import {
  IMAGE_ASSET_MAX_BYTES,
  err,
  capabilitiesForPrincipal,
  integrationUnavailable,
  notFound,
  ok,
  shopManagementCapabilities,
  type Identity,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { StorageProvider } from '../ports.js';
import {
  IMAGE_ASSET_GET_TTL_SECONDS,
  beginBrandingAssetUpload,
  beginAvatarUpload,
  beginCourseCoverUpload,
  beginProductCoverUpload,
  beginProductImageUpload,
  completeBrandingAssetUpload,
  completeAvatarUpload,
  completeCourseCoverUpload,
  completeProductCoverUpload,
  completeProductImageUpload,
  getPublicImageAssetUrl,
  importGoogleAvatar,
  removeAvatar,
  type ImageAssetDeps,
  type LiveImageCompleteDeps,
  type PublicImageAssetDeps,
} from './image-assets.js';

const TENANT_ID = 'tenant-1';
const ASSET_ID = '00000000-0000-4000-8000-000000000001';
const NOW = '2026-08-16T12:00:00.000Z';

const identity = (staffRole: Identity['staffRole'], memberId: string | null): Identity => ({
  userId: staffRole === null ? 'user-1' : `${staffRole}-1`,
  email: 'person@example.test',
  name: 'Person',
  emailVerified: true,
  tenantAccess: staffRole === null ? 'member' : 'staff',
  tenantId: TENANT_ID,
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole,
  memberId,
  image: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
});

const ownerCtx: Ctx = { identity: identity('owner', null) };
const adminCtx: Ctx = { identity: identity('admin', null) };
const memberCtx: Ctx = { identity: identity(null, 'member-1') };
const authenticatedCtx: Ctx = { identity: identity(null, null) };

const storageConfiguration = JSON.stringify({
  provider: 'minio',
  endpoint: 'https://storage.example.test',
  region: 'eu-central-1',
  bucket: 'private-assets',
  accessKeyId: 'access-key',
  secretAccessKey: 'secret-key',
});

const testDeps = (sizeBytes = 1024, body = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])) => {
  const signed: Array<{ method: 'GET' | 'PUT'; url: string; expiresInSeconds: number }> = [];
  const removed: string[] = [];
  const written = new Map<string, Uint8Array>();
  const errors: string[] = [];
  const storage: StorageProvider = {
    list: async () => ok({ objects: [], continuationToken: null }),
    putObject: async (input) => {
      written.set(input.url, new Uint8Array(input.body));
      return ok(undefined);
    },
    getObject: async () => ok(body),
    objectUrl: (configuration, key) => new URL(`${configuration.endpoint}/${configuration.bucket}/${key}`),
    probe: async () => ok({ code: 'storage.available', message: 'ok' }),
    copyObject: () => Promise.reject(new Error('copyObject is not used here')),
    digestObject: () => Promise.reject(new Error('digestObject is not used here')),
    probeCors: async (_configuration, origins) => origins.map((origin) => ({ origin, status: 'ok' })),
    presignPut: (input) => {
      signed.push({ method: 'PUT', url: input.url, expiresInSeconds: input.expiresInSeconds });
      return ok(`${input.url}?signed=put`);
    },
    presignGet: (input) => {
      signed.push({ method: 'GET', url: input.url, expiresInSeconds: input.expiresInSeconds });
      return ok(`${input.url}&signed=get`);
    },
    delete: async (input) => {
      removed.push(input.url);
      return ok({ deleted: true });
    },
    head: async () => ok({ sizeBytes }),
    healthcheck: async () => ok({ healthy: true }),
    test: async () => ok({ code: 'storage.available', message: 'ok' }),
  };
  const deps: ImageAssetDeps & LiveImageCompleteDeps & PublicImageAssetDeps = {
    storage,
    logger: { error: (message) => errors.push(message) },
    secretResolver: { resolve: async () => ok(storageConfiguration) },
    ids: { nextId: () => ASSET_ID },
    clock: { nowIso: () => NOW },
    quarantinedImages: { findUpload: async () => null, inLiveUse: async () => false, inAppliedProposal: async () => false },
  };
  return { deps, removed, signed, written, errors };
};

describe('image assets', () => {
  it('refuses avatar uploads for suspended members before accessing storage', async () => {
    const { deps } = testDeps();
    const suspended = { ...memberCtx, identity: { ...memberCtx.identity, memberBannedAt: NOW } };
    const calls = [
      vi.spyOn(deps.secretResolver, 'resolve'), vi.spyOn(deps.storage, 'objectUrl'),
      vi.spyOn(deps.storage, 'presignPut'), vi.spyOn(deps.storage, 'head'),
      vi.spyOn(deps.storage, 'getObject'), vi.spyOn(deps.storage, 'putObject'), vi.spyOn(deps.storage, 'delete'),
    ];
    const avatarDeps = {
      ...deps,
      avatars: { findState: vi.fn(async () => null), setAvatar: vi.fn(), setAvatarIfMissing: vi.fn(async () => true), removeAvatar: vi.fn() },
      avatarImages: { processStored: vi.fn(async () => ok(undefined)), importRemote: vi.fn(async () => ok(undefined)) },
    };
    const refused = { ok: false, error: { code: 'banned', message: 'This account is suspended in this community' } };
    expect.soft(await beginAvatarUpload(suspended, { kind: 'avatar', fileName: 'avatar.png', contentType: 'image/png', sizeBytes: 1024 }, avatarDeps)).toEqual(refused);
    expect.soft(await completeAvatarUpload(suspended, { key: `image-asset-candidates/${TENANT_ID}/avatar/${ASSET_ID}.png` }, avatarDeps)).toEqual(refused);
    for (const call of [...calls, avatarDeps.avatars.findState, avatarDeps.avatarImages.processStored]) expect(call).not.toHaveBeenCalled();
    expect(await removeAvatar(suspended, avatarDeps)).toEqual({ ok: true, value: { removed: true } });
  });

  it('processes a member avatar to a 256px WebP path before storing it on the account', async () => {
    const { deps, removed } = testDeps();
    const images: Array<{ sourceKey: string; targetKey: string }> = [];
    const stored: string[] = [];
    const previous = '/api/public/assets/avatar/00000000-0000-4000-8000-000000000002.webp';
    const avatarDeps = {
      ...deps,
      avatars: {
        findState: async () => ({ image: previous, canImport: false, bannedAt: null }),
        setAvatar: async (_tenantId: string, _userId: string, image: string) => {
          stored.push(image);
        },
        setAvatarIfMissing: async () => true,
        removeAvatar: async () => undefined,
      },
      avatarImages: {
        processStored: async (input: { sourceKey: string; targetKey: string }) => {
          images.push(input);
          return ok(undefined);
        },
        importRemote: async () => ok(undefined),
      },
    };
    const started = await beginAvatarUpload(memberCtx, {
      kind: 'avatar',
      fileName: 'portrait.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 1024,
    }, avatarDeps);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    await expect(completeAvatarUpload(memberCtx, { key: started.value.key }, avatarDeps))
      .resolves.toEqual(ok({ url: `/api/public/assets/avatar/${ASSET_ID}.webp` }));
    expect(images).toMatchObject([{
      sourceKey: `image-asset-candidates/${TENANT_ID}/avatar/${ASSET_ID}.jpg`,
      targetKey: `image-assets/${TENANT_ID}/avatar/${ASSET_ID}.webp`,
    }]);
    expect(stored).toEqual([`/api/public/assets/avatar/${ASSET_ID}.webp`]);
    expect(removed).toContain(
      'https://storage.example.test/private-assets/image-assets/tenant-1/avatar/00000000-0000-4000-8000-000000000002.webp',
    );
  });

  it('removes the account avatar without accepting an arbitrary replacement URL', async () => {
    const { deps, removed } = testDeps();
    const stored: string[] = [];
    const previous = '/api/public/assets/avatar/00000000-0000-4000-8000-000000000002.webp';
    const result = await removeAvatar(memberCtx, {
      ...deps,
      avatars: {
        findState: async () => ({ image: previous, canImport: false, bannedAt: null }),
        setAvatar: async (_tenantId, _userId, image) => {
          stored.push(image);
        },
        setAvatarIfMissing: async () => true,
        removeAvatar: async () => {
          stored.push('removed');
        },
      },
    });

    expect(result).toEqual(ok({ removed: true }));
    expect(stored).toEqual(['removed']);
    expect(removed).toEqual([
      'https://storage.example.test/private-assets/image-assets/tenant-1/avatar/00000000-0000-4000-8000-000000000002.webp',
    ]);
  });

  it('skips Google avatar import for a suspended member without rejecting sign-in', async () => {
    const { deps } = testDeps();
    const resolve = vi.spyOn(deps.secretResolver, 'resolve');
    const avatarDeps = {
      ...deps,
      avatars: {
        findState: async () => ({ image: null, canImport: true, bannedAt: NOW }),
        setAvatar: vi.fn(async () => undefined), setAvatarIfMissing: vi.fn(async () => true), removeAvatar: vi.fn(async () => undefined),
      },
      avatarImages: { processStored: vi.fn(async () => ok(undefined)), importRemote: vi.fn(async () => ok(undefined)) },
    };
    await expect(importGoogleAvatar({ tenantId: TENANT_ID, userId: 'user-1', sourceUrl: 'https://example.test/avatar' }, avatarDeps)).resolves.toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
    expect(avatarDeps.avatarImages.importRemote).not.toHaveBeenCalled();
    expect(avatarDeps.avatars.setAvatarIfMissing).not.toHaveBeenCalled();
  });

  it('imports a Google picture through the processor only while the avatar is missing', async () => {
    const { deps } = testDeps();
    const imported: string[] = [];
    const stored: string[] = [];
    let canImport = true;
    const avatarDeps = {
      ...deps,
      avatars: {
        findState: async () => ({ image: null, canImport, bannedAt: null }),
        setAvatar: async () => undefined,
        setAvatarIfMissing: async (_tenantId: string, _userId: string, image: string) => {
          stored.push(image);
          canImport = false;
          return true;
        },
        removeAvatar: async () => undefined,
      },
      avatarImages: {
        processStored: async () => ok(undefined),
        importRemote: async ({ sourceUrl }: { sourceUrl: string }) => {
          imported.push(sourceUrl);
          return ok(undefined);
        },
      },
    };
    const input = {
      tenantId: TENANT_ID,
      userId: 'user-1',
      sourceUrl: 'https://lh3.googleusercontent.com/a/photo',
    };
    await importGoogleAvatar(input, avatarDeps);
    await importGoogleAvatar(input, avatarDeps);

    expect(imported).toEqual(['https://lh3.googleusercontent.com/a/photo']);
    expect(stored).toEqual([`/api/public/assets/avatar/${ASSET_ID}.webp`]);
  });

  it('deletes a Google image when another avatar wins the conditional update', async () => {
    const { deps, removed } = testDeps();
    await importGoogleAvatar({
      tenantId: TENANT_ID,
      userId: 'user-1',
      sourceUrl: 'https://lh3.googleusercontent.com/a/photo',
    }, {
      ...deps,
      avatars: {
        findState: async () => ({ image: null, canImport: true, bannedAt: null }),
        setAvatar: async () => undefined,
        setAvatarIfMissing: async () => false,
        removeAvatar: async () => undefined,
      },
      avatarImages: {
        processStored: async () => ok(undefined),
        importRemote: async () => ok(undefined),
      },
    });

    expect(removed).toEqual([
      `https://storage.example.test/private-assets/image-assets/${TENANT_ID}/avatar/${ASSET_ID}.webp`,
    ]);
  });

  it.each([
    ['course-cover', adminCtx, beginCourseCoverUpload],
    ['product-cover', adminCtx, beginProductCoverUpload],
    ['product-image', adminCtx, beginProductImageUpload],
    ['logo', ownerCtx, beginBrandingAssetUpload],
    ['logo-dark', ownerCtx, beginBrandingAssetUpload],
    ['favicon', ownerCtx, beginBrandingAssetUpload],
    ['share-image', ownerCtx, beginBrandingAssetUpload],
  ] as const)('begins an authorized %s upload with a tenant-scoped key', async (kind, ctx, begin) => {
    const { deps, signed } = testDeps();
    const result = await begin(ctx, {
      kind,
      fileName: 'cover.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 1024,
    }, deps);

    expect(result).toMatchObject({
      ok: true,
      value: {
        key: `image-asset-candidates/${TENANT_ID}/${kind}/${ASSET_ID}.jpg`,
        servePath: `/api/public/assets/${kind}/${ASSET_ID}.jpg`,
      },
    });
    expect(signed).toEqual([expect.objectContaining({ method: 'PUT' })]);
  });

  it.each([memberCtx, authenticatedCtx])('rejects non-staff upload callers', async (ctx) => {
    const { deps, signed } = testDeps();
    const result = await beginCourseCoverUpload(ctx, {
      kind: 'course-cover',
      fileName: 'cover.png',
      contentType: 'image/png',
      sizeBytes: 1024,
    }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(signed).toEqual([]);
  });

  it.each([memberCtx, authenticatedCtx])('rejects non-staff product gallery uploads', async (ctx) => {
    const { deps, signed } = testDeps();
    const begun = await beginProductImageUpload(ctx, {
      kind: 'product-image',
      fileName: 'front.webp',
      contentType: 'image/webp',
      sizeBytes: 1024,
    }, deps);
    const completed = await completeProductImageUpload(ctx, {
      key: `image-asset-candidates/${TENANT_ID}/product-image/${ASSET_ID}.webp`,
    }, deps);

    expect(begun).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(completed).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(signed).toEqual([]);
  });

  it('keeps branding uploads owner-only', async () => {
    const { deps } = testDeps();
    const result = await beginBrandingAssetUpload(adminCtx, {
      kind: 'logo',
      fileName: 'logo.svg',
      contentType: 'image/svg+xml',
      sizeBytes: 1024,
    }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('lets a shop management key with the settings write scope begin a branding upload', async () => {
    const { deps, signed } = testDeps();
    const keyCtx: Ctx = {
      identity: identity('owner', null),
      capabilities: shopManagementCapabilities(['shop:settings:write'], 'direct')
        .filter((capability) => capabilitiesForPrincipal('owner').includes(capability)),
      machineActor: { kind: 'shop_management_key', apiKeyId: 'key-1', mode: 'direct' },
    };
    expect(await beginBrandingAssetUpload(keyCtx, {
      kind: 'logo',
      fileName: 'logo.png',
      contentType: 'image/png',
      sizeBytes: 1024,
    }, deps)).toMatchObject({ ok: true, value: { key: `image-asset-candidates/${TENANT_ID}/logo/${ASSET_ID}.png` } });
    expect(signed).toEqual([expect.objectContaining({ method: 'PUT' })]);
  });

  it.each([
    ['logo', beginCourseCoverUpload],
    ['course-cover', beginBrandingAssetUpload],
    ['favicon', beginProductCoverUpload],
    ['product-image', beginProductCoverUpload],
    ['product-cover', beginProductImageUpload],
  ] as const)('rejects a %s upload on a use-case that does not accept it', async (kind, begin) => {
    const { deps, signed } = testDeps();
    const result = await begin(ownerCtx, {
      kind,
      fileName: 'asset.png',
      contentType: 'image/png',
      sizeBytes: 1024,
    }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(signed).toEqual([]);
  });

  it.each([
    ['logo', completeCourseCoverUpload],
    ['course-cover', completeBrandingAssetUpload],
    ['favicon', completeProductCoverUpload],
    ['product-image', completeProductCoverUpload],
    ['product-cover', completeProductImageUpload],
  ] as const)('rejects a stored %s key on a use-case that does not accept it', async (kind, complete) => {
    const { deps } = testDeps();
    const result = await complete(
      ownerCtx,
      { key: `image-asset-candidates/${TENANT_ID}/${kind}/${ASSET_ID}.png` },
      deps,
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it.each([
    [{ kind: 'course-cover', fileName: 'cover.ico', contentType: 'image/x-icon', sizeBytes: 1024 }],
    [{ kind: 'course-cover', fileName: 'cover.png', contentType: 'image/png', sizeBytes: IMAGE_ASSET_MAX_BYTES + 1 }],
  ] as const)('rejects an invalid content type or size', async (input) => {
    const { deps, signed } = testDeps();
    const result = await beginCourseCoverUpload(ownerCtx, input, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(signed).toEqual([]);
  });

  it.each([
    ['image/svg+xml', 'share.svg'],
    ['image/x-icon', 'share.ico'],
  ] as const)('rejects a %s share image because crawlers cannot render it', async (contentType, fileName) => {
    const { deps, signed } = testDeps();
    const result = await beginBrandingAssetUpload(ownerCtx, {
      kind: 'share-image',
      fileName,
      contentType,
      sizeBytes: 1024,
    }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(signed).toEqual([]);
  });

  it('accepts a dark logo in SVG', async () => {
    const { deps } = testDeps();
    const result = await beginBrandingAssetUpload(ownerCtx, {
      kind: 'logo-dark',
      fileName: 'logo.svg',
      contentType: 'image/svg+xml',
      sizeBytes: 1024,
    }, deps);

    expect(result).toMatchObject({
      ok: true,
      value: { servePath: `/api/public/assets/logo-dark/${ASSET_ID}.svg` },
    });
  });

  it('reports missing storage configuration before signing', async () => {
    const { deps, signed } = testDeps();
    deps.secretResolver = { resolve: async () => err(notFound('missing')) };
    const result = await beginBrandingAssetUpload(ownerCtx, {
      kind: 'favicon',
      fileName: 'favicon.ico',
      contentType: 'image/x-icon',
      sizeBytes: 1024,
    }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'integration_not_configured' } });
    expect(signed).toEqual([]);
  });

  it.each([
    `image-assets/tenant-2/course-cover/${ASSET_ID}.png`,
    `product-downloads/${TENANT_ID}/course-cover/${ASSET_ID}.png`,
  ])('rejects a foreign completion key', async (key) => {
    const { deps } = testDeps();
    const result = await completeCourseCoverUpload(ownerCtx, { key }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it.each([
    `image-asset-candidates/tenant-2/product-image/${ASSET_ID}.png`,
    `image-assets/tenant-2/product-image/${ASSET_ID}.png`,
    `image-asset-candidates/${TENANT_ID}/product-cover/${ASSET_ID}.png`,
  ])('rejects a gallery image completion key of another workspace or kind', async (key) => {
    const { deps } = testDeps();
    const result = await completeProductImageUpload(ownerCtx, { key }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('never publishes a gallery image candidate that a propose-mode key started', async () => {
    const { deps } = testDeps();
    const findUpload = vi.fn<typeof deps.quarantinedImages.findUpload>(async () => ({
      apiKeyId: 'key-1', objectKey: 'image-asset-quarantine/upload', createdAt: '2026-01-01T00:00:00.000Z', completed: null,
    }));
    deps.quarantinedImages = { ...deps.quarantinedImages, findUpload };
    const put = vi.spyOn(deps.storage, 'putObject');
    const key = `image-asset-candidates/${TENANT_ID}/product-image/${ASSET_ID}.png`;

    expect(await completeProductImageUpload(ownerCtx, { key }, deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(findUpload).toHaveBeenCalledWith(TENANT_ID, key);
    expect(put).not.toHaveBeenCalled();
  });

  it.each([
    ['course-cover', completeCourseCoverUpload],
    ['product-cover', completeProductCoverUpload],
    ['product-image', completeProductImageUpload],
    ['logo', completeBrandingAssetUpload],
    ['logo-dark', completeBrandingAssetUpload],
    ['favicon', completeBrandingAssetUpload],
    ['share-image', completeBrandingAssetUpload],
  ] as const)('keeps earlier %s objects readable after completing a replacement', async (kind, complete) => {
    const { deps, signed } = testDeps();
    const remove = vi.spyOn(deps.storage, 'delete').mockImplementation(async (input) => {
      if (!input.url.includes(`/image-asset-candidates/${TENANT_ID}/`)) {
        throw new Error('Replacing an image must preserve earlier objects');
      }
      return ok({ deleted: true });
    });
    const previousFile = '00000000-0000-4000-8000-000000000002.png';
    for (const file of [previousFile, `${ASSET_ID}.png`]) {
      expect(await complete(ownerCtx, { key: `image-asset-candidates/${TENANT_ID}/${kind}/${file}` }, deps))
        .toEqual(ok({ url: `/api/public/assets/${kind}/${file}` }));
    }
    expect(await getPublicImageAssetUrl(TENANT_ID, { kind, file: previousFile }, deps)).toMatchObject({ ok: true });
    expect(signed[0]?.url).toContain(`image-assets/${TENANT_ID}/${kind}/${previousFile}`);
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('deletes an oversized object during completion', async () => {
    const { deps, removed } = testDeps(IMAGE_ASSET_MAX_BYTES + 1);
    const key = `image-asset-candidates/${TENANT_ID}/product-cover/${ASSET_ID}.webp`;
    const result = await completeProductCoverUpload(ownerCtx, { key }, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(removed).toHaveLength(1);
  });

  it('signs a public tenant image with its response content type', async () => {
    const { deps, signed } = testDeps();
    const result = await getPublicImageAssetUrl(TENANT_ID, {
      kind: 'course-cover',
      file: `${ASSET_ID}.webp`,
    }, deps);

    expect(result).toMatchObject({ ok: true });
    expect(signed).toEqual([expect.objectContaining({
      method: 'GET',
      expiresInSeconds: IMAGE_ASSET_GET_TTL_SECONDS,
    })]);
    expect(signed[0]?.url).toContain(`image-assets/${TENANT_ID}/course-cover/${ASSET_ID}.webp`);
    expect(signed[0]?.url).toContain('response-content-type=image%2Fwebp');
  });

  it.each([
    { kind: 'lesson-attachment', file: `${ASSET_ID}.png` },
    { kind: 'logo', file: '../product-downloads/file.png' },
    { kind: 'favicon', file: `${ASSET_ID}.gif` },
  ])('returns not found for invalid public parameters', async (input) => {
    const { deps, signed } = testDeps();
    const result = await getPublicImageAssetUrl(TENANT_ID, input, deps);

    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(signed).toEqual([]);
  });

  it.each([
    ['course-cover', completeCourseCoverUpload],
    ['product-cover', completeProductCoverUpload],
    ['product-image', completeProductImageUpload],
    ['logo', completeBrandingAssetUpload],
    ['logo-dark', completeBrandingAssetUpload],
    ['favicon', completeBrandingAssetUpload],
    ['share-image', completeBrandingAssetUpload],
  ] as const)('publishes validated %s bytes and deletes only the candidate', async (kind, complete) => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const { deps, removed, written } = testDeps(bytes.length, bytes);
    const candidate = `image-asset-candidates/${TENANT_ID}/${kind}/${ASSET_ID}.png`;
    const result = await complete(ownerCtx, { key: candidate }, deps);
    expect(result).toEqual(ok({ url: `/api/public/assets/${kind}/${ASSET_ID}.png` }));
    expect([...written.entries()]).toEqual([[
      `https://storage.example.test/private-assets/image-assets/${TENANT_ID}/${kind}/${ASSET_ID}.png`, bytes,
    ]]);
    expect(removed).toEqual([`https://storage.example.test/private-assets/${candidate}`]);
    bytes.fill(0);
    expect([...written.values()][0]?.[0]).toBe(137);
  });

  it.each(['png', 'jpg', 'webp', 'ico'])('deletes mismatched %s candidates without publishing', async (extension) => {
    const { deps, removed, written } = testDeps(32, new TextEncoder().encode('<svg><script/></svg>'));
    const result = await completeBrandingAssetUpload(ownerCtx, {
      key: `image-asset-candidates/${TENANT_ID}/favicon/${ASSET_ID}.${extension}`,
    }, deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(removed).toHaveLength(1);
    expect(written.size).toBe(0);
  });

  it('does not let a replayed candidate PUT replace published bytes', async () => {
    const { deps, written } = testDeps();
    const started = await beginCourseCoverUpload(ownerCtx, {
      kind: 'course-cover', fileName: 'cover.png', contentType: 'image/png', sizeBytes: 8,
    }, deps);
    if (!started.ok) throw new Error('Expected upload URL');
    const candidateUrl = new URL(started.value.uploadUrl);
    candidateUrl.search = '';
    const objects = new Map([[candidateUrl.toString(), new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])]]);
    deps.storage.getObject = async ({ url }) => {
      const bytes = objects.get(url);
      return bytes === undefined ? err(notFound('missing')) : ok(new Uint8Array(bytes));
    };
    expect([...written.keys()]).toEqual([]);
    await expect(completeCourseCoverUpload(ownerCtx, { key: started.value.key }, deps)).resolves.toMatchObject({ ok: true });
    objects.set(candidateUrl.toString(), new TextEncoder().encode('<svg/>'));
    expect([...written.values()][0]?.[0]).toBe(137);
    await expect(completeCourseCoverUpload(ownerCtx, { key: started.value.key }, deps)).resolves.toMatchObject({
      ok: false, error: { code: 'validation' },
    });
    expect([...written.values()][0]?.[0]).toBe(137);
  });

  it.each([
    `image-assets/${TENANT_ID}/logo/${ASSET_ID}.png`,
    `image-asset-candidates/tenant-2/logo/${ASSET_ID}.png`,
    `image-asset-candidates/${TENANT_ID}/share-image/${ASSET_ID}.svg`,
  ])('rejects completion outside the tenant and kind policy: %s', async (key) => {
    const { deps, written } = testDeps();
    expect(await completeBrandingAssetUpload(ownerCtx, { key }, deps)).toMatchObject({ ok: false });
    expect(written.size).toBe(0);
  });

  it.each([
    ['avatar', 'svg'], ['avatar', 'png'], ['share-image', 'svg'], ['logo', 'ico'],
    ['image-asset-candidates', 'png'],
  ])('does not sign an invalid public %s/%s combination', async (kind, extension) => {
    const { deps, signed } = testDeps();
    expect(await getPublicImageAssetUrl(TENANT_ID, { kind, file: `${ASSET_ID}.${extension}` }, deps))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(signed).toEqual([]);
  });

  it.each([['course-cover', 'png'], ['course-cover', 'webp'], ['avatar', 'webp']])(
    'does not sign a content-addressed %s.%s name, which no proposal publishes, whatever evidence the workspace holds',
    async (kind, extension) => {
      const { deps, signed } = testDeps();
      deps.quarantinedImages = { findUpload: async () => null, inLiveUse: async () => true, inAppliedProposal: async () => true };
      expect(await getPublicImageAssetUrl(TENANT_ID, { kind, file: `${'a'.repeat(64)}.${extension}` }, deps))
        .toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await getPublicImageAssetUrl(TENANT_ID, { kind, file: `${ASSET_ID}.${extension}` }, deps)).toMatchObject({ ok: true });
      expect(signed).toEqual([expect.objectContaining({ url: expect.stringContaining(`image-assets/${TENANT_ID}/${kind}/${ASSET_ID}.${extension}`) })]);
    },
  );

  it('normalizes storage configuration and signing failures to not found', async () => {
    const { deps } = testDeps();
    deps.secretResolver = { resolve: async () => err(notFound('private bucket detail')) };
    const unconfigured = await getPublicImageAssetUrl(TENANT_ID, {
      kind: 'logo',
      file: `${ASSET_ID}.svg`,
    }, deps);
    deps.secretResolver = { resolve: async () => ok(storageConfiguration) };
    deps.storage.presignGet = () => err(integrationUnavailable('bucket returned 403'));
    const rejected = await getPublicImageAssetUrl(TENANT_ID, {
      kind: 'logo',
      file: `${ASSET_ID}.svg`,
    }, deps);

    expect(unconfigured).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(rejected).toMatchObject({ ok: false, error: { code: 'not_found' } });
    if (!rejected.ok) expect(rejected.error.message).not.toContain('403');
  });
});

describe('avatar cleanup observability', () => {
  const avatarFixture = () => {
    const fixture = testDeps();
    return {
      ...fixture,
      deps: {
        ...fixture.deps,
        avatars: {
          findState: async () => ({ image: '/api/public/assets/avatar/00000000-0000-4000-8000-000000000002.webp', canImport: true, bannedAt: null }),
          setAvatar: vi.fn(async () => undefined),
          setAvatarIfMissing: async () => false,
          removeAvatar: async () => undefined,
        },
        avatarImages: {
          processStored: async () => ok(undefined),
          importRemote: async () => ok(undefined),
        },
      },
    };
  };

  it.each(['jpg', 'webp'])('logs a failed compensation after %s avatar cleanup fails', async (extension) => {
    const { deps, errors } = avatarFixture();
    vi.spyOn(deps.storage, 'delete').mockResolvedValue(err(integrationUnavailable('Storage unavailable')));
    expect(await completeAvatarUpload(memberCtx, { key: `image-asset-candidates/${TENANT_ID}/avatar/${ASSET_ID}.${extension}` }, deps))
      .toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expect(errors).toEqual([
      `[avatar] tenant "${TENANT_ID}" could not delete storage object "image-assets/${TENANT_ID}/avatar/${ASSET_ID}.webp": Storage unavailable`,
    ]);
    expect(deps.avatars.setAvatar).not.toHaveBeenCalled();
  });

  it('logs the losing Google import object with tenant and key context', async () => {
    const { deps, errors } = avatarFixture();
    vi.spyOn(deps.storage, 'delete').mockResolvedValue(err(integrationUnavailable('Storage unavailable')));
    await importGoogleAvatar({ tenantId: TENANT_ID, userId: 'user-1', sourceUrl: 'https://example.test/avatar' }, deps);
    expect(errors).toEqual([
      `[avatar] tenant "${TENANT_ID}" could not delete storage object "image-assets/${TENANT_ID}/avatar/${ASSET_ID}.webp": Storage unavailable`,
    ]);
  });

  it('propagates unexpected Google cleanup rejections to the error seam', async () => {
    const { deps, errors } = avatarFixture();
    vi.spyOn(deps.storage, 'delete').mockRejectedValue(new Error('Unexpected delete failure'));
    await expect(importGoogleAvatar({ tenantId: TENANT_ID, userId: 'user-1', sourceUrl: 'https://example.test/avatar' }, deps))
      .rejects.toThrow('Unexpected delete failure');
    expect(errors).toEqual([]);
  });

  it('propagates unexpected compensation rejections to the error seam', async () => {
    const { deps, errors } = avatarFixture();
    vi.spyOn(deps.storage, 'delete')
      .mockResolvedValueOnce(err(integrationUnavailable('Source cleanup failed')))
      .mockRejectedValueOnce(new Error('Unexpected compensation failure'));
    await expect(completeAvatarUpload(memberCtx, { key: `image-asset-candidates/${TENANT_ID}/avatar/${ASSET_ID}.jpg` }, deps))
      .rejects.toThrow('Unexpected compensation failure');
    expect(errors).toEqual([]);
  });
});
