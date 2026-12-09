import { pathToFileURL } from 'node:url';
import { z } from 'zod';

import { createAuthE2eClient } from '#adapters/auth/e2e-http.js';
import {
  DEMO_SEED_PASSWORD,
  SMOKE_TENANT_COURSE_TITLE,
  SMOKE_TENANT_MEMBER_EMAIL,
  SMOKE_TENANT_SLUG,
} from '#core/domain/index.js';
import {
  API_PATHS,
  authSendLogLatestOutputSchema,
  courseStructureOutputSchema,
  deepHealthOutputSchema,
  envelopeSchema,
  healthOutputSchema,
  meOutputSchema,
  publicOfferOutputSchema,
  SCHEDULER_OPERATOR_SECRET_HEADER,
  studentCoursesOutputSchema,
  studentLessonPlaybackOutputSchema,
  studentLessonOutputSchema,
  TENANT_HEADER,
} from '#core/contract/index.js';

export type MemberCredentials =
  | { status: 'configured'; email: string; password: string }
  | { status: 'absent' }
  | { status: 'incomplete'; missing: string };

export interface RemoteSmokeOptions {
  baseUrl: string;
  tenant: string;
  publicPagePath: string;
  expectedSha?: string;
  member: MemberCredentials;
  /** Absent on a foreign tenant, whose content the smoke cannot know. */
  expectedCourseTitle?: string;
}

export interface RemoteSmokeCheck {
  name: string;
  status: 'ok' | 'failed' | 'skipped' | 'warning';
  ms: number;
  detail: string | null;
}

export interface RemoteSmokeResult {
  ok: boolean;
  failing: string[];
  skipped: string[];
  checks: RemoteSmokeCheck[];
}

/**
 * Every tenant API key scope maps to marketing, transactional, enrollment,
 * subscription or import capabilities; none of them grants `tenant:settings:read`, so the
 * Studio settings read cannot be driven by a key from a workflow.
 */
const STUDIO_SETTINGS_SKIP_REASON =
  'no tenant API key scope grants tenant:settings:read';

const MEMBER_CREDENTIALS_SKIP_REASON =
  'SMOKE_MEMBER_EMAIL and SMOKE_MEMBER_PASSWORD are not configured';

const OPERATOR_SECRET_SKIP_REASON =
  'OPERATOR_SECRET is absent — create the OPERATOR_SECRET_STAGING repository secret';

const MEMBER_CREDENTIALS_NOTICE =
  'smoke:remote: NOTICE member checks skipped — set SMOKE_MEMBER_EMAIL and SMOKE_MEMBER_PASSWORD';

const MEMBER_CHECKS = [
  'member-sign-in',
  'member-identity',
  'student-courses',
  'lesson-playback',
] as const;

type Fetch = typeof fetch;

type Get = (path: string, headers?: Record<string, string>) => Promise<Response>;

interface SmokeTarget {
  baseUrl: string;
  tenant: string;
  headers: Record<string, string>;
}

const endpoint = (baseUrl: string, path: string): URL => new URL(path, new URL(baseUrl));

const envelopeOf = async <T extends z.ZodTypeAny>(
  response: Response,
  schema: T,
  name: string,
): Promise<z.output<T>> => {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`${name} returned HTTP ${String(response.status)} without a JSON body`);
  }
  return schema.parse(payload);
};

const unwrap = <T>(
  envelope: { ok: true; data: T } | { ok: false; error: { code: string } },
  name: string,
): T => {
  if (!envelope.ok) throw new Error(`${name} failed with ${envelope.error.code}`);
  return envelope.data;
};

const expectStatus = (response: Response, name: string, status: number): Response => {
  if (response.status !== status) {
    throw new Error(`${name} returned HTTP ${String(response.status)}`);
  }
  return response;
};

