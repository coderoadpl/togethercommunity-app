import { members, products, productGrants } from './schema.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { appError, capabilitiesForApiKey, err } from '#core/domain/index.js';
import { upsertMarketingContact, listMarketingContacts, createMarketingList, addMarketingListContacts, removeMarketingListContacts, previewMarketingList, archiveMarketingContact, restoreMarketingContact, updateMarketingContact, updateMarketingList, syncMarketingMemberContacts } from '#core/server/index.js';

import { createDirectoryFixture, directoryCtx, directoryValue, directoryWorkerCtx, DIRECTORY_NOW } from './marketing-contact-test-fixture.js';
import { createLockWaitWatch, SESSION_DEFAULTS } from './lock-wait-test-helpers.js';
import { eraseMarketingMemberContact } from './marketing-contact-erasure.js';
import { createMarketingContactRepository, createMarketingListRepository } from './marketing-contact-repositories.js';

let fixture: Awaited<ReturnType<typeof createDirectoryFixture>>;
const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);
beforeAll(async () => { fixture = await createDirectoryFixture(); }, 60_000);
afterAll(async () => { await fixture?.close(); });
describe('contact and list repositories', () => {
  it('defaults new panel contacts to studio and preserves imported contact sources', async () => {
    const email = 'panel-existing@example.test';
    await fixture.deps.contacts.upsertByEmail('directory-a', { email });
    const existing = directoryValue(await upsertMarketingContact(directoryCtx(), { email, displayName: 'Panel update' }, fixture.deps));
    expect(existing.contact.source).toBe('import');
    expect((await fixture.deps.contacts.findByEmail('directory-a', email))?.source).toBe('import');
    const created = directoryValue(await upsertMarketingContact(directoryCtx(), { email: 'panel-new@example.test' }, fixture.deps));
    expect(created.contact.source).toBe('studio');
    expect((await fixture.deps.contacts.findByEmail('directory-a', created.contact.email))?.source).toBe('studio');
  });
  it('keeps machine upsert defaults and explicit source updates unchanged', async () => {
    const ctx = { ...directoryCtx(), capabilities: capabilitiesForApiKey({ scopes: ['marketing'] }) };
    const email = 'machine-source@example.test';
    const created = directoryValue(await upsertMarketingContact(ctx, { email }, fixture.deps));
    expect(created.contact.source).toBe('import');
    const updated = directoryValue(await upsertMarketingContact(ctx, { email, source: 'external' }, fixture.deps));
    expect(updated.contact.source).toBe('external');
    expect((await fixture.deps.contacts.findByEmail('directory-a', email))?.source).toBe('external');
  });
  it('serializes concurrent upserts, isolates tenants and preserves archival', async () => {
    const results = await Promise.all(['one', 'two'].map((tag) => upsertMarketingContact(directoryCtx(), { email: ' A+Tag@Example.Test ', firstName: 'Anna', lastName: 'Example', tags: [tag] }, fixture.deps)));
    const first = directoryValue(results[0] ?? err(appError('internal', 'Missing result'))).contact;
    const found = await fixture.deps.contacts.findByEmail('directory-a', 'a+tag@example.test');
    expect(found?.id).toBe(first.id); expect(found?.tags.sort()).toEqual(['one', 'two']); expect(found?.displayName).toBe('Anna Example');
    const other = directoryValue(await upsertMarketingContact(directoryCtx('directory-b'), { email: 'a+tag@example.test' }, fixture.deps));
    expect(other.contact.id).not.toBe(first.id);
    expect((await fixture.deps.contacts.findByEmail('directory-b', 'a+tag@example.test'))?.emailHmac).not.toBe(found?.emailHmac);
    expect(await fixture.deps.contacts.findById('directory-b', first.id)).toBeNull();
    directoryValue(await archiveMarketingContact(directoryCtx(), { contactId: first.id }, fixture.deps));
    const reimport = directoryValue(await upsertMarketingContact(directoryCtx(), { email: first.email, firstName: '' }, fixture.deps));
    expect(reimport.contact.archivedAt).not.toBeNull(); expect(reimport.contact.firstName).toBe('Anna');
  });
  it('evaluates current tag lists, revision conflicts and reversible static membership', async () => {
    const contact = directoryValue(await upsertMarketingContact(directoryCtx(), { email: 'list@example.test', tags: ['launch', 'news'] }, fixture.deps)).contact;
    const list = directoryValue(await createMarketingList(directoryCtx(), { key: 'static', name: 'Same name' }, fixture.deps)).list;
    const dynamic = directoryValue(await createMarketingList(directoryCtx(), { key: 'dynamic', name: 'Same name', rule: { kind: 'tag', tags: ['launch', 'news'], match: 'all' } }, fixture.deps)).list;
    expect(directoryValue(await addMarketingListContacts(directoryCtx(), { listId: list.id, contactIds: [contact.id] }, fixture.deps)).changed).toBe(1);
    expect(directoryValue(await addMarketingListContacts(directoryCtx(), { listId: list.id, contactIds: [contact.id] }, fixture.deps)).changed).toBe(0);
    expect(directoryValue(await previewMarketingList(directoryCtx(), { listId: dynamic.id }, fixture.deps)).counts.contactCount).toBe(1);
    expect(await addMarketingListContacts(directoryCtx(), { listId: dynamic.id, contactIds: [contact.id] }, fixture.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(directoryValue(await removeMarketingListContacts(directoryCtx(), { listId: list.id, contactIds: [contact.id] }, fixture.deps)).changed).toBe(1);
    expect(directoryValue(await previewMarketingList(directoryCtx(), { listId: list.id }, fixture.deps)).counts.contactCount).toBe(0);
    directoryValue(await updateMarketingList(directoryCtx(), { listId: list.id, expectedRevision: 1, name: 'Renamed' }, fixture.deps));
    expect(await updateMarketingList(directoryCtx(), { listId: list.id, expectedRevision: 1, name: 'Lost update' }, fixture.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
  it.each(SESSION_DEFAULTS)('removes a list member added while the removal waited, with %s as the session default', async (sessionDefault) => {
    const slug = sessionDefault.replace(' ', '-');
    const { contact } = directoryValue(await upsertMarketingContact(directoryCtx(), { email: `${slug}@example.test` }, fixture.deps));
    const { list } = directoryValue(await createMarketingList(directoryCtx(), { key: slug, name: 'Waiting removal' }, fixture.deps));
    const membership = { listId: list.id, contactIds: [contact.id] };
    expect(await takeAfterHolderCommits({
      databaseUrl: fixture.url,
      sessionDefault,
      hold: (tx) => createMarketingListRepository(tx, fixture.deps).addMembers('directory-a', membership),
      take: (db) => createMarketingListRepository(db, fixture.deps).removeMembers('directory-a', membership),
    })).toEqual({ changed: 1 });
    expect(directoryValue(await previewMarketingList(directoryCtx(), { listId: list.id }, fixture.deps)).counts.contactCount).toBe(0);
  });
  it('evaluates product grant windows at the supplied time and active consent independently', async () => {
    await fixture.db.insert(members).values({ tenantId: 'directory-a', id: 'grant-member', userId: 'grant-user', email: 'grant@example.test', createdAt: '2026-09-08T10:00:00.000Z' });
    await fixture.db.insert(products).values({ tenantId: 'directory-a', id: 'grant-product', slug: 'grant-product', title: 'Example product', description: '', priceCents: 0, currency: 'PLN', createdAt: '2026-09-08T10:00:00.000Z' });
    await fixture.db.insert(productGrants).values({ tenantId: 'directory-a', id: 'grant', memberId: 'grant-member', productId: 'grant-product', source: 'manual', startsAt: '2026-09-09T00:00:00.000Z', expiresAt: '2026-09-10T00:00:00.000Z', createdAt: '2026-09-08T10:00:00.000Z' });
    directoryValue(await upsertMarketingContact(directoryCtx(), { email: 'grant@example.test' }, fixture.deps));
    fixture.setNow('2099-01-01T00:00:00.000Z');
    directoryValue(await syncMarketingMemberContacts(directoryWorkerCtx(), { maxJobs: 10, deadlineAt: '2099-01-01T00:01:00.000Z' }, fixture.deps));
    fixture.setNow('2026-09-08T10:00:00.000Z');
    const active = directoryValue(await createMarketingList(directoryCtx(), { key: 'active-grants', name: 'Active grants', rule: { kind: 'product_grant', productIds: ['grant-product'], state: 'active' } }, fixture.deps)).list;
    const ever = directoryValue(await createMarketingList(directoryCtx(), { key: 'ever-grants', name: 'Any grant', rule: { kind: 'product_grant', productIds: ['grant-product'], state: 'ever' } }, fixture.deps)).list;
    expect((await fixture.deps.lists.counts('directory-a', active.id, null, '2026-09-08T12:00:00.000Z')).contactCount).toBe(0);
    expect((await fixture.deps.lists.counts('directory-a', active.id, null, '2026-09-09T12:00:00.000Z')).contactCount).toBe(1);
    expect((await fixture.deps.lists.counts('directory-a', active.id, null, '2026-09-10T00:00:00.000Z')).contactCount).toBe(0);
    expect((await fixture.deps.lists.counts('directory-a', ever.id, 'newsletter', '2026-09-10T00:00:00.000Z'))).toMatchObject({ contactCount: 1, eligibleCount: 0 });
    const consent = directoryValue(await createMarketingList(directoryCtx(), { key: 'consented', name: 'Active consent', rule: { kind: 'consent_definition', definitionId: 'newsletter', state: 'active' } }, fixture.deps)).list;
    expect((await fixture.deps.lists.counts('directory-a', consent.id, 'newsletter', '2026-09-10T00:00:00.000Z')).contactCount).toBe(0);
  });
  it('projects each contact membership, consent and suppression independently', async () => {
    const allowed = directoryValue(await upsertMarketingContact(directoryCtx(), { email: 'projection-allowed@example.test', tags: ['projection'] }, fixture.deps)).contact;
    const blocked = directoryValue(await upsertMarketingContact(directoryCtx(), { email: 'projection-blocked@example.test', tags: ['projection'] }, fixture.deps)).contact;
    const list = directoryValue(await createMarketingList(directoryCtx(), { key: 'projection-list', name: 'Projection list' }, fixture.deps)).list;
    directoryValue(await addMarketingListContacts(directoryCtx(), { listId: list.id, contactIds: [allowed.id] }, fixture.deps));
    await fixture.deps.consents.record('directory-a', { id: 'projection-consent', tenantId: 'directory-a', memberId: null, email: allowed.email, definitionId: 'newsletter', definitionVersion: 1, wordingSnapshot: 'Newsletter consent', documentRefSnapshot: { mode: 'url', url: 'https://courses.example.org/legal' }, status: 'granted', previousId: null, source: 'import', evidence: { collectedAt: DIRECTORY_NOW }, occurredAt: DIRECTORY_NOW });
    await fixture.deps.suppressions.record('directory-a', { id: 'projection-suppression', tenantId: 'directory-a', email: blocked.email, emailHmac: fixture.deps.hmac.compute('directory-a', blocked.email), reason: 'manual', sourceRef: null, meta: null, createdAt: DIRECTORY_NOW, liftedAt: null, liftedBy: null });
    const page = directoryValue(await listMarketingContacts(directoryCtx(), { tags: ['projection'], consentDefinitionId: 'newsletter' }, fixture.deps));
    expect(page.contacts.find((contact) => contact.id === allowed.id)).toMatchObject({ listKeys: ['projection-list'], consentState: 'active', suppressionReason: null });
    expect(page.contacts.find((contact) => contact.id === blocked.id)).toMatchObject({ listKeys: [], consentState: 'none', suppressionReason: 'manual' });
    const filtered = directoryValue(await listMarketingContacts(directoryCtx(), { tags: ['projection'], suppressed: false, consentDefinitionId: 'newsletter', consentState: 'active', listId: list.id }, fixture.deps));
    expect(filtered.contacts.map((contact) => contact.id)).toEqual([allowed.id]);
    expect(directoryValue(await listMarketingContacts(directoryCtx(), { id: blocked.id, consentDefinitionId: 'newsletter' }, fixture.deps)).contacts).toMatchObject([{ id: blocked.id, suppressionReason: 'manual', consentState: 'none', listKeys: [] }]);
    expect(directoryValue(await listMarketingContacts(directoryCtx('directory-b'), { id: blocked.id }, fixture.deps)).contacts).toEqual([]);
  });
  it('rolls back projections and lifecycle events together', async () => {
    const result = await fixture.deps.transaction.run('directory-a', async (repos) => {
      await repos.contacts.upsertByEmail('directory-a', { email: 'rollback@example.test' });
      return err(appError('conflict', 'Abort transaction'));
    });
    expect(result.ok).toBe(false); expect(await fixture.deps.contacts.findByEmail('directory-a', 'rollback@example.test')).toBeNull();
  });
  it('holds a contact row lock from findByEmailForUpdate until transaction commit', async () => {
    const contact = directoryValue(await upsertMarketingContact(directoryCtx(), { email: 'locked@example.test', tags: ['existing'] }, fixture.deps)).contact;
    let releaseLock: (() => void) | undefined;
    let resolveLockAcquired: (() => void) | undefined;
    const lockAcquired = new Promise<void>((resolve) => { resolveLockAcquired = resolve; });
    const holding = fixture.db.transaction(async (tx) => {
      const repo = createMarketingContactRepository(tx, fixture.deps);
      const locked = await repo.findByEmailForUpdate('directory-a', 'locked@example.test');
      expect(locked?.id).toBe(contact.id);
      resolveLockAcquired?.();
      await new Promise<void>((resolve) => { releaseLock = resolve; });
    });
    await lockAcquired;
    const update = fixture.deps.contacts.update('directory-a', contact.id, { tags: ['staff'] });
    try {
      await expect(Promise.race([
        update.then(() => 'updated'),
        new Promise<string>((resolve) => { setTimeout(() => resolve('blocked'), 50); }),
      ])).resolves.toBe('blocked');
    } finally {
      if (releaseLock === undefined) throw new Error('Missing lock release');
      releaseLock();
      await holding;
    }
    await expect(update).resolves.toMatchObject({ tags: ['staff'] });
  });
  it.each(SESSION_DEFAULTS.flatMap((sessionDefault) => [
    ['edit', sessionDefault, updateMarketingContact, 'Erased contacts cannot be edited'] as const,
    ['restore', sessionDefault, restoreMarketingContact, 'Erased contacts cannot be restored'] as const,
  ]))('refuses to %s a contact erased during the wait, with %s as the session default', async (action, sessionDefault, change, refusal) => {
    const slug = `${action}-${sessionDefault.replace(' ', '-')}`;
    const email = `${slug}@example.test`;
    const { contact } = directoryValue(await upsertMarketingContact(directoryCtx(), { email }, fixture.deps));
    const input = { contactId: contact.id, ...(action === 'edit' ? { displayName: 'Edited name' } : {}) };
    expect(await takeAfterHolderCommits({
      databaseUrl: fixture.url,
      sessionDefault,
      hold: (tx) => eraseMarketingMemberContact(tx, 'directory-a', { memberId: slug, email, tombstoneEmail: `erased-${slug}@example.test`, deletedAt: DIRECTORY_NOW }, fixture.deps.hmac),
      take: (db) => change(directoryCtx(), input, fixture.depsOn(db)),
    })).toMatchObject({ ok: false, error: { code: 'validation', message: refusal } });
    expect(await fixture.deps.contacts.findById('directory-a', contact.id)).toMatchObject({ displayName: null, source: 'erasure', archivedAt: DIRECTORY_NOW });
  });
  it('binds keyset cursors to filters and omits HMAC from public data', async () => {
    await upsertMarketingContact(directoryCtx(), { email: 'page@example.test' }, fixture.deps);
    const first = directoryValue(await listMarketingContacts(directoryCtx(), { limit: 1 }, fixture.deps));
    expect(first.nextCursor).not.toBeNull(); expect(first.contacts[0]).not.toHaveProperty('emailHmac');
    expect(await listMarketingContacts(directoryCtx(), { limit: 1, search: 'different', cursor: first.nextCursor }, fixture.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});
