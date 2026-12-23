import { describe, expect, it, vi } from 'vitest';

import { EMAIL_CHANGE_TOKEN_TTL_MS, internal, ok, type AppError, type Identity, type Language, type Result } from '#core/domain/index.js';

import type {
  AccountEmailChangeAuthPort,
  AccountEmailChangeRepository,
  AccountPasswordCheck,
  EmailChangeApplyOutcome,
} from '../account-email-change-ports.js';
import type { Ctx } from '../context.js';
import type { EmailOutboxEnqueueInput, PublicRateLimitRepository } from '../ports.js';
import { mainDomainSurfaceOrigins, NO_CUSTOM_DOMAIN, SURFACE_SCENARIOS, type SurfaceScenario } from '../testing/surface-origin-fakes.js';
import {
  confirmAccountEmailChange,
  EMAIL_CHANGE_RATE_LIMITS,
  EXPIRED_EMAIL_CHANGE_RETENTION_MS,
  purgeExpiredEmailChangeRequests,
  requestMyEmailChange,
  type ConfirmEmailChangeDeps,
  type RequestEmailChangeDeps,
} from './account-email-change.js';

const NOW = '2026-12-22T10:00:00.000Z';

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: 'user-1',
  email: 'member@example.test',
  name: 'Member',
  emailVerified: true,
  image: null,
  tenantAccess: 'member',
  tenantId: 'tenant-1',
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole: null,
  memberId: 'member-1',
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: 'en',
  memberVideoAutoplay: false,
  ...overrides,
});

interface StoredRequest {
  userId: string;
  tenantId: string;
  newEmail: string;
  language: Language;
  tokenHash: string;
  expiresAt: string;
}

const createBuckets = () => {
  const counts = new Map<string, number>();
  const claim = vi.fn<PublicRateLimitRepository['claim']>(async (input) => {
    const key = `${input.scope}|${input.key}`;
    const next = (counts.get(key) ?? 0) + 1;
    counts.set(key, next);
    return next <= input.limit;
  });
  return { claim, purgeExpired: vi.fn(async () => 0) };
};

const createRequests = (
  accounts: Map<string, string>,
  enqueue: (input: EmailOutboxEnqueueInput) => Promise<Result<{ id: string }, AppError>>,
) => {
  const rows = new Map<string, StoredRequest>();
  const discardPending = vi.fn(async (userId: string) => {
    for (const [hash, row] of rows) if (row.userId === userId) rows.delete(hash);
  });
  const repository: AccountEmailChangeRepository = {
    replacePending: async (input) => {
      await discardPending(input.userId);
      rows.set(input.tokenHash, { ...input });
    },
    discardPending,
    findPending: async (tokenHash) => {
      const row = rows.get(tokenHash);
      return row === undefined ? null : { userId: row.userId, tenantId: row.tenantId, newEmail: row.newEmail, expiresAt: row.expiresAt };
    },
    purgeExpiredBefore: async (cutoff) => {
      const expired = [...rows].filter(([, row]) => Date.parse(row.expiresAt) <= Date.parse(cutoff));
      for (const [hash] of expired) rows.delete(hash);
      return expired.length;
    },
    apply: async ({ tokenHash, tenantId, now, notice }): Promise<EmailChangeApplyOutcome> => {
      const row = rows.get(tokenHash);
      rows.delete(tokenHash);
      if (row === undefined || row.tenantId !== tenantId) return { status: 'invalid' };
      if (Date.parse(row.expiresAt) <= Date.parse(now)) return { status: 'expired' };
      if ([...accounts.values()].includes(row.newEmail)) return { status: 'taken' };
      const previousEmail = accounts.get(row.userId) ?? '';
      const changed = {
        status: 'changed',
        userId: row.userId,
        tenantId: row.tenantId,
        memberId: 'member-1',
        previousEmail,
        newEmail: row.newEmail,
        language: row.language,
      } as const;
      const queued = await enqueue(notice(changed));
      if (!queued.ok) {
        rows.set(tokenHash, row);
        throw new Error(queued.error.message);
      }
      accounts.set(row.userId, row.newEmail);
      return changed;
    },
  };
  return { repository, rows, discardPending };
};

