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

export const undefinedRelation = (cause: unknown): boolean => {
  const code = pgError(cause)?.['code'];
  return code === '42P01' || code === '3F000';
};

const constraintCategories: ReadonlyMap<string, string> = new Map([
  ['23502', 'not-null violation'], ['23503', 'foreign-key violation'], ['23505', 'unique violation'],
  ['23514', 'check violation'], ['23P01', 'exclusion violation'],
]);

export const safePgFailure = (cause: unknown): string => {
  const error = pgError(cause);
  const code = error?.['code'];
  const category = typeof code === 'string' ? constraintCategories.get(code) : undefined;
  if (category === undefined) return typeof code === 'string' && /^[A-Z0-9]{5}$/u.test(code) ? 'database error ' + code : 'unexpected error';
  const constraint = error?.['constraint'];
  return typeof constraint === 'string' && /^[a-z][a-z0-9_]{0,62}$/u.test(constraint) ? category + ': ' + constraint : category;
};
