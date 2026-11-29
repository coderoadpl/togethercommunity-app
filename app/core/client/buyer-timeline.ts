import type { QueryFunctionContext } from '@tanstack/query-core';

import { appError, buyerTimelineOwnerRevisionSchema, type BuyerNoteInput } from '#core/domain/index.js';

import { ApiError, unwrap, type ApiClient } from './http.js';

export type BuyerTimelineScope = 'order' | 'contact';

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

export const buyerTimelineQuery = (api: ApiClient, scope: BuyerTimelineScope, tenantId: string, scopeId: string, ownerRevision: string) => ({
  queryKey: timelineKey(scope, tenantId, scopeId, ownerRevision),
  queryFn: async ({ pageParam, signal }: QueryFunctionContext<ReturnType<typeof timelineKey>, string | undefined>) => {
    const page = unwrap(await readTimeline(api, scope, scopeId, pageParam, signal));
    if (ownerRevision !== page.ownerRevision) {
      throw new ApiError(appError('owner_revision_stale', 'Buyer timeline owner changed', { ownerRevision: page.ownerRevision }));
    }
    return page;
  },
  refetchOnMount: false,
  refetchOnWindowFocus: false,
  initialPageParam: undefined,
  getNextPageParam: ({ nextCursor }: { nextCursor: string | null }) => nextCursor ?? undefined,
  retry: false,
});

export const buyerTimelineRevisionFilter = (scope: BuyerTimelineScope, tenantId: string, scopeId: string, ownerRevision: string | null) => ({
  queryKey: timelineKey(scope, tenantId, scopeId, ownerRevision), exact: true,
});

export const initialBuyerTimelineQuery = (api: ApiClient, scope: BuyerTimelineScope, tenantId: string, scopeId: string) => ({
  queryKey: timelineKey(scope, tenantId, scopeId, null),
  staleTime: 0,
  refetchOnMount: 'always' as const,
  queryFn: async ({ client, signal }: QueryFunctionContext<ReturnType<typeof timelineKey>>) => {
    const page = unwrap(await readTimeline(api, scope, scopeId, undefined, signal));
    const queryKey = timelineKey(scope, tenantId, scopeId, page.ownerRevision);
    if (!signal.aborted && client.getQueryData(queryKey) === undefined) {
      await client.fetchQuery({ queryKey, queryFn: () => ({ pages: [page], pageParams: [undefined] }), gcTime: 60_000 });
    }
    return page.ownerRevision;
  },
  retry: false,
});

export const addBuyerNoteMutation = (api: ApiClient, scope: BuyerTimelineScope, scopeId: string) => ({
  mutationFn: async (input: BuyerNoteInput) => unwrap(await (scope === 'order'
    ? api.addOrderBuyerNote(scopeId, input) : api.addContactBuyerNote(scopeId, input))),
});
