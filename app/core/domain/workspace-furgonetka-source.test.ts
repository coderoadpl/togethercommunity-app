import { describe, expect, it } from 'vitest';

import {
  FURGONETKA_CONFIG_GROUP,
  furgonetkaSourceErrorDetailsSchema,
  organizationFurgonetkaReady,
  organizationFurgonetkaSlotReady,
  organizationWorkspaceFurgonetkaSourceInputSchema,
  workspaceFurgonetkaSourceInputSchema,
  type OrganizationFurgonetkaSlotState,
} from './workspace-furgonetka-source.js';

const validDefaults = {
  sender: {
    name: 'Warehouse Sender',
    email: 'shipping@example.test',
    phone: '+48600111222',
    street: 'Harbour 4',
    city: 'Gdansk',
    postcode: '80-001',
  },
  sendingPoints: { dpd: 'any_parcel_shop' },
  parcel: { lengthCm: 20, widthCm: 15, heightCm: 10, weightKg: 1.5 },
  labelMode: 'printed' as const,
  printFormat: 'pdf_a6' as const,
};

const readySlot: OrganizationFurgonetkaSlotState = {
  hasApp: true,
  hasGrant: true,
  companyId: 4201,
  reconnectRequired: false,
  refreshClaimUntil: null,
  defaults: validDefaults,
};

describe('workspace-furgonetka-source domain', () => {
  it('validates organization and workspace source switch inputs strictly', () => {
    expect(organizationWorkspaceFurgonetkaSourceInputSchema.parse({ group: FURGONETKA_CONFIG_GROUP, source: 'organization' }))
      .toEqual({ group: 'shipping_furgonetka', source: 'organization' });
    expect(organizationWorkspaceFurgonetkaSourceInputSchema.safeParse({ group: 'shipping_carrier', source: 'organization' }).success).toBe(false);
    expect(workspaceFurgonetkaSourceInputSchema.parse({ group: 'shipping_furgonetka', source: 'workspace' }))
      .toEqual({ group: 'shipping_furgonetka', source: 'workspace' });
    expect(workspaceFurgonetkaSourceInputSchema.safeParse({ group: 'shipping_furgonetka', source: 'organization' }).success).toBe(false);
    expect(furgonetkaSourceErrorDetailsSchema.parse({ reason: 'organization_furgonetka_unconfigured' }))
      .toEqual({ reason: 'organization_furgonetka_unconfigured' });
    expect(furgonetkaSourceErrorDetailsSchema.parse({ reason: 'configuration_changed' }))
      .toEqual({ reason: 'configuration_changed' });
  });

  it('requires active org and at least one connected slot with valid defaults and non-expired lease', () => {
    const nowMs = Date.parse('2026-12-19T12:00:00.000Z');
    expect(organizationFurgonetkaSlotReady(readySlot, nowMs)).toBe(true);
    expect(organizationFurgonetkaReady({ status: 'active', nowMs, slots: [readySlot] })).toBe(true);
    expect(organizationFurgonetkaReady({ status: 'active', nowMs, slots: [{ ...readySlot, hasGrant: false }, readySlot] })).toBe(true);
    expect(organizationFurgonetkaReady({ status: 'suspended', nowMs, slots: [readySlot] })).toBe(false);
    expect(organizationFurgonetkaReady({ status: 'active', nowMs, slots: [{ ...readySlot, hasApp: false }] })).toBe(false);
    expect(organizationFurgonetkaReady({ status: 'active', nowMs, slots: [{ ...readySlot, hasGrant: false }] })).toBe(false);
    expect(organizationFurgonetkaReady({ status: 'active', nowMs, slots: [{ ...readySlot, companyId: null }] })).toBe(false);
    expect(organizationFurgonetkaReady({ status: 'active', nowMs, slots: [{ ...readySlot, reconnectRequired: true }] })).toBe(false);
    expect(organizationFurgonetkaReady({ status: 'active', nowMs, slots: [{ ...readySlot, refreshClaimUntil: nowMs }] })).toBe(false);
    expect(organizationFurgonetkaReady({ status: 'active', nowMs, slots: [{ ...readySlot, refreshClaimUntil: nowMs + 1000 }] })).toBe(true);
    expect(organizationFurgonetkaReady({ status: 'active', nowMs, slots: [{ ...readySlot, defaults: null }] })).toBe(false);
  });
});
