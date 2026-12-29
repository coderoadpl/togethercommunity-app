import { describe, expect, it } from 'vitest';

import type { Identity, TenantDomain } from '#core/domain/index.js';
import type { SurfaceAssignment, SurfaceAssignmentEvent } from '#core/domain/surface-domain.js';

import type { Ctx } from '../context.js';
import { resolveSurfaceOrigin, type SurfaceOriginDeps } from '../surface-origin.js';
import { createInMemorySurfaceAssignmentRepository } from '../testing/surface-assignment-fakes.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '../testing/tenant-domain-fakes.js';
import {
  clearSurfaceAssignment,
  getSurfaceAssignments,
  setSurfaceAssignment,
  type SurfaceAssignmentDeps,
} from './surface-assignments.js';

const base: Identity = {
  userId: 'u-owner',
  email: 'owner@example.net',
  name: 'Owner',
  emailVerified: true,
  tenantAccess: 'staff',
  tenantId: 't-acme',
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole: 'owner',
  memberId: null,
  image: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
};
const owner: Ctx = { identity: base };
const admin: Ctx = { identity: { ...base, userId: 'u-admin', staffRole: 'admin' } };
const member: Ctx = { identity: { ...base, userId: 'u-member', tenantAccess: 'member', staffRole: null, memberId: 'm-1' } };
const visitor: Ctx = { identity: { ...base, userId: 'u-visitor', tenantAccess: 'none', staffRole: null } };
const otherOwner: Ctx = { identity: { ...base, userId: 'u-studio', tenantId: 't-studio', tenantSlug: 'studio', tenantName: 'Studio' } };

const verified = (id: string, tenantId: string, domain: string, overrides: Partial<TenantDomain> = {}) =>
  tenantDomainFixture({ id, tenantId, domain, verified: true, verifiedAt: '2026-01-01T00:00:00.000Z', ...overrides });

const harness = (assignments: Record<string, SurfaceAssignment[]> = {}) => {
  const rows = [
    verified('d-main', 't-acme', 'example.net'),
    verified('d-shop', 't-acme', 'shop.example.net'),
    verified('d-studio', 't-acme', 'studio.example.net'),
    tenantDomainFixture({ id: 'd-pending', tenantId: 't-acme', domain: 'pending.example.net' }),
    tenantDomainFixture({ id: 'd-platform', tenantId: 't-acme', domain: 'acme.example.org', kind: 'subdomain', verified: true }),
    verified('d-other', 't-studio', 'studio-site.example.com'),
  ];
  const store = new Map(Object.entries(assignments));
  const events: SurfaceAssignmentEvent[] = [];
  const tenantDomains = createInMemoryTenantDomainRepository(rows);
  const surfaceAssignments = createInMemorySurfaceAssignmentRepository(rows, store, events);
  const routing = { appBaseUrl: 'https://example.org', baseDomain: 'example.org', singleTenantMode: false };
  const surfaceOrigins: SurfaceOriginDeps = { ...routing, tenantDomains, surfaceAssignments };
  let next = 0;
  const deps: SurfaceAssignmentDeps = {
    surfaceAssignments,
    tenantDomains,
    surfaceOrigins,
    routing,
    ids: { nextId: () => `change-${String((next += 1))}` },
    clock: { nowIso: () => '2026-12-23T10:00:00.000Z' },
  };
  return { deps, store, events };
};

const acme = { id: 't-acme', slug: 'acme' };

