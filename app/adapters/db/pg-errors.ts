import pg from 'pg';

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null;

const pgError = (cause: unknown): Record<string, unknown> | null => {
  const outer = record(cause);
  return outer?.['code'] === undefined ? record(outer?.['cause']) : outer;
};

export const uniqueViolation = (
  cause: unknown,
  constraint?: string,
): boolean => {
  const error = pgError(cause);
  return error?.['code'] === '23505'
    && (constraint === undefined || error['constraint'] === constraint);
};

export const uniqueViolationIn = (
  cause: unknown,
  constraints: readonly string[],
): boolean => {
  const error = pgError(cause);
  const constraint = error?.['constraint'];
  return error?.['code'] === '23505'
    && typeof constraint === 'string'
    && constraints.includes(constraint);
};

export const queryCanceled = (cause: unknown): boolean => pgError(cause)?.['code'] === '57014';

export const lockNotAvailable = (cause: unknown): boolean => pgError(cause)?.['code'] === '55P03';

export const deadlockDetected = (cause: unknown): boolean => pgError(cause)?.['code'] === '40P01';

export const serializationFailure = (cause: unknown): boolean => pgError(cause)?.['code'] === '40001';

const CONCURRENT_SESSION_CODES: ReadonlySet<unknown> = new Set(['40001', '40P01', '55P03']);
const LONGEST_CAUSE_CHAIN = 10;

export const endedByConcurrentSession = (error: unknown): boolean => {
  let link = error;
  for (let depth = 0; depth < LONGEST_CAUSE_CHAIN; depth += 1) {
    if (typeof link !== 'object' || link === null) return false;
    if (CONCURRENT_SESSION_CODES.has(Reflect.get(link, 'code'))) return true;
    link = Reflect.get(link, 'cause');
  }
  return false;
};

export const undefinedRelation = (cause: unknown): boolean => {
  const code = pgError(cause)?.['code'];
  return code === '42P01' || code === '3F000';
};

const constraintCategories: ReadonlyMap<string, string> = new Map([
  ['23502', 'not-null violation'], ['23503', 'foreign-key violation'], ['23505', 'unique violation'],
  ['23514', 'check violation'], ['23P01', 'exclusion violation'],
]);

export interface PgFailureContext {
  migrationTag?: string;
  statement?: number;
  phase?: 'commit';
}

export const safePgFailure = (cause: unknown, options?: { fixedFields: true } & PgFailureContext): string => {
  if (options !== undefined) {
    try {
      return fixedPgFailures(cause, options);
    } catch {
      return 'class=UnknownError';
    }
  }
  const error = pgError(cause);
  const code = error?.['code'];
  const category = typeof code === 'string' ? constraintCategories.get(code) : undefined;
  if (category === undefined) return typeof code === 'string' && /^[A-Z0-9]{5}$/u.test(code) ? 'database error ' + code : 'unexpected error';
  const constraint = error?.['constraint'];
  return typeof constraint === 'string' && /^[a-z][a-z0-9_]{0,62}$/u.test(constraint) ? category + ': ' + constraint : category;
};

const property = (value: unknown, key: string): unknown => {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return undefined;
  try {
    return Reflect.get(value, key);
  } catch {
    return undefined;
  }
};

const isSqlState = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Z0-9]{5}$/u.test(value);

const nodeFailureCodes: ReadonlySet<unknown> = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'ENOENT', 'EACCES',
  'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'ERR_TLS_CERT_ALTNAME_FORMAT', 'ERR_TLS_HANDSHAKE_TIMEOUT',
  'ERR_TLS_INVALID_PROTOCOL_METHOD', 'ERR_TLS_INVALID_PROTOCOL_VERSION', 'ERR_TLS_PROTOCOL_VERSION_CONFLICT',
  'CERT_CHAIN_TOO_LONG', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'CERT_REJECTED',
  'CERT_REVOKED', 'CERT_SIGNATURE_FAILURE', 'CERT_UNTRUSTED', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'INVALID_CA', 'INVALID_PURPOSE', 'PATH_LENGTH_EXCEEDED', 'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY', 'UNABLE_TO_DECRYPT_CERT_SIGNATURE', 'UNABLE_TO_DECRYPT_CRL_SIGNATURE',
  'UNABLE_TO_GET_CRL', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

const driverSqlState = (value: unknown): boolean => value instanceof pg.DatabaseError && isSqlState(property(value, 'code'));

const numericPosition = (value: unknown): string | undefined => {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const text = String(value);
  return /^\d+$/u.test(text) && Number.isSafeInteger(Number(text)) && Number(text) > 0 ? text : undefined;
};

const fixedFields = (value: unknown): string => {
  const constructor = typeof value === 'object' && value !== null ? property(value, 'constructor') : undefined;
  const name = property(constructor, 'name');
  const errorClass = typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,62}$/u.test(name)
    ? name : 'UnknownError';
  const fields = [`class=${errorClass}`];
  const code = property(value, 'code');
  if (value instanceof pg.DatabaseError && isSqlState(code)) {
    fields.push(`sqlstate=${code}`);
    const position = numericPosition(property(value, 'position'));
    if (position !== undefined) fields.push(`position=${position}`);
    if (code.startsWith('23')) {
      for (const key of ['schema', 'table', 'column', 'constraint']) {
        const identifier = property(value, key);
        if (typeof identifier === 'string' && identifier.length > 0 && identifier.length <= 63) {
          const name = /^[A-Za-z_][A-Za-z0-9_$]*$/u.test(identifier) ? identifier : JSON.stringify(identifier);
          fields.push(`${key}=${name}`);
        }
      }
    }
  } else if (nodeFailureCodes.has(code) && typeof code === 'string') fields.push(`code=${code}`);
  return fields.join(' ');
};

const fixedPgFailures = (cause: unknown, context: PgFailureContext): string => {
  const pending: unknown[] = [cause];
  const seen = new Set<unknown>();
  const failures: string[] = [];
  for (let index = 0; index < pending.length; index += 1) {
    const value = pending[index];
    if (seen.has(value)) continue;
    seen.add(value);
    if (driverSqlState(value) || nodeFailureCodes.has(property(value, 'code'))) failures.push(fixedFields(value));
    const nested = property(value, 'cause');
    if (nested !== undefined) pending.push(nested);
    const errors = property(value, 'errors');
    if (Array.isArray(errors)) {
      for (const error of errors) pending.push(error);
    }
  }
  if (failures.length === 0) failures.push(fixedFields(cause));
  const { migrationTag: tag, statement, phase } = context;
  const prefix: string[] = [];
  if (tag !== undefined) prefix.push(`migration=${/^[A-Za-z0-9_]+$/u.test(tag) ? tag : JSON.stringify(tag)}`);
  if (Number.isSafeInteger(statement) && statement !== undefined && statement > 0) prefix.push(`statement=${String(statement)}`);
  if (phase === 'commit') prefix.push('phase=commit');
  return failures.map((failure) => [...prefix, failure].join(' ')).join('\n');
};
