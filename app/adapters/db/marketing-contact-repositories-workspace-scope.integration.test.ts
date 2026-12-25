import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { marketingContactListQuerySchema, type MarketingContact, type MarketingDirectoryEvent, type MarketingList, type MarketingListRule } from '#core/domain/index.js';

import { createMarketingContactRepository, createMarketingDirectoryEventRepository, createMarketingListRepository } from './marketing-contact-repositories.js';
import { createDirectoryFixture, directoryValue, DIRECTORY_NOW } from './marketing-contact-test-fixture.js';
import { marketingConsents, marketingContacts, marketingDirectoryEvents, marketingListMemberships, members, productGrants, products, suppressions } from './schema.js';
import { rolledBack, whileUncommitted } from './workspace-scope-test-helpers.js';

const OWN = 'directory-a';
const OTHER = 'directory-b';
const LEGAL = { mode: 'url', url: 'https://courses.example.org/legal' } as const;

let fixture: Awaited<ReturnType<typeof createDirectoryFixture>>;

const contact = async (tenantId: string, name: string, tags: string[] = []): Promise<MarketingContact> =>
  (await fixture.deps.contacts.upsertByEmail(tenantId, { email: `${name}@example.test`, tags })).contact;

const list = async (tenantId: string, key: string, rule: MarketingListRule | null = null): Promise<MarketingList> => directoryValue(await fixture.deps.lists.save(tenantId, {
  list: { id: `${tenantId}-${key}`, tenantId, key, name: `${tenantId} ${key}`, kind: rule === null ? 'static' : 'dynamic', rule, revision: 1, createdAt: DIRECTORY_NOW, updatedAt: DIRECTORY_NOW, archivedAt: null },
  expectedRevision: null,
}));

const listedContacts = async (tenantId: string, query: Parameters<typeof marketingContactListQuerySchema.parse>[0]) =>
  (await fixture.deps.contacts.listPage(tenantId, marketingContactListQuerySchema.parse(query))).contacts;

const directoryEvent = (tenantId: string, subjectId: string, id: string): MarketingDirectoryEvent => ({
  id, tenantId, subjectKind: 'contact', subjectId, sequence: 1, type: 'contact_updated', actor: 'directory', importId: null, payload: {}, occurredAt: DIRECTORY_NOW, createdAt: DIRECTORY_NOW,
});

const grantedConsent = (tenantId: string, email: string, definitionId: string) => ({
  id: `consent-${tenantId}-${email}`, tenantId, memberId: null, email, definitionId, definitionVersion: 1, wordingSnapshot: 'Newsletter consent', documentRefSnapshot: LEGAL,
  status: 'granted' as const, previousId: null, source: 'api' as const, evidence: { collectedAt: DIRECTORY_NOW, proofRef: 'fixture' }, occurredAt: DIRECTORY_NOW,
});

const member = (tenantId: string, id: string, email: string) => ({ id, tenantId, userId: `${id}-user`, email, createdAt: DIRECTORY_NOW });
const product = (tenantId: string, id: string) => ({ id, tenantId, slug: id, title: 'Course', description: 'Course', priceCents: 0, currency: 'PLN', createdAt: DIRECTORY_NOW });

beforeAll(async () => {
  fixture = await createDirectoryFixture();
  await fixture.deps.definitions.create(OTHER, {
    id: 'newsletter-other', tenantId: OTHER, key: 'newsletter', kind: 'optional_marketing', channel: 'email', doubleOptIn: false, documentRef: LEGAL, status: 'active', createdAt: DIRECTORY_NOW, updatedAt: DIRECTORY_NOW,
  }, { id: 'newsletter-other-v1', tenantId: OTHER, definitionId: 'newsletter-other', version: 1, label: 'Newsletter consent', documentVersionRef: LEGAL, createdAt: DIRECTORY_NOW, createdBy: 'owner' });
}, 60_000);
afterAll(async () => { await fixture?.close(); });

