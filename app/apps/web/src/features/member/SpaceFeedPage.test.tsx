import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { createPostInputSchema, type MemberSpace, type SpaceFeedItem } from '#core/domain/index.js';

import { actions } from '../../api.js';
import { en } from '../../i18n/en.js';
import { memberMe, server } from '../../test/server.js';
import type { SpaceFeedPages } from './space-feed-pages.js';
import { SpaceFeedPage } from './SpaceFeedPage.js';

const SPACE_ID = 's1';

const communitySpace: MemberSpace = {
  id: SPACE_ID,
  tenantId: 't1',
  slug: SPACE_ID,
  name: 'Community Space',
  description: 'Camper conversations.',
  visibility: 'members',
  productIds: [],
  publicReadOnly: false,
  position: 0,
  archivedAt: null,
  createdAt: '2026-07-20T08:00:00.000Z',
  isFollowing: false,
};

const post = (id: string, overrides: Partial<SpaceFeedItem> = {}): SpaceFeedItem => ({
  id,
  tenantId: 't1',
  contextKind: 'space',
  contextId: SPACE_ID,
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
  ...overrides,
});

type FeedPage = { items: SpaceFeedItem[]; pinned?: SpaceFeedItem[]; nextCursor: string | null };
type FeedPages = Record<string, FeedPage>;
type FeedServer = {
  pages: FeedPages;
  requests: string[];
  failures: Set<string>;
  holdNextPage: Promise<void> | null;
};

const FIRST_PAGE = 'first';

const feedServer = (pages: FeedPages): FeedServer => {
  const state: FeedServer = { pages, requests: [], failures: new Set(), holdNextPage: null };
  server.use(
    memberMe(),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ ok: true, data: { unread: 0 } })),
    http.get('/api/spaces', () => HttpResponse.json({ ok: true, data: { spaces: [communitySpace] } })),
    http.post('/api/spaces/:spaceId/seen', ({ params }) =>
      HttpResponse.json({ ok: true, data: { spaceId: String(params.spaceId), seenAt: '2026-07-20T09:00:00.000Z' } })),
    http.get('/api/spaces/:spaceId/feed', async ({ request }) => {
      const cursor = new URL(request.url).searchParams.get('cursor');
      state.requests.push(`cursor=${cursor ?? '-'}`);
      const pageKey = cursor ?? FIRST_PAGE;
      if (cursor !== null && state.holdNextPage !== null) await state.holdNextPage;
      if (state.failures.has(pageKey)) {
        return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Read failed' } }, { status: 500 });
      }
      const page = state.pages[pageKey] ?? { items: [], nextCursor: null };
      return HttpResponse.json({
        ok: true,
        data: {
          feed: {
            spaceId: SPACE_ID,
            items: page.items,
            pinned: page.pinned ?? [],
            nextCursor: page.nextCursor,
            isFollowing: false,
          },
        },
      });
    }),
  );
  return state;
};

const twoPages = (): FeedPages => ({
  [FIRST_PAGE]: { items: [post('p1'), post('p2')], nextCursor: 'c2' },
  c2: { items: [post('p3'), post('p4')], nextCursor: null },
});

const newQueryClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

const renderFeed = async (queryClient = newQueryClient()) => {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <SpaceFeedPage spaceId={SPACE_ID} /> }),
    history: createMemoryHistory({ initialEntries: [`/community/${SPACE_ID}`] }),
  });
  await router.load();
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  };
};

const shownPostIds = () =>
  screen
    .getAllByTestId(/^feed-post-/)
    .map((element) => element.getAttribute('data-testid')?.replace('feed-post-', ''));

