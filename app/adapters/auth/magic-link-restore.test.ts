import { betterAuth, type AuthContext } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { magicLink } from 'better-auth/plugins';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { magicLinkConsumptionRestore } from './magic-link-restore.js';

type InternalAdapter = AuthContext['internalAdapter'];
type FaultyStep = 'findUserByEmail' | 'createUser' | 'createSession' | 'createVerificationValue';

const BASE_URL = 'http://localhost:48730';
const EMAIL = 'buyer@example.com';

const faultInjection = (faults: Map<FaultyStep, Error>) => {
  const failOnce = async <T>(step: FaultyStep, run: () => Promise<T>): Promise<T> => {
    const fault = faults.get(step);
    if (fault === undefined) return run();
    faults.delete(step);
    throw fault;
  };
  const faulty = (adapter: InternalAdapter): InternalAdapter => ({
    ...adapter,
    findUserByEmail: (...args) => failOnce('findUserByEmail', () => adapter.findUserByEmail(...args)),
    createUser: (...args) => failOnce('createUser', () => adapter.createUser(...args)),
    createSession: (...args) => failOnce('createSession', () => adapter.createSession(...args)),
    createVerificationValue: async (data) => {
      if (data.identifier.startsWith('magic-link:') && faults.has('createVerificationValue')) {
        const fault = faults.get('createVerificationValue');
        faults.delete('createVerificationValue');
        throw fault;
      }
      return adapter.createVerificationValue(data);
    },
  });
  return {
    id: 'fault-injection',
    hooks: {
      before: [{
        matcher: (ctx: { path?: string }) => ctx.path === '/magic-link/verify',
        handler: createAuthMiddleware(async (ctx) => {
          ctx.context.internalAdapter = faulty(ctx.context.internalAdapter);
        }),
      }],
    },
  };
};

const failAfterSession = (enabled: { value: boolean }, faults: Map<FaultyStep, Error>) => ({
  id: 'fail-after-session',
  hooks: {
    after: [{
      matcher: (ctx: { path?: string }) => ctx.path === '/magic-link/verify',
      handler: createAuthMiddleware(async (ctx) => {
        if (!enabled.value || ctx.context.newSession === null) return;
        enabled.value = false;
        faults.set('findUserByEmail', new Error('connection timeout'));
        await ctx.context.internalAdapter.findUserByEmail(EMAIL);
      }),
    }],
  },
});

const setup = async (options: { existingUser: boolean }) => {
  const faults = new Map<FaultyStep, Error>();
  const afterSessionFailure = { value: false };
  const warnings: string[] = [];
  const links: string[] = [];
  const auth = betterAuth({
    baseURL: BASE_URL,
    secret: 'magic-link-restore-test-secret-0123456789',
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    plugins: [
      faultInjection(faults),
      magicLinkConsumptionRestore((message) => warnings.push(message)),
      failAfterSession(afterSessionFailure, faults),
      magicLink({ sendMagicLink: async ({ token }) => { links.push(token); } }),
    ],
  });
  const context = await auth.$context;
  if (options.existingUser) {
    await context.internalAdapter.createUser({ email: EMAIL, name: 'Buyer', emailVerified: true }, { method: 'admin' });
  }
  await auth.api.signInMagicLink({ body: { email: EMAIL }, headers: new Headers({ origin: BASE_URL }) });
  const token = links.at(-1);
  if (token === undefined) throw new Error('Magic link was not issued');
  const verify = () => auth.handler(new Request(`${BASE_URL}/api/auth/magic-link/verify?token=${encodeURIComponent(token)}`));
  const verifyDirectly = () => auth.api.magicLinkVerify({ query: { token }, headers: new Headers({ origin: BASE_URL }) });
  const sessionCount = async () => (await context.adapter.findMany({ model: 'session' })).length;
  return { faults, afterSessionFailure, warnings, token, verify, verifyDirectly, sessionCount };
};

