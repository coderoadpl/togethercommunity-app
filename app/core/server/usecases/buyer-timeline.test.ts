import { describe, expect, it, vi } from 'vitest';
import { ok, type Identity } from '#core/domain/index.js';
import type { BuyerTimelineRepository } from '../buyer-timeline-ports.js';
import type { Ctx } from '../context.js';
import { getContactTimeline, getOrderTimeline } from './buyer-timeline.js';

const identity: Identity = {
  userId: 'staff', email: 'staff@example.test', name: 'Staff', emailVerified: true,
  image: null, tenantAccess: 'staff', tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace',
  staffRole: 'owner', memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null,
  memberLanguage: null, memberVideoAutoplay: false,
};
const ctx: Ctx = { identity };
const page = { ownerRevision: 'a'.repeat(64), entries: [], nextCursor: null };
const harness = () => ({ timeline: {
  forOrder: vi.fn<BuyerTimelineRepository['forOrder']>(async () => ok(page)),
  forContact: vi.fn<BuyerTimelineRepository['forContact']>(async () => ok(page)),
} });

describe('staff buyer timeline reads', () => {
  it('requires order read and contact read for contact history', async () => {
    const deps = harness();
    const orderReader: Ctx = { ...ctx, capabilities: ['order:read'] };
    expect(await getOrderTimeline(orderReader, 'order', deps)).toEqual(ok(page));
    expect(await getContactTimeline(orderReader, 'contact', deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(deps.timeline.forContact).not.toHaveBeenCalled();
    expect(await getContactTimeline({ ...ctx, capabilities: ['order:read', 'marketing:contact:read'] }, 'contact', deps)).toEqual(ok(page));
    expect(deps.timeline.forContact).toHaveBeenCalledExactlyOnceWith('workspace', 'contact', { limit: 50 });
  });

  it('refuses buyers and machine actors without reading records', async () => {
    const deps = harness();
    const visitor: Ctx = { identity: { ...identity, staffRole: null, memberId: 'buyer', tenantAccess: 'member' } };
    const machine: Ctx = { ...ctx, machineActor: { kind: 'shop_management_key', apiKeyId: 'key', mode: 'direct' } };
    for (const read of [getOrderTimeline, getContactTimeline]) {
      for (const actor of [visitor, machine]) {
        expect(await read(actor, 'target', deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      }
    }
    expect(deps.timeline.forOrder).not.toHaveBeenCalled();
    expect(deps.timeline.forContact).not.toHaveBeenCalled();
  });

  it('rejects invalid paging input before reading records', async () => {
    const deps = harness();
    for (const query of [{ cursor: 'bad' }, { limit: '101' }, { limit: '0' }, { limit: '1.3' }]) {
      expect(await getOrderTimeline(ctx, 'order', deps, query)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(deps.timeline.forOrder).not.toHaveBeenCalled();
  });
});
