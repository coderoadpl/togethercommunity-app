import { describe, expect, it, vi } from 'vitest';

import { generateOidcSigningKey } from '#adapters/auth/oauth2-signing.js';
import { databaseHostFingerprint } from '#adapters/crypto/database-fingerprint.js';
import { isProductionEnvironment } from '#core/domain/index.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';

import {
  createMultipleTenantsReporter,
  memoizeHostCheck,
  selectAuthTrustedProxyHeader,
  selectApnsCredentials,
  selectDatabasePoolOptions,
  selectDeploymentAuthOrigins,
  selectDeploymentIdentity,
  selectDevEndpoints,
  selectDevSinkPurge,
  selectDomainProvisioner,
  selectPlatformReset,
  selectSmokeTenantReseed,
  selectSmokeTenantTestPaymentsKey,
  selectOperatorSecret,
  selectTenantCreationMode,
  selectTenantRouting,
  selectTrustedAuthOrigins,
  verifiedCustomHostCheck,
} from './composition.js';
import { envSchema, isLocalDevelopmentEnvironment, loadEnv } from './env.js';

describe('SIGN_IN_CLIENT_HOSTS', () => {
  it('defaults to an empty allow-list and parses exact workspace/host pairs', () => {
    expect(envSchema.parse({}).SIGN_IN_CLIENT_HOSTS.size).toBe(0);
    expect(envSchema.parse({ SIGN_IN_CLIENT_HOSTS: 'workspace=callback.example.test' }).SIGN_IN_CLIENT_HOSTS)
      .toEqual(new Map([['workspace', new Set(['callback.example.test'])]]));
  });

  it('exits at startup when the allow-list is malformed without echoing its value', async () => {
    const value = 'workspace=https://callback.example.test';
    vi.stubEnv('SIGN_IN_CLIENT_HOSTS', value);
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('startup refused'); });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(loadEnv()).rejects.toThrow('startup refused');
      expect(exit).toHaveBeenCalledWith(1);
      expect(log.mock.calls[0]?.[1]).toHaveProperty('SIGN_IN_CLIENT_HOSTS');
      expect(JSON.stringify(log.mock.calls)).not.toContain(value);
    } finally {
      log.mockRestore();
      exit.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

const productionEnvironment = (overrides: Record<string, string | undefined> = {}) => ({
  NODE_ENV: 'production',
  APP_ENV: 'production',
  APP_BASE_URL: 'https://together.example',
  AUTH_TRUSTED_PROXY_HEADER: 'direct',
  BETTER_AUTH_SECRET: 'production-secret-with-at-least-16-chars',
  SECRETS_MASTER_KEY: 'production-master-key',
  PAYMENT_PROVIDER: 'stripe',
  KSEF_ENVIRONMENT: 'production',
  SECURE_COOKIES: 'true',
  EMAIL_PROVIDER: 'ses',
  EMAIL_FROM: 'Together <hello@together.example>',
  EMAIL_DISPATCH_SECRET: 'production-email-dispatch-secret',
  MARKETING_TICK_SECRET: 'production-marketing-tick-secret',
  CRON_SECRET: 'production-cron-secret',
  ...overrides,
});

describe('OIDC provider environment', () => {
  it('defaults to a dormant provider with no keys, host attestation or self-approval waivers', () => {
    const env = envSchema.parse(productionEnvironment({ OIDC_SIGNING_KEYS: '' }));
    expect(env.OIDC_PROVIDER).toBe('disabled');
    expect(env.OIDC_SIGNING_KEYS).toBeUndefined();
    expect(env.OIDC_HOST_ATTESTATION).toBe('disabled');
    expect(env.OIDC_SELF_APPROVAL_CLIENT_IDS.size).toBe(0);
  });

  it('boots without provider configuration and neither generates nor imports signing keys', async () => {
    for (const [name, setting] of Object.entries(productionEnvironment({ OIDC_PROVIDER: undefined, OIDC_SIGNING_KEYS: undefined }))) {
      vi.stubEnv(name, setting);
    }
    const generate = vi.spyOn(crypto.subtle, 'generateKey');
    const importKey = vi.spyOn(crypto.subtle, 'importKey');
    try {
      const env = await loadEnv();
      expect(env.OIDC_PROVIDER).toBe('disabled');
      expect(env.oidcSigning).toBeUndefined();
      expect(generate).not.toHaveBeenCalled();
      expect(importKey).not.toHaveBeenCalled();
    } finally {
      generate.mockRestore();
      importKey.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('accepts only exact client IDs in the self-approval waiver list', () => {
    const first = `sc_${'A'.repeat(22)}`;
    const second = `sc_${'b'.repeat(22)}`;
    expect(envSchema.parse({ OIDC_SELF_APPROVAL_CLIENT_IDS: `${first}, ${second}, ${first}` }).OIDC_SELF_APPROVAL_CLIENT_IDS)
      .toEqual(new Set([first, second]));
    for (const value of ['*', 'sc_tooshort', `${first},`]) {
      expect(envSchema.safeParse({ OIDC_SELF_APPROVAL_CLIENT_IDS: value }).success).toBe(false);
    }
  });

  it('allows host attestation in staging but never in production, even while the provider is disabled', () => {
    const flags = { OIDC_HOST_ATTESTATION: 'enabled' };
    expect(envSchema.parse({ NODE_ENV: 'production', APP_ENV: 'staging', ...flags }).OIDC_HOST_ATTESTATION).toBe('enabled');
    const invalid = envSchema.safeParse(productionEnvironment(flags));
    expect(invalid.success ? {} : invalid.error.flatten().fieldErrors).toHaveProperty('OIDC_HOST_ATTESTATION');
  });

  it('rejects a missing key ring, insecure cookies and an insecure or invalid platform origin in production', () => {
    const flags = { OIDC_PROVIDER: 'enabled', SECURE_COOKIES: 'false', APP_BASE_URL: 'http://localhost:48730' };
    const invalid = envSchema.safeParse(productionEnvironment(flags));
    expect(invalid.success ? {} : invalid.error.flatten().fieldErrors)
      .toEqual(expect.objectContaining({ OIDC_SIGNING_KEYS: expect.any(Array), SECURE_COOKIES: expect.any(Array), APP_BASE_URL: expect.any(Array) }));
    const invalidDomain = envSchema.safeParse(productionEnvironment({ ...flags, APP_BASE_DOMAIN: 'example.test/path' }));
    expect(invalidDomain.success ? {} : invalidDomain.error.flatten().fieldErrors).toHaveProperty('APP_BASE_DOMAIN');
  });

  it('validates the platform origin outside production too, allowing plain HTTP only on a local host in local development', async () => {
    const keys = JSON.stringify([await generateOidcSigningKey()]);
    const enabled = { OIDC_PROVIDER: 'enabled', OIDC_SIGNING_KEYS: keys };
    const fieldErrors = (input: Record<string, string>) => {
      const parsed = envSchema.safeParse({ ...enabled, ...input });
      return parsed.success ? {} : parsed.error.flatten().fieldErrors;
    };
    expect(fieldErrors({ APP_BASE_URL: 'http://localhost:48730' })).toEqual({});
    expect(fieldErrors({ APP_ENV: 'development', APP_BASE_URL: 'http://127.0.0.1:48730' })).toEqual({});
    expect(fieldErrors({ APP_ENV: 'staging', APP_BASE_URL: 'http://localhost:48730' })).toHaveProperty('APP_BASE_URL');
    expect(fieldErrors({ APP_ENV: 'preview', APP_BASE_URL: 'http://localhost:48730' })).toHaveProperty('APP_BASE_URL');
    expect(fieldErrors({ APP_ENV: 'staging', APP_BASE_DOMAIN: 'example.test/path' })).toHaveProperty('APP_BASE_DOMAIN');
    expect(fieldErrors({ APP_ENV: 'staging', APP_BASE_DOMAIN: 'example.test' })).toEqual({});
    expect(fieldErrors({ OIDC_PROVIDER: 'disabled', APP_ENV: 'staging', APP_BASE_URL: 'http://localhost:48730' })).toEqual({});
  }, 15_000);

  it('loads one signer at startup with the exact secret on an enabled production deployment', async () => {
    const key = await generateOidcSigningKey();
    const value = ` ${JSON.stringify([key])}\n`;
    for (const [name, setting] of Object.entries(productionEnvironment({
      OIDC_PROVIDER: 'enabled', OIDC_SIGNING_KEYS: value, APP_BASE_URL: 'http://localhost:48730', APP_BASE_DOMAIN: 'example.test',
    }))) vi.stubEnv(name, setting);
    try {
      const env = await loadEnv();
      expect(env.OIDC_SIGNING_KEYS).toBe(value);
      expect(env.oidcSigning?.jwks().keys.map(({ kid }) => kid)).toEqual([key.kid]);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 15_000);

  it('aborts boot without logging any of the malformed private key, and ignores it when disabled', async () => {
    const key = await generateOidcSigningKey();
    const value = `[{"d":"${key.d}"`;
    for (const [name, setting] of Object.entries(productionEnvironment({
      OIDC_PROVIDER: 'enabled', OIDC_SIGNING_KEYS: value, APP_BASE_DOMAIN: undefined,
    }))) vi.stubEnv(name, setting);
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('startup refused'); });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(loadEnv()).rejects.toThrow('startup refused');
      expect(exit).toHaveBeenCalledWith(1);
      expect(log.mock.calls).toEqual([['Invalid environment:', { OIDC_SIGNING_KEYS: ['Invalid RS256 signing key configuration'] }]]);
      expect(JSON.stringify(log.mock.calls)).not.toContain(key.d);
      vi.stubEnv('OIDC_PROVIDER', 'disabled');
      expect((await loadEnv()).oidcSigning).toBeUndefined();
      expect(log).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
      exit.mockRestore();
      vi.unstubAllEnvs();
    }
  }, 15_000);
});

describe('production posture detection', () => {
  it('treats an unlabelled NODE_ENV=production deployment as production', () => {
    expect(isProductionEnvironment({ NODE_ENV: 'production' })).toBe(true);
    expect(isProductionEnvironment({ NODE_ENV: 'production', APP_ENV: '' })).toBe(true);
    expect(isProductionEnvironment({ NODE_ENV: 'production', APP_ENV: 'self-host' })).toBe(true);
  });

  it('honours an explicit production APP_ENV regardless of NODE_ENV', () => {
    expect(isProductionEnvironment({ APP_ENV: 'production' })).toBe(true);
    expect(isProductionEnvironment({ NODE_ENV: 'development', APP_ENV: 'production' })).toBe(true);
  });

  it('lets a named preview environment opt out of the production posture', () => {
    expect(isProductionEnvironment({ NODE_ENV: 'production', APP_ENV: 'preview' })).toBe(false);
    expect(isProductionEnvironment({ NODE_ENV: 'production', APP_ENV: 'staging' })).toBe(false);
  });

  it('stays outside production when neither variable names one', () => {
    expect(isProductionEnvironment({})).toBe(false);
    expect(isProductionEnvironment({ NODE_ENV: 'development', APP_ENV: 'development' })).toBe(false);
  });

  it('applies the same precedence to the boot-time schema', () => {
    expect(envSchema.safeParse({ NODE_ENV: 'production' }).success).toBe(false);
    expect(envSchema.parse({ NODE_ENV: 'production', APP_ENV: 'preview' }).KSEF_ENVIRONMENT).toBe('test');
  });
});

describe('Node background ticker configuration', () => {
  it('defaults to true and accepts explicit true and false', () => {
    expect(envSchema.parse({}).NODE_BACKGROUND_TICKERS_ENABLED).toBe('true');
    expect(envSchema.parse({ NODE_BACKGROUND_TICKERS_ENABLED: 'true' }).NODE_BACKGROUND_TICKERS_ENABLED).toBe('true');
    expect(envSchema.parse({ NODE_BACKGROUND_TICKERS_ENABLED: 'false' }).NODE_BACKGROUND_TICKERS_ENABLED).toBe('false');
  });

  it.each(['', '0', 'TRUE', ' true '])('rejects %j', (value) => {
    const parsed = envSchema.safeParse({ NODE_BACKGROUND_TICKERS_ENABLED: value });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.flatten().fieldErrors.NODE_BACKGROUND_TICKERS_ENABLED).toBeDefined();
    }
  });
});

describe('redirect hit rate limit configuration', () => {
  it('accepts a non-negative per-redirect override and rejects invalid counts', () => {
    expect(envSchema.parse({
      PUBLIC_RATE_LIMIT_REDIRECT_HITS_PER_REDIRECT_PER_MINUTE: '600',
    }).PUBLIC_RATE_LIMIT_REDIRECT_HITS_PER_REDIRECT_PER_MINUTE).toBe(600);
    expect(envSchema.parse({
      PUBLIC_RATE_LIMIT_REDIRECT_HITS_PER_REDIRECT_PER_MINUTE: '0',
    }).PUBLIC_RATE_LIMIT_REDIRECT_HITS_PER_REDIRECT_PER_MINUTE).toBe(0);
    expect(envSchema.safeParse({
      PUBLIC_RATE_LIMIT_REDIRECT_HITS_PER_REDIRECT_PER_MINUTE: '-1',
    }).success).toBe(false);
  });
});

describe('email dispatch attempt cap configuration', () => {
  it('accepts the supported range and rejects the erasure cancellation marker', () => {
    expect(envSchema.parse({}).EMAIL_DISPATCH_ATTEMPTS_CAP).toBe(5);
    expect(envSchema.parse({ EMAIL_DISPATCH_ATTEMPTS_CAP: '1' }).EMAIL_DISPATCH_ATTEMPTS_CAP).toBe(1);
    expect(envSchema.parse({ EMAIL_DISPATCH_ATTEMPTS_CAP: '2147483646' }).EMAIL_DISPATCH_ATTEMPTS_CAP).toBe(2147483646);
    for (const value of ['0', '2147483647', '9007199254740991']) {
      expect(envSchema.safeParse({ EMAIL_DISPATCH_ATTEMPTS_CAP: value }).success).toBe(false);
    }
  });
});

describe('database pool size configuration', () => {
  it('keeps the driver default when the variable is unset or empty', () => {
    expect(selectDatabasePoolOptions(envSchema.parse({}))).toBeUndefined();
    expect(selectDatabasePoolOptions(envSchema.parse({ DATABASE_POOL_MAX: '' }))).toBeUndefined();
  });

  it('passes a configured maximum to the pool', () => {
    expect(selectDatabasePoolOptions(envSchema.parse({ DATABASE_POOL_MAX: '4' }))).toEqual({ max: 4 });
  });

  it.each(['0', '-1', '2.5', '101', 'many'])('rejects %s', (value) => {
    expect(envSchema.safeParse({ DATABASE_POOL_MAX: value }).success).toBe(false);
  });
});

describe('APNs push configuration', () => {
  const credentials = { APNS_KEY_ID: 'ABC123DEFG', APNS_TEAM_ID: 'TEAM123456', APNS_KEY_P8: 'key-material' };

  it('stays disabled when no APNs setting is present', () => {
    expect(selectApnsCredentials(envSchema.parse({}))).toBeUndefined();
    expect(selectApnsCredentials(envSchema.parse({ APNS_KEY_ID: '', APNS_TEAM_ID: '', APNS_KEY_P8: '' }))).toBeUndefined();
  });

  it('selects the credentials when all three are set', () => {
    expect(selectApnsCredentials(envSchema.parse(credentials)))
      .toEqual({ keyId: 'ABC123DEFG', teamId: 'TEAM123456', privateKeyP8: 'key-material' });
  });

  it.each(['APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_KEY_P8'] as const)('refuses a configuration without %s', (missing) => {
    const result = envSchema.safeParse({ ...credentials, [missing]: undefined });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([[missing]]);
  });

  it.each([
    ['a lowercase key id', { APNS_KEY_ID: 'abc123defg' }],
    ['a short team id', { APNS_TEAM_ID: 'TEAM' }],
    ['a malformed bundle id', { APNS_BUNDLE_ID: 'not a bundle' }],
  ])('rejects %s', (_label, over) => {
    expect(envSchema.safeParse({ ...credentials, ...over }).success).toBe(false);
  });

  it('accepts a reverse-DNS bundle id', () => {
    expect(envSchema.parse({ ...credentials, APNS_BUNDLE_ID: 'app.example.staff' }).APNS_BUNDLE_ID).toBe('app.example.staff');
  });
});

describe('checkout status rate limit configuration', () => {
  it.each(['600', '1200', '0'])('accepts a non-negative override of %s', (count) => {
    expect(envSchema.parse({
      PUBLIC_RATE_LIMIT_CHECKOUT_STATUS_PER_IP_PER_5_MINUTES: count,
    }).PUBLIC_RATE_LIMIT_CHECKOUT_STATUS_PER_IP_PER_5_MINUTES).toBe(Number(count));
  });

  it.each(['-1', '1.5', 'invalid'])('rejects an invalid override of %s', (count) => {
    expect(envSchema.safeParse({
      PUBLIC_RATE_LIMIT_CHECKOUT_STATUS_PER_IP_PER_5_MINUTES: count,
    }).success).toBe(false);
  });
});

describe('local development detection', () => {
  it('accepts an unset or development APP_ENV outside a production NODE_ENV', () => {
    expect(isLocalDevelopmentEnvironment({})).toBe(true);
    expect(isLocalDevelopmentEnvironment({ NODE_ENV: 'development' })).toBe(true);
    expect(isLocalDevelopmentEnvironment({ NODE_ENV: 'test', APP_ENV: '' })).toBe(true);
    expect(isLocalDevelopmentEnvironment({ NODE_ENV: 'development', APP_ENV: 'development' })).toBe(true);
  });

  it('rejects every deployed environment, including the ones outside the production posture', () => {
    expect(isLocalDevelopmentEnvironment({ NODE_ENV: 'production' })).toBe(false);
    expect(isLocalDevelopmentEnvironment({ NODE_ENV: 'production', APP_ENV: 'staging' })).toBe(false);
    expect(isLocalDevelopmentEnvironment({ NODE_ENV: 'production', APP_ENV: 'preview' })).toBe(false);
    expect(isLocalDevelopmentEnvironment({ APP_ENV: 'staging' })).toBe(false);
    expect(isLocalDevelopmentEnvironment({ APP_ENV: 'self-host' })).toBe(false);
  });
});

describe('development-only endpoint flags', () => {
  const deployedEnvironments = [
    ['production', { NODE_ENV: 'production', APP_ENV: 'production' }],
    ['staging', { NODE_ENV: 'production', APP_ENV: 'staging' }],
    ['preview', { NODE_ENV: 'production', APP_ENV: 'preview' }],
    ['self-host', { NODE_ENV: 'production', APP_ENV: 'self-host' }],
  ] as const;

  it.each(deployedEnvironments)('refuses to boot %s with the dev flags enabled', (_name, environment) => {
    const parsed = envSchema.safeParse({
      ...environment,
      SIMULATED_PAYMENTS: 'true',
      AUTH_DEV_EXPOSE_MAGIC_LINKS: 'true',
    });

    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const fieldErrors = parsed.error.flatten().fieldErrors;
    expect(fieldErrors.SIMULATED_PAYMENTS).toContain(
      'SIMULATED_PAYMENTS can only be enabled in local development '
      + '(NODE_ENV must not be production and APP_ENV must be unset or development)',
    );
    expect(fieldErrors.AUTH_DEV_EXPOSE_MAGIC_LINKS).toContain(
      'AUTH_DEV_EXPOSE_MAGIC_LINKS can only be enabled in local development '
      + '(NODE_ENV must not be production and APP_ENV must be unset or development)',
    );
  });

  it('accepts the flags in local development', () => {
    const parsed = envSchema.parse({
      NODE_ENV: 'development',
      SIMULATED_PAYMENTS: 'true',
      AUTH_DEV_EXPOSE_MAGIC_LINKS: 'true',
    });

    expect(selectDevEndpoints(parsed)).toEqual({ simulatedPayments: true, exposeMagicLinks: true });
  });

  it.each(deployedEnvironments)('disables the endpoints on %s even when the flags are set', (_name, environment) => {
    expect(selectDevEndpoints({
      ...environment,
      SIMULATED_PAYMENTS: true,
      AUTH_DEV_EXPOSE_MAGIC_LINKS: true,
    })).toEqual({ simulatedPayments: false, exposeMagicLinks: false });
  });
});

describe('deployment identity', () => {
  it('derives diagnostics without exposing database connection details', () => {
    const identity = selectDeploymentIdentity({
      NODE_ENV: 'production',
      APP_ENV: 'preview',
      APP_COMMIT_SHA: 'commit-sha',
      DATABASE_URL: 'postgres://operator:secret@db.example:5432/together',
    });
    const sameHost = selectDeploymentIdentity({
      NODE_ENV: 'development',
      APP_ENV: undefined,
      APP_COMMIT_SHA: undefined,
      DATABASE_URL: 'postgres://different:credentials@db.example:6432/other',
    });

    expect(identity).toEqual({
      environment: 'preview',
      production: false,
      commit: 'commit-sha',
      databaseFingerprint: 'b1bfbb98b4f7',
    });
    expect(sameHost).toEqual({
      environment: 'unset',
      production: false,
      commit: null,
      databaseFingerprint: identity.databaseFingerprint,
    });
  });

  it('uses a null fingerprint when the database URL has no hostname', () => {
    expect(selectDeploymentIdentity({
      NODE_ENV: 'development',
      APP_ENV: undefined,
      APP_COMMIT_SHA: undefined,
      DATABASE_URL: 'postgres:///together',
    }).databaseFingerprint).toBeNull();
  });
});

describe('production adapter and cookie policy', () => {
  it('rejects the default email provider and accepts SES', () => {
    const defaultProvider = envSchema.safeParse(productionEnvironment({ EMAIL_PROVIDER: undefined }));

    expect(defaultProvider.success).toBe(false);
    if (!defaultProvider.success) {
      expect(defaultProvider.error.flatten().fieldErrors.EMAIL_PROVIDER).toContain(
        "EMAIL_PROVIDER must be 'ses' or 'smtp' in production",
      );
    }
    expect(envSchema.safeParse(productionEnvironment()).success).toBe(true);
  });

  it('rejects the default payment provider and accepts Stripe', () => {
    const defaultProvider = envSchema.safeParse(productionEnvironment({ PAYMENT_PROVIDER: undefined }));

    expect(defaultProvider.success).toBe(false);
    if (!defaultProvider.success) {
      expect(defaultProvider.error.flatten().fieldErrors.PAYMENT_PROVIDER).toContain(
        "PAYMENT_PROVIDER must be 'stripe' in production",
      );
    }
    expect(envSchema.safeParse(productionEnvironment()).success).toBe(true);
  });

  it('rejects the default cookie security and accepts secure cookies', () => {
    const defaultSecurity = envSchema.safeParse(productionEnvironment({ SECURE_COOKIES: undefined }));

    expect(defaultSecurity.success).toBe(false);
    if (!defaultSecurity.success) {
      expect(defaultSecurity.error.flatten().fieldErrors.SECURE_COOKIES).toContain(
        'SECURE_COOKIES must be true in production',
      );
    }
    expect(envSchema.safeParse(productionEnvironment()).success).toBe(true);
  });
});

describe('tenant creation policy', () => {
  it('defaults open outside production and accepts only declared modes', () => {
    const defaults = envSchema.parse({});

    expect(defaults.TENANT_CREATION).toBe('open');
    expect(envSchema.safeParse({ TENANT_CREATION: 'open' }).success).toBe(true);
    expect(envSchema.safeParse({ TENANT_CREATION: 'staff' }).success).toBe(false);
  });

  it('turns open production configuration into first-tenant bootstrap mode', () => {
    const env = envSchema.parse(productionEnvironment({
      APP_ENV: 'self-host',
      TENANT_CREATION: 'open',
      AUTH_TRUSTED_PROXY_HEADER: 'x-forwarded-for',
    }));

    expect(selectTenantCreationMode(env)).toBe('bootstrap');
  });

  it('keeps open creation outside production and honors closed mode everywhere', () => {
    expect(selectTenantCreationMode(envSchema.parse({ TENANT_CREATION: 'open' }))).toBe('open');
    expect(selectTenantCreationMode(envSchema.parse({ TENANT_CREATION: 'closed' }))).toBe('closed');
  });
});

describe('tenant routing mode', () => {
  it('defaults to single-tenant mode when APP_BASE_DOMAIN is absent or empty', () => {
    expect(envSchema.parse({}).APP_BASE_DOMAIN).toBeUndefined();
    expect(envSchema.parse({ APP_BASE_DOMAIN: '' }).APP_BASE_DOMAIN).toBeUndefined();
    expect(envSchema.parse({ APP_BASE_DOMAIN: 'example.com' }).APP_BASE_DOMAIN).toBe('example.com');
  });

  it('falls back to the app host as base domain when none is configured', () => {
    expect(selectTenantRouting(envSchema.parse({ APP_BASE_URL: 'https://learn.example.com' }))).toEqual({
      baseDomain: 'learn.example.com',
      platformHost: null,
      singleTenantMode: true,
      tenantCreationMode: 'closed',
    });
  });

  it('closes tenant creation in single-tenant mode even when the environment requests open creation', () => {
    expect(selectTenantRouting(envSchema.parse({
      APP_BASE_URL: 'https://learn.example.com',
      TENANT_CREATION: 'open',
    })).tenantCreationMode).toBe('closed');
  });

  it('uses bootstrap creation in production single-tenant mode', () => {
    expect(selectTenantRouting(envSchema.parse(productionEnvironment({
      APP_ENV: 'self-host',
      APP_BASE_URL: 'https://learn.example.com',
      TENANT_CREATION: 'open',
      AUTH_TRUSTED_PROXY_HEADER: 'x-forwarded-for',
    }))).tenantCreationMode).toBe('bootstrap');
  });

  it('keeps subdomain routing when a base domain is configured', () => {
    expect(selectTenantRouting(envSchema.parse({
      APP_BASE_DOMAIN: 'together.example',
      APP_BASE_URL: 'https://together.example',
    }))).toEqual({
      baseDomain: 'together.example',
      platformHost: 'start.together.example',
      singleTenantMode: false,
      tenantCreationMode: 'open',
    });
  });

  it('trusts no sibling subdomains or HTTP custom domains in single-tenant mode', () => {
    expect(selectTrustedAuthOrigins({
      appBaseUrl: 'https://learn.example.com',
      baseDomain: 'learn.example.com',
      port: 48730,
      singleTenantMode: true,
      customDomains: ['courses.example'],
    })).toEqual([
      'https://learn.example.com',
      'https://courses.example',
    ]);
  });

  it('allows HTTP on loopback platform subdomains while keeping deployed hosts HTTPS-only', () => {
    const routing = { port: 48730, singleTenantMode: false, customDomains: [] };
    expect(selectTrustedAuthOrigins({
      ...routing, appBaseUrl: 'http://acme.platform.localhost:48730', baseDomain: 'platform.localhost',
    })).toContain('http://*.platform.localhost:48730');
    expect(selectTrustedAuthOrigins({
      ...routing, appBaseUrl: 'https://app.example.test', baseDomain: 'example.test',
    }).every((origin) => origin.startsWith('https://'))).toBe(true);
  });

  it('trusts tenant subdomains when subdomain routing is configured', () => {
    expect(selectTrustedAuthOrigins({
      appBaseUrl: 'https://example.com',
      baseDomain: 'example.com',
      port: 48730,
      singleTenantMode: false,
      customDomains: [],
    })).toContain('https://*.example.com');
  });

  it('reports multiple tenants only once per composition boot', () => {
    const write = vi.fn();
    const report = createMultipleTenantsReporter(write);

    report();
    report();

    expect(write).toHaveBeenCalledTimes(1);
  });

  it('reuses a host check within the cache window and re-runs it after expiry', async () => {
    const check = vi.fn(async () => true);
    let clock = 1_000;
    const memoized = memoizeHostCheck(check, { ttlMs: 100, now: () => clock });

    expect(await memoized('course.acme.example')).toBe(true);
    expect(await memoized('course.acme.example')).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);

    expect(await memoized('inna.acme.example')).toBe(true);
    expect(check).toHaveBeenCalledTimes(2);

    clock += 100;
    expect(await memoized('course.acme.example')).toBe(true);
    expect(check).toHaveBeenCalledTimes(3);
  });

  it('keeps no negative answer, so a host verified a moment later passes at once', async () => {
    let verified = false;
    const check = vi.fn(async () => verified);
    const memoized = memoizeHostCheck(check, { ttlMs: 100, now: () => 1_000 });

    expect(await memoized('course.acme.example')).toBe(false);
    verified = true;
    expect(await memoized('course.acme.example')).toBe(true);
    verified = false;
    expect(await memoized('course.acme.example')).toBe(true);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('serves a verified custom host from memory for five seconds by default', async () => {
    let at = 10_000;
    const row = tenantDomainFixture({ id: 'domain-1', tenantId: 'tenant-1', domain: 'course.acme.example', verified: true });
    const findByDomain = vi.fn(async () => row);
    const isVerifiedCustomHost = verifiedCustomHostCheck({ findByDomain }, { now: () => at });

    expect(await isVerifiedCustomHost('course.acme.example')).toBe(true);
    at += 4_999;
    expect(await isVerifiedCustomHost('course.acme.example')).toBe(true);
    expect(findByDomain).toHaveBeenCalledTimes(1);
    at += 1;
    expect(await isVerifiedCustomHost('course.acme.example')).toBe(true);
    expect(findByDomain).toHaveBeenCalledTimes(2);
  });
});

describe('deployed auth origin policy', () => {
  it('rejects an HTTP base URL outside localhost', () => {
    const parsed = envSchema.safeParse({ APP_BASE_URL: 'http://together.example' });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.flatten().fieldErrors.APP_BASE_URL).toContain(
        'APP_BASE_URL must use https outside local development',
      );
    }
  });

  it('accepts local HTTP and deployed HTTPS base URLs', () => {
    expect(envSchema.safeParse({ APP_BASE_URL: 'http://localhost:48730' }).success).toBe(true);
    expect(envSchema.safeParse({ APP_BASE_URL: 'http://tenant.localhost:48730' }).success).toBe(true);
    expect(envSchema.safeParse({ APP_BASE_URL: 'http://127.0.0.1:48730' }).success).toBe(true);
    expect(envSchema.safeParse({ APP_BASE_URL: 'http://[::1]:48730' }).success).toBe(true);
    expect(envSchema.safeParse({ APP_BASE_URL: 'https://together.example' }).success).toBe(true);
  });

  it('allows HTTP tenant and custom-domain origins only on localhost', () => {
    const localOrigins = selectTrustedAuthOrigins({
      appBaseUrl: 'http://localhost:48730',
      baseDomain: 'localhost',
      port: 48730,
      singleTenantMode: false,
      customDomains: ['courses.example'],
    });
    const deployedOrigins = selectTrustedAuthOrigins({
      appBaseUrl: 'https://together.example',
      baseDomain: 'together.example',
      port: 48730,
      singleTenantMode: false,
      customDomains: ['courses.example'],
    });

    expect(localOrigins).toContain('http://*.localhost');
    expect(localOrigins).toContain('https://*.localhost');
    expect(localOrigins).toContain('https://courses.example');
    expect(localOrigins).toContain('http://courses.example:48730');
    expect(deployedOrigins).toContain('https://courses.example');
    expect(deployedOrigins.some((origin) => origin.startsWith('http://'))).toBe(false);
  });
});

describe('platform deployment auth origins', () => {
  it('ignores the platform deployment URLs in production', () => {
    expect(selectDeploymentAuthOrigins(envSchema.parse(productionEnvironment({
      AUTH_TRUSTED_PROXY_HEADER: 'x-vercel-forwarded-for',
      VERCEL_URL: 'together-app-9f3a1c.vercel.app',
      VERCEL_BRANCH_URL: 'together-app-git-production.vercel.app',
    })))).toEqual([]);
  });

  it('trusts the deployment and branch URLs outside production', () => {
    expect(selectDeploymentAuthOrigins(envSchema.parse({
      NODE_ENV: 'production',
      APP_ENV: 'preview',
      APP_BASE_URL: 'https://staging.example',
      VERCEL_URL: 'together-app-9f3a1c.vercel.app',
      VERCEL_BRANCH_URL: 'together-app-git-feature.vercel.app',
    }))).toEqual([
      'https://together-app-9f3a1c.vercel.app',
      'https://together-app-git-feature.vercel.app',
    ]);
  });

  it('trusts a branch URL that repeats the deployment URL only once', () => {
    expect(selectDeploymentAuthOrigins(envSchema.parse({
      APP_ENV: 'preview',
      VERCEL_URL: 'together-app-git-feature.vercel.app',
      VERCEL_BRANCH_URL: 'together-app-git-feature.vercel.app',
    }))).toEqual(['https://together-app-git-feature.vercel.app']);
  });

  it('changes nothing when the platform sets no deployment URLs', () => {
    expect(selectDeploymentAuthOrigins(envSchema.parse({ APP_ENV: 'preview' }))).toEqual([]);
    expect(selectDeploymentAuthOrigins(envSchema.parse({
      APP_ENV: 'preview',
      VERCEL_URL: '',
      VERCEL_BRANCH_URL: '',
    }))).toEqual([]);
    expect(selectDeploymentAuthOrigins(envSchema.parse({}))).toEqual([]);
  });
});

describe('auth client address policy', () => {
  it('is disabled by default and uses only the explicitly configured header', () => {
    expect(selectAuthTrustedProxyHeader(envSchema.parse({}))).toBeNull();
    expect(selectAuthTrustedProxyHeader(envSchema.parse({
      AUTH_TRUSTED_PROXY_HEADER: 'direct',
    }))).toBeNull();
    expect(selectAuthTrustedProxyHeader(envSchema.parse({
      AUTH_TRUSTED_PROXY_HEADER: 'x-edge-client-ip',
    }))).toBe('x-edge-client-ip');
  });

  it('rejects malformed configured header names', () => {
    expect(envSchema.safeParse({
      AUTH_TRUSTED_PROXY_HEADER: 'x-edge-client-ip, x-forwarded-for',
    }).success).toBe(false);
  });

  it('requires an explicit direct or protected proxy mode in production', () => {
    const parsed = envSchema.safeParse({
      NODE_ENV: 'production',
      BETTER_AUTH_SECRET: 'production-secret-with-at-least-16-chars',
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.flatten().fieldErrors.AUTH_TRUSTED_PROXY_HEADER).toContain(
        'AUTH_TRUSTED_PROXY_HEADER must be set to direct or a protected header in production',
      );
    }

    const direct = envSchema.safeParse({
      NODE_ENV: 'production',
      AUTH_TRUSTED_PROXY_HEADER: 'direct',
      BETTER_AUTH_SECRET: 'production-secret-with-at-least-16-chars',
    });
    expect(direct.success).toBe(false);
    if (!direct.success) {
      expect(direct.error.flatten().fieldErrors.AUTH_TRUSTED_PROXY_HEADER).toBeUndefined();
    }
  });
});

describe('private storage endpoint policy', () => {
  it('requires an explicit opt-in', () => {
    expect(envSchema.parse({}).STORAGE_ALLOW_PRIVATE_ENDPOINTS).toBe(false);
    expect(envSchema.parse({ STORAGE_ALLOW_PRIVATE_ENDPOINTS: 'true' }).STORAGE_ALLOW_PRIVATE_ENDPOINTS).toBe(true);
    expect(envSchema.safeParse({ STORAGE_ALLOW_PRIVATE_ENDPOINTS: 'yes' }).success).toBe(false);
  });
});

describe('playback token lifetime', () => {
  it('defaults to six hours and enforces the supported range', () => {
    expect(envSchema.parse({}).PLAYBACK_TOKEN_TTL_SECONDS).toBe(21_600);
    expect(envSchema.parse({ PLAYBACK_TOKEN_TTL_SECONDS: '300' }).PLAYBACK_TOKEN_TTL_SECONDS).toBe(300);
    expect(envSchema.parse({ PLAYBACK_TOKEN_TTL_SECONDS: '86400' }).PLAYBACK_TOKEN_TTL_SECONDS).toBe(86_400);
    expect(envSchema.safeParse({ PLAYBACK_TOKEN_TTL_SECONDS: '299' }).success).toBe(false);
    expect(envSchema.safeParse({ PLAYBACK_TOKEN_TTL_SECONDS: '86401' }).success).toBe(false);
  });
});

describe('database driver policy', () => {
  it('rejects neon-http while runtime adapters require interactive transactions', () => {
    const parsed = envSchema.safeParse({ DB_DRIVER: 'neon-http' });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.flatten().fieldErrors.DB_DRIVER).toContain(
        'DB_DRIVER must be node-postgres because runtime adapters require interactive transactions',
      );
    }
  });
});