const routing = { appBaseUrl: 'https://platform.example.com', baseDomain: 'platform.example.com', singleTenantMode: false };
const harness = (options: { password?: AccountPasswordCheck; now?: () => string; customDomain?: string; surfaces?: SurfaceScenario } = {}) => {
  const accounts = new Map([['user-1', 'member@example.test'], ['user-2', 'taken@example.test']]);
  const enqueue = vi.fn(async (input: EmailOutboxEnqueueInput): Promise<Result<{ id: string }, AppError>> => ok({ id: input.id }));
  const requests = createRequests(accounts, enqueue);
  const buckets = createBuckets();
  const clock = { nowIso: options.now ?? (() => NOW) };
  let tokenCounter = 0;
  const tokens = {
    issue: () => {
      tokenCounter += 1;
      const token = `${String(tokenCounter).padStart(2, '0')}${'t'.repeat(41)}`;
      return { token, tokenHash: `hash:${token}` };
    },
    digest: (value: string) => `hash:${value}`,
  };
  const sendEmailChangeLink = vi.fn<AccountEmailChangeAuthPort['sendEmailChangeLink']>(async () => undefined);
  const verifyPassword = vi.fn<AccountEmailChangeAuthPort['verifyPassword']>(async () => options.password ?? 'verified');
  const dispatchEmail = vi.fn();
  let idCounter = 0;
  const ids = { nextId: () => `id-${++idCounter}` };
  const requestDeps: RequestEmailChangeDeps = {
    auth: { verifyPassword, sendEmailChangeLink },
    accounts: {
      findUserByEmail: async (email) => {
        const userId = [...accounts.entries()].find(([, address]) => address === email)?.[0];
        return userId === undefined ? null : { userId, emailVerified: true };
      },
    },
    requests: requests.repository,
    tokens,
    limiter: { buckets, clock },
    ids,
    clock,
    surfaceOrigins: options.customDomain === undefined
      ? (options.surfaces ?? NO_CUSTOM_DOMAIN).origins('tenant-1', routing)
      : mainDomainSurfaceOrigins('tenant-1', options.customDomain, routing),
  };
  const confirmDeps: ConfirmEmailChangeDeps = {
    requests: requests.repository,
    tokens,
    limiter: { buckets, clock },
    tenants: { findById: async () => ({ id: 'tenant-1', slug: 'acme', name: 'Acme <Courses>', plan: 'hosted', status: 'active', contentVersion: 1 }) },
    dispatchEmail,
    ids,
    clock,
  };
  const linkToken = (): string => {
    const url = sendEmailChangeLink.mock.lastCall?.[0].message.text.match(/https:\/\/\S+#token=[A-Za-z0-9_-]+/u)?.[0] ?? '';
    return new URL(url).hash.slice('#token='.length);
  };
  return { accounts, requests, buckets, requestDeps, confirmDeps, sendEmailChangeLink, verifyPassword, enqueue, dispatchEmail, linkToken };
};

const ctx = (overrides: Partial<Identity> = {}): Ctx => ({ identity: identity(overrides) });
const input = { newEmail: 'New.Person@Example.test', password: 'correct horse' };

describe('requestMyEmailChange', () => {
  it('sends a single-use link to the new address on the canonical workspace origin', async () => {
    const h = harness();

    const result = await requestMyEmailChange(ctx(), input, h.requestDeps);

    expect(result).toEqual({ ok: true, value: { requested: true } });
    expect(h.verifyPassword).toHaveBeenCalledExactlyOnceWith('user-1', 'correct horse');
    const sent = h.sendEmailChangeLink.mock.lastCall?.[0];
    expect(sent).toMatchObject({ tenantId: 'tenant-1', userId: 'user-1', to: 'new.person@example.test' });
    expect(sent?.message.text).toContain('https://acme.platform.example.com/confirm-email-change#token=');
    expect([...h.requests.rows.values()]).toEqual([expect.objectContaining({
      userId: 'user-1',
      tenantId: 'tenant-1',
      newEmail: 'new.person@example.test',
      tokenHash: `hash:${h.linkToken()}`,
      expiresAt: new Date(Date.parse(NOW) + EMAIL_CHANGE_TOKEN_TTL_MS).toISOString(),
    })]);
  });

  it.each(SURFACE_SCENARIOS)('sends the link to the member origin: $name', async (surfaces) => {
    const h = harness({ surfaces });
    await requestMyEmailChange(ctx(), input, h.requestDeps);
    expect(h.sendEmailChangeLink.mock.lastCall?.[0].message.text).toContain(`https://${surfaces.host('member', 'acme.platform.example.com')}/confirm-email-change#token=`);
  });

  it('uses the verified custom domain and ignores any origin the caller sends', async () => {
    const h = harness({ customDomain: 'learn.example.org' });

    await requestMyEmailChange(ctx(), input, h.requestDeps);
    const forged = await requestMyEmailChange(ctx(), { ...input, redirect: 'https://attacker.example' }, h.requestDeps);

    expect(h.sendEmailChangeLink.mock.lastCall?.[0].message.text).toContain('https://learn.example.org/confirm-email-change#token=');
    expect(forged.ok).toBe(false);
    expect(h.sendEmailChangeLink).toHaveBeenCalledOnce();
  });

  it('answers exactly as for a free address and produces no link when the address belongs to another account', async () => {
    const h = harness();
    await requestMyEmailChange(ctx(), { ...input, newEmail: 'first@example.test' }, h.requestDeps);
    h.sendEmailChangeLink.mockClear();

    const taken = await requestMyEmailChange(ctx(), { ...input, newEmail: 'Taken@Example.test' }, h.requestDeps);

    expect(taken).toEqual({ ok: true, value: { requested: true } });
    expect(h.sendEmailChangeLink).not.toHaveBeenCalled();
    expect(h.requests.rows.size).toBe(0);
  });

  it('replaces an earlier request so only the newest link works', async () => {
    const h = harness();
    await requestMyEmailChange(ctx(), { ...input, newEmail: 'first@example.test' }, h.requestDeps);
    const first = h.linkToken();
    await requestMyEmailChange(ctx(), { ...input, newEmail: 'second@example.test' }, h.requestDeps);
    const second = h.linkToken();

    const stale = await confirmAccountEmailChange({ token: first }, { tenantId: 'tenant-1' }, h.confirmDeps);
    const fresh = await confirmAccountEmailChange({ token: second }, { tenantId: 'tenant-1' }, h.confirmDeps);

    expect(stale).toMatchObject({ ok: false, error: { code: 'not_found', details: { reason: 'invalid' } } });
    expect(fresh.ok).toBe(true);
    expect(h.accounts.get('user-1')).toBe('second@example.test');
  });

  it('rejects the current address and malformed addresses before checking the password', async () => {
    const h = harness();

    const same = await requestMyEmailChange(ctx(), { ...input, newEmail: ' MEMBER@example.test ' }, h.requestDeps);
    const malformed = await requestMyEmailChange(ctx(), { ...input, newEmail: 'not-an-address' }, h.requestDeps);

    expect(same).toMatchObject({ ok: false, error: { code: 'validation', details: { reason: 'same_address' } } });
    expect(malformed).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.verifyPassword).not.toHaveBeenCalled();
  });

  it('refuses a wrong password and an account without a password, and sends nothing', async () => {
    const wrong = harness({ password: 'invalid' });
    const passwordless = harness({ password: 'no_password' });

    const wrongResult = await requestMyEmailChange(ctx(), input, wrong.requestDeps);
    const passwordlessResult = await requestMyEmailChange(ctx(), input, passwordless.requestDeps);

    expect(wrongResult).toMatchObject({ ok: false, error: { code: 'invalid_credentials' } });
    expect(passwordlessResult).toMatchObject({ ok: false, error: { code: 'validation', details: { reason: 'password_required' } } });
    expect(wrong.sendEmailChangeLink).not.toHaveBeenCalled();
    expect(passwordless.sendEmailChangeLink).not.toHaveBeenCalled();
  });

  it('refuses an operator viewing the workspace as the member', async () => {
    const h = harness();
    const impersonated: Ctx = {
      identity: identity(),
      impersonation: {
        id: 'imp-1', actorUserId: 'user-op', actorEmail: 'op@example.test', actorName: 'Operator',
        actorStaffRole: 'owner', subjectMemberId: 'member-1', subjectName: 'Member', expiresAt: '2026-12-22T11:00:00.000Z',
      },
    };

    const result = await requestMyEmailChange(impersonated, input, h.requestDeps);

    expect(result).toMatchObject({ ok: false, error: { code: 'impersonation_read_only' } });
    expect(h.verifyPassword).not.toHaveBeenCalled();
  });

  it('refuses machine keys and callers without a workspace', async () => {
    const h = harness();
    const machine: Ctx = { identity: identity({ staffRole: 'owner', tenantAccess: 'staff' }), machineActor: { kind: 'application_key', apiKeyId: 'key-1' } };

    const byKey = await requestMyEmailChange(machine, input, h.requestDeps);
    const noTenant = await requestMyEmailChange(ctx({ tenantId: null, memberId: null }), input, h.requestDeps);

    expect(byKey).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(noTenant.ok).toBe(false);
    expect(h.verifyPassword).not.toHaveBeenCalled();
  });

  it('limits requests per account before the password check and per target address after it', async () => {
    const h = harness();
    for (let attempt = 0; attempt < EMAIL_CHANGE_RATE_LIMITS.requestPerAccount.limit; attempt += 1) {
      await requestMyEmailChange(ctx(), { ...input, newEmail: `n${attempt}@example.test` }, h.requestDeps);
    }
    h.verifyPassword.mockClear();

    const limited = await requestMyEmailChange(ctx(), input, h.requestDeps);

    expect(limited).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    expect(h.verifyPassword).not.toHaveBeenCalled();

    const target = harness();
    for (let attempt = 0; attempt < EMAIL_CHANGE_RATE_LIMITS.requestPerAddress.limit; attempt += 1) {
      await requestMyEmailChange(ctx({ userId: `user-${attempt + 10}`, email: `u${attempt}@example.test` }), input, target.requestDeps);
    }
    const targetLimited = await requestMyEmailChange(ctx(), input, target.requestDeps);
    expect(targetLimited).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    expect(target.buckets.claim).toHaveBeenLastCalledWith(expect.objectContaining({
      scope: 'email-change-request:address', key: 'hash:new.person@example.test',
    }));
  });
});

