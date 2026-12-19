import type { InfiniteData } from '@tanstack/react-query';

import type { SpaceFeed } from '#core/domain/index.js';

export type SpaceFeedPages = InfiniteData<{ feed: SpaceFeed }, string | undefined>;

export const mergeSpaceFeedPages = (pages: SpaceFeedPages['pages']): SpaceFeed | undefined => {
  const [first] = pages;
  if (first === undefined) return undefined;
  const seen = new Set<string>();
  const items = pages.flatMap((page) => page.feed.items).filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  return { ...first.feed, items };
};

export const keepFirstFeedPage = (data: SpaceFeedPages | undefined): SpaceFeedPages | undefined =>
  data === undefined || data.pages.length <= 1
    ? data
    : { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) };

export const feedPostDomId = (postId: string): string => `space-feed-post-${postId}`;