describe('local SMTP policy', () => {
  it('treats empty optional settings as unset', () => {
    const parsed = envSchema.safeParse({
      APP_COMMIT_SHA: '',
      EMAIL_FROM: '',
      SMTP_USER: '',
      SMTP_PASSWORD: '',
      SNS_TEST_CERT_PEM_BASE64: '',
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.APP_COMMIT_SHA).toBeUndefined();
      expect(parsed.data.EMAIL_FROM).toBeUndefined();
      expect(parsed.data.SMTP_USER).toBeUndefined();
      expect(parsed.data.SMTP_PASSWORD).toBeUndefined();
      expect(parsed.data.SNS_TEST_CERT_PEM_BASE64).toBeUndefined();
    }
  });

  it('accepts Mailpit without SMTP credentials when a sender is configured', () => {
    const parsed = envSchema.safeParse({
      EMAIL_PROVIDER: 'smtp',
      EMAIL_FROM: 'Together <dev@together.local>',
      SMTP_HOST: 'localhost',
      SMTP_PORT: '47925',
    });

    expect(parsed.success).toBe(true);
  });

  it('rejects incomplete SMTP credential pairs', () => {
    const parsed = envSchema.safeParse({
      SMTP_USER: 'user',
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.flatten().fieldErrors.SMTP_PASSWORD).toContain(
        'SMTP_USER and SMTP_PASSWORD must be set together',
      );
    }
  });
});

