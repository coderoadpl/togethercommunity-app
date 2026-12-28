import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_SIGN_UP_PATH } from '#adapters/auth/create-auth.js';
import { closeDb, createDb, type Db } from '#adapters/db/client.js';
import { courseLessons, lessonAttachments, tenantAdmins, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { createS3StorageProvider } from '#adapters/storage/s3.js';
import { API_PATHS } from '#core/contract/index.js';
import { ok } from '#core/domain/index.js';
import type { TenantSecretResolver } from '#core/server/index.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const baseUrl = 'http://localhost:48731';
const password = 'attachment-delete-route-15';
const now = '2026-11-15T10:00:00.000Z';
const TENANT = 'acme';
const LESSON = 'lesson-with-files';
const BUCKET = 'files';
const FILE_NAME = 'private-title.pdf';

type StorageAnswer = (key: string) => number;

const storedFiles = new Set<string>();
const removesFile: StorageAnswer = (key) => {
  storedFiles.delete(key);
  return 204;
};
const answersStatus = (status: number): StorageAnswer => () => status;
const dropsConnection: StorageAnswer = () => { throw new TypeError('connection closed'); };

let storageAnswer: StorageAnswer = removesFile;
const secretResolver: TenantSecretResolver = {
  resolve: async () => ok(JSON.stringify({
    provider: 'minio', endpoint: 'https://storage.example.test', bucket: BUCKET, region: 'auto', accessKeyId: 'a', secretAccessKey: 's',
  })),
};
const storage = createS3StorageProvider(secretResolver, {
  allowPrivateEndpoints: true,
  lookupAddresses: async () => ['127.0.0.1'],
  fetchStorage: async (url, init) => {
    if (init.method !== 'DELETE') throw new Error(`Unexpected storage request ${String(init.method)}`);
    const status = storageAnswer(decodeURIComponent(new URL(url).pathname).replace(`/${BUCKET}/`, ''));
    return { status, ok: status < 300, headers: new Headers(), body: null, text: async () => '' };
  },
});

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let boundedDb: Db;
let app: ReturnType<typeof buildApp>;
let ownerToken: string;
const loggedError = vi.fn<(message: string) => void>();

const authPost = (path: string, body: unknown) => app.request(`${baseUrl}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl }, body: JSON.stringify(body),
});

beforeAll(async () => {
  database = await createTestDatabase(
    'together_attachment_delete_route_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres',
  );
  const boundedUrl = new URL(database.url);
  boundedUrl.searchParams.set('options', '-c lock_timeout=100');
  boundedDb = createDb('node-postgres', boundedUrl.toString());
  const deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost',
    BETTER_AUTH_SECRET: 'attachment-delete-route-test-secret-at-least-32-characters',
  }), { db: boundedDb, clock: { nowIso: () => now } });
  app = buildApp({
    ...deps,
    dispatchEmail: () => undefined,
    logger: { ...deps.logger, error: loggedError },
    storage,
    secretResolver,
  });

  const email = 'attachment-owner@example.test';
  const signup = await authPost(BETTER_AUTH_SIGN_UP_PATH, { name: 'Attachment Owner', email, password });
  const userId = z.object({ user: z.object({ id: z.string() }) }).parse(await signup.json()).user.id;
  await database.db.execute(`update "user" set email_verified = true where id = '${userId}'`);
  const signin = await authPost(BETTER_AUTH_PASSWORD_SIGN_IN_PATH, { email, password });
  ownerToken = z.object({ token: z.string() }).parse(await signin.json()).token;
  await database.db.insert(tenants).values({ id: TENANT, slug: TENANT, name: 'Workspace', createdAt: now });
  await database.db.insert(tenantAdmins).values({ id: 'grant-acme', tenantId: TENANT, userId, role: 'owner' });
  await database.db.insert(courseLessons).values({ id: LESSON, tenantId: TENANT, name: 'Lesson', isPreview: false, contents: [], createdAt: now });
}, 120_000);

afterAll(async () => {
  if (boundedDb) await closeDb(boundedDb);
  await database?.close();
});

beforeEach(() => {
  storageAnswer = removesFile;
  loggedError.mockClear();
});

const deleteAttachment = async (id: string) => {
  const path = API_PATHS.lessonAttachmentDelete.replace(':lessonId', LESSON).replace(':attachmentId', id);
  const response = await app.request(`${baseUrl}${path}`, {
    method: 'DELETE',
    headers: { host: 'acme.localhost:48731', authorization: `Bearer ${ownerToken}` },
  });
  return { status: response.status, body: z.unknown().parse(await response.json()) };
};

const holdingAttachment = <T>(id: string, action: () => Promise<T>): Promise<T> =>
  database.db.transaction(async (holder) => {
    await holder.execute(`select id from lesson_attachments where id = '${id}' for no key update`);
    return action();
  });

const storageKeyOf = (id: string): string => `${TENANT}/lesson-attachments/${LESSON}/${id}/${FILE_NAME}`;

const seedAttachment = async (id: string): Promise<void> => {
  await database.db.insert(lessonAttachments).values({
    id, tenantId: TENANT, lessonId: LESSON, fileName: FILE_NAME, contentType: 'application/pdf', sizeBytes: 10,
    storageKey: storageKeyOf(id), status: 'ready', createdAt: now,
  });
  storedFiles.add(storageKeyOf(id));
};

const stored = async (id: string) => {
  const rows = await database.db.select({ id: lessonAttachments.id }).from(lessonAttachments);
  return { row: rows.some((row) => row.id === id), file: storedFiles.has(storageKeyOf(id)) };
};

const deletedAnswer = { status: 200, body: { ok: true, data: { deleted: true } } };

describe('the lesson attachment deletion answer', () => {
  it.each([
    ['answers 503', 'unavailable-storage', answersStatus(503)],
    ['drops the connection', 'silent-storage', dropsConnection],
  ])('is success with the file named in the log by its row, when the row is deleted and the storage %s', async (_case, id, answer) => {
    await seedAttachment(id);
    storageAnswer = answer;

    expect(await deleteAttachment(id)).toEqual(deletedAnswer);

    expect(await stored(id)).toEqual({ row: false, file: true });
    expect(loggedError.mock.calls).toEqual([[
      `[lesson-attachment] tenant "${TENANT}" deleted attachment "${id}" of lesson "${LESSON}" but its stored file may remain: the storage did not confirm the deletion`,
    ]]);
    expect((await deleteAttachment(id)).status).toBe(404);
  });

  it('is the storage error, when the row is deleted and the storage refuses to delete the file', async () => {
    await seedAttachment('refused-file');
    storageAnswer = answersStatus(403);

    expect(await deleteAttachment('refused-file')).toMatchObject({ status: 503, body: { error: { code: 'integration_unavailable' } } });

    expect(await stored('refused-file')).toEqual({ row: false, file: true });
    expect((await deleteAttachment('refused-file')).status).toBe(404);
  });

  it('is an error that leaves the file in place, when the row is locked, and success once the row is free', async () => {
    await seedAttachment('locked-row');

    expect(await holdingAttachment('locked-row', () => deleteAttachment('locked-row'))).toMatchObject({ status: 500, body: { error: { code: 'internal' } } });

    expect(await stored('locked-row')).toEqual({ row: true, file: true });
    expect(await deleteAttachment('locked-row')).toEqual(deletedAnswer);
    expect(await stored('locked-row')).toEqual({ row: false, file: false });
  });
});
