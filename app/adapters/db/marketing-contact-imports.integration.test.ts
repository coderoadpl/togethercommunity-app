import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { capabilitiesForApiKey, DELETED_MEMBER_DISPLAY, MARKETING_IMPORT_ATTESTATION_VERSION, MARKETING_IMPORT_LIMITS, marketingImportCountsSchema, memberTombstone, ok, type MarketingImportRowReceipt, type TenantApiKey } from '#core/domain/index.js';
import { mapMarketingImportCsv, parseMarketingImportCsv } from '#core/domain/marketing-import-csv.js';
import { appendMarketingContactImportRows, commitMarketingContactImport, createMarketingContactImport, processMarketingContactImport, processMarketingContactImportPreview, getMarketingContactImport, getMarketingContactImportRows, retryMarketingContactImport, uploadMarketingContactImport, previewMarketingContactImport, validateMarketingContactImport, upsertMarketingContact } from '#core/server/index.js';

import { liftMarketingSuppression } from '#core/server/usecases/marketing-email.js';
import { sendM2mTransactionalMessage, type M2mTransactionalEmailDeps } from '#core/server/usecases/m2m-transactional-email.js';

import { closeDb, createDb } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { createEmailEventRepository } from './email-events.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { eraseMarketingMemberContact } from './marketing-contact-erasure.js';
import { createAutomationIdempotencyRepository, createSuppressionRepository } from './marketing-repositories.js';
import { createMemberErasureRepository } from './repositories.js';
import { createDirectoryFixture, directoryCtx, directoryWorkerCtx, directoryValue, DIRECTORY_NOW } from './marketing-contact-test-fixture.js';
import { emailEvents, emailOutbox, marketingContacts, members, user } from './schema.js';

let fixture: Awaited<ReturnType<typeof createDirectoryFixture>>;
beforeAll(async () => { fixture = await createDirectoryFixture(); }, 60_000);
afterAll(async () => { await fixture?.close(); });
const attest = (importId: string, validationHash: string) => ({ importId, validationHash, attestation: { accepted: true, version: MARKETING_IMPORT_ATTESTATION_VERSION, locale: 'en', note: 'Synthetic newsletter export; permission evidence retained in test records.' } });
const stageDraft = async (key: string, rows: Record<string, unknown>[], consentDefinitionId: string | null = 'newsletter', kind = 'contacts', defaults?: { reason: 'manual'; at: string }) => {
  const metadata = { datasetVersion: 'together-marketing-contacts/v1', kind, fileName: 'contacts.csv', rowCount: rows.length, consentDefinitionId, defaults, idempotencyKey: key };
  const batch = directoryValue(await createMarketingContactImport(directoryCtx(), metadata, fixture.deps)).import;
  for (let offset = 0; offset < rows.length; offset += 200) directoryValue(await appendMarketingContactImportRows(directoryCtx(), { importId: batch.id, offset, rows: rows.slice(offset, offset + 200) }, fixture.deps));
  return { batch, metadata };
};
const stage = async (...args: Parameters<typeof stageDraft>) => {
  const { batch, metadata } = await stageDraft(...args);
  const preview = directoryValue(await validateMarketingContactImport(directoryCtx(), { importId: batch.id }, fixture.deps));
  return { batch, preview, metadata };
};
const commit = async (importId: string, hash: string) => directoryValue(await commitMarketingContactImport(directoryCtx(), attest(importId, hash), { ...fixture.deps, actor: { kind: 'api_key', apiKeyId: 'actual-marketing-key' } }));
const processBatch = async (importId: string, maxRows = 200) => directoryValue(await processMarketingContactImport(directoryWorkerCtx(), { importId, workerId: crypto.randomUUID(), maxRows, deadlineAt: '2026-09-08T10:01:00.000Z' }, fixture.deps));
const eraseAddress = async (email: string) => {
  directoryValue(await upsertMarketingContact(directoryCtx(), { email }, fixture.deps));
  await fixture.db.transaction((tx) => eraseMarketingMemberContact(tx, 'directory-a', { memberId: crypto.randomUUID(), email, deletedAt: DIRECTORY_NOW }, fixture.deps.hmac));
};
const finishQueuedPreview = async (importId: string) => {
  let run = directoryValue(await processMarketingContactImportPreview(directoryWorkerCtx(), { importId, workerId: 'preview-worker', maxRows: 600 }, fixture.deps));
  for (let index = 0; index < 4 && run.import.status !== 'ready'; index += 1) {
    run = directoryValue(await processMarketingContactImportPreview(directoryWorkerCtx(), { importId, workerId: 'preview-worker', maxRows: 600 }, fixture.deps));
  }
  expect(run.import.status).toBe('ready');
  return directoryValue(await validateMarketingContactImport(directoryCtx(), { importId }, fixture.deps));
};
const rowVerdicts = (rows: MarketingImportRowReceipt[]) => rows.map((row) => ({
  rowNumber: row.rowNumber,
  status: row.status,
  duplicateOf: row.duplicateOf,
  errors: row.errors,
  warnings: row.warnings,
  normalizedPayload: row.normalizedPayload,
}));
const mappedRowsFromCsv = (csv: string, kind: 'contacts' | 'suppressions', defaults?: { reason: 'manual'; at: string }) => {
  const parsed = directoryValue(parseMarketingImportCsv(csv));
  return directoryValue(mapMarketingImportCsv(parsed, { kind, defaults })).rows;
};