describe('custom-domain provisioner configuration', () => {
  const platformSystemEnvironment = {
    VERCEL: '1',
    VERCEL_ENV: 'production',
    VERCEL_TARGET_ENV: 'production',
    VERCEL_REGION: 'fra1',
    VERCEL_URL: 'together-app-9f3a1c.vercel.app',
    VERCEL_BRANCH_URL: 'together-app-git-staging.vercel.app',
    VERCEL_PROJECT_PRODUCTION_URL: 'together.example',
    VERCEL_DEPLOYMENT_ID: 'dpl_9f3a1c',
    VERCEL_PROJECT_ID: 'prj_injected_by_the_platform',
    VERCEL_TEAM_ID: 'team_injected_by_the_platform',
    VERCEL_GIT_COMMIT_SHA: '9f3a1c0d2e4b6a8c',
    VERCEL_GIT_COMMIT_REF: 'staging',
    VERCEL_GIT_PROVIDER: 'github',
  };

  it('boots and stays manual on a deployment whose platform injects VERCEL_ variables', () => {
    const parsed = envSchema.safeParse(platformSystemEnvironment);

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(selectDomainProvisioner(parsed.data).provider).toBe('manual');
    }
  });

  it('rejects incomplete provisioner credential pairs', () => {
    const parsed = envSchema.safeParse({
      ...platformSystemEnvironment,
      DOMAIN_PROVISIONER_PROJECT_ID: 'prj_ours',
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.flatten().fieldErrors.DOMAIN_PROVISIONER_TOKEN).toContain(
        'DOMAIN_PROVISIONER_TOKEN and DOMAIN_PROVISIONER_PROJECT_ID must be set together',
      );
    }
  });

  it('hands provisioning to the provider once both of our keys are set', () => {
    const parsed = envSchema.safeParse({
      ...platformSystemEnvironment,
      DOMAIN_PROVISIONER_TOKEN: 'ours',
      DOMAIN_PROVISIONER_PROJECT_ID: 'prj_ours',
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(selectDomainProvisioner(parsed.data).provider).toBe('vercel');
    }
  });

  it('accepts only an IPv4 provisioner record for apex domains', () => {
    expect(envSchema.safeParse({ DOMAIN_PROVISIONER_APEX_A_RECORD: '192.0.2.1' }).success)
      .toBe(true);
    expect(envSchema.safeParse({ DOMAIN_PROVISIONER_APEX_A_RECORD: 'cname.example.org' }).success)
      .toBe(false);
  });
});

