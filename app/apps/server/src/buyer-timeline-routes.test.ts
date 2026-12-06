import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { appError, encodeBuyerTimelineCursor, err, notFound, ok, projectBuyerTimelineEmail, type Identity } from '#core/domain/index.js';
import type { BuyerConversationRepository, BuyerTimelineRepository } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { registerBuyerTimelineRoutes } from './buyer-timeline-routes.js';

const identity: Identity = { userId: 'staff', email: 'staff@example.test', name: 'Staff', emailVerified: true, image: null,
  tenantAccess: 'staff', tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner',
  memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false };
const ownerRevision = 'a'.repeat(64);
const page = { entries: [], nextCursor: null, ownerRevision };

const harness = (viewer = identity) => {
  const app = new Hono<AppVars>();
  app.use('*', async (c, next) => { c.set('identity', viewer); await next(); });
  const read: BuyerTimelineRepository['forOrder'] = async (tenantId, id, query) => {
    if (tenantId !== 'workspace' || id !== 'owned') return err(notFound());
    return query.cursor !== undefined && query.cursor.ownerRevision !== ownerRevision
      ? err(appError('owner_revision_stale', 'Owner changed', { ownerRevision })) : ok(page);
  };
  const forOrder = vi.fn(read);
  const forContact = vi.fn(read);
  const addNote = vi.fn<BuyerConversationRepository['addNote']>(async (tenantId, target, input) => {
    if (tenantId !== 'workspace' || target.id !== 'owned') return err(notFound());
    return ok({ ownerRevision, entry: { id: 'note', channel: 'note', direction: 'internal', author: 'staff', authorEmail: input.authorEmail,
      createdAt: input.at, subject: null, bodyText: input.body, status: null, deliveryStatus: null } });
  });
  registerBuyerTimelineRoutes(app, { buyerTimeline: { forOrder, forContact }, buyerConversations: { addNote }, clock: { nowIso: () => '2026-11-25T10:00:00Z' } });
  return { app, forOrder, forContact, addNote };
};

describe('staff buyer timeline routes', () => {
  it('scopes both endpoints to the staff tenant and validates the cursor', async () => {
    const { app, forOrder, forContact } = harness();
    for (const parent of ['/api/orders', '/api/marketing/contacts']) {
      const response = await app.request(`${parent}/owned/timeline?limit=5`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, data: page });
      expect((await app.request(`${parent}/foreign/timeline`)).status).toBe(404);
      expect((await app.request(`${parent}/owned/timeline?cursor=invalid`)).status).toBe(400);
    }
    expect(forOrder).toHaveBeenCalledWith('workspace', 'owned', { limit: 5, cursor: undefined });
    expect(forContact).toHaveBeenCalledWith('workspace', 'owned', { limit: 5, cursor: undefined });
  });

  it('serializes only the public fields of a projected sent email', async () => {
    const { app, forOrder, forContact } = harness();
    const actionUrl = 'https://mail.example.invalid/access?token=synthetic-action';
    const html = '<p>Not timeline content</p>';
    const payload = {
      kind: 'welcome-sign-in', language: 'en', tenantName: 'Sample shop', actionUrl, html,
      purchase: { orderNumber: 'owned', lines: ['Printed guide'], verificationUrl: actionUrl, qrImageUrl: actionUrl },
    };
    const projected = projectBuyerTimelineEmail({ kind: payload.kind, masked: false, status: 'sent', payload });
    const entry = {
      id: 'notice', channel: 'email', direction: 'outbound', author: 'automatic', authorEmail: null,
      createdAt: '2026-11-25T10:00:00Z', bodyText: null, status: 'sent', deliveryStatus: 'delivered', ...projected,
    } as const;
    const value = { ...page, entries: [{ ...entry, payload, actionUrl, html }] };
    forOrder.mockResolvedValueOnce(ok(value));
    forContact.mockResolvedValueOnce(ok(value));
    for (const parent of ['/api/orders', '/api/marketing/contacts']) {
      const response = await app.request(`${parent}/owned/timeline`);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const body = await response.text();
      expect(body).toContain('Printed guide');
      expect(body).not.toMatch(/actionUrl|synthetic-action|example\.invalid|payload|html|<p>/u);
      expect(JSON.parse(body)).toEqual({ ok: true, data: { ...page, entries: [entry] } });
    }
  });

  it('returns a conflict and the replacement revision for a stale page', async () => {
    const { app } = harness();
    const cursor = encodeBuyerTimelineCursor({ ownerRevision: 'b'.repeat(64), at: '2026-11-25T10:00:00.000001Z', rank: 1, id: 'entry' });
    const response = await app.request(`/api/orders/owned/timeline?${new URLSearchParams({ cursor }).toString()}`);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'owner_revision_stale', details: { ownerRevision } } });
  });

  it('refuses buyers and registers no machine timeline', async () => {
    const { app, forOrder, forContact } = harness({ ...identity, staffRole: null, memberId: 'buyer', tenantAccess: 'member' });
    for (const parent of ['/api/orders', '/api/marketing/contacts']) expect((await app.request(`${parent}/owned/timeline`)).status).toBe(403);
    expect(forOrder).not.toHaveBeenCalled();
    expect(forContact).not.toHaveBeenCalled();
    expect((await harness().app.request('/api/m2m/shop/orders/owned/timeline', { headers: { 'x-api-key': 'test-key' } })).status).toBe(404);
  });
});

