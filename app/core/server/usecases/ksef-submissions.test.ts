import { describe, expect, it } from 'vitest';

import {
  appError,
  ok,
  type FiscalArtifact,
  type Invoice,
  type KsefInvoiceData,
} from '#core/domain/index.js';

import type { KsefSubmissionDeps } from './ksef-submissions.js';
import { runKsefSubmission } from './ksef-submissions.js';
import type { KsefStatusResult } from '../ports.js';

const now = '2026-07-27T10:00:00.000Z';
const xml = '<Faktura>frozen</Faktura>\n';
const hash = 'ac9c59d1ca542032ea81818d042399cb83f81e04bfd6672374d15d8419cb999f';

const ksefData = (overrides: Partial<KsefInvoiceData> = {}): KsefInvoiceData => ({
  environment: 'test',
  schemaSystemCode: 'FA (3)',
  schemaVersion: '1-0E',
  contextNip: '5555555555',
  sellerName: 'Together',
  sellerAddress: 'Prosta 1',
  p2: 'FV/2026/000001',
  invoiceType: 'VAT',
  issueDate: '2026-07-27',
  xmlArtifactKey: 'invoice/invoice-1/fa3.xml',
  xmlByteSize: Buffer.byteLength(xml),
  xmlSha256: hash,
  state: 'queued',
  authConfigVersion: 1,
  sessionReference: null,
  invoiceReference: null,
  ksefNumber: null,
  lastStatusCode: null,
  lastStatusDescription: null,
  lastStatusDetails: [],
  lastStatusExtensions: {},
  lastPolledAt: null,
  acquisitionAt: null,
  invoicingAt: null,
  permanentStorageAt: null,
  upoArtifactKey: null,
  upoSha256: null,
  upoRetrievedAt: null,
  originalSessionReference: null,
  originalKsefNumber: null,
  lastTransportError: null,
  retryAt: null,
  attempt: 0,
  correlationChecks: 0,
  version: 0,
  ...overrides,
});

const invoice = (ksef: KsefInvoiceData = ksefData()): Invoice => ({
  id: 'invoice-1',
  tenantId: 'tenant-1',
  orderId: 'order-1',
  status: 'queued',
  provider: 'ksef',
  providerInvoiceId: null,
  invoiceNumber: ksef.p2,
  pdfUrl: null,
  error: null,
  issuedAt: null,
  createdAt: now,
  ksef,
});

