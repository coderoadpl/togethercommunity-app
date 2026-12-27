import { z } from 'zod';

import { loadOidcSigningKeys, type OidcSigning } from '#adapters/auth/oauth2-signing.js';
import { publicDomainIpv4 } from '#adapters/domains/dns-public-address.js';
import {
  canonicalPublicDnsHost,
  DEPLOYMENT_EXPOSURES,
  isProductionEnvironment,
  pushDeviceBundleIdSchema,
  shopManagementKeysSwitchSchema,
  signInClientHostsSchema,
} from '#core/domain/index.js';
import { DOMAIN_ROUTING_MIN_SECRET_BYTES } from '#core/domain/domain-routing-challenge.js';
import { isLocalHostname } from '#core/domain/network.js';
import { signInClientIdSchema } from '#core/domain/sign-in-client.js';
import { MARKETING_RETENTION_DAYS } from '#core/server/index.js';

const optionalNonEmptyString = z.preprocess(
  (value) => value === '' ? undefined : value,
  z.string().min(1).optional(),
);

const oidcSwitch = z.enum(['disabled', 'enabled']).default('disabled');
const oidcSelfApprovalClientIds = z.string().default('').transform((value) =>
  value.trim() === '' ? [] : value.split(',').map((id) => id.trim()),
).pipe(z.array(signInClientIdSchema)).transform((ids) => new Set(ids));

const optionalHeaderName = z.preprocess(
  (value) => value === '' ? undefined : value,
  z.string().regex(/^[a-z0-9-]+$/).optional(),
);

const optionalIpv4Address = z.preprocess(
  (value) => value === '' ? undefined : value,
  z.string().ip({ version: 'v4' }).optional(),
);

const optionalDnsProvisioner = z.preprocess(
  (value) => value === '' ? undefined : value,
  z.literal('dns').optional(),
);

const optionalDomainCheckSecret = optionalNonEmptyString.refine(
  (value) => value === undefined || (value.trim() !== '' && Buffer.byteLength(value, 'utf8') >= DOMAIN_ROUTING_MIN_SECRET_BYTES),
  'DOMAIN_CHECK_SECRET must be at least 32 UTF-8 bytes',
);

const VERCEL_PROVISIONING_SETTINGS = [
  'DOMAIN_PROVISIONER_TOKEN', 'DOMAIN_PROVISIONER_PROJECT_ID', 'DOMAIN_PROVISIONER_TEAM_ID', 'DOMAIN_PROVISIONER_GIT_BRANCH',
] as const;

const APNS_CREDENTIAL_SETTINGS = ['APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_KEY_P8'] as const;

export const DEV_EMAIL_DISPATCH_SECRET = 'dev-email-dispatch-secret';

const optionalCount = z.preprocess(
  (value) => value === '' ? undefined : value,
  z.coerce.number().int().min(0).optional(),
);

const LOCAL_DEVELOPMENT_APP_ENVS: readonly string[] = ['', 'development'];

export const isLocalDevelopmentEnvironment = (
  env: { NODE_ENV?: string | undefined; APP_ENV?: string | undefined },
): boolean =>
  env.NODE_ENV !== 'production' && LOCAL_DEVELOPMENT_APP_ENVS.includes(env.APP_ENV ?? '');

const localDevelopmentOnly = (key: string): string =>
  `${key} can only be enabled in local development `
  + '(NODE_ENV must not be production and APP_ENV must be unset or development)';