const tenantId = 'directory-a';
const seedMember = async (email: string) => {
  const id = crypto.randomUUID();
  await fixture.db.insert(user).values({ id, name: 'Test member', email });
  await fixture.db.insert(members).values({ id, tenantId, userId: id, email, createdAt: DIRECTORY_NOW });
  return id;
};
const eraseMember = (memberId: string, db = fixture.db) => {
  const tombstone = memberTombstone(memberId);
  return createMemberErasureRepository(db, fixture.deps.hmac).pseudonymize(tenantId, {
    memberId, deletedAt: DIRECTORY_NOW, tombstoneEmail: tombstone.email, severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
  });
};
const sendReceipt = (email: string, overrides: Partial<M2mTransactionalEmailDeps> = {}) => {
  const key: TenantApiKey = { id: 'receipt-key', tenantId, name: 'receipts', keyHash: 'hash', scopes: ['transactional'], createdAt: DIRECTORY_NOW, expiresAt: null, revokedAt: null };
  return sendM2mTransactionalMessage({ ...directoryCtx(), capabilities: capabilitiesForApiKey(key) }, key,
    { to: email, subject: 'Receipt', text: 'Paid', idempotencyKey: crypto.randomUUID() }, {
      idempotency: createAutomationIdempotencyRepository(fixture.db),
      rateLimits: { claim: async () => true, release: async () => undefined }, limits: { perMinute: 60, perDay: 5000 },
      transports: { resolve: async () => ({ send: async () => ok({ messageId: 'receipt' }), healthcheck: async () => ok({ healthy: true }), test: async () => ok({ code: 'email.available', message: 'Email is available.' }) }) },
      suppressions: fixture.deps.suppressions, hmac: fixture.deps.hmac, outbox: createEmailOutboxRepository(fixture.db),
      events: createEmailEventRepository(fixture.db), ids: fixture.deps.ids, clock: { nowIso: () => '2026-09-08T10:00:01.000Z' }, hash: { compute: fixture.deps.contentHash.sha256 },
      ...overrides,
    });
};
const seedSuppression = async (email: string, reason: 'manual' | 'unsubscribe_global' | 'hard_bounce' | 'complaint') => {
  const id = crypto.randomUUID();
  await fixture.deps.suppressions.record(tenantId, {
    id, tenantId, email, emailHmac: fixture.deps.hmac.compute(tenantId, email), reason,
    sourceRef: null, meta: { email }, createdAt: DIRECTORY_NOW, liftedAt: null, liftedBy: null,
  });
  return id;
};
const activeSuppression = (email: string) => fixture.deps.suppressions.findActive(tenantId, fixture.deps.hmac.compute(tenantId, email));
const lift = (suppressionId: string) => liftMarketingSuppression(directoryCtx(), { suppressionId, actorId: 'directory-owner' }, fixture.deps);

