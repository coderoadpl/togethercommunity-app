import { QueryClient } from '@tanstack/query-core';
import { describe, expect, it } from 'vitest';

import type { SpaceFeedItem } from '#core/domain/index.js';

import { createApiClient } from './http.js';
import { spaceFeedPagesQuery, spaceFeedQuery, spacesInvalidates } from './queries.js';

const post = (id: string): SpaceFeedItem => ({
  id,
  tenantId: 'tenant-1',
  contextKind: 'space',
  contextId: 'space-1',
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

const feedPage = (postIds: string[], nextCursor: string | null) => ({
  ok: true,
  data: {
    feed: { spaceId: 'space-1', items: postIds.map(post), pinned: [], nextCursor, isFollowing: false },
  },
});

const feedApi = (pages: Record<string, ReturnType<typeof feedPage>>, requests: string[]) =>
  createApiClient({
    baseUrl: 'https://acme.togethercommunity.app',
    fetchImpl: async (url) => {
      const { pathname, searchParams } = new URL(String(url));
      requests.push(`${pathname} cursor=${searchParams.get('cursor') ?? '-'}`);
      return Response.json(pages[searchParams.get('cursor') ?? 'first']);
    },
  });

const newQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('spaceFeedPagesQuery', () => {
  it('keys the pages under the spaces scope, apart from the single-page feed', () => {
    const api = feedApi({}, []);

    expect(spaceFeedPagesQuery(api, 'space-1').queryKey).toEqual(['spaces', 'feed-pages', 'space-1']);
    expect(spaceFeedPagesQuery(api, 'space-1').queryKey.slice(0, 1)).toEqual(spacesInvalidates().queryKey);
    expect(spaceFeedPagesQuery(api, 'space-1').queryKey).not.toEqual(
      spaceFeedPagesQuery(api, 'space-2').queryKey,
    );
    expect(spaceFeedPagesQuery(api, 'space-1').queryKey).not.toEqual(
      spaceFeedQuery(api, { spaceId: 'space-1' }).queryKey,
    );
  });

  it('requests the first page without a cursor and the next page with the cursor it returned', async () => {
    const requests: string[] = [];
    const api = feedApi(
      { first: feedPage(['post-1', 'post-2'], 'cursor-2'), 'cursor-2': feedPage(['post-3'], null) },
      requests,
    );
    const queryClient = newQueryClient();
    const descriptor = spaceFeedPagesQuery(api, 'space-1');

    const firstLoad = await queryClient.fetchInfiniteQuery(descriptor);
    expect(firstLoad.pages.map((page) => page.feed.items.map((item) => item.id))).toEqual([['post-1', 'post-2']]);
    expect(firstLoad.pageParams).toEqual([undefined]);

    const bothPages = await queryClient.fetchInfiniteQuery({ ...descriptor, pages: 2, staleTime: 0 });
    expect(bothPages.pages.map((page) => page.feed.items.map((item) => item.id))).toEqual([
      ['post-1', 'post-2'],
      ['post-3'],
    ]);
    expect(bothPages.pageParams).toEqual([undefined, 'cursor-2']);
    expect(requests).toEqual([
      '/api/spaces/space-1/feed cursor=-',
      '/api/spaces/space-1/feed cursor=-',
      '/api/spaces/space-1/feed cursor=cursor-2',
    ]);
  });

  it('reads the next cursor from the page and stops when it is null', () => {
    const descriptor = spaceFeedPagesQuery(feedApi({}, []), 'space-1');

    expect(descriptor.initialPageParam).toBeUndefined();
    expect(descriptor.getNextPageParam(feedPage(['post-1'], 'cursor-2').data)).toBe('cursor-2');
    expect(descriptor.getNextPageParam(feedPage(['post-1'], null).data)).toBeUndefined();
  });

  it('rejects with the API error of a failed page', async () => {
    const api = createApiClient({
      baseUrl: 'https://acme.togethercommunity.app',
      fetchImpl: async () =>
        Response.json({ ok: false, error: { code: 'forbidden', message: 'No access' } }, { status: 403 }),
    });

    await expect(newQueryClient().fetchInfiniteQuery(spaceFeedPagesQuery(api, 'space-1'))).rejects.toMatchObject({
      appError: { code: 'forbidden' },
    });
  });
});
