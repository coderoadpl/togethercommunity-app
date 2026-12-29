import { describe, expect, it } from 'vitest';

import type {
  Course,
  CourseLesson,
  CourseModule,
  Post,
  Product,
  ProductPrice,
  Space,
  SpaceEvent,
  Tenant,
} from '#core/domain/index.js';

import {
  getPublicCourseStructure,
  getPublicNavigation,
  getPublicSpaceEvent,
  getPublicSpaceEvents,
  getPublicSpaceFeed,
  getPublicSpaceThread,
  type PublicCourseStructureDeps,
  type PublicNavigationDeps,
  type PublicSpaceDeps,
  type PublicSpaceEventDeps,
} from './public-surface.js';

const tenant: Tenant = {
  id: 't1',
  slug: 'acme',
  name: 'Acme',
  status: 'active',
  plan: 'hosted',
  contentVersion: 3,
};

const space = (input: {
  id: string;
  publicReadOnly: boolean;
  visibility?: Space['visibility'];
  productIds?: string[];
  position?: number;
  archivedAt?: string | null;
}): Space => ({
  id: input.id,
  tenantId: tenant.id,
  slug: input.id,
  name: `Space ${input.id}`,
  description: `About ${input.id}`,
  visibility: input.visibility ?? 'members',
  productIds: input.productIds ?? [],
  publicReadOnly: input.publicReadOnly,
  position: input.position ?? 0,
  archivedAt: input.archivedAt ?? null,
  createdAt: '1998-01-01T00:00:00.000Z',
});

const course = (id: string, publiclyVisible: boolean): Course => ({
  id,
  tenantId: tenant.id,
  name: `Course ${id}`,
  description: `About ${id}`,
  imageUrl: null,
  moduleOrder: [`module-${id}`],
  publiclyVisible,
  legacyId: null,
  createdAt: '1998-01-01T00:00:00.000Z',
});

const lesson = (id: string, isPreview: boolean): CourseLesson => ({
  id,
  tenantId: tenant.id,
  name: `Lesson ${id}`,
  isPreview,
  contents: [],
  legacyId: null,
  createdAt: '1998-01-01T00:00:00.000Z',
});

const courseModule = (courseId: string, lessonIds: string[]): CourseModule => ({
  id: `module-${courseId}`,
  tenantId: tenant.id,
  courseIds: [courseId],
  title: `Module ${courseId}`,
  prefix: null,
  name: `Module ${courseId}`,
  chapters: [{
    id: `chapter-${courseId}`,
    name: `Chapter ${courseId}`,
    contents: lessonIds.map((lessonId) => ({
      id: `content-${lessonId}`,
      name: `Lesson ${lessonId}`,
      lessonId,
    })),
  }],
  legacyId: null,
  createdAt: '1998-01-01T00:00:00.000Z',
});

const product = (id: string, lessonIds: string[], courseId: string): Product => ({
  id,
  tenantId: tenant.id,
  type: 'course',
  slug: id,
  title: `Product ${id}`,
  description: '',
  coverUrl: null,
  priceCents: 5000,
  currency: 'PLN',
  visibility: 'listed',
  salesChannel: 'any',
  deliveryMethod: 'pickup',
  published: true,
  accessItems: [{ level: 'lessons', courseId, lessonIds }],
  legacyId: null,
  createdAt: '1998-01-01T00:00:00.000Z',
});

const post = (input: {
  id: string;
  contextId: string;
  rootPostId?: string;
  parentPostId?: string | null;
  pinnedAt?: string | null;
}): Post => ({
  id: input.id,
  tenantId: tenant.id,
  contextKind: 'space',
  contextId: input.contextId,
  parentPostId: input.parentPostId ?? null,
  rootPostId: input.rootPostId ?? input.id,
  authorUserId: 'author-user',
  authorDisplay: 'Author',
  authorIsStaff: false,
  body: `Body ${input.id}`,
  bodyFormat: 'plain',
  createdAt: '1998-01-01T00:00:00.000Z',
  editedAt: null,
  deletedAt: null,
  pinnedAt: input.pinnedAt ?? null,
});

