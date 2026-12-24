import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBetterAuthClientAdapter, createCliAuthAdapter } from './client-adapter.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CLI sign-out', () => {
  it('revokes the active bearer session server-side', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const auth = createCliAuthAdapter(
      'https://api.example/path',
      () => undefined,
      () => 'session-token',
    );

    expect(await auth.signOut()).toEqual({ ok: true, value: undefined });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      new URL('https://api.example/api/auth/sign-out'),
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer session-token',
          'content-type': 'application/json',
          origin: 'https://api.example',
        },
        body: '{}',
      },
    );
  });

  it('stays local when no session token exists', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const auth = createCliAuthAdapter(
      'https://api.example',
      () => undefined,
      () => null,
    );

    expect(await auth.signOut()).toEqual({ ok: true, value: undefined });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('browser password change', () => {
  it('uses the Better Auth change-password endpoint and maps the request', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const auth = createBetterAuthClientAdapter('https://api.example');

    expect(await auth.changePassword({
      currentPassword: 'old-password',
      newPassword: 'new-password',
      revokeOtherSessions: true,
    })).toEqual({ ok: true, value: undefined });

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toEqual(new URL('https://api.example/api/auth/change-password'));
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(init?.body))).toEqual({
      currentPassword: 'old-password',
      newPassword: 'new-password',
      revokeOtherSessions: true,
    });
  });

  it('preserves the Better Auth error code for localized provider errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: 'INVALID_PASSWORD', message: 'Invalid password' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    ));
    const auth = createBetterAuthClientAdapter('https://api.example');

    expect(await auth.changePassword({
      currentPassword: 'wrong-password',
      newPassword: 'new-password',
      revokeOtherSessions: false,
    })).toEqual({
      ok: false,
      error: {
        code: 'validation',
        message: 'Invalid password',
        details: { providerCode: 'INVALID_PASSWORD' },
      },
    });
  });
});

describe('browser password confirmation', () => {
  const redirectTarget = 'https://elsewhere.example/collect';

  const serveRepeatingRedirect = () => {
    const requests: { url: string; body: unknown }[] = [];
    const fetch = async (input: URL | string, init?: RequestInit): Promise<Response> => {
      requests.push({ url: String(input), body: init?.body });
      if (String(input) === redirectTarget) return Response.json({ status: true });
      if (init?.redirect === 'error') throw new TypeError('Failed to fetch');
      return fetch(redirectTarget, init);
    };
    vi.stubGlobal('fetch', vi.fn(fetch));
    return requests;
  };

  it('refuses a redirect instead of repeating the password at its target', async () => {
    const requests = serveRepeatingRedirect();
    const auth = createBetterAuthClientAdapter('https://api.example');

    expect(await auth.verifyPassword('password-for-test')).toEqual({
      ok: false,
      error: { code: 'internal', message: expect.stringContaining('Network error verifying password') },
    });
    expect(requests).toEqual([{ url: 'https://api.example/api/auth/verify-password', body: JSON.stringify({ password: 'password-for-test' }) }]);
  });
});