const createRun = (target: SmokeTarget, request: Fetch) => {
  const checks: RemoteSmokeCheck[] = [];
  return {
    get: (path: string, headers: Record<string, string> = {}): Promise<Response> =>
      request(endpoint(target.baseUrl, path), {
        headers: { [TENANT_HEADER]: target.tenant, ...target.headers, ...headers },
      }),
    step: async <T>(
      name: string,
      probe: () => T | Promise<T>,
      options: { warnOn?: (cause: unknown) => boolean } = {},
    ): Promise<T | null> => {
      const startedAt = Date.now();
      try {
        const value = await probe();
        checks.push({ name, status: 'ok', ms: Date.now() - startedAt, detail: null });
        return value;
      } catch (cause) {
        checks.push({
          name,
          status: options.warnOn?.(cause) === true ? 'warning' : 'failed',
          ms: Date.now() - startedAt,
          detail: cause instanceof Error ? cause.message : String(cause),
        });
        return null;
      }
    },
    skip: (name: string, reason: string): void => {
      checks.push({ name, status: 'skipped', ms: 0, detail: reason });
    },
    result: (): RemoteSmokeResult => {
      const failing = checks.filter((check) => check.status === 'failed').map((check) => check.name);
      return {
        ok: failing.length === 0,
        failing,
        skipped: checks.filter((check) => check.status === 'skipped').map((check) => check.name),
        checks,
      };
    },
  };
};

const signIn = async (
  options: { baseUrl: string; authHeaders?: Record<string, string> | undefined },
  member: { email: string; password: string },
  request: Fetch,
): Promise<string> => {
  const auth = createAuthE2eClient({
    connectUrl: options.baseUrl,
    origin: new URL(options.baseUrl).origin,
    ...(options.authHeaders === undefined ? {} : { headers: options.authHeaders }),
    request,
  });
  const signedIn = await auth.signInEmail(member);
  if (signedIn.status !== 200) {
    throw new Error(`member sign-in returned HTTP ${String(signedIn.status)}`);
  }
  if (signedIn.token === null || signedIn.token === '') {
    throw new Error('member sign-in returned no session token');
  }
  return signedIn.token;
};

/**
 * Thrown instead of a plain Error when every failing deep-health check is one
 * that an unsanitized staging tenant is expected to fail; the staging runner
 * downgrades this to a warning, everyone else treats it like any failure.
 */
class DeepHealthUnsanitizedFailure extends Error {}

const DEEP_HEALTH_UNSANITIZED_WARNING_CHECKS = new Set([
  'tenant-secret-decryption',
  'storage-presign',
]);

const probeDeepHealth = async (get: Get): Promise<void> => {
  const response = await get('/api/health/deep');
  const report = unwrap(
    await envelopeOf(response, envelopeSchema(deepHealthOutputSchema), 'deep health'),
    'deep health',
  );
  if (response.status !== 200 || !report.ok) {
    const message = `deep health failed: ${report.failing.join(', ')}`;
    const eligibleForWarning = report.failing.length > 0
      && report.failing.every((name) => DEEP_HEALTH_UNSANITIZED_WARNING_CHECKS.has(name));
    throw eligibleForWarning ? new DeepHealthUnsanitizedFailure(message) : new Error(message);
  }
};

type SmokeRun = ReturnType<typeof createRun>;

interface TenantSurfaceSmokeOptions {
  baseUrl: string;
  publicPagePath: string;
  member: MemberCredentials;
  expectedCourseTitle?: string | undefined;
  authHeaders?: Record<string, string> | undefined;
}

