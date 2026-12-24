import { describe, expect, it } from 'vitest';

import { err, forbidden, ok, type Invoice, type KsefInvoiceData } from '#core/domain/index.js';

import { organizationSuspendedError } from '../authorize.js';
import type { DispatchKsefJobDeps } from './dispatch-ksef-job.js';
import { dispatchKsefJob } from './dispatch-ksef-job.js';

const now = '2026-07-27T10:00:00.000Z';

const succeededKsef = (invoiceId: string): KsefInvoiceData => ({
  environment: 'test',
  schemaSystemCode: 'FA (3)',
  schemaVersion: '1-0E',
  contextNip: '5555555555',
  sellerName: 'Together',
  sellerAddress: 'Prosta 1',
  p2: `FV/2026/${invoiceId}`,
  invoiceType: 'VAT',
  issueDate: '2026-07-27',
  xmlArtifactKey: `invoice/${invoiceId}/fa3.xml`,
  xmlByteSize: 1,
  xmlSha256: 'a'.repeat(64),
  state: 'succeeded',
  authConfigVersion: 1,
  sessionReference: 'session-1',
  invoiceReference: `reference-${invoiceId}`,
  ksefNumber: `ksef-${invoiceId}`,
  lastStatusCode: 200,
  lastStatusDescription: 'Sukces',
  lastStatusDetails: [],
  lastStatusExtensions: {},
  lastPolledAt: now,
  acquisitionAt: now,
  invoicingAt: now,
  permanentStorageAt: now,
  upoArtifactKey: `invoice/${invoiceId}/upo.xml`,
  upoSha256: 'b'.repeat(64),
  upoRetrievedAt: now,
  originalSessionReference: null,
  originalKsefNumber: null,
  lastTransportError: null,
  retryAt: null,
  attempt: 1,
  correlationChecks: 0,
  version: 1,
});

const succeededInvoice = (invoiceId: string): Invoice => ({
  id: invoiceId,
  tenantId: 'tenant-1',
  orderId: `order-${invoiceId}`,
  status: 'issued',
  provider: 'ksef',
  providerInvoiceId: `reference-${invoiceId}`,
  invoiceNumber: `FV/2026/${invoiceId}`,
  pdfUrl: null,
  error: null,
  issuedAt: now,
  createdAt: now,
  ksef: succeededKsef(invoiceId),
});