describe('browser rate limit', () => {
  it('carries the server retry delay of a rate-limited sign-in', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        ok: false,
        error: { code: 'rate_limited', message: 'Too many requests', details: { retryAfterSeconds: 42 } },
      }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '42' },
      }),
    ));
    const auth = createBetterAuthClientAdapter('https://api.example');

    const result = await auth.signIn({ email: 'member@example.com', password: 'secret-password' });

    expect(result).toMatchObject({ ok: false, error: { code: 'rate_limited', details: { retryAfterSeconds: 42 } } });
  });

  it('omits the retry delay when the limiter sends none', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: 'Too many requests. Please try again later.' }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      }),
    ));
    const auth = createBetterAuthClientAdapter('https://api.example');

    expect(await auth.requestMagicLink({ email: 'member@example.com', callbackURL: 'https://studio.example/login' })).toEqual({
      ok: false,
      error: { code: 'rate_limited', message: 'Too many requests. Please try again later.' },
    });
  });

  const limiterResponse = (status: number, retryAfter: string, body: unknown = {
    message: 'Too many requests. Please try again later.',
  }): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', 'x-retry-after': retryAfter },
    });

  it('takes the retry delay from the limiter header when the body has none', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(limiterResponse(429, '37')));
    const auth = createBetterAuthClientAdapter('https://api.example');

    expect(await auth.signIn({ email: 'member@example.com', password: 'secret-password' })).toEqual({
      ok: false,
      error: {
        code: 'rate_limited',
        message: 'Too many requests. Please try again later.',
        details: { retryAfterSeconds: 37 },
      },
    });
    expect(await auth.requestMagicLink({ email: 'member@example.com', callbackURL: 'https://studio.example/login' }))
      .toMatchObject({ ok: false, error: { code: 'rate_limited', details: { retryAfterSeconds: 37 } } });
  });

  it('prefers the retry delay in the body over the limiter header', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(limiterResponse(429, '300', {
      ok: false,
      error: { code: 'rate_limited', message: 'Too many requests', details: { retryAfterSeconds: 42 } },
    })));
    const auth = createBetterAuthClientAdapter('https://api.example');

    expect(await auth.signIn({ email: 'member@example.com', password: 'secret-password' }))
      .toMatchObject({ ok: false, error: { code: 'rate_limited', details: { retryAfterSeconds: 42 } } });
  });

  it.each(['abc', '0', '-5', '1.5'])('ignores the invalid limiter header %s', async (retryAfter) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(limiterResponse(429, retryAfter)));
    const auth = createBetterAuthClientAdapter('https://api.example');

    expect(await auth.signIn({ email: 'member@example.com', password: 'secret-password' })).toEqual({
      ok: false,
      error: { code: 'rate_limited', message: 'Too many requests. Please try again later.' },
    });
  });

  it('ignores the limiter header on a response that is not rate limited', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(limiterResponse(401, '37', {
      code: 'INVALID_EMAIL_OR_PASSWORD',
      message: 'Invalid email or password',
    })));
    const auth = createBetterAuthClientAdapter('https://api.example');

    expect(await auth.signIn({ email: 'member@example.com', password: 'wrong-password' })).toEqual({
      ok: false,
      error: {
        code: 'invalid_credentials',
        message: 'Invalid email or password',
        details: { providerCode: 'INVALID_EMAIL_OR_PASSWORD' },
      },
    });
  });
});

describe('browser password reset request', () => {
  it('sends the absolute provider callback and language header', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const auth = createBetterAuthClientAdapter('https://studio.example');

    expect(await auth.requestPasswordReset({
      email: 'member@example.com',
      redirectTo: 'https://studio.example/reset-password',
      language: 'en',
    })).toEqual({ ok: true, value: undefined });

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toEqual(new URL('https://studio.example/api/auth/request-password-reset'));
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(init?.body))).toEqual({
      email: 'member@example.com',
      redirectTo: 'https://studio.example/reset-password',
    });
    expect(new Headers(init?.headers).get('x-together-language')).toBe('en');
  });

  it('maps provider failures without changing their code', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: 'RESET_PASSWORD_DISABLED', message: 'Unavailable' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    ));
    const auth = createBetterAuthClientAdapter('https://studio.example');

    expect(await auth.requestPasswordReset({
      email: 'member@example.com',
      redirectTo: 'https://studio.example/reset-password',
    })).toEqual({
      ok: false,
      error: {
        code: 'validation',
        message: 'Unavailable',
        details: { providerCode: 'RESET_PASSWORD_DISABLED' },
      },
    });
  });
});

describe('browser magic-link request', () => {
  it('sends the tenant login error callback', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const auth = createBetterAuthClientAdapter('https://studio.example');

    expect(await auth.requestMagicLink({
      email: 'member@example.com',
      callbackURL: 'https://studio.example/login?verification=verified&returnTo=%2Fmy%2Fcourses%2Fc1',
      language: 'en',
    })).toEqual({ ok: true, value: undefined });

    const [, init] = fetch.mock.calls[0] ?? [];
    expect(JSON.parse(String(init?.body))).toEqual({
      email: 'member@example.com',
      callbackURL: 'https://studio.example/login?verification=verified&returnTo=%2Fmy%2Fcourses%2Fc1',
      errorCallbackURL: 'https://studio.example/login?error=INVALID_TOKEN&returnTo=%2Fmy%2Fcourses%2Fc1',
    });
    expect(new Headers(init?.headers).get('x-together-language')).toBe('en');
  });

  it('builds the error callback for a relative callback URL', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const auth = createBetterAuthClientAdapter('https://studio.example');

    expect(await auth.requestMagicLink({
      email: 'member@example.com',
      callbackURL: '/login?verification=verified&returnTo=%2Fmy%2Fcourses%2Fc1',
    })).toEqual({ ok: true, value: undefined });

    const [, init] = fetch.mock.calls[0] ?? [];
    expect(JSON.parse(String(init?.body))).toEqual({
      email: 'member@example.com',
      callbackURL: '/login?verification=verified&returnTo=%2Fmy%2Fcourses%2Fc1',
      errorCallbackURL: 'https://studio.example/login?error=INVALID_TOKEN&returnTo=%2Fmy%2Fcourses%2Fc1',
    });
  });
});