const runTenantSurfaceChecks = async (
  run: SmokeRun,
  options: TenantSurfaceSmokeOptions,
  request: Fetch,
): Promise<void> => {
  await run.step('public-offer', async () => {
    const offer = unwrap(
      await envelopeOf(
        await run.get('/api/public/offer'),
        envelopeSchema(publicOfferOutputSchema),
        'public offer',
      ),
      'public offer',
    );
    if (options.expectedCourseTitle !== undefined && offer.products.length === 0) {
      throw new Error('the public offer lists no published product');
    }
  });

  await run.step('public-page', async () => {
    const response = expectStatus(await run.get(options.publicPagePath), 'public page', 200);
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('text/html')) {
      throw new Error(`public page returned content type "${contentType}"`);
    }
    await response.text();
  });

  const member = options.member;
  if (member.status === 'absent') {
    for (const name of MEMBER_CHECKS) run.skip(name, MEMBER_CREDENTIALS_SKIP_REASON);
    run.skip('studio-tenant-settings', STUDIO_SETTINGS_SKIP_REASON);
    return;
  }

  const token = await run.step('member-sign-in', () => {
    if (member.status === 'incomplete') {
      throw new Error(`${member.missing} is absent while the other member credential is set`);
    }
    return signIn(options, member, request);
  });
  if (token === null) {
    run.skip('member-identity', 'member sign-in failed');
    run.skip('student-courses', 'member sign-in failed');
    run.skip('lesson-playback', 'member sign-in failed');
    run.skip('studio-tenant-settings', STUDIO_SETTINGS_SKIP_REASON);
    return;
  }
  const authenticated = { authorization: `Bearer ${token}` };

  await run.step('member-identity', async () => {
    const me = unwrap(
      await envelopeOf(
        await run.get('/api/me', authenticated),
        envelopeSchema(meOutputSchema),
        'member identity',
      ),
      'member identity',
    );
    if (me.tenant === null) throw new Error('the smoke member has no membership on this tenant');
  });

  const lessonId = await run.step('student-courses', async () => {
    const courses = unwrap(
      await envelopeOf(
        await run.get('/api/student/courses', authenticated),
        envelopeSchema(studentCoursesOutputSchema),
        'student courses',
      ),
      'student courses',
    );
    const expectedTitle = options.expectedCourseTitle;
    const course = expectedTitle === undefined
      ? courses.courses[0]
      : courses.courses.find((candidate) => candidate.name === expectedTitle);
    if (course === undefined) {
      throw new Error(expectedTitle === undefined
        ? 'the smoke member sees no course'
        : `the smoke member does not see the seeded course "${expectedTitle}"`);
    }
    const structure = unwrap(
      await envelopeOf(
        await run.get(`/api/student/courses/${encodeURIComponent(course.id)}/structure`, authenticated),
        envelopeSchema(courseStructureOutputSchema),
        'course structure',
      ),
      'course structure',
    );
    const accessible = structure.structure.modules
      .flatMap((module) => module.chapters)
      .flatMap((chapter) => chapter.lessons)
      .find((lesson) => lesson.accessStatus !== 'not-accessible');
    if (accessible === undefined) throw new Error('the smoke member has no accessible lesson');
    return accessible.lessonId;
  });

  if (lessonId === null) {
    run.skip('lesson-playback', 'no accessible lesson was discovered');
  } else {
    await run.step('lesson-playback', async () => {
      unwrap(
        await envelopeOf(
          expectStatus(
            await run.get(`/api/student/lessons/${encodeURIComponent(lessonId)}`, authenticated),
            'student lesson',
            200,
          ),
          envelopeSchema(studentLessonOutputSchema),
          'student lesson',
        ),
        'student lesson',
      );
      const playback = unwrap(
        await envelopeOf(
          await run.get(`/api/student/lessons/${encodeURIComponent(lessonId)}/playback`, authenticated),
          envelopeSchema(studentLessonPlaybackOutputSchema),
          'lesson playback',
        ),
        'lesson playback',
      );
      const unavailable = playback.videos.find((video) => video.kind === 'unavailable');
      if (unavailable !== undefined) {
        throw new Error(`lesson playback is unavailable: ${unavailable.reason}`);
      }
      if (options.expectedCourseTitle === undefined) return;
      const playable = playback.videos.find((video) => video.kind === 'bunny' && video.embedUrl !== '');
      if (playable === undefined) throw new Error('the seeded lesson resolved no playback URL');
    });
  }

  run.skip('studio-tenant-settings', STUDIO_SETTINGS_SKIP_REASON);
};