describe('confirmAccountEmailChange', () => {
  const requested = async (options: { now?: () => string } = {}) => {
    const h = harness(options);
    await requestMyEmailChange(ctx(), input, h.requestDeps);
    return { ...h, token: h.linkToken() };
  };

  it('changes the address once and notifies the old address without revealing the new one in full', async () => {
    const h = await requested();

    const confirmed = await confirmAccountEmailChange({ token: h.token }, { tenantId: 'tenant-1' }, h.confirmDeps);
    const reused = await confirmAccountEmailChange({ token: h.token }, { tenantId: 'tenant-1' }, h.confirmDeps);

    expect(confirmed).toEqual({ ok: true, value: { changed: true, signInRequired: true } });
    expect(reused).toMatchObject({ ok: false, error: { code: 'not_found', details: { reason: 'invalid' } } });
    expect(h.accounts.get('user-1')).toBe('new.person@example.test');
    const notice = h.enqueue.mock.lastCall?.[0];
    expect(notice).toMatchObject({ tenantId: 'tenant-1', to: 'member@example.test', owner: { memberId: 'member-1', contactId: null } });
    const body = JSON.stringify(notice?.payload);
    expect(body).toContain('n***@e***.test');
    expect(body).not.toContain('new.person@example.test');
    expect(body).not.toContain('#token=');
    expect(body).toContain('Acme &lt;Courses&gt;');
    expect(h.dispatchEmail).toHaveBeenCalledOnce();
  });

  it('keeps the address and the link and sends nothing when the notice cannot be queued', async () => {
    const h = await requested();
    h.enqueue.mockResolvedValueOnce({ ok: false, error: internal('outbox unavailable') });

    await expect(confirmAccountEmailChange({ token: h.token }, { tenantId: 'tenant-1' }, h.confirmDeps)).rejects.toThrow('outbox unavailable');
    expect(h.accounts.get('user-1')).toBe('member@example.test');
    expect(h.dispatchEmail).not.toHaveBeenCalled();

    expect(await confirmAccountEmailChange({ token: h.token }, { tenantId: 'tenant-1' }, h.confirmDeps))
      .toEqual({ ok: true, value: { changed: true, signInRequired: true } });
    expect(h.accounts.get('user-1')).toBe('new.person@example.test');
    expect(h.dispatchEmail).toHaveBeenCalledOnce();
  });

  it('refuses a link opened on another workspace and leaves it usable on its own', async () => {
    const h = await requested();

    const elsewhere = await confirmAccountEmailChange({ token: h.token }, { tenantId: 'tenant-2' }, h.confirmDeps);
    const home = await confirmAccountEmailChange({ token: h.token }, { tenantId: 'tenant-1' }, h.confirmDeps);

    expect(elsewhere).toMatchObject({ ok: false, error: { code: 'not_found', details: { reason: 'invalid' } } });
    expect(home.ok).toBe(true);
  });

  it('reports an expired link and consumes it', async () => {
    let now = NOW;
    const h = await requested({ now: () => now });
    now = new Date(Date.parse(NOW) + EMAIL_CHANGE_TOKEN_TTL_MS).toISOString();

    const expired = await confirmAccountEmailChange({ token: h.token }, { tenantId: 'tenant-1' }, h.confirmDeps);

    expect(expired).toMatchObject({ ok: false, error: { code: 'not_found', details: { reason: 'expired' } } });
    expect(h.accounts.get('user-1')).toBe('member@example.test');
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('refuses when another account took the address after the request', async () => {
    const h = await requested();
    h.accounts.set('user-3', 'new.person@example.test');

    const taken = await confirmAccountEmailChange({ token: h.token }, { tenantId: 'tenant-1' }, h.confirmDeps);

    expect(taken).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'address_taken' } } });
    expect(h.accounts.get('user-1')).toBe('member@example.test');
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('rejects malformed tokens without touching storage', async () => {
    const h = await requested();
    const apply = vi.spyOn(h.requests.repository, 'apply');

    for (const token of ['', 'short', `${'a'.repeat(42)}=`, `${'a'.repeat(43)}/`]) {
      const result = await confirmAccountEmailChange({ token }, { tenantId: 'tenant-1' }, h.confirmDeps);
      expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
    }
    expect(apply).not.toHaveBeenCalled();
  });

  it('limits confirmations per account and per target address', async () => {
    const h = await requested();
    for (let attempt = 0; attempt < EMAIL_CHANGE_RATE_LIMITS.confirmPerAccount.limit; attempt += 1) {
      await h.buckets.claim({ scope: 'email-change-confirm:account', key: 'user-1', windowStartedAt: NOW, expiresAt: NOW, limit: 1_000 });
    }

    const limited = await confirmAccountEmailChange({ token: h.token }, { tenantId: 'tenant-1' }, h.confirmDeps);

    expect(limited).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    expect(h.accounts.get('user-1')).toBe('member@example.test');

    const byAddress = await requested();
    for (let attempt = 0; attempt < EMAIL_CHANGE_RATE_LIMITS.confirmPerAddress.limit; attempt += 1) {
      await byAddress.buckets.claim({ scope: 'email-change-confirm:address', key: 'hash:new.person@example.test', windowStartedAt: NOW, expiresAt: NOW, limit: 1_000 });
    }
    const addressLimited = await confirmAccountEmailChange({ token: byAddress.token }, { tenantId: 'tenant-1' }, byAddress.confirmDeps);
    expect(addressLimited).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
  });
});