describe('durable contact imports', () => {
  it('validates large previews in resumable chunks with stable duplicate counts', async () => {
    const csv = ['email,name', ...Array.from({ length: 501 }, (_, index) => index === 200 ? 'large-0@example.test,Updated' : `large-${index}@example.test,Contact ${index}`)].join('\n');
    const started = directoryValue(await uploadMarketingContactImport(directoryCtx(), { csv, metadata: { datasetVersion: 'together-marketing-contacts/v1', kind: 'contacts', fileName: 'large.csv', idempotencyKey: 'large-preview' } }, fixture.deps));
    expect(started).toMatchObject({ import: { status: 'preview_queued', rowCount: 501 }, progress: { validatedRows: 0, totalRows: 501 } });
    const first = directoryValue(await processMarketingContactImportPreview(directoryWorkerCtx(), { importId: started.import.id, workerId: 'preview-worker', maxRows: 200 }, fixture.deps));
    expect(first).toMatchObject({ import: { status: 'previewing' }, processed: 200 });
    directoryValue(await processMarketingContactImportPreview(directoryWorkerCtx(), { importId: started.import.id, workerId: 'preview-worker', maxRows: 200 }, fixture.deps));
    expect(directoryValue(await getMarketingContactImport(directoryCtx(), { importId: started.import.id }, fixture.deps))).toMatchObject({ previewProgress: { validatedRows: 200, totalRows: 501 } });
    let run = first;
    for (let index = 0; index < 4 && run.import.status !== 'ready'; index += 1) run = directoryValue(await processMarketingContactImportPreview(directoryWorkerCtx(), { importId: started.import.id, workerId: 'preview-worker', maxRows: 200 }, fixture.deps));
    expect(run.import.status).toBe('ready');
    const completed = directoryValue(await validateMarketingContactImport(directoryCtx(), { importId: started.import.id }, fixture.deps));
    expect(completed.counts).toMatchObject({ validRows: 500, duplicateRows: 1, rejectedRows: 0 });
    expect(completed.preview[0]?.normalizedPayload).toMatchObject({ email: 'large-0@example.test', name: 'Updated' });
  });

  it('returns stored validation for same-key upload retry after a large preview is ready', async () => {
    const csv = ['email', ...Array.from({ length: 501 }, (_, index) => `ready-retry-${index}@example.test`)].join('\n');
    const metadata = { datasetVersion: 'together-marketing-contacts/v1', kind: 'contacts', fileName: 'ready-retry.csv', idempotencyKey: 'ready-large-preview-retry' };
    const started = directoryValue(await uploadMarketingContactImport(directoryCtx(), { csv, metadata }, fixture.deps));
    expect(started).toMatchObject({ import: { status: 'preview_queued', rowCount: 501 } });
    const ready = await finishQueuedPreview(started.import.id);
    const retried = directoryValue(await uploadMarketingContactImport(directoryCtx(), { csv, metadata }, fixture.deps));
    expect('progress' in retried).toBe(false);
    expect(retried).toMatchObject({ import: { id: started.import.id, status: 'ready' }, validationHash: ready.validationHash, counts: { validRows: 501, rejectedRows: 0 } });
  });

  it('revalidates checking rows without merging them into themselves', async () => {
    const csv = ['email', ...Array.from({ length: 501 }, (_, index) => `recovered-${index}@example.test`)].join('\n');
    const started = directoryValue(await uploadMarketingContactImport(directoryCtx(), { csv, metadata: { datasetVersion: 'together-marketing-contacts/v1', kind: 'contacts', fileName: 'recovered.csv', idempotencyKey: 'recovered-preview' } }, fixture.deps));
    directoryValue(await processMarketingContactImportPreview(directoryWorkerCtx(), { importId: started.import.id, workerId: 'preview-worker', maxRows: 600 }, fixture.deps));
    const checking = await fixture.deps.imports.rows('directory-a', started.import.id);
    expect(checking).toHaveLength(501);
    expect(checking.every((row) => row.status === 'checking')).toBe(true);
    const batch = await fixture.deps.imports.findById('directory-a', started.import.id);
    if (batch === null) throw new Error('Expected import');
    await fixture.deps.imports.save('directory-a', { ...batch, status: 'draft', lockedBy: null, lockedUntil: null });
    const preview = directoryValue(await validateMarketingContactImport(directoryCtx(), { importId: started.import.id }, fixture.deps));
    const validated = await fixture.deps.imports.rows('directory-a', started.import.id);
    expect(preview.counts).toMatchObject({ validRows: 501, duplicateRows: 0, rejectedRows: 0 });
    expect(validated.map((row) => ({ rowNumber: row.rowNumber, normalizedPayload: row.normalizedPayload }))).toEqual(checking.map((row) => ({ rowNumber: row.rowNumber, normalizedPayload: row.normalizedPayload })));
    expect(validated.every((row) => row.status === 'valid' && row.duplicateOf === null)).toBe(true);
  });

  it('rejects commit when validation has no valid rows', async () => {
    const staged = await stage('zero-valid-rows', [{ email: 'not-an-address' }], null);
    expect(staged.preview).toMatchObject({ canCommit: false, canCommitWithSkippedRows: false, counts: { validRows: 0, rejectedRows: 1 } });
    expect(await commitMarketingContactImport(directoryCtx(), { ...attest(staged.batch.id, staged.preview.validationHash), invalidRows: 'skip_invalid' }, { ...fixture.deps, actor: { kind: 'user', userId: 'owner' } })).toMatchObject({ ok: false, error: { code: 'validation', message: 'Import has no valid rows' } });
  });

  it('marks preview issues limited only after truncation', async () => {
    const invalidRows = Array.from({ length: 101 }, (_, index) => ({ email: `invalid-${index}` }));
    const exact = await stage('exact-preview-issue-limit', invalidRows.slice(0, 100), null);
    const truncated = await stage('truncated-preview-issues', invalidRows, null);
    expect(exact.preview.previewIssuesLimited).toBe(false);
    expect(exact.preview.errors).toHaveLength(100);
    expect(truncated.preview.previewIssuesLimited).toBe(true);
    expect(truncated.preview.errors).toHaveLength(100);
  });

  it('rejects erased addresses in large suppression previews', async () => {
    await eraseAddress('large-erased-suppression@example.test');
    const small = directoryValue(await uploadMarketingContactImport(directoryCtx(), {
      csv: 'email\nlarge-erased-suppression@example.test\n',
      metadata: { datasetVersion: 'together-marketing-contacts/v1', kind: 'suppressions', fileName: 'small-erased-suppression.csv', defaults: { reason: 'manual', at: '2025-02-03T10:00:00Z' }, idempotencyKey: 'small-erased-suppression' },
    }, fixture.deps));
    if ('progress' in small) throw new Error('Expected synchronous preview');
    expect(small).toMatchObject({ canCommit: false, counts: { rejectedRows: 1 }, errors: [{ rowNumber: 1, message: 'Address was erased' }] });
    const csv = ['email', ...Array.from({ length: 501 }, (_, index) => index === 500 ? 'large-erased-suppression@example.test' : `large-suppression-${index}@example.test`)].join('\n');
    const started = directoryValue(await uploadMarketingContactImport(directoryCtx(), {
      csv,
      metadata: { datasetVersion: 'together-marketing-contacts/v1', kind: 'suppressions', fileName: 'large-erased-suppression.csv', defaults: { reason: 'manual', at: '2025-02-03T10:00:00Z' }, idempotencyKey: 'large-erased-suppression' },
    }, fixture.deps));
    expect(started).toMatchObject({ import: { status: 'preview_queued', rowCount: 501 } });
    const large = await finishQueuedPreview(started.import.id);
    expect(large).toMatchObject({ canCommit: false, counts: { validRows: 500, rejectedRows: 1 }, errors: [{ rowNumber: 501, message: 'Address was erased' }] });
    expect(await fixture.deps.imports.rowsRange('directory-a', started.import.id, 501, 501)).toMatchObject([{ status: 'invalid', errors: ['Address was erased'] }]);
    expect(await fixture.deps.suppressions.findActive('directory-a', fixture.deps.hmac.compute('directory-a', 'large-erased-suppression@example.test'))).toBeNull();
  });

  it.each(['contacts', 'suppressions'] as const)('keeps sync and async preview row verdicts identical for %s CSVs', async (kind) => {
    const erasedEmail = `parity-erased-${kind}@example.test`;
    await eraseAddress(erasedEmail);
    const defaults = kind === 'suppressions' ? { reason: 'manual' as const, at: '2025-02-03T10:00:00Z' } : undefined;
    const csv = kind === 'contacts'
      ? ['email,name', 'parity-duplicate@example.test,First', 'parity-duplicate@example.test,Second', 'bad-address,Bad', `${erasedEmail},Erased`, ...Array.from({ length: 497 }, (_, index) => `parity-contact-${index}@example.test,Contact ${index}`)].join('\n')
      : ['email', 'parity-suppression-0@example.test', 'bad-address', erasedEmail, ...Array.from({ length: 498 }, (_, index) => `parity-suppression-${index + 1}@example.test`)].join('\n');
    const rows = mappedRowsFromCsv(csv, kind, defaults);
    const sync = await stage(`sync-parity-${kind}`, rows, null, kind, defaults);
    const asyncStarted = directoryValue(await uploadMarketingContactImport(directoryCtx(), {
      csv,
      metadata: { datasetVersion: 'together-marketing-contacts/v1', kind, fileName: `${kind}-parity.csv`, defaults, idempotencyKey: `async-parity-${kind}` },
    }, fixture.deps));
    expect(asyncStarted).toMatchObject({ import: { status: 'preview_queued', rowCount: 501 } });
    await finishQueuedPreview(asyncStarted.import.id);
    const syncRows = await fixture.deps.imports.rows('directory-a', sync.batch.id);
    const asyncRows = await fixture.deps.imports.rows('directory-a', asyncStarted.import.id);
    expect(rowVerdicts(asyncRows)).toEqual(rowVerdicts(syncRows));
  });

  it('stages uploaded chunks with one bulk insert instead of per-row writes', async () => {
    const csv = ['email', ...Array.from({ length: 501 }, (_, index) => `bulk-${index}@example.test`)].join('\n');
    let chunks = 0;
    const bulk = { ...fixture.deps, transaction: {
      run: <T>(tenantId: string, operation: Parameters<typeof fixture.deps.transaction.run<T>>[1], options?: Parameters<typeof fixture.deps.transaction.run<T>>[2]) => fixture.deps.transaction.run(tenantId, async (repos) => {
        const stageRows = repos.imports.stageRows;
        repos.imports.stageRows = async (scope, rows) => { chunks += 1; await stageRows(scope, rows); };
        repos.imports.saveRow = async () => { throw new Error('Upload must not write rows one by one'); };
        repos.imports.rows = async () => { throw new Error('Upload must not load the entire batch'); };
        return operation(repos);
      }, options),
    } };
    const started = directoryValue(await uploadMarketingContactImport(directoryCtx(), { csv, metadata: { datasetVersion: 'together-marketing-contacts/v1', kind: 'contacts', fileName: 'bulk.csv', idempotencyKey: 'bulk-upload' } }, bulk));
    expect(started).toMatchObject({ import: { status: 'preview_queued', rowCount: 501 } });
    expect(chunks).toBe(3);
    expect(await fixture.deps.imports.rowsRange('directory-a', started.import.id, 500, 501)).toMatchObject([{ rowNumber: 500 }, { rowNumber: 501 }]);
  });

  it('scopes range, progress and bulk staging to the requested tenant', async () => {
    const staged = await stage('repository-tenant-isolation', [{ email: 'tenant-a-row@example.test' }], null);
    const tenantARows = await fixture.deps.imports.rowsRange('directory-a', staged.batch.id, 1, 1);
    expect(await fixture.deps.imports.rowsRange('directory-b', staged.batch.id, 1, 1)).toEqual([]);
    expect(await fixture.deps.imports.previewProgress('directory-b', staged.batch.id)).toEqual({ normalizedRows: 0, checkedRows: 0 });
    const tenantARow = tenantARows[0];
    if (tenantARow === undefined) throw new Error('Expected staged row');
    await expect(fixture.deps.imports.stageRows('directory-b', [{ ...tenantARow, stagedPayload: { email: 'tenant-b-row@example.test' }, normalizedPayload: null, normalizedEmailHmac: null, rowHash: 'tenant-b-row', status: 'staged' }])).rejects.toThrow();
    expect(await fixture.deps.imports.rowsRange('directory-a', staged.batch.id, 1, 1)).toEqual(tenantARows);
    expect(await fixture.deps.imports.rowsRange('directory-b', staged.batch.id, 1, 1)).toEqual([]);
  });

  it('parks a failing preview as an editable draft instead of re-running it every tick', async () => {
    const csv = ['email', ...Array.from({ length: 501 }, (_, index) => `parked-${index}@example.test`)].join('\n');
    const started = directoryValue(await uploadMarketingContactImport(directoryCtx(), { csv, metadata: { datasetVersion: 'together-marketing-contacts/v1', kind: 'contacts', fileName: 'parked.csv', consentDefinitionId: 'newsletter', idempotencyKey: 'parked-preview' } }, fixture.deps));
    directoryValue(await processMarketingContactImportPreview(directoryWorkerCtx(), { importId: started.import.id, workerId: 'preview-worker', maxRows: 600 }, fixture.deps));
    const definition = await fixture.deps.definitions.findById('directory-a', 'newsletter');
    if (definition === null) throw new Error('Expected definition');
    await fixture.deps.definitions.update('directory-a', { ...definition, status: 'archived' });
    expect(await processMarketingContactImportPreview(directoryWorkerCtx(), { importId: started.import.id, workerId: 'preview-worker', maxRows: 600 }, fixture.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    await fixture.deps.definitions.update('directory-a', definition);
    expect(await fixture.deps.imports.findById('directory-a', started.import.id)).toMatchObject({ status: 'draft', lockedBy: null, lastError: 'Select an active optional marketing consent definition' });
    expect(await fixture.deps.imports.runnable('directory-a', '2026-09-08T10:05:00.000Z')).not.toContain(started.import.id);
  });

  it('restores original CSV headers including ignored columns after remapping', async () => {
    const uploaded = directoryValue(await uploadMarketingContactImport(directoryCtx(), { csv: 'email,name,extra\nheaders@example.test,Example,Ignored', metadata: { datasetVersion: 'together-marketing-contacts/v1', kind: 'contacts', fileName: 'headers.csv', idempotencyKey: 'headers' } }, fixture.deps));
    if ('progress' in uploaded) throw new Error('Expected synchronous preview');
    expect(uploaded.headers).toEqual(['email', 'name', 'extra']);
    const remapped = directoryValue(await previewMarketingContactImport(directoryCtx(), { importId: uploaded.import.id, mapping: { email: 'email' } }, fixture.deps));
    expect(remapped.import.mapping).toEqual({ email: 'email' });
    const resumed = directoryValue(await validateMarketingContactImport(directoryCtx(), { importId: uploaded.import.id }, fixture.deps));
    expect(resumed.headers).toEqual(['email', 'name', 'extra']);
    expect(resumed.canCommitWithSkippedRows).toBe(true);
  });
  it('stages without side effects, merges duplicates, resumes receipts and reuses consent', async () => {
    const rows = [{ email: ' Anna@Example.Test ', firstName: 'Anna', lastName: 'Example', tags: ['news'], lists: ['news'], consentAt: '2024-05-06T14:00:00+02:00' }, { email: 'anna@example.test', name: 'Anna Updated', tags: ['launch'], lists: ['launch'] }];
    const staged = await stage('first', rows);
    expect(staged.preview.counts).toMatchObject({ validRows: 1, duplicateRows: 1 });
    expect(await fixture.deps.contacts.findByEmail('directory-a', 'anna@example.test')).toBeNull();
    expect(directoryValue(await createMarketingContactImport(directoryCtx(), staged.metadata, fixture.deps)).import.id).toBe(staged.batch.id);
    expect(await createMarketingContactImport(directoryCtx(), { ...staged.metadata, rowCount: 3 }, fixture.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await appendMarketingContactImportRows(directoryCtx(), { importId: staged.batch.id, offset: 0, rows: [{ email: 'changed@example.test' }] }, fixture.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    await commit(staged.batch.id, staged.preview.validationHash);
    expect((await processBatch(staged.batch.id, 1)).processed).toBe(1);
    const done = await processBatch(staged.batch.id);
    expect(done.import.status).toBe('completed');
    expect(done.import.resultCounts).toMatchObject({ created: 1, duplicateRows: 1, membershipsAdded: 2, listsCreated: 2, consentsRecorded: 1 });
    expect(done.import.attestedBy).toEqual({ kind: 'api_key', apiKeyId: 'actual-marketing-key' });
    expect((await fixture.deps.contacts.findByEmail('directory-a', 'anna@example.test'))).toMatchObject({ firstName: 'Anna', lastName: 'Example', displayName: 'Anna Updated', tags: ['news', 'launch'], memberId: null });
    expect(await fixture.db.select().from(members)).toHaveLength(0);
    expect(await fixture.db.select().from(user)).toHaveLength(0);
    expect((await fixture.deps.consents.listByEmail('directory-a', 'anna@example.test', 'newsletter'))[0]?.evidence).toMatchObject({ originalCollectedAt: '2024-05-06T12:00:00.000Z', collectedAtBasis: 'source_timestamp' });
    const replay = await stage('different-batch', rows);
    await commit(replay.batch.id, replay.preview.validationHash);
    expect((await processBatch(replay.batch.id)).import.resultCounts).toMatchObject({ unchanged: 1, duplicateRows: 1, consentsRecorded: 0, consentsPreserved: 1, membershipsAdded: 0 });
    expect((await processBatch(staged.batch.id)).processed).toBe(0);
    expect(await fixture.deps.imports.findById('directory-b', staged.batch.id)).toBeNull();
  });
  it('preserves suppression timestamps, escalation and withdrawals', async () => {
    for (const reason of ['bounce', 'complaint'] as const) {
      const staged = await stage(reason, [{ email: 'blocked@example.test', reason, at: '2025-02-03T10:00:00Z' }], null, 'suppressions');
      await commit(staged.batch.id, staged.preview.validationHash);
      await processBatch(staged.batch.id);
    }
    const blocked = await fixture.deps.suppressions.findActive('directory-a', fixture.deps.hmac.compute('directory-a', 'blocked@example.test'));
    expect(blocked).toMatchObject({ reason: 'complaint', createdAt: '2025-02-03T10:00:00.000Z' });
    const consent = (await fixture.deps.consents.listByEmail('directory-a', 'anna@example.test', 'newsletter'))[0];
    if (consent === undefined) throw new Error('Expected previous consent');
    await fixture.deps.consents.record('directory-a', { ...consent, id: crypto.randomUUID(), status: 'withdrawn', previousId: consent.id, occurredAt: '2026-09-08T10:00:01.000Z' });
    const staged = await stage('blocked-consent', [{ email: 'blocked@example.test' }, { email: 'anna@example.test' }]);
    await commit(staged.batch.id, staged.preview.validationHash);
    const done = await processBatch(staged.batch.id);
    expect(done.import.resultCounts).toMatchObject({ consentBlockedBySuppression: 1, consentBlockedByWithdrawal: 1, consentsRecorded: 0 });
  });
  it('requires current validation, attestation and consistent historical evidence', async () => {
    const staged = await stage('conflicting-evidence', [{ email: 'conflict@example.test', consentSource: 'form-one' }, { email: 'conflict@example.test', consentSource: 'form-two' }]);
    expect(staged.preview.canCommit).toBe(false);
    expect(staged.preview.canCommitWithSkippedRows).toBe(false);
    expect(await commitMarketingContactImport(directoryCtx(), { ...attest(staged.batch.id, staged.preview.validationHash), invalidRows: 'skip_invalid' }, { ...fixture.deps, actor: { kind: 'user', userId: 'owner' } })).toMatchObject({ ok: false, error: { code: 'validation' } });
    const valid = await stage('definition-change', [{ email: 'new@example.test' }]);
    expect(await commitMarketingContactImport(directoryCtx(), attest(valid.batch.id, 'stale'), { ...fixture.deps, actor: { kind: 'user', userId: 'owner' } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const definition = await fixture.deps.definitions.findById('directory-a', 'newsletter');
    if (definition === null) throw new Error('Expected definition');
    await fixture.deps.definitions.update('directory-a', { ...definition, updatedAt: '2026-09-08T10:00:01.000Z' });
    expect(await commitMarketingContactImport(directoryCtx(), attest(valid.batch.id, valid.preview.validationHash), { ...fixture.deps, actor: { kind: 'user', userId: 'owner' } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    await fixture.deps.definitions.update('directory-a', { ...definition, doubleOptIn: true });
    expect(await createMarketingContactImport(directoryCtx(), { ...valid.metadata, idempotencyKey: 'doi' }, fixture.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    await fixture.deps.definitions.update('directory-a', definition);
  });
  it('preserves every suppression signal for repeated addresses within a batch', async () => {
    const staged = await stage('suppression-signals', [
      { email: 'complaint-first@example.test', reason: 'complaint', at: '2025-02-03T10:00:00Z' },
      { email: 'complaint-first@example.test', reason: 'bounce', at: '2025-02-04T10:00:00Z' },
      { email: 'complaint-last@example.test', reason: 'bounce', at: '2025-02-03T10:00:00Z' },
      { email: 'complaint-last@example.test', reason: 'complaint', at: '2025-02-04T10:00:00Z' },
      { email: 'complaint-last@example.test', reason: 'manual', at: '2025-02-05T10:00:00Z' },
    ], null, 'suppressions');
    expect(staged.preview.counts).toMatchObject({ validRows: 5, duplicateRows: 0 });
    await commit(staged.batch.id, staged.preview.validationHash);
    expect((await processBatch(staged.batch.id)).import.status).toBe('completed');
    for (const email of ['complaint-first@example.test', 'complaint-last@example.test']) {
      expect(await fixture.deps.suppressions.findActive('directory-a', fixture.deps.hmac.compute('directory-a', email))).toMatchObject({ reason: 'complaint' });
    }
    expect((await fixture.deps.imports.rows('directory-a', staged.batch.id)).every((row) => row.processedAt !== null && row.suppressionId !== null)).toBe(true);
  });
  it('retains explicit legacy suppression defaults and rejects future dates', async () => {
    const result = directoryValue(await uploadMarketingContactImport(directoryCtx(), { csv: 'email\nlegacy@example.test\n', metadata: { datasetVersion: 'together-marketing-contacts/v1', kind: 'suppressions', fileName: 'legacy.csv', defaults: { reason: 'manual', at: '2025-02-03T10:00:00Z' }, idempotencyKey: 'legacy' } }, fixture.deps));
    expect(result.import.defaults).toEqual({ reason: 'manual', at: '2025-02-03T10:00:00.000Z' });
    const invalid = await stage('future', [{ email: 'future@example.test', consentAt: '2099-01-01T00:00:00Z' }]);
    expect(invalid.preview.canCommit).toBe(false);
  });
  it('rolls back row effects on receipt failure and resumes after lease expiry', async () => {
    const staged = await stage('receipt-failure', [{ email: 'atomic@example.test', lists: ['atomic-list'] }]);
    await commit(staged.batch.id, staged.preview.validationHash);
    const failing = { ...fixture.deps, transaction: {
      run: <T>(tenantId: string, operation: Parameters<typeof fixture.deps.transaction.run<T>>[1], options?: Parameters<typeof fixture.deps.transaction.run<T>>[2]) => fixture.deps.transaction.run(tenantId, async (repos) => {
        repos.imports.saveRow = async () => { throw new Error('Injected receipt failure'); };
        return operation(repos);
      }, options),
    } };
    await expect(processMarketingContactImport(directoryWorkerCtx(), { importId: staged.batch.id, workerId: 'interrupted', maxRows: 1, deadlineAt: '2026-09-08T10:01:00.000Z' }, failing)).rejects.toThrow('Injected receipt failure');
    expect(await fixture.deps.contacts.findByEmail('directory-a', 'atomic@example.test')).toBeNull();
    expect(await fixture.deps.lists.findByKey('directory-a', 'atomic-list')).toBeNull();
    expect(await fixture.deps.consents.listByEmail('directory-a', 'atomic@example.test')).toHaveLength(0);
    fixture.setNow('2026-09-08T10:00:31.000Z');
    expect((await processBatch(staged.batch.id)).import.resultCounts).toMatchObject({ created: 1, consentsRecorded: 1 });
    fixture.setNow(DIRECTORY_NOW);
  });
  it('skips explicitly rejected rows while preserving the row-count equation', async () => {
    const staged = await stage('skip-invalid', [{ email: 'bad-address' }, { email: 'valid-skip@example.test' }], null);
    expect(staged.preview.canCommitWithSkippedRows).toBe(true);
    directoryValue(await commitMarketingContactImport(directoryCtx(), { ...attest(staged.batch.id, staged.preview.validationHash), invalidRows: 'skip_invalid' }, { ...fixture.deps, actor: { kind: 'user', userId: 'owner' } }));
    const done = await processBatch(staged.batch.id);
    expect(done.import.status).toBe('completed_with_errors');
    expect(done.import.resultCounts).toMatchObject({ created: 1, rejectedRows: 1 });
  });
  it('processes bounded receipts and keeps incremental counts through interruption and replay', async () => {
    const staged = await stage('bounded-worker', Array.from({ length: 24 }, (_, index) => ({ email: `bounded-${index}@example.test`, lists: ['bounded-list'] })), null);
    await commit(staged.batch.id, staged.preview.validationHash);
    const fetched: number[] = [];
    const bounded = { ...fixture.deps, transaction: {
      run: <T>(tenantId: string, operation: Parameters<typeof fixture.deps.transaction.run<T>>[1], options?: Parameters<typeof fixture.deps.transaction.run<T>>[2]) => fixture.deps.transaction.run(tenantId, async (repos) => {
        const nextRow = repos.imports.nextRow;
        repos.imports.rows = async () => { throw new Error('Worker must not load the entire batch'); };
        repos.imports.nextRow = async (scope, importId) => {
          const row = await nextRow(scope, importId);
          if (row !== null) fetched.push(row.rowNumber);
          return row;
        };
        return operation(repos);
      }, options),
    } };
    const run = async (maxRows: number) => directoryValue(await processMarketingContactImport(directoryWorkerCtx(), { importId: staged.batch.id, workerId: 'bounded', maxRows, deadlineAt: '2026-09-08T10:01:00.000Z' }, bounded));
    expect((await run(7)).import.resultCounts).toMatchObject({ created: 7, membershipsAdded: 7, listsCreated: 1 });
    const done = await run(30);
    expect(done.import).toMatchObject({ status: 'completed', resultCounts: { created: 24, membershipsAdded: 24, listsCreated: 1 } });
    expect(fetched).toEqual(Array.from({ length: 24 }, (_, index) => index + 1));
    expect(await run(30)).toMatchObject({ processed: 0, import: { resultCounts: done.import.resultCounts } });
    const receipts = await fixture.deps.imports.rows('directory-a', staged.batch.id);
    for (const key of marketingImportCountsSchema.keyof().options) {
      expect(receipts.reduce((sum, row) => sum + row.counts[key], 0)).toBe(done.import.resultCounts[key]);
    }
  });
  it('pages receipts and checks list authorization on retry without loading every payload', async () => {
    const staged = await stage('bounded-requests', [{ email: 'page-one@example.test' }, { email: 'page-two@example.test', lists: ['paged-list'] }, { email: 'page-three@example.test' }], null);
    const noFullRead = async (): Promise<never> => { throw new Error('Request must not load the entire batch'); };
    const bounded = { ...fixture.deps, imports: { ...fixture.deps.imports, rows: noFullRead }, transaction: {
      run: <T>(tenantId: string, operation: Parameters<typeof fixture.deps.transaction.run<T>>[1], options?: Parameters<typeof fixture.deps.transaction.run<T>>[2]) => fixture.deps.transaction.run(tenantId, async (repos) => {
        repos.imports.rows = noFullRead;
        return operation(repos);
      }, options),
    } };
    expect(directoryValue(await getMarketingContactImportRows(directoryCtx(), { importId: staged.batch.id, offset: 0, limit: 2 }, bounded))).toMatchObject({ rows: [{ rowNumber: 1 }, { rowNumber: 2 }], nextOffset: 2 });
    expect(directoryValue(await getMarketingContactImportRows(directoryCtx(), { importId: staged.batch.id, offset: 2, limit: 2 }, bounded))).toMatchObject({ rows: [{ rowNumber: 3 }], nextOffset: null });
    expect(directoryValue(await getMarketingContactImportRows(directoryCtx(), { importId: staged.batch.id, offset: 3, limit: 2 }, bounded))).toEqual({ rows: [], nextOffset: null });
    expect(await fixture.deps.imports.nextRow('directory-b', staged.batch.id)).toBeNull();
    expect(await fixture.deps.imports.rowsPage('directory-b', staged.batch.id, 0, 2)).toEqual([]);
    expect(await fixture.deps.imports.hasLists('directory-b', staged.batch.id)).toBe(false);
    await commit(staged.batch.id, staged.preview.validationHash);
    const batch = await fixture.deps.imports.findById('directory-a', staged.batch.id);
    if (batch === null) throw new Error('Expected import');
    await fixture.deps.imports.save('directory-a', { ...batch, status: 'failed' });
    expect(await retryMarketingContactImport({ ...directoryCtx(), capabilities: ['marketing:import:write', 'marketing:contact:write'] }, { importId: staged.batch.id }, bounded)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(directoryValue(await retryMarketingContactImport(directoryCtx(), { importId: staged.batch.id }, bounded)).import.status).toBe('queued');
  });
  it('expires uncommitted staging and retains durable receipts after payload purge', async () => {
    fixture.setNow('2026-10-10T10:00:00.000Z');
    expect(await fixture.deps.imports.purgeStaging('directory-a', fixture.deps.clock.nowIso())).toBeGreaterThan(0);
    const batch = await fixture.deps.imports.findByKey('directory-a', 'first');
    expect(batch?.attestedAt).toBe(DIRECTORY_NOW);
    const rows = await fixture.deps.imports.rows('directory-a', batch?.id ?? '');
    expect(rows[0]).toMatchObject({ stagedPayload: null, normalizedPayload: null, outcome: 'created' });
    expect(rows[0]?.normalizedEmailHmac).toBeTruthy();
  });
});

describe('member erasure and transactional recipient suppression', () => {
  it.each(['manual', 'unsubscribe_global', 'hard_bounce'] as const)('does not reopen transactional mail after staff lift an erasure suppression that replaced %s', async (reason) => {
    const email = `erasure-${reason}@example.test`;
    const memberId = await seedMember(email);
    const priorId = await seedSuppression(email, reason);

    expect(await eraseMember(memberId)).toMatchObject({ alreadyDeleted: false });
    const active = await activeSuppression(email);
    expect(active).toMatchObject({ reason: 'erasure', sourceRef: memberId, email: null, meta: null, liftedAt: null });
    if (active === null) throw new Error('Expected active suppression');
    expect(active.id).not.toBe(priorId);
    expect(await fixture.deps.suppressions.findById(tenantId, priorId)).toMatchObject({ reason, email: null, meta: null, liftedAt: DIRECTORY_NOW, liftedBy: null });
    expect(await lift(priorId)).toMatchObject({ ok: false });
    expect(await sendReceipt(email)).toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: 'erasure' } } });

    expect(await lift(active.id)).toMatchObject({ ok: true, value: { liftedBy: 'directory-owner' } });
    expect(await activeSuppression(email)).toBeNull();
    expect(await sendReceipt(email)).toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: 'erasure' } } });
  });

  it('accepts a transactional receipt for a live address without lifting its erasure suppression', async () => {
    const email = 'erasure-returned@example.test';
    const memberId = await seedMember(email);
    expect(await eraseMember(memberId)).toMatchObject({ alreadyDeleted: false });
    expect(await sendReceipt(email)).toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: 'erasure' } } });

    const rejoinedId = await seedMember(email);
    expect(rejoinedId).not.toBe(memberId);
    const accepted = directoryValue(await sendReceipt(email));
    expect(await fixture.db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, accepted.messageId) }))
      .toMatchObject({ tenantId, to: email, status: 'queued', tenantTransportRequired: true });
    expect(await activeSuppression(email)).toMatchObject({ reason: 'erasure', sourceRef: memberId, liftedAt: null });
  });

  it('keeps an erasure suppression for a linked contact address', async () => {
    const email = 'erasure-current@example.test';
    const alias = 'erasure-linked@example.test';
    const memberId = await seedMember(email);
    await fixture.db.insert(marketingContacts).values({ id: crypto.randomUUID(), tenantId, email: alias, emailHmac: fixture.deps.hmac.compute(tenantId, alias), memberId, createdAt: DIRECTORY_NOW, updatedAt: DIRECTORY_NOW });
    await seedSuppression(alias, 'manual');

    expect(await eraseMember(memberId)).toMatchObject({ alreadyDeleted: false });
    expect(await activeSuppression(alias)).toMatchObject({ reason: 'erasure', email: null });
    expect(await sendReceipt(alias)).toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: 'erasure' } } });
  });

  it('replaces an erasure suppression with a redacted permanent complaint from an import', async () => {
    fixture.setNow(DIRECTORY_NOW);
    const email = 'complaint-after-erasure@example.test';
    const memberId = await seedMember(email);
    directoryValue(await upsertMarketingContact(directoryCtx(), { email }, fixture.deps));
    expect(await eraseMember(memberId)).toMatchObject({ alreadyDeleted: false });
    const prior = await activeSuppression(email);
    expect(prior).toMatchObject({ reason: 'erasure' });
    const preview = directoryValue(await uploadMarketingContactImport(directoryCtx(), {
      csv: `email,reason,at\n${email},complaint,${DIRECTORY_NOW}\n`,
      metadata: { datasetVersion: 'together-marketing-contacts/v1', kind: 'suppressions', fileName: 'complaint.csv', idempotencyKey: 'erasure-complaint-order' },
    }, fixture.deps));
    if ('progress' in preview) throw new Error('Expected synchronous preview');
    expect(preview).toMatchObject({ canCommit: true });
    await commit(preview.import.id, preview.validationHash);
    expect(await processBatch(preview.import.id)).toMatchObject({ import: { status: 'completed' } });
    const active = await activeSuppression(email);
    expect(active).toMatchObject({ reason: 'complaint', email: null, meta: null, liftedAt: null });
    expect(active?.id).not.toBe(prior?.id);
    expect(await fixture.deps.suppressions.findById(tenantId, prior?.id ?? '')).toMatchObject({ reason: 'erasure', liftedAt: expect.any(String), liftedBy: null });
    expect(await fixture.deps.imports.readCsv(tenantId, preview.import.id)).toBeNull();
    expect(await fixture.deps.imports.rows(tenantId, preview.import.id)).toMatchObject([{ stagedPayload: null, normalizedPayload: null }]);
    expect(await lift(active?.id ?? '')).toMatchObject({ ok: false });
    expect(await sendReceipt(email)).toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: 'complaint' } } });
  });

  it('keeps a complaint permanent after member erasure', async () => {
    const email = 'erasure-complaint@example.test';
    const memberId = await seedMember(email);
    const complaintId = await seedSuppression(email, 'complaint');

    expect(await eraseMember(memberId)).toMatchObject({ alreadyDeleted: false });
    expect(await activeSuppression(email)).toMatchObject({ id: complaintId, reason: 'complaint', email: null, meta: null, liftedAt: null });
    expect((await fixture.deps.suppressions.list(tenantId, { emailHmac: fixture.deps.hmac.compute(tenantId, email), limit: 10 })).suppressions)
      .toContainEqual(expect.objectContaining({ reason: 'erasure', createdAt: DIRECTORY_NOW, liftedAt: DIRECTORY_NOW, email: null, meta: null }));
    expect(await lift(complaintId)).toMatchObject({ ok: false });
    expect(await sendReceipt(email)).toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: 'complaint' } } });
  });
});