const smokeHealthSchema = healthOutputSchema.extend({
  ksefValidator: z.unknown().optional(),
});

type Health = z.output<typeof smokeHealthSchema>;

const assertKsefValidator = (health: Health): void => {
  if (health.ksefValidator !== 'ok') throw new Error('health did not confirm a working KSeF FA(3) validator');
};

const assertSchemaCurrent = (health: Health): void => {
  if (health.schemaCurrent) return;
  if (health.migrationJournal === 'unreadable') {
    throw new Error(
      'health could not read the migration journal: check that the runtime role may read public.__drizzle_migrations, then the database timeouts and connections; rerunning migrations does not help',
    );
  }
  if (health.migrationJournal === 'missing') {
    throw new Error('health found no migration journal: the migrations never ran against this database');
  }
  throw new Error('health reported a stale schema');
};

export const runRemoteSmoke = async (
  options: RemoteSmokeOptions,
  request: Fetch = fetch,
): Promise<RemoteSmokeResult> => {
  const run = createRun({ ...options, headers: {} }, request);

  const health = await run.step('health-attestation', async () => {
    const attestation = await readHealth(run.get);
    if (attestation.database !== 'up') throw new Error('health reported the database down');
    assertSchemaCurrent(attestation);
    if (options.expectedSha !== undefined && attestation.sha !== options.expectedSha) {
      throw new Error(`expected SHA ${options.expectedSha}, received ${attestation.sha}`);
    }
    return attestation;
  });
  if (health !== null && health.production === true) {
    await run.step('ksef-validator', () => { assertKsefValidator(health); });
  }

  await run.step('health-deep', () => probeDeepHealth(run.get));
  await runTenantSurfaceChecks(run, options, request);
  return run.result();
};

export const VERCEL_BYPASS_HEADER = 'x-vercel-protection-bypass';

const bypassHeaders = (bypassSecret: string | null): Record<string, string> =>
  bypassSecret === null ? {} : { [VERCEL_BYPASS_HEADER]: bypassSecret };

export interface StagingSmokeOptions {
  baseUrl: string;
  tenant: string;
  publicPagePath: string;
  expectedSha?: string;
  member: MemberCredentials;
  /** Null for a staging target that sits behind no deployment protection. */
  bypassSecret: string | null;
  /** Null while the workflow runs without the staging operator secret. */
  operatorSecret: string | null;
  productionFingerprint: string;
  /** Null until the owner pins the observed fingerprint in a repository variable. */
  expectedFingerprint: string | null;
  /** False while the workflow ran without the operator secret that sanitizes tenant secrets. */
  sanitized: boolean;
}

export interface StagingSmokeResult extends RemoteSmokeResult {
  observedFingerprint: string | null;
  /** The run fails on nothing but the fingerprint nobody has pinned yet. */
  unpinnedOnly: boolean;
}

const HEALTH_ATTESTATION_FAILED = 'the health attestation did not pass';

const readHealth = async (get: Get): Promise<Health> =>
  unwrap(
    await envelopeOf(await get('/api/health'), envelopeSchema(smokeHealthSchema), 'health'),
    'health',
  );

const assertStagingIdentity = (health: Health): void => {
  if (health.database !== 'up') throw new Error('health reported the database down');
  if (health.environment !== 'staging') {
    throw new Error(`health reports environment "${health.environment}", not staging`);
  }
  if (health.production) throw new Error('health reports the deployment as production');
  assertSchemaCurrent(health);
};

const assertStagingDatabase = (health: Health, options: StagingSmokeOptions): void => {
  const fingerprint = health.databaseFingerprint;
  if (fingerprint === null) throw new Error('health reported no database fingerprint');
  if (fingerprint === options.productionFingerprint) {
    throw new Error(`staging answers from the production database (fingerprint ${fingerprint})`);
  }
  if (options.expectedFingerprint === null) {
    throw new Error(
      `the staging database is unpinned: set STAGING_DATABASE_FINGERPRINT=${fingerprint}`,
    );
  }
  if (fingerprint !== options.expectedFingerprint) {
    throw new Error(
      `expected database fingerprint ${options.expectedFingerprint}, received ${fingerprint}`,
    );
  }
};