describe('surface assignment use-cases', () => {
  it('shows every role with its host and the resolved origin of every surface', async () => {
    const { deps } = harness({ 't-acme': [{ role: 'main', domainId: 'd-main' }, { role: 'checkout', domainId: 'd-shop' }] });
    expect(await getSurfaceAssignments(admin, deps)).toEqual({
      ok: true,
      value: {
        assignments: [
          { role: 'main', domain: 'example.net' },
          { role: 'studio', domain: null },
          { role: 'member', domain: null },
          { role: 'storefront', domain: null },
          { role: 'checkout', domain: 'shop.example.net' },
        ],
        origins: [
          { surface: 'studio', origin: 'https://example.net' },
          { surface: 'member', origin: 'https://example.net' },
          { surface: 'storefront', origin: 'https://example.net' },
          { surface: 'checkout', origin: 'https://shop.example.net' },
        ],
      },
    });
  });

  const studioChecked = (reachable: boolean): SurfaceAssignment =>
    ({ role: 'studio', domainId: 'd-studio', reachability: { reachable, checkedAt: '2026-12-24T00:00:00.000Z' } });

  it.each([{ role: 'the owner', ctx: owner }, { role: 'an admin', ctx: admin }])('names the unreachable Studio address to $role', async ({ ctx }) => {
    const { deps } = harness({ 't-acme': [studioChecked(false), { role: 'member', domainId: 'd-main' }] });
    expect(await getSurfaceAssignments(ctx, deps)).toMatchObject({ ok: true, value: { unreachableStudioOrigin: 'https://studio.example.net' } });
  });

  it.each([{ role: 'a member', ctx: member }, { role: 'a visitor', ctx: visitor }])('never names the unreachable Studio address to $role', async ({ ctx }) => {
    const { deps } = harness({ 't-acme': [studioChecked(false)] });
    const refused = await getSurfaceAssignments(ctx, deps);
    expect(refused).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(JSON.stringify(refused)).not.toContain('studio.example.net');
  });

  it('names no unreachable address once the check passes or the owner clears the override', async () => {
    const healthy = await getSurfaceAssignments(owner, harness({ 't-acme': [studioChecked(true)] }).deps);
    expect(healthy).toMatchObject({ ok: true });
    expect(healthy.ok && healthy.value).not.toHaveProperty('unreachableStudioOrigin');

    const cleared = await clearSurfaceAssignment(owner, { role: 'studio' }, harness({ 't-acme': [studioChecked(false)] }).deps);
    expect(cleared).toMatchObject({ ok: true });
    expect(cleared.ok && cleared.value).not.toHaveProperty('unreachableStudioOrigin');
  });

  it('sets and clears a role with one event per change and a fresh origin on the shared resolver', async () => {
    const { deps, store, events } = harness({ 't-acme': [{ role: 'main', domainId: 'd-main' }] });
    expect(await resolveSurfaceOrigin(acme, 'checkout', deps.surfaceOrigins)).toBe('https://example.net');

    const set = await setSurfaceAssignment(owner, { role: 'checkout', domain: 'Shop.Example.NET.' }, deps);
    expect(set).toMatchObject({ ok: true, value: { origins: expect.arrayContaining([{ surface: 'checkout', origin: 'https://shop.example.net' }]) } });
    expect(await resolveSurfaceOrigin(acme, 'checkout', deps.surfaceOrigins)).toBe('https://shop.example.net');

    expect(await clearSurfaceAssignment(owner, { role: 'checkout' }, deps)).toMatchObject({ ok: true });
    expect(await resolveSurfaceOrigin(acme, 'checkout', deps.surfaceOrigins)).toBe('https://example.net');

    expect(store.get('t-acme')).toEqual([{ role: 'main', domainId: 'd-main' }]);
    expect(events).toEqual([
      { id: 'change-1:checkout', sequence: 1, tenantId: 't-acme', role: 'checkout', previousDomainId: null, newDomainId: 'd-shop', actorUserId: 'u-owner', at: '2026-12-23T10:00:00.000Z' },
      { id: 'change-2:checkout', sequence: 2, tenantId: 't-acme', role: 'checkout', previousDomainId: 'd-shop', newDomainId: null, actorUserId: 'u-owner', at: '2026-12-23T10:00:00.000Z' },
    ]);
  });

  it.each([
    ['set', [{ role: 'main', domainId: 'd-main' }], 'https://shop.example.net',
      (deps: SurfaceAssignmentDeps) => setSurfaceAssignment(owner, { role: 'checkout', domain: 'shop.example.net' }, deps)],
    ['clear', [{ role: 'main', domainId: 'd-main' }, { role: 'checkout', domainId: 'd-shop' }], 'https://example.net',
      (deps: SurfaceAssignmentDeps) => clearSurfaceAssignment(owner, { role: 'checkout' }, deps)],
  ] satisfies [string, SurfaceAssignment[], string, (deps: SurfaceAssignmentDeps) => Promise<unknown>][])(
    '%s invalidates the shared resolver only after the assignment is committed',
    async (_action, initial, expected, change) => {
      const { deps } = harness({ 't-acme': initial });
      const committed = deps.surfaceAssignments;
      const readDuringTransaction: SurfaceAssignmentDeps = {
        ...deps,
        surfaceAssignments: {
          ...committed,
          assign: async (tenantId, role, domainId, record) => {
            await resolveSurfaceOrigin(acme, 'checkout', deps.surfaceOrigins);
            return committed.assign(tenantId, role, domainId, record);
          },
        },
      };

      expect(await change(readDuringTransaction)).toMatchObject({ ok: true });
      expect(await resolveSurfaceOrigin(acme, 'checkout', deps.surfaceOrigins)).toBe(expected);
    },
  );

  it('clearing an unassigned role changes nothing and appends no event', async () => {
    const { deps, events } = harness();
    expect(await clearSurfaceAssignment(owner, { role: 'storefront' }, deps)).toMatchObject({ ok: true });
    expect(events).toEqual([]);
  });

  it.each([
    { name: 'a member reads', run: (deps: SurfaceAssignmentDeps) => getSurfaceAssignments(member, deps) },
    { name: 'a member sets', run: (deps: SurfaceAssignmentDeps) => setSurfaceAssignment(member, { role: 'main', domain: 'example.net' }, deps) },
    { name: 'an admin sets', run: (deps: SurfaceAssignmentDeps) => setSurfaceAssignment(admin, { role: 'main', domain: 'example.net' }, deps) },
    { name: 'an admin clears', run: (deps: SurfaceAssignmentDeps) => clearSurfaceAssignment(admin, { role: 'main' }, deps) },
    { name: 'a visitor reads', run: (deps: SurfaceAssignmentDeps) => getSurfaceAssignments(visitor, deps) },
  ])('rejects $name', async ({ run }) => {
    const { deps, events } = harness({ 't-acme': [{ role: 'main', domainId: 'd-main' }] });
    expect(await run(deps)).toMatchObject({ ok: false, error: { code: expect.stringMatching(/^(?:forbidden|unauthorized)$/u) } });
    expect(events).toEqual([]);
  });

  it.each([
    { name: 'an unknown host', domain: 'unknown.example.net', role: 'main' as const },
    { name: 'another workspace domain', domain: 'studio-site.example.com', role: 'main' as const },
    { name: 'an unverified domain', domain: 'pending.example.net', role: 'main' as const },
    { name: 'the platform subdomain', domain: 'acme.example.org', role: 'main' as const },
  ])('rejects $name with one message', async ({ domain, role }) => {
    const { deps, events } = harness();
    expect(await setSurfaceAssignment(owner, { role, domain }, deps)).toEqual({
      ok: false,
      error: expect.objectContaining({ code: 'validation', message: 'Surface assignments require a verified custom domain of this workspace' }),
    });
    expect(events).toEqual([]);
  });

  it('rejects one override host for account and public surfaces', async () => {
    const { deps, store } = harness({ 't-acme': [{ role: 'studio', domainId: 'd-studio' }] });
    expect(await setSurfaceAssignment(owner, { role: 'checkout', domain: 'studio.example.net' }, deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(store.get('t-acme')).toEqual([{ role: 'studio', domainId: 'd-studio' }]);
  });

  it('never reads or changes another workspace assignments', async () => {
    const { deps, store, events } = harness({
      't-acme': [{ role: 'main', domainId: 'd-main' }],
      't-studio': [{ role: 'main', domainId: 'd-other' }],
    });
    const view = await getSurfaceAssignments(otherOwner, deps);
    expect(view).toMatchObject({ ok: true, value: { assignments: expect.arrayContaining([{ role: 'main', domain: 'studio-site.example.com' }]) } });
    expect(JSON.stringify(view)).not.toContain('example.net');

    expect(await setSurfaceAssignment(otherOwner, { role: 'checkout', domain: 'shop.example.net' }, deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await clearSurfaceAssignment(otherOwner, { role: 'main' }, deps)).toMatchObject({ ok: true });

    expect(store.get('t-acme')).toEqual([{ role: 'main', domainId: 'd-main' }]);
    expect(store.get('t-studio')).toEqual([]);
    expect(events.map((event) => event.tenantId)).toEqual(['t-studio']);
  });
});