describe('SpaceFeedPage pagination', () => {
  it('offers no further page when the feed ends on the first one', async () => {
    const feed = feedServer({ [FIRST_PAGE]: { items: [post('p1'), post('p2')], nextCursor: null } });

    await renderFeed();

    expect(await screen.findByTestId('feed-post-p2')).toBeVisible();
    expect(screen.queryByTestId('space-feed-load-more')).not.toBeInTheDocument();
    expect(screen.queryByTestId('space-feed-load-more-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('space-feed-announcement')).toBeEmptyDOMElement();
    expect(feed.requests).toEqual(['cursor=-']);
  });

  it('loads the next page with the cursor of the last one and appends its posts', async () => {
    const feed = feedServer(twoPages());
    const user = userEvent.setup();
    await renderFeed();

    const loadMore = await screen.findByTestId('space-feed-load-more');
    expect(loadMore).toHaveTextContent(en.discussion.loadMore);
    expect(loadMore).toHaveAttribute('aria-busy', 'false');
    expect(shownPostIds()).toEqual(['p1', 'p2']);

    await user.click(loadMore);

    expect(await screen.findByTestId('feed-post-p4')).toBeVisible();
    expect(shownPostIds()).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(feed.requests).toEqual(['cursor=-', 'cursor=c2']);
    await waitFor(() => expect(screen.queryByTestId('space-feed-load-more')).not.toBeInTheDocument());
  });

  it('shows a post once when the next page repeats one already loaded', async () => {
    feedServer({
      [FIRST_PAGE]: { items: [post('p1'), post('p2')], nextCursor: 'c2' },
      c2: { items: [post('p2'), post('p3')], nextCursor: null },
    });
    const user = userEvent.setup();
    await renderFeed();

    await user.click(await screen.findByTestId('space-feed-load-more'));

    expect(await screen.findByTestId('feed-post-p3')).toBeVisible();
    expect(shownPostIds()).toEqual(['p1', 'p2', 'p3']);
    expect(screen.getByTestId('space-feed-announcement')).toHaveTextContent(
      en.discussion.loadedMorePosts({ count: 1 }),
    );
  });

  it('moves focus to the first new post and announces how many arrived', async () => {
    feedServer(twoPages());
    const user = userEvent.setup();
    await renderFeed();

    await user.click(await screen.findByTestId('space-feed-load-more'));

    await waitFor(() => expect(screen.getByTestId('feed-post-p3')).toHaveFocus());
    const announcement = screen.getByTestId('space-feed-announcement');
    expect(announcement).toHaveAttribute('role', 'status');
    expect(announcement).toHaveAttribute('aria-live', 'polite');
    expect(announcement).toHaveTextContent(en.discussion.loadedMorePosts({ count: 2 }));
  });

  it('stays busy without a second request while a page is on its way', async () => {
    const feed = feedServer(twoPages());
    let releaseNextPage: () => void = () => undefined;
    feed.holdNextPage = new Promise<void>((resolve) => {
      releaseNextPage = resolve;
    });
    const user = userEvent.setup();
    await renderFeed();

    const loadMore = await screen.findByTestId('space-feed-load-more');
    await user.click(loadMore);

    await waitFor(() => expect(loadMore).toHaveAttribute('aria-busy', 'true'));
    expect(loadMore).toHaveAttribute('aria-disabled', 'true');
    expect(loadMore).not.toBeDisabled();
    expect(loadMore).toHaveTextContent(en.discussion.loadingMore);

    await user.click(loadMore);
    releaseNextPage();

    expect(await screen.findByTestId('feed-post-p4')).toBeVisible();
    expect(feed.requests).toEqual(['cursor=-', 'cursor=c2']);
  });

  it('keeps the loaded posts and retries with the same button when a page fails', async () => {
    const feed = feedServer(twoPages());
    feed.failures.add('c2');
    const user = userEvent.setup();
    await renderFeed();

    await user.click(await screen.findByTestId('space-feed-load-more'));

    expect(await screen.findByTestId('space-feed-load-more-error')).toHaveTextContent(en.discussion.loadMoreFailed);
    expect(shownPostIds()).toEqual(['p1', 'p2']);
    expect(screen.getByTestId('space-feed-announcement')).toBeEmptyDOMElement();
    const retry = screen.getByTestId('space-feed-load-more');
    expect(retry).toHaveAttribute('aria-busy', 'false');

    feed.failures.delete('c2');
    await user.click(retry);

    expect(await screen.findByTestId('feed-post-p3')).toBeVisible();
    expect(shownPostIds()).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(screen.queryByTestId('space-feed-load-more-error')).not.toBeInTheDocument();
    expect(feed.requests).toEqual(['cursor=-', 'cursor=c2', 'cursor=c2']);
  });

  it('keeps only the first page in the cache once the feed is left', async () => {
    const feed = feedServer(twoPages());
    const user = userEvent.setup();
    const { queryClient, unmount } = await renderFeed();

    await user.click(await screen.findByTestId('space-feed-load-more'));
    expect(await screen.findByTestId('feed-post-p4')).toBeVisible();
    const feedPages = () => queryClient.getQueryData<SpaceFeedPages>(actions.spaceFeedPages(SPACE_ID).queryKey);
    expect(feedPages()?.pages).toHaveLength(2);

    unmount();

    expect(feedPages()?.pages.map((page) => page.feed.items.map((item) => item.id))).toEqual([['p1', 'p2']]);
    expect(feedPages()?.pageParams).toEqual([undefined]);

    feed.requests.length = 0;
    await renderFeed(queryClient);

    expect(await screen.findByTestId('feed-post-p2')).toBeVisible();
    expect(shownPostIds()).toEqual(['p1', 'p2']);
    await waitFor(() => expect(feed.requests).toEqual(['cursor=-']));
    expect(screen.getByTestId('space-feed-load-more')).toBeVisible();
  });

  it('refetches every loaded page after a new post', async () => {
    const feed = feedServer(twoPages());
    server.use(
      http.post('/api/posts', async ({ request }) => {
        const body = createPostInputSchema.parse(await request.json());
        const created = post('new1', { body: body.body, bodyHtml: body.body, bodyPlainText: body.body, isOwn: true });
        feed.pages[FIRST_PAGE] = { items: [created, post('p1'), post('p2')], nextCursor: 'c2' };
        return HttpResponse.json({ ok: true, data: { post: created } });
      }),
    );
    const user = userEvent.setup();
    await renderFeed();

    await user.click(await screen.findByTestId('space-feed-load-more'));
    expect(await screen.findByTestId('feed-post-p4')).toBeVisible();
    feed.requests.length = 0;

    await user.click(await screen.findByTestId('space-composer-input'));
    await user.type(await screen.findByTestId('space-composer-input'), 'My new post');
    await user.click(screen.getByTestId('space-composer-submit'));

    expect(await screen.findByTestId('feed-post-new1')).toBeVisible();
    expect(shownPostIds()).toEqual(['new1', 'p1', 'p2', 'p3', 'p4']);
    expect(feed.requests).toEqual(['cursor=-', 'cursor=c2']);
  });

  it('keeps pinned posts apart from the pages and out of the focus targets', async () => {
    feedServer({
      [FIRST_PAGE]: { items: [post('p1')], pinned: [post('pin1', { pinnedAt: '2026-07-20T08:30:00.000Z' })], nextCursor: 'c2' },
      c2: { items: [post('p2')], pinned: [], nextCursor: null },
    });
    const user = userEvent.setup();
    await renderFeed();

    await user.click(await screen.findByTestId('space-feed-load-more'));

    await waitFor(() => expect(screen.getByTestId('feed-post-p2')).toHaveFocus());
    expect(screen.getByTestId('feed-post-pin1')).toBeVisible();
    expect(screen.getByTestId('feed-post-pin1')).not.toHaveAttribute('id');
    expect(screen.getByTestId('feed-post-p2')).toHaveAttribute('id', 'space-feed-post-p2');
  });
});
