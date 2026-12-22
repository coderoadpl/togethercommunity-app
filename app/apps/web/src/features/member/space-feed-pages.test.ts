import { describe, expect, it } from 'vitest';

import type { SpaceFeed, SpaceFeedItem } from '#core/domain/index.js';

import { feedPostDomId, keepFirstFeedPage, mergeSpaceFeedPages, type SpaceFeedPages } from './space-feed-pages.js';

const post = (id: string): SpaceFeedItem => ({
  id,
  tenantId: 't1',
  contextKind: 'space',
  contextId: 's1',
  parentPostId: null,
  rootPostId: id,
  isOwn: false,
  authorDisplay: 'Olivia Author',
  authorIsStaff: false,
  authorAvatarUrl: null,
  body: `Post ${id}`,
  bodyFormat: 'plain',
  bodyHtml: `Post ${id}`,
  bodyPlainText: `Post ${id}`,
  createdAt: '2026-07-20T08:00:00.000Z',
  editedAt: null,
  deletedAt: null,
  pinnedAt: null,
  replyCount: 0,
  reactions: [],
});

const page = (input: Partial<SpaceFeed> & { items: SpaceFeedItem[] }): { feed: SpaceFeed } => ({
  feed: { spaceId: 's1', pinned: [], nextCursor: null, isFollowing: false, ...input },
});

const ids = (items: SpaceFeedItem[] | undefined) => items?.map((item) => item.id);

describe('mergeSpaceFeedPages', () => {
  it('has no feed before the first page arrives', () => {
    expect(mergeSpaceFeedPages([])).toBeUndefined();
  });

  it('returns a single page unchanged', () => {
    const only = page({ items: [post('p1'), post('p2')], pinned: [post('pin')], nextCursor: 'c2', isFollowing: true });

    expect(mergeSpaceFeedPages([only])).toEqual(only.feed);
  });

  it('appends later pages in order', () => {
    const merged = mergeSpaceFeedPages([
      page({ items: [post('p1'), post('p2')], nextCursor: 'c2' }),
      page({ items: [post('p3')], nextCursor: 'c3' }),
      page({ items: [post('p4')] }),
    ]);

    expect(ids(merged?.items)).toEqual(['p1', 'p2', 'p3', 'p4']);
  });

  it('keeps the first copy of a post that two pages both return', () => {
    const merged = mergeSpaceFeedPages([
      page({ items: [post('p1'), post('p2')], nextCursor: 'c2' }),
      page({ items: [{ ...post('p2'), body: 'Later copy' }, post('p3')] }),
    ]);

    expect(ids(merged?.items)).toEqual(['p1', 'p2', 'p3']);
    expect(merged?.items[1]?.body).toBe('Post p2');
  });

  it('takes pinned posts and the follow state from the first page only', () => {
    const merged = mergeSpaceFeedPages([
      page({ items: [post('p1')], pinned: [post('pin-1')], isFollowing: true, nextCursor: 'c2' }),
      page({ items: [post('p2')], pinned: [post('pin-2')], isFollowing: false }),
    ]);

    expect(ids(merged?.pinned)).toEqual(['pin-1']);
    expect(merged?.isFollowing).toBe(true);
  });
});

describe('keepFirstFeedPage', () => {
  it('leaves a missing cache entry missing', () => {
    expect(keepFirstFeedPage(undefined)).toBeUndefined();
  });

  it('returns the same object when only one page is loaded', () => {
    const single: SpaceFeedPages = { pages: [page({ items: [post('p1')] })], pageParams: [undefined] };

    expect(keepFirstFeedPage(single)).toBe(single);
  });

  it('drops every page and page parameter after the first', () => {
    const first = page({ items: [post('p1')], nextCursor: 'c2' });
    const loaded: SpaceFeedPages = {
      pages: [first, page({ items: [post('p2')], nextCursor: 'c3' }), page({ items: [post('p3')] })],
      pageParams: [undefined, 'c2', 'c3'],
    };

    expect(keepFirstFeedPage(loaded)).toEqual({ pages: [first], pageParams: [undefined] });
  });
});

describe('feedPostDomId', () => {
  it('derives a stable element id from the post id', () => {
    expect(feedPostDomId('p1')).toBe('space-feed-post-p1');
    expect(feedPostDomId('p1')).not.toBe(feedPostDomId('p2'));
  });
});
