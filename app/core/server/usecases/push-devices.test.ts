import { describe, expect, it, vi } from 'vitest';

import {
  PUSH_DEVICES_PER_USER_TENANT_MAX,
  type Identity,
  type ImpersonationPrincipal,
  type Language,
  type Member,
  type PushDevice,
  type StaffRole,
  type TenantSettings,
} from '#core/domain/index.js';
import { pushNotificationCopy as polishCopy } from '#core/domain/push-notification-copy.pl.js';

import type { Ctx } from '../context.js';
import type { PushDeliveryOutcome, PushDeviceRegistration, PushDeviceRepository, PushSenderPort } from '../push-device-ports.js';
import { notifyStaffOfPaidOrder, registerPushDevice, removePushDevice, type OrderPaidPushDeps } from './push-devices.js';

const TENANT = 'tenant-a';
const NOW = '2026-12-22T10:00:00.000Z';
const TOKEN = 'a'.repeat(64);
const BUNDLE = 'app.example.staff';

const identity = (staffRole: StaffRole | null, over: Partial<Identity> = {}): Identity => ({
  userId: 'user-1',
  email: 'staff@example.com',
  name: 'Staff',
  emailVerified: true,
  image: null,
  tenantAccess: staffRole === null ? 'member' : 'staff',
  tenantId: TENANT,
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole,
  memberId: staffRole === null ? 'member-1' : null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
  ...over,
});

const impersonation: ImpersonationPrincipal = {
  id: 'impersonation-1',
  actorUserId: 'user-1',
  actorEmail: 'staff@example.com',
  actorName: 'Staff',
  actorStaffRole: 'owner',
  subjectMemberId: 'member-1',
  subjectName: 'Member',
  expiresAt: '2026-12-22T11:00:00.000Z',
};

const registration = (over: Record<string, unknown> = {}) => ({
  token: TOKEN.toUpperCase(),
  platform: 'ios',
  environment: 'production',
  bundleId: BUNDLE,
  ...over,
});

const repository = (devices: PushDevice[] = []) => {
  const fake: PushDeviceRepository = {
    register: vi.fn(async (): Promise<PushDeviceRegistration> => 'registered'),
    removeForUser: vi.fn(async () => undefined),
    listForTenant: vi.fn(async () => devices),
    deleteStale: vi.fn(async () => undefined),
  };
  return fake;
};

const registerDeps = (acceptsBundleId: (bundleId: string) => boolean = () => true) => ({
  pushDevices: repository(),
  pushSender: { acceptsBundleId },
  clock: { nowIso: () => NOW, nowMs: () => Date.parse(NOW) },
});

