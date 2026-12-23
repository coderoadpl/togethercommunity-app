import { describe, expect, it } from 'vitest';

import {
  canCompleteSignInClientDnsActivation,
  createSignInClientInputSchema,
  isSignInClientHostExcluded,
  isSignInClientPlatformHost,
  signInClientCredentialSchema,
  SIGN_IN_CLIENT_DNS_ACTIVATION_HOST_MAX_LENGTH,
  SIGN_IN_CLIENT_HOST_CHALLENGE_PREFIX,
  signInClientEventSchema,
  signInClientHostChallengeName,
  signInClientHostSchema,
  signInClientHostsSchema,
  signInClientPublicSchema,
} from './sign-in-client.js';

const input = (redirectUris: string[]) => ({ name: 'Example application', redirectUris });
const root = 'https://client.example.org/';
const hostOfLength = (length: number) => {
  const labels: string[] = [];
  let remaining = length;
  while (remaining > 64) {
    labels.push('a'.repeat(63));
    remaining -= 64;
  }
  return [...labels, 'b'.repeat(remaining)].join('.');
};

const invalidUris = [
  ['relative', '/return'],
  ['scheme-relative', '//client.example.org/return'],
  ['HTTP', 'http://client.example.org/return'],
  ['uppercase scheme', 'HTTPS://client.example.org/return'],
  ['uppercase host', 'https://Client.example.org/return'],
  ['default port spelled out', 'https://client.example.org:443/return'],
  ['nondefault port', 'https://client.example.org:8443/return'],
  ['terminal dot', 'https://client.example.org./return'],
  ['Unicode host', 'https://bücher.example.org/return'],
  ['punycode host', 'https://xn--bcher-kva.example.org/return'],
  ['IPv4', 'https://192.0.2.1/return'],
  ['IPv4 alias', 'https://0xc0.0.2.1/return'],
  ['IPv6', 'https://[2001:db8::1]/return'],
  ['localhost', 'https://localhost/return'],
  ['localhost subdomain', 'https://client.localhost/return'],
  ['private-use DNS', 'https://client.internal/return'],
  ['single DNS label', 'https://client/return'],
  ['empty DNS label', 'https://client..example.org/return'],
  ['DNS label too long', `https://${'a'.repeat(64)}.example.org/return`],
  ['underscore in host', 'https://client_app.example.org/return'],
  ['leading label hyphen', 'https://-client.example.org/return'],
  ['no explicit path', 'https://client.example.org'],
  ['userinfo', 'https://user:password@client.example.org/return'],
  ['empty userinfo', 'https://@client.example.org/return'],
  ['fragment', `${root}return#section`],
  ['empty fragment', `${root}return#`],
  ['query', `${root}return?mode=test`],
  ['empty query', `${root}return?`],
  ['wildcard host', 'https://*.example.org/return'],
  ['wildcard path', `${root}return/*`],
  ['literal space', `${root}my return`],
  ['parser-stripped tab', `${root}re\tturn`],
  ['control character', `${root}return${String.fromCharCode(0)}`],
  ['backslash', `${root}return\\next`],
  ['dot segment', `${root}./return`],
  ['parent dot segment', `${root}other/../return`],
  ['encoded dot segment', `${root}other/%2E%2E/return`],
  ['encoded host label', 'https://%63lient.example.org/return'],
  ['literal non-ASCII path', `${root}café`],
  ['noncanonical escaped unreserved byte', `${root}%72eturn`],
  ['lowercase escaped byte', `${root}a%2fb`],
  ['incomplete escape', `${root}return%0`],
  ['nonhex escape', `${root}return%QQ`],
  ['escaped backslash', `${root}return%5Cnext`],
  ['escaped control', `${root}return%00`],
  ['over 2048 bytes', `${root}${'x'.repeat(2049 - root.length)}`],
];