const harness = (initial = invoice()) => {
  let current = structuredClone(initial);
  const artifacts: FiscalArtifact[] = [{
    key: current.ksef?.xmlArtifactKey ?? '',
    tenantId: current.tenantId,
    invoiceId: current.id,
    kind: 'fa3',
    content: xml,
    sha256: hash,
    byteSize: Buffer.byteLength(xml),
    createdAt: now,
  }];
  const calls: string[] = [];
  const events: string[] = [];
  let submitOutcome: Awaited<ReturnType<KsefSubmissionDeps['ksef']['submitInvoice']>> =
    ok({ invoiceReference: 'invoice-ref-1' });
  let listed: Array<{
    invoiceReference: string;
    invoiceHash: string;
    status: { code: number; description: string; details: string[]; extensions: Record<string, unknown> };
  }> = [];
  let statuses: KsefStatusResult[] = [{
    code: 200,
    description: 'Sukces',
    details: [],
    extensions: {},
    ksefNumber: '5555555555-20260727-ABC-01',
    acquisitionAt: now,
    invoicingAt: now,
    permanentStorageAt: now,
  }];
  let duplicateMatch = true;
  let upoAvailable = true;
  const deps: KsefSubmissionDeps = {
    invoices: {
      findById: async (tenantId, invoiceId) =>
        tenantId === current.tenantId && invoiceId === current.id ? structuredClone(current) : null,
      checkpointKsef: async (tenantId, next, event) => {
        if (tenantId !== current.tenantId || next.id !== current.id
          || (current.ksef?.version ?? -1) !== (next.ksef?.version ?? 0) - 1) return null;
        current = structuredClone(next);
        events.push(event.type);
        return structuredClone(current);
      },
    },
    artifacts: {
      findByKey: async () => artifacts[0] ?? null,
      store: async (_tenantId, artifact) => {
        artifacts.push(artifact);
        return true;
      },
    },
    credentials: {
      resolve: async (_tenantId, mode = 'live') => ok({
        tenantId: 'tenant-1',
        credentialSlot: mode,
        token: 'secret-token',
        contextNip: '5555555555',
      }),
    },
    ksef: {
      openSession: async () => {
        calls.push('open');
        return ok({ sessionReference: 'session-ref-1' });
      },
      submitInvoice: async () => {
        calls.push('submit');
        return submitOutcome;
      },
      listSessionInvoices: async () => {
        calls.push('list');
        return ok(listed);
      },
      getInvoiceStatus: async () => {
        calls.push('status');
        return ok(statuses.shift() ?? {
          code: 150,
          description: 'processing',
          details: [],
          extensions: {},
          ksefNumber: null,
          acquisitionAt: null,
          invoicingAt: null,
          permanentStorageAt: null,
        });
      },
      downloadUpo: async () => {
        calls.push('upo');
        return upoAvailable
          ? ok('<UPO>signed</UPO>')
          : {
              ok: false,
              error: appError('integration_unavailable', 'UPO is not ready'),
            };
      },
      verifyDuplicateOriginal: async () => {
        calls.push('verify-duplicate');
        return ok(duplicateMatch);
      },
      closeSession: async () => {
        calls.push('close');
        return ok(undefined);
      },
      validateCredentials: async () => ok({ diagnostic: 'ok' }),
    },
    hash: {
      sha256: () => hash,
    },
    ids: { nextId: () => 'artifact-upo-1' },
    clock: { nowIso: () => now },
    retry: { baseMs: 1000, capMs: 60_000, jitter: () => 0 },
  };
  return {
    deps,
    current: () => current,
    artifacts,
    calls,
    events,
    setSubmitOutcome: (value: typeof submitOutcome) => { submitOutcome = value; },
    setListed: (value: typeof listed) => { listed = value; },
    setStatuses: (value: typeof statuses) => { statuses = value; },
    setDuplicateMatch: (value: boolean) => { duplicateMatch = value; },
    setUpoAvailable: (value: boolean) => { upoAvailable = value; },
  };
};