describe('registerPushDevice', () => {
  it.each<StaffRole>(['owner', 'admin'])('registers the device of an %s in the request workspace', async (staffRole) => {
    const deps = registerDeps();
    const result = await registerPushDevice({ identity: identity(staffRole) }, registration({ tenantId: TENANT }), deps);
    expect(result).toEqual({ ok: true, value: { registered: true } });
    expect(deps.pushDevices.register).toHaveBeenCalledWith(TENANT, {
      token: TOKEN,
      userId: 'user-1',
      tenantId: TENANT,
      platform: 'ios',
      environment: 'production',
      bundleId: BUNDLE,
      createdAt: NOW,
      lastSeenAt: NOW,
    }, PUSH_DEVICES_PER_USER_TENANT_MAX);
  });

  it.each<[string, Ctx]>([
    ['a member', { identity: identity(null) }],
    ['a signed-in person without a role', { identity: identity(null, { tenantAccess: 'none', memberId: null }) }],
  ])('refuses %s', async (_label, ctx) => {
    const deps = registerDeps();
    expect(await registerPushDevice(ctx, registration(), deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(deps.pushDevices.register).not.toHaveBeenCalled();
  });

  it('refuses a machine key and an impersonation session', async () => {
    const deps = registerDeps();
    const machine: Ctx = { identity: identity('owner'), machineActor: { kind: 'shop_management_key', apiKeyId: 'key', mode: 'direct' } };
    expect(await registerPushDevice(machine, registration(), deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const impersonated = await registerPushDevice({ identity: identity('owner'), impersonation }, registration(), deps);
    expect(impersonated.ok).toBe(false);
    expect(deps.pushDevices.register).not.toHaveBeenCalled();
  });

  it('refuses a body workspace that differs from the request workspace', async () => {
    const deps = registerDeps();
    const result = await registerPushDevice({ identity: identity('owner') }, registration({ tenantId: 'tenant-b' }), deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(deps.pushDevices.register).not.toHaveBeenCalled();
  });

  it.each([
    ['a short token', { token: 'ab'.repeat(10) }],
    ['a non-hex token', { token: 'z'.repeat(64) }],
    ['another platform', { platform: 'android' }],
    ['an unknown environment', { environment: 'staging' }],
    ['a malformed bundle', { bundleId: 'not a bundle' }],
    ['an unknown field', { userId: 'user-2' }],
  ])('rejects %s', async (_label, over) => {
    const deps = registerDeps();
    expect(await registerPushDevice({ identity: identity('owner') }, registration(over), deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(deps.pushDevices.register).not.toHaveBeenCalled();
  });

  it('refuses a device that another person has registered', async () => {
    const deps = registerDeps();
    vi.mocked(deps.pushDevices.register).mockResolvedValueOnce('held_by_another_person');
    expect(await registerPushDevice({ identity: identity('owner') }, registration(), deps))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('rejects a bundle the sender does not accept', async () => {
    const deps = registerDeps((bundleId) => bundleId === 'app.example.other');
    expect(await registerPushDevice({ identity: identity('owner') }, registration(), deps))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'Unsupported app bundle' } });
    expect(deps.pushDevices.register).not.toHaveBeenCalled();
  });
});

describe('removePushDevice', () => {
  it.each<[string, Identity]>([
    ['an owner', identity('owner')],
    ['a member', identity(null)],
    ['a signed-in person without a role', identity(null, { tenantAccess: 'none', memberId: null })],
  ])('removes only the device of the signed-in person for %s', async (_label, who) => {
    const pushDevices = repository();
    expect(await removePushDevice({ identity: who }, { token: TOKEN }, { pushDevices })).toEqual({ ok: true, value: { removed: true } });
    expect(pushDevices.removeForUser).toHaveBeenCalledWith('user-1', TOKEN);
  });

  it('refuses a machine key and an impersonation session', async () => {
    const pushDevices = repository();
    const machine: Ctx = { identity: identity('owner'), machineActor: { kind: 'shop_management_key', apiKeyId: 'key', mode: 'direct' } };
    expect((await removePushDevice(machine, { token: TOKEN }, { pushDevices })).ok).toBe(false);
    expect((await removePushDevice({ identity: identity('owner'), impersonation }, { token: TOKEN }, { pushDevices })).ok).toBe(false);
    expect(pushDevices.removeForUser).not.toHaveBeenCalled();
  });

  it('rejects a body with extra fields', async () => {
    const pushDevices = repository();
    expect(await removePushDevice({ identity: identity('owner') }, { token: TOKEN, userId: 'user-2' }, { pushDevices }))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(pushDevices.removeForUser).not.toHaveBeenCalled();
  });
});

const device = (userId: string, token: string, bundleId = BUNDLE): PushDevice => ({
  token,
  userId,
  tenantId: TENANT,
  platform: 'ios',
  environment: 'production',
  bundleId,
  createdAt: NOW,
  lastSeenAt: NOW,
});

const buyer = (over: Partial<Member> = {}): Member => ({
  id: 'member-9',
  tenantId: TENANT,
  userId: 'buyer-user',
  email: 'buyer@example.com',
  displayName: 'Ada Buyer',
  language: null,
  tags: [],
  marketingConsents: {},
  externalCustomerIds: {},
  createdAt: NOW,
  deletedAt: null,
  bannedAt: null,
  bannedReason: null,
  bannedByUserId: null,
  dmOptOutAt: null,
  ...over,
});

const settings = (defaultLanguage: Language | undefined): TenantSettings => ({
  name: 'Tenant',
  defaultLanguage,
  socialLinks: [],
  signInNotice: { enabled: false, text: '' },
  billingPortalUrl: null,
  bunnyStreamLibraryId: null,
  bunnyStreamCdnHostname: null,
  logoUrl: null,
  logoDarkUrl: null,
  accentColor: null,
  accentLight: null,
  faviconUrl: null,
  ogTitle: null,
  ogDescription: null,
  ogImageUrl: null,
  supportEmail: null,
  supportUrl: null,
  termsUrl: null,
  privacyUrl: null,
  defaultHomeSpaceId: null,
});

const order = { id: 'order-1', memberId: 'member-9', amountCents: 12_900, currency: 'PLN' };
const polishAmount = new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN' }).format(129);

const notifyDeps = (input: {
  devices: PushDevice[];
  outcomes?: Record<string, PushDeliveryOutcome>;
  configured?: boolean;
  member?: Member | null;
  staff?: Array<{ userId: string; language: Language | null }>;
}) => {
  const sender: PushSenderPort = {
    configured: input.configured ?? true,
    acceptsBundleId: (bundleId) => bundleId === BUNDLE,
    send: vi.fn(async (target) => input.outcomes?.[target.token] ?? 'delivered'),
  };
  const deps: OrderPaidPushDeps = {
    pushDevices: repository(input.devices),
    pushSender: sender,
    members: { findById: async () => (input.member === undefined ? buyer() : input.member) },
    tenants: { findSettings: async () => settings('pl') },
    tenantAccess: {
      listStaffForTenant: async () => (input.staff ?? [{ userId: 'user-1', language: null }]).map((staff) => ({
        ...staff,
        email: `${staff.userId}@example.com`,
        staffRole: 'owner' as const,
      })),
    },
  };
  return deps;
};

describe('notifyStaffOfPaidOrder', () => {
  it('sends the paid-order payload to every current staff device in the staff language', async () => {
    const deps = notifyDeps({
      devices: [device('user-1', 'a'.repeat(64)), device('user-2', 'b'.repeat(64))],
      staff: [{ userId: 'user-1', language: null }, { userId: 'user-2', language: 'en' }],
    });
    expect(await notifyStaffOfPaidOrder(TENANT, order, deps)).toEqual({ delivered: 2, failed: 0, removedStale: 0 });
    const calls = vi.mocked(deps.pushSender.send).mock.calls;
    expect(calls.map(([target]) => target.token)).toEqual(['a'.repeat(64), 'b'.repeat(64)]);
    expect(calls[0]?.[1]).toEqual({
      aps: { alert: { title: polishCopy.orderPaidTitle, body: `Ada Buyer · ${polishAmount}` }, sound: 'default' },
      together: { kind: 'order_paid', tenantId: TENANT, orderId: 'order-1' },
    });
    expect(calls[1]?.[1].aps.alert).toEqual({ title: 'New order', body: expect.stringMatching(/^Ada Buyer · PLN\s129\.00$/u) });
  });

  it('skips devices of people who are no longer staff and of bundles the sender does not accept', async () => {
    const deps = notifyDeps({
      devices: [device('former-staff', 'c'.repeat(64)), device('user-1', 'd'.repeat(64), 'app.example.other')],
    });
    expect(await notifyStaffOfPaidOrder(TENANT, order, deps)).toEqual({ delivered: 0, failed: 0, removedStale: 0 });
    expect(deps.pushSender.send).not.toHaveBeenCalled();
  });

  it('deletes devices Apple reports as unregistered and counts failures', async () => {
    const stale = 'e'.repeat(64);
    const failing = 'f'.repeat(64);
    const deps = notifyDeps({
      devices: [device('user-1', stale), device('user-1', failing), device('user-1', TOKEN)],
      outcomes: { [stale]: 'unregistered', [failing]: 'failed' },
    });
    expect(await notifyStaffOfPaidOrder(TENANT, order, deps)).toEqual({ delivered: 1, failed: 1, removedStale: 1 });
    expect(deps.pushDevices.deleteStale).toHaveBeenCalledExactlyOnceWith(TENANT, stale);
  });

  it.each<[string, Member | null, RegExp]>([
    ['the e-mail when the buyer has no display name', buyer({ displayName: '  ' }), /^buyer@example\.com · /u],
    ['the member id when the buyer record is gone', null, /^member-9 · /u],
  ])('names the buyer by %s', async (_label, member, body) => {
    const deps = notifyDeps({ devices: [device('user-1', TOKEN)], member });
    await notifyStaffOfPaidOrder(TENANT, order, deps);
    expect(vi.mocked(deps.pushSender.send).mock.calls[0]?.[1].aps.alert.body).toMatch(body);
  });

  it('does nothing when the sender is not configured', async () => {
    const deps = notifyDeps({ devices: [device('user-1', TOKEN)], configured: false });
    expect(await notifyStaffOfPaidOrder(TENANT, order, deps)).toEqual({ delivered: 0, failed: 0, removedStale: 0 });
    expect(deps.pushDevices.listForTenant).not.toHaveBeenCalled();
    expect(deps.pushSender.send).not.toHaveBeenCalled();
  });
});