const navigationDeps = (input: {
  spaces: Space[];
  courses?: Course[];
  products?: Product[];
  defaultHomeSpaceId?: string | null;
  supportEmail?: string;
  supportUrl?: string | null;
}): PublicNavigationDeps => ({
  spaces: { list: async () => input.spaces.filter((row) => row.archivedAt === null) },
  courses: { list: async () => input.courses ?? [] },
  products: { listPublishedByTenant: async () => (input.products ?? []).filter((row) => row.published) },
  tenants: {
    findSettings: async () => ({
      name: tenant.name,
      socialLinks: [],
      signInNotice: { enabled: false, text: '' },
      billingPortalUrl: null,
      bunnyStreamLibraryId: null,
      bunnyStreamCdnHostname: null,
      logoUrl: null,
      logoDarkUrl: null,
      accentColor: null,
      accentLight: null,
      faviconUrl: null,
      ogTitle: null,
      ogDescription: null,
      ogImageUrl: null,
      supportEmail: input.supportEmail ?? null,
      supportUrl: input.supportUrl ?? null,
      termsUrl: null,
      privacyUrl: null,
      defaultHomeSpaceId: input.defaultHomeSpaceId ?? null,
    }),
  },
});

const structureDeps = (input: {
  courses: Course[];
  modules: CourseModule[];
  lessons: CourseLesson[];
  products?: Product[];
  prices?: ProductPrice[];
}): PublicCourseStructureDeps => ({
  prices: { listActiveByProducts: async () => input.prices ?? [] },
  tenants: { findSettings: async () => null },
  courses: { findById: async (_tenantId, id) => input.courses.find((row) => row.id === id) ?? null },
  modules: { list: async () => input.modules },
  lessons: { listOutlines: async () => input.lessons },
  products: { listPublishedByTenant: async () => input.products ?? [] },
});

const spaceDeps = (input: {
  spaces: Space[];
  posts?: Post[];
  pinned?: Post[];
  replies?: Post[];
}): PublicSpaceDeps => ({
  spaces: { findById: async (_tenantId, id) => input.spaces.find((row) => row.id === id) ?? null },
  posts: {
    findById: async (_tenantId, id) => (input.posts ?? []).find((row) => row.id === id) ?? null,
    listThreadsForContext: async (_tenantId, query) => ({
      threads: (input.posts ?? [])
        .filter((row) => row.contextId === query.contextId && row.parentPostId === null)
        .map((row) => ({ post: row, replyCount: 2 })),
      nextCursor: null,
    }),
    listPinnedForContext: async () => input.pinned ?? [],
    listRepliesForRoots: async (_tenantId, rootPostIds) => new Map(rootPostIds.map((rootPostId) => [
      rootPostId, (input.replies ?? []).filter((row) => row.rootPostId === rootPostId),
    ])),
    countRepliesIncludingDeleted: async (_tenantId, rootPostIds) => new Map(rootPostIds.map((rootPostId) => [
      rootPostId, (input.replies ?? []).filter((row) => row.rootPostId === rootPostId).length,
    ])),
  },
  reactions: {
    summarize: async (_tenantId, query) =>
      new Map(
        query.postIds.map((postId) => [
          postId,
          [{ emoji: '👍' as const, count: 2, viewerReacted: query.viewerUserId === 'author-user' }],
        ]),
      ),
  },
});

const PUBLIC_NOW = '2026-09-01T10:00:00.000Z';

const spaceEvent = (input: {
  id: string;
  spaceId: string;
  startsAt?: string;
  endsAt?: string;
  deletedAt?: string | null;
  liveEmbedUrl?: string | null;
  url?: string | null;
  replayUrl?: string | null;
}): SpaceEvent => ({
  id: input.id,
  tenantId: tenant.id,
  spaceId: input.spaceId,
  title: `Event ${input.id}`,
  description: null,
  startsAt: input.startsAt ?? '2026-09-02T18:00:00.000Z',
  endsAt: input.endsAt ?? '2026-09-02T20:00:00.000Z',
  location: null,
  url: input.url ?? null,
  liveEmbedUrl: input.liveEmbedUrl ?? null,
  replayUrl: input.replayUrl ?? null,
  discussionRootPostId: null,
  createdByUserId: 'staff-user',
  createdAt: '1998-01-01T00:00:00.000Z',
  updatedAt: null,
  deletedAt: input.deletedAt ?? null,
});