it('creates a note on each staff route, but not on the shop machine API', async () => {
  const { app, addNote } = harness();
  const body = JSON.stringify({ ownerRevision, body: 'Internal note' });
  const request = { method: 'POST', headers: { 'content-type': 'application/json' }, body };
  for (const parent of ['/api/orders', '/api/marketing/contacts']) {
    const response = await app.request(`${parent}/owned/timeline/notes`, request);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ ok: true, data: { ownerRevision, entry: { bodyText: 'Internal note', direction: 'internal' } } });
  }
  expect(addNote.mock.calls.map(([, target]) => target)).toEqual([{ scope: 'order', id: 'owned' }, { scope: 'contact', id: 'owned' }]);
  expect((await app.request('/api/m2m/shop/orders/owned/timeline/notes', request)).status).toBe(404);
});

it.each(['/api/orders', '/api/marketing/contacts'])('refuses invalid and unauthorized notes for %s without writing', async (parent) => {
  const request = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const { app, addNote } = harness();
  for (const body of [{ body: 'A note' }, { ownerRevision, body: '  ' }, { ownerRevision, body: 'Bad\0note' }]) {
    expect((await app.request(parent + '/owned/timeline/notes', request(body))).status).toBe(400);
  }
  expect(addNote).not.toHaveBeenCalled();
  const buyer = harness({ ...identity, staffRole: null, memberId: 'buyer', tenantAccess: 'member' });
  expect((await buyer.app.request(parent + '/owned/timeline/notes', request({ ownerRevision, body: 'A note' }))).status).toBe(403);
  expect(buyer.addNote).not.toHaveBeenCalled();
});

it.each(['/api/orders', '/api/marketing/contacts'])('returns note conflicts and tenant-scoped not found from %s', async (parent) => {
  const { app, addNote } = harness();
  const request = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ownerRevision, body: ' Note ' }) };
  expect((await app.request(parent + '/foreign/timeline/notes', request)).status).toBe(404);
  const replacement = 'b'.repeat(64);
  for (const error of [appError('owner_revision_stale', 'Owner changed', { ownerRevision: replacement }), appError('buyer_owner_erased', 'Owner erased'), appError('conflict', 'Busy')]) {
    addNote.mockResolvedValueOnce(err(error));
    const response = await app.request(parent + '/owned/timeline/notes', request);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ ok: false, error });
  }
  expect(addNote.mock.lastCall).toMatchObject(['workspace', { id: 'owned' }, { body: 'Note', ownerRevision, authorEmail: identity.email }]);
});
