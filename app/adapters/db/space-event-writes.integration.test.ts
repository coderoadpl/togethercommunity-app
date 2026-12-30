import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { spaceEventSchema, type SpaceEventChange } from '#core/domain/index.js';
import type { Ctx } from '#core/server/context.js';
import { deleteEvent, updateEvent } from '#core/server/usecases/events.js';

import type { Db } from './client.js';
import { createLockWaitWatch, SESSION_DEFAULTS } from './lock-wait-test-helpers.js';
import { createPostRepository, createSpaceEventRepository, createSpaceEventRsvpRepository } from './repositories.js';
import { posts, spaceEvents, spaces, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const CREATED = '2026-10-01T10:00:00.000Z';
const FIRST_WRITE = '2026-10-02T10:00:00.000Z';
const SECOND_WRITE = '2026-10-02T10:00:05.000Z';
const STARTS = '2026-11-01T18:00:00.000Z';
const ENDS = '2026-11-01T20:00:00.000Z';
const TENANT = 'space-event-writes';

const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_space_event_writes', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values({ id: TENANT, slug: TENANT, name: 'Acme', createdAt: CREATED });
  await database.db.insert(spaces).values({ id: 'general', tenantId: TENANT, slug: 'general', name: 'General', visibility: 'members', productIds: [], createdAt: CREATED });
});
afterAll(async () => { await database?.close(); });

const staff: Ctx = { identity: {
  userId: 'creator', email: 'creator@example.test', name: 'Creator', emailVerified: true,
  tenantAccess: 'staff', tenantId: TENANT, tenantSlug: TENANT, tenantName: 'Acme', staffRole: 'owner',
  memberId: null, image: null, memberDisplayName: null, memberBannedAt: null,
  memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
} };

const seedEvent = async (id: string, discussionRootPostId: string | null = null): Promise<void> => {
  await database.db.insert(spaceEvents).values({
    id, tenantId: TENANT, spaceId: 'general', title: 'Workshop', startsAt: STARTS, endsAt: ENDS,
    discussionRootPostId, createdByUserId: 'creator', createdAt: CREATED,
  });
};

const storedEvent = async (id: string) => {
  const [row] = await database.db.select().from(spaceEvents).where(eq(spaceEvents.id, id));
  return spaceEventSchema.parse(row);
};

const depsAt = (db: Db, now: string) => ({
  events: createSpaceEventRepository(db), eventRsvps: createSpaceEventRsvpRepository(db), clock: { nowIso: () => now },
});

const edit = (db: Db, now: string, eventId: string, change: SpaceEventChange) => updateEvent(staff, { eventId, ...change }, depsAt(db, now));

const remove = (db: Db, now: string, eventId: string) => deleteEvent(staff, { eventId }, depsAt(db, now));

const succeeded = async (writing: Promise<{ ok: boolean }>): Promise<void> => { expect(await writing).toMatchObject({ ok: true }); };