const failsOnlyOnTheMissingPin = (
  result: RemoteSmokeResult,
  options: StagingSmokeOptions,
  observedFingerprint: string | null,
): boolean =>
  options.expectedFingerprint === null
  && observedFingerprint !== null
  && observedFingerprint !== options.productionFingerprint
  && result.failing.length === 1
  && result.failing[0] === 'database-fingerprint';

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface AuthMailCheckTiming {
  timeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

/**
 * The send-log row carries the deployment's clock, this script the runner's;
 * without an allowance a runner running ahead filters the fresh row out forever.
 */
const AUTH_MAIL_CLOCK_SKEW_MS = 30_000;

const errorCodeOf = (json: unknown): string | null =>
  typeof json === 'object' && json !== null && 'code' in json && typeof json.code === 'string'
    ? json.code
    : null;

export const runAuthMailServerlessCheck = async (
  options: Pick<StagingSmokeOptions, 'baseUrl' | 'tenant' | 'member' | 'bypassSecret'>
    & { operatorSecret: string },
  request: Fetch = fetch,
  timing: AuthMailCheckTiming = {},
): Promise<void> => {
  if (options.member.status !== 'configured') {
    throw new Error('the staging smoke member is not configured');
  }
  const now = timing.now ?? Date.now;
  const waitFor = timing.wait ?? wait;
  const timeoutMs = timing.timeoutMs ?? 90_000;
  const pollIntervalMs = timing.pollIntervalMs ?? 3_000;
  const requestedAtMs = now();
  const since = new Date(requestedAtMs - AUTH_MAIL_CLOCK_SKEW_MS).toISOString();
  const origin = new URL(options.baseUrl).origin;
  const callbackURL = new URL('/login?verification=verified', origin).toString();
  const errorCallbackURL = new URL('/login?error=INVALID_TOKEN', origin).toString();
  const auth = createAuthE2eClient({
    connectUrl: options.baseUrl,
    origin,
    headers: bypassHeaders(options.bypassSecret),
    request,
  });
  const authResponse = await auth.requestMagicLink({
    email: options.member.email,
    callbackURL,
    errorCallbackURL,
  });
  if (authResponse.status < 200 || authResponse.status >= 300) {
    const code = errorCodeOf(authResponse.json);
    throw new Error(
      `magic-link request returned HTTP ${String(authResponse.status)}${code === null ? '' : ` (${code})`}`,
    );
  }

  const evidenceUrl = endpoint(options.baseUrl, API_PATHS.authSendLogLatest);
  evidenceUrl.searchParams.set('tenant', options.tenant);
  evidenceUrl.searchParams.set('kind', 'magic-link');
  evidenceUrl.searchParams.set('since', since);
  const deadline = requestedAtMs + timeoutMs;
  let latestStatus = 'not found';
  while (true) {
    const evidenceResponse = await request(evidenceUrl, {
      redirect: 'error',
      headers: {
        [SCHEDULER_OPERATOR_SECRET_HEADER]: options.operatorSecret,
        ...bypassHeaders(options.bypassSecret),
      },
    });
    const evidence = unwrap(
      await envelopeOf(
        evidenceResponse,
        envelopeSchema(authSendLogLatestOutputSchema.nullable()),
        'auth send-log evidence',
      ),
      'auth send-log evidence',
    );
    latestStatus = evidence?.status ?? 'not found';
    if (evidence?.status === 'sent') {
      if (evidence.settledAt === null) {
        throw new Error('auth mail send log is sent without a settlement timestamp');
      }
      return;
    }
    if (evidence?.status === 'failed') {
      throw new Error('auth mail send log settled as failed');
    }
    if (now() >= deadline) {
      throw new Error(`auth mail send log timed out with latest status ${latestStatus}`);
    }
    await waitFor(pollIntervalMs);
  }
};

export const runStagingSmoke = async (
  options: StagingSmokeOptions,
  request: Fetch = fetch,
): Promise<StagingSmokeResult> => {
  const run = createRun(
    { ...options, headers: bypassHeaders(options.bypassSecret) },
    request,
  );

  const health = await run.step('health-attestation', async () => {
    const attestation = await readHealth(run.get);
    if (options.expectedSha !== undefined && attestation.sha !== options.expectedSha) {
      throw new Error(`expected SHA ${options.expectedSha}, received ${attestation.sha}`);
    }
    return attestation;
  });
  if (health === null) {
    run.skip('staging-environment', HEALTH_ATTESTATION_FAILED);
    run.skip('database-fingerprint', HEALTH_ATTESTATION_FAILED);
  } else {
    const stagingIdentityPassed = await run.step('staging-environment', () => {
      assertStagingIdentity(health);
      return true;
    });
    await run.step('database-fingerprint', () => { assertStagingDatabase(health, options); });
    if (stagingIdentityPassed === true) {
      await run.step('ksef-validator', () => { assertKsefValidator(health); });
    }
  }

  await run.step('health-deep', () => probeDeepHealth(run.get), {
    warnOn: (cause) => !options.sanitized && cause instanceof DeepHealthUnsanitizedFailure,
  });
  await runTenantSurfaceChecks(
    run,
    {
      ...options,
      authHeaders: bypassHeaders(options.bypassSecret),
      expectedCourseTitle: SMOKE_TENANT_COURSE_TITLE,
    },
    request,
  );
  const operatorSecret = options.operatorSecret;
  if (operatorSecret === null) {
    run.skip('auth-mail-serverless', OPERATOR_SECRET_SKIP_REASON);
  } else {
    await run.step('auth-mail-serverless', () =>
      runAuthMailServerlessCheck({ ...options, operatorSecret }, request));
  }

  const result = run.result();
  const observedFingerprint = health?.databaseFingerprint ?? null;
  return {
    ...result,
    observedFingerprint,
    unpinnedOnly: failsOnlyOnTheMissingPin(result, options, observedFingerprint),
  };
};

type Environment = Record<string, string | undefined>;

/** The workflow exports every variable unconditionally, so "unset" arrives as an empty string. */
const provided = (env: Environment, name: string): string | null => {
  const value = env[name];
  return value === undefined || value === '' ? null : value;
};

const memberFromEnv = (env: Environment, tenant: string): MemberCredentials => {
  const email = provided(env, 'SMOKE_MEMBER_EMAIL')
    ?? (tenant === SMOKE_TENANT_SLUG ? SMOKE_TENANT_MEMBER_EMAIL : null);
  const password = provided(env, 'SMOKE_MEMBER_PASSWORD');
  if (email !== null && password !== null) return { status: 'configured', email, password };
  if (email === null && password === null) return { status: 'absent' };
  return {
    status: 'incomplete',
    missing: email === null ? 'SMOKE_MEMBER_EMAIL' : 'SMOKE_MEMBER_PASSWORD',
  };
};

const stagingMemberFromEnv = (env: Environment): MemberCredentials => ({
  status: 'configured',
  email: provided(env, 'SMOKE_MEMBER_EMAIL') ?? SMOKE_TENANT_MEMBER_EMAIL,
  password: provided(env, 'SMOKE_MEMBER_PASSWORD') ?? DEMO_SEED_PASSWORD,
});

export const remoteSmokeOptionsFromEnv = (env: Environment): RemoteSmokeOptions | null => {
  const baseUrl = provided(env, 'BASE_URL');
  if (baseUrl === null) return null;
  const expectedSha = provided(env, 'EXPECTED_SHA');
  const tenant = provided(env, 'SMOKE_TENANT') ?? SMOKE_TENANT_SLUG;
  return {
    baseUrl,
    tenant,
    publicPagePath: provided(env, 'PUBLIC_PAGE_PATH') ?? '/',
    ...(expectedSha === null ? {} : { expectedSha }),
    member: memberFromEnv(env, tenant),
    ...(tenant === SMOKE_TENANT_SLUG ? { expectedCourseTitle: SMOKE_TENANT_COURSE_TITLE } : {}),
  };
};

export const stagingSmokeOptionsFromEnv = (env: Environment): StagingSmokeOptions | null => {
  const baseUrl = provided(env, 'STAGING_BASE_URL');
  const bypassSecret = provided(env, 'VERCEL_AUTOMATION_BYPASS_SECRET');
  const productionFingerprint = provided(env, 'PRODUCTION_DATABASE_FINGERPRINT');
  if (baseUrl === null || productionFingerprint === null) return null;
  const expectedSha = provided(env, 'EXPECTED_SHA');
  return {
    baseUrl,
    tenant: SMOKE_TENANT_SLUG,
    publicPagePath: provided(env, 'PUBLIC_PAGE_PATH') ?? '/',
    ...(expectedSha === null ? {} : { expectedSha }),
    member: stagingMemberFromEnv(env),
    bypassSecret,
    operatorSecret: provided(env, 'OPERATOR_SECRET'),
    productionFingerprint,
    expectedFingerprint: provided(env, 'STAGING_DATABASE_FINGERPRINT'),
    sanitized: provided(env, 'SANITIZED') !== 'false',
  };
};

const writeChecks = (checks: readonly RemoteSmokeCheck[]): void => {
  for (const check of checks) {
    const detail = check.detail === null ? '' : ` — ${check.detail}`;
    process.stdout.write(
      `  [${check.status}] ${check.name} (${String(check.ms)}ms)${detail}\n`,
    );
  }
};

const elapsed = (startedAt: number): string => ((Date.now() - startedAt) / 1000).toFixed(1);

const mainRemote = async (): Promise<void> => {
  const options = remoteSmokeOptionsFromEnv(process.env);
  if (options === null) {
    process.stderr.write('smoke:remote: BASE_URL is required\n');
    process.exitCode = 2;
    return;
  }

  const startedAt = Date.now();
  const result = await runRemoteSmoke(options);

  writeChecks(result.checks);
  if (options.member.status === 'absent') {
    process.stdout.write(`${MEMBER_CREDENTIALS_NOTICE}\n`);
  }
  if (result.ok) {
    process.stdout.write(`smoke:remote: PASS (${elapsed(startedAt)}s)\n`);
    return;
  }
  process.stderr.write(`smoke:remote: FAIL failing=${result.failing.join(',')}\n`);
  process.exitCode = 1;
};

const mainStaging = async (): Promise<void> => {
  const options = stagingSmokeOptionsFromEnv(process.env);
  if (options === null) {
    process.stderr.write(
      'smoke:staging: STAGING_BASE_URL and PRODUCTION_DATABASE_FINGERPRINT are required\n',
    );
    process.exitCode = 2;
    return;
  }

  const startedAt = Date.now();
  const result = await runStagingSmoke(options);

  writeChecks(result.checks);
  process.stdout.write(
    `smoke:staging: databaseFingerprint=${result.observedFingerprint ?? 'unknown'}\n`,
  );
  if (result.unpinnedOnly) process.stdout.write('smoke:staging: unpinned=true\n');
  if (result.ok) {
    process.stdout.write(`smoke:staging: PASS (${elapsed(startedAt)}s)\n`);
    return;
  }
  process.stderr.write(`smoke:staging: FAIL failing=${result.failing.join(',')}\n`);
  process.exitCode = 1;
};

const main = async (): Promise<void> => {
  await (process.argv.includes('--staging') ? mainStaging() : mainRemote());
};

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  await main();
}