const eventDeps = (input: { spaces: Space[]; events?: SpaceEvent[] }): PublicSpaceEventDeps => ({
  spaces: { findById: async (_tenantId, id) => input.spaces.find((row) => row.id === id) ?? null },
  events: {
    findById: async (_tenantId, id) => (input.events ?? []).find((row) => row.id === id) ?? null,
    listForSpace: async (_tenantId, query) => ({
      events: (input.events ?? []).filter(
        (row) =>
          row.spaceId === query.spaceId &&
          row.deletedAt === null &&
          (query.scope === 'upcoming' ? row.endsAt >= query.now : row.endsAt < query.now),
      ),
      nextCursor: null,
    }),
  },
  eventRsvps: {
    countsForEvents: async (_tenantId, eventIds) =>
      new Map(eventIds.map((id) => [id, { going: 4, notGoing: 1 }])),
  },
  clock: { nowIso: () => PUBLIC_NOW },
});

describe('public space events', () => {
  const open = space({ id: 'open', publicReadOnly: true });
  const closed = space({ id: 'closed', publicReadOnly: false });

  it('lists the events of a publicly readable space with counts and no viewer answer', async () => {
    const result = await getPublicSpaceEvents(
      tenant,
      { spaceId: open.id },
      eventDeps({ spaces: [open], events: [spaceEvent({ id: 'e1', spaceId: open.id })] }),
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        events: [{ id: 'e1', goingCount: 4, notGoingCount: 1, viewerRsvp: null, liveNow: false }],
        nextCursor: null,
      },
    });
  });

  it('never exposes the creating account', async () => {
    const result = await getPublicSpaceEvents(
      tenant,
      { spaceId: open.id },
      eventDeps({ spaces: [open], events: [spaceEvent({ id: 'e1', spaceId: open.id })] }),
    );

    expect(JSON.stringify(result)).not.toContain('staff-user');
  });

  it('answers not_found for spaces that are not publicly readable', async () => {
    const deps = eventDeps({
      spaces: [closed, space({ id: 'retired', publicReadOnly: true, archivedAt: PUBLIC_NOW })],
      events: [spaceEvent({ id: 'e1', spaceId: closed.id })],
    });

    for (const spaceId of [closed.id, 'retired', 'missing']) {
      expect(await getPublicSpaceEvents(tenant, { spaceId }, deps)).toMatchObject({
        ok: false,
        error: { code: 'not_found' },
      });
      expect(await getPublicSpaceEvent(tenant, { spaceId, eventId: 'e1' }, deps)).toMatchObject({
        ok: false,
        error: { code: 'not_found' },
      });
    }
  });

  it('answers not_found for a deleted event or one outside the requested space', async () => {
    const deps = eventDeps({
      spaces: [open, space({ id: 'other', publicReadOnly: true })],
      events: [
        spaceEvent({ id: 'e-gone', spaceId: open.id, deletedAt: PUBLIC_NOW }),
        spaceEvent({ id: 'e-other', spaceId: 'other' }),
      ],
    });

    for (const eventId of ['e-gone', 'e-other', 'e-missing']) {
      expect(await getPublicSpaceEvent(tenant, { spaceId: open.id, eventId }, deps)).toMatchObject({
        ok: false,
        error: { code: 'not_found' },
      });
    }
  });

  it('shows the live embed of an ongoing event', async () => {
    const result = await getPublicSpaceEvent(
      tenant,
      { spaceId: open.id, eventId: 'e-live' },
      eventDeps({
        spaces: [open],
        events: [
          spaceEvent({
            id: 'e-live',
            spaceId: open.id,
            startsAt: '2026-09-01T09:00:00.000Z',
            endsAt: '2026-09-01T11:00:00.000Z',
            liveEmbedUrl: 'https://iframe.example/embed/1/2',
          }),
        ],
      }),
    );

    expect(result).toMatchObject({ ok: true, value: { liveNow: true, viewerRsvp: null } });
  });

  it('withholds join, live and replay links from anonymous viewers', async () => {
    const deps = eventDeps({
      spaces: [open],
      events: [
        spaceEvent({
          id: 'e-live',
          spaceId: open.id,
          startsAt: '2026-09-01T09:00:00.000Z',
          endsAt: '2026-09-01T11:00:00.000Z',
          liveEmbedUrl: 'https://iframe.example/embed/1/2',
          url: 'https://meet.example/join',
          replayUrl: 'https://iframe.example/replay/1/2',
        }),
      ],
    });

    expect(
      await getPublicSpaceEvent(tenant, { spaceId: open.id, eventId: 'e-live' }, deps),
    ).toMatchObject({
      ok: true,
      value: { url: null, liveEmbedUrl: null, replayUrl: null, liveNow: true },
    });
    expect(await getPublicSpaceEvents(tenant, { spaceId: open.id }, deps)).toMatchObject({
      ok: true,
      value: { events: [{ url: null, liveEmbedUrl: null, replayUrl: null }] },
    });
  });

  it('rejects a page above the clamped limit', async () => {
    const result = await getPublicSpaceEvents(
      tenant,
      { spaceId: open.id, limit: 1000 },
      eventDeps({ spaces: [open] }),
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});

describe('getPublicNavigation', () => {
  it('lists publicly readable spaces by position and publicly visible courses', async () => {
    const result = await getPublicNavigation(
      tenant,
      navigationDeps({
        spaces: [
          space({
            id: 'second',
            publicReadOnly: true,
            position: 2,
            visibility: 'product',
            productIds: ['p1'],
          }),
          space({ id: 'first', publicReadOnly: true, position: 1 }),
          space({ id: 'members', publicReadOnly: false }),
        ],
        courses: [course('open', true), course('hidden', false)],
        products: [product('p1', [], 'open')],
      }),
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        spaces: [
          { id: 'first', publicReadOnly: true, products: [] },
          { id: 'second', publicReadOnly: true, products: [{ id: 'p1', title: 'Product p1' }] },
        ],
        courses: [{ id: 'open', name: 'Course open', description: 'About open', imageUrl: null }],
        lockedSpaces: [],
      },
    });
  });

  it('advertises only product-gated spaces backed by a published product', async () => {
    const result = await getPublicNavigation(
      tenant,
      navigationDeps({
        spaces: [
          space({ id: 'sellable', publicReadOnly: false, visibility: 'product', productIds: ['p1'] }),
          space({ id: 'draft-gated', publicReadOnly: false, visibility: 'product', productIds: ['p2'] }),
          space({ id: 'members', publicReadOnly: false }),
        ],
        products: [product('p1', [], 'open')],
      }),
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        lockedSpaces: [
          {
            id: 'sellable',
            productIds: ['p1'],
            products: [{ id: 'p1', title: 'Product p1' }],
          },
        ],
      },
    });
  });

  it('never advertises a product sold only through sales links as a locked-space purchase', async () => {
    const result = await getPublicNavigation(
      tenant,
      navigationDeps({
        spaces: [
          space({ id: 'link-only', publicReadOnly: false, visibility: 'product', productIds: ['p-link'] }),
          space({ id: 'mixed', publicReadOnly: false, visibility: 'product', productIds: ['p-link', 'p1'] }),
        ],
        products: [{ ...product('p-link', [], 'open'), salesChannel: 'sales_links_only' }, product('p1', [], 'open')],
      }),
    );

    expect(result).toMatchObject({ ok: true, value: { lockedSpaces: [{ id: 'mixed', productIds: ['p1'], products: [{ id: 'p1' }] }] } });
    expect(JSON.stringify(result)).not.toContain('p-link');
  });

  it('uses the published checkout product when a draft product is listed first', async () => {
    const result = await getPublicNavigation(
      tenant,
      navigationDeps({
        spaces: [
          space({
            id: 'draft-first',
            publicReadOnly: false,
            visibility: 'product',
            productIds: ['p-draft', 'p1'],
          }),
        ],
        products: [
          { ...product('p-draft', [], 'open'), published: false },
          product('p1', [], 'open'),
        ],
      }),
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        lockedSpaces: [
          {
            id: 'draft-first',
            productIds: ['p1'],
            products: [{ id: 'p1', title: 'Product p1' }],
          },
        ],
      },
    });
  });

  it('resolves the configured home space and falls back to the first public space', async () => {
    const spaces = [
      space({ id: 'second', publicReadOnly: true, position: 2 }),
      space({ id: 'first', publicReadOnly: true, position: 1 }),
    ];

    expect(
      await getPublicNavigation(tenant, navigationDeps({ spaces, defaultHomeSpaceId: 'second' })),
    ).toMatchObject({ ok: true, value: { defaultHomeSpaceId: 'second' } });

    expect(
      await getPublicNavigation(tenant, navigationDeps({ spaces, defaultHomeSpaceId: 'members' })),
    ).toMatchObject({ ok: true, value: { defaultHomeSpaceId: 'first' } });

    expect(
      await getPublicNavigation(tenant, navigationDeps({ spaces: [], defaultHomeSpaceId: 'first' })),
    ).toMatchObject({ ok: true, value: { defaultHomeSpaceId: null, spaces: [] } });
  });
});