describe('contact directory statements stay inside one workspace', () => {
  it('locks an address without waiting for the same address in another workspace', async () => {
    await expect(whileUncommitted(
      fixture.db,
      (holder) => createMarketingContactRepository(holder, fixture.deps).lockAddress(OWN, 'locked@example.test'),
      (other) => createMarketingContactRepository(other, fixture.deps).lockAddress(OTHER, 'locked@example.test'),
    )).resolves.toBeUndefined();
  });

  it('appends a directory event without waiting for the same subject in another workspace', async () => {
    await expect(whileUncommitted(
      fixture.db,
      (holder) => createMarketingDirectoryEventRepository(holder).append(OWN, directoryEvent(OWN, 'locked-subject', 'locked-own')),
      (other) => createMarketingDirectoryEventRepository(other).append(OTHER, directoryEvent(OTHER, 'locked-subject', 'locked-other')),
    )).resolves.toBeUndefined();
  });

  it('numbers directory events of one subject id separately in each workspace', async () => {
    await fixture.deps.directoryEvents.append(OWN, directoryEvent(OWN, 'numbered-subject', 'numbered-own-1'));
    await fixture.deps.directoryEvents.append(OWN, directoryEvent(OWN, 'numbered-subject', 'numbered-own-2'));

    await fixture.deps.directoryEvents.append(OTHER, directoryEvent(OTHER, 'numbered-subject', 'numbered-other-1'));

    expect(await fixture.db.select({ sequence: marketingDirectoryEvents.sequence }).from(marketingDirectoryEvents)
      .where(eq(marketingDirectoryEvents.id, 'numbered-other-1'))).toEqual([{ sequence: 1 }]);
  });

  it('lists the directory events of one subject id for one workspace', async () => {
    await fixture.deps.directoryEvents.append(OWN, directoryEvent(OWN, 'listed-subject', 'listed-own'));
    await fixture.deps.directoryEvents.append(OTHER, directoryEvent(OTHER, 'listed-subject', 'listed-other'));

    expect((await fixture.deps.directoryEvents.list(OWN, 'contact', 'listed-subject')).map(({ id }) => id)).toEqual(['listed-own']);
  });

  it('ignores a consent whose definition belongs to another workspace', async () => {
    const { id, email } = await contact(OWN, 'foreign-definition');
    await fixture.db.insert(marketingConsents).values(grantedConsent(OWN, email, 'newsletter-other'));

    expect(await listedContacts(OWN, { id, consentDefinitionId: 'newsletter-other' })).toMatchObject([{ id, consentState: 'none' }]);
  });

  it('ignores a consent the same address gave in another workspace', async () => {
    const { id, email } = await contact(OWN, 'foreign-consent');
    await fixture.db.insert(marketingConsents).values(grantedConsent(OTHER, email, 'newsletter-other'));

    expect(await listedContacts(OWN, { id, consentDefinitionId: 'newsletter-other' })).toMatchObject([{ id, consentState: 'none' }]);
  });

  it('ignores a suppression stored under the same address key in another workspace', async () => {
    const { id, emailHmac } = await contact(OWN, 'foreign-suppression');
    await fixture.db.insert(suppressions).values({ id: 'foreign-suppression', tenantId: OTHER, emailHmac, reason: 'manual', createdAt: DIRECTORY_NOW });

    expect(await listedContacts(OWN, { id })).toMatchObject([{ id, suppressionReason: null }]);
  });

  it('ignores a product grant held under the same member and product ids in another workspace', async () => {
    await fixture.db.insert(members).values([OWN, OTHER].map((tenantId) => member(tenantId, 'granted-member', 'granted@example.test')));
    await fixture.db.insert(products).values([OWN, OTHER].map((tenantId) => product(tenantId, 'granted-product')));
    await fixture.db.insert(productGrants).values({ id: 'granted-elsewhere', tenantId: OTHER, memberId: 'granted-member', productId: 'granted-product', source: 'manual', startsAt: DIRECTORY_NOW, createdAt: DIRECTORY_NOW });
    expect(await contact(OWN, 'granted')).toMatchObject({ memberId: 'granted-member' });
    const { id: listId } = await list(OWN, 'granted', { kind: 'product_grant', productIds: ['granted-product'], state: 'ever' });

    expect(await listedContacts(OWN, { listId })).toEqual([]);
  });

  it('does not apply the rule of a list that belongs to another workspace', async () => {
    await contact(OWN, 'tagged', ['foreign-rule']);
    const { id: listId } = await list(OTHER, 'tagged', { kind: 'tag', tags: ['foreign-rule'], match: 'any' });

    expect(await listedContacts(OWN, { listId })).toEqual([]);
  });

  it('does not count a membership another workspace stores under the same list and contact ids', async () => {
    const { id: contactId } = await contact(OWN, 'same-membership-ids');
    const { id: listId } = await list(OWN, 'same-membership-ids');

    await rolledBack(fixture.db, async (tx) => {
      await tx.execute(sql`alter table marketing_list_memberships drop constraint marketing_membership_list_fk, drop constraint marketing_membership_contact_fk`);
      await tx.insert(marketingListMemberships).values({ tenantId: OTHER, listId, contactId, createdAt: DIRECTORY_NOW });

      expect((await createMarketingContactRepository(tx, fixture.deps).listPage(OWN, { listId, limit: 10 })).contacts).toEqual([]);
    });
  });

  it('does not show the lists another workspace put the same contact id on', async () => {
    const { id } = await contact(OWN, 'foreign-list-key');
    const { id: listId } = await list(OTHER, 'foreign-list-key');

    await rolledBack(fixture.db, async (tx) => {
      await tx.execute(sql`alter table marketing_list_memberships drop constraint marketing_membership_contact_fk`);
      await tx.insert(marketingListMemberships).values({ tenantId: OTHER, listId, contactId: id, createdAt: DIRECTORY_NOW });

      expect((await createMarketingContactRepository(tx, fixture.deps).listPage(OWN, { id, limit: 10 })).contacts).toMatchObject([{ id, listKeys: [] }]);
    });
  });

  it('does not show the key of another workspace list that an own membership names', async () => {
    const { id } = await contact(OWN, 'foreign-list-named');
    const { id: listId } = await list(OTHER, 'foreign-list-named');

    await rolledBack(fixture.db, async (tx) => {
      await tx.execute(sql`alter table marketing_list_memberships drop constraint marketing_membership_list_fk`);
      await tx.insert(marketingListMemberships).values({ tenantId: OWN, listId, contactId: id, createdAt: DIRECTORY_NOW });

      expect((await createMarketingContactRepository(tx, fixture.deps).listPage(OWN, { id, limit: 10 })).contacts).toMatchObject([{ id, listKeys: [] }]);
    });
  });

  it('does not lock or return a contact of another workspace by id', async () => {
    const own = await contact(OWN, 'lock-by-id');

    expect(await fixture.deps.contacts.findByIdForUpdate(OTHER, own.id)).toBeNull();
    expect(await fixture.deps.contacts.findByIdForUpdate(OWN, own.id)).toEqual(own);
  });

  it('does not lock or return a contact of another workspace by address', async () => {
    const own = await contact(OWN, 'lock-by-address');

    expect(await fixture.deps.contacts.findByEmailForUpdate(OTHER, own.email)).toBeNull();
    expect(await fixture.deps.contacts.findByEmailForUpdate(OWN, own.email)).toEqual(own);
  });

  it('does not link a contact to a member of another workspace with the same address', async () => {
    await fixture.db.insert(members).values(member(OTHER, 'linked-elsewhere', 'linked@example.test'));

    expect(await contact(OWN, 'linked')).toMatchObject({ memberId: null });
  });

  it('does not report an update of a contact that belongs to another workspace', async () => {
    const own = await contact(OWN, 'updated-elsewhere');

    expect(await fixture.deps.contacts.update(OTHER, own.id, { displayName: 'Changed' })).toBeNull();
    expect(await fixture.deps.contacts.findById(OWN, own.id)).toEqual(own);
  });

  it('leaves a contact stored under the same id in another workspace unchanged by an update', async () => {
    const own = await contact(OWN, 'updated-same-id');

    await rolledBack(fixture.db, async (tx) => {
      await tx.execute(sql`alter table marketing_contacts drop constraint marketing_contacts_pkey`);
      await tx.insert(marketingContacts).values({ ...own, tenantId: OTHER, displayName: 'Other workspace' });

      expect(await createMarketingContactRepository(tx, fixture.deps).update(OWN, own.id, { displayName: 'Own workspace' })).toMatchObject({ displayName: 'Own workspace' });

      expect(await createMarketingContactRepository(tx, fixture.deps).findById(OTHER, own.id)).toMatchObject({ displayName: 'Other workspace' });
    });
  });

  it('does not archive a contact of another workspace', async () => {
    const own = await contact(OWN, 'archived-elsewhere');

    expect(await fixture.deps.contacts.archive(OTHER, { contactId: own.id, archivedAt: DIRECTORY_NOW })).toBeNull();
    expect(await fixture.deps.contacts.findById(OWN, own.id)).toEqual(own);
  });
});