const signedInEmail = async (response: Response): Promise<string> => {
  expect(response.status).toBe(200);
  return z.object({ user: z.object({ email: z.string() }) }).parse(await response.json()).user.email;
};

const expectInvalidToken = async (attempt: Promise<Response>): Promise<void> => {
  const response = await attempt;
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toContain('error=INVALID_TOKEN');
};

const expectServerError = async (attempt: Promise<Response>): Promise<void> => {
  expect((await attempt).status).toBe(500);
};

describe('magic-link consumption restore', () => {
  it('restores the link when the user lookup fails, then signs in exactly once', async () => {
    const harness = await setup({ existingUser: true });
    harness.faults.set('findUserByEmail', new Error('connection timeout'));

    await expectServerError(harness.verify());
    expect(await harness.sessionCount()).toBe(0);

    expect(await signedInEmail(await harness.verify())).toBe(EMAIL);
    expect(await harness.sessionCount()).toBe(1);

    await expectInvalidToken(harness.verify());
    expect(await harness.sessionCount()).toBe(1);
  });

  it('restores the link when creating a new user fails', async () => {
    const harness = await setup({ existingUser: false });
    harness.faults.set('createUser', new Error('connection timeout'));

    await expectServerError(harness.verify());

    expect(await signedInEmail(await harness.verify())).toBe(EMAIL);
    await expectInvalidToken(harness.verify());
  });

  it('restores the link when creating the session fails', async () => {
    const harness = await setup({ existingUser: true });
    harness.faults.set('createSession', new Error('connection timeout'));

    await expectServerError(harness.verify());
    expect(await harness.sessionCount()).toBe(0);

    expect(await signedInEmail(await harness.verify())).toBe(EMAIL);
    await expectInvalidToken(harness.verify());
    expect(await harness.sessionCount()).toBe(1);
  });

  it('keeps the link consumed when a failure follows the created session', async () => {
    const harness = await setup({ existingUser: true });
    harness.afterSessionFailure.value = true;

    await expectServerError(harness.verify());
    expect(await harness.sessionCount()).toBe(1);
    await expectInvalidToken(harness.verify());
  });

  it('keeps the link consumed when a step rejects deliberately', async () => {
    const harness = await setup({ existingUser: true });
    harness.faults.set('findUserByEmail', APIError.from('FORBIDDEN', { code: 'BLOCKED', message: 'Blocked' }));

    expect((await harness.verify()).status).toBe(403);
    await expectInvalidToken(harness.verify());
    expect(await harness.sessionCount()).toBe(0);
  });

  it('logs a failed restore without the token and keeps the original error', async () => {
    const harness = await setup({ existingUser: true });
    harness.faults.set('findUserByEmail', new Error('connection timeout'));
    harness.faults.set('createVerificationValue', new Error('restore unavailable'));

    await expectServerError(harness.verify());
    expect(harness.warnings).toHaveLength(1);
    expect(harness.warnings[0]).toContain('reason=restore_failed');
    expect(harness.warnings[0]).not.toContain(harness.token);
    expect(harness.warnings[0]).not.toContain(EMAIL);
    await expectInvalidToken(harness.verify());
  });

  it('logs only the name and code of a failed restore, never a value its causes carry, and rethrows the original error', async () => {
    const harness = await setup({ existingUser: true });
    const original = new Error('connection timeout');
    const marker = 'synthetic-link-identifier';
    const constraint = Object.assign(new TypeError(`Key (identifier)=(magic-link:${marker}) already exists`), { code: '23505' });
    const untrusted = Object.assign(new Error(`Failed query for ${marker}`, { cause: constraint }), { name: marker, code: marker });
    harness.faults.set('findUserByEmail', original);
    harness.faults.set('createVerificationValue', untrusted);

    await expect(harness.verifyDirectly()).rejects.toBe(original);
    expect(harness.warnings).toEqual(['[auth] magic-link reason=restore_failed name=TypeError code=23505']);
  });
});
