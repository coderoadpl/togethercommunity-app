import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  KEY_DOWNLOAD_FILE_LIMITS,
  type KeyDownloadStagedFile,
  type KeyDownloadUploadRecord,
} from '#core/domain/index.js';
import type { KeyDownloadSweepCutoffs } from '#core/server/index.js';

import type { Db } from './client.js';
import {
  createChangeProposalProductFiles,
  createKeyDownloadAttachRepository,
  createKeyDownloadFileRepository,
  holdProposedFiles,
  linkProposedFiles,
  lockProductFiles,
} from './key-download-files.js';
import {
  changeProposalDownloadDeletions as deletions,
  changeProposalDownloadFiles as stagedFiles,
  changeProposalDownloadUploadEvents as recordEvents,
  changeProposalDownloadUploads as records,
  changeProposals,
  productDownloadAssets as assets,
  products,
  productStock,
  shopManagementKeys,
  tenants,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const NEIGHBOUR = 'key-files-scope-acme';
const OWN = 'key-files-scope-studio';
const BOTH = [NEIGHBOUR, OWN];
const NOW = '2026-03-10T10:00:00.000Z';
const MINUTES_AGO = '2026-03-10T09:58:00.000Z';
const LEASE_ENDED = '2026-03-10T09:49:00.000Z';
const OPEN_SINCE = '2026-03-10T09:47:00.000Z';
const DAYS_AGO = '2026-03-01T10:00:00.000Z';
const LONG_AGO = '2026-02-01T10:00:00.000Z';
const LATER = '2026-03-20T10:00:00.000Z';
const KEY = 'key-a';
const UPLOAD = 'upload-a';
const FILE = 'file-a';
const PRODUCT = 'workbook';
const CUTOFFS: KeyDownloadSweepCutoffs = {
  now: NOW,
  recordsStartedBefore: '2026-03-05T00:00:00.000Z',
  attemptsStartedBefore: '2026-03-05T00:00:00.000Z',
  stagedCreatedBefore: '2026-03-05T00:00:00.000Z',
  settledStartedBefore: '2026-03-05T00:00:00.000Z',
  eventsBefore: '2026-03-05T00:00:00.000Z',
};

let database: Awaited<ReturnType<typeof createTestDatabase>>;

const files = () => createKeyDownloadFileRepository(database.db);
const productFiles = () => createKeyDownloadAttachRepository(database.db);

const objectKeyOf = (tenantId: string, fileId = FILE): string => `${tenantId}/product-downloads/key-files/${KEY}/${fileId}/guide.pdf`;
const uploadKeyOf = (tenantId: string, uploadId = UPLOAD): string => `${tenantId}/product-downloads/key-uploads/${KEY}/${uploadId}`;

const recordOf = (tenantId: string, values: Partial<KeyDownloadUploadRecord> = {}): KeyDownloadUploadRecord => ({
  tenantId, id: UPLOAD, apiKeyId: KEY, kind: 'upload', state: 'started', fileId: values.id ?? FILE, fileName: 'guide.pdf',
  contentType: 'application/pdf', declaredBytes: 10, candidateKey: uploadKeyOf(tenantId, values.id), stagedKey: objectKeyOf(tenantId),
  copiedFrom: null, attemptId: null, attemptAt: null, createdAt: MINUTES_AGO, completedAt: null, ...values,
});

const stagedOf = (tenantId: string, values: Partial<KeyDownloadStagedFile> = {}): KeyDownloadStagedFile => ({
  tenantId, id: FILE, apiKeyId: KEY, fileName: `${tenantId}.pdf`, contentType: 'application/pdf', sizeBytes: 10, sha256: 'a'.repeat(64),
  objectKey: objectKeyOf(tenantId, values.id), copiedFrom: null, proposalId: null, createdAt: MINUTES_AGO, ...values,
});

const seedRecord = async (tenantId: string, values: Partial<KeyDownloadUploadRecord> = {}): Promise<void> => {
  await database.db.insert(records).values(recordOf(tenantId, values));
};
const seedStaged = async (tenantId: string, values: Partial<KeyDownloadStagedFile> = {}): Promise<void> => {
  const { copiedFrom, ...row } = stagedOf(tenantId, values);
  await database.db.insert(stagedFiles).values({
    ...row, copiedFromProductId: copiedFrom?.productId, copiedFromAssetId: copiedFrom?.assetId, copiedFromVersion: copiedFrom?.versionNumber,
  });
};
const seedDeletion = async (tenantId: string, values: Partial<typeof deletions.$inferInsert> = {}): Promise<void> => {
  await database.db.insert(deletions).values({ tenantId, objectKey: objectKeyOf(OWN), apiKeyId: KEY, sizeBytes: 10, createdAt: DAYS_AGO, ...values });
};
const seedEvent = async (tenantId: string, values: Partial<typeof recordEvents.$inferInsert> = {}): Promise<void> => {
  await database.db.insert(recordEvents).values({ tenantId, recordId: UPLOAD, apiKeyId: KEY, kind: 'started', at: DAYS_AGO, ...values });
};
const seedProduct = async (tenantId: string): Promise<void> => {
  await database.db.insert(products).values({
    id: PRODUCT, tenantId, slug: PRODUCT, title: `Workbook of ${tenantId}`, type: 'digital_download', description: '', priceCents: 0, currency: 'EUR', createdAt: NOW,
  });
};
const seedAsset = async (tenantId: string, id: string, values: Partial<typeof assets.$inferInsert> = {}): Promise<void> => {
  await database.db.insert(assets).values({
    id, tenantId, productId: PRODUCT, lineageId: 'lineage-a', fileName: 'guide.pdf', contentType: 'application/pdf', sizeBytes: 10,
    storageKey: objectKeyOf(tenantId, id), status: 'ready', createdAt: DAYS_AGO, ...values,
  });
};
const seedKey = async (tenantId: string, id: string): Promise<void> => {
  await database.db.insert(shopManagementKeys).values({
    id, tenantId, name: 'Agent', keyHash: `hash-${id}`, scopes: ['shop:catalog:read'], issuedByUserId: 'user-a', createdAt: DAYS_AGO, expiresAt: LATER,
  });
};
const seedProposal = async (tenantId: string, id: string, status: 'pending' | 'rejected'): Promise<void> => {
  await database.db.insert(changeProposals).values({
    id, tenantId, operation: 'download.attach', input: {}, effect: {}, targetKind: 'product', targetId: PRODUCT, status,
    proposedByKeyId: KEY, proposedByKeyName: 'Agent', proposedByIssuerUserId: 'user-a', createdAt: DAYS_AGO, expiresAt: LATER,
    ...(status === 'rejected' ? { decidedAt: NOW, decidedByUserId: 'user-a' } : {}),
  });
};
const seedInBoth = async (seed: (tenantId: string) => Promise<void>): Promise<void> => {
  for (const tenantId of BOTH) await seed(tenantId);
};

const rowsOf = async (tenantId: string) => ({
  records: await database.db.select().from(records).where(eq(records.tenantId, tenantId)).orderBy(asc(records.id)),
  staged: await database.db.select().from(stagedFiles).where(eq(stagedFiles.tenantId, tenantId)).orderBy(asc(stagedFiles.id)),
  deletions: await database.db.select().from(deletions).where(eq(deletions.tenantId, tenantId)).orderBy(asc(deletions.objectKey)),
  events: await database.db.select().from(recordEvents).where(eq(recordEvents.tenantId, tenantId)).orderBy(asc(recordEvents.sequence)),
  assets: await database.db.select().from(assets).where(eq(assets.tenantId, tenantId)).orderBy(asc(assets.id)),
});

const besideNeighbour = async <T>(run: () => Promise<T>): Promise<T> => {
  const before = await rowsOf(NEIGHBOUR);
  const result = await run();
  expect(await rowsOf(NEIGHBOUR)).toEqual(before);
  return result;
};

const stagedIdsOf = async (tenantId: string): Promise<string[]> => (await rowsOf(tenantId)).staged.map((row) => row.id);
const eventKindsOf = async (tenantId: string): Promise<string[]> => (await rowsOf(tenantId)).events.map((row) => row.kind);
const numbered = (count: number): string[] => Array.from({ length: count }, (_unused, index) => `row-${String(index)}`);

beforeAll(async () => {
  database = await createTestDatabase('together_key_files_scope', baseDatabaseUrl);
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  await database.db.delete(tenants);
  await database.db.insert(tenants).values(BOTH.map((id) => ({ id, slug: id, name: id, createdAt: NOW })));
});

describe('reserving an upload beside a workspace whose key has the same id', () => {
  it.each([
    ['staged files', (id: string) => seedStaged(NEIGHBOUR, { id })],
    ['owed deletions', (id: string) => seedDeletion(NEIGHBOUR, { objectKey: objectKeyOf(NEIGHBOUR, id) })],
    ['open uploads', (id: string) => seedRecord(NEIGHBOUR, { id, state: 'failed', createdAt: DAYS_AGO })],
    ['recent starts', (id: string) => seedRecord(NEIGHBOUR, { id, state: 'settled', candidateKey: null, stagedKey: null })],
  ])('does not count the neighbour’s %s', async (_name, seed) => {
    for (const id of numbered(KEY_DOWNLOAD_FILE_LIMITS.stagedFilesPerKey)) await seed(id);
    const record = recordOf(OWN);
    expect(await besideNeighbour(() => files().reserve(OWN, record, NOW))).toEqual({ kind: 'reserved', record });
    expect((await rowsOf(OWN)).records).toMatchObject([{ id: UPLOAD, state: 'started' }]);
    expect(await eventKindsOf(OWN)).toEqual(['started']);
  });

  it('refuses a record and a staged file that name another workspace', async () => {
    expect(() => files().reserve(OWN, recordOf(NEIGHBOUR), NOW)).toThrow('An upload record belongs to another tenant');
    expect(() => files().finishCompletion(OWN, UPLOAD, 'attempt-a', stagedOf(NEIGHBOUR), NOW)).toThrow('A staged file belongs to another tenant');
    expect((await rowsOf(NEIGHBOUR)).records).toEqual([]);
  });
});

describe('completing an upload whose id another workspace also holds', () => {
  const claim = () => besideNeighbour(() => files().claimCompletion(OWN, KEY, UPLOAD, 'attempt-b', NOW, () => 'file-b'));
  const completing = { state: 'completing', attemptId: 'attempt-a', attemptAt: MINUTES_AGO } as const;

  it('claims its own started upload', async () => {
    await seedInBoth(seedRecord);
    expect(await claim()).toMatchObject({ kind: 'claimed', record: { tenantId: OWN, attemptId: 'attempt-b' } });
    expect((await rowsOf(OWN)).records).toMatchObject([{ state: 'completing', attemptId: 'attempt-b' }]);
  });

  it('takes over its own attempt whose lease ended while the neighbour’s still runs', async () => {
    await seedRecord(NEIGHBOUR, completing);
    await seedRecord(OWN, { ...completing, attemptAt: LEASE_ENDED, createdAt: OPEN_SINCE });
    expect(await claim()).toMatchObject({ kind: 'claimed', record: { tenantId: OWN, fileId: 'file-b' } });
    expect((await rowsOf(OWN)).deletions).toMatchObject([{ objectKey: objectKeyOf(OWN) }]);
  });

  it('does not answer a completed upload with the neighbour’s staged file', async () => {
    await seedRecord(OWN, { state: 'completed', stagedKey: null, completedAt: NOW });
    await seedStaged(NEIGHBOUR);
    expect(await claim()).toMatchObject({ kind: 'completed', file: null });
  });

  it('stores the staged file and closes its own record', async () => {
    await seedRecord(NEIGHBOUR, { ...completing, attemptId: 'attempt-other' });
    await seedRecord(OWN, completing);
    const file = stagedOf(OWN);
    expect(await besideNeighbour(() => files().finishCompletion(OWN, UPLOAD, 'attempt-a', file, NOW))).toEqual({ kind: 'stored', file });
    expect(await rowsOf(OWN)).toMatchObject({ records: [{ state: 'completed', stagedKey: null }], staged: [{ id: FILE }] });
  });

  it('interrupts only its own record past the lease', async () => {
    await seedInBoth((tenantId) => seedRecord(tenantId, { ...completing, attemptAt: LEASE_ENDED, createdAt: OPEN_SINCE }));
    expect(await besideNeighbour(() => files().finishCompletion(OWN, UPLOAD, 'attempt-a', stagedOf(OWN), NOW))).toEqual({ kind: 'lease_expired' });
    expect((await rowsOf(OWN)).records).toMatchObject([{ state: 'interrupted' }]);
  });

  it('interrupts its own attempt', async () => {
    await seedRecord(NEIGHBOUR, { ...completing, attemptId: 'attempt-other' });
    await seedRecord(OWN, completing);
    expect(await besideNeighbour(() => files().interruptAttempt(OWN, UPLOAD, 'attempt-a', 'storage_unknown', NOW))).toMatchObject({ kind: 'interrupted' });
    expect((await rowsOf(OWN)).records).toMatchObject([{ state: 'interrupted' }]);
  });
});

describe('releasing an upload whose id another workspace also holds', () => {
  const completing = { state: 'completing', attemptId: 'attempt-a', attemptAt: MINUTES_AGO } as const;
  const attempt = { kind: 'attempt', attemptId: 'attempt-a', destination: objectKeyOf(OWN), reason: 'copy_failed', now: NOW } as const;
  const sweep = { kind: 'sweep', cutoffs: CUTOFFS } as const;
  const release = (selection: typeof attempt | typeof sweep, remove: (objectKeys: readonly string[]) => Promise<boolean>) =>
    besideNeighbour(() => files().releaseRecord(OWN, UPLOAD, selection, remove));

  it.each([
    ['staged file', () => seedStaged(NEIGHBOUR, { objectKey: objectKeyOf(OWN) })],
    ['product file', async () => { await seedProduct(NEIGHBOUR); await seedAsset(NEIGHBOUR, 'asset-a', { storageKey: objectKeyOf(OWN) }); }],
  ])('removes a failed attempt’s destination although the neighbour’s %s names the same object', async (_name, seed) => {
    await seedRecord(NEIGHBOUR, { ...completing, attemptId: 'attempt-other' });
    await seedRecord(OWN, completing);
    await seed();
    const remove = vi.fn(async () => true);
    expect(await release(attempt, remove)).toBe('removed');
    expect(remove).toHaveBeenCalledWith([uploadKeyOf(OWN), objectKeyOf(OWN)]);
    expect((await rowsOf(OWN)).records).toMatchObject([{ state: 'failed', stagedKey: null }]);
  });

  it('marks only its own attempt failed when the storage refuses', async () => {
    await seedInBoth((tenantId) => seedRecord(tenantId, completing));
    expect(await release(attempt, async () => false)).toBe('failed');
    expect((await rowsOf(OWN)).records).toMatchObject([{ state: 'failed', stagedKey: objectKeyOf(OWN) }]);
  });

  it('keeps an upload that only the neighbour’s row would let the sweep select', async () => {
    await seedRecord(NEIGHBOUR, { createdAt: DAYS_AGO });
    await seedRecord(OWN);
    const remove = vi.fn(async () => true);
    expect(await release(sweep, remove)).toBe('kept');
    expect(remove).not.toHaveBeenCalled();
  });

  it('writes the sweep attempt on its own row when the storage refuses', async () => {
    await seedInBoth((tenantId) => seedRecord(tenantId, { createdAt: DAYS_AGO }));
    expect(await release(sweep, async () => false)).toBe('failed');
    expect((await rowsOf(OWN)).records).toMatchObject([{ state: 'started', sweepAttemptedAt: NOW }]);
  });

  it('settles its own swept upload and owes its own upload object', async () => {
    await seedInBoth((tenantId) => seedRecord(tenantId, { createdAt: DAYS_AGO }));
    expect(await release(sweep, async () => true)).toBe('removed');
    expect(await rowsOf(OWN)).toMatchObject({ records: [{ state: 'settled', candidateKey: null }], deletions: [{ objectKey: uploadKeyOf(OWN) }] });
  });
});

describe('reading and discarding staged files whose ids another workspace also holds', () => {
  it('reads only its own staged files', async () => {
    await seedInBoth(seedStaged);
    const own = stagedOf(OWN);
    expect(await files().findStaged(OWN, KEY, FILE)).toEqual(own);
    expect(await files().listStaged(OWN, KEY)).toEqual([own]);
    expect(await createChangeProposalProductFiles(database.db).lockStaged(OWN, KEY, FILE)).toEqual(own);
  });

  it('reads only its own upload events', async () => {
    await seedInBoth(seedEvent);
    expect(await files().listRecordEvents(OWN, UPLOAD)).toMatchObject([{ tenantId: OWN }]);
  });

  it('discards only its own staged file', async () => {
    await seedInBoth(seedStaged);
    expect(await besideNeighbour(() => files().discard(OWN, KEY, FILE, NOW))).toMatchObject({ tenantId: OWN, objectKey: objectKeyOf(OWN) });
    expect(await rowsOf(OWN)).toMatchObject({ staged: [], deletions: [{ objectKey: objectKeyOf(OWN) }] });
  });
});

describe('sweeping beside a workspace with the same row ids', () => {
  it('finishes its own due deletion although the neighbour’s is not due', async () => {
    await seedDeletion(NEIGHBOUR, { notBefore: LATER });
    await seedDeletion(OWN);
    const finish = (removed: boolean) => besideNeighbour(() => files().finishDeletion(OWN, objectKeyOf(OWN), NOW, async () => removed));
    expect(await finish(false)).toBe('failed');
    expect((await rowsOf(OWN)).deletions).toMatchObject([{ sweepAttemptedAt: NOW }]);
    expect(await finish(true)).toBe('removed');
    expect((await rowsOf(OWN)).deletions).toEqual([]);
  });

  it('moves its own old staged file to the owed deletions', async () => {
    await seedInBoth((tenantId) => seedStaged(tenantId, { createdAt: DAYS_AGO }));
    expect(await besideNeighbour(() => files().sweepStaged(OWN, FILE, CUTOFFS))).toMatchObject({ kind: 'owed', deletion: { objectKey: objectKeyOf(OWN) } });
    expect(await stagedIdsOf(OWN)).toEqual([]);
  });

  it('keeps a staged file that only the neighbour’s row would let the sweep select', async () => {
    await seedKey(OWN, KEY);
    await seedStaged(NEIGHBOUR, { createdAt: DAYS_AGO });
    await seedStaged(OWN);
    expect(await besideNeighbour(() => files().sweepStaged(OWN, FILE, CUTOFFS))).toEqual({ kind: 'kept' });
    expect(await stagedIdsOf(OWN)).toEqual([FILE]);
  });

  it('lists and marks only its own rows', async () => {
    await seedInBoth(async (tenantId) => {
      await seedRecord(tenantId, { createdAt: DAYS_AGO });
      await seedStaged(tenantId, { createdAt: DAYS_AGO });
      await seedDeletion(tenantId);
    });
    const batch = await files().listToSweep(OWN, CUTOFFS, 10);
    expect(batch.rows.map((row) => row.kind === 'record' ? row.record.tenantId : row.kind === 'staged' ? row.file.tenantId : row.deletion.tenantId))
      .toEqual([OWN, OWN, OWN]);
    await besideNeighbour(() => files().markAttempted(OWN, batch, NOW));
    expect(await rowsOf(OWN)).toMatchObject({
      records: [{ sweepAttemptedAt: NOW }], staged: [{ sweepAttemptedAt: NOW }], deletions: [{ sweepAttemptedAt: NOW }],
    });
  });

  it.each([
    ['selects a file whose key is active only in the neighbour', NEIGHBOUR, null, MINUTES_AGO, true],
    ['selects an old file held only by the neighbour’s pending proposal', OWN, 'pending', DAYS_AGO, true],
    ['leaves a file named only by the neighbour’s rejected proposal', OWN, 'rejected', MINUTES_AGO, false],
  ] as const)('%s', async (_name, keyOwner, proposal, createdAt, selected) => {
    await seedKey(keyOwner, KEY);
    if (proposal !== null) await seedProposal(NEIGHBOUR, 'proposal-a', proposal);
    await seedStaged(OWN, { createdAt, proposalId: proposal === null ? null : 'proposal-a' });
    expect(await files().listTenantIdsToSweep(CUTOFFS, 10)).toEqual(selected ? [OWN] : []);
    expect((await files().listToSweep(OWN, CUTOFFS, 10)).rows).toHaveLength(selected ? 1 : 0);
    expect(await files().sweepStaged(OWN, FILE, CUTOFFS)).toMatchObject({ kind: selected ? 'owed' : 'kept' });
  });

  it('purges its own oldest settled upload and event, not the neighbour’s older ones', async () => {
    const settled = { state: 'settled', candidateKey: null, stagedKey: null } as const;
    await seedRecord(NEIGHBOUR, { ...settled, id: 'upload-older', createdAt: LONG_AGO });
    await seedRecord(NEIGHBOUR, settled);
    await seedRecord(OWN, { ...settled, createdAt: DAYS_AGO });
    await seedEvent(NEIGHBOUR, { sequence: 9_001, at: LONG_AGO });
    await seedEvent(NEIGHBOUR, { sequence: 9_002, at: NOW });
    await seedEvent(OWN, { sequence: 9_002 });
    expect(await besideNeighbour(() => files().purgeSettled(OWN, CUTOFFS, 1))).toBe(1);
    expect((await rowsOf(OWN)).records).toEqual([]);
    expect(await eventKindsOf(OWN)).toEqual(['purged']);
  });
});

describe('holding staged files for a proposal beside a workspace with the same file ids', () => {
  const hold = () => database.db.transaction((tx) => holdProposedFiles(tx, OWN, KEY, [FILE]));

  it('holds and links only its own file', async () => {
    await seedInBoth(seedStaged);
    expect(await files().proposable(OWN, KEY, [FILE], NOW)).toBe(true);
    expect(await hold()).toBe(true);
    await besideNeighbour(() => linkProposedFiles(database.db, OWN, KEY, [FILE], 'proposal-a'));
    expect((await rowsOf(OWN)).staged).toMatchObject([{ proposalId: 'proposal-a' }]);
  });

  it('does not take the neighbour’s pending proposal for a holder', async () => {
    await seedProposal(NEIGHBOUR, 'proposal-a', 'pending');
    await seedStaged(OWN, { proposalId: 'proposal-a' });
    expect(await files().proposable(OWN, KEY, [FILE], NOW)).toBe(true);
    expect(await hold()).toBe(true);
  });

  it('shows its own proposed file with its own product title', async () => {
    await seedInBoth(async (tenantId) => {
      await seedProduct(tenantId);
      await seedStaged(tenantId, { copiedFrom: { productId: PRODUCT, assetId: 'asset-a', versionNumber: 1 } });
    });
    expect(await files().listProposed(OWN, [FILE])).toMatchObject([{ file: { tenantId: OWN }, copiedFromTitle: `Workbook of ${OWN}` }]);
  });
});

describe('releasing proposed files beside a workspace with the same file, key and proposal ids', () => {
  const release = (selection: Parameters<ReturnType<typeof files>['release']>[1]) => besideNeighbour(() => files().release(OWN, selection, NOW));
  const decided = (released: boolean) => release({ kind: 'proposals', decisions: [{ proposalId: 'proposal-a', apiKeyId: KEY, release: released }] });

  it('discards only its own files the proposal held', async () => {
    await seedInBoth((tenantId) => seedStaged(tenantId, { proposalId: 'proposal-a' }));
    await seedStaged(NEIGHBOUR, { id: 'file-b', proposalId: 'proposal-a' });
    await seedStaged(OWN, { id: 'file-b' });
    expect(await decided(true)).toMatchObject({ kind: 'released', owed: [{ objectKey: objectKeyOf(OWN) }] });
    expect(await stagedIdsOf(OWN)).toEqual(['file-b']);
  });

  it('clears only its own holds', async () => {
    await seedInBoth((tenantId) => seedStaged(tenantId, { proposalId: 'proposal-a' }));
    expect(await decided(false)).toEqual({ kind: 'released', owed: [] });
    expect((await rowsOf(OWN)).staged).toMatchObject([{ id: FILE, proposalId: null }]);
  });

  it('discards only the files its own key staged', async () => {
    await seedInBoth(seedStaged);
    await seedStaged(NEIGHBOUR, { id: 'file-b' });
    await seedStaged(OWN, { id: 'file-b', apiKeyId: 'key-b' });
    expect(await release({ kind: 'key', apiKeyId: KEY })).toMatchObject({ owed: [{ objectKey: objectKeyOf(OWN) }] });
    expect(await stagedIdsOf(OWN)).toEqual(['file-b']);
  });

  it('keeps its own held file although the neighbour’s file of that id is free', async () => {
    await seedProposal(OWN, 'proposal-a', 'pending');
    await seedStaged(NEIGHBOUR);
    await seedStaged(OWN, { proposalId: 'proposal-a' });
    expect(await release({ kind: 'key', apiKeyId: KEY })).toEqual({ kind: 'released', owed: [] });
    expect(await stagedIdsOf(OWN)).toEqual([FILE]);
  });

  it('releases a key’s file that only the neighbour’s pending proposal names', async () => {
    await seedProposal(NEIGHBOUR, 'proposal-a', 'pending');
    await seedStaged(OWN, { proposalId: 'proposal-a' });
    expect(await release({ kind: 'key', apiKeyId: KEY })).toMatchObject({ owed: [{ objectKey: objectKeyOf(OWN) }] });
    expect(await stagedIdsOf(OWN)).toEqual([]);
  });

  it('keeps a file that only the neighbour’s rejected proposal names', async () => {
    await seedProposal(NEIGHBOUR, 'proposal-a', 'rejected');
    await seedStaged(OWN, { proposalId: 'proposal-a' });
    expect(await release({ kind: 'ended_holds' })).toEqual({ kind: 'released', owed: [] });
    expect(await stagedIdsOf(OWN)).toEqual([FILE]);
  });
});

describe('product files beside a workspace with the same product and lineage ids', () => {
  const attach = (replacesAssetId?: string) => besideNeighbour(() => productFiles().attach(OWN, {
    productId: PRODUCT, stagedFileId: FILE, apiKeyId: KEY, replacesAssetId, versionNote: null, now: NOW,
  }));
  const remove = (assetId: string, readyOnly: boolean) => besideNeighbour(() => productFiles().remove(OWN, { productId: PRODUCT, assetId, readyOnly, now: NOW }));

  it('does not find a product only the neighbour has', async () => {
    await seedProduct(NEIGHBOUR);
    await seedStaged(OWN);
    expect(await attach()).toEqual({ kind: 'product_not_found' });
  });

  it('locks only its own product and stock rows', async () => {
    await seedInBoth(async (tenantId) => {
      await seedProduct(tenantId);
      await database.db.insert(productStock).values({ tenantId, productId: PRODUCT, onHand: 1, updatedAt: NOW });
    });
    const lockOwn = (db: Db) => db.transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '1s'`);
      return lockProductFiles(tx, OWN, PRODUCT);
    });
    for (const table of [products, productStock]) {
      await database.db.transaction(async (holder) => {
        await holder.select({ tenantId: table.tenantId }).from(table).where(eq(table.tenantId, NEIGHBOUR)).for('update');
        expect(await lockOwn(database.db)).toEqual({ type: 'digital_download' });
      });
    }
  });

  it('attaches its own staged file although the neighbour’s product is full', async () => {
    await seedInBoth(async (tenantId) => {
      await seedProduct(tenantId);
      await seedStaged(tenantId);
    });
    for (const id of numbered(KEY_DOWNLOAD_FILE_LIMITS.filesPerProduct)) await seedAsset(NEIGHBOUR, id, { lineageId: id });
    expect(await attach()).toMatchObject({ kind: 'attached', asset: { tenantId: OWN, fileName: `${OWN}.pdf`, storageKey: objectKeyOf(OWN) } });
    expect(await rowsOf(OWN)).toMatchObject({ staged: [], assets: [{ id: FILE }] });
  });

  it('numbers and supersedes versions only in its own lineage', async () => {
    await seedInBoth(seedProduct);
    await seedAsset(NEIGHBOUR, 'neighbour-asset', { versionNumber: 7 });
    await seedAsset(OWN, 'own-asset');
    await seedStaged(OWN);
    expect(await attach('own-asset')).toMatchObject({ kind: 'attached', asset: { lineageId: 'lineage-a', versionNumber: 2 } });
    expect((await rowsOf(OWN)).assets).toMatchObject([{ id: FILE, supersededAt: null }, { id: 'own-asset', supersededAt: NOW }]);
  });

  it('does not replace the neighbour’s file', async () => {
    await seedInBoth(seedProduct);
    await seedAsset(NEIGHBOUR, 'neighbour-asset');
    await seedStaged(OWN);
    expect(await attach('neighbour-asset')).toEqual({ kind: 'replacement_not_found' });
    expect(await stagedIdsOf(OWN)).toEqual([FILE]);
  });

  it('does not take the neighbour’s file for its own earlier attach', async () => {
    await seedInBoth(seedProduct);
    await seedAsset(NEIGHBOUR, FILE, { lineageId: FILE, storageKey: objectKeyOf(OWN) });
    expect(await attach()).toEqual({ kind: 'staged_not_found' });
  });

  it('repeats its own earlier replacement although the neighbour holds a file with the replaced id', async () => {
    await seedInBoth(seedProduct);
    await seedAsset(NEIGHBOUR, 'replaced-asset', { lineageId: 'lineage-b' });
    await seedAsset(OWN, FILE, { versionNumber: 2, replacesAssetId: 'replaced-asset' });
    expect(await attach('replaced-asset')).toMatchObject({ kind: 'attached', asset: { id: FILE } });
  });

  it.each(['ready', 'pending'] as const)('does not find the neighbour’s %s file to remove', async (status) => {
    await seedInBoth(seedProduct);
    await seedAsset(NEIGHBOUR, 'neighbour-asset', { status });
    expect(await remove('neighbour-asset', true)).toEqual({ kind: 'not_found' });
  });

  it('brings back its own previous version after a removal', async () => {
    await seedInBoth(seedProduct);
    await seedAsset(NEIGHBOUR, 'neighbour-asset', { versionNumber: 7 });
    await seedAsset(OWN, 'own-first', { supersededAt: DAYS_AGO });
    await seedAsset(OWN, 'own-second', { versionNumber: 2 });
    expect(await remove('own-second', false)).toMatchObject({ kind: 'removed', asset: { id: 'own-second' } });
    expect((await rowsOf(OWN)).assets).toMatchObject([{ id: 'own-first', supersededAt: null }]);
  });

  it('lists only its own ready files', async () => {
    await seedInBoth(async (tenantId) => {
      await seedProduct(tenantId);
      await seedAsset(tenantId, `asset-of-${tenantId}`);
    });
    expect(await createChangeProposalProductFiles(database.db).listReady(OWN, PRODUCT)).toMatchObject([{ id: `asset-of-${OWN}` }]);
  });
});
