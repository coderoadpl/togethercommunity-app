import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { DELETED_MEMBER_DISPLAY, memberSchema, memberTombstone, ok } from '#core/domain/index.js';

import { createContentHash } from '../crypto/content-hash.js';
import { createEmailHmac } from '../crypto/email-hmac.js';

import { createEmailOutboxRepository } from './email-outbox.js';
import { createMarketingContactRepository } from './marketing-contact-repositories.js';
import { eraseMarketingMemberContact } from './marketing-contact-erasure.js';
import { createSuppressionRepository } from './marketing-repositories.js';
import { createMemberErasureRepository, createMemberRepository } from './repositories.js';
import { emailEvents, emailOutbox, erasedMemberImports, marketingContacts, members, suppressions, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const before = '2026-07-21T10:00:00.000Z';
const erasedAt = '2026-07-21T11:00:00.000001Z';
const between = '2026-07-21T11:00:00.000002Z';
const latest = '2026-07-21T12:00:00.000Z';
const after = '2026-07-21T13:00:00.000Z';
const tenantId = 'boundary';
const otherTenant = 'boundary-other';
const to = 'recipient@example.test';
const hmac = createEmailHmac(Buffer.alloc(32, 1).toString('base64'));
const payload = { kind: 'm2m-transactional', subject: 'Receipt', text: 'Paid' } as const;
let fixture: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  fixture = await createTestDatabase('together_erasure_boundary', baseUrl);
}, 60000);
afterAll(async () => { await fixture?.close(); });
beforeEach(async () => {
  const { db } = fixture;
  await db.delete(emailEvents);
  await db.delete(emailOutbox);
  await db.delete(tenants);
  await db.delete(user);
  await db.insert(tenants).values([tenantId, otherTenant].map((id) => ({ id, slug: id, name: id, createdAt: before })));
});

type Reason = 'erasure' | 'complaint' | 'hard_bounce';
type SuppressionReason = Reason | 'manual' | 'unsubscribe_global';

const boundary = () => {
  const { db } = fixture;
  const outbox = createEmailOutboxRepository(db);
  const memberRepo = createMemberRepository(db, hmac);
  const suppressionRepo = createSuppressionRepository(db);
  const recipientKey = (tenant = tenantId) => hmac.compute(tenant, to);
  const enqueue = async (id: string, now: string, expected: 'accepted' | Reason, tenant = tenantId) => {
    const result = await outbox.enqueue({ id, now, tenantId: tenant, to, payload, recipientSuppressionHmac: recipientKey(tenant) });
    if (expected === 'accepted') {
      expect(result).toEqual(ok({ id }));
      return;
    }
    expect(result).toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: expected } } });
    expect(await db.select().from(emailEvents).where(eq(emailEvents.id, `${id}:skipped`)))
      .toEqual([expect.objectContaining({ tenantId: tenant, refId: id, type: 'skipped', meta: { reason: `suppressed:${expected}` } })]);
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, id))).toEqual([]);
  };
  const queued = (id: string, createdAt: string, tenant = tenantId) => db.insert(emailOutbox).values({
    id, tenantId: tenant, to, payload, kind: payload.kind, nextAttemptAt: createdAt, createdAt,
  });
  const claimAll = (now: string) => outbox.claimBatch({ now, limit: 20, attemptsCap: 5, runId: now });
  const prepare = (id: string, attempts: number, tenant = tenantId) => outbox.prepareSend(tenant, {
    id, now: after, attempts, recipientSuppressionHmac: recipientKey(tenant),
  });
  const expectTerminal = async (id: string, reason: Reason) => {
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, id))).toEqual([expect.objectContaining({
      status: 'failed', attempts: 2_147_483_647, lastError: 'suppressed', lastErrorCode: 'suppressed',
    })]);
    expect(await db.select().from(emailEvents).where(eq(emailEvents.id, `${id}:skipped:outbox`)))
      .toEqual([expect.objectContaining({ refId: id, type: 'skipped', meta: { reason: `suppressed:${reason}` } })]);
  };
  const owner = async (id: string, input: { email?: string; userId?: string; createdAt?: string } = {}) => {
    const userId = input.userId ?? id;
    await db.insert(user).values({ id: userId, name: userId, email: `${userId}@login.example.test` }).onConflictDoNothing();
    await memberRepo.create(tenantId, memberSchema.parse({
      id, tenantId, userId, email: input.email ?? to, createdAt: input.createdAt ?? after,
      displayName: null, tags: [], marketingConsents: {}, externalCustomerIds: {}, deletedAt: null,
    }));
  };
  const erase = async (id: string, at = erasedAt) => {
    const tombstone = memberTombstone(id);
    expect(await createMemberErasureRepository(db, hmac).pseudonymize(tenantId, {
      memberId: id, deletedAt: at, tombstoneEmail: tombstone.email, severedUserId: tombstone.userId,
      postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    })).toMatchObject({ alreadyDeleted: false });
  };
  const priorErasure = (id = 'historical', at = erasedAt) => db.insert(erasedMemberImports).values({
    memberId: id, tenantId, emailHmac: recipientKey(), erasedAt: at,
  });
  const suppression = (reason: SuppressionReason, createdAt = before) => suppressionRepo.record(tenantId, {
    id: `suppression-${reason}`, tenantId, emailHmac: recipientKey(), email: to, reason,
    sourceRef: null, meta: null, createdAt, liftedAt: null, liftedBy: null,
  });
  return { db, enqueue, queued, claimAll, prepare, expectTerminal, owner, memberRepo, erase, priorErasure, suppression, suppressionRepo, recipientKey };
};