/** Parse, don't cast: the process refuses to boot on invalid configuration. */
export const envSchema = z
  .object({
    PLATFORM_EGRESS_IP: optionalNonEmptyString.pipe(z.string().ip().optional()),
    PLATFORM_EGRESS_ECHO_URL: optionalNonEmptyString.pipe(z.string().url().regex(/^https:\/\//u).optional()),
    TELEMETRY_FREE_PLAN_HIDES_STATS: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
    NODE_ENV: z.string().optional(),
    NODE_BACKGROUND_TICKERS_ENABLED: z.enum(['true', 'false']).default('true'),
    APP_ENV: z.string().optional(),
    PORT: z.coerce.number().int().positive().default(48730),
    INTERNAL_PORT: z.coerce.number().int().positive().optional(),
    DATABASE_URL: z
      .string()
      .default('postgres://together:together@localhost:48912/together'),
    DB_DRIVER: z
      .literal('node-postgres', {
        errorMap: () => ({
          message:
            'DB_DRIVER must be node-postgres because runtime adapters require interactive transactions',
        }),
      })
      .default('node-postgres'),
    DATABASE_POOL_MAX: z.preprocess(
      (value) => value === '' ? undefined : value,
      z.coerce.number().int().min(1).max(100).optional(),
    ),
    REALTIME_TRANSPORT: z.enum(['pg', 'in-process']).default('pg'),
    /** `LISTEN` is unsupported on transaction-mode poolers, so the bus needs a direct connection. */
    REALTIME_DATABASE_URL: optionalNonEmptyString,
    DATABASE_URL_UNPOOLED: optionalNonEmptyString,
    APP_BASE_DOMAIN: optionalNonEmptyString,
    APP_BASE_URL: z.string().url().default('http://localhost:48730'),
    /** DNS mode needs an explicit target; only other modes can fall back to the platform host. */
    APP_CUSTOM_DOMAIN_TARGET: optionalNonEmptyString,
    DOMAIN_PROVISIONER: optionalDnsProvisioner,
    DOMAIN_CHECK_SECRET: optionalDomainCheckSecret,
    DOMAIN_PROVISIONER_APEX_A_RECORD: optionalIpv4Address,
    APP_COMMIT_SHA: optionalNonEmptyString,
    /**
     * Without the DNS selector, token and project select provider mode; missing both keeps manual mode.
     * DNS mode requires token, project, team and branch unset. Never name these `VERCEL_*`: the platform
     * injects its own variables under that prefix, which would look like half-configured provisioning.
     */
    DOMAIN_PROVISIONER_TOKEN: optionalNonEmptyString,
    DOMAIN_PROVISIONER_PROJECT_ID: optionalNonEmptyString,
    DOMAIN_PROVISIONER_TEAM_ID: optionalNonEmptyString,
    /** Routes tenant domains at a preview branch instead of production (staging: "staging"). */
    DOMAIN_PROVISIONER_GIT_BRANCH: optionalNonEmptyString,
    VERCEL_URL: optionalNonEmptyString,
    VERCEL_BRANCH_URL: optionalNonEmptyString,
    AUTH_TRUSTED_PROXY_HEADER: optionalHeaderName,
    DEPLOYMENT_EXPOSURE: z.enum(DEPLOYMENT_EXPOSURES).default('private'),
    INTERNAL_ROUTES: z.enum(['any-source', 'unproxied-only']).default('any-source'),
    TENANT_CREATION: z.enum(['open', 'closed']).default('open'),
    SHOP_MANAGEMENT_KEYS: shopManagementKeysSwitchSchema.default('enabled'),
    SIGN_IN_CLIENT_HOSTS: signInClientHostsSchema,
    OIDC_PROVIDER: oidcSwitch,
    OIDC_SIGNING_KEYS: optionalNonEmptyString,
    OIDC_HOST_ATTESTATION: oidcSwitch,
    OIDC_SELF_APPROVAL_CLIENT_IDS: oidcSelfApprovalClientIds,
    BUILTIN_STOREFRONT: z.enum(['disabled', 'enabled']).default('disabled'),
    /** Comma-separated e-mail allowlist for the platform-owner surface. */
    PLATFORM_OWNER_EMAILS: optionalNonEmptyString,
    /** Fingerprint of the production database; a match refuses every destructive platform action. */
    PRODUCTION_DATABASE_FINGERPRINT: optionalNonEmptyString,
    BETTER_AUTH_SECRET: z.string().min(16).default('dev-only-secret-do-not-use-in-prod'),
    // 32-byte AES-256-GCM key, base64. Generate: openssl rand -base64 32
    SECRETS_MASTER_KEY: z.string().min(1).default('dG9nZXRoZXItZGV2LXNlY3JldHMtbWFzdGVyLWtleSE='),
    PAYMENT_PROVIDER: z.enum(['stripe', 'fake']).default('fake'),
    FURGONETKA_HTTP: z.enum(['enabled', 'disabled']).default('disabled'),

    KSEF_ENVIRONMENT: z.enum(['test', 'production']).default('test'),
    KSEF_TEST_BASE_URL: z.string().url().default('https://api-test.ksef.mf.gov.pl/v2'),
    KSEF_PRODUCTION_BASE_URL: z.string().url().default('https://api.ksef.mf.gov.pl/v2'),
    SECURE_COOKIES: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    STRIPE_ELEMENTS_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    SIMULATED_PAYMENTS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    AUTH_DEV_EXPOSE_MAGIC_LINKS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    STORAGE_ALLOW_PRIVATE_ENDPOINTS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    PERSONALISATION_MAX_BYTES: z.coerce.number().int().positive().max(1024 * 1024 * 1024).default(20 * 1024 * 1024),
    PLAYBACK_TOKEN_TTL_SECONDS: z.coerce.number().int().min(300).max(86_400).default(21_600),
    TOGETHER_VISUAL_CLOCK: z.string().datetime({ offset: true }).optional(),
    EMAIL_PROVIDER: z.enum(['ses', 'smtp', 'dev']).default('dev'),
    EMAIL_FROM: optionalNonEmptyString,
    SMTP_HOST: z.string().min(1).default('localhost'),
    SMTP_PORT: z.coerce.number().int().positive().default(48925),
    SMTP_SECURE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    SMTP_USER: optionalNonEmptyString,
    SMTP_PASSWORD: optionalNonEmptyString,
    EMAIL_DISPATCH_SECRET: z.string().min(16).default(DEV_EMAIL_DISPATCH_SECRET),
    MARKETING_TICK_SECRET: z.string().min(16).default('dev-marketing-tick-secret'),
    CRON_SECRET: z.string().min(16).optional(),
    OPERATOR_SECRET: z.string().min(16).optional(),
    PROD_OPERATOR_SECRET: z.string().min(16).optional(),
    STAGING_OPERATOR_SECRET: z.string().min(16).optional(),
    SECRET_FINGERPRINT_READ_SECRET: optionalNonEmptyString.pipe(z.string().min(16).optional()),
    SMOKE_MEMBER_PASSWORD: optionalNonEmptyString,
    SMOKE_CREATOR_PASSWORD: optionalNonEmptyString,
    SMOKE_PURCHASE_STRIPE_TEST_KEY: optionalNonEmptyString,
    SNS_TEST_CERT_PEM_BASE64: optionalNonEmptyString,
    EMAIL_DISPATCH_RATE_PER_SECOND: z.coerce.number().positive().default(5),
    MARKETING_WORKER_SECONDS: z.coerce.number().min(1).max(55).default(55),
    MARKETING_SEND_SECONDS: z.coerce.number().min(1).max(50).default(50),
    MARKETING_BATCH_CAP: z.coerce.number().int().min(1).max(10000).default(1000),
    MARKETING_WORKER_INTERVAL_MS: z.coerce.number().int().min(1000).default(60000),
    MARKETING_SES_SEND_TIMEOUT_MS: z.coerce.number().int().min(3000).max(30000).default(10000),
    MARKETING_UNCERTAIN_EXPIRY_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
    MARKETING_UNCERTAIN_RETRY_QUARANTINE_MINUTES: z.coerce.number().int().min(15).max(1440).default(30),
    MARKETING_OUTBOX_MAX_TRANSIENT_FAILURES: z.coerce.number().int().min(1).max(20).default(8),
    MARKETING_RETENTION_ENGAGEMENT_EVENTS_DAYS: z.coerce.number().int().positive().optional(),
    MARKETING_RETENTION_RAW_SNS_INBOX_DAYS: z.coerce.number().int().positive().default(MARKETING_RETENTION_DAYS.rawSnsInboxDays),
    MARKETING_RETENTION_RENDERED_BODIES_DAYS: z.coerce.number().int().positive().default(MARKETING_RETENTION_DAYS.renderedBodiesDays),
    MARKETING_RETENTION_PENDING_CONSENTS_DAYS: z.coerce.number().int().positive().default(MARKETING_RETENTION_DAYS.pendingConsentsDays),
    MARKETING_RETENTION_SCHEDULER_RUNS_DAYS: z.coerce.number().int().positive().default(MARKETING_RETENTION_DAYS.schedulerRunsDays),
    MARKETING_RETENTION_SCHEDULER_IDLE_RUNS_DAYS: z.coerce.number().int().positive().default(MARKETING_RETENTION_DAYS.schedulerIdleRunsDays),
    EMAIL_DISPATCH_INTERVAL_MS: z.coerce.number().int().min(100).max(2000).default(1000),
    KSEF_DISPATCH_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(1000),
    CONSENT_EVIDENCE_PURGE_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    EMAIL_DISPATCH_ATTEMPTS_CAP: z.coerce.number().int().positive().max(2_147_483_646).default(5),
    EMAIL_DISPATCH_BACKOFF_BASE_MS: z.coerce.number().int().positive().default(1000),
    EMAIL_DISPATCH_BACKOFF_CAP_MS: z.coerce.number().int().positive().default(900000),
    PUBLIC_RATE_LIMIT_REDIRECT_HITS_PER_REDIRECT_PER_MINUTE: optionalCount,
    PUBLIC_RATE_LIMIT_CHECKOUT_STATUS_PER_IP_PER_5_MINUTES: optionalCount,
    PUBLIC_RATE_LIMIT_WRITES_PER_IP_PER_MINUTE: optionalCount,
    PUBLIC_RATE_LIMIT_WRITES_PER_TENANT_PER_MINUTE: optionalCount,
    PUBLIC_RATE_LIMIT_SIGN_IN_PER_IP_PER_MINUTE: optionalCount,
    PUBLIC_RATE_LIMIT_SIGN_IN_PER_EMAIL_PER_10_MINUTES: optionalCount,
    PUBLIC_RATE_LIMIT_AUTH_LINKS_PER_EMAIL_PER_10_MINUTES: optionalCount,
    PUBLIC_RATE_LIMIT_AUTH_RESOLVES_PER_IP_PER_MINUTE: optionalCount,
    PUBLIC_RATE_LIMIT_AUTH_RESOLVES_PER_TENANT_PER_MINUTE: optionalCount,
    PUBLIC_RATE_LIMIT_DEEP_HEALTH_PER_IP_PER_MINUTE: optionalCount,
    PUBLIC_RATE_LIMIT_SIGNUPS_PER_IP_PER_MINUTE: optionalCount,
    PUBLIC_RATE_LIMIT_SIGNUPS_PER_EMAIL_PER_10_MINUTES: optionalCount,
    IMPORT_DAILY_MEMBER_RECORD_LIMIT: z.coerce.number().int().positive().default(10_000),
    IMPORT_HOURLY_VALIDATION_RECORD_LIMIT: z.coerce.number().int().positive().default(50_000),
    IMPORT_DAILY_RECORD_LIMIT: z.coerce.number().int().positive().default(20_000),
    M2M_TRANSACTIONAL_EMAIL_RATE_PER_MINUTE: z.coerce.number().int().positive().default(60),
    M2M_TRANSACTIONAL_EMAIL_RATE_PER_DAY: z.coerce.number().int().positive().default(5000),
    NOTIFY_EMAIL: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    APNS_KEY_ID: optionalNonEmptyString.pipe(z.string().regex(/^[A-Z0-9]{10}$/u).optional()),
    APNS_TEAM_ID: optionalNonEmptyString.pipe(z.string().regex(/^[A-Z0-9]{10}$/u).optional()),
    APNS_KEY_P8: optionalNonEmptyString,
    APNS_BUNDLE_ID: optionalNonEmptyString.pipe(pushDeviceBundleIdSchema.optional()),
    WEB_DIST_DIR: z.string().default('dist/web'),
  })
  .superRefine((env, ctx) => {
    if (env.INTERNAL_ROUTES === 'unproxied-only'
      && (env.AUTH_TRUSTED_PROXY_HEADER === undefined || env.AUTH_TRUSTED_PROXY_HEADER === 'direct')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['INTERNAL_ROUTES'],
        message: 'INTERNAL_ROUTES=unproxied-only needs AUTH_TRUSTED_PROXY_HEADER to name the header the proxy sets',
      });
    }
    if (env.DOMAIN_PROVISIONER === 'dns') {
      for (const setting of VERCEL_PROVISIONING_SETTINGS) {
        if (env[setting] !== undefined) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [setting], message: `${setting} is incompatible with DNS provisioning` });
        }
      }
      if (canonicalPublicDnsHost(env.APP_CUSTOM_DOMAIN_TARGET ?? '') === null) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['APP_CUSTOM_DOMAIN_TARGET'], message: 'DNS provisioning requires a public DNS target hostname' });
      }
      if (env.DOMAIN_PROVISIONER_APEX_A_RECORD !== undefined && !publicDomainIpv4(env.DOMAIN_PROVISIONER_APEX_A_RECORD)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['DOMAIN_PROVISIONER_APEX_A_RECORD'], message: 'DNS provisioning requires a public apex IPv4 address if one is configured' });
      }
      if (env.DOMAIN_CHECK_SECRET !== undefined && env.DOMAIN_CHECK_SECRET === env.MARKETING_TICK_SECRET) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['DOMAIN_CHECK_SECRET'], message: 'DOMAIN_CHECK_SECRET and MARKETING_TICK_SECRET must be different' });
      }
      const secret = env.DOMAIN_CHECK_SECRET;
      if (secret === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['DOMAIN_CHECK_SECRET'], message: 'DNS provisioning requires DOMAIN_CHECK_SECRET' });
      } else if ([env.CRON_SECRET, env.EMAIL_DISPATCH_SECRET, env.OPERATOR_SECRET, env.PROD_OPERATOR_SECRET,
        env.STAGING_OPERATOR_SECRET, env.SECRET_FINGERPRINT_READ_SECRET].includes(secret)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['DOMAIN_CHECK_SECRET'], message: 'DOMAIN_CHECK_SECRET must be dedicated to the DNS routing check' });
      }
    } else if (
      (env.DOMAIN_PROVISIONER_TOKEN === undefined)
      !== (env.DOMAIN_PROVISIONER_PROJECT_ID === undefined)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [
          env.DOMAIN_PROVISIONER_TOKEN === undefined
            ? 'DOMAIN_PROVISIONER_TOKEN'
            : 'DOMAIN_PROVISIONER_PROJECT_ID',
        ],
        message: 'DOMAIN_PROVISIONER_TOKEN and DOMAIN_PROVISIONER_PROJECT_ID must be set together',
      });
    }
    if ((env.SMTP_USER === undefined) !== (env.SMTP_PASSWORD === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [env.SMTP_USER === undefined ? 'SMTP_USER' : 'SMTP_PASSWORD'],
        message: 'SMTP_USER and SMTP_PASSWORD must be set together',
      });
    }
    const missingApnsCredentials = APNS_CREDENTIAL_SETTINGS.filter((setting) => env[setting] === undefined);
    if (missingApnsCredentials.length < APNS_CREDENTIAL_SETTINGS.length) {
      for (const setting of missingApnsCredentials) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [setting], message: 'APNS_KEY_ID, APNS_TEAM_ID and APNS_KEY_P8 must be set together' });
      }
    }
    if (env.EMAIL_PROVIDER === 'smtp' && !env.EMAIL_FROM) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EMAIL_FROM'],
        message: 'EMAIL_FROM must be set when EMAIL_PROVIDER=smtp',
      });
    }
    const appUrl = URL.parse(env.APP_BASE_URL);
    if (appUrl !== null && appUrl.protocol !== 'https:' && !isLocalHostname(appUrl.hostname)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['APP_BASE_URL'],
        message: 'APP_BASE_URL must use https outside local development',
      });
    }
    if (!isLocalDevelopmentEnvironment(env)) {
      if (env.SIMULATED_PAYMENTS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SIMULATED_PAYMENTS'],
          message: localDevelopmentOnly('SIMULATED_PAYMENTS'),
        });
      }
      if (env.AUTH_DEV_EXPOSE_MAGIC_LINKS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['AUTH_DEV_EXPOSE_MAGIC_LINKS'],
          message: localDevelopmentOnly('AUTH_DEV_EXPOSE_MAGIC_LINKS'),
        });
      }
      if (env.STRIPE_ELEMENTS_ENABLED) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['STRIPE_ELEMENTS_ENABLED'],
          message: localDevelopmentOnly('STRIPE_ELEMENTS_ENABLED'),
        });
      }
    }
    if (env.OIDC_PROVIDER === 'enabled' && env.OIDC_SIGNING_KEYS === undefined) {
      ctx.addIssue({ code: 'custom', path: ['OIDC_SIGNING_KEYS'], message: 'OIDC signing keys are required when the provider is enabled' });
    }
    if (env.OIDC_PROVIDER === 'enabled') {
      const platformHost = env.APP_BASE_DOMAIN === undefined ? undefined : `start.${env.APP_BASE_DOMAIN}`;
      const platformUrl = platformHost === undefined ? appUrl : URL.parse(`https://${platformHost}`);
      const localIssuer = platformHost === undefined && platformUrl?.protocol === 'http:'
        && isLocalHostname(platformUrl.hostname) && isLocalDevelopmentEnvironment(env);
      if (!localIssuer && (platformUrl?.protocol !== 'https:' || (platformHost !== undefined && platformUrl.host !== platformHost))) {
        ctx.addIssue({
          code: 'custom',
          path: [platformHost === undefined ? 'APP_BASE_URL' : 'APP_BASE_DOMAIN'],
          message: 'The OIDC platform origin must be HTTPS; plain HTTP is accepted only on a local host in local development',
        });
      }
    }
    if (env.BUILTIN_STOREFRONT === 'enabled' && env.VERCEL_URL !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['BUILTIN_STOREFRONT'],
        message: 'BUILTIN_STOREFRONT cannot be enabled on the static edge until it routes / to the server',
      });
    }
    if (!isProductionEnvironment(env)) return;
    if (env.OIDC_HOST_ATTESTATION === 'enabled') {
      ctx.addIssue({ code: 'custom', path: ['OIDC_HOST_ATTESTATION'], message: 'OIDC host attestation cannot be enabled in production' });
    }
    if (env.BETTER_AUTH_SECRET === 'dev-only-secret-do-not-use-in-prod') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['BETTER_AUTH_SECRET'],
        message: 'BETTER_AUTH_SECRET must be set to a production secret',
      });
    }
    if (env.AUTH_TRUSTED_PROXY_HEADER === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['AUTH_TRUSTED_PROXY_HEADER'],
        message: 'AUTH_TRUSTED_PROXY_HEADER must be set to direct or a protected header in production',
      });
    }
    if (env.SECRETS_MASTER_KEY === 'dG9nZXRoZXItZGV2LXNlY3JldHMtbWFzdGVyLWtleSE=') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SECRETS_MASTER_KEY'],
        message: 'SECRETS_MASTER_KEY must be set to a production key (32 random bytes, base64)',
      });
    }
    if (env.EMAIL_PROVIDER === 'dev') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EMAIL_PROVIDER'],
        message: "EMAIL_PROVIDER must be 'ses' or 'smtp' in production",
      });
    }
    if (env.PAYMENT_PROVIDER !== 'stripe') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['PAYMENT_PROVIDER'],
        message: "PAYMENT_PROVIDER must be 'stripe' in production",
      });
    }
    if (!env.SECURE_COOKIES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SECURE_COOKIES'],
        message: 'SECURE_COOKIES must be true in production',
      });
    }
    if (env.TOGETHER_VISUAL_CLOCK !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['TOGETHER_VISUAL_CLOCK'],
        message: 'TOGETHER_VISUAL_CLOCK cannot be enabled in production',
      });
    }
    if (env.KSEF_ENVIRONMENT !== 'production') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['KSEF_ENVIRONMENT'],
        message: 'KSEF_ENVIRONMENT must be production in a production deployment',
      });
    }
    if (env.EMAIL_PROVIDER === 'ses' && !env.EMAIL_FROM) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EMAIL_FROM'],
        message: 'EMAIL_FROM must be set when EMAIL_PROVIDER=ses',
      });
    }
    if (env.EMAIL_DISPATCH_SECRET === DEV_EMAIL_DISPATCH_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EMAIL_DISPATCH_SECRET'],
        message: 'EMAIL_DISPATCH_SECRET must be set to a production secret',
      });
    }
    if (env.MARKETING_TICK_SECRET === 'dev-marketing-tick-secret') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MARKETING_TICK_SECRET'],
        message: 'MARKETING_TICK_SECRET must be set to a production secret',
      });
    }
    if (env.CRON_SECRET === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CRON_SECRET'],
        message: 'CRON_SECRET must be set for production scheduled jobs',
      });
    }
    if (env.SNS_TEST_CERT_PEM_BASE64 !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SNS_TEST_CERT_PEM_BASE64'],
        message: 'SNS_TEST_CERT_PEM_BASE64 cannot be set in production',
      });
    }
  });

export type Env = z.output<typeof envSchema> & { oidcSigning?: OidcSigning };

const invalidEnvironment = (fieldErrors: Record<string, string[]>): never => {
  console.error('Invalid environment:', fieldErrors);
  process.exit(1);
};

export const loadEnv = async (): Promise<Env> => {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) return invalidEnvironment(parsed.error.flatten().fieldErrors);
  const env = parsed.data;
  if (env.OIDC_PROVIDER === 'disabled') return env;
  try {
    const oidcSigning = await loadOidcSigningKeys(env.OIDC_SIGNING_KEYS ?? '');
    return { ...env, oidcSigning };
  } catch {
    return invalidEnvironment({ OIDC_SIGNING_KEYS: ['Invalid RS256 signing key configuration'] });
  }
};