describe('opt-in DNS provisioning', () => {
  const key = 'synthetic-dns-key-'.repeat(2);
  const dns = { DOMAIN_PROVISIONER: 'dns', DOMAIN_CHECK_SECRET: key, APP_CUSTOM_DOMAIN_TARGET: 'EDGE.EXAMPLE.ORG.' };

  it('selects DNS with an explicit target and dedicated key, with no apex record required', () => {
    const env = envSchema.parse(dns);
    expect(selectDomainProvisioner(env).provider).toBe('dns');
    expect(env.DOMAIN_PROVISIONER_APEX_A_RECORD).toBeUndefined();
  });

  it.each(['manual', 'vercel', 'DNS', ' dns'])('does not accept an explicit selector of %s', (value) => {
    expect(envSchema.safeParse({ DOMAIN_PROVISIONER: value }).success).toBe(false);
  });

  it.each(['DOMAIN_PROVISIONER_TOKEN', 'DOMAIN_PROVISIONER_PROJECT_ID', 'DOMAIN_PROVISIONER_TEAM_ID', 'DOMAIN_PROVISIONER_GIT_BRANCH'])('rejects DNS mode with %s set', (keyName) => {
    expect(envSchema.safeParse({ ...dns, [keyName]: 'synthetic-setting' }).success).toBe(false);
  });

  it.each([undefined, '', 'https://edge.example.org', 'edge.example.org:80', 'edge.example.org/path', '192.0.2.1', 'edge.home.arpa'])('rejects an absent or non-host target %s', (target) => {
    expect(envSchema.safeParse({ ...dns, APP_CUSTOM_DOMAIN_TARGET: target }).success).toBe(false);
  });

  it.each([undefined, '', ' '.repeat(32), 'a'.repeat(31), 'é'.repeat(15)])('rejects an absent or short signer key', (value) => {
    expect(envSchema.safeParse({ ...dns, DOMAIN_CHECK_SECRET: value }).success).toBe(false);
  });

  it('measures secret length in UTF-8 bytes and rejects sharing it with unrelated credentials', () => {
    expect(envSchema.safeParse({ ...dns, DOMAIN_CHECK_SECRET: 'é'.repeat(16) }).success).toBe(true);
    for (const other of ['CRON_SECRET', 'OPERATOR_SECRET', 'SECRET_FINGERPRINT_READ_SECRET']) {
      expect(envSchema.safeParse({ ...dns, [other]: key }).success).toBe(false);
    }
  });

  it.each([true, false])('requires a distinct marketing tick key: equality %s', (same) => {
    const result = envSchema.safeParse({ ...dns, MARKETING_TICK_SECRET: same ? key : 'synthetic-marketing-key'.repeat(2) });
    expect(result.success).toBe(!same);
    if (!result.success) {
      expect(result.error.issues).toContainEqual(expect.objectContaining({
        path: ['DOMAIN_CHECK_SECRET'], message: 'DOMAIN_CHECK_SECRET and MARKETING_TICK_SECRET must be different',
      }));
      expect(result.error.message).not.toContain(key);
    }
  });

  it.each(['192.0.2.1', '198.51.100.1', '203.0.113.1', '192.0.0.1', '192.88.99.1', '2001:db8::1', 'edge.example.org'])('rejects a nonpublic or non-IPv4 apex address %s in DNS mode', (address) => {
    expect(envSchema.safeParse({ ...dns, DOMAIN_PROVISIONER_APEX_A_RECORD: address }).success).toBe(false);
  });

  it('keeps auto-detection for Vercel even when a DNS key is set and the selector is blank', () => {
    const env = envSchema.parse({ ...dns, DOMAIN_PROVISIONER: '', DOMAIN_PROVISIONER_TOKEN: 'synthetic-credential',
      DOMAIN_PROVISIONER_PROJECT_ID: 'synthetic-project' });
    expect(selectDomainProvisioner(env).provider).toBe('vercel');
  });
});