describe('getPublicCourseStructure', () => {
  const open = course('open', true);
  const hidden = course('hidden', false);
  const modules = [courseModule('open', ['preview', 'paid'])];
  const courseLessons = [lesson('preview', true), lesson('paid', false)];

  it('unlocks preview lessons and keeps the rest behind their upsell product', async () => {
    const result = await getPublicCourseStructure(
      tenant,
      open.id,
      structureDeps({
        courses: [open],
        modules,
        lessons: courseLessons,
        products: [product('p1', ['paid'], open.id)],
      }),
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        courseId: open.id,
        accessStatus: 'partially-accessible',
        modules: [{
          accessStatus: 'partially-accessible',
          chapters: [{
            accessStatus: 'partially-accessible',
            lessons: [
              { lessonId: 'preview', accessStatus: 'fully-accessible' },
              { lessonId: 'paid', accessStatus: 'not-accessible', unlockProductId: 'p1' },
            ],
          }],
        }],
      },
    });
  });


  it('returns a linked published product even for an empty curriculum and uses its checkout price', async () => {
    const result = await getPublicCourseStructure(tenant, open.id, structureDeps({
      courses: [{ ...open, salesUrl: 'https://courses.example.org/offer' }], modules: [], lessons: [],
      products: [{ ...product('draft', [], open.id), published: false, priceCents: 0 }, product('unrelated', [], 'other'), product('paid', [], open.id)],
      prices: [{ id: 'price', productId: 'paid', tenantId: tenant.id, kind: 'recurring', interval: 'year', amountCents: 9900, currency: 'EUR', active: true, createdAt: '2026-01-01T00:00:00.000Z' }],
    }));
    expect(result).toMatchObject({ ok: true, value: { offer: {
      salesUrl: 'https://courses.example.org/offer',
      product: { id: 'paid', priceCents: 9900, currency: 'EUR', interval: 'year' },
    } } });
  });

  it('returns no product for draft or unrelated products', async () => {
    const result = await getPublicCourseStructure(tenant, open.id, structureDeps({
      courses: [open], modules: [], lessons: [],
      products: [{ ...product('draft', [], open.id), published: false }, product('other', [], 'other'), { ...product('hidden', [], open.id), visibility: 'unlisted' }],
    }));
    expect(result).toMatchObject({ ok: true, value: { offer: { product: null, salesUrl: null, supportUrl: null } } });
  });

  it('never offers a product sold only through sales links for the course', async () => {
    const result = await getPublicCourseStructure(tenant, open.id, structureDeps({
      courses: [open], modules: [], lessons: [],
      products: [{ ...product('link-only', [], open.id), salesChannel: 'sales_links_only', priceCents: 100 }],
    }));
    expect(result).toMatchObject({ ok: true, value: { offer: { product: null } } });
  });

  it.each(['https://courses.example.org/contact', null])('exposes only the public contact URL (%s)', async (supportUrl) => {
    const supportEmail = 'staff@example.org';
    const result = await getPublicCourseStructure(tenant, open.id, {
      ...structureDeps({ courses: [open], modules: [], lessons: [] }),
      tenants: navigationDeps({ spaces: [], supportEmail, supportUrl }).tenants,
    });

    expect(result).toMatchObject({ ok: true, value: { offer: { supportUrl } } });
    expect(JSON.stringify(result)).not.toContain(supportEmail);
    if (!result.ok) throw new Error('Expected public course structure');
    expect(result.value.offer).not.toHaveProperty('contactEmail');
    expect(result.value.offer).not.toHaveProperty('supportEmail');
  });

  describe('preview lesson counts', () => {
    const moduleWithChapters = (id: string, chapters: Record<string, string[]>): CourseModule => ({
      ...courseModule(open.id, []),
      id,
      name: `Module ${id}`,
      title: `Module ${id}`,
      chapters: Object.entries(chapters).map(([chapterId, lessonIds]) => ({
        id: chapterId,
        name: `Chapter ${chapterId}`,
        contents: lessonIds.map((lessonId) => ({ id: `content-${chapterId}-${lessonId}`, name: `Lesson ${lessonId}`, lessonId })),
      })),
    });
    const countsOf = async (modules: CourseModule[], lessons: CourseLesson[]) => {
      const result = await getPublicCourseStructure(tenant, open.id, structureDeps({
        courses: [{ ...open, moduleOrder: modules.map((module) => module.id) }],
        modules,
        lessons,
        products: [],
      }));
      if (!result.ok) throw new Error('Expected public course structure');
      return result.value.modules.map((module) => ({
        id: module.id,
        lessonCount: module.lessonCount,
        previewLessonCount: module.previewLessonCount,
        chapters: module.chapters.map((chapter) => [chapter.id, chapter.previewLessonCount, chapter.lessonCount]),
      }));
    };

    it('counts a module across all of its chapters and each chapter on its own lessons', async () => {
      expect(await countsOf(
        [moduleWithChapters('m1', { c1: ['free-a', 'paid-a', 'paid-b'], c2: ['paid-c', 'free-b'], c3: ['paid-d'] })],
        [lesson('free-a', true), lesson('free-b', true), lesson('paid-a', false), lesson('paid-b', false), lesson('paid-c', false), lesson('paid-d', false)],
      )).toEqual([{
        id: 'm1',
        lessonCount: 6,
        previewLessonCount: 2,
        chapters: [['c1', 1, 3], ['c2', 1, 2], ['c3', 0, 1]],
      }]);
    });

    it('counts lessons placed directly under a single-chapter module', async () => {
      expect(await countsOf(
        [moduleWithChapters('m1', { c1: ['free-a', 'paid-a'] })],
        [lesson('free-a', true), lesson('paid-a', false)],
      )).toEqual([{ id: 'm1', lessonCount: 2, previewLessonCount: 1, chapters: [['c1', 1, 2]] }]);
    });

    it('reports zero previews, all previews and an empty module', async () => {
      expect(await countsOf(
        [
          moduleWithChapters('none', { c1: ['paid-a', 'paid-b'] }),
          moduleWithChapters('all', { c2: ['free-a'], c3: ['free-b'] }),
          moduleWithChapters('empty', {}),
          moduleWithChapters('empty-chapter', { c4: [] }),
        ],
        [lesson('free-a', true), lesson('free-b', true), lesson('paid-a', false), lesson('paid-b', false)],
      )).toEqual([
        { id: 'none', lessonCount: 2, previewLessonCount: 0, chapters: [['c1', 0, 2]] },
        { id: 'all', lessonCount: 2, previewLessonCount: 2, chapters: [['c2', 1, 1], ['c3', 1, 1]] },
        { id: 'empty', lessonCount: 0, previewLessonCount: 0, chapters: [] },
        { id: 'empty-chapter', lessonCount: 0, previewLessonCount: 0, chapters: [['c4', 0, 0]] },
      ]);
    });

    it('derives the counts only from the preview flags the structure already carries', async () => {
      const result = await getPublicCourseStructure(tenant, open.id, structureDeps({
        courses: [{ ...open, moduleOrder: ['m1'] }],
        modules: [moduleWithChapters('m1', { c1: ['free-a', 'paid-a'], c2: ['paid-b'] })],
        lessons: [lesson('free-a', true), lesson('paid-a', false), lesson('paid-b', false)],
        products: [],
      }));
      if (!result.ok) throw new Error('Expected public course structure');
      for (const module of result.value.modules) {
        const lessons = module.chapters.flatMap((chapter) => chapter.lessons);
        expect(module.lessonCount).toBe(lessons.length);
        expect(module.previewLessonCount).toBe(lessons.filter((entry) => entry.isPreview === true).length);
        for (const chapter of module.chapters) {
          expect(chapter.lessonCount).toBe(chapter.lessons.length);
          expect(chapter.previewLessonCount).toBe(chapter.lessons.filter((entry) => entry.isPreview === true).length);
        }
      }
    });
  });

  it('answers not_found for missing and non-public courses alike', async () => {
    const deps = structureDeps({ courses: [hidden], modules: [], lessons: [] });

    expect(await getPublicCourseStructure(tenant, hidden.id, deps)).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    expect(await getPublicCourseStructure(tenant, 'absent', deps)).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
  });
});

