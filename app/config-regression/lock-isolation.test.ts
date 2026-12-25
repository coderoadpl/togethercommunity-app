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
    ['a row lock written over two lines', '(tx) => tx.execute(sql`select 1 from examples for\nupdate`)'],
    ['a row lock written with tabs and spaces', '(tx) => tx.execute(sql`select 1 from examples for \t no\n  key   update`)'],
    ['a shared row lock written over two lines', '(tx) => tx.execute(sql`select 1 from examples for\n  share`)'],
    ['a shared key lock written over several lines', '(tx) => tx.execute(sql`select 1 from examples for\n  key\n  share`)'],
    ['a row lock with a comment between its words', '(tx) => tx.execute(sql`select 1 from examples for /* the row */ update`)'],
    ['a row lock right after an interpolation', '(tx) => tx.execute(sql`select 1 from examples ${filter}for update`)'],
    ['a table lock written over two lines', '(tx) => tx.execute(sql`lock\n  table examples`)'],
    ['a table lock without the word TABLE', '(tx) => tx.execute(sql`LOCK examples IN SHARE ROW EXCLUSIVE MODE`)'],
    ['a table lock on an interpolated table', '(tx) => tx.execute(sql`lock ${examples}\n  in access\n  exclusive mode`)'],
    ['a table lock after another statement', '(tx) => tx.execute(sql`select 1; lock only shop.examples, "other examples" nowait;`)'],
    ['a table lock that is only a name', '(tx) => tx.execute(sql`lock ${examples}`)'],
    ['a table lock on a name in parentheses', '(tx) => tx.execute(sql`LOCK ONLY (examples)`)'],
    ['a table lock on several names with parentheses', '(tx) => tx.execute(sql`lock only(shop.examples), only ( ${examples} ) nowait`)'],
    ['a table lock on a name with letters outside ASCII', '(tx) => tx.execute(sql`lock exämples`)'],
    ['a table lock on a name with a doubled quote', '(tx) => tx.execute(sql`lock "other ""examples"""`)'],
    ['a table lock without a space before a quoted name', '(tx) => tx.execute(sql`lock"examples"`)'],
    ['a table lock in a plain query', `(tx) => tx.query('lock examples')`],
    ['a row lock with a nested comment between its words', '(tx) => tx.execute(sql`select 1 from examples for /* the /* one */ row */ update`)'],
    ['a table lock in a plain query in parentheses', `(tx) => tx.query(('lock examples'))`],
    ['a table lock in a plain query with a type', `(tx) => tx.query('lock examples' as string)`],
    ['a table lock in the text of a query object', `(tx) => tx.query({ text: 'lock examples' })`],
    ['a table lock in the wrapped text of a query object', `(tx) => tx.query({ 'text': ('lock examples' as const) })`],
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

  it.each([
    ['a namespace import', `import * as helpers from './helpers.js';`, 'helpers.lockExample(tx, id)'],
    ['a repository of a namespace import', `import * as helpers from './helpers.js';`, 'helpers.createExampleRepository(tx).claim(id)'],
    ['a namespace that a module exports', `import { helpers } from './index.js';`, 'helpers.lockExample(tx, id)'],
    ['an import alias of the package', `import { lockExample } from '#adapters/db/helpers.js';`, 'lockExample(tx, id)'],
    ['a name that a module exports after it imported it', `import { claimExample } from './index.js';`, 'claimExample(tx, id)'],
  ])('reports a lock taken through %s', (_route, imports, call) => {
    expect(audit(`${imports} export const take = (db: Db, id: string) => db.transaction((tx) => ${call});`, {
      'adapters/db/helpers.ts': LOCKING_HELPERS,
      'adapters/db/index.ts': `import { lockExample } from './helpers.js'; export * as helpers from './helpers.js'; export { lockExample as claimExample };`,
    }).violations).toEqual([expect.stringContaining('takes a lock')]);
  });

  it.each([
    ['a branch', `if (locked) return { claim: async (id: string) => lockExample(db, id) }; return { claim: async (id: string) => readExample(db, id) };`],
    ['a conditional expression', `return locked ? { claim: async (id: string) => lockExample(db, id) } : { claim: async (id: string) => readExample(db, id) };`],
    ['a method that a spread can replace', `return { claim: async (id: string) => readExample(db, id), ...createExampleRepository(db) };`],
  ])('reports a lock taken through a factory that returns its methods from %s', (_shape, body) => {
    expect(audit(`
      import { createExampleRepository, lockExample, readExample } from './helpers.js';
      const createChosenRepository = (db: Db, locked: boolean) => { ${body} };
      export const take = (db: Db, id: string, locked: boolean) => db.transaction((tx) => createChosenRepository(tx, locked).claim(id));
    `, { 'adapters/db/helpers.ts': LOCKING_HELPERS }).violations).toEqual([expect.stringContaining('takes a lock')]);
  });

  it.each([
    ['a variable', `'lock examples'`],
    ['a variable declared as const', `'lock examples' as const`],
    ['a variable in parentheses', `('lock examples')`],
    ['a variable checked against a type', `('lock examples' as const) satisfies string`],
  ])('reports a table lock whose statement is the initial value of %s', (_variable, statement) => {
    expect(audit(`
      const STATEMENT = ${statement};
      export const take = (db: Db) => db.transaction((tx) => tx.query(STATEMENT));
    `).violations).toEqual([expect.stringContaining('takes a lock')]);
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
    ['another name of a function of the caller', `export const run = (db: Db, work: Work) => db.transaction(async (tx) => { const step = work; await step(tx); });`],
    ['a function taken out of the dependencies', `export const run = (db: Db, deps: Deps) => db.transaction(async (tx) => { const { work: step } = deps; await step(tx); });`],
    ['a function of the caller or a fallback', `export const run = (db: Db, work?: Work) => db.transaction(async (tx) => { const step = work ?? skip; await step(tx); });`],
    ['a function of the caller kept in an object', `export const run = (db: Db, work: Work) => db.transaction(async (tx) => { const steps = { work }; await steps.work(tx); });`],
    ['each function of a list of the caller', `export const run = (db: Db, works: Work[]) => db.transaction(async (tx) => { for (const work of works) await work(tx); });`],
    ['a function of the caller from a savepoint', `export const run = (db: Db, work: Work) => db.transaction((tx) => tx.transaction((savepoint) => work(savepoint)));`],
    ['a function of the caller as the savepoint', `export const run = (db: Db, work: Work) => db.transaction((tx) => tx.transaction(work));`],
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

  it.each([
    ['a spread', `{ isolationLevel: 'read committed', ...overrides }`],
    ['a computed member', `{ isolationLevel: 'read committed', [name]: level }`],
    ['a shorthand member', `{ isolationLevel: 'read committed', isolationLevel }`],
    ['a second level', `{ isolationLevel: 'read committed', isolationLevel: 'repeatable read' }`],
    ['a second level in quotes', `{ isolationLevel: 'read committed', 'isolationLevel': 'repeatable read' }`],
    ['a getter', `{ isolationLevel: 'read committed', get isolationLevel() { return level; } }`],
    ['a spread in a constant', 'REPLACED'],
    ['a constant that can be written to', 'WRITABLE'],
    ['a variable', 'variable'],
    ['a write to a constant with a writable type', 'ANNOTATED'],
    ['a write to a constant asserted to a writable type', 'ASSERTED'],
  ])('reports a level that %s can replace', (_member, options) => {
    expect(audit(`
      const REPLACED = { isolationLevel: 'read committed', ...overrides } as const;
      const WRITABLE = { isolationLevel: 'read committed' };
      let variable = { isolationLevel: 'read committed' } as const;
      const ANNOTATED: PgTransactionConfig = { isolationLevel: 'read committed' } as const;
      ANNOTATED.isolationLevel = 'repeatable read';
      const ASSERTED = { isolationLevel: 'read committed' } as const as PgTransactionConfig;
      ASSERTED.isolationLevel = 'repeatable read';
      export const run = (db: Db) => db.transaction((tx) => tx.select().from(examples).for('update'), ${options});
    `).violations).toEqual([expect.stringMatching(/takes a lock and must state .* as a literal after every spread/)]);
  });

  it.each([
    ['a shorthand member', '{ isolationLevel }'],
    ['a computed member', `{ ['isolationLevel']: 'read committed' }`],
    ['a spread', '{ ...overrides }'],
  ])('reports a level that only %s states', (_member, options) => {
    expect(audit(`export const run = (db: Db) => db.transaction((tx) => tx.select().from(examples).for('update'), ${options});`).violations)
      .toHaveLength(1);
  });

  it.each([
    ['a spread', `{ ...overrides, isolationLevel: 'read committed' }`],
    ['another option', `{ isolationLevel: 'read committed', accessMode: 'read write' }`],
  ])('accepts a level stated next to %s that cannot replace it', (_member, options) => {
    expect(audit(`export const run = (db: Db) => db.transaction((tx) => tx.select().from(examples).for('update'), ${options});`))
      .toMatchObject({ lockTakers: 1, violations: [] });
  });

  it.each([
    ['a constant', `{ isolationLevel: 'read committed' } as const`],
    ['a constant in parentheses', `({ isolationLevel: 'read committed' } as const)`],
    ['a constant checked against a type', `{ isolationLevel: 'read committed' } as const satisfies PgTransactionConfig`],
  ])('accepts a level stated in %s', (_constant, options) => {
    expect(audit(`
      const OPTIONS = ${options};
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
    ['mentions a lock in a message', `async (tx) => { await readExample(tx, id); throw new Error('The lock on this example is held in another session'); }`],
    ['fails with a message that reads like a lock statement', `async (tx) => { await readExample(tx, id); throw new Error('Lock timeout'); }`],
    ['answers with a message that reads like a lock statement', `async (tx) => { await readExample(tx, id); return { message: 'Lock failed' }; }`],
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