describe('sign-in client return addresses', () => {
  it.each(invalidUris)('rejects %s', (_reason, uri) => {
    expect(createSignInClientInputSchema.safeParse(input([uri])).success).toBe(false);
  });

  it.each([
    [],
    [root, root],
    [root, 'https://other.example.org/'],
    Array.from({ length: 6 }, (_, index) => `${root}${String(index)}`),
  ].map((uris) => ({ uris })))('rejects invalid address sets: $uris', ({ uris }) => {
    expect(createSignInClientInputSchema.safeParse(input(uris)).success).toBe(false);
  });

  it('preserves exact path bytes, case, order and the 2048-byte boundary', () => {
    const uris = [root, `${root}Callback/a%2Fb`, `${root}caf%C3%A9`, `${root}a//b`, `${root}${'x'.repeat(2048 - root.length)}`];
    expect(createSignInClientInputSchema.parse(input(uris)).redirectUris).toEqual(uris);
  });

  it('enforces the DNS name length independently of the address length', () => {
    const longestHost = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`;
    expect(signInClientHostSchema.parse(longestHost)).toBe(longestHost);
    expect(signInClientHostSchema.safeParse(`${longestHost}d`).success).toBe(false);
  });

  it('derives the longest host that can complete DNS activation from the challenge prefix', () => {
    const longest = hostOfLength(SIGN_IN_CLIENT_DNS_ACTIVATION_HOST_MAX_LENGTH);
    const shortestRefused = hostOfLength(SIGN_IN_CLIENT_DNS_ACTIVATION_HOST_MAX_LENGTH + 1);
    expect(signInClientHostChallengeName(longest)).toBe(`${SIGN_IN_CLIENT_HOST_CHALLENGE_PREFIX}${longest}`);
    expect(signInClientHostChallengeName(longest)).toHaveLength(253);
    expect(signInClientHostSchema.parse(longest)).toBe(longest);
    expect(canCompleteSignInClientDnsActivation(longest)).toBe(true);
    expect(signInClientHostSchema.parse(shortestRefused)).toBe(shortestRefused);
    expect(canCompleteSignInClientDnsActivation(shortestRefused)).toBe(false);
  });

  it('compares the platform host by complete DNS suffix', () => {
    expect(isSignInClientPlatformHost('platform.example.org', 'platform.example.org')).toBe(true);
    expect(isSignInClientPlatformHost('nested.app.platform.example.org', 'PLATFORM.example.org.')).toBe(true);
    expect(isSignInClientPlatformHost('not-platform.example.org', 'platform.example.org')).toBe(false);
    expect(isSignInClientPlatformHost('platform.example.org.other.example.org', 'platform.example.org')).toBe(false);
  });

  it('refuses callers supplying identity, credentials or state', () => {
    for (const extra of [{ id: 'assigned' }, { tenantId: 'other' }, { secret: 'assigned' }, { state: 'active' }]) {
      expect(createSignInClientInputSchema.safeParse({ ...input([root]), ...extra }).success).toBe(false);
    }
  });
});

describe('sign-in client allow-list', () => {
  it('defaults empty and groups exact pairs without changing the inputs', () => {
    expect(signInClientHostsSchema.parse(undefined).size).toBe(0);
    expect(signInClientHostsSchema.parse('').size).toBe(0);
    expect(signInClientHostsSchema.parse('workspace-a=client.example.org,workspace-a=other.example.org,workspace-b=client.example.org'))
      .toEqual(new Map([
        ['workspace-a', new Set(['client.example.org', 'other.example.org'])],
        ['workspace-b', new Set(['client.example.org'])],
      ]));
  });

  it.each([
    ' ', 'workspace-a', '=client.example.org', 'workspace-a=', 'workspace-a=client.example.org=extra',
    'workspace-a=Client.example.org', 'workspace-a=https://client.example.org', 'workspace-a=client.example.org:443',
    'workspace-a=client.example.org.', 'workspace-a=client.example.org,',
    'workspace-a=client.example.org, workspace-b=other.example.org', 'workspace-a=client.example.org\n',
    'workspace-a=client.example.org,workspace-a=client.example.org',
  ])('rejects a malformed setting (%j)', (setting) => {
    const parsed = signInClientHostsSchema.safeParse(setting);
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues).toEqual([
      { code: 'custom', path: [], message: 'Expected distinct workspace=hostname pairs' },
    ]);
  });
});

it('excludes the configured platform tree and exact additional hosts', () => {
  const exclusions = {
    baseDomain: 'platform.example.org',
    additionalPlatformHosts: ['APP.example.org.', 'custom-target.example.org', undefined],
  };
  for (const host of ['platform.example.org', 'child.platform.example.org', 'app.example.org', 'custom-target.example.org']) {
    expect(isSignInClientHostExcluded(host, exclusions)).toBe(true);
  }
  for (const host of ['not-platform.example.org', 'child.app.example.org', 'custom-target.example.org.other.example.org']) {
    expect(isSignInClientHostExcluded(host, exclusions)).toBe(false);
  }
});

it('excludes canonical additional platform hosts with any number of trailing dots', () => {
  for (const platformHost of ['CuStOm-TaRgEt.example.org..', 'CuStOm-TaRgEt.example.org.']) {
    const exclusions = { additionalPlatformHosts: [platformHost] };
    expect(isSignInClientHostExcluded('custom-target.example.org', exclusions)).toBe(true);
    expect(isSignInClientHostExcluded('unrelated.example.org', exclusions)).toBe(false);
  }
});

const at = '2026-12-11T08:00:00.000Z';
const clientId = `sc_${'a'.repeat(22)}`;
const publicClient = {
  id: clientId, redirectHost: 'client.example.org', ...input([root]), credentialVersion: 1,
  createdAt: at, updatedAt: at, secretRotatedAt: null, secretExpiresAt: at, retiredAt: null,
};

it('keeps reading a stored client whose host predates the DNS activation length rule', () => {
  const host = hostOfLength(253);
  const stored = { ...publicClient, state: 'pending_activation', hostVerifiedAt: null, activatedAt: null, redirectHost: host, redirectUris: [`https://${host}/`] };
  expect(canCompleteSignInClientDnsActivation(host)).toBe(false);
  expect(signInClientPublicSchema.parse(stored)).toEqual(stored);
});

it('requires matching proof facts for pending and active clients', () => {
  const pending = { ...publicClient, state: 'pending_activation', hostVerifiedAt: null, activatedAt: null };
  expect(signInClientPublicSchema.parse(pending)).toEqual(pending);
  const active = { ...pending, state: 'active', hostVerifiedAt: at, activatedAt: at };
  for (const hostProofMethod of ['dns_txt', 'operator_attested']) {
    expect(signInClientPublicSchema.parse({ ...active, hostProofMethod })).toMatchObject({ hostProofMethod, state: 'active' });
    expect(signInClientPublicSchema.parse({ ...pending, hostVerifiedAt: at, hostProofMethod }))
      .toMatchObject({ hostProofMethod, state: 'pending_activation' });
  }
  for (const client of [
    { ...pending, hostVerifiedAt: at }, { ...pending, hostProofMethod: 'dns_txt' }, { ...pending, activatedAt: at }, active,
    { ...active, hostProofMethod: 'dns_txt', activatedAt: null }, { ...active, hostProofMethod: 'dns_txt', hostVerifiedAt: null },
    { ...active, hostProofMethod: 'dns_txt', redirectHost: 'different.example.org' },
    { ...active, hostProofMethod: 'dns_txt', secretHash: 'unreleased' },
  ]) {
    expect(signInClientPublicSchema.safeParse(client).success).toBe(false);
  }
});

it('permits a credential issued by rotation of an active client but not a retired client', () => {
  const secret = `tc_sc_${'b'.repeat(43)}`;
  const active = { ...publicClient, state: 'active', hostProofMethod: 'dns_txt', hostVerifiedAt: at, activatedAt: at };
  expect(signInClientCredentialSchema.parse({ client: active, secret })).toEqual({ client: active, secret });
  const retired = {
    ...publicClient, state: 'retired', name: null, redirectUris: [], secretExpiresAt: null,
    retiredAt: at, hostVerifiedAt: null, activatedAt: null,
  };
  expect(signInClientPublicSchema.parse(retired)).toEqual(retired);
  expect(signInClientPublicSchema.safeParse({ ...retired, hostProofMethod: 'dns_txt' }).success).toBe(false);
  expect(signInClientCredentialSchema.safeParse({ client: retired, secret }).success).toBe(false);
});

it('binds lifecycle events to their actor kinds and keeps attestation reason mandatory', () => {
  const event = { id: 'event-1', tenantId: 'workspace-a', clientId, credentialVersion: 1, occurredAt: at };
  for (const kind of ['created', 'secret_rotated', 'retired', 'activation_requested', 'host_verified']) {
    expect(signInClientEventSchema.parse({ ...event, kind, actorKind: 'direct_owner' })).toMatchObject({ kind });
    expect(signInClientEventSchema.safeParse({ ...event, kind, actorKind: 'platform_owner', actorUserId: 'operator' }).success).toBe(false);
  }
  for (const kind of ['activation_rejected', 'activated']) {
    expect(signInClientEventSchema.parse({ ...event, kind, actorKind: 'platform_owner', actorUserId: null })).toMatchObject({ kind });
    expect(signInClientEventSchema.safeParse({ ...event, kind, actorKind: 'direct_owner' }).success).toBe(false);
  }
  const attestation = { ...event, kind: 'host_attested', actorKind: 'platform_owner', actorUserId: 'operator' };
  expect(signInClientEventSchema.parse({ ...attestation, detail: 'DNS is managed by the host' })).toMatchObject({ kind: 'host_attested' });
  expect(signInClientEventSchema.safeParse({ ...attestation, detail: 'short' }).success).toBe(false);
  expect(signInClientEventSchema.safeParse(attestation).success).toBe(false);
});
