import { describe, expect, it, vi } from 'vitest';

import {
  inheritedStorageConfiguration,
  ok,
  type OrganizationStorageConfiguration,
  type ResolvedStorageConfiguration,
  type StorageConfiguration,
} from '#core/domain/index.js';

import { createS3StorageProvider } from './s3.js';

const connection: StorageConfiguration = {
  provider: 'minio', endpoint: 'http://127.0.0.1:19000', bucket: 'organization-bucket', region: 'us-east-1',
  accessKeyId: 'test-access', secretAccessKey: 'test-secret',
};
const organization: OrganizationStorageConfiguration = { ...connection, rootPrefix: 'shops' };
const acme = inheritedStorageConfiguration(organization, { workspaceId: 'tenant-acme', subfolder: 'shared' });
const studio = inheritedStorageConfiguration(organization, { workspaceId: 'tenant-studio', subfolder: 'shared' });
const ACME_SCOPE = '/organization-bucket/shops/shared/workspaces/tenant-acme/';
const STUDIO_SCOPE = '/organization-bucket/shops/shared/workspaces/tenant-studio/';

const listed = (keys: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><EncodingType>url</EncodingType><KeyCount>${String(keys.length)}</KeyCount><IsTruncated>false</IsTruncated>${
    keys.map((key) => `<Contents><Key>${encodeURIComponent(key)}</Key><Size>1</Size><LastModified>2026-11-08T12:00:00.000Z</LastModified></Contents>`).join('')
  }</ListBucketResult>`;

const fixture = (body = '', status = 200) => {
  const response = {
    ok: status >= 200 && status < 300, status,
    headers: { get: (name: string) => (name === 'content-length' ? '1' : null) },
    text: async () => body,
    body: {
      cancel: async () => undefined,
      getReader: () => {
        let delivered = false;
        return {
          read: async () => {
            if (delivered) return { done: true };
            delivered = true;
            return { done: false, value: new TextEncoder().encode(body) };
          },
          cancel: async () => undefined,
          releaseLock: () => undefined,
        };
      },
    },
  };
  const fetchStorage = vi.fn<(url: string, init: { method: string; headers?: Record<string, string> }) => Promise<typeof response>>(async () => response);
  const storage = createS3StorageProvider({ resolve: async () => ok('{}') }, { fetchStorage, allowPrivateEndpoints: true });
  const sentPaths = () => fetchStorage.mock.calls.map(([url]) => new URL(url).pathname);
  return { storage, fetchStorage, sentPaths };
};

const request = (storage: ReturnType<typeof fixture>['storage'], configuration: ResolvedStorageConfiguration, key: string) => ({
  url: storage.objectUrl(configuration, key).toString(),
  accessKeyId: configuration.accessKeyId,
  secretAccessKey: configuration.secretAccessKey,
  region: configuration.region,
});

describe('S3 storage under an inherited key prefix', () => {
  const key = 'image-assets/tenant-acme/published/product 1.jpg';

  it('addresses every object under the workspace prefix', () => {
    const { storage } = fixture();
    expect(storage.objectUrl(acme, key).pathname).toBe(`${ACME_SCOPE}image-assets/tenant-acme/published/product%201.jpg`);
    expect(storage.objectUrl(studio, key).pathname).toBe(`${STUDIO_SCOPE}image-assets/tenant-acme/published/product%201.jpg`);
  });

  it('keeps the address of a workspace that owns its storage unchanged', () => {
    const { storage } = fixture();
    expect(storage.objectUrl(connection, key).pathname).toBe('/organization-bucket/image-assets/tenant-acme/published/product%201.jpg');
    expect(storage.objectUrl(connection, 'tenant-acme/../legacy.pdf').pathname).toBe('/organization-bucket/legacy.pdf');
  });

  it('signs uploads and downloads for the prefixed address only', () => {
    const { storage } = fixture();
    for (const presign of [storage.presignPut, storage.presignGet]) {
      const signed = presign({ ...request(storage, acme, key), expiresInSeconds: 60 });
      if (!signed.ok) throw new Error('presign failed');
      const url = new URL(signed.value);
      expect(url.pathname.startsWith(ACME_SCOPE)).toBe(true);
      expect(url.searchParams.has('X-Amz-Signature')).toBe(true);
    }
  });

  it('sends head, delete and upload requests of one workspace to its own prefix', async () => {
    const { storage, sentPaths } = fixture();
    await storage.head({ ...request(storage, acme, key), deadlineMs: 1_000 });
    await storage.delete({ ...request(storage, acme, key), deadlineMs: 1_000 });
    await storage.putObject({ ...request(storage, acme, key), deadlineMs: 1_000, contentType: 'image/jpeg', body: new Uint8Array([1]) });
    await storage.delete({ ...request(storage, studio, key), deadlineMs: 1_000 });
    const paths = sentPaths();
    expect(paths).toHaveLength(4);
    expect(paths.slice(0, 3).every((path) => path.startsWith(ACME_SCOPE))).toBe(true);
    expect(paths[3]?.startsWith(STUDIO_SCOPE)).toBe(true);
    expect(new Set(paths).size).toBe(2);
  });

  it('copies inside the workspace prefix, source included', async () => {
    const { storage, fetchStorage } = fixture('<CopyObjectResult><ETag>"x"</ETag></CopyObjectResult>');
    await storage.copyObject({ configuration: acme, sourceKey: 'tenant-acme/uploads/upload 1', key: 'tenant-acme/files/a.pdf', deadlineMs: 1_000 });
    const call = fetchStorage.mock.calls[0];
    expect(new URL(call?.[0] ?? 'http://invalid').pathname).toBe(`${ACME_SCOPE}tenant-acme/files/a.pdf`);
    expect(call?.[1].headers?.['x-amz-copy-source']).toBe(`${ACME_SCOPE}tenant-acme/uploads/upload%201`);
  });

  it('lists under the workspace prefix and returns keys without it', async () => {
    const stored = 'shops/shared/workspaces/tenant-acme/image-assets/tenant-acme/published/a.jpg';
    const { storage, fetchStorage } = fixture(listed([stored]));
    expect(await storage.list({ configuration: acme, prefix: 'image-assets/tenant-acme/', continuationToken: null, limit: 10 })).toEqual(ok({
      objects: [{ key: 'image-assets/tenant-acme/published/a.jpg', sizeBytes: 1, lastModified: '2026-11-08T12:00:00.000Z' }],
      continuationToken: null,
    }));
    const url = new URL(fetchStorage.mock.calls[0]?.[0] ?? 'http://invalid');
    expect(url.pathname).toBe('/organization-bucket/');
    expect(url.searchParams.get('prefix')).toBe('shops/shared/workspaces/tenant-acme/image-assets/tenant-acme/');
  });

  it.each([
    'shops/shared/workspaces/tenant-studio/image-assets/tenant-acme/published/a.jpg',
    'image-assets/tenant-acme/published/a.jpg',
    'shops/shared/workspaces/tenant-acme-2/image-assets/tenant-acme/published/a.jpg',
  ])('refuses a listing that answers with %s', async (foreign) => {
    const { storage } = fixture(listed([foreign]));
    expect(await storage.list({ configuration: acme, prefix: 'image-assets/tenant-acme/', continuationToken: null, limit: 10 }))
      .toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
  });

  it.each([
    '../tenant-studio/image-assets/tenant-studio/a.jpg',
    'image-assets/../../tenant-studio/a.jpg',
    'image-assets/./a.jpg',
    '..',
    'image-assets/tenant-acme/..',
  ])('refuses the key %s instead of letting the address leave the workspace prefix', async (escaping) => {
    const { storage, fetchStorage } = fixture();
    expect(() => storage.objectUrl(acme, escaping)).toThrow('dot segment');
    await expect(storage.copyObject({ configuration: acme, sourceKey: escaping, key: 'tenant-acme/files/a.pdf', deadlineMs: 1_000 })).rejects.toThrow('dot segment');
    await expect(storage.list({ configuration: acme, prefix: escaping, continuationToken: null, limit: 1 })).rejects.toThrow('dot segment');
    expect(fetchStorage).not.toHaveBeenCalled();
  });

  it('keeps encoded traversal, backslashes and null bytes inside the workspace prefix', () => {
    const { storage } = fixture();
    for (const odd of ['%2e%2e/tenant-studio/a.jpg', '..%2Ftenant-studio/a.jpg', '..\\tenant-studio\\a.jpg', 'a\u0000b/a.jpg', '.../a.jpg']) {
      const { pathname } = storage.objectUrl(acme, odd);
      expect(pathname.startsWith(ACME_SCOPE)).toBe(true);
      expect(pathname.slice(ACME_SCOPE.length).split('/')).toHaveLength(odd.split('/').length);
    }
  });
});
