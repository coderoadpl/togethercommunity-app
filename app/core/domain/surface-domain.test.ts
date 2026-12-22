import { describe, expect, it } from 'vitest';

import {
  surfaceClass, surfaceHostClass, surfaceHostClassSchema, surfaceKeySchema, surfaceRoleSchema,
  surfaceAssignmentSchema, validateSurfaceAssignments, type SurfaceAssignment, type SurfaceRole,
} from './surface-domain.js';

const domains = [
  { id: 'a', tenantId: 'workspace', kind: 'custom', verified: true },
  { id: 'b', tenantId: 'workspace', kind: 'custom', verified: true },
  { id: 'pending', tenantId: 'workspace', kind: 'custom', verified: false },
  { id: 'foreign', tenantId: 'other', kind: 'custom', verified: true },
  { id: 'platform', tenantId: 'workspace', kind: 'subdomain', verified: true },
] as const;

const assignment = (role: SurfaceRole, domainId = 'a'): SurfaceAssignment => ({ role, domainId });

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