describe('getPublicSpaceFeed', () => {
  const open = space({ id: 'open', publicReadOnly: true });

  it('projects the feed without a viewer', async () => {
    const pinned = post({ id: 'pinned', contextId: open.id, pinnedAt: '1998-02-01T00:00:00.000Z' });
    const thread = post({ id: 'thread', contextId: open.id });
    const result = await getPublicSpaceFeed(
      tenant,
      { spaceId: open.id },
      spaceDeps({
        spaces: [open],
        posts: [pinned, thread],
        pinned: [pinned],
        replies: [post({ id: 'reply', contextId: open.id, rootPostId: 'pinned', parentPostId: 'pinned' })],
      }),
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        spaceId: open.id,
        isFollowing: false,
        pinned: [{ id: 'pinned', isOwn: false, replyCount: 1, reactions: [{ viewerReacted: false }] }],
        items: [{ id: 'thread', isOwn: false, replyCount: 2 }],
        nextCursor: null,
      },
    });
  });

  it('answers not_found for private, archived and unknown spaces', async () => {
    const deps = spaceDeps({
      spaces: [
        space({ id: 'private', publicReadOnly: false }),
        space({ id: 'retired', publicReadOnly: true, archivedAt: '1998-02-01T00:00:00.000Z' }),
      ],
    });

    for (const spaceId of ['private', 'retired', 'absent']) {
      expect(await getPublicSpaceFeed(tenant, { spaceId }, deps)).toMatchObject({
        ok: false,
        error: { code: 'not_found' },
      });
    }
  });

  it('rejects a malformed feed query', async () => {
    const result = await getPublicSpaceFeed(tenant, { spaceId: '' }, spaceDeps({ spaces: [open] }));

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});