describe('development sink policy', () => {
  it.each([
    { NODE_ENV: 'production' as const, APP_ENV: 'development' as const },
    { NODE_ENV: 'development' as const, APP_ENV: 'production' as const },
  ])('omits the purge adapter in production', (env) => {
    const create = vi.fn();

    expect(selectDevSinkPurge(env, create)).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('platform data reset policy', () => {
  const adapters = () => ({
    dataReset: { run: async () => ({ wiped: [] }) },
    audit: { record: async () => undefined },
  });

  it.each([
    ['production', { NODE_ENV: 'production', APP_ENV: 'production' }],
    ['self-host', { NODE_ENV: 'production', APP_ENV: 'self-host' }],
    ['unnamed production', { NODE_ENV: 'production', APP_ENV: undefined }],
    ['local development', { NODE_ENV: 'development', APP_ENV: 'development' }],
  ] as const)('composes nothing on %s', (_name, environment) => {
    const create = vi.fn(adapters);

    expect(selectPlatformReset(
      { ...environment, PLATFORM_OWNER_EMAILS: 'owner@example.test', PRODUCTION_DATABASE_FINGERPRINT: undefined, DEPLOYMENT_EXPOSURE: 'private' },
      create,
    )).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });

  it.each(['staging', 'preview'] as const)('composes the reset surface on %s', (appEnv) => {
    const composed = selectPlatformReset(
      {
        NODE_ENV: 'production',
        APP_ENV: appEnv,
        PLATFORM_OWNER_EMAILS: 'Owner@Example.test',
        PRODUCTION_DATABASE_FINGERPRINT: 'deadbeef1234',
        DEPLOYMENT_EXPOSURE: 'private',
      },
      adapters,
    );

    expect(composed).toMatchObject({
      environment: appEnv,
      ownerEmails: ['owner@example.test'],
      productionDatabaseFingerprint: 'deadbeef1234',
    });
  });

  it('composes an empty owner allowlist when none is configured', () => {
    expect(selectPlatformReset(
      { NODE_ENV: 'production', APP_ENV: 'staging', PLATFORM_OWNER_EMAILS: undefined, PRODUCTION_DATABASE_FINGERPRINT: undefined, DEPLOYMENT_EXPOSURE: 'private' },
      adapters,
    )).toMatchObject({ ownerEmails: [], productionDatabaseFingerprint: null });
  });

  it('composes nothing on a publicly reachable deployment, where the demo fixtures would publish the shared password', () => {
    const create = vi.fn(adapters);

    expect(selectPlatformReset(
      { NODE_ENV: 'production', APP_ENV: 'staging', PLATFORM_OWNER_EMAILS: 'owner@example.test', PRODUCTION_DATABASE_FINGERPRINT: undefined, DEPLOYMENT_EXPOSURE: 'public' },
      create,
    )).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('smoke tenant reseed composition', () => {
  const adapters = () => ({
    reseed: { run: async () => ({ tenantId: 'tenant-acme', wiped: [] }) },
    platformAudit: { record: async () => undefined },
    ids: { nextId: () => 'id-1' },
    clock: { nowIso: () => '2026-09-05T12:00:00.000Z' },
  });

  const database = {
    DATABASE_URL: 'postgres://together:together@db.internal:5432/together',
    PRODUCTION_DATABASE_FINGERPRINT: undefined,
    DEPLOYMENT_EXPOSURE: 'private' as const,
  };

  it('seeds each smoke account from its own secret on production', () => {
    const create = vi.fn(adapters);

    const composed = selectSmokeTenantReseed(
      {
        ...database,
        NODE_ENV: 'production',
        APP_ENV: 'production',
        SMOKE_MEMBER_PASSWORD: 'production-only-member-password',
        SMOKE_CREATOR_PASSWORD: 'production-only-creator-password',
      },
      create,
      { warn: vi.fn() },
    );

    expect(create).toHaveBeenCalledWith({
      member: 'production-only-member-password',
      creator: 'production-only-creator-password',
    });
    expect(composed).toMatchObject({ environment: 'production' });
  });

  it.each([
    ['no member password', undefined, 'production-only-creator-password'],
    ['no creator password', 'production-only-member-password', undefined],
    ['the shared demo password', 'demo-password-15', 'demo-password-15'],
  ])('composes nothing on production with %s', (_name, member, creator) => {
    const create = vi.fn(adapters);

    expect(selectSmokeTenantReseed(
      {
        ...database,
        NODE_ENV: 'production',
        APP_ENV: 'production',
        SMOKE_MEMBER_PASSWORD: member,
        SMOKE_CREATOR_PASSWORD: creator,
      },
      create,
      { warn: vi.fn() },
    )).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });

  it('falls back to the demo password off production', () => {
    const create = vi.fn(adapters);

    selectSmokeTenantReseed(
      {
        ...database,
        NODE_ENV: 'development',
        APP_ENV: 'development',
        SMOKE_MEMBER_PASSWORD: undefined,
        SMOKE_CREATOR_PASSWORD: undefined,
      },
      create,
      { warn: vi.fn() },
    );

    expect(create).toHaveBeenCalledWith({ member: 'demo-password-15', creator: 'demo-password-15' });
  });

  it.each([
    ['no member password', undefined, 'staging-creator-password'],
    ['no creator password', 'staging-member-password', undefined],
    ['the shared demo password', 'staging-member-password', 'demo-password-15'],
  ])('composes nothing on a publicly reachable staging deployment with %s', (_name, member, creator) => {
    const create = vi.fn(adapters);
    const warn = vi.fn();

    expect(selectSmokeTenantReseed(
      {
        ...database,
        DEPLOYMENT_EXPOSURE: 'public',
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        SMOKE_MEMBER_PASSWORD: member,
        SMOKE_CREATOR_PASSWORD: creator,
      },
      create,
      { warn },
    )).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
  });

  it('seeds configured passwords on a publicly reachable staging deployment', () => {
    const create = vi.fn(adapters);

    expect(selectSmokeTenantReseed(
      {
        ...database,
        DEPLOYMENT_EXPOSURE: 'public',
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        SMOKE_MEMBER_PASSWORD: 'staging-member-password',
        SMOKE_CREATOR_PASSWORD: 'staging-creator-password',
      },
      create,
      { warn: vi.fn() },
    )).toMatchObject({ environment: 'staging' });
    expect(create).toHaveBeenCalledWith({ member: 'staging-member-password', creator: 'staging-creator-password' });
  });

  it('composes nothing when a non-production deployment points at the production database', () => {
    const create = vi.fn(adapters);

    expect(selectSmokeTenantReseed(
      {
        ...database,
        PRODUCTION_DATABASE_FINGERPRINT: databaseHostFingerprint(database.DATABASE_URL) ?? '',
        NODE_ENV: 'development',
        APP_ENV: 'development',
        SMOKE_MEMBER_PASSWORD: undefined,
        SMOKE_CREATOR_PASSWORD: undefined,
      },
      create,
      { warn: vi.fn() },
    )).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('operator secret', () => {
  const secrets = {
    OPERATOR_SECRET: 'operator-secret-at-least-16',
    PROD_OPERATOR_SECRET: 'prod-operator-secret-16',
    STAGING_OPERATOR_SECRET: 'staging-operator-secret-16',
    CRON_SECRET: 'cron-secret-at-least-16',
    EMAIL_DISPATCH_SECRET: 'email-dispatch-secret-16',
  };

  it('prefers the one environment-agnostic name over every deprecated fallback', () => {
    expect(selectOperatorSecret(secrets)).toBe('operator-secret-at-least-16');
  });

  it('accepts the deprecated per-environment names in order', () => {
    expect(selectOperatorSecret({ ...secrets, OPERATOR_SECRET: undefined }))
      .toBe('prod-operator-secret-16');
    expect(selectOperatorSecret({
      ...secrets,
      OPERATOR_SECRET: undefined,
      PROD_OPERATOR_SECRET: undefined,
    })).toBe('staging-operator-secret-16');
  });

  it('falls back to the cron secret when no operator secret is set', () => {
    expect(selectOperatorSecret({
      ...secrets,
      OPERATOR_SECRET: undefined,
      PROD_OPERATOR_SECRET: undefined,
      STAGING_OPERATOR_SECRET: undefined,
    })).toBe('cron-secret-at-least-16');
  });

  it('falls back to the dispatch secret when none is set', () => {
    expect(selectOperatorSecret({
      ...secrets,
      OPERATOR_SECRET: undefined,
      PROD_OPERATOR_SECRET: undefined,
      STAGING_OPERATOR_SECRET: undefined,
      CRON_SECRET: undefined,
    })).toBe('email-dispatch-secret-16');
  });
});

describe('shop management keys switch', () => {
  it('defaults to enabled and accepts only enabled or disabled', () => {
    expect(envSchema.parse({}).SHOP_MANAGEMENT_KEYS).toBe('enabled');
    expect(envSchema.parse({ SHOP_MANAGEMENT_KEYS: 'disabled' }).SHOP_MANAGEMENT_KEYS).toBe('disabled');
    expect(envSchema.safeParse({ SHOP_MANAGEMENT_KEYS: 'off' }).success).toBe(false);
    expect(envSchema.safeParse({ SHOP_MANAGEMENT_KEYS: 'false' }).success).toBe(false);
  });
});

describe('consent evidence purge policy', () => {
  it('requires an explicit operator opt-in', () => {
    expect(envSchema.parse({}).CONSENT_EVIDENCE_PURGE_ENABLED).toBe(false);
    expect(envSchema.parse({
      CONSENT_EVIDENCE_PURGE_ENABLED: 'true',
    }).CONSENT_EVIDENCE_PURGE_ENABLED).toBe(true);
  });
});

describe('transactional M2M rate limits', () => {
  it('uses safe defaults and accepts positive overrides', () => {
    expect(envSchema.parse({})).toMatchObject({
      M2M_TRANSACTIONAL_EMAIL_RATE_PER_MINUTE: 60,
      M2M_TRANSACTIONAL_EMAIL_RATE_PER_DAY: 5000,
    });
    expect(envSchema.parse({
      M2M_TRANSACTIONAL_EMAIL_RATE_PER_MINUTE: '10',
      M2M_TRANSACTIONAL_EMAIL_RATE_PER_DAY: '100',
    })).toMatchObject({
      M2M_TRANSACTIONAL_EMAIL_RATE_PER_MINUTE: 10,
      M2M_TRANSACTIONAL_EMAIL_RATE_PER_DAY: 100,
    });
  });
});

describe('visual clock policy', () => {
  it('accepts an explicit timestamp outside production', () => {
    const parsed = envSchema.safeParse({
      TOGETHER_VISUAL_CLOCK: '2026-07-01T12:00:00.000Z',
    });

    expect(parsed.success).toBe(true);
  });

  it('rejects the override in production', () => {
    const parsed = envSchema.safeParse({
      NODE_ENV: 'production',
      TOGETHER_VISUAL_CLOCK: '2026-07-01T12:00:00.000Z',
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.flatten().fieldErrors.TOGETHER_VISUAL_CLOCK).toContain(
        'TOGETHER_VISUAL_CLOCK cannot be enabled in production',
      );
    }
  });
});

describe('built-in storefront switch', () => {
  it('stays disabled unless set and may be enabled behind a proxy that forwards /', () => {
    expect(envSchema.parse({}).BUILTIN_STOREFRONT).toBe('disabled');
    expect(envSchema.parse({ BUILTIN_STOREFRONT: 'enabled' }).BUILTIN_STOREFRONT).toBe('enabled');
  });

  it('refuses the switch on the static edge', () => {
    const parsed = envSchema.safeParse({ BUILTIN_STOREFRONT: 'enabled', VERCEL_URL: 'preview.example.com' });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.flatten().fieldErrors.BUILTIN_STOREFRONT).toEqual(['BUILTIN_STOREFRONT cannot be enabled on the static edge until it routes / to the server']);
    }
    expect(envSchema.safeParse({ BUILTIN_STOREFRONT: 'disabled', VERCEL_URL: 'preview.example.com' }).success).toBe(true);
  });
});

describe('inline payment form flag', () => {
  it('stays off by default', () => {
    expect(envSchema.parse({}).STRIPE_ELEMENTS_ENABLED).toBe(false);
    expect(envSchema.parse(productionEnvironment()).STRIPE_ELEMENTS_ENABLED).toBe(false);
  });

  it.each([
    {},
    { NODE_ENV: 'development', APP_ENV: 'development' },
    { NODE_ENV: 'test', APP_ENV: '' },
  ])('accepts the flag in local development and automated tests: %j', (environment) => {
    expect(envSchema.parse({ ...environment, STRIPE_ELEMENTS_ENABLED: 'true' }).STRIPE_ELEMENTS_ENABLED).toBe(true);
  });

  it.each([
    { APP_ENV: 'staging' },
    { APP_ENV: 'preview' },
    productionEnvironment(),
    { APP_ENV: 'unknown' },
    productionEnvironment({ APP_ENV: '' }),
    productionEnvironment({ APP_ENV: undefined }),
    { NODE_ENV: 'test', APP_ENV: 'staging' },
  ])('refuses the flag outside local development: %j', (environment) => {
    const parsed = envSchema.safeParse({ ...environment, STRIPE_ELEMENTS_ENABLED: 'true' });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.flatten().fieldErrors.STRIPE_ELEMENTS_ENABLED).toEqual([
        'STRIPE_ELEMENTS_ENABLED can only be enabled in local development '
        + '(NODE_ENV must not be production and APP_ENV must be unset or development)',
      ]);
    }
  });
});

describe('marketing retention windows', () => {
  const keys = [
    'MARKETING_RETENTION_ENGAGEMENT_EVENTS_DAYS',
    'MARKETING_RETENTION_RAW_SNS_INBOX_DAYS',
    'MARKETING_RETENTION_RENDERED_BODIES_DAYS',
    'MARKETING_RETENTION_PENDING_CONSENTS_DAYS',
    'MARKETING_RETENTION_SCHEDULER_RUNS_DAYS',
    'MARKETING_RETENTION_SCHEDULER_IDLE_RUNS_DAYS',
  ] as const;

  it('keeps engagement purging disabled unless the operator sets a retention window', () => {
    expect(envSchema.parse({}).MARKETING_RETENTION_ENGAGEMENT_EVENTS_DAYS).toBeUndefined();
    expect(envSchema.parse({ MARKETING_RETENTION_ENGAGEMENT_EVENTS_DAYS: '3650' })
      .MARKETING_RETENTION_ENGAGEMENT_EVENTS_DAYS).toBe(3650);
  });

  it('uses the bounded defaults', () => {
    expect(envSchema.parse({})).toMatchObject({
      MARKETING_RETENTION_RAW_SNS_INBOX_DAYS: 7,
      MARKETING_RETENTION_RENDERED_BODIES_DAYS: 14,
      MARKETING_RETENTION_PENDING_CONSENTS_DAYS: 30,
      MARKETING_RETENTION_SCHEDULER_RUNS_DAYS: 14,
      MARKETING_RETENTION_SCHEDULER_IDLE_RUNS_DAYS: 2,
    });
  });

  it.each(keys)('accepts a positive integer override for %s', (key) => {
    expect(envSchema.parse({ [key]: '9' })[key]).toBe(9);
    for (const value of ['0', '-1', '1.5', '', 'invalid', 'Infinity']) {
      expect(envSchema.safeParse({ [key]: value }).success).toBe(false);
    }
  });
});

describe('import record limits', () => {
  it('defaults to 10,000 daily members, 20,000 other daily records and 50,000 hourly validations', () => {
    expect(envSchema.parse({})).toMatchObject({
      IMPORT_DAILY_MEMBER_RECORD_LIMIT: 10_000,
      IMPORT_DAILY_RECORD_LIMIT: 20_000,
      IMPORT_HOURLY_VALIDATION_RECORD_LIMIT: 50_000,
    });
  });

  it.each(['IMPORT_DAILY_MEMBER_RECORD_LIMIT', 'IMPORT_DAILY_RECORD_LIMIT', 'IMPORT_HOURLY_VALIDATION_RECORD_LIMIT'] as const)(
    'accepts positive integer overrides for %s and rejects invalid values',
    (key) => {
      expect(envSchema.parse({ [key]: '1' })[key]).toBe(1);
      expect(envSchema.parse({ [key]: '12345' })[key]).toBe(12_345);
      for (const value of ['0', '-1', '1.5', '', 'invalid', 'Infinity']) {
        expect(envSchema.safeParse({ [key]: value }).success).toBe(false);
      }
    },
  );
});

describe('purchase fixture Stripe key selection', () => {
  it('enables test fixtures with only the restricted test key', () => {
    expect(selectSmokeTenantTestPaymentsKey({ SMOKE_PURCHASE_STRIPE_TEST_KEY: ' rk_test_fixture ' }, { warn: vi.fn() })).toBe('rk_test_fixture');
  });
  it.each([undefined, ''])('leaves normal seeding unchanged without a key: %s', (value) => {
    expect(selectSmokeTenantTestPaymentsKey({ SMOKE_PURCHASE_STRIPE_TEST_KEY: value }, { warn: vi.fn() })).toBeUndefined();
  });
  it.each(['sk_test_fixture', 'rk_live_fixture'])('refuses %s without logging its value', (value) => {
    const warn = vi.fn();
    expect(selectSmokeTenantTestPaymentsKey({ SMOKE_PURCHASE_STRIPE_TEST_KEY: value }, { warn })).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(value);
  });
});
