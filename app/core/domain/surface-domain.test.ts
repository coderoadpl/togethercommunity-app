import { describe, expect, it } from 'vitest';

import {
  assignmentsAfterRemoval, assignmentsAfterVerification, surfaceAssignmentSetInputSchema, surfaceClass, surfaceHostClass, surfaceHostClassSchema, surfaceKeySchema, surfaceRoleSchema,
  SURFACE_ASSIGNMENT_REFUSALS, surfaceAssignmentSchema, validateStorefrontAssignment, validateSurfaceAssignments, type SurfaceAssignment, type SurfaceRole,
} from './surface-domain.js';
import type { StorefrontMode } from './storefront-setting.js';

const domains = [
  { id: 'a', tenantId: 'workspace', kind: 'custom', verified: true },
  { id: 'b', tenantId: 'workspace', kind: 'custom', verified: true },
  { id: 'pending', tenantId: 'workspace', kind: 'custom', verified: false },
  { id: 'foreign', tenantId: 'other', kind: 'custom', verified: true },
  { id: 'platform', tenantId: 'workspace', kind: 'subdomain', verified: true },
] as const;

const assignment = (role: SurfaceRole, domainId = 'a'): SurfaceAssignment => ({ role, domainId });

describe('storefront assignment and storefront mode', () => {
  it.each<{ name: string; mode: StorefrontMode; current: SurfaceAssignment[]; next: SurfaceAssignment[]; allowed: boolean }>([
    { name: 'a first storefront domain with the built-in storefront', mode: 'builtin', current: [], next: [assignment('storefront')], allowed: true },
    { name: 'a first storefront domain with an external storefront', mode: 'external', current: [], next: [assignment('storefront')], allowed: false },
    { name: 'another storefront domain with an external storefront', mode: 'external', current: [assignment('storefront')], next: [assignment('storefront', 'b')], allowed: false },
    { name: 'clearing a stored storefront domain with an external storefront', mode: 'external', current: [assignment('storefront')], next: [], allowed: true },
    { name: 'another role beside a stored storefront domain', mode: 'external', current: [assignment('storefront')], next: [assignment('storefront'), assignment('checkout')], allowed: true },
    { name: 'another role with an external storefront', mode: 'external', current: [], next: [assignment('checkout')], allowed: true },
  ])('$name: $allowed', ({ mode, current, next, allowed }) => {
    expect(validateStorefrontAssignment(mode, current, next)).toMatchObject(allowed
      ? { ok: true }
      : { ok: false, error: { code: 'validation', message: SURFACE_ASSIGNMENT_REFUSALS.externalStorefront } });
  });
});

describe('surface assignments', () => {
  it('defines the closed surface, role and host-class sets', () => {
    expect(surfaceKeySchema.options).toEqual(['studio', 'member', 'storefront', 'checkout']);
    expect(surfaceRoleSchema.options).toEqual(['main', 'studio', 'member', 'storefront', 'checkout']);
    expect(surfaceHostClassSchema.options).toEqual(['account', 'public']);
    expect(surfaceAssignmentSchema.safeParse({ role: 'main', domainId: '' }).success).toBe(false);
    expect(surfaceAssignmentSchema.safeParse({ role: 'other', domainId: 'a' }).success).toBe(false);
    expect(surfaceAssignmentSchema.parse(assignment('main'))).toEqual(assignment('main'));
  });

  it.each<{ name: string; assignments: SurfaceAssignment[]; valid: boolean }>([
    { name: 'empty map', assignments: [], valid: true },
    { name: 'main domain', assignments: [assignment('main')], valid: true },
    { name: 'shared account override', assignments: [assignment('studio'), assignment('member')], valid: true },
    { name: 'shared public override', assignments: [assignment('storefront'), assignment('checkout')], valid: true },
    { name: 'separate classes', assignments: [assignment('studio'), assignment('checkout', 'b')], valid: true },
    { name: 'main is not an override class', assignments: [assignment('main'), assignment('checkout')], valid: true },
    { name: 'duplicate role', assignments: [assignment('main'), assignment('main', 'b')], valid: false },
    { name: 'duplicate identical role', assignments: [assignment('member'), assignment('member')], valid: false },
    { name: 'unverified', assignments: [assignment('main', 'pending')], valid: false },
    { name: 'foreign', assignments: [assignment('main', 'foreign')], valid: false },
    { name: 'missing', assignments: [assignment('main', 'missing')], valid: false },
    { name: 'platform row', assignments: [assignment('main', 'platform')], valid: false },
    ...(['studio', 'member'] as const).flatMap((account) =>
      (['storefront', 'checkout'] as const).flatMap((publicSurface) => [
        { name: `${account} then ${publicSurface}`, assignments: [assignment(account), assignment(publicSurface)], valid: false },
        { name: `${publicSurface} then ${account}`, assignments: [assignment(publicSurface), assignment(account)], valid: false },
      ])),
  ])('$name', ({ assignments, valid }) => {
    const result = validateSurfaceAssignments('workspace', assignments, domains);
    expect(result.ok).toBe(valid);
    if (!result.ok) expect(result.error.code).toBe('validation');
  });

  it.each(surfaceKeySchema.options)('classifies %s', (surface) => {
    expect(surfaceClass(surface)).toBe(surface === 'studio' || surface === 'member' ? 'account' : 'public');
  });

  it('classifies mixed inherited hosts as account hosts', () => {
    expect(surfaceHostClass(surfaceKeySchema.options)).toBe('account');
    expect(surfaceHostClass(['storefront', 'checkout'])).toBe('public');
    expect(surfaceHostClass([])).toBe('public');
  });
});