describe('getPublicSpaceThread', () => {
  const open = space({ id: 'open', publicReadOnly: true });
  const root = post({ id: 'root', contextId: open.id });
  const reply = post({ id: 'reply', contextId: open.id, rootPostId: 'root', parentPostId: 'root' });
  const nested = post({ id: 'nested', contextId: open.id, rootPostId: 'root', parentPostId: 'reply' });

  it('returns the thread with nested replies and no viewer state', async () => {
    const result = await getPublicSpaceThread(
      tenant,
      { spaceId: open.id, postId: root.id },
      spaceDeps({ spaces: [open], posts: [root], replies: [reply, nested] }),
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        nextCursor: null,
        viewerSubscriptions: {},
        threads: [{
          id: 'root',
          isOwn: false,
          replyCount: 2,
          replies: [{ id: 'reply', replyCount: 1, replies: [{ id: 'nested' }] }],
        }],
      },
    });
  });

  it('answers not_found for a post that is not a root of the requested space', async () => {
    const deps = spaceDeps({
      spaces: [open, space({ id: 'other', publicReadOnly: true })],
      posts: [post({ id: 'elsewhere', contextId: 'other' }), reply],
    });

    expect(
      await getPublicSpaceThread(tenant, { spaceId: open.id, postId: 'elsewhere' }, deps),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(
      await getPublicSpaceThread(tenant, { spaceId: open.id, postId: reply.id }, deps),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(
      await getPublicSpaceThread(tenant, { spaceId: open.id, postId: 'absent' }, deps),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it.each([null, 'author', 'moderator'] as const)('lists %s deleted roots in public feeds and permalinks', async (deletedBy) => {
    const root = { ...post({ id: 'deleted-root', contextId: open.id }), deletedAt: PUBLIC_NOW, deletedBy };
    const deps = spaceDeps({ spaces: [open], posts: [root] });
    deps.posts.listThreadsForContext = async () => ({ threads: [{ post: root, replyCount: 0 }], nextCursor: null });
    const feed = await getPublicSpaceFeed(tenant, { spaceId: open.id }, deps);
    expect(feed).toMatchObject({ ok: true, value: { items: [{ id: root.id, deletedAt: PUBLIC_NOW, replyCount: 0 }] } });
    const thread = await getPublicSpaceThread(tenant, { spaceId: open.id, postId: root.id }, deps);
    expect(thread).toMatchObject({ ok: true, value: { threads: [{ id: root.id, deletedAt: PUBLIC_NOW, replyCount: 0, replies: [] }] } });
  });

  it('rejects a malformed thread query', async () => {
    const result = await getPublicSpaceThread(
      tenant,
      { spaceId: open.id },
      spaceDeps({ spaces: [open] }),
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});

describe('anonymous avatar boundary', () => {
  const open = space({ id: 'open', publicReadOnly: true });
  const root = post({ id: 'root', contextId: open.id });
  const reply = post({ id: 'reply', contextId: open.id, rootPostId: 'root', parentPostId: 'root' });

  it('never emits an avatar url on the public feed or thread', async () => {
    const deps = spaceDeps({ spaces: [open], posts: [root], replies: [reply] });
    const feed = await getPublicSpaceFeed(tenant, { spaceId: open.id }, deps);
    const thread = await getPublicSpaceThread(tenant, { spaceId: open.id, postId: root.id }, deps);

    expect(feed).toMatchObject({ ok: true, value: { items: [{ authorAvatarUrl: null }] } });
    expect(thread).toMatchObject({
      ok: true,
      value: { threads: [{ authorAvatarUrl: null, replies: [{ authorAvatarUrl: null }] }] },
    });
    expect(JSON.stringify([feed, thread])).not.toContain('gravatar.com');
  });
});


it('hides archived courses from public navigation and catalog until restored', async () => {
  const archived = { ...course('archived', true), archivedAt: PUBLIC_NOW };
  const courses: Course[] = [archived];
  const navigation = navigationDeps({ spaces: [], courses });
  const structure = structureDeps({ courses, modules: [], lessons: [] });
  expect(await getPublicNavigation(tenant, navigation)).toMatchObject({ ok: true, value: { courses: [] } });
  expect(await getPublicCourseStructure(tenant, archived.id, structure)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  courses[0] = { ...archived, archivedAt: null };
  expect(await getPublicNavigation(tenant, navigation)).toMatchObject({ ok: true, value: { courses: [{ id: archived.id }] } });
  expect(await getPublicCourseStructure(tenant, archived.id, structure)).toMatchObject({ ok: true });
});

describe('getPublicCourseStructure with the course already read by the route', () => {
  const open = course('open', true);
  const hidden = course('hidden', false);
  const input = {
    courses: [open, hidden],
    modules: [courseModule('open', ['preview', 'paid']), courseModule('hidden', ['paid'])],
    lessons: [lesson('preview', true), { ...lesson('paid', false), contents: [{ type: 'html' as const, html: '<p>paid lesson body</p>' }] }],
    products: [product('p1', ['paid'], open.id)],
  };

  it('answers exactly like its own course read and never carries a lesson body', async () => {
    const own = await getPublicCourseStructure(tenant, open.id, structureDeps(input));
    const handed = await getPublicCourseStructure(tenant, open.id, structureDeps(input), open);
    expect(own.ok).toBe(true);
    expect(handed).toEqual(own);
    expect(JSON.stringify(handed)).not.toContain('paid lesson body');
  });

  it('does not read the course a second time', async () => {
    let reads = 0;
    const counting = structureDeps(input);
    const result = await getPublicCourseStructure(tenant, open.id, {
      ...counting,
      courses: { findById: async (tenantId, id) => { reads += 1; return counting.courses.findById(tenantId, id); } },
    }, open);
    expect(result.ok).toBe(true);
    expect(reads).toBe(0);
  });

  it.each([
    ['a hidden course', hidden.id, hidden],
    ['an archived course', open.id, { ...open, archivedAt: '2026-06-01T00:00:00.000Z' }],
    ['a course of another workspace', open.id, { ...open, tenantId: 't-other' }],
    ['another course than the requested one', hidden.id, open],
  ])('checks the stored course itself when handed %s', async (_label, courseId, handed) => {
    const expected = await getPublicCourseStructure(tenant, courseId, structureDeps(input));
    expect(await getPublicCourseStructure(tenant, courseId, structureDeps(input), handed)).toEqual(expected);
  });

  it('refuses a handed course that the workspace does not store', async () => {
    const forged = { ...course('forged', true), tenantId: 't-other' };
    expect(await getPublicCourseStructure(tenant, forged.id, structureDeps(input), forged)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});