type Scenario = {
  name: string;
  setup: (b: ReturnType<typeof boundary>) => Promise<void>;
  dispatch: { id: string; outcome: 'send' | 'lost' | Reason; tenant?: string }[];
};

const oldAndNew: Scenario['dispatch'] = [{ id: 'old', outcome: 'erasure' }, { id: 'fresh', outcome: 'send' }];
const cases: Scenario[] = [
  ...(['same person rejoins', 'another person registers', 'older member changes address'] as const).map((name): Scenario => ({
    name,
    setup: async (b) => {
      await b.owner('original', { createdAt: before });
      if (name === 'older member changes address') await b.owner('next', { email: 'older@example.test', createdAt: before });
      await b.enqueue('old', before, 'accepted');
      expect(await b.claimAll(before)).toMatchObject({ ok: true, value: [{ id: 'old' }] });
      await b.erase('original');
      await b.enqueue('unowned', between, 'erasure');
      if (name === 'older member changes address') {
        expect(await b.memberRepo.updateEmail(tenantId, 'next', to)).toMatchObject({ email: to });
      } else {
        await b.owner('next', { userId: name === 'same person rejoins' ? 'original' : 'next' });
      }
      await b.enqueue('fresh', after, 'accepted');
    },
    dispatch: oldAndNew,
  })),
  {
    name: 'unchecked row queued between erasure and a new owner',
    setup: async (b) => {
      await b.priorErasure();
      await b.enqueue('blocked', between, 'erasure');
      await b.queued('gap', between);
      await b.owner('next');
      await b.enqueue('fresh', after, 'accepted');
    },
    dispatch: [{ id: 'gap', outcome: 'send' }, { id: 'fresh', outcome: 'send' }],
  },
  {
    name: 'backdated suppression and member imports do not move the cutoff',
    setup: async (b) => {
      await b.priorErasure();
      expect(await b.suppression('manual', before)).toBe(true);
      await b.db.insert(members).values({ id: 'backdated', tenantId, userId: 'backdated', email: ` ${to.toUpperCase()} `, createdAt: before });
      await b.enqueue('between-import-and-erasure', before, 'erasure');
      await b.queued('old', before);
      await b.enqueue('fresh', between, 'accepted');
    },
    dispatch: oldAndNew,
  },
  {
    name: 'claimable queued and failed rows are terminalized by erasure',
    setup: async (b) => {
      await b.owner('original', { createdAt: before });
      await b.enqueue('queued', before, 'accepted');
      await b.enqueue('failed', before, 'accepted');
      await b.db.update(emailOutbox).set({ status: 'failed', attempts: 1 }).where(eq(emailOutbox.id, 'failed'));
      await b.queued('after-cutoff', between);
      await b.erase('original');
      await b.enqueue('blocked', between, 'erasure');
      await b.owner('next');
    },
    dispatch: [{ id: 'queued', outcome: 'lost' }, { id: 'failed', outcome: 'lost' }, { id: 'after-cutoff', outcome: 'send' }],
  },
  {
    name: 'sending row reclaimed after the stale lease',
    setup: async (b) => {
      await b.owner('original', { createdAt: before });
      await b.enqueue('old', before, 'accepted');
      expect(await b.claimAll(before)).toMatchObject({ ok: true, value: [{ id: 'old' }] });
      await b.erase('original');
      await b.owner('next');
      await b.enqueue('fresh', after, 'accepted');
    },
    dispatch: oldAndNew,
  },
  {
    name: 're-enqueue of the same id preserves its first creation time',
    setup: async (b) => {
      await b.enqueue('old', before, 'accepted');
      await b.priorErasure();
      await b.enqueue('blocked', between, 'erasure');
      expect(await createEmailOutboxRepository(b.db).enqueue({ id: 'old', now: between, tenantId, to, payload, recipientSuppressionHmac: b.recipientKey() }))
        .toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: 'erasure' } } });
      await b.owner('next');
      await b.enqueue('old', after, 'accepted');
      await b.enqueue('fresh', after, 'accepted');
    },
    dispatch: oldAndNew,
  },
  {
    name: 'alias erasure survives rewriting, archiving and restoring the contact',
    setup: async (b) => {
      const contacts = createMarketingContactRepository(b.db, {
        clock: { nowIso: () => latest }, ids: { nextId: () => crypto.randomUUID() }, hmac,
        contentHash: createContentHash(),
      });
      await b.owner('other-address', { email: 'primary@example.test' });
      await b.db.insert(marketingContacts).values({ id: 'alias', tenantId, memberId: 'other-address', email: to,
        emailHmac: b.recipientKey(), createdAt: before, updatedAt: before });
      await b.db.transaction((tx) => eraseMarketingMemberContact(tx, tenantId, { memberId: 'other-address', email: 'primary@example.test', deletedAt: erasedAt }, hmac));
      expect(await b.db.select().from(erasedMemberImports)).toEqual([]);
      expect(await b.db.select().from(suppressions)).toEqual([]);
      await b.enqueue('unowned-alias', between, 'erasure');
      const contact = await contacts.findById(tenantId, 'alias');
      if (contact === null) throw new Error('Missing alias contact');
      expect(await contacts.upsertByEmail(tenantId, { email: contact.email })).toMatchObject({ outcome: 'updated', contact: { emailHmac: hmac.compute(tenantId, contact.email) } });
      await contacts.update(tenantId, contact.id, { source: 'manual' });
      await contacts.archive(tenantId, { contactId: contact.id, archivedAt: latest });
      await contacts.archive(tenantId, { contactId: contact.id, archivedAt: null });
      await b.owner('next');
      await b.enqueue('alias-tie', erasedAt, 'erasure');
      await b.queued('old', erasedAt);
      await b.enqueue('fresh', between, 'accepted');
    },
    dispatch: oldAndNew,
  },
  ...(['manual', 'unsubscribe_global', null] as const).map((reason): Scenario => ({
    name: `pre-release with member import evidence and ${reason ?? 'no suppression'}`,
    setup: async (b) => {
      await b.priorErasure();
      if (reason !== null) expect(await b.suppression(reason, latest)).toBe(true);
      await b.enqueue('no-owner', between, 'erasure');
      await b.queued('unowned', between);
      await b.queued('old', before);
    },
    dispatch: [{ id: 'old', outcome: 'erasure' }, { id: 'unowned', outcome: 'erasure' }],
  })),
  {
    name: 'most recent erasure wins even with a live owner',
    setup: async (b) => {
      await b.priorErasure();
      await b.priorErasure('second', latest);
      await b.owner('next');
      await b.enqueue('between-erasures', between, 'erasure');
      await b.queued('old', between);
      await b.enqueue('fresh', after, 'accepted');
    },
    dispatch: oldAndNew,
  },
  ...(['complaint', 'hard_bounce'] as const).map((reason): Scenario => ({
    name: `${reason} takes precedence even for a live owner and mail predating erasure`,
    setup: async (b) => {
      await b.priorErasure();
      await b.owner('next');
      expect(await b.suppression(reason)).toBe(true);
      await b.enqueue('before', before, reason);
      await b.enqueue('after', after, reason);
      await b.queued('old', before);
      await b.queued('fresh', after);
    },
    dispatch: [{ id: 'old', outcome: reason }, { id: 'fresh', outcome: reason }],
  })),
  {
    name: 'another workspace has independent evidence and cannot borrow the owner',
    setup: async (b) => {
      await b.priorErasure();
      await b.db.insert(members).values({ id: 'other-owner', tenantId: otherTenant, userId: 'other-owner', email: to, createdAt: before });
      await b.enqueue('blocked', between, 'erasure');
      await b.queued('unowned', between);
      await b.enqueue('independent', before, 'accepted', otherTenant);
    },
    dispatch: [{ id: 'unowned', outcome: 'erasure' }, { id: 'independent', outcome: 'send', tenant: otherTenant }],
  },
  {
    name: 'a timestamp tie is refused while a microsecond later is accepted',
    setup: async (b) => {
      await b.priorErasure();
      await b.owner('next');
      await b.enqueue('tie', erasedAt, 'erasure');
      await b.queued('old', erasedAt);
      await b.enqueue('fresh', between, 'accepted');
    },
    dispatch: oldAndNew,
  },
  {
    name: 'staff lift cannot reopen an address without a live owner',
    setup: async (b) => {
      await b.db.insert(suppressions).values({ id: 'old-erasure', tenantId, emailHmac: b.recipientKey(), reason: 'erasure', createdAt: erasedAt });
      const existing = await b.suppressionRepo.findActive(tenantId, b.recipientKey());
      if (existing === null) throw new Error('Missing erasure suppression');
      expect(await b.suppressionRepo.lift(tenantId, { ...existing, liftedAt: latest, liftedBy: 'staff' })).toMatchObject({ liftedBy: 'staff' });
      expect(await b.suppressionRepo.findActive(tenantId, b.recipientKey())).toBeNull();
      await b.db.insert(members).values({ id: 'deleted-owner', tenantId, userId: 'deleted-owner', email: to, createdAt: before, deletedAt: latest });
      await b.enqueue('lift-does-not-open', after, 'erasure');
      await b.queued('old', before);
      await b.queued('unowned', after);
    },
    dispatch: [{ id: 'old', outcome: 'erasure' }, { id: 'unowned', outcome: 'erasure' }],
  },
];

it.each(cases)('$name', async ({ setup, dispatch }) => {
  const b = boundary();
  await setup(b);
  const claimed = await b.claimAll(after);
  if (!claimed.ok) throw new Error(claimed.error.message);
  expect(claimed.value.map(({ id }) => id).sort()).toEqual(dispatch.filter(({ outcome }) => outcome !== 'lost').map(({ id }) => id).sort());
  for (const { id, outcome, tenant } of dispatch) {
    const attempts = claimed.value.find((row) => row.id === id)?.attempts ?? 0;
    if (outcome === 'send' || outcome === 'lost') {
      expect(await b.prepare(id, attempts, tenant)).toEqual(ok(outcome));
      if (outcome === 'lost') await b.expectTerminal(id, 'erasure');
    } else {
      expect(await b.prepare(id, attempts, tenant)).toEqual(ok('skipped'));
      await b.expectTerminal(id, outcome);
    }
  }
});

it('refuses to record erasure through the generic suppression repository', async () => {
  const b = boundary();
  expect(await b.suppression('erasure')).toBe(false);
  expect(await b.db.select().from(suppressions).where(and(eq(suppressions.tenantId, tenantId), eq(suppressions.emailHmac, b.recipientKey())))).toEqual([]);
});