describe.each(SESSION_DEFAULTS)('a space event edit that waited for another writer, with %s as the session default', (sessionDefault) => {
  const eventId = (name: string): string => `${name}-${sessionDefault.replace(' ', '-')}`;

  it('keeps the fields another edit changed', async () => {
    const id = eventId('two-edits');
    await seedEvent(id);

    const second = await takeAfterHolderCommits({
      databaseUrl: database.url, sessionDefault,
      hold: (tx) => succeeded(edit(tx, FIRST_WRITE, id, { title: 'Renamed workshop', location: 'Online' })),
      take: (db) => edit(db, SECOND_WRITE, id, { description: 'Bring a notebook' }),
    });

    const merged = { title: 'Renamed workshop', location: 'Online', description: 'Bring a notebook', updatedAt: SECOND_WRITE };
    expect(second).toMatchObject({ ok: true, value: merged });
    expect(await storedEvent(id)).toMatchObject(merged);
  });

  it('is refused when it would end before the start another edit stored', async () => {
    const id = eventId('time-order');
    await seedEvent(id);

    const second = await takeAfterHolderCommits({
      databaseUrl: database.url, sessionDefault,
      hold: (tx) => succeeded(edit(tx, FIRST_WRITE, id, { startsAt: '2026-11-01T19:30:00.000Z' })),
      take: (db) => edit(db, SECOND_WRITE, id, { endsAt: '2026-11-01T19:00:00.000Z' }),
    });

    expect(second).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid event update payload' } });
    expect(await storedEvent(id)).toMatchObject({ startsAt: '2026-11-01T19:30:00.000Z', endsAt: ENDS, updatedAt: FIRST_WRITE });
  });

  it('does not find an event deleted meanwhile and leaves it as it was', async () => {
    const id = eventId('deleted');
    await seedEvent(id);

    const second = await takeAfterHolderCommits({
      databaseUrl: database.url, sessionDefault,
      hold: (tx) => succeeded(remove(tx, FIRST_WRITE, id)),
      take: (db) => edit(db, SECOND_WRITE, id, { title: 'Renamed workshop' }),
    });

    expect(second).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Event not found' } });
    expect(await storedEvent(id)).toMatchObject({ title: 'Workshop', updatedAt: null, deletedAt: FIRST_WRITE });
  });

  it('does not bring back the link to a discussion purged meanwhile', async () => {
    const id = eventId('purged');
    const discussionId = `discussion-${id}`;
    await database.db.insert(posts).values({
      id: discussionId, tenantId: TENANT, contextKind: 'space', contextId: 'general', rootPostId: discussionId,
      authorUserId: 'creator', authorDisplay: 'Creator', authorIsStaff: true, body: 'Discussion', createdAt: CREATED, deletedAt: CREATED,
    });
    await seedEvent(id, discussionId);

    const second = await takeAfterHolderCommits({
      databaseUrl: database.url, sessionDefault,
      hold: async (tx) => {
        expect(await createPostRepository(tx).purge(TENANT, discussionId, {
          id: `audit-${id}`, tenantId: TENANT, kind: 'post_purged', actorUserId: 'creator', actorEmail: 'creator@example.test',
          subjectMemberId: null, relatedMemberId: null, reason: 'Cleanup', at: FIRST_WRITE,
        })).toBe(true);
      },
      take: (db) => edit(db, SECOND_WRITE, id, { title: 'Renamed workshop' }),
    });

    expect(second).toMatchObject({ ok: true, value: { title: 'Renamed workshop', discussionRootPostId: null } });
    expect(await storedEvent(id)).toMatchObject({ title: 'Renamed workshop', discussionRootPostId: null });
  });
});

describe('a space event deletion that waited for another writer', () => {
  it('keeps the time of a deletion committed meanwhile', async () => {
    await seedEvent('two-deletions');

    const second = await takeAfterHolderCommits({
      databaseUrl: database.url, sessionDefault: 'read committed',
      hold: (tx) => succeeded(remove(tx, FIRST_WRITE, 'two-deletions')),
      take: (db) => remove(db, SECOND_WRITE, 'two-deletions'),
    });

    expect(second).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Event not found' } });
    expect(await storedEvent('two-deletions')).toMatchObject({ deletedAt: FIRST_WRITE });
  });

  it('keeps the fields an edit changed', async () => {
    await seedEvent('edit-then-delete');

    const second = await takeAfterHolderCommits({
      databaseUrl: database.url, sessionDefault: 'read committed',
      hold: (tx) => succeeded(edit(tx, FIRST_WRITE, 'edit-then-delete', { title: 'Renamed workshop' })),
      take: (db) => remove(db, SECOND_WRITE, 'edit-then-delete'),
    });

    expect(second).toMatchObject({ ok: true });
    expect(await storedEvent('edit-then-delete')).toMatchObject({ title: 'Renamed workshop', updatedAt: FIRST_WRITE, deletedAt: SECOND_WRITE });
  });
});