describe('dispatchKsefJob', () => {
  it.each(['succeeded', 'held'] as const)('drains %s jobs without submitting them', async (state) => {
    const due = ['invoice-1', 'invoice-2', 'invoice-3'];
    const completed: string[] = [];
    let claims = 0;
    const deps: DispatchKsefJobDeps = {
      jobs: {
        claimDue: async () => {
          claims += 1;
          const invoiceId = due.shift();
          return invoiceId === undefined
            ? null
            : {
                id: `job-${invoiceId}`,
                tenantId: 'tenant-1',
                invoiceId,
                status: 'running',
                attempts: 1,
                nextAttemptAt: now,
                lockedAt: now,
                lastError: null,
                createdAt: now,
              };
        },
        complete: async (_tenantId, jobId) => {
          completed.push(jobId);
          return true;
        },
        reschedule: async () => true,
      },
      invoices: {
        findById: async (_tenantId, invoiceId) => state === 'succeeded' ? succeededInvoice(invoiceId) : {
          ...succeededInvoice(invoiceId), status: 'requested', invoiceNumber: null,
          ksef: { ...succeededKsef(invoiceId), state: 'held', p2: null, issueDate: null,
            xmlArtifactKey: null, xmlByteSize: null, xmlSha256: null },
        },
        checkpointKsef: async () => null,
      },
      artifacts: {
        findByKey: async () => null,
        store: async () => true,
      },
      credentials: {
        resolve: async (_tenantId, mode = 'live') => ok({
          tenantId: 'tenant-1',
          credentialSlot: mode,
          token: 'token',
          contextNip: '5555555555',
        }),
      },
      ksef: {
        validateCredentials: async () => ok({ diagnostic: 'ok' }),
        openSession: async () => { throw new Error('Terminal and held invoices must not open a session'); },
        submitInvoice: async () => ok({ invoiceReference: 'invoice-1' }),
        listSessionInvoices: async () => ok([]),
        getInvoiceStatus: async () => ok({
          code: 200,
          description: 'Sukces',
          details: [],
          extensions: {},
          ksefNumber: 'ksef-1',
          acquisitionAt: now,
          invoicingAt: now,
          permanentStorageAt: now,
        }),
        downloadUpo: async () => ok('<UPO/>'),
        verifyDuplicateOriginal: async () => ok(true),
        closeSession: async () => ok(undefined),
      },
      hash: { sha256: () => 'a'.repeat(64) },
      ids: { nextId: () => 'id-1' },
      clock: { nowIso: () => now },
      retry: { baseMs: 1000, capMs: 60_000, jitter: () => 0 },
      logger: { warn: () => undefined },
    };

    expect(await dispatchKsefJob(deps)).toMatchObject({
      ok: true,
      value: { processed: true, invoiceId: 'invoice-3', processedCount: 3 },
    });
    expect(completed).toEqual(['job-invoice-1', 'job-invoice-2', 'job-invoice-3']);
    expect(claims).toBe(4);
  });

  it('reschedules a suspended organization job with backoff, continues other tenants, and resumes after reactivation', async () => {
    let suspended = true;
    const due = [
      { id: 'job-suspended', tenantId: 'tenant-suspended', invoiceId: 'invoice-suspended' },
      { id: 'job-healthy', tenantId: 'tenant-healthy', invoiceId: 'invoice-healthy' },
    ];
    const completed: Array<{ tenantId: string; jobId: string }> = [];
    const rescheduled: Array<{ tenantId: string; jobId: string; nextAttemptAt: string; error: string | null }> = [];
    const sessionOpenedFor: string[] = [];
    const storedInvoices = new Map<string, Invoice>([
      ['invoice-suspended', {
        ...succeededInvoice('invoice-suspended'),
        tenantId: 'tenant-suspended',
        status: 'queued',
        providerInvoiceId: null,
        issuedAt: null,
        ksef: {
          ...succeededKsef('invoice-suspended'),
          state: 'queued',
          sessionReference: null,
          invoiceReference: null,
          ksefNumber: null,
          lastStatusCode: null,
          lastStatusDescription: null,
          lastPolledAt: null,
          acquisitionAt: null,
          invoicingAt: null,
          permanentStorageAt: null,
          upoArtifactKey: null,
          upoSha256: null,
          upoRetrievedAt: null,
          attempt: 0,
          version: 0,
        },
      }],
      ['invoice-healthy', { ...succeededInvoice('invoice-healthy'), tenantId: 'tenant-healthy' }],
    ]);
    const deps: DispatchKsefJobDeps = {
      jobs: {
        claimDue: async () => {
          const next = due.shift();
          return next === undefined
            ? null
            : {
                ...next,
                status: 'running',
                attempts: 1,
                nextAttemptAt: now,
                lockedAt: now,
                lastError: null,
                createdAt: now,
              };
        },
        complete: async (tenantId, jobId) => {
          completed.push({ tenantId, jobId });
          return true;
        },
        reschedule: async (tenantId, jobId, _claim, input) => {
          rescheduled.push({ tenantId, jobId, nextAttemptAt: input.nextAttemptAt, error: input.error });
          return true;
        },
      },
      invoices: {
        findById: async (tenantId, invoiceId) => {
          const stored = storedInvoices.get(invoiceId);
          return stored?.tenantId === tenantId ? stored : null;
        },
        checkpointKsef: async (tenantId, invoice) => {
          const stored = storedInvoices.get(invoice.id);
          if (stored?.tenantId !== tenantId
            || (stored.ksef?.version ?? -1) !== (invoice.ksef?.version ?? 0) - 1) return null;
          storedInvoices.set(invoice.id, invoice);
          return invoice;
        },
      },
      artifacts: {
        findByKey: async (tenantId, key) => ({
          key,
          tenantId,
          invoiceId: 'invoice-suspended',
          kind: 'fa3',
          content: 'x',
          sha256: 'a'.repeat(64),
          byteSize: 1,
          createdAt: now,
        }),
        store: async () => true,
      },
      credentials: {
        resolve: async (tenantId, mode = 'live') =>
          tenantId === 'tenant-suspended' && suspended
            ? err(organizationSuspendedError())
            : ok({ tenantId, credentialSlot: mode, token: 'token', contextNip: '5555555555' }),
      },
      ksef: {
        validateCredentials: async () => ok({ diagnostic: 'ok' }),
        openSession: async ({ credentials }) => {
          sessionOpenedFor.push(credentials.tenantId);
          return ok({ sessionReference: 'session-1' });
        },
        submitInvoice: async () => ok({ invoiceReference: 'invoice-1' }),
        listSessionInvoices: async () => ok([]),
        getInvoiceStatus: async () => ok({
          code: 200,
          description: 'Sukces',
          details: [],
          extensions: {},
          ksefNumber: 'ksef-1',
          acquisitionAt: now,
          invoicingAt: now,
          permanentStorageAt: now,
        }),
        downloadUpo: async () => ok('<UPO/>'),
        verifyDuplicateOriginal: async () => ok(true),
        closeSession: async () => ok(undefined),
      },
      hash: { sha256: () => 'a'.repeat(64) },
      ids: { nextId: () => 'id-1' },
      clock: { nowIso: () => now },
      retry: { baseMs: 1000, capMs: 60_000, jitter: () => 0 },
      logger: { warn: () => undefined },
    };

    expect(await dispatchKsefJob(deps)).toEqual(ok({
      processed: true,
      invoiceId: 'invoice-healthy',
      processedCount: 2,
    }));
    expect(completed).toEqual([
      { tenantId: 'tenant-healthy', jobId: 'job-healthy' },
    ]);
    expect(rescheduled).toEqual([{
      tenantId: 'tenant-suspended',
      jobId: 'job-suspended',
      nextAttemptAt: '2026-07-27T10:01:00.000Z',
      error: organizationSuspendedError().message,
    }]);
    expect(sessionOpenedFor).toEqual([]);

    suspended = false;
    due.push({ id: 'job-suspended', tenantId: 'tenant-suspended', invoiceId: 'invoice-suspended' });
    expect(await dispatchKsefJob(deps)).toEqual(ok({
      processed: true,
      invoiceId: 'invoice-suspended',
      processedCount: 1,
    }));
    expect(completed).toEqual([
      { tenantId: 'tenant-healthy', jobId: 'job-healthy' },
      { tenantId: 'tenant-suspended', jobId: 'job-suspended' },
    ]);
    expect(sessionOpenedFor).toEqual(['tenant-suspended']);
  });

  it('does not treat a generic forbidden error as organization suspension', async () => {
    const due = [{ id: 'job-other', tenantId: 'tenant-other', invoiceId: 'invoice-other' }];
    const completed: string[] = [];
    const rescheduled: string[] = [];
    const deps: DispatchKsefJobDeps = {
      jobs: {
        claimDue: async () => {
          const next = due.shift();
          return next === undefined
            ? null
            : { ...next, status: 'running', attempts: 1, nextAttemptAt: now, lockedAt: now, lastError: null, createdAt: now };
        },
        complete: async (_tenantId, jobId) => { completed.push(jobId); return true; },
        reschedule: async (_tenantId, jobId) => { rescheduled.push(jobId); return true; },
      },
      invoices: {
        findById: async () => ({
          ...succeededInvoice('invoice-other'),
          tenantId: 'tenant-other',
          status: 'queued',
          providerInvoiceId: null,
          issuedAt: null,
          ksef: { ...succeededKsef('invoice-other'), state: 'queued', sessionReference: null, invoiceReference: null, ksefNumber: null },
        }),
        checkpointKsef: async () => null,
      },
      artifacts: {
        findByKey: async (tenantId, key) => ({
          key,
          tenantId,
          invoiceId: 'invoice-other',
          kind: 'fa3',
          content: 'x',
          sha256: 'a'.repeat(64),
          byteSize: 1,
          createdAt: now,
        }),
        store: async () => true,
      },
      credentials: { resolve: async () => err(forbidden('Other forbidden failure')) },
      ksef: {
        validateCredentials: async () => ok({ diagnostic: 'ok' }),
        openSession: async () => ok({ sessionReference: 'session-1' }),
        submitInvoice: async () => ok({ invoiceReference: 'invoice-1' }),
        listSessionInvoices: async () => ok([]),
        getInvoiceStatus: async () => ok({
          code: 200, description: 'Sukces', details: [], extensions: {},
          ksefNumber: null, acquisitionAt: null, invoicingAt: null, permanentStorageAt: null,
        }),
        downloadUpo: async () => ok('<UPO/>'),
        verifyDuplicateOriginal: async () => ok(true),
        closeSession: async () => ok(undefined),
      },
      hash: { sha256: () => 'a'.repeat(64) },
      ids: { nextId: () => 'id-1' },
      clock: { nowIso: () => now },
      retry: { baseMs: 1000, capMs: 60_000, jitter: () => 0 },
      logger: { warn: () => undefined },
    };

    expect(await dispatchKsefJob(deps)).toEqual(err(forbidden('Other forbidden failure')));
    expect(completed).toEqual([]);
    expect(rescheduled).toEqual(['job-other']);
  });

  it.each(['complete', 'reschedule'] as const)('leaves a job to its later claim when %s is refused and goes on to the next job', async (refused) => {
    const lostInvoice = succeededInvoice('invoice-lost');
    const invoicesById = new Map<string, Invoice>([
      ['invoice-lost', refused === 'complete'
        ? lostInvoice
        : { ...lostInvoice, status: 'queued', ksef: { ...succeededKsef('invoice-lost'), state: 'queued' } }],
      ['invoice-next', succeededInvoice('invoice-next')],
    ]);
    const due = [{ invoiceId: 'invoice-lost', attempts: 3 }, { invoiceId: 'invoice-next', attempts: 1 }];
    const writes: Array<{ method: string; jobId: string; attempts: number }> = [];
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected call'); };
    const deps: DispatchKsefJobDeps = {
      jobs: {
        claimDue: async () => {
          const next = due.shift();
          return next === undefined ? null : {
            ...next, id: `job-${next.invoiceId}`, tenantId: 'tenant-1', status: 'running',
            nextAttemptAt: now, lockedAt: now, lastError: null, createdAt: now,
          };
        },
        complete: async (_tenantId, jobId, { attempts }) => {
          writes.push({ method: 'complete', jobId, attempts });
          return jobId !== 'job-invoice-lost';
        },
        reschedule: async (_tenantId, jobId, { attempts }) => {
          writes.push({ method: 'reschedule', jobId, attempts });
          return jobId !== 'job-invoice-lost';
        },
      },
      invoices: { findById: async (_tenantId, invoiceId) => invoicesById.get(invoiceId) ?? null, checkpointKsef: unexpected },
      artifacts: { findByKey: async () => null, store: unexpected },
      credentials: { resolve: unexpected },
      ksef: {
        validateCredentials: unexpected,
        openSession: unexpected,
        submitInvoice: unexpected,
        listSessionInvoices: unexpected,
        getInvoiceStatus: unexpected,
        downloadUpo: unexpected,
        verifyDuplicateOriginal: unexpected,
        closeSession: unexpected,
      },
      hash: { sha256: () => 'a'.repeat(64) },
      ids: { nextId: () => 'id-1' },
      clock: { nowIso: () => now },
      retry: { baseMs: 1000, capMs: 60_000, jitter: () => 0 },
      logger: { warn: () => undefined },
    };

    expect(await dispatchKsefJob(deps)).toEqual(ok({ processed: true, invoiceId: 'invoice-next', processedCount: 1 }));
    expect(writes).toEqual([
      { method: refused, jobId: 'job-invoice-lost', attempts: 3 },
      { method: 'complete', jobId: 'job-invoice-next', attempts: 1 },
    ]);
  });

  it.each([true, false])('skips a job whose invoice checkpoint was refused and goes on to the next job (claim held: %s)', async (claimHeld) => {
    const overtaken = succeededInvoice('invoice-overtaken');
    const invoicesById = new Map<string, Invoice>([
      ['invoice-overtaken', {
        ...overtaken, status: 'queued',
        ksef: { ...succeededKsef('invoice-overtaken'), state: 'session_opened', invoiceReference: null, ksefNumber: null },
      }],
      ['invoice-next', succeededInvoice('invoice-next')],
    ]);
    const due = [{ invoiceId: 'invoice-overtaken', attempts: 3 }, { invoiceId: 'invoice-next', attempts: 1 }];
    const writes: Array<{ method: string; jobId: string; attempts: number; nextAttemptAt?: string }> = [];
    const warnings: string[] = [];
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected call'); };
    const deps: DispatchKsefJobDeps = {
      jobs: {
        claimDue: async () => {
          const next = due.shift();
          return next === undefined ? null : {
            ...next, id: `job-${next.invoiceId}`, tenantId: 'tenant-1', status: 'running',
            nextAttemptAt: now, lockedAt: now, lastError: null, createdAt: now,
          };
        },
        complete: async (_tenantId, jobId, { attempts }) => {
          writes.push({ method: 'complete', jobId, attempts });
          return true;
        },
        reschedule: async (_tenantId, jobId, { attempts }, { nextAttemptAt }) => {
          writes.push({ method: 'reschedule', jobId, attempts, nextAttemptAt });
          return claimHeld;
        },
      },
      invoices: { findById: async (_tenantId, invoiceId) => invoicesById.get(invoiceId) ?? null, checkpointKsef: async () => null },
      artifacts: {
        findByKey: async (tenantId, key) => ({
          key, tenantId, invoiceId: 'invoice-overtaken', kind: 'fa3', content: 'x',
          sha256: 'a'.repeat(64), byteSize: 1, createdAt: now,
        }),
        store: unexpected,
      },
      credentials: {
        resolve: async (tenantId, mode = 'live') =>
          ok({ tenantId, credentialSlot: mode, token: 'synthetic-token', contextNip: '5555555555' }),
      },
      ksef: {
        validateCredentials: unexpected,
        openSession: unexpected,
        submitInvoice: unexpected,
        listSessionInvoices: unexpected,
        getInvoiceStatus: unexpected,
        downloadUpo: unexpected,
        verifyDuplicateOriginal: unexpected,
        closeSession: unexpected,
      },
      hash: { sha256: () => 'a'.repeat(64) },
      ids: { nextId: () => 'id-1' },
      clock: { nowIso: () => now },
      retry: { baseMs: 1000, capMs: 60_000, jitter: () => 0 },
      logger: { warn: (message) => { warnings.push(message); } },
    };

    expect(await dispatchKsefJob(deps)).toEqual(ok({ processed: true, invoiceId: 'invoice-next', processedCount: 1 }));
    expect(writes).toEqual([
      { method: 'reschedule', jobId: 'job-invoice-overtaken', attempts: 3, nextAttemptAt: '2026-07-27T10:01:00.000Z' },
      { method: 'complete', jobId: 'job-invoice-next', attempts: 1 },
    ]);
    expect(warnings).toEqual([
      '[ksef] skipped job job-invoice-overtaken (tenant tenant-1, claim 3): The stored KSeF invoice is missing or no longer has the version this checkpoint was based on',
    ]);
  });

  it('logs the error of a job whose claim was lost and does not return it', async () => {
    const due = [{ id: 'job-lost', tenantId: 'tenant-1', invoiceId: 'invoice-missing' }];
    const warnings: string[] = [];
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected call'); };
    const deps: DispatchKsefJobDeps = {
      jobs: {
        claimDue: async () => {
          const next = due.shift();
          return next === undefined
            ? null
            : { ...next, status: 'running', attempts: 2, nextAttemptAt: now, lockedAt: now, lastError: null, createdAt: now };
        },
        complete: unexpected,
        reschedule: async () => false,
      },
      invoices: { findById: async () => null, checkpointKsef: unexpected },
      artifacts: { findByKey: unexpected, store: unexpected },
      credentials: { resolve: unexpected },
      ksef: {
        validateCredentials: unexpected,
        openSession: unexpected,
        submitInvoice: unexpected,
        listSessionInvoices: unexpected,
        getInvoiceStatus: unexpected,
        downloadUpo: unexpected,
        verifyDuplicateOriginal: unexpected,
        closeSession: unexpected,
      },
      hash: { sha256: () => 'a'.repeat(64) },
      ids: { nextId: () => 'id-1' },
      clock: { nowIso: () => now },
      retry: { baseMs: 1000, capMs: 60_000, jitter: () => 0 },
      logger: { warn: (message) => { warnings.push(message); } },
    };

    expect(await dispatchKsefJob(deps)).toEqual(ok({ processed: false, invoiceId: null, processedCount: 0 }));
    expect(warnings).toEqual(['[ksef] skipped job job-lost (tenant tenant-1, claim 2): KSeF invoice state is unavailable']);
  });
});