describe('suppression import and transactional enqueue ordering', () => {
  beforeEach(() => { fixture.setNow(DIRECTORY_NOW); });

  it.each([['complaint', 'complaint'], ['bounce', 'hard_bounce']] as const)('refuses enqueue if an imported %s commits after the pre-check', async (reason, storedReason) => {
    const email = `ordering-${reason}@example.test`;
    const { batch, preview } = await stage(`ordering-${reason}`, [{ email, reason, at: DIRECTORY_NOW }], null, 'suppressions');
    await commit(batch.id, preview.validationHash);
    const sender = createDb('node-postgres', fixture.url, { max: 1 });
    const suppressions = createSuppressionRepository(sender);
    const messageId = crypto.randomUUID();
    try {
      const sent = await sendReceipt(email, {
        outbox: createEmailOutboxRepository(sender), ids: { nextId: () => messageId },
        suppressions: { ...suppressions, findActive: async (tenantId, key) => {
          const before = await suppressions.findActive(tenantId, key);
          expect(before).toBeNull();
          expect(await processBatch(batch.id)).toMatchObject({ import: { status: 'completed' } });
          expect(await activeSuppression(email)).toMatchObject({ reason: storedReason });
          return before;
        } },
      });
      expect(sent).toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: storedReason } } });
      expect(await sender.select().from(emailOutbox).where(and(eq(emailOutbox.tenantId, tenantId), eq(emailOutbox.id, messageId)))).toEqual([]);
      expect(await sender.select({ type: emailEvents.type, meta: emailEvents.meta }).from(emailEvents).where(and(eq(emailEvents.tenantId, tenantId), eq(emailEvents.refId, messageId))))
        .toEqual([{ type: 'skipped', meta: { reason: `suppressed:${storedReason}` } }]);
    } finally {
      await closeDb(sender);
    }
  });

  it('allows another address to enqueue while a large direct validation is checking a chunk', async () => {
    const rowCount = MARKETING_IMPORT_LIMITS.previewChunkRows + 1;
    const { batch } = await stageDraft('concurrent-validation', Array.from({ length: rowCount }, (_, index) => ({ email: `validation-${index}@example.test` })), null);
    let reachedCheck: () => void = () => undefined;
    const checking = new Promise<void>((resolve) => { reachedCheck = resolve; });
    let resumeCheck: () => void = () => undefined;
    const resume = new Promise<void>((resolve) => { resumeCheck = resolve; });
    const lookupsPerTransaction: number[] = [];
    const validating = { ...fixture.deps, transaction: {
      run: <T>(scope: string, operation: Parameters<typeof fixture.deps.transaction.run<T>>[1], options?: Parameters<typeof fixture.deps.transaction.run<T>>[2]) => fixture.deps.transaction.run(scope, async (repos) => {
        const findByEmail = repos.contacts.findByEmail;
        let lookups = 0;
        repos.contacts.findByEmail = async (tenantId, email) => {
          lookups += 1;
          if (email === 'validation-0@example.test') {
            reachedCheck();
            await resume;
          }
          return findByEmail(tenantId, email);
        };
        const result = await operation(repos);
        if (lookups > 0) lookupsPerTransaction.push(lookups);
        return result;
      }, options),
    } };
    const validation = validateMarketingContactImport(directoryCtx(), { importId: batch.id }, validating);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let enqueue: ReturnType<typeof sendReceipt> | undefined;
    try {
      await Promise.race([checking, validation.then(() => { throw new Error('Validation finished before the check barrier'); })]);
      enqueue = sendReceipt('unrelated-validation-receipt@example.test');
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(new Error('Transactional enqueue waited for validation')); }, 1500);
      });
      expect(await Promise.race([enqueue, timeout])).toMatchObject({ ok: true });
    } finally {
      clearTimeout(timer);
      resumeCheck();
      await Promise.allSettled([validation, enqueue]);
    }
    expect(await validation).toMatchObject({ ok: true, value: { counts: { validRows: rowCount } } });
    expect(lookupsPerTransaction).toEqual([MARKETING_IMPORT_LIMITS.previewChunkRows, 1]);
  });

  it('lets erasure finish while an import waits for the tenant lock', async () => {
    const email = 'ordering-erasure@example.test';
    const memberId = await seedMember(email);
    const { batch, preview } = await stage('ordering-erasure', [{ email, reason: 'complaint', at: DIRECTORY_NOW }], null, 'suppressions');
    await commit(batch.id, preview.validationHash);

    let importing: ReturnType<typeof processBatch> | undefined;
    try {
      await fixture.db.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '2s'`);
        await lockEmailEventErasure(tx, tenantId);
        importing = processBatch(batch.id);
        let finished = false;
        void importing.then(() => { finished = true; }, () => { finished = true; });
        const blocked = () => tx.select({ pid: sql<number>`pid` }).from(sql`pg_locks`)
          .where(sql`locktype = 'advisory' and not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`).limit(1);
        const deadline = Date.now() + 2_000;
        while ((await blocked()).length === 0) {
          if (finished || Date.now() > deadline) throw new Error('Expected the import to wait for erasure');
          await new Promise<void>((resolve) => { setTimeout(resolve, 10); });
        }
        expect(await eraseMember(memberId, tx)).toMatchObject({ alreadyDeleted: false });
      });
      expect(await importing).toMatchObject({ import: { status: 'cancelled' }, processed: 0 });
      expect(await activeSuppression(email)).toMatchObject({ reason: 'erasure' });
    } finally {
      await importing?.catch(() => undefined);
    }
  });
});
