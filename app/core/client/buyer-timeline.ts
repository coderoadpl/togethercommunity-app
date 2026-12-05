import type { InfiniteData, QueryFunctionContext } from '@tanstack/query-core';

import { appError, buyerTimelineOwnerRevisionSchema, type BuyerNoteInput, type BuyerTimelinePage } from '#core/domain/index.js';

import { ApiError, unwrap, type ApiClient } from './http.js';

export type BuyerTimelineScope = 'order' | 'contact';
export type BuyerTimelineConfirmation = { revision: string; noteRefusal?: 'awaiting-read' | 'confirmed' };

const readTimeline = (api: ApiClient, scope: BuyerTimelineScope, scopeId: string, cursor: string | undefined, signal: AbortSignal) => {
  const query = cursor === undefined ? {} : { cursor };
  return scope === 'order' ? api.getOrderTimeline(scopeId, query, signal) : api.getContactTimeline(scopeId, query, signal);
};

const timelineKey = (scope: BuyerTimelineScope, tenantId: string, scopeId: string, ownerRevision: string | null) =>
  ['buyer-timeline', scope, tenantId, scopeId, ownerRevision] as const;

export const timelineReplacementRevision = (error: unknown) => {
  if (!(error instanceof ApiError) || error.appError.code !== 'owner_revision_stale') return null;
  const details = error.appError.details;
  if (details === null || typeof details !== 'object' || !('ownerRevision' in details)) return null;
  const parsed = buyerTimelineOwnerRevisionSchema.safeParse(details.ownerRevision);
  return parsed.success ? parsed.data : null;
};

export const timelineAccessRefused = (error: unknown) => error instanceof ApiError
  && (error.appError.code === 'unauthorized' || error.appError.code === 'forbidden' || error.appError.code === 'not_found');

const requireRevision = (page: BuyerTimelinePage, revision: string) => {
  if (revision !== page.ownerRevision) {
    throw new ApiError(appError('owner_revision_stale', 'Buyer timeline owner changed', { ownerRevision: page.ownerRevision }));
  }
  return page;
};

export const buyerTimelineQuery = (api: ApiClient, scope: BuyerTimelineScope, tenantId: string, scopeId: string, ownerRevision: string) => ({
  queryKey: timelineKey(scope, tenantId, scopeId, ownerRevision),
  queryFn: async ({ pageParam, signal }: QueryFunctionContext<ReturnType<typeof timelineKey>, string | undefined>) =>
    requireRevision(unwrap(await readTimeline(api, scope, scopeId, pageParam, signal)), ownerRevision),
  refetchOnMount: false,
  refetchOnWindowFocus: false,
  initialPageParam: undefined,
  getNextPageParam: ({ nextCursor }: { nextCursor: string | null }) => nextCursor ?? undefined,
  retry: false,
});

export const buyerTimelineRevisionFilter = (scope: BuyerTimelineScope, tenantId: string, scopeId: string, ownerRevision: string | null) => ({
  queryKey: timelineKey(scope, tenantId, scopeId, ownerRevision), exact: true,
});

export const buyerTimelinePagesFilter = (scope: BuyerTimelineScope, tenantId: string, scopeId: string) => ({
  queryKey: ['buyer-timeline', scope, tenantId, scopeId] as const,
  predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => typeof queryKey[4] === 'string',
});

export const initialBuyerTimelineQuery = (api: ApiClient, scope: BuyerTimelineScope, tenantId: string, scopeId: string) => ({
  queryKey: timelineKey(scope, tenantId, scopeId, null),
  staleTime: 0,
  refetchOnMount: 'always' as const,
  structuralSharing: false,
  queryFn: async ({ client, queryKey, signal }: QueryFunctionContext<ReturnType<typeof timelineKey>>): Promise<BuyerTimelineConfirmation> => {
    const previous = client.getQueryData<BuyerTimelineConfirmation>(queryKey);
    const first = unwrap(await readTimeline(api, scope, scopeId, undefined, signal));
    signal.throwIfAborted();
    const filter = buyerTimelineRevisionFilter(scope, tenantId, scopeId, first.ownerRevision);
    const existing = client.getQueryData<InfiniteData<BuyerTimelinePage, string | undefined>>(filter.queryKey);
    const pages = [first];
    const pageParams: (string | undefined)[] = [undefined];
    let cursor = first.nextCursor;
    while (cursor !== null && pages.length < (existing?.pages.length ?? 1)) {
      const next = requireRevision(unwrap(await readTimeline(api, scope, scopeId, cursor, signal)), first.ownerRevision);
      pages.push(next);
      pageParams.push(cursor);
      cursor = next.nextCursor;
    }
    signal.throwIfAborted();
    if (existing === undefined) {
      await client.fetchQuery({ queryKey: filter.queryKey, queryFn: () => ({ pages, pageParams }), gcTime: 60_000 });
    } else {
      await client.cancelQueries(filter);
      signal.throwIfAborted();
      client.setQueryData(filter.queryKey, { pages, pageParams });
    }
    const noteRefused = previous?.noteRefusal === 'awaiting-read'
      || (previous?.noteRefusal === 'confirmed' && previous.revision === first.ownerRevision);
    return noteRefused ? { revision: first.ownerRevision, noteRefusal: 'confirmed' } : { revision: first.ownerRevision };
  },
  retry: false,
});

export const addBuyerNoteMutation = (api: ApiClient, scope: BuyerTimelineScope, scopeId: string) => ({
  mutationFn: async (input: BuyerNoteInput) => unwrap(await (scope === 'order'
    ? api.addOrderBuyerNote(scopeId, input) : api.addContactBuyerNote(scopeId, input))),
});