describe('contact list statements stay inside one workspace', () => {
  const ownMembership = async (key: string) => ({ listId: (await list(OWN, key)).id, contactIds: [(await contact(OWN, key)).id] });

  it('changes a membership without waiting for the same list and contact ids in another workspace', async () => {
    const membership = await ownMembership('membership-lock');

    expect(await whileUncommitted(
      fixture.db,
      (holder) => createMarketingListRepository(holder, fixture.deps).addMembers(OWN, membership),
      (other) => createMarketingListRepository(other, fixture.deps).removeMembers(OTHER, membership),
    )).toEqual({ changed: 0 });
  });

  it('does not take a membership of another workspace for its own', async () => {
    const membership = await ownMembership('membership-read');
    await fixture.deps.lists.addMembers(OWN, membership);

    expect(await fixture.deps.lists.removeMembers(OTHER, membership)).toEqual({ changed: 0 });
  });

  it('removes only its own membership when another workspace stores the same list and contact ids', async () => {
    const membership = await ownMembership('membership-remove');
    await fixture.deps.lists.addMembers(OWN, membership);
    const [contactId = ''] = membership.contactIds;

    await rolledBack(fixture.db, async (tx) => {
      await tx.execute(sql`alter table marketing_list_memberships drop constraint marketing_membership_list_fk, drop constraint marketing_membership_contact_fk`);
      await tx.insert(marketingListMemberships).values({ tenantId: OTHER, listId: membership.listId, contactId, createdAt: DIRECTORY_NOW });

      expect(await createMarketingListRepository(tx, fixture.deps).removeMembers(OWN, membership)).toEqual({ changed: 1 });

      expect(await tx.select({ removedAt: marketingListMemberships.removedAt }).from(marketingListMemberships)
        .where(and(eq(marketingListMemberships.tenantId, OTHER), eq(marketingListMemberships.listId, membership.listId)))).toEqual([{ removedAt: null }]);
    });
  });

  it('finds its own list under a key another workspace uses too', async () => {
    const lists = [await list(OWN, 'found-by-key'), await list(OTHER, 'found-by-key')];

    expect([await fixture.deps.lists.findByKey(OWN, 'found-by-key'), await fixture.deps.lists.findByKey(OTHER, 'found-by-key')]).toEqual(lists);
  });

  it('pages through the lists of one workspace', async () => {
    await list(OWN, 'paged');
    await list(OTHER, 'paged');

    const page = await fixture.deps.lists.listPage(OTHER, { limit: 100, archived: false });

    expect(page.lists.map(({ id }) => id)).toContain('directory-b-paged');
    expect(page.lists.filter(({ tenantId }) => tenantId !== OTHER)).toEqual([]);
  });

  it('does not save over a list of another workspace', async () => {
    const own = await list(OWN, 'saved-elsewhere');

    expect(await fixture.deps.lists.save(OTHER, { list: { ...own, name: 'Taken over', revision: 2 }, expectedRevision: 1 })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await fixture.deps.lists.findById(OWN, own.id)).toEqual(own);
  });

  it('rejects a list rule that names a consent definition of another workspace', async () => {
    const rule: MarketingListRule = { kind: 'consent_definition', definitionId: 'newsletter-other', state: 'active' };

    expect([await fixture.deps.lists.validateRule(OWN, rule), await fixture.deps.lists.validateRule(OTHER, rule)]).toEqual([false, true]);
  });

  it('rejects a list rule that names a product of another workspace', async () => {
    await fixture.db.insert(products).values(product(OTHER, 'ruled-product'));
    const rule: MarketingListRule = { kind: 'product_grant', productIds: ['ruled-product'], state: 'ever' };

    expect([await fixture.deps.lists.validateRule(OWN, rule), await fixture.deps.lists.validateRule(OTHER, rule)]).toEqual([false, true]);
  });
});
