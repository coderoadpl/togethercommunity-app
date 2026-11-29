import { QueryClient } from '@tanstack/query-core';
import { describe, expect, it } from 'vitest';

import { buyerTimelineQuery, timelineReplacementRevision } from './buyer-timeline.js';
import { createApiClient } from './http.js';

const ownerRevision = 'a'.repeat(64);
const cursor = 'cursor+one/two';

const fixture = (revision = ownerRevision) => {
  const requested: URL[] = [];
  const api = createApiClient({ baseUrl: 'https://workspace.example.test', fetchImpl: async (url) => {
    const request = new URL(String(url));
    requested.push(request);
    return Response.json({ ok: true, data: { entries: [], ownerRevision: revision, nextCursor: request.searchParams.has('cursor') ? null : cursor } });
  } });
  return { api, requested };
};

describe('buyer timeline client', () => {
  it.each(['order', 'contact'] as const)('encodes %s ids and cursors for the staff route', async (scope) => {
    const { api, requested } = fixture();
    const query = buyerTimelineQuery(api, scope, 'tenant', 'parent/id', ownerRevision);
    const result = await new QueryClient().fetchInfiniteQuery({ ...query, pages: 2 });
    expect(result.pages.map((page) => page.nextCursor)).toEqual([cursor, null]);
    expect(query.queryKey).toEqual(['buyer-timeline', scope, 'tenant', 'parent/id', ownerRevision]);
    expect(requested.map((url) => [url.pathname, url.searchParams.get('cursor')])).toEqual([null, cursor].map((before) => [
      `${scope === 'order' ? '/api/orders' : '/api/marketing/contacts'}/parent%2Fid/timeline`, before,
    ]));
  });

  it('will not cache any page under a different owner revision', async () => {
    const replacement = 'b'.repeat(64);
    const { api } = fixture(replacement);
    const client = new QueryClient();
    const query = buyerTimelineQuery(api, 'contact', 'tenant', 'parent', ownerRevision);
    await expect(client.fetchInfiniteQuery(query)).rejects.toSatisfy((error: unknown) => timelineReplacementRevision(error) === replacement);
    expect(client.getQueryData(query.queryKey)).toBeUndefined();
  });
});