describe('purgeExpiredEmailChangeRequests', () => {
  it('keeps an expired request for a day so its link still reads as expired, then deletes it', async () => {
    const h = harness();
    await requestMyEmailChange(ctx(), input, h.requestDeps);
    const expiresAt = Date.parse(NOW) + EMAIL_CHANGE_TOKEN_TTL_MS;
    const at = (ms: number) => ({ nowIso: () => new Date(ms).toISOString() });
    const requests = h.confirmDeps.requests;

    expect(await purgeExpiredEmailChangeRequests({ requests, clock: at(expiresAt + EXPIRED_EMAIL_CHANGE_RETENTION_MS - 1) })).toEqual({ ok: true, value: { purged: 0 } });
    expect(await confirmAccountEmailChange({ token: h.linkToken() }, { tenantId: 'tenant-1' }, { ...h.confirmDeps, clock: at(expiresAt + 1) }))
      .toMatchObject({ ok: false, error: { code: 'not_found', details: { reason: 'expired' } } });

    await requestMyEmailChange(ctx(), input, h.requestDeps);
    expect(await purgeExpiredEmailChangeRequests({ requests, clock: at(expiresAt + EXPIRED_EMAIL_CHANGE_RETENTION_MS) })).toEqual({ ok: true, value: { purged: 1 } });
  });

  it('reports a failed purge instead of throwing into the scheduled run', async () => {
    const requests: AccountEmailChangeRepository = {
      ...harness().confirmDeps.requests,
      purgeExpiredBefore: async () => { throw new Error('connection reset'); },
    };

    expect(await purgeExpiredEmailChangeRequests({ requests, clock: { nowIso: () => NOW } }))
      .toEqual({ ok: false, error: expect.objectContaining({ code: 'internal', message: 'connection reset' }) });
  });
});
