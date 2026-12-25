import { describe, expect, it } from 'vitest';

import { auditLockIsolation, collectLockIsolationSources, LOCK_ISOLATION_EXCEPTIONS } from '../scripts/lock-isolation.js';

const READ_COMMITTED = `, { isolationLevel: 'read committed' }`;
const tree = collectLockIsolationSources();

const audit = (repository: string, others: Record<string, string> = {}, exceptions: Record<string, string> = {}) =>
  auditLockIsolation(
    Object.entries({ 'adapters/db/example.ts': repository, ...others }).map(([file, source]) => ({ file, source })),
    exceptions,
  );

const LOCKING_HELPERS = `
  export const lockExample = async (tx: Db, id: string) => tx.select().from(examples).where(eq(examples.id, id)).for('update');
  export const readExample = async (tx: Db, id: string) => tx.select().from(examples).where(eq(examples.id, id));
  export const createExampleRepository = (db: Db) => ({
    claim: async (id: string) => lockExample(db, id),
    find: async (id: string) => readExample(db, id),
  });
`;

const importing = (names: string, work: string) => `
  import { ${names} } from './helpers.js';
  export const take = (db: Db, id: string) => db.transaction(${work});
`;

describe('lock isolation audit', () => {
  it('finds a stated isolation level on every lock taker of the tree and no exception without a use', () => {
    const { lockTakers, violations, staleExceptions } = auditLockIsolation(tree);
    expect({ violations, staleExceptions }).toEqual({ violations: [], staleExceptions: [] });
    expect(lockTakers).toBeGreaterThan(Object.keys(LOCK_ISOLATION_EXCEPTIONS).length);
  });

  it('reports every lock taker of the tree that states another level', () => {
    const { lockTakers, violations } = auditLockIsolation(tree.map(({ file, source }) =>
      ({ file, source: source.replaceAll(`isolationLevel: 'read committed'`, `isolationLevel: 'repeatable read'`) })));
    const excepted = Object.keys(LOCK_ISOLATION_EXCEPTIONS).length;
    expect(violations).toHaveLength(lockTakers - excepted);
    for (const owner of [
      'createEmailOutboxRepository.enqueue',
      'createOrderFulfilmentRepository.ship',
      'createStockRepository.releaseExpired',
      'createPurchaseSmokeTransaction.run',
    ]) expect(violations).toContainEqual(expect.stringContaining(`#${owner} `));
  });

  it.each([
    ['a row lock', `(tx) => tx.select().from(examples).for('update')`],
    ['a row lock that skips locked rows', `(tx) => tx.select().from(examples).for('no key update', { skipLocked: true })`],
    ['a shared row lock', `async (tx) => { const [row] = await tx.select().from(examples).for('share'); return row; }`],
    ['an advisory lock', '(tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${id}, 0))`)'],
    ['an advisory lock it only tries', '(tx) => tx.execute(sql`select pg_try_advisory_xact_lock(${id})`)'],
    ['a table lock', '(tx) => tx.execute(sql`lock table examples in share row exclusive mode`)'],
    ['a row lock written as SQL', '(tx) => tx.execute(sql`select 1 from examples where id = ${id} for no key update`)'],
  ])('reports a transaction that takes %s without a level', (_lock, work) => {
    const source = (options: string) => `export const createExample = (db: Db) => ({ take: (id: string) => db.transaction(${work}${options}) });`;
    expect(audit(source('')).violations).toEqual([
      `adapters/db/example.ts:1 example.ts#createExample.take takes a lock and must state { isolationLevel: 'read committed' }`,
    ]);
    expect(audit(source(READ_COMMITTED))).toMatchObject({ openings: 1, lockTakers: 1, violations: [] });
  });

  it.each([
    ['an imported helper', importing('lockExample', '(tx) => lockExample(tx, id)')],
    ['a renamed import', importing('lockExample as take', '(tx) => take(tx, id)').replace('const take', 'const run')],
    ['a method of a repository built on the transaction', importing('createExampleRepository', '(tx) => createExampleRepository(tx).claim(id)')],
    ['a method of a named repository', importing('createExampleRepository', 'async (tx) => { const examples = createExampleRepository(tx); return examples.claim(id); }')],
    ['a repository passed on whole', importing('createExampleRepository, readExample', 'async (tx) => { const examples = createExampleRepository(tx); return readExample(examples, id); }')],
  ])('reports a lock taken through %s', (_route, source) => {
    expect(audit(source, { 'adapters/db/helpers.ts': LOCKING_HELPERS }).violations).toEqual([expect.stringContaining('takes a lock')]);
  });

  it('follows a helper through a module that exports it again', () => {
    expect(audit(importing('lockExample', '(tx) => lockExample(tx, id)'), {
      'adapters/db/helpers.ts': `export { lockExample } from './locks.js';`,
      'adapters/db/locks.ts': LOCKING_HELPERS,
    }).violations).toHaveLength(1);
  });

  it.each([
    ['a function of the caller', `export const run = (db: Db, work: (tx: Db) => Promise<void>) => db.transaction(async (tx) => { await work(tx); });`],
    ['a dependency of the caller', `export const run = (db: Db, deps: Deps) => db.transaction((tx) => deps.examples.take(tx));`],
    ['a function of the caller inside a set of repositories', `export const run = (db: Db, work: Work) => db.transaction((tx) => { const ports = { examples: createExamples(tx) }; return work(ports); });`],
  ])('reports a transaction handed to %s', (_receiver, source) => {
    expect(audit(source).violations).toEqual([expect.stringContaining('hands its transaction to work this check cannot follow')]);
  });

  it('reports a transaction whose work is not written in place', () => {
    expect(audit(`export const run = (db: Db, work: Work) => db.transaction(work);`).violations)
      .toEqual([expect.stringContaining('runs work this check cannot follow')]);
  });

  it.each([
    ['another level', `{ isolationLevel: 'repeatable read' }`],
    ['a level that depends on a condition', `locked ? { isolationLevel: 'read committed' } : undefined`],
    ['options without a level', `{ accessMode: 'read write' }`],
  ])('reports a lock taker that states %s', (_options, options) => {
    expect(audit(`export const run = (db: Db) => db.transaction((tx) => tx.select().from(examples).for('update'), ${options});`).violations)
      .toHaveLength(1);
  });

  it('accepts a level stated in a constant', () => {
    expect(audit(`
      const OPTIONS = { isolationLevel: 'read committed' } as const;
      export const run = (db: Db) => db.transaction((tx) => tx.select().from(examples).for('update'), OPTIONS);
    `)).toMatchObject({ lockTakers: 1, violations: [] });
  });

  it('asks the outermost transaction for the level and not a savepoint in it', () => {
    const nested = (options: string) => `export const run = (db: Db) => db.transaction(async (tx) => {
      await tx.transaction((savepoint) => savepoint.select().from(examples).for('update'));
    }${options});`;
    expect(audit(nested(''))).toMatchObject({ openings: 1, violations: [expect.stringContaining('example.ts:1 ')] });
    expect(audit(nested(READ_COMMITTED))).toMatchObject({ openings: 1, violations: [] });
  });

  it.each([
    ['writes without a lock', `(tx) => tx.insert(examples).values({ id })`],
    ['calls a helper that only reads', `(tx) => readExample(tx, id)`],
    ['uses only a reading method of a repository that also locks', `async (tx) => { const examples = createExampleRepository(tx); return examples.find(id); }`],
  ])('leaves alone a transaction that %s', (_work, work) => {
    expect(audit(importing('readExample, createExampleRepository', work), { 'adapters/db/helpers.ts': LOCKING_HELPERS }))
      .toMatchObject({ openings: 1, lockTakers: 0, violations: [] });
  });

  it('accepts an excepted lock taker and reports an exception that covers nothing', () => {
    const source = (options: string) => `export const run = (db: Db) => db.transaction((tx) => tx.select().from(examples).for('update')${options});`;
    expect(audit(source(''), {}, { 'example.ts#run': 'reason', 'example.ts#gone': 'reason' }))
      .toMatchObject({ violations: [], staleExceptions: ['example.ts#gone'] });
    expect(audit(source(READ_COMMITTED), {}, { 'example.ts#run': 'reason' }).staleExceptions).toEqual(['example.ts#run']);
  });
});
