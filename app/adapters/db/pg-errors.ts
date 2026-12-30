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

export const safePgFailure = (cause: unknown, options?: { fixedFields: true; migrationTag?: string | undefined }): string => {
  if (options !== undefined) {
    try {
      return fixedPgFailures(cause, options.migrationTag);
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

const fixedFields = (value: unknown): string => {
  const constructor = typeof value === 'object' && value !== null ? property(value, 'constructor') : undefined;
  const name = property(constructor, 'name');
  const errorClass = typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,62}$/u.test(name)
    ? name : 'UnknownError';
  const fields = [`class=${errorClass}`];
  const code = property(value, 'code');
  if (isSqlState(code)) {
    fields.push(`sqlstate=${code}`);
    if (code.startsWith('23')) {
      for (const key of ['schema', 'table', 'column', 'constraint']) {
        const identifier = property(value, key);
        if (typeof identifier === 'string' && identifier.length > 0 && identifier.length <= 63) {
          const name = /^[A-Za-z_][A-Za-z0-9_$]*$/u.test(identifier) ? identifier : JSON.stringify(identifier);
          fields.push(`${key}=${name}`);
        }
      }
    }
  }
  return fields.join(' ');
};

const fixedPgFailures = (cause: unknown, tag?: string): string => {
  const pending: unknown[] = [cause];
  const seen = new Set<unknown>();
  const failures: string[] = [];
  for (let index = 0; index < pending.length; index += 1) {
    const value = pending[index];
    if (seen.has(value)) continue;
    seen.add(value);
    if (isSqlState(property(value, 'code'))) failures.push(fixedFields(value));
    const nested = property(value, 'cause');
    if (nested !== undefined) pending.push(nested);
    const errors = property(value, 'errors');
    if (Array.isArray(errors)) {
      for (const error of errors) pending.push(error);
    }
  }
  if (failures.length === 0) failures.push(fixedFields(cause));
  const prefix = tag === undefined ? '' : `migration=${/^[A-Za-z0-9_]+$/u.test(tag) ? tag : JSON.stringify(tag)} `;
  return failures.map((failure) => prefix + failure).join('\n');
};
