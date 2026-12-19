import { eq, and } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ok, type Identity } from '#core/domain/index.js';
import type { Ctx, OrganizationCtx } from '#core/server/context.js';
import { requestInvoice, sendInvoice, testIfirmaConnection, type InvoiceDeps } from '#core/server/usecases/invoices.js';
import {
  restoreWorkspaceInvoicingSource,
  switchOrganizationWorkspaceInvoicingSource,
  type WorkspaceInvoicingSourceDeps,
} from '#core/server/usecases/workspace-invoicing-source.js';

import { createContentHash } from '../crypto/content-hash.js';
import { createEffectiveTenantSecretResolver } from '../crypto/effective-tenant-secret-resolver.js';
import { createKsefCredentialResolver } from '../crypto/ksef-credential-resolver.js';
import { createSecretCrypto } from '../crypto/secret-crypto.js';
import { createTenantSecretResolver } from '../crypto/tenant-secret-resolver.js';
import { createFakeInvoicing } from '../invoicing/fake.js';
import type { Db } from './client.js';
import { createInvoiceRepository } from './invoice-repositories.js';
import { createFiscalArtifactRepository, createKsefNumberRepository } from './ksef-repositories.js';
import { createEffectiveTenantConfigReader } from './organizations.js';
import { createOrderRepository, createTenantRepository, createTenantSecretRepository } from './repositories.js';
import {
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
  return { identity, tenantId };
};

const unexpectedTransport = async (): Promise<never> => {
  throw new Error('Issuing must not call KSeF');
};

describe('organization invoicing over the database', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Db;
  let next = 0;

  const sourceDeps = (): WorkspaceInvoicingSourceDeps => ({
    workspaceInvoicingSources: createWorkspaceInvoicingSourceRepository(db),
    secretCrypto: crypto,
    clock: { nowIso: () => at },
    ids: { nextId: () => `id-${String(++next)}` },
  });

  const invoiceDeps = (): InvoiceDeps => {
    const configSources = createEffectiveTenantConfigReader(db);
    const tenantSecrets = createTenantSecretRepository(db);
    return {
      invoices: createInvoiceRepository(db),
      invoicing: createFakeInvoicing(),
      orderDetails: createOrderRepository(db),
      tenants: createTenantRepository(db),
      tenantSecrets,
      secretCrypto: crypto,
      configSources,
      ids: { nextId: () => globalThis.crypto.randomUUID() },
      clock: { nowIso: () => at },
      ksef: {
        environment: 'production',
        credentials: createKsefCredentialResolver(createEffectiveTenantSecretResolver(createTenantSecretResolver(tenantSecrets, crypto), configSources, crypto)),
        numbers: createKsefNumberRepository(db),
        artifacts: createFiscalArtifactRepository(db),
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
    await db.update(ksefSubmissionJobs).set({ status: 'completed' }).where(eq(ksefSubmissionJobs.tenantId, 'akademia'));
    expect(await restoreWorkspaceInvoicingSource(staffCtx('akademia'), { source: 'workspace' }, sourceDeps()))
      .toEqual(ok({ changed: true, source: 'workspace', series: null }));
    expect(await requestInvoice(staffCtx('akademia'), orderId('akademia', 3), invoiceDeps())).toMatchObject({ ok: true, value: {
      invoiceNumber: 'FV/2026/000003', ksef: { contextNip: workspaceNip, sellerName: 'akademia workspace' },
    } });
  });

  it('keeps the series and the sequence across a switch back and forth', async () => {
    await db.update(ksefSubmissionJobs).set({ status: 'completed' }).where(eq(ksefSubmissionJobs.tenantId, 'akademia'));
    expect(await switchTo('akademia', 'organization', 'akademia')).toEqual(ok({ changed: true, source: 'organization', series: 'AKADEMIA' }));
    expect(p2Of(await allocate('akademia', 4, 'organization'))).toBe('FV/AKADEMIA/2026/000004');
    expect(await db.select().from(ksefInvoiceSeries).where(eq(ksefInvoiceSeries.tenantId, 'akademia'))).toHaveLength(1);
  });

  it('serializes a cutover with concurrent allocations so no number uses a source that is no longer in force', async () => {
    const indexes = Array.from({ length: 10 }, (_, index) => index + 13);
    const [switched, ...allocations] = await Promise.all([
      switchTo('studio', 'workspace'),
      ...indexes.map((index) => allocate('studio', index, 'organization')),
    ]);
    expect(switched).toEqual(ok({ changed: true, source: 'workspace', series: null }));
    for (const allocation of allocations) {
      if (allocation.ok) expect(allocation.value.p2).toMatch(/^FV\/STUDIO\/2026\/\d{6}$/);
      else expect(allocation.error).toMatchObject({ code: 'conflict', details: { reason: 'configuration_changed' } });
    }
    const studio = await db.select({ p2: ksefNumberAllocations.p2 }).from(ksefNumberAllocations)
      .where(eq(ksefNumberAllocations.tenantId, 'studio'));
    expect(new Set(studio.map((row) => row.p2)).size).toBe(studio.length);
    expect(p2Of(await allocate('studio', 23, 'workspace'))).toMatch(/^FV\/2026\/\d{6}$/);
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
    expect(await requestInvoice(staffCtx('akademia'), orderId('akademia', 6), ifirmaDeps)).toMatchObject({ ok: true, value: { provider: 'ifirma', invoiceNumber: 'IF/2026/1' } });
    expect(seenConfigs).toEqual([
      { invoiceApiKey: 'org-ifirma-key', username: 'org-ifirma-user' },
      { invoiceApiKey: 'org-ifirma-key', username: 'org-ifirma-user' },
    ]);

    await db.delete(organizationSecrets).where(and(eq(organizationSecrets.organizationId, 'org-holding'), eq(organizationSecrets.key, 'ifirma.invoiceApiKey')));
    expect(await testIfirmaConnection(staffCtx('akademia'), ifirmaDeps)).toMatchObject({ ok: false, error: { code: 'integration_not_configured' } });

    await db.update(organizations).set({ invoicingProvider: 'ksef', status: 'suspended' }).where(eq(organizations.id, 'org-holding'));
    expect(await switchTo('akademia', 'workspace')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await restoreWorkspaceInvoicingSource(staffCtx('akademia'), { source: 'workspace' }, sourceDeps()))
      .toEqual(ok({ changed: true, source: 'workspace', series: null }));
    await db.update(organizations).set({ status: 'active' }).where(eq(organizations.id, 'org-holding'));
  });
});