describe('KSeF durable submission state machine', () => {
  it('freezes before send, checkpoints references, polls, and stores the UPO', async () => {
    const h = harness();

    await runKsefSubmission('tenant-1', 'invoice-1', h.deps);

    expect(h.calls).toEqual(['open', 'submit', 'status', 'upo']);
    expect(h.events).toEqual([
      'session_opened',
      'send_started',
      'submitted',
      'processing',
      'upo_stored',
    ]);
    expect(h.current()).toMatchObject({
      status: 'issued',
      providerInvoiceId: 'invoice-ref-1',
      ksef: {
        state: 'succeeded',
        sessionReference: 'session-ref-1',
        invoiceReference: 'invoice-ref-1',
        ksefNumber: '5555555555-20260727-ABC-01',
        lastStatusCode: 200,
        upoArtifactKey: 'invoice/invoice-1/upo.xml',
      },
    });
    expect(h.artifacts).toHaveLength(2);
  });

  it('persists the KSeF number before retrying an unavailable UPO', async () => {
    const h = harness();
    h.setUpoAvailable(false);

    await runKsefSubmission('tenant-1', 'invoice-1', h.deps);

    expect(h.current()).toMatchObject({
      status: 'processing',
      ksef: {
        state: 'awaiting_upo',
        ksefNumber: '5555555555-20260727-ABC-01',
        lastStatusCode: 200,
        lastTransportError: 'UPO is not ready',
      },
    });

    h.setUpoAvailable(true);
    await runKsefSubmission('tenant-1', 'invoice-1', h.deps);

    expect(h.calls).toEqual(['open', 'submit', 'status', 'upo', 'upo']);
    expect(h.current()).toMatchObject({
      status: 'issued',
      ksef: { state: 'succeeded', upoArtifactKey: 'invoice/invoice-1/upo.xml' },
    });
  });

  it('correlates a lost response by the frozen invoice hash and never blindly resends', async () => {
    const h = harness(invoice(ksefData({
      state: 'submitting',
      sessionReference: 'session-ref-1',
      attempt: 1,
    })));
    h.setListed([{
      invoiceReference: 'recovered-ref',
      invoiceHash: Buffer.from(hash, 'hex').toString('base64'),
      status: { code: 150, description: 'processing', details: [], extensions: {} },
    }]);
    h.setStatuses([{
      code: 150,
      description: 'processing',
      details: [],
      extensions: {},
      ksefNumber: null,
      acquisitionAt: null,
      invoicingAt: null,
      permanentStorageAt: null,
    }]);

    await runKsefSubmission('tenant-1', 'invoice-1', h.deps);

    expect(h.calls).toEqual(['list', 'status']);
    expect(h.current()).toMatchObject({
      status: 'processing',
      ksef: { invoiceReference: 'recovered-ref', correlationChecks: 0 },
    });
  });

  it('closes an exhausted ambiguous session and resumes through a fresh session', async () => {
    const h = harness(invoice(ksefData({
      state: 'submitting',
      sessionReference: 'lost-session',
      attempt: 1,
      correlationChecks: 2,
    })));

    await runKsefSubmission('tenant-1', 'invoice-1', h.deps);

    expect(h.calls).toEqual(['list', 'close']);
    expect(h.current()).toMatchObject({
      status: 'queued',
      providerInvoiceId: null,
      ksef: {
        state: 'queued',
        sessionReference: null,
        correlationChecks: 3,
      },
    });

    await runKsefSubmission('tenant-1', 'invoice-1', h.deps);

    expect(h.calls).toEqual(['list', 'close', 'open', 'submit', 'status', 'upo']);
    expect(h.current()).toMatchObject({
      status: 'issued',
      ksef: { state: 'succeeded' },
    });
  });

  const run = async (h: ReturnType<typeof harness>, times: number): Promise<void> => {
    for (let index = 0; index < times; index += 1) await runKsefSubmission('tenant-1', 'invoice-1', h.deps);
  };
  const lostAnswer = { ok: false as const, error: appError('integration_unavailable', 'Synthetic lost answer') };

  it('requeues the first and every later submission only after three checks without a match', async () => {
    const h = harness();
    h.setSubmitOutcome(lostAnswer);
    const submission = ['open', 'submit', 'list', 'list', 'list', 'close'];

    await run(h, 12);

    expect(h.calls).toEqual([...submission, ...submission, ...submission]);
    expect(h.current()).toMatchObject({ status: 'queued', ksef: { state: 'queued', attempt: 3 } });
    expect(h.events.filter((event) => event === 'correlated')).toHaveLength(3);
  });

  it('starts a submission without checks from an earlier one, also when its session was already open', async () => {
    const h = harness(invoice(ksefData({
      state: 'session_opened',
      sessionReference: 'session-ref-1',
      attempt: 1,
      correlationChecks: 3,
    })));
    h.setSubmitOutcome(lostAnswer);

    await run(h, 1);

    expect(h.current().ksef).toMatchObject({ state: 'submitting', attempt: 2, correlationChecks: 0 });
  });

  it('keeps lengthening the wait between checks across submissions', async () => {
    const h = harness();
    h.setSubmitOutcome(lostAnswer);
    const waits: number[][] = [];

    for (let submission = 0; submission < 3; submission += 1) {
      await run(h, 1);
      const submissionWaits: number[] = [];
      for (let check = 0; check < 3; check += 1) {
        await run(h, 1);
        submissionWaits.push(Date.parse(h.current().ksef?.retryAt ?? '') - Date.parse(now));
      }
      waits.push(submissionWaits);
    }

    expect(waits).toEqual([[1000, 2000, 4000], [2000, 4000, 8000], [4000, 8000, 16_000]]);
  });

  it('does not count a check that finds the invoice towards the checks without a match', async () => {
    const h = harness(invoice(ksefData({ state: 'submitting', sessionReference: 'session-ref-1', attempt: 1 })));
    h.setListed([{
      invoiceReference: 'recovered-ref',
      invoiceHash: Buffer.from(hash, 'hex').toString('base64'),
      status: { code: 150, description: 'processing', details: [], extensions: {} },
    }]);
    h.setStatuses([{
      code: 550,
      description: 'Retryable KSeF failure',
      details: [],
      extensions: {},
      ksefNumber: null,
      acquisitionAt: null,
      invoicingAt: null,
      permanentStorageAt: null,
    }]);
    await run(h, 1);
    expect(h.events).toEqual(['correlated', 'send_started']);
    h.setListed([]);

    await run(h, 2);
    expect(h.current().ksef).toMatchObject({ state: 'submitting', correlationChecks: 2 });
    await run(h, 1);

    expect(h.calls).toEqual(['list', 'status', 'list', 'list', 'list', 'close']);
    expect(h.current().ksef).toMatchObject({ state: 'queued', sessionReference: null });
  });

  it('honors Retry-After when a send is rate limited', async () => {
    const h = harness(invoice(ksefData({
      state: 'session_opened',
      sessionReference: 'session-ref-1',
    })));
    h.setSubmitOutcome({
      ok: false,
      error: appError('rate_limited', 'slow down', { retryAfterMs: 12_000 }),
    });

    await runKsefSubmission('tenant-1', 'invoice-1', h.deps);

    expect(h.current()).toMatchObject({
      status: 'submitting',
      ksef: {
        state: 'submitting',
        retryAt: '2026-07-27T10:00:12.000Z',
        lastTransportError: 'slow down',
      },
    });
  });

  it('stops on permanent invoice validation failure', async () => {
    const h = harness(invoice(ksefData({
      state: 'processing',
      sessionReference: 'session-ref-1',
      invoiceReference: 'invoice-ref-1',
    })));
    h.setStatuses([{
      code: 430,
      description: 'Invoice file verification error',
      details: ['schema'],
      extensions: {},
      ksefNumber: null,
      acquisitionAt: null,
      invoicingAt: null,
      permanentStorageAt: null,
    }]);

    await runKsefSubmission('tenant-1', 'invoice-1', h.deps);

    expect(h.current()).toMatchObject({
      status: 'failed',
      error: 'ksef_430',
      ksef: {
        state: 'rejected',
        lastStatusDetails: ['schema'],
        retryAt: null,
      },
    });
  });

  it.each([550, 503])('recovers business status %s before resending the frozen invoice', async (code) => {
    const h = harness(invoice(ksefData({
      state: 'processing',
      sessionReference: 'session-ref-1',
      invoiceReference: 'invoice-ref-1',
      attempt: 1,
    })));
    h.setStatuses([{
      code,
      description: 'Retryable KSeF failure',
      details: [],
      extensions: {},
      ksefNumber: null,
      acquisitionAt: null,
      invoicingAt: null,
      permanentStorageAt: null,
    }]);

    await runKsefSubmission('tenant-1', 'invoice-1', h.deps);

    expect(h.current()).toMatchObject({
      status: 'submitting',
      error: null,
      providerInvoiceId: null,
      ksef: {
        state: 'submitting',
        invoiceReference: null,
        lastStatusCode: code,
        retryAt: '2026-07-27T10:00:02.000Z',
      },
    });

    h.setListed([{
      invoiceReference: 'invoice-ref-1',
      invoiceHash: Buffer.from(hash, 'hex').toString('base64'),
      status: { code, description: 'Retryable KSeF failure', details: [], extensions: {} },
    }]);
    await runKsefSubmission('tenant-1', 'invoice-1', h.deps);

    expect(h.calls).toEqual(['status', 'list', 'close']);
    expect(h.current()).toMatchObject({
      status: 'queued',
      providerInvoiceId: null,
      ksef: {
        state: 'queued',
        sessionReference: null,
        invoiceReference: null,
      },
    });
  });

  it('refuses a changed credential context and a tampered frozen artifact', async () => {
    const changedContext = harness();
    changedContext.deps.credentials.resolve = async (_tenantId, mode = 'live') => ok({
      tenantId: 'tenant-1',
      credentialSlot: mode,
      token: 'secret-token',
      contextNip: '1111111111',
    });

    expect(await runKsefSubmission('tenant-1', 'invoice-1', changedContext.deps))
      .toMatchObject({
        ok: false,
        error: { code: 'integration_unavailable' },
      });
    expect(changedContext.calls).toEqual([]);

    const tampered = harness();
    const artifact = tampered.artifacts[0];
    if (artifact !== undefined) artifact.byteSize += 1;

    expect(await runKsefSubmission('tenant-1', 'invoice-1', tampered.deps))
      .toMatchObject({
        ok: false,
        error: { code: 'integration_unavailable' },
      });
    expect(tampered.calls).toEqual([]);
  });

  it('adopts a provably matching 440 original', async () => {
    const h = harness(invoice(ksefData({
      state: 'processing',
      sessionReference: 'session-ref-1',
      invoiceReference: 'invoice-ref-1',
    })));
    h.setStatuses([{
      code: 440,
      description: 'Duplikat faktury',
      details: [],
      extensions: {
        originalSessionReferenceNumber: 'original-session',
        originalKsefNumber: '5555555555-20260727-ORIGINAL-01',
      },
      ksefNumber: null,
      acquisitionAt: null,
      invoicingAt: null,
      permanentStorageAt: null,
    }]);

    await runKsefSubmission('tenant-1', 'invoice-1', h.deps);

    expect(h.calls).toEqual(['status', 'verify-duplicate', 'upo']);
    expect(h.current()).toMatchObject({
      status: 'issued',
      ksef: {
        state: 'succeeded',
        ksefNumber: '5555555555-20260727-ORIGINAL-01',
        originalSessionReference: 'original-session',
      },
    });
  });

  it('marks a 440 mismatch as a hard numbering conflict', async () => {
    const h = harness(invoice(ksefData({
      state: 'processing',
      sessionReference: 'session-ref-1',
      invoiceReference: 'invoice-ref-1',
    })));
    h.setDuplicateMatch(false);
    h.setStatuses([{
      code: 440,
      description: 'Duplikat faktury',
      details: [],
      extensions: {
        originalSessionReferenceNumber: 'foreign-session',
        originalKsefNumber: '5555555555-20260727-FOREIGN-01',
      },
      ksefNumber: null,
      acquisitionAt: null,
      invoicingAt: null,
      permanentStorageAt: null,
    }]);

    await runKsefSubmission('tenant-1', 'invoice-1', h.deps);

    expect(h.current()).toMatchObject({
      status: 'conflict',
      error: 'ksef_numbering_conflict',
      ksef: { state: 'numbering_conflict' },
    });
  });
});