describe('main-domain policy', () => {
  const custom = (id: string, at: string, overrides: { verified?: boolean; tenantId?: string } = {}) => ({
    id, tenantId: 'workspace', domain: `${id}.example.net`, kind: 'custom' as const, verified: true,
    verifiedAt: at, createdAt: at, ...overrides,
  });

  it.each<{ name: string; domains: ReturnType<typeof custom>[]; assignments: SurfaceAssignment[]; expected: SurfaceAssignment[] }>([
    { name: 'first verified domain becomes main', domains: [custom('a', '2026-01-01T00:00:00.000Z')], assignments: [], expected: [assignment('main')] },
    { name: 'another domain is already verified', domains: [custom('b', '2025-01-01T00:00:00.000Z'), custom('a', '2026-01-01T00:00:00.000Z')], assignments: [], expected: [] },
    { name: 'a main already exists', domains: [custom('a', '2026-01-01T00:00:00.000Z')], assignments: [assignment('main', 'b')], expected: [assignment('main', 'b')] },
    { name: 'a foreign verified domain does not count', domains: [custom('foreign', '2025-01-01T00:00:00.000Z', { tenantId: 'other' }), custom('a', '2026-01-01T00:00:00.000Z')], assignments: [], expected: [assignment('main')] },
    { name: 'the row is not verified', domains: [custom('a', '2026-01-01T00:00:00.000Z', { verified: false })], assignments: [], expected: [] },
  ])('on verification: $name', ({ domains: rows, assignments, expected }) => {
    expect(assignmentsAfterVerification('workspace', assignments, rows, 'a')).toEqual(expected);
  });

  it.each<{ name: string; assignments: SurfaceAssignment[]; expected: SurfaceAssignment[] }>([
    { name: 'moves main to the earliest remaining alias', assignments: [assignment('main', 'gone')], expected: [assignment('main', 'b')] },
    { name: 'skips override hosts and keeps overrides', assignments: [assignment('main', 'gone'), assignment('checkout', 'b')], expected: [assignment('checkout', 'b'), assignment('main', 'c')] },
    { name: 'leaves the platform subdomain when only overrides remain', assignments: [assignment('main', 'gone'), assignment('checkout', 'b'), assignment('studio', 'c')], expected: [assignment('checkout', 'b'), assignment('studio', 'c')] },
    { name: 'drops overrides on the removed domain without touching main', assignments: [assignment('main', 'b'), assignment('checkout', 'gone')], expected: [assignment('main', 'b')] },
  ])('on removal: $name', ({ assignments, expected }) => {
    const rows = [
      custom('gone', '2025-01-01T00:00:00.000Z'),
      custom('b', '2026-01-01T00:00:00.000Z'),
      custom('c', '2026-02-01T00:00:00.000Z'),
      custom('pending', '2024-01-01T00:00:00.000Z', { verified: false }),
      custom('foreign', '2024-01-01T00:00:00.000Z', { tenantId: 'other' }),
    ];
    expect(assignmentsAfterRemoval('workspace', assignments, rows, 'gone')).toEqual(expected);
  });

  it('normalizes nothing in the set input beyond trimming and rejects extra fields', () => {
    expect(surfaceAssignmentSetInputSchema.parse({ role: 'checkout', domain: ' Pay.example.net ' })).toEqual({ role: 'checkout', domain: 'Pay.example.net' });
    expect(surfaceAssignmentSetInputSchema.safeParse({ role: 'checkout', domain: 'pay.example.net', tenantId: 'other' }).success).toBe(false);
    expect(surfaceAssignmentSetInputSchema.safeParse({ role: 'checkout', domain: '' }).success).toBe(false);
  });
});