describe('browser Google sign-in', () => {
  it('sends the callback URL to Better Auth', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ redirect: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const auth = createBetterAuthClientAdapter('https://studio.example');

    expect(await auth.signInWithGoogle({
      callbackURL: 'https://studio.example/my/courses/c1/lessons/l1',
    })).toEqual({ ok: true, value: undefined });

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toEqual(new URL('https://studio.example/api/auth/sign-in/social'));
    expect(JSON.parse(String(init?.body))).toEqual({
      provider: 'google',
      callbackURL: 'https://studio.example/my/courses/c1/lessons/l1',
    });
  });
});

describe('CLI password reset request', () => {
  it('preserves the absolute callback and uses the canonical API origin', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const auth = createCliAuthAdapter('https://api.example/path', () => undefined);

    expect(await auth.requestPasswordReset({
      email: 'member@example.com',
      redirectTo: 'https://api.example/reset-password',
      language: 'pl',
    })).toEqual({ ok: true, value: undefined });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      new URL('https://api.example/api/auth/request-password-reset'),
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://api.example',
          'x-together-language': 'pl',
        },
        body: JSON.stringify({
          email: 'member@example.com',
          redirectTo: 'https://api.example/reset-password',
        }),
      },
    );
  });
});

describe('CLI verification email request', () => {
  it('preserves the callback host and language', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const auth = createCliAuthAdapter('https://studio.example/path', () => undefined);

    expect(await auth.sendVerificationEmail({
      email: 'member@example.com',
      callbackURL: 'https://studio.example/login?verification=verified',
      language: 'en',
    })).toEqual({ ok: true, value: undefined });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      new URL('https://studio.example/api/auth/send-verification-email'),
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://studio.example',
          'x-together-language': 'en',
        },
        body: JSON.stringify({
          email: 'member@example.com',
          callbackURL: 'https://studio.example/login?verification=verified',
        }),
      },
    );
  });
});

describe('CLI password change', () => {
  it('omits authorization when no session token exists', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const auth = createCliAuthAdapter('https://api.example/path', () => undefined);

    expect(await auth.changePassword({
      currentPassword: 'old-password',
      newPassword: 'new-password',
      revokeOtherSessions: false,
    })).toEqual({ ok: true, value: undefined });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      new URL('https://api.example/api/auth/change-password'),
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://api.example',
        },
        body: JSON.stringify({
          currentPassword: 'old-password',
          newPassword: 'new-password',
          revokeOtherSessions: false,
        }),
      },
    );
  });

  it('persists the replacement token when other sessions are revoked', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: true }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-auth-token': 'replacement-token' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const onToken = vi.fn();
    const auth = createCliAuthAdapter(
      'https://api.example/path',
      onToken,
      () => 'current-token',
    );

    expect(await auth.changePassword({
      currentPassword: 'old-password',
      newPassword: 'new-password',
      revokeOtherSessions: true,
    })).toEqual({ ok: true, value: undefined });
    expect(onToken).toHaveBeenCalledExactlyOnceWith('replacement-token');
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      new URL('https://api.example/api/auth/change-password'),
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer current-token',
          'content-type': 'application/json',
          origin: 'https://api.example',
        },
        body: JSON.stringify({
          currentPassword: 'old-password',
          newPassword: 'new-password',
          revokeOtherSessions: true,
        }),
      },
    );
  });

  it('leaves the stored token unchanged when the provider does not rotate it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ));
    const onToken = vi.fn();
    const auth = createCliAuthAdapter('https://api.example', onToken, () => 'current-token');

    expect(await auth.changePassword({
      currentPassword: 'old-password',
      newPassword: 'new-password',
      revokeOtherSessions: false,
    })).toEqual({ ok: true, value: undefined });
    expect(onToken).not.toHaveBeenCalled();
  });
});