const signal = () => {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((settle) => { resolve = settle; });
  return { promise, resolve: () => resolve() };
};

describe('KSeF submission after a refused invoice checkpoint', () => {
  const refused = {
    ok: false,
    error: { code: 'conflict', details: { reason: 'ksef_checkpoint_refused' } },
  };
  const sessionOpened = invoice(ksefData({ state: 'session_opened', sessionReference: 'session-ref-1', version: 1 }));

  const worker = (
    deps: KsefSubmissionDeps,
    overrides: { [Port in 'credentials' | 'invoices' | 'ksef']?: Partial<KsefSubmissionDeps[Port]> },
  ) => runKsefSubmission('tenant-1', 'invoice-1', {
    ...deps,
    credentials: { ...deps.credentials, ...overrides.credentials },
    invoices: { ...deps.invoices, ...overrides.invoices },
    ksef: { ...deps.ksef, ...overrides.ksef },
  });

  it('submits once when a stalled worker resumes while another worker is submitting', async () => {
    const h = harness(sessionOpened);
    const submittedBy: string[] = [];
    const secondSubmitting = signal();
    const first = worker(h.deps, {
      credentials: {
        resolve: async (tenantId, mode) => {
          await secondSubmitting.promise;
          return h.deps.credentials.resolve(tenantId, mode);
        },
      },
      ksef: {
        submitInvoice: async () => {
          submittedBy.push('first');
          return ok({ invoiceReference: 'reference-first' });
        },
      },
    });
    const second = worker(h.deps, {
      ksef: {
        submitInvoice: async () => {
          submittedBy.push('second');
          secondSubmitting.resolve();
          await first;
          return ok({ invoiceReference: 'reference-second' });
        },
      },
    });

    const results = await Promise.all([first, second]);

    expect(submittedBy).toEqual(['second']);
    expect(results).toMatchObject([refused, { ok: true, value: { status: 'issued' } }]);
    expect(h.current().ksef).toMatchObject({ state: 'succeeded', invoiceReference: 'reference-second', attempt: 1 });
  });

  it('submits once when two workers open a session for the same queued invoice', async () => {
    const h = harness();
    const submittedBy: string[] = [];
    const secondOpened = signal();
    const firstSubmitting = signal();
    const first = worker(h.deps, {
      ksef: {
        openSession: async () => {
          await secondOpened.promise;
          return ok({ sessionReference: 'session-first' });
        },
        submitInvoice: async () => {
          submittedBy.push('first');
          firstSubmitting.resolve();
          await second;
          return ok({ invoiceReference: 'reference-first' });
        },
      },
    });
    const second = worker(h.deps, {
      invoices: {
        checkpointKsef: async (tenantId, next, event) => {
          if (event.type === 'send_started') await Promise.race([first, firstSubmitting.promise]);
          const persisted = await h.deps.invoices.checkpointKsef(tenantId, next, event);
          if (event.type === 'session_opened') secondOpened.resolve();
          return persisted;
        },
      },
      ksef: {
        openSession: async () => ok({ sessionReference: 'session-second' }),
        submitInvoice: async () => {
          submittedBy.push('second');
          return ok({ invoiceReference: 'reference-second' });
        },
      },
    });

    const results = await Promise.all([first, second]);

    expect(submittedBy).toEqual(['second']);
    expect(results).toMatchObject([refused, { ok: true, value: { status: 'issued' } }]);
    expect(h.current().ksef).toMatchObject({ state: 'succeeded', sessionReference: 'session-second' });
  });

  it.each([
    { step: 'session_opened', code: 200, initial: invoice(), calls: ['open'] },
    { step: 'send_started', code: 200, initial: sessionOpened, calls: [] },
    { step: 'submitted', code: 200, initial: sessionOpened, calls: ['submit'] },
    { step: 'processing', code: 200, initial: sessionOpened, calls: ['submit', 'status'] },
    { step: 'processing', code: 440, initial: sessionOpened, calls: ['submit', 'status', 'verify-duplicate'] },
    { step: 'upo_stored', code: 200, initial: sessionOpened, calls: ['submit', 'status', 'upo'] },
    {
      step: 'correlated',
      code: 200,
      initial: invoice(ksefData({ state: 'submitting', sessionReference: 'session-ref-1', attempt: 1, version: 2 })),
      calls: ['list'],
    },
  ])('makes no KSeF call after another worker recorded $step first (invoice status $code)', async ({ step, code, initial, calls }) => {
    const h = harness(initial);
    h.setListed([{
      invoiceReference: 'invoice-ref-1',
      invoiceHash: Buffer.from(hash, 'hex').toString('base64'),
      status: { code: 150, description: 'processing', details: [], extensions: {} },
    }]);
    h.setStatuses([{
      code,
      description: 'Synthetic status',
      details: [],
      extensions: { originalSessionReferenceNumber: 'original-session', originalKsefNumber: 'original-number' },
      ksefNumber: '5555555555-20260727-ABC-01',
      acquisitionAt: now,
      invoicingAt: now,
      permanentStorageAt: now,
    }]);

    const result = await worker(h.deps, {
      invoices: {
        checkpointKsef: async (tenantId, next, event) => {
          if (event.type === step) await h.deps.invoices.checkpointKsef(tenantId, next, event);
          return h.deps.invoices.checkpointKsef(tenantId, next, event);
        },
      },
    });

    expect(h.calls).toEqual(calls);
    expect(result).toMatchObject(refused);
    expect(h.events.filter((event) => event === step)).toHaveLength(1);
  });
});

