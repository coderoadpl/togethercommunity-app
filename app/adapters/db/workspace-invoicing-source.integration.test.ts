import { eq, and, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as dbSchema from './schema.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CROSS_BORDER_VAT_DISABLED, ok, orderSchema, type Identity } from '#core/domain/index.js';
import type { Ctx, OrganizationCtx } from '#core/server/context.js';
import { createEffectiveKsefCredentialResolver } from '#core/server/invoicing-settings.js';
import { dispatchKsefJob } from '#core/server/usecases/dispatch-ksef-job.js';
import {
  downloadInvoice,
  issueAutoInvoiceOnPayment,
  previewKsefInvoice,
  refreshInvoiceStatus,
  requestInvoice,
  sendInvoice,
  testIfirmaConnection,
  testKsefConnection,
  type InvoiceDeps,
} from '#core/server/usecases/invoices.js';
import {
  getWorkspaceInvoicingSource,
  restoreWorkspaceInvoicingSource,
  switchOrganizationWorkspaceInvoicingSource,
  type WorkspaceInvoicingSourceDeps,
} from '#core/server/usecases/workspace-invoicing-source.js';

import { createContentHash } from '../crypto/content-hash.js';
import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createFakeInvoicing } from '../invoicing/fake.js';
import type { Db } from './client.js';
import { createInvoiceRepository } from './invoice-repositories.js';
import { createOrderVatDecisionRepository } from './order-vat-decisions.js';
import { createFiscalArtifactRepository, createKsefNumberRepository, createKsefSubmissionJobRepository } from './ksef-repositories.js';
import { createEffectiveTenantConfigReader } from './organizations.js';
import { createOrderRepository, createTenantRepository, createTenantSecretRepository } from './repositories.js';
import {
  invoiceEvents,
  invoices,
  ksefInvoiceSeries,
  ksefNumberAllocations,
  ksefSubmissionJobs,
  members,
  orders,
  organizationAuditEvents,
  organizationMembers,
  organizationSecrets,
  organizations,
  products,
  tenantAdmins,
  tenantAuditEvents,
  tenantConfigSources,
  tenants,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';
import { createWorkspaceInvoicingSourceRepository } from './workspace-invoicing-source.js';

const databaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const at = '2026-12-18T10:00:00.000Z';
const crypto = createSecretCrypto(Buffer.alloc(32, 41).toString('base64'));
const organizationNip = '5260250274';
const workspaceNip = '5555555555';
const WORKSPACES = ['acme', 'studio', 'akademia', 'solo'] as const;
const ORDERS_PER_WORKSPACE = 24;

const orderId = (workspace: string, index: number) => `${workspace}-order-${String(index)}`;

const octx = (): OrganizationCtx => ({
  identity: { userId: 'holding-owner', email: 'holding-owner@example.test', emailVerified: true },
  membership: { organizationId: 'org-holding', role: 'owner', organizationStatus: 'active' },
});

const staffCtx = (tenantId: string): Ctx => {
  const identity: Identity = {
    userId: 'holding-owner', email: 'holding-owner@example.test', name: 'Owner', emailVerified: true, image: null,
    tenantAccess: 'staff', tenantId, tenantSlug: tenantId, tenantName: tenantId, staffRole: 'owner', staffGrantSource: 'direct',
    memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: null,
  };
  return { identity };
};

const unexpectedTransport = async (): Promise<never> => {
  throw new Error('Issuing must not call KSeF');
};

describe('organization invoicing over the database', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Db;
  let next = 0;
  const invoicePools: pg.Pool[] = [];

  const sourceDeps = (): WorkspaceInvoicingSourceDeps => ({
    workspaceInvoicingSources: createWorkspaceInvoicingSourceRepository(db),
    secretCrypto: crypto,
    clock: { nowIso: () => at },
    ids: { nextId: () => `id-${String(++next)}` },
  });

  const invoiceDeps = (target: Db = db): InvoiceDeps => {
    const configSources = createEffectiveTenantConfigReader(target);
    const tenantSecrets = createTenantSecretRepository(target);
    return {
      invoices: createInvoiceRepository(target),
      invoicing: createFakeInvoicing(),
      orderDetails: createOrderRepository(target),
      tenants: createTenantRepository(target),
      tenantSecrets,
      secretCrypto: crypto,
      configSources,
      ids: { nextId: () => globalThis.crypto.randomUUID() },
      clock: { nowIso: () => at },
      crossBorder: null,
      ksef: {
        environment: 'production',
        credentials: createEffectiveKsefCredentialResolver(configSources, crypto),
        numbers: createKsefNumberRepository(target),
        artifacts: createFiscalArtifactRepository(target),
        hash: createContentHash(),
        validator: { validate: async () => ok(undefined) },
        client: {
          validateCredentials: unexpectedTransport, openSession: unexpectedTransport, submitInvoice: unexpectedTransport,
          listSessionInvoices: unexpectedTransport, getInvoiceStatus: unexpectedTransport, downloadUpo: unexpectedTransport,
          verifyDuplicateOriginal: unexpectedTransport, closeSession: unexpectedTransport,
        },
      },
    };
  };

  const switchTo = (tenantId: string, source: 'organization' | 'workspace', series?: string) =>
    switchOrganizationWorkspaceInvoicingSource(octx(), { organizationId: 'org-holding', tenantId, source, ...(series === undefined ? {} : { series }) }, sourceDeps());

  const allocate = (tenantId: string, index: number, source: 'organization' | 'workspace') =>
    createKsefNumberRepository(db).allocate(tenantId, {
      orderId: orderId(tenantId, index), invoiceType: 'VAT', environment: 'production', year: 2026, allocatedAt: at, source,
    });

  const p2Of = (result: Awaited<ReturnType<typeof allocate>>): string => {
    if (!result.ok) throw new Error(result.error.message);
    return result.value.p2;
  };

  beforeAll(async () => {
    database = await createTestDatabase('together_org_invoicing_test', databaseUrl);
    db = database.db;
    await db.insert(organizations).values({
      id: 'org-holding', slug: 'holding', name: 'Holding', status: 'active', maxWorkspaces: 10, createdAt: at, updatedAt: at,
      legalName: 'Acme Holding', legalAddress: 'Holding Street 2, 00-002 Warsaw', invoicingProvider: 'ksef', ksefSubmissionMode: 'automatic',
    });
    await db.insert(organizations).values({ id: 'org-empty', slug: 'empty', name: 'Empty', status: 'active', maxWorkspaces: 10, createdAt: at, updatedAt: at });
    await db.insert(organizationMembers).values([
      { id: 'holding-owner-member', organizationId: 'org-holding', userId: 'holding-owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
      { id: 'empty-owner-member', organizationId: 'org-empty', userId: 'holding-owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
    ]);
    await db.insert(organizationSecrets).values([['ksef.token', 'organization-token'], ['ksef.contextNip', organizationNip]].map(([key, value]) => ({
      id: `org-holding-${String(key)}`, organizationId: 'org-holding', key: String(key), ...crypto.encrypt(String(value)), maskedPreview: '***', updatedAt: at,
    })));
    for (const workspace of WORKSPACES) {
      await db.insert(tenants).values({
        id: workspace, slug: workspace, name: workspace, createdAt: at,
        organizationId: workspace === 'solo' ? null : 'org-holding',
        invoicingProvider: 'ksef', ksefSubmissionMode: 'automatic', invoiceVatRatePercent: 23,
        invoiceSellerName: `${workspace} workspace`, invoiceSellerAddress: 'Workspace Street 1, 00-001 Warsaw',
      });
      await db.insert(tenantAdmins).values({ id: `${workspace}-owner`, tenantId: workspace, userId: 'holding-owner', role: 'owner' });
      await createTenantSecretRepository(db).upsert(workspace, {
        id: `${workspace}-ksef-token`, tenantId: workspace, key: 'ksef.token', ...crypto.encrypt('workspace-token'), maskedPreview: '***', updatedAt: at,
      });
      await createTenantSecretRepository(db).upsert(workspace, {
        id: `${workspace}-ksef-nip`, tenantId: workspace, key: 'ksef.contextNip', ...crypto.encrypt(workspaceNip), maskedPreview: '***', updatedAt: at,
      });
      await db.insert(members).values({ id: `${workspace}-buyer`, tenantId: workspace, userId: `${workspace}-buyer`, email: 'buyer@example.test', createdAt: at });
      await db.insert(products).values({ id: `${workspace}-course`, tenantId: workspace, type: 'course', slug: 'course', title: 'Course', description: '', priceCents: 7900, currency: 'PLN', createdAt: at });
      await db.insert(orders).values(Array.from({ length: ORDERS_PER_WORKSPACE }, (_, index) => ({
        id: orderId(workspace, index + 1), tenantId: workspace, memberId: `${workspace}-buyer`, productId: `${workspace}-course`,
        kind: 'one_time' as const, status: 'paid' as const, amountCents: 7900, currency: 'PLN', provider: 'simulated' as const, createdAt: at,
      })));
    }
  }, 60_000);

  afterAll(async () => {
    for (const pool of invoicePools) await pool.end();
    await database?.close();
  });

  it('numbers a standalone workspace FV/<year>/<number> as before', async () => {
    expect(p2Of(await allocate('solo', 1, 'workspace'))).toBe('FV/2026/000001');
    expect(p2Of(await allocate('acme', 1, 'workspace'))).toBe('FV/2026/000001');
  });

  it('refuses an organization without a usable invoicing configuration before writing', async () => {
    await db.update(tenants).set({ organizationId: 'org-empty' }).where(eq(tenants.id, 'solo'));
    expect(await switchOrganizationWorkspaceInvoicingSource(
      { ...octx(), membership: { organizationId: 'org-empty', role: 'owner', organizationStatus: 'active' } },
      { organizationId: 'org-empty', tenantId: 'solo', source: 'organization' }, sourceDeps(),
    )).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'organization_invoicing_unconfigured' } } });
    await db.update(tenants).set({ organizationId: null }).where(eq(tenants.id, 'solo'));
    expect(await db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, 'solo'))).toEqual([]);
    expect(await db.select().from(ksefInvoiceSeries)).toEqual([]);
  });

  it('cuts acme and studio over to their own series with audit events', async () => {
    expect(await switchTo('acme', 'organization')).toEqual(ok({ changed: true, source: 'organization', series: 'ACME' }));
    expect(await switchTo('studio', 'organization')).toEqual(ok({ changed: true, source: 'organization', series: 'STUDIO' }));
    expect(await switchTo('acme', 'organization')).toEqual(ok({ changed: false, source: 'organization', series: 'ACME' }));
    const events = await db.select().from(organizationAuditEvents).where(eq(organizationAuditEvents.subjectTenantId, 'acme'));
    expect(events.map((event) => [event.kind, event.data])).toEqual(expect.arrayContaining([
      ['config_source.changed', { group: 'invoicing', from: 'workspace', to: 'organization' }],
      ['invoicing.series_cutover', { series: 'ACME', numbering: 'FV/ACME/<year>/<number>' }],
    ]));
    expect(await db.select({ reason: tenantAuditEvents.reason }).from(tenantAuditEvents).where(eq(tenantAuditEvents.tenantId, 'acme')))
      .toEqual([{ reason: 'invoicing:workspace->organization' }]);
  });

  it('refuses a series another workspace holds and a second series for the same workspace', async () => {
    expect(await switchTo('akademia', 'organization', 'acme')).toMatchObject({ ok: false, error: { details: { reason: 'invoice_series_taken' } } });
    expect(await db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, 'akademia'))).toEqual([]);
    expect(await switchTo('acme', 'organization', 'other')).toMatchObject({ ok: false, error: { details: { reason: 'invoice_series_fixed' } } });
  });

  it('allocates collision-free numbers across workspaces sharing the organization NIP under concurrency', async () => {
    const settled = await Promise.all([2, 3, 4, 5, 6, 7, 8, 9, 10, 11].flatMap((index) => [
      allocate('acme', index, 'organization'),
      allocate('studio', index, 'organization'),
    ]));
    const numbers = settled.map(p2Of);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(numbers.filter((p2) => p2.startsWith('FV/ACME/2026/'))).toHaveLength(10);
    expect(numbers.filter((p2) => p2.startsWith('FV/STUDIO/2026/'))).toHaveLength(10);
    expect(numbers).not.toContain('FV/2026/000001');
    expect(numbers).toContain('FV/ACME/2026/000002');
    expect(numbers).toContain('FV/STUDIO/2026/000001');
  });

  it('refuses an allocation prepared under another source', async () => {
    expect(await allocate('acme', 12, 'workspace')).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'configuration_changed' } } });
    expect(await allocate('solo', 12, 'organization')).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'configuration_changed' } } });
  });

  it('issues with the organization NIP, legal details and series, and holds the switch while the submission is queued', async () => {
    const issued = await requestInvoice(staffCtx('akademia'), orderId('akademia', 1), invoiceDeps());
    expect(issued).toMatchObject({ ok: true, value: { ksef: { contextNip: workspaceNip, sellerName: 'akademia workspace', p2: 'FV/2026/000001' } } });
    await db.update(ksefSubmissionJobs).set({ status: 'completed' }).where(eq(ksefSubmissionJobs.tenantId, 'akademia'));
    expect(await switchTo('akademia', 'organization')).toEqual(ok({ changed: true, source: 'organization', series: 'AKADEMIA' }));
    const inherited = await requestInvoice(staffCtx('akademia'), orderId('akademia', 2), invoiceDeps());
    expect(inherited).toMatchObject({ ok: true, value: {
      invoiceNumber: 'FV/AKADEMIA/2026/000002',
      ksef: { contextNip: organizationNip, sellerName: 'Acme Holding', sellerAddress: 'Holding Street 2, 00-002 Warsaw', state: 'queued' },
    } });
    expect(await switchTo('akademia', 'workspace')).toMatchObject({ ok: false, error: { details: { reason: 'ksef_submission_in_progress' } } });
    expect(await restoreWorkspaceInvoicingSource(staffCtx('akademia'), { source: 'workspace' }, sourceDeps()))
      .toMatchObject({ ok: false, error: { details: { reason: 'ksef_submission_in_progress' } } });
    await db.update(organizations).set({ status: 'suspended' }).where(eq(organizations.id, 'org-holding'));
    try {
      const ksefDeps = invoiceDeps().ksef;
      if (ksefDeps === undefined) throw new Error('Expected KSeF deps');
      const dispatched = await dispatchKsefJob({
        jobs: createKsefSubmissionJobRepository(db),
        invoices: createInvoiceRepository(db),
        artifacts: createFiscalArtifactRepository(db),
        credentials: ksefDeps.credentials,
        ksef: {
          validateCredentials: async () => ok({ diagnostic: 'ok' }),
          openSession: async () => { throw new Error('Suspended organization must not open a KSeF session'); },
          submitInvoice: async () => ok({ invoiceReference: 'ref-1' }),
          listSessionInvoices: async () => ok([]),
          getInvoiceStatus: async () => ok({
            code: 200, description: 'OK', details: [], extensions: {},
            ksefNumber: null, acquisitionAt: null, invoicingAt: null, permanentStorageAt: null,
          }),
          downloadUpo: async () => ok('<UPO/>'),
          verifyDuplicateOriginal: async () => ok(true),
          closeSession: async () => ok(undefined),
        },
        hash: createContentHash(),
        ids: { nextId: () => 'id-dispatch' },
        clock: { nowIso: () => '2026-12-18T11:00:00.000Z' },
        retry: { baseMs: 1000, capMs: 60_000, jitter: () => 0 },
        logger: { warn: () => undefined },
      });
      expect(dispatched).toMatchObject({ ok: true, value: { processed: true } });
      const [waitingJob] = await db.select().from(ksefSubmissionJobs)
        .where(and(eq(ksefSubmissionJobs.tenantId, 'akademia'), eq(ksefSubmissionJobs.status, 'queued')));
      expect(waitingJob).toMatchObject({ status: 'queued' });
      expect(waitingJob?.lastError).toContain('suspended');
      expect(await restoreWorkspaceInvoicingSource(staffCtx('akademia'), { source: 'workspace' }, sourceDeps()))
        .toMatchObject({ ok: false, error: { details: { reason: 'ksef_submission_in_progress' } } });
    } finally {
      await db.update(organizations).set({ status: 'active' }).where(eq(organizations.id, 'org-holding'));
    }
    await db.update(ksefSubmissionJobs).set({ status: 'completed' }).where(eq(ksefSubmissionJobs.tenantId, 'akademia'));
    expect(await restoreWorkspaceInvoicingSource(staffCtx('akademia'), { source: 'workspace' }, sourceDeps()))
      .toEqual(ok({ changed: true, source: 'workspace', series: 'AKADEMIA' }));
    expect(await getWorkspaceInvoicingSource(staffCtx('akademia'), sourceDeps())).toEqual(ok({
      organization: { slug: 'holding', name: 'Holding' },
      source: 'workspace',
      series: 'AKADEMIA',
      workspaceConfigured: true,
      effectiveConfigured: true,
    }));
    expect(await requestInvoice(staffCtx('akademia'), orderId('akademia', 3), invoiceDeps())).toMatchObject({ ok: true, value: {
      invoiceNumber: 'FV/AKADEMIA/2026/000003', ksef: { contextNip: workspaceNip, sellerName: 'akademia workspace' },
    } });
  });

  it('keeps the series and the sequence across a switch back and forth', async () => {
    await db.update(ksefSubmissionJobs).set({ status: 'completed' }).where(eq(ksefSubmissionJobs.tenantId, 'akademia'));
    expect(await switchTo('akademia', 'organization', 'akademia')).toEqual(ok({ changed: true, source: 'organization', series: 'AKADEMIA' }));
    expect(p2Of(await allocate('akademia', 4, 'organization'))).toBe('FV/AKADEMIA/2026/000004');
    expect(await db.select().from(ksefInvoiceSeries).where(eq(ksefInvoiceSeries.tenantId, 'akademia'))).toHaveLength(1);
  });

  it('serializes a cutover with concurrent allocations and preserves the reserved series after switching back to workspace', async () => {
    const indexes = Array.from({ length: 10 }, (_, index) => index + 13);
    const [switched, ...allocations] = await Promise.all([
      switchTo('studio', 'workspace'),
      ...indexes.map((index) => allocate('studio', index, 'organization')),
    ]);
    expect(switched).toEqual(ok({ changed: true, source: 'workspace', series: 'STUDIO' }));
    for (const allocation of allocations) {
      if (allocation.ok) expect(allocation.value.p2).toMatch(/^FV\/STUDIO\/2026\/\d{6}$/);
      else expect(allocation.error).toMatchObject({ code: 'conflict', details: { reason: 'configuration_changed' } });
    }
    const studio = await db.select({ p2: ksefNumberAllocations.p2 }).from(ksefNumberAllocations)
      .where(eq(ksefNumberAllocations.tenantId, 'studio'));
    expect(new Set(studio.map((row) => row.p2)).size).toBe(studio.length);
    const afterRestore = p2Of(await allocate('studio', 23, 'workspace'));
    expect(afterRestore).toMatch(/^FV\/STUDIO\/2026\/\d{6}$/);
    expect(afterRestore).not.toMatch(/^FV\/2026\/\d{6}$/);
    const cutovers = await db.select().from(organizationAuditEvents)
      .where(and(eq(organizationAuditEvents.subjectTenantId, 'studio'), eq(organizationAuditEvents.kind, 'invoicing.series_cutover')));
    expect(cutovers.at(-1)?.data).toEqual({ series: 'STUDIO', numbering: 'FV/STUDIO/<year>/<number>' });
  });

  it('keeps every organization-series number unique across the whole database', async () => {
    const rows = await db.select({ p2: ksefNumberAllocations.p2 }).from(ksefNumberAllocations);
    const seriesNumbers = rows.filter((row) => row.p2.split('/').length === 4).map((row) => row.p2);
    expect(new Set(seriesNumbers).size).toBe(seriesNumbers.length);
  });

  it('isolates cross-organization reads and writes in the repository', async () => {
    const repository = createWorkspaceInvoicingSourceRepository(db);
    expect(await repository.readInOrganization('acme', 'org-empty')).toBeNull();
    expect(await repository.readInOrganization('solo', 'org-holding')).toBeNull();
    const before = await db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, 'acme'));
    expect(await switchOrganizationWorkspaceInvoicingSource(
      { ...octx(), membership: { organizationId: 'org-empty', role: 'owner', organizationStatus: 'active' } },
      { organizationId: 'org-empty', tenantId: 'acme', source: 'workspace' },
      sourceDeps(),
    )).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await db.select().from(tenantConfigSources).where(eq(tenantConfigSources.tenantId, 'acme'))).toEqual(before);
  });

  it('inherits manual KSeF submission mode and iFirma credentials without falling back to workspace secrets', async () => {
    await db.update(organizations).set({ ksefSubmissionMode: 'manual' }).where(eq(organizations.id, 'org-holding'));
    const held = await requestInvoice(staffCtx('akademia'), orderId('akademia', 5), invoiceDeps());
    expect(held).toMatchObject({ ok: true, value: { status: 'requested', ksef: { state: 'held', contextNip: organizationNip, sellerName: 'Acme Holding' } } });
    const sent = await sendInvoice(staffCtx('akademia'), orderId('akademia', 5), invoiceDeps());
    expect(sent).toMatchObject({ ok: true, value: { invoiceNumber: 'FV/AKADEMIA/2026/000005', ksef: { state: 'queued', contextNip: organizationNip } } });
    await db.update(ksefSubmissionJobs).set({ status: 'completed' }).where(eq(ksefSubmissionJobs.tenantId, 'akademia'));

    await db.insert(organizationSecrets).values([
      { id: 'org-holding-ifirma-key', organizationId: 'org-holding', key: 'ifirma.invoiceApiKey', ...crypto.encrypt('org-ifirma-key'), maskedPreview: '••••-key', updatedAt: at },
      { id: 'org-holding-ifirma-user', organizationId: 'org-holding', key: 'ifirma.username', ...crypto.encrypt('org-ifirma-user'), maskedPreview: '••••user', updatedAt: at },
    ]);
    await createTenantSecretRepository(db).upsert('akademia', {
      id: 'akademia-ifirma-key', tenantId: 'akademia', key: 'ifirma.invoiceApiKey', ...crypto.encrypt('ws-ifirma-key'), maskedPreview: '••••-key', updatedAt: at,
    });
    await createTenantSecretRepository(db).upsert('akademia', {
      id: 'akademia-ifirma-user', tenantId: 'akademia', key: 'ifirma.username', ...crypto.encrypt('ws-ifirma-user'), maskedPreview: '••••user', updatedAt: at,
    });
    await db.update(organizations).set({ invoicingProvider: 'ifirma', ksefSubmissionMode: 'automatic' }).where(eq(organizations.id, 'org-holding'));
    const seenConfigs: Array<{ invoiceApiKey: string; username: string }> = [];
    const baseDeps = invoiceDeps();
    const ifirmaDeps: InvoiceDeps = {
      ...baseDeps,
      invoicing: {
        ...baseDeps.invoicing,
        testConnection: async ({ config }) => { seenConfigs.push(config); return ok({ ok: true, diagnostic: 'ok' }); },
        issueInvoice: async (input) => {
          seenConfigs.push(input.config);
          return ok({ status: 'issued', providerInvoiceId: 'ifirma-1', invoiceNumber: 'IF/2026/1', pdfUrl: null });
        },
      },
    };
    expect(await testIfirmaConnection(staffCtx('akademia'), ifirmaDeps)).toEqual(ok({ ok: true, diagnostic: 'ok' }));
    const ifirmaIssued = await requestInvoice(staffCtx('akademia'), orderId('akademia', 6), ifirmaDeps);
    expect(ifirmaIssued).toMatchObject({ ok: true, value: { provider: 'ifirma', invoiceNumber: 'IF/2026/1' } });
    expect(seenConfigs).toEqual([
      { invoiceApiKey: 'org-ifirma-key', username: 'org-ifirma-user' },
      { invoiceApiKey: 'org-ifirma-key', username: 'org-ifirma-user' },
    ]);

    expect(await switchTo('akademia', 'workspace')).toMatchObject({
      ok: false, error: { code: 'conflict', details: { reason: 'ifirma_invoices_present' } },
    });
    expect(await restoreWorkspaceInvoicingSource(staffCtx('akademia'), { source: 'workspace' }, sourceDeps())).toMatchObject({
      ok: false, error: { code: 'conflict', details: { reason: 'ifirma_invoices_present' } },
    });

    await db.update(organizations).set({ status: 'suspended' }).where(eq(organizations.id, 'org-holding'));
    expect(await requestInvoice(staffCtx('akademia'), orderId('akademia', 7), ifirmaDeps)).toMatchObject({
      ok: false, error: { code: 'forbidden' },
    });
    expect(await testIfirmaConnection(staffCtx('akademia'), ifirmaDeps)).toMatchObject({
      ok: false, error: { code: 'forbidden' },
    });
    if (!ifirmaIssued.ok) throw new Error('Expected iFirma invoice');
    expect(await downloadInvoice(staffCtx('akademia'), ifirmaIssued.value.id, ifirmaDeps)).toMatchObject({
      ok: false, error: { code: 'forbidden' },
    });
    expect(await refreshInvoiceStatus(staffCtx('akademia'), ifirmaIssued.value.id, ifirmaDeps)).toMatchObject({
      ok: false, error: { code: 'forbidden' },
    });
    expect(seenConfigs).toHaveLength(2);

    await db.update(organizations).set({ invoicingProvider: 'ksef' }).where(eq(organizations.id, 'org-holding'));
    expect(await requestInvoice(staffCtx('acme'), orderId('acme', 12), invoiceDeps())).toMatchObject({
      ok: false, error: { code: 'forbidden' },
    });
    expect(await previewKsefInvoice(staffCtx('acme'), orderId('acme', 12), invoiceDeps())).toMatchObject({
      ok: false, error: { code: 'forbidden' },
    });
    expect(await testKsefConnection(staffCtx('acme'), invoiceDeps())).toMatchObject({
      ok: false, error: { code: 'forbidden' },
    });
    expect(await getWorkspaceInvoicingSource(staffCtx('acme'), sourceDeps())).toMatchObject({
      ok: true, value: { source: 'organization', series: 'ACME', workspaceConfigured: true, effectiveConfigured: false },
    });
    expect(await requestInvoice(staffCtx('studio'), orderId('studio', 24), invoiceDeps())).toMatchObject({
      ok: true, value: { invoiceNumber: expect.stringMatching(/^FV\/STUDIO\/2026\/\d{6}$/), ksef: { contextNip: workspaceNip } },
    });

    expect(await switchTo('acme', 'workspace')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await restoreWorkspaceInvoicingSource(staffCtx('acme'), { source: 'workspace' }, sourceDeps()))
      .toEqual(ok({ changed: true, source: 'workspace', series: 'ACME' }));

    await db.update(organizations).set({ status: 'active', invoicingProvider: 'ifirma' }).where(eq(organizations.id, 'org-holding'));
    await db.delete(organizationSecrets).where(and(eq(organizationSecrets.organizationId, 'org-holding'), eq(organizationSecrets.key, 'ifirma.invoiceApiKey')));
    expect(await testIfirmaConnection(staffCtx('akademia'), ifirmaDeps)).toMatchObject({ ok: false, error: { code: 'integration_not_configured' } });
    await db.update(organizations).set({ invoicingProvider: 'ksef' }).where(eq(organizations.id, 'org-holding'));
  });

  it('refuses switching to organization invoicing when historical workspace iFirma invoices exist, while allowing failed pre-provider attempts', async () => {
    await db.insert(invoices).values({
      id: 'studio-failed-pre-provider',
      tenantId: 'studio',
      orderId: orderId('studio', 22),
      status: 'failed',
      provider: 'ifirma',
      providerInvoiceId: null,
      invoiceNumber: null,
      pdfUrl: null,
      error: 'billing_details_incomplete',
      issuedAt: null,
      createdAt: at,
    });
    await db.update(ksefSubmissionJobs).set({ status: 'completed' }).where(eq(ksefSubmissionJobs.tenantId, 'studio'));
    expect(await switchTo('studio', 'organization')).toEqual(ok({ changed: true, source: 'organization', series: 'STUDIO' }));
    expect(await switchTo('studio', 'workspace')).toEqual(ok({ changed: true, source: 'workspace', series: 'STUDIO' }));

    await db.insert(invoices).values({
      id: 'studio-ifirma-issued',
      tenantId: 'studio',
      orderId: orderId('studio', 21),
      status: 'issued',
      provider: 'ifirma',
      providerInvoiceId: 'ws-ifirma-99',
      invoiceNumber: 'IF/WS/2026/99',
      pdfUrl: null,
      error: null,
      issuedAt: at,
      createdAt: at,
    });
    expect(await switchTo('studio', 'organization')).toMatchObject({
      ok: false, error: { code: 'conflict', details: { reason: 'ifirma_invoices_present' } },
    });
  });

  it('keeps two workspaces that restored workspace invoicing collision-free even when sharing the same NIP', async () => {
    const [acmeResult, studioResult] = await Promise.all([
      allocate('acme', 20, 'workspace'),
      allocate('studio', 20, 'workspace'),
    ]);
    const acmeP2 = p2Of(acmeResult);
    const studioP2 = p2Of(studioResult);
    expect(acmeP2).toMatch(/^FV\/ACME\/2026\/\d{6}$/);
    expect(studioP2).toMatch(/^FV\/STUDIO\/2026\/\d{6}$/);
    expect(acmeP2).not.toBe(studioP2);
  });

  it('never mixes provider/settings and secrets from different sources during concurrent switches', async () => {
    await db.insert(organizationSecrets).values([
      { id: 'org-holding-ifirma-key-race', organizationId: 'org-holding', key: 'ifirma.invoiceApiKey', ...crypto.encrypt('org-ifirma-key'), maskedPreview: '••••-key', updatedAt: at },
    ]).onConflictDoNothing();
    await createTenantSecretRepository(db).upsert('acme', {
      id: 'acme-ifirma-key', tenantId: 'acme', key: 'ifirma.invoiceApiKey', ...crypto.encrypt('ws-ifirma-key'), maskedPreview: '••••-key', updatedAt: at,
    });
    await createTenantSecretRepository(db).upsert('acme', {
      id: 'acme-ifirma-user', tenantId: 'acme', key: 'ifirma.username', ...crypto.encrypt('ws-ifirma-user'), maskedPreview: '••••user', updatedAt: at,
    });
    const reader = createEffectiveTenantConfigReader(db);
    for (let iteration = 0; iteration < 12; iteration++) {
      const [snapshot] = await Promise.all([
        reader.readInvoicing('acme'),
        db.insert(tenantConfigSources).values({
          tenantId: 'acme', configGroup: 'invoicing', source: 'organization', updatedAt: at, updatedByUserId: 'holding-owner',
        }).onConflictDoNothing(),
      ]);
      const tokenEnvelope = snapshot.secrets['ksef.token'];
      const nipEnvelope = snapshot.secrets['ksef.contextNip'];
      const ifirmaKeyEnvelope = snapshot.secrets['ifirma.invoiceApiKey'];
      const ifirmaUserEnvelope = snapshot.secrets['ifirma.username'];
      if (tokenEnvelope === undefined || nipEnvelope === undefined || ifirmaKeyEnvelope === undefined || ifirmaUserEnvelope === undefined) {
        throw new Error('Expected complete atomic secrets');
      }
      const token = crypto.decrypt(tokenEnvelope);
      const nip = crypto.decrypt(nipEnvelope);
      const ifirmaKey = crypto.decrypt(ifirmaKeyEnvelope);
      const ifirmaUser = crypto.decrypt(ifirmaUserEnvelope);
      if (snapshot.source === 'organization') {
        expect(snapshot.organizationSettings?.legalName).toBe('Acme Holding');
        expect(token).toEqual(ok('organization-token'));
        expect(nip).toEqual(ok(organizationNip));
        expect(ifirmaKey).toEqual(ok('org-ifirma-key'));
        expect(ifirmaUser).toEqual(ok('org-ifirma-user'));
      } else {
        expect(snapshot.organizationSettings).toBeNull();
        expect(token).toEqual(ok('workspace-token'));
        expect(nip).toEqual(ok(workspaceNip));
        expect(ifirmaKey).toEqual(ok('ws-ifirma-key'));
        expect(ifirmaUser).toEqual(ok('ws-ifirma-user'));
      }
      await db.delete(tenantConfigSources).where(and(eq(tenantConfigSources.tenantId, 'acme'), eq(tenantConfigSources.configGroup, 'invoicing')));
    }
  });

  it.each(['before', 'after'] as const)('serializes a reservation arriving %s the final exposure read with the invoice freeze', async (boundary) => {
    const tenantId = `freeze-registration-${boundary}`;
    const enabled = { ...CROSS_BORDER_VAT_DISABLED, enabled: true, ossRegistered: true, vatUeRegistered: true };
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', createdAt: at, invoicingProvider: 'ksef', ksefSubmissionMode: 'automatic', invoiceVatRatePercent: 23, invoiceSellerName: 'Example Seller', invoiceSellerAddress: 'Seller Street 1', crossBorderVat: { ...enabled, enabled: false } });
    for (const [key, value] of [['ksef.token', 'workspace-token'], ['ksef.contextNip', workspaceNip]] as const) {
      await createTenantSecretRepository(db).upsert(tenantId, { id: `${tenantId}-${key}`, tenantId, key, ...crypto.encrypt(value), maskedPreview: '***', updatedAt: at });
    }
    await db.insert(members).values({ id: `${tenantId}-buyer`, tenantId, userId: `${tenantId}-buyer`, email: 'buyer@example.test', createdAt: at });
    await db.insert(products).values({ id: `${tenantId}-product`, tenantId, type: 'digital_download', slug: 'download', title: 'Download', description: '', priceCents: 10_000, currency: 'PLN', createdAt: at });
    const sold = (suffix: string, paidAt: string) => orderSchema.parse({
      id: `${tenantId}-${suffix}`, tenantId, memberId: `${tenantId}-buyer`, productId: `${tenantId}-product`, priceId: null, kind: 'one_time', status: 'paid', amountCents: 10_000, currency: 'PLN', provider: 'simulated', providerObjectIds: { paymentIntent: suffix }, couponId: null, discountCents: 0, createdAt: paidAt, paidAt,
      billing: { nip: null, companyName: '', address: 'Example Street 1', postalCode: '10115', city: 'Berlin', country: 'DE' },
      lines: [{ productId: `${tenantId}-product`, name: 'Download', productType: 'digital_download', quantity: 1, grossCents: 10_000, netCents: 8130, vatCents: 1870, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 }],
    });
    const earlier = sold('earlier', '2027-01-01T10:00:00.000Z');
    const later = sold('later', '2027-01-02T10:00:00.000Z');
    await db.insert(orders).values([earlier, later]);
    const dependencies = invoiceDeps();
    const decisions = createOrderVatDecisionRepository(db);
    dependencies.crossBorder = { settings: createTenantRepository(db), decisions, exchangeRates: { midRateBefore: unexpectedTransport }, vies: { checkVatNumber: unexpectedTransport }, paymentCountry: { cardCountry: async () => 'DE' } };
    let entered = () => {};
    let release = () => {};
    const paused = new Promise<void>((resolve) => { entered = resolve; });
    const resumed = new Promise<void>((resolve) => { release = resolve; });
    if (dependencies.ksef === undefined) throw new Error('Missing KSeF dependencies');
    if (boundary === 'before') dependencies.ksef.validator = { validate: async () => { entered(); await resumed; return ok(undefined); } };
    else {
      const lockOrder = dependencies.invoices.withInvoiceOrderLock;
      if (lockOrder === undefined) throw new Error('Missing order lock');
      dependencies.invoices.withInvoiceOrderLock = (workspace, orderId, work) => lockOrder(workspace, orderId, async (locked) => {
        if (locked.crossBorder === undefined) throw new Error('Missing transaction-bound VAT repositories');
        const bound = locked.crossBorder.decisions;
        let finalRead = false;
        return work({ ...locked, crossBorder: { ...locked.crossBorder, decisions: {
          ...bound,
          withOssThresholdLock: async (scopedWorkspace, mode, freeze) => bound.withOssThresholdLock(scopedWorkspace, mode, async () => {
            finalRead = true;
            try { return await freeze(); } finally { finalRead = false; }
          }),
          hasOssRegistrationExposure: async (scopedWorkspace, mode) => {
            const exposed = await bound.hasOssRegistrationExposure(scopedWorkspace, mode);
            if (finalRead) { entered(); await resumed; }
            return exposed;
          },
        } } });
      });
    }
    const running = requestInvoice(staffCtx(tenantId), later.id, dependencies);
    let reservation: Promise<unknown> | undefined;
    try {
      await paused;
      expect(await decisions.hasOssRegistrationExposure(tenantId, 'live')).toBe(false);
      reservation = decisions.decide(tenantId, { orderId: earlier.id, mode: 'live', taxYear: 2027, taxPointDate: '2027-01-01', readThresholdTotals: false }, () => ok({
        orderId: earlier.id, mode: 'live', status: 'pending', decidedAt: at, taxYear: 2027, taxPointDate: '2027-01-01', buyerCountry: 'DE', deliveryCountry: null, currency: 'PLN', exchangeRate: null, lines: [], thresholdNetPlnCents: 0, thresholdExceeded: false, destinationTaxation: false, settings: enabled, sellerVatExempt: false, pendingReason: null,
        vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null }, evidence: [], flags: [], manualReasons: [], legalBasis: [],
      }));
      if (boundary === 'before') {
        await reservation;
        expect(await decisions.hasOssRegistrationExposure(tenantId, 'live')).toBe(true);
      } else {
        await expect.poll(async () => {
          const waiting = await db.select({ count: sql<number>`count(*)::int` }).from(sql`pg_stat_activity`)
            .where(sql`datname = current_database() and wait_event_type = 'Lock' and wait_event = 'advisory'`);
          return waiting[0]?.count ?? 0;
        }).toBeGreaterThan(0);
        expect(await decisions.hasOssRegistrationExposure(tenantId, 'live')).toBe(false);
      }
    } finally { release(); }
    if (boundary === 'before') {
      expect(await running).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'vat_decision_changed' } } });
      expect(await dependencies.invoices.findCurrentByOrder(tenantId, later.id)).toBeNull();
    } else {
      expect(await running).toMatchObject({ ok: true, value: { status: 'queued' } });
      await reservation;
      expect(await decisions.hasOssRegistrationExposure(tenantId, 'live')).toBe(true);
    }
  });

  it.each([[true, 2027, 10], [false, 2027, 10], [true, 2030, 10], [false, 2030, 10], [true, 2027, 1]] as const)('holds a later invoice behind a reserved OSS election with registration retained %s in %s and pool size %s', async (ossRegistered, year, poolSize) => {
    const tenantId = `reserved-${ossRegistered ? 'registered' : 'ended'}-${String(year)}-${String(poolSize)}`;
    const pool = new pg.Pool({ connectionString: database.url, max: poolSize, connectionTimeoutMillis: 1000 });
    invoicePools.push(pool);
    const target = drizzle(pool, { schema: dbSchema });
    const chosen = { ...CROSS_BORDER_VAT_DISABLED, enabled: true, ossRegistered: true, vatUeRegistered: true };
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', createdAt: at, invoicingProvider: 'ksef', ksefSubmissionMode: 'automatic', invoiceVatRatePercent: 23, invoiceSellerName: 'Example Seller', invoiceSellerAddress: 'Seller Street 1', crossBorderVat: chosen });
    for (const [key, value] of [['ksef.token', 'workspace-token'], ['ksef.contextNip', workspaceNip]] as const) {
      await createTenantSecretRepository(db).upsert(tenantId, { id: `${tenantId}-${key}`, tenantId, key, ...crypto.encrypt(value), maskedPreview: '***', updatedAt: at });
    }
    await db.insert(members).values({ id: `${tenantId}-buyer`, tenantId, userId: `${tenantId}-buyer`, email: 'buyer@example.test', createdAt: at });
    await db.insert(products).values({ id: `${tenantId}-product`, tenantId, type: 'digital_download', slug: 'download', title: 'Download', description: '', priceCents: 10_000, currency: 'PLN', createdAt: at });
    const sold = (suffix: string, paidAt: string) => orderSchema.parse({
      id: `${tenantId}-${suffix}`, tenantId, memberId: `${tenantId}-buyer`, productId: `${tenantId}-product`, priceId: null, kind: 'one_time', status: 'paid', amountCents: 10_000, currency: 'PLN', provider: 'simulated', providerObjectIds: { paymentIntent: suffix }, couponId: null, discountCents: 0, createdAt: paidAt, paidAt,
      billing: { nip: null, companyName: '', address: 'Example Street 1', postalCode: '10115', city: 'Berlin', country: 'DE' },
      lines: [{ productId: `${tenantId}-product`, name: 'Download', productType: 'digital_download', quantity: 1, grossCents: 10_000, netCents: 8130, vatCents: 1870, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 }],
    });
    const first = sold('first', '2027-01-01T10:00:00.000Z');
    const later = sold('later', `${String(year)}-01-02T10:00:00.000Z`);
    const existing = sold('existing', `${String(year)}-01-03T10:00:00.000Z`);
    await db.insert(orders).values([first, later, existing]);
    await db.update(tenants).set({ crossBorderVat: { ...chosen, enabled: false } }).where(eq(tenants.id, tenantId));
    const initial = invoiceDeps(target);
    initial.crossBorder = {
      settings: createTenantRepository(target), decisions: createOrderVatDecisionRepository(target),
      exchangeRates: { midRateBefore: unexpectedTransport }, vies: { checkVatNumber: unexpectedTransport },
      paymentCountry: { cardCountry: async () => 'DE' },
    };
    const frozen = await requestInvoice(staffCtx(tenantId), existing.id, initial);
    if (!frozen.ok) throw new Error(frozen.error.message);
    if (poolSize === 1) {
      expect(pool.totalCount).toBe(1);
      expect(pool.waitingCount).toBe(0);
    }
    await db.update(tenants).set({ crossBorderVat: chosen }).where(eq(tenants.id, tenantId));
    let entered = () => {};
    let release = () => {};
    const paused = new Promise<void>((resolve) => { entered = resolve; });
    const resumed = new Promise<void>((resolve) => { release = resolve; });
    const dependencies = invoiceDeps(target);
    const decisions = createOrderVatDecisionRepository(target);
    dependencies.crossBorder = {
      settings: createTenantRepository(target), decisions,
      exchangeRates: { midRateBefore: unexpectedTransport }, vies: { checkVatNumber: unexpectedTransport },
      paymentCountry: { cardCountry: async (_tenant, _mode, paymentIntent) => { if (paymentIntent === 'first') { entered(); await resumed; } return 'DE'; } },
    };
    const laterDetail = await dependencies.orderDetails.findById(tenantId, later.id);
    const existingDetail = await dependencies.orderDetails.findById(tenantId, existing.id);
    if (laterDetail === null || existingDetail === null) throw new Error('Missing order details');
    const running = requestInvoice(staffCtx(tenantId), first.id, dependencies);
    let blocked: Awaited<ReturnType<typeof requestInvoice>>;
    try {
      await paused;
      expect(await decisions.findByOrder(tenantId, first.id)).toMatchObject({ status: 'pending', pendingReason: null, thresholdNetPlnCents: 0 });
      await db.update(tenants).set({ crossBorderVat: { ...chosen, enabled: false, ossRegistered } }).where(eq(tenants.id, tenantId));
      blocked = await requestInvoice(staffCtx(tenantId), later.id, dependencies);
      expect(await issueAutoInvoiceOnPayment(tenantId, laterDetail, dependencies)).toMatchObject({ status: 'retry' });
    } finally { release(); }
    expect(await running).toMatchObject({ ok: true });
    expect(blocked).toMatchObject({ ok: false, error: { code: 'exchange_rate_unavailable' } });
    expect(await dependencies.invoices.findCurrentByOrder(tenantId, later.id)).toBeNull();
    expect(await decisions.findByOrder(tenantId, later.id)).toMatchObject({ status: 'pending', pendingReason: 'earlier_sale_pending' });
    expect(await issueAutoInvoiceOnPayment(tenantId, existingDetail, dependencies)).toEqual({ status: 'done' });
    expect(await requestInvoice(staffCtx(tenantId), existing.id, dependencies)).toEqual(frozen);
    expect(await dependencies.invoices.findCurrentByOrder(tenantId, existing.id)).toEqual(frozen.value);
    expect(await decisions.findByOrder(tenantId, existing.id)).toBeNull();
    const retry = await requestInvoice(staffCtx(tenantId), later.id, dependencies);
    if (ossRegistered) {
      expect(retry).toMatchObject({ ok: true });
      expect(await decisions.findByOrder(tenantId, later.id)).toMatchObject({ status: 'decided', lines: [{ row: 'E2', vatCents: 1597 }] });
      if (!retry.ok || retry.value.ksef?.xmlArtifactKey == null || dependencies.ksef === undefined) throw new Error('Missing frozen invoice');
      const artifact = await dependencies.ksef.artifacts.findByKey(tenantId, retry.value.ksef.xmlArtifactKey);
      if (artifact === null) throw new Error('Missing frozen XML');
      expect(artifact.content).toContain('<P_14_5>15.97</P_14_5>');
    } else {
      expect(retry).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
      expect(await dependencies.invoices.findCurrentByOrder(tenantId, later.id)).toBeNull();
    }
  });

  it.each(['manual', 'decided'] as const)('refuses an invoice when a %s decision is stored after the preflight read for the same order', async (status) => {
    const tenantId = `same-order-decision-${status}`;
    const settings = { ...CROSS_BORDER_VAT_DISABLED, enabled: false, ossRegistered: false, vatUeRegistered: false };
    await db.insert(tenants).values({
      id: tenantId, slug: tenantId, name: 'Same Order Decision Workspace', createdAt: at, invoicingProvider: 'ksef', ksefSubmissionMode: 'automatic',
      invoiceVatRatePercent: 23, invoiceSellerName: 'Example Seller', invoiceSellerAddress: 'Seller Street 1', crossBorderVat: settings,
    });
    for (const [key, value] of [['ksef.token', 'workspace-token'], ['ksef.contextNip', workspaceNip]] as const) {
      await createTenantSecretRepository(db).upsert(tenantId, { id: `${tenantId}-${key}`, tenantId, key, ...crypto.encrypt(value), maskedPreview: '***', updatedAt: at });
    }
    await db.insert(members).values({ id: `${tenantId}-buyer`, tenantId, userId: `${tenantId}-buyer`, email: 'buyer@example.test', createdAt: at });
    await db.insert(products).values({ id: `${tenantId}-product`, tenantId, type: 'digital_download', slug: 'download', title: 'Download', description: '', priceCents: 10_000, currency: 'PLN', createdAt: at });
    const order = orderSchema.parse({
      id: `${tenantId}-order`, tenantId, memberId: `${tenantId}-buyer`, productId: `${tenantId}-product`, priceId: null,
      kind: 'one_time', status: 'paid', amountCents: 10_000, currency: 'PLN', provider: 'simulated', providerObjectIds: { paymentIntent: 'same-order' },
      couponId: null, discountCents: 0, createdAt: '2027-01-02T10:00:00.000Z', paidAt: '2027-01-02T10:00:00.000Z',
      billing: { nip: null, companyName: '', address: 'Example Street 1', postalCode: '10115', city: 'Berlin', country: 'DE' },
      lines: [{ productId: `${tenantId}-product`, name: 'Download', productType: 'digital_download', quantity: 1, grossCents: 10_000, netCents: 8130, vatCents: 1870, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 }],
    });
    await db.insert(orders).values(order);
    const dependencies = invoiceDeps();
    const decisions = createOrderVatDecisionRepository(db);
    dependencies.crossBorder = {
      settings: createTenantRepository(db), decisions, exchangeRates: { midRateBefore: unexpectedTransport },
      vies: { checkVatNumber: unexpectedTransport }, paymentCountry: { cardCountry: async () => 'DE' },
    };
    const baseLock = dependencies.invoices.withInvoiceOrderLock;
    if (baseLock === undefined) throw new Error('Missing order lock');
    let entered = () => {};
    let release = () => {};
    const orderLockEntered = new Promise<void>((resolve) => { entered = resolve; });
    const releaseOrderLock = new Promise<void>((resolve) => { release = resolve; });
    dependencies.invoices.withInvoiceOrderLock = async (workspace, orderId, work) => {
      entered();
      await releaseOrderLock;
      return baseLock(workspace, orderId, work);
    };
    const running = requestInvoice(staffCtx(tenantId), order.id, dependencies);
    await orderLockEntered;
    await decisions.decide(tenantId, {
      orderId: order.id, mode: 'live', taxYear: 2027, taxPointDate: '2027-01-02', readThresholdTotals: false,
    }, () => ok({
      orderId: order.id, mode: 'live', status, decidedAt: at, taxYear: 2027, taxPointDate: '2027-01-02', buyerCountry: 'DE',
      deliveryCountry: null, currency: 'PLN', exchangeRate: null, lines: [], thresholdNetPlnCents: 100, thresholdExceeded: false,
      destinationTaxation: false, settings, sellerVatExempt: false, pendingReason: null,
      vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null },
      evidence: [], flags: [], manualReasons: [], legalBasis: [],
    }));
    release();
    expect(await running).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'vat_decision_changed' } } });
    expect(await dependencies.invoices.findCurrentByOrder(tenantId, order.id)).toBeNull();
  });

  it('refuses an invoice when a destination choice commits after the preflight read', async () => {
    const tenantId = 'destination-choice-race';
    const choiceSettings = { ...CROSS_BORDER_VAT_DISABLED, enabled: false, destinationTaxationChosen: true, ossRegistered: true, vatUeRegistered: true };
    const initialSettings = { ...choiceSettings, destinationTaxationChosen: false };
    await db.insert(tenants).values({
      id: tenantId, slug: tenantId, name: 'Destination Choice Workspace', createdAt: at, invoicingProvider: 'ksef', ksefSubmissionMode: 'automatic',
      invoiceVatRatePercent: 23, invoiceSellerName: 'Example Seller', invoiceSellerAddress: 'Seller Street 1', crossBorderVat: initialSettings,
    });
    for (const [key, value] of [['ksef.token', 'workspace-token'], ['ksef.contextNip', workspaceNip]] as const) {
      await createTenantSecretRepository(db).upsert(tenantId, { id: `${tenantId}-${key}`, tenantId, key, ...crypto.encrypt(value), maskedPreview: '***', updatedAt: at });
    }
    await db.insert(members).values({ id: `${tenantId}-buyer`, tenantId, userId: `${tenantId}-buyer`, email: 'buyer@example.test', createdAt: at });
    await db.insert(products).values({ id: `${tenantId}-product`, tenantId, type: 'digital_download', slug: 'download', title: 'Download', description: '', priceCents: 10_000, currency: 'PLN', createdAt: at });
    const makeOrder = (suffix: string, paidAt: string) => orderSchema.parse({
      id: `${tenantId}-${suffix}`, tenantId, memberId: `${tenantId}-buyer`, productId: `${tenantId}-product`, priceId: null,
      kind: 'one_time', status: 'paid', amountCents: 10_000, currency: 'PLN', provider: 'simulated', providerObjectIds: { paymentIntent: suffix },
      couponId: null, discountCents: 0, createdAt: paidAt, paidAt,
      billing: { nip: null, companyName: '', address: 'Example Street 1', postalCode: '10115', city: 'Berlin', country: 'DE' },
      lines: [{ productId: `${tenantId}-product`, name: 'Download', productType: 'digital_download', quantity: 1, grossCents: 10_000, netCents: 8130, vatCents: 1870, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 }],
    });
    const choiceOrder = makeOrder('choice', '2026-12-20T10:00:00.000Z');
    const targetOrder = makeOrder('target', '2026-12-21T10:00:00.000Z');
    await db.insert(orders).values([choiceOrder, targetOrder]);
    const dependencies = invoiceDeps();
    const decisions = createOrderVatDecisionRepository(db);
    dependencies.crossBorder = {
      settings: createTenantRepository(db), decisions, exchangeRates: { midRateBefore: unexpectedTransport },
      vies: { checkVatNumber: unexpectedTransport }, paymentCountry: { cardCountry: async () => 'DE' },
    };
    const baseLock = dependencies.invoices.withInvoiceOrderLock;
    if (baseLock === undefined) throw new Error('Missing order lock');
    let entered = () => {};
    let release = () => {};
    const orderLockEntered = new Promise<void>((resolve) => { entered = resolve; });
    const releaseOrderLock = new Promise<void>((resolve) => { release = resolve; });
    dependencies.invoices.withInvoiceOrderLock = (workspace, orderId, work) => baseLock(workspace, orderId, async (locked) => {
      entered();
      await releaseOrderLock;
      return work(locked);
    });
    const running = requestInvoice(staffCtx(tenantId), targetOrder.id, dependencies);
    await orderLockEntered;
    await db.update(tenants).set({ crossBorderVat: choiceSettings }).where(eq(tenants.id, tenantId));
    await decisions.decide(tenantId, {
      orderId: choiceOrder.id, mode: 'live', taxYear: 2026, taxPointDate: '2026-12-20', readThresholdTotals: false,
    }, () => ok({
      orderId: choiceOrder.id, mode: 'live', status: 'decided', decidedAt: at, taxYear: 2026, taxPointDate: '2026-12-20', buyerCountry: 'DE',
      deliveryCountry: null, currency: 'PLN', exchangeRate: null, lines: [], thresholdNetPlnCents: 100, thresholdExceeded: false,
      destinationTaxation: true, settings: choiceSettings, sellerVatExempt: false, pendingReason: null,
      vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null },
      evidence: [], flags: [], manualReasons: [], legalBasis: [],
    }));
    release();
    expect(await running).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'vat_decision_changed' } } });
    expect(await dependencies.invoices.findCurrentByOrder(tenantId, targetOrder.id)).toBeNull();
  });

  it('rechecks a destination choice before freezing a VIES-confirmed business buyer', async () => {
    const tenantId = 'destination-choice-confirmed-business';
    const choiceSettings = { ...CROSS_BORDER_VAT_DISABLED, enabled: false, destinationTaxationChosen: true, ossRegistered: true, vatUeRegistered: true };
    const exposureSettings = { ...choiceSettings, destinationTaxationChosen: false };
    await db.insert(tenants).values({
      id: tenantId, slug: tenantId, name: 'Confirmed Business Choice Workspace', createdAt: at, invoicingProvider: 'ksef', ksefSubmissionMode: 'automatic',
      invoiceVatRatePercent: 23, invoiceSellerName: 'Example Seller', invoiceSellerAddress: 'Seller Street 1', crossBorderVat: choiceSettings,
    });
    for (const [key, value] of [['ksef.token', 'workspace-token'], ['ksef.contextNip', workspaceNip]] as const) {
      await createTenantSecretRepository(db).upsert(tenantId, { id: `${tenantId}-${key}`, tenantId, key, ...crypto.encrypt(value), maskedPreview: '***', updatedAt: at });
    }
    await db.insert(members).values({ id: `${tenantId}-buyer`, tenantId, userId: `${tenantId}-buyer`, email: 'buyer@example.test', createdAt: at });
    await db.insert(products).values({ id: `${tenantId}-product`, tenantId, type: 'digital_download', slug: 'download', title: 'Download', description: '', priceCents: 10_000, currency: 'PLN', createdAt: at });
    const makeOrder = (suffix: string, paidAt: string, euVatId?: string) => orderSchema.parse({
      id: `${tenantId}-${suffix}`, tenantId, memberId: `${tenantId}-buyer`, productId: `${tenantId}-product`, priceId: null,
      kind: 'one_time', status: 'paid', amountCents: 10_000, currency: 'PLN', provider: 'simulated', providerObjectIds: { paymentIntent: suffix },
      couponId: null, discountCents: 0, createdAt: paidAt, paidAt,
      billing: { nip: null, companyName: euVatId === undefined ? '' : 'Example GmbH', address: 'Example Street 1', postalCode: '10115', city: 'Berlin', country: 'DE', ...(euVatId === undefined ? {} : { euVatId }) },
      lines: [{ productId: `${tenantId}-product`, name: 'Download', productType: 'digital_download', quantity: 1, grossCents: 10_000, netCents: 8130, vatCents: 1870, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 }],
    });
    const exposureOrder = makeOrder('exposure', '2027-01-01T10:00:00.000Z');
    const choiceOrder = makeOrder('choice', '2027-01-01T11:00:00.000Z');
    const targetOrder = makeOrder('target', '2027-01-02T10:00:00.000Z', 'DE123456789');
    await db.insert(orders).values([exposureOrder, choiceOrder, targetOrder]);
    const dependencies = invoiceDeps();
    const decisions = createOrderVatDecisionRepository(db);
    dependencies.crossBorder = {
      settings: createTenantRepository(db), decisions, exchangeRates: { midRateBefore: unexpectedTransport },
      vies: { checkVatNumber: async () => ({ status: 'valid', countryCode: 'DE', vatNumber: '123456789', name: 'Example GmbH', requestIdentifier: 'WAPI1', requestDate: at, checkedAt: at }) },
      paymentCountry: { cardCountry: async () => 'DE' },
    };
    await decisions.decide(tenantId, {
      orderId: exposureOrder.id, mode: 'live', taxYear: 2027, taxPointDate: '2027-01-01', readThresholdTotals: false,
    }, () => ok({
      orderId: exposureOrder.id, mode: 'live', status: 'decided', decidedAt: at, taxYear: 2027, taxPointDate: '2027-01-01', buyerCountry: 'DE',
      deliveryCountry: null, currency: 'PLN', exchangeRate: null, lines: [], thresholdNetPlnCents: 100, thresholdExceeded: false,
      destinationTaxation: false, settings: exposureSettings, sellerVatExempt: false, pendingReason: null,
      vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null },
      evidence: [], flags: [], manualReasons: [], legalBasis: [],
    }));
    const baseLock = dependencies.invoices.withInvoiceOrderLock;
    if (baseLock === undefined) throw new Error('Missing order lock');
    let entered = () => {};
    let release = () => {};
    const orderLockEntered = new Promise<void>((resolve) => { entered = resolve; });
    const releaseOrderLock = new Promise<void>((resolve) => { release = resolve; });
    dependencies.invoices.withInvoiceOrderLock = (workspace, orderId, work) => baseLock(workspace, orderId, async (locked) => {
      entered();
      await releaseOrderLock;
      return work(locked);
    });
    const running = requestInvoice(staffCtx(tenantId), targetOrder.id, dependencies);
    await orderLockEntered;
    await decisions.decide(tenantId, {
      orderId: choiceOrder.id, mode: 'live', taxYear: 2027, taxPointDate: '2027-01-01', readThresholdTotals: false,
    }, () => ok({
      orderId: choiceOrder.id, mode: 'live', status: 'decided', decidedAt: at, taxYear: 2027, taxPointDate: '2027-01-01', buyerCountry: 'DE',
      deliveryCountry: null, currency: 'PLN', exchangeRate: null, lines: [], thresholdNetPlnCents: 100, thresholdExceeded: false,
      destinationTaxation: true, settings: choiceSettings, sellerVatExempt: false, pendingReason: null,
      vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null },
      evidence: [], flags: [], manualReasons: [], legalBasis: [],
    }));
    release();
    expect(await running).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'vat_decision_changed' } } });
    expect(await dependencies.invoices.findCurrentByOrder(tenantId, targetOrder.id)).toBeNull();
  });

  it('issues five domestic invoices concurrently with a pool of five connections', async () => {
    const tenantId = 'pool-five-domestic';
    const pool = new pg.Pool({ connectionString: database.url, max: 5, connectionTimeoutMillis: 1000 });
    invoicePools.push(pool);
    const target = drizzle(pool, { schema: dbSchema });
    await db.insert(tenants).values({
      id: tenantId, slug: tenantId, name: 'Pool Five Workspace', createdAt: at, invoicingProvider: 'ksef',
      ksefSubmissionMode: 'automatic', invoiceVatRatePercent: 23, invoiceSellerName: 'Example Seller', invoiceSellerAddress: 'Seller Street 1',
    });
    await createTenantSecretRepository(db).upsert(tenantId, {
      id: `${tenantId}-ksef-token`, tenantId, key: 'ksef.token', ...crypto.encrypt('workspace-token'), maskedPreview: '***', updatedAt: at,
    });
    await createTenantSecretRepository(db).upsert(tenantId, {
      id: `${tenantId}-ksef-nip`, tenantId, key: 'ksef.contextNip', ...crypto.encrypt(workspaceNip), maskedPreview: '***', updatedAt: at,
    });
    await db.insert(members).values({ id: `${tenantId}-buyer`, tenantId, userId: `${tenantId}-buyer`, email: 'buyer@example.test', createdAt: at });
    await db.insert(products).values({ id: `${tenantId}-product`, tenantId, type: 'course', slug: 'course', title: 'Course', description: '', priceCents: 7900, currency: 'PLN', createdAt: at });
    const orderIds = Array.from({ length: 5 }, (_, index) => orderId(tenantId, index + 1));
    await db.insert(orders).values(orderIds.map((id) => ({
      id, tenantId, memberId: `${tenantId}-buyer`, productId: `${tenantId}-product`, kind: 'one_time' as const,
      status: 'paid' as const, amountCents: 7900, currency: 'PLN', provider: 'simulated' as const, createdAt: at,
      billing: { nip: null, companyName: '', address: 'Example Street 1', postalCode: '10115', city: 'Berlin', country: 'DE' },
    })));
    const dependencies = invoiceDeps(target);
    dependencies.crossBorder = {
      settings: createTenantRepository(target), decisions: createOrderVatDecisionRepository(target),
      exchangeRates: { midRateBefore: unexpectedTransport }, vies: { checkVatNumber: unexpectedTransport },
      paymentCountry: { cardCountry: async () => 'DE' },
    };
    const results = await Promise.all(orderIds.map((id) => requestInvoice(staffCtx(tenantId), id, dependencies)));
    expect(results).toHaveLength(5);
    expect(results.every((result) => result.ok && result.value.status === 'queued')).toBe(true);
    expect(pool.totalCount).toBeLessThanOrEqual(5);
  });

  it('does not hold the OSS lock while consulting VIES', async () => {
    const tenantId = 'vies-lock-boundary';
    const enabled = { ...CROSS_BORDER_VAT_DISABLED, enabled: true, ossRegistered: true, vatUeRegistered: true };
    await db.insert(tenants).values({
      id: tenantId, slug: tenantId, name: 'VIES Lock Workspace', createdAt: at, invoicingProvider: 'ksef', ksefSubmissionMode: 'automatic',
      invoiceVatRatePercent: 23, invoiceSellerName: 'Example Seller', invoiceSellerAddress: 'Seller Street 1', crossBorderVat: { ...enabled, enabled: false },
    });
    for (const [key, value] of [['ksef.token', 'workspace-token'], ['ksef.contextNip', workspaceNip]] as const) {
      await createTenantSecretRepository(db).upsert(tenantId, { id: `${tenantId}-${key}`, tenantId, key, ...crypto.encrypt(value), maskedPreview: '***', updatedAt: at });
    }
    await db.insert(members).values({ id: `${tenantId}-buyer`, tenantId, userId: `${tenantId}-buyer`, email: 'buyer@example.test', createdAt: at });
    await db.insert(products).values({ id: `${tenantId}-product`, tenantId, type: 'digital_download', slug: 'download', title: 'Download', description: '', priceCents: 10_000, currency: 'PLN', createdAt: at });
    const makeOrder = (suffix: string) => orderSchema.parse({
      id: `${tenantId}-${suffix}`, tenantId, memberId: `${tenantId}-buyer`, productId: `${tenantId}-product`, priceId: null,
      kind: 'one_time', status: 'paid', amountCents: 10_000, currency: 'PLN', provider: 'simulated', providerObjectIds: { paymentIntent: suffix },
      couponId: null, discountCents: 0, createdAt: '2027-01-01T10:00:00.000Z', paidAt: '2027-01-01T10:00:00.000Z',
      billing: { nip: null, companyName: 'Example GmbH', address: 'Example Street 1', postalCode: '10115', city: 'Berlin', country: 'DE', euVatId: 'DE123456789' },
      lines: [{ productId: `${tenantId}-product`, name: 'Download', productType: 'digital_download', quantity: 1, grossCents: 10_000, netCents: 8130, vatCents: 1870, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 }],
    });
    const earlier = makeOrder('earlier');
    const target = makeOrder('target');
    await db.insert(orders).values([earlier, target]);
    const decisions = createOrderVatDecisionRepository(db);
    await decisions.decide(tenantId, {
      orderId: earlier.id, mode: 'live', taxYear: 2027, taxPointDate: '2027-01-01', readThresholdTotals: false,
    }, () => ok({
      orderId: earlier.id, mode: 'live', status: 'pending', decidedAt: at, taxYear: 2027, taxPointDate: '2027-01-01', buyerCountry: 'DE',
      deliveryCountry: null, currency: 'PLN', exchangeRate: null, lines: [], thresholdNetPlnCents: 0, thresholdExceeded: false,
      destinationTaxation: false, settings: enabled, sellerVatExempt: false, pendingReason: null,
      vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null },
      evidence: [], flags: [], manualReasons: [], legalBasis: [],
    }));
    const dependencies = invoiceDeps();
    let orderLockHeld = false;
    let lockHeld = false;
    const originalLock = dependencies.invoices.withInvoiceOrderLock;
    if (originalLock === undefined) throw new Error('Missing order lock');
    dependencies.invoices.withInvoiceOrderLock = (workspace, orderId, work) => originalLock(workspace, orderId, async (locked) => {
      orderLockHeld = true;
      try {
        if (locked.crossBorder === undefined) throw new Error('Missing transaction-bound VAT repositories');
        const bound = locked.crossBorder.decisions;
        return await work({ ...locked, crossBorder: { ...locked.crossBorder, decisions: {
          ...bound,
          withOssThresholdLock: async (scopedWorkspace, mode, callback) => bound.withOssThresholdLock(scopedWorkspace, mode, async () => {
            lockHeld = true;
            try { return await callback(); } finally { lockHeld = false; }
          }),
        } } });
      } finally { orderLockHeld = false; }
    });
    let viesCalls = 0;
    let entered = () => {};
    let release = () => {};
    const enteredSecondVies = new Promise<void>((resolve) => { entered = resolve; });
    const releaseSecondVies = new Promise<void>((resolve) => { release = resolve; });
    const validConsultation = {
      status: 'valid' as const, countryCode: 'DE', vatNumber: '123456789', name: 'Example GmbH', requestIdentifier: 'WAPI1', requestDate: at, checkedAt: at,
    };
    dependencies.crossBorder = {
      settings: createTenantRepository(db), decisions, exchangeRates: { midRateBefore: unexpectedTransport },
      vies: { checkVatNumber: async () => {
        viesCalls += 1;
        if (orderLockHeld || lockHeld) throw new Error('VIES was called while an invoice lock was held');
        if (viesCalls === 2) { entered(); await releaseSecondVies; }
        return validConsultation;
      } },
      paymentCountry: { cardCountry: async () => 'DE' },
    };
    const running = requestInvoice(staffCtx(tenantId), target.id, dependencies);
    await enteredSecondVies;
    await expect(decisions.withOssThresholdLock(tenantId, 'live', async () => true)).resolves.toBe(true);
    release();
    expect(await running).toMatchObject({ ok: true, value: { status: 'queued' } });
    expect(viesCalls).toBe(2);
  });

  it('serializes iFirma issuance against concurrent invoicing source switches without deadlocks or mixed credentials', async () => {
    const workspaceId = 'ifirma-race';
    await db.insert(tenants).values({
      id: workspaceId,
      slug: workspaceId,
      name: 'iFirma Race',
      createdAt: at,
      organizationId: 'org-holding',
      invoicingProvider: 'ifirma',
      ksefSubmissionMode: 'automatic',
      invoiceVatRatePercent: 23,
      invoiceSellerName: 'Race workspace',
      invoiceSellerAddress: 'Workspace Street 1, 00-001 Warsaw',
    });
    await db.insert(tenantAdmins).values({ id: `${workspaceId}-owner`, tenantId: workspaceId, userId: 'holding-owner', role: 'owner' });
    await createTenantSecretRepository(db).upsert(workspaceId, {
      id: `${workspaceId}-ifirma-key`, tenantId: workspaceId, key: 'ifirma.invoiceApiKey', ...crypto.encrypt('ws-race-key'), maskedPreview: '••••-key', updatedAt: at,
    });
    await createTenantSecretRepository(db).upsert(workspaceId, {
      id: `${workspaceId}-ifirma-user`, tenantId: workspaceId, key: 'ifirma.username', ...crypto.encrypt('ws-race-user'), maskedPreview: '••••user', updatedAt: at,
    });
    await db.insert(members).values({ id: `${workspaceId}-buyer`, tenantId: workspaceId, userId: `${workspaceId}-buyer`, email: 'race@example.test', createdAt: at });
    await db.insert(products).values({ id: `${workspaceId}-course`, tenantId: workspaceId, type: 'course', slug: 'course', title: 'Course', description: '', priceCents: 7900, currency: 'PLN', createdAt: at });
    await db.insert(orders).values([1, 2, 3].map((index) => ({
      id: orderId(workspaceId, index),
      tenantId: workspaceId,
      memberId: `${workspaceId}-buyer`,
      productId: `${workspaceId}-course`,
      kind: 'one_time' as const,
      status: 'paid' as const,
      amountCents: 7900,
      currency: 'PLN',
      provider: 'simulated' as const,
      createdAt: at,
    })));

    const base = invoiceDeps();
    let ifirmaCalls = 0;
    const issueDeps: InvoiceDeps = {
      ...base,
      invoicing: {
        ...base.invoicing,
        issueInvoice: async () => {
          ifirmaCalls += 1;
          return ok({ status: 'issued', providerInvoiceId: 'ifirma-race-1', invoiceNumber: 'IF/RACE/1', pdfUrl: null });
        },
      },
    };
    let switchedMidFlight = false;
    const midFlightDeps: InvoiceDeps = {
      ...issueDeps,
      configSources: {
        readInvoicing: async (tenantId) => {
          const snapshot = await base.configSources.readInvoicing(tenantId);
          if (!switchedMidFlight) {
            switchedMidFlight = true;
            expect(await switchTo(workspaceId, 'organization', 'RACE')).toEqual(ok({ changed: true, source: 'organization', series: 'RACE' }));
          }
          return snapshot;
        },
      },
    };
    expect(await requestInvoice(staffCtx(workspaceId), orderId(workspaceId, 1), midFlightDeps)).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { reason: 'configuration_changed' } },
    });
    expect(ifirmaCalls).toBe(0);
    expect(await db.select().from(invoices).where(eq(invoices.tenantId, workspaceId))).toEqual([]);

    expect(await switchTo(workspaceId, 'workspace')).toEqual(ok({ changed: true, source: 'workspace', series: 'RACE' }));
    const [switched, issued] = await Promise.all([
      switchTo(workspaceId, 'organization', 'RACE'),
      requestInvoice(staffCtx(workspaceId), orderId(workspaceId, 2), issueDeps),
    ]);
    if (switched.ok) {
      if (issued.ok) {
        expect(issued.value).toMatchObject({ provider: 'ksef', ksef: { contextNip: organizationNip } });
        expect(ifirmaCalls).toBe(0);
      } else {
        expect(issued.error).toMatchObject({ code: 'conflict', details: { reason: 'configuration_changed' } });
        expect(ifirmaCalls).toBe(0);
      }
    } else {
      expect(switched).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'ifirma_invoices_present' } } });
      expect(issued).toMatchObject({ ok: true, value: { provider: 'ifirma', status: 'issued' } });
    }

    const repo = createInvoiceRepository(db);
    const lock = repo.withInvoiceOrderLock;
    if (lock === undefined) throw new Error('Expected invoice order lock');
    const expectedAfterRace = switched.ok ? 'organization' : 'workspace';
    const oppositeAfterRace = switched.ok ? 'workspace' : 'organization';
    expect(await lock(workspaceId, orderId(workspaceId, 3), async (locked) =>
      ok(await locked.lockInvoicingSource?.(workspaceId, expectedAfterRace)))).toEqual(ok('ok'));
    expect(await lock(workspaceId, orderId(workspaceId, 3), async (locked) =>
      ok(await locked.lockInvoicingSource?.(workspaceId, oppositeAfterRace)))).toEqual(ok('configuration_changed'));

    if (!switched.ok) {
      await db.delete(invoiceEvents).where(eq(invoiceEvents.tenantId, workspaceId));
      await db.delete(invoices).where(eq(invoices.tenantId, workspaceId));
      expect(await switchTo(workspaceId, 'organization', 'RACE')).toEqual(ok({ changed: true, source: 'organization', series: 'RACE' }));
    }
    await db.update(organizations).set({ status: 'suspended' }).where(eq(organizations.id, 'org-holding'));
    try {
      expect(await lock(workspaceId, orderId(workspaceId, 3), async (locked) =>
        ok(await locked.lockInvoicingSource?.(workspaceId, 'organization')))).toEqual(ok('organization_suspended'));
    } finally {
      await db.update(organizations).set({ status: 'active' }).where(eq(organizations.id, 'org-holding'));
    }
  });
});