describe('two-factor and passkey client semantics', () => {
  it.each([
    { payload: { twoFactorRedirect: true }, search: '', target: 'https://studio.example/login?twoFactor=required' },
    {
      payload: { twoFactorRedirect: true },
      search: '?returnTo=%2Fmy%2Fcourses%3Ftab%3D1&verification=verified&error=x',
      target: 'https://studio.example/login?twoFactor=required&verification=verified&returnTo=%2Fmy%2Fcourses%3Ftab%3D1',
    },
    {
      payload: { twoFactorRedirect: true },
      search: '?returnTo=%2F%2Fevil.example%2Fmy&verification=other',
      target: 'https://studio.example/login?twoFactor=required',
    },
    {
      payload: { twoFactorRedirect: true },
      search: '?returnTo=https%3A%2F%2Fevil.example%2Fmy',
      target: 'https://studio.example/login?twoFactor=required',
    },
    { payload: { token: 'session-token' }, search: '?returnTo=%2Fmy', target: 'https://studio.example/my/courses' },
  ])('navigates Google One Tap from login$search to $target', async ({ payload, search, target }) => {
    const assign = vi.fn();
    const prompt = vi.fn();
    const initialize = vi.fn<(input: {
      client_id: string;
      callback(response: { credential: string }): void;
    }) => void>();
    vi.stubGlobal('window', {
      location: { origin: 'https://studio.example', search, assign },
      google: { accounts: { id: { initialize, prompt } } },
    });
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetch);
    const auth = createBetterAuthClientAdapter('');
    const callbackURL = 'https://studio.example/my/courses';

    expect(await auth.promptGoogleOneTap({ clientId: 'google-client-id', callbackURL }))
      .toEqual({ ok: true, value: undefined });
    expect(prompt).toHaveBeenCalledOnce();
    const input = initialize.mock.calls[0]?.[0];
    expect(input?.client_id).toBe('google-client-id');
    input?.callback({ credential: 'google-id-token' });

    await vi.waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith(target));
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/auth/one-tap/callback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken: 'google-id-token', callbackURL }),
      credentials: 'include',
    });
  });

  it.each([
    { name: 'non-JSON success', response: () => new Response('<html>Not JSON</html>', { status: 200 }) },
    { name: 'empty success', response: () => new Response('', { status: 200 }) },
    {
      name: 'failed body read',
      response: () => new Response(new ReadableStream({
        start(controller) { controller.error(new Error('Response body unavailable')); },
      }), { status: 200 }),
    },
    { name: 'non-ok response', response: () => new Response('Unavailable', { status: 503 }) },
  ])('ignores a Google One Tap $name without navigation or an unhandled rejection', async ({ response }) => {
    const assign = vi.fn();
    const initialize = vi.fn<(input: {
      client_id: string;
      callback(response: { credential: string }): void;
    }) => void>();
    vi.stubGlobal('window', {
      location: { origin: 'https://studio.example', assign },
      google: { accounts: { id: { initialize, prompt: vi.fn() } } },
    });
    const result = response();
    const readBody = vi.spyOn(result, 'json');
    const fetch = vi.fn().mockResolvedValue(result);
    vi.stubGlobal('fetch', fetch);
    const unhandledRejection = vi.fn();
    process.on('unhandledRejection', unhandledRejection);
    try {
      const auth = createBetterAuthClientAdapter('');
      expect(await auth.promptGoogleOneTap({
        clientId: 'google-client-id', callbackURL: 'https://studio.example/my/courses',
      })).toEqual({ ok: true, value: undefined });
      const input = initialize.mock.calls[0]?.[0];
      expect(input).toBeDefined();
      input?.callback({ credential: 'google-id-token' });
      await new Promise<void>((resolve) => { setImmediate(resolve); });

      expect(fetch).toHaveBeenCalledOnce();
      expect(readBody).toHaveBeenCalledTimes(result.ok ? 1 : 0);
      expect(assign).not.toHaveBeenCalled();
      expect(unhandledRejection).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandledRejection);
    }
  });

  it('maps a browser password challenge without treating it as a session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ twoFactorRedirect: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ));
    const auth = createBetterAuthClientAdapter('https://api.example');

    expect(await auth.signIn({ email: 'member@example.com', password: 'secret12' })).toEqual({
      ok: true,
      value: { token: null, twoFactorRedirect: true },
    });
  });

  it('verifies a password before deleting a passkey', async () => {
    const calls: string[] = [];
    const fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      calls.push(new URL(String(input)).pathname);
      return Promise.resolve(new Response(JSON.stringify({ status: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }));
    });
    vi.stubGlobal('fetch', fetch);
    const auth = createBetterAuthClientAdapter('https://api.example');

    expect(await auth.removePasskey({ id: 'passkey-1', password: 'secret12' }))
      .toEqual({ ok: true, value: undefined });
    expect(calls).toEqual([
      '/api/auth/verify-password',
      '/api/auth/passkey/delete-passkey',
    ]);
  });

  it('carries a secure provisional CLI challenge cookie into backup-code redemption', async () => {
    const calls: Array<{ path: string; cookie: string | null; origin: string | null }> = [];
    const fetch = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      const headers = new Headers(init?.headers);
      calls.push({ path, cookie: headers.get('cookie'), origin: headers.get('origin') });
      if (path.endsWith('/sign-in/email')) {
        return Promise.resolve(new Response(JSON.stringify({ twoFactorRedirect: true }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'set-cookie': '__Secure-better-auth.two_factor=signed-challenge; Path=/; Secure; HttpOnly',
          },
        }));
      }
      return Promise.resolve(new Response(JSON.stringify({ token: 'session-token' }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-auth-token': 'session-token',
        },
      }));
    });
    vi.stubGlobal('fetch', fetch);
    const onToken = vi.fn();
    const auth = createCliAuthAdapter('https://api.example', onToken);

    expect(await auth.signIn({ email: 'member@example.com', password: 'secret12' }))
      .toEqual({ ok: true, value: { token: null, twoFactorRedirect: true } });
    expect(onToken).not.toHaveBeenCalled();
    expect(await auth.verifyBackupCode('backup-once')).toEqual({
      ok: true,
      value: { token: 'session-token', twoFactorRedirect: false },
    });
    expect(onToken).toHaveBeenCalledExactlyOnceWith('session-token');
    expect(calls).toEqual([
      { path: '/api/auth/sign-in/email', cookie: null, origin: 'https://api.example' },
      {
        path: '/api/auth/two-factor/verify-backup-code',
        cookie: '__Secure-better-auth.two_factor=signed-challenge',
        origin: 'https://api.example',
      },
    ]);
  });

  it('uses the magic-link response body to reject a provisional token as a session', async () => {
    const calls: Array<{ path: string; cookie: string | null; origin: string | null }> = [];
    const fetch = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      const headers = new Headers(init?.headers);
      calls.push({ path, cookie: headers.get('cookie'), origin: headers.get('origin') });
      if (path.endsWith('/magic-link/verify')) {
        return Promise.resolve(new Response(JSON.stringify({ twoFactorRedirect: true }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'set-auth-token': 'provisional-token',
            'set-cookie': '__Secure-better-auth.two_factor=signed-magic-challenge; Path=/; Secure; HttpOnly',
          },
        }));
      }
      return Promise.resolve(new Response(JSON.stringify({ token: 'completed-token' }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-auth-token': 'completed-token',
        },
      }));
    });
    vi.stubGlobal('fetch', fetch);
    const onToken = vi.fn();
    const auth = createCliAuthAdapter('https://api.example', onToken);

    expect(await auth.verifyMagicLinkToken('magic-token')).toEqual({
      ok: true,
      value: { token: null, twoFactorRedirect: true },
    });
    expect(onToken).not.toHaveBeenCalled();
    expect(await auth.verifyTotp('123456')).toEqual({
      ok: true,
      value: { token: 'completed-token', twoFactorRedirect: false },
    });
    expect(onToken).toHaveBeenCalledExactlyOnceWith('completed-token');
    expect(calls).toEqual([
      { path: '/api/auth/magic-link/verify', cookie: null, origin: 'https://api.example' },
      {
        path: '/api/auth/two-factor/verify-totp',
        cookie: '__Secure-better-auth.two_factor=signed-magic-challenge',
        origin: 'https://api.example',
      },
    ]);
  });
});

describe('authenticated passkey recording', () => {
  it('forwards the supplied session and normalizes the provider response', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify([
      { id: 'studio-passkey', name: null, createdAt: '2026-07-01T12:00:00Z' },
      { id: 'former-domain-passkey', name: 'Course site', createdAt: '2026-05-01T12:00:00Z', usable: false },
    ]), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    const auth = createBetterAuthClientAdapter('https://studio.example', { Authorization: 'Bearer studio-session' });
    expect(await auth.listPasskeys()).toEqual({ ok: true, value: [
      { id: 'studio-passkey', name: '', createdAt: '2026-07-01T12:00:00.000Z', usable: true },
      { id: 'former-domain-passkey', name: 'Course site', createdAt: '2026-05-01T12:00:00.000Z', usable: false },
    ] });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://studio.example/api/auth/passkey/list-user-passkeys');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer studio-session');
  });
});