describe('held KSeF invoices', () => {
  it.each(['live', 'test'] as const)('uses the frozen %s credential slot even with a TEST URL', async (credentialMode) => {
    const h = harness(invoice(ksefData({ environment: 'test', credentialMode })));
    const selected: Array<string | undefined> = [];
    h.deps.credentials.resolve = async (_tenantId, mode) => {
      selected.push(mode);
      return ok({ tenantId: 'tenant-1', credentialSlot: mode ?? 'live', token: `${mode}-token`, contextNip: '5555555555' });
    };
    h.deps.ksef.openSession = async (input) => {
      expect(input.environment).toBe('test');
      expect(input.credentials.token).toBe(`${credentialMode}-token`);
      return ok({ sessionReference: 'session-1' });
    };
    expect(await runKsefSubmission('tenant-1', 'invoice-1', h.deps)).toMatchObject({ ok: true });
    expect(selected).toEqual([credentialMode]);
  });

  it('does not resolve credentials, read artifacts or contact KSeF while held', async () => {
    const held: Invoice = { ...invoice(), status: 'requested', invoiceNumber: null, ksef: {
      ...ksefData(), state: 'held', p2: null, issueDate: null, xmlArtifactKey: null, xmlByteSize: null, xmlSha256: null,
    } };
    const h = harness(held);
    h.deps.credentials.resolve = async () => { throw new Error('Held invoices must not resolve credentials'); };
    h.deps.artifacts.findByKey = async () => { throw new Error('Held invoices have no artifact'); };
    expect(await runKsefSubmission('tenant-1', 'invoice-1', h.deps)).toMatchObject({ ok: true, value: held });
    expect(h.calls).toEqual([]);
  });
});
