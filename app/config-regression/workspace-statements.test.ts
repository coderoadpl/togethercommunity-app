import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import * as schema from '../adapters/db/schema.js';
import {
  WORKSPACE_STATEMENT_EXCEPTIONS,
  auditTenantRepositoryScopes,
  auditWorkspaceStatements,
  collectTenantScopeSources,
} from '../scripts/tenant-scope-check.js';

const SCHEMA = {
  file: 'adapters/db/schema.ts',
  source: `
    export const tenants = pgTable('tenants', { id: text('id').primaryKey() });
    export const notes = pgTable('notes', {
      id: text('id').primaryKey(),
      tenantId: text('tenant_id').notNull().references(() => tenants.id),
      authorId: text('author_id').notNull(),
    });
    export const authors = pgTable('authors', { id: text('id').primaryKey(), tenantId: text('tenant_id').notNull() });
    export const releases = pgTable('releases', { id: text('id').primaryKey() });
  `,
};

const FILE = 'adapters/db/notes.ts';

const audit = (body: string, exceptions: Readonly<Record<string, string>> = {}) =>
  auditWorkspaceStatements([SCHEMA, {
    file: FILE,
    source: `import { authors, notes, releases, tenants } from './schema.js';\n${body}`,
  }], exceptions);

const inRepository = (statement: string) => audit(`
  export const createNotes = (db: Database) => ({
    run: async (tenantId: string, id: string) => { await ${statement}; },
  });
`);

const reported = (result: ReturnType<typeof audit>) =>
  result.violations.map(({ subject }) => subject.replace(`${FILE}#`, ''));

describe('workspace condition of query builder statements', () => {
  it.each([
    ['select', 'db.select().from(notes)'],
    ['update', 'db.update(notes).set({ id })'],
    ['delete', 'db.delete(notes)'],
  ])('reports a %s without the condition and accepts it with one', (kind, statement) => {
    const withoutWhere = inRepository(statement);
    const byIdOnly = inRepository(`${statement}.where(eq(notes.id, id))`);
    const restricted = inRepository(`${statement}.where(and(eq(notes.tenantId, tenantId), eq(notes.id, id)))`);

    expect(reported(withoutWhere)).toEqual([`createNotes.run:${kind} notes`]);
    expect(reported(byIdOnly)).toEqual([`createNotes.run:${kind} notes`]);
    expect(byIdOnly.violations[0]).toMatchObject({ file: FILE, line: 4 });
    expect(reported(restricted)).toEqual([]);
    expect(restricted.scoped).toHaveLength(1);
  });

  it('reads the workspace tables from the schema', () => {
    expect(audit('').workspaceTables).toEqual(['authors', 'notes']);
    expect(reported(inRepository('db.select().from(releases)'))).toEqual([]);
  });

  it.each([
    ['a condition on another table', 'eq(authors.tenantId, tenantId)'],
    ['a column compared with itself', 'eq(notes.tenantId, notes.tenantId)'],
    ['a negated condition', 'ne(notes.tenantId, tenantId)'],
    ['a branch of `or` without the condition', 'or(eq(notes.tenantId, tenantId), eq(notes.id, id))'],
    ['a list spread into `or`', 'or(...[eq(notes.tenantId, tenantId)])'],
    ['a condition that is only sometimes present', 'id === "" ? undefined : eq(notes.tenantId, tenantId)'],
  ])('reports %s', (_name, condition) => {
    expect(reported(inRepository(`db.select().from(notes).where(${condition})`))).toEqual(['createNotes.run:select notes']);
  });

  it.each([
    ['every branch of `or` with the condition', 'or(eq(notes.tenantId, tenantId), and(eq(notes.id, id), eq(notes.tenantId, tenantId)))'],
    ['a list of workspaces', 'inArray(notes.tenantId, [tenantId])'],
    ['the condition written the other way round', 'eq(tenantId, notes.tenantId)'],
    ['a list spread into `and`', 'and(...[eq(notes.tenantId, tenantId)])'],
  ])('accepts %s', (_name, condition) => {
    expect(reported(inRepository(`db.select().from(notes).where(${condition})`))).toEqual([]);
  });

  it('carries the condition over an inner join and never from a left-joined table', () => {
    const on = 'eq(authors.tenantId, notes.tenantId)';
    const joined = (join: string, where: string) =>
      reported(inRepository(`db.select().from(notes).${join}(authors, ${on}).where(${where})`));

    expect(joined('innerJoin', 'eq(authors.tenantId, tenantId)')).toEqual([]);
    expect(joined('innerJoin', 'eq(authors.id, id)')).toEqual(['createNotes.run:select notes']);
    expect(reported(inRepository(
      'db.select().from(notes).leftJoin(authors, and(eq(authors.id, notes.authorId), eq(notes.tenantId, tenantId)))',
    ))).toEqual(['createNotes.run:select notes']);
  });

  it('follows renamed imports and table aliases', () => {
    const result = audit(`
      import { notes as stored } from './schema.js';
      const copy = alias(stored, 'copy');
      export const list = async (db: Database, tenantId: string) => {
        await db.select().from(stored);
        await db.select().from(copy).where(eq(stored.tenantId, tenantId));
        await db.select().from(copy).where(eq(copy.tenantId, tenantId));
      };
    `);
    expect(reported(result)).toEqual(['list:select notes', 'list:select notes (2)']);
    expect(result.scoped).toHaveLength(1);
  });

  it('follows a helper that returns the condition', () => {
    const helper = (returned: string) => reported(audit(`
      const ownNote = (tenantId: string, id: string) => ${returned};
      export const find = (db: Database, tenantId: string, id: string) =>
        db.select().from(notes).where(ownNote(tenantId, id));
    `));
    expect(helper('and(eq(notes.tenantId, tenantId), eq(notes.id, id))')).toEqual([]);
    expect(helper('eq(notes.id, id)')).toEqual(['find:select notes']);
  });

  it('judges a statement inside a helper at each call of the helper', () => {
    const result = audit(`
      const selectNotes = (db: Database, condition: SQL) => db.select().from(notes).where(condition);
      export const own = (db: Database, tenantId: string) => selectNotes(db, eq(notes.tenantId, tenantId));
      export const any = (db: Database, id: string) => selectNotes(db, eq(notes.id, id));
    `);
    expect(reported(result)).toEqual(['any:select notes']);
  });

  it('judges the calls made by server files that use the database adapters', () => {
    const helper = {
      file: FILE,
      source: `
        import { notes } from './schema.js';
        export const selectNotes = (db: Database, condition: SQL) => db.select().from(notes).where(condition);
        export const own = (db: Database, tenantId: string) => selectNotes(db, eq(notes.tenantId, tenantId));
      `,
    };
    const server = {
      file: 'apps/server/src/notes.ts',
      source: `
        import { selectNotes } from '#adapters/db/notes.js';
        export const any = (db: Database, condition: SQL) => selectNotes(db, condition);
      `,
    };
    expect(reported(auditWorkspaceStatements([SCHEMA, helper], {}))).toEqual([]);
    expect(reported(auditWorkspaceStatements([SCHEMA, helper, server], {}))).toEqual([
      'apps/server/src/notes.ts#any:select notes',
    ]);
  });

  it('reports a statement whose table it cannot resolve unless the source is a subquery', () => {
    expect(reported(audit(`
      export const wipe = (db: Database, table: AnyTable, tenantId: string) =>
        db.delete(table).where(eq(table.tenantId, tenantId));
    `))).toEqual(['wipe:delete table']);
    expect(reported(audit(`
      export const count = (db: Database, tenantId: string) => {
        const own = db.select().from(notes).where(eq(notes.tenantId, tenantId)).as('own');
        return db.select().from(own);
      };
    `))).toEqual([]);
  });
});

describe('workspace statement exceptions', () => {
  const unscoped = 'export const purge = (db: Database, id: string) => db.delete(notes).where(eq(notes.id, id));';
  const subject = `${FILE}#purge:delete notes`;

  it('accepts a named exception only with a reason', () => {
    expect(audit(unscoped, { [subject]: 'Platform purge.' }).violations).toEqual([]);
    expect(reported(audit(unscoped, { [subject]: '' }))).toEqual(['purge:delete notes']);
    expect(reported(audit(unscoped, { [subject]: '  ' }))).toEqual(['purge:delete notes']);
  });

  it('covers one statement for each exception', () => {
    const twice = 'export const purge = async (db: Database) => { await db.delete(notes); await db.delete(notes); };';
    expect(reported(audit(twice, { [subject]: 'Platform purge.' }))).toEqual(['purge:delete notes (2)']);
  });

  it('reports an exception that matches no statement', () => {
    expect(audit('', { [subject]: 'Platform purge.' }).staleExceptions).toEqual([subject]);
  });

  it('requires a reason for method exceptions and non-data ports', () => {
    const sources = [{
      file: 'synthetic.ts',
      source: `
        interface NoteRepository { purge(): Promise<void> }
        interface Clock { readonly now: string }
      `,
    }];
    const withReasons = auditTenantRepositoryScopes(sources, { 'NoteRepository.purge': 'Platform purge.' }, { Clock: 'Time source.' });
    const blank = auditTenantRepositoryScopes(sources, { 'NoteRepository.purge': ' ' }, { Clock: '' });

    expect([withReasons.violations, withReasons.staleExceptions, withReasons.staleExcludedPorts]).toEqual([[], [], []]);
    expect(blank.violations.map((method) => method.subject)).toEqual(['NoteRepository.purge']);
    expect(blank.staleExcludedPorts).toEqual(['Clock']);
  });
});

describe('workspace statements of this repository', () => {
  const result = auditWorkspaceStatements(collectTenantScopeSources());

  it('leaves no statement without a workspace condition or a reasoned exception', () => {
    expect(result.violations).toEqual([]);
    expect(result.staleExceptions).toEqual([]);
    expect(result.exceptions).toHaveLength(Object.keys(WORKSPACE_STATEMENT_EXCEPTIONS).length);
  });

  it('knows every table of the runtime schema that has a workspace column', () => {
    const runtimeTables = Object.values(schema)
      .filter((value) => is(value, PgTable))
      .filter((table) => Object.values(getTableColumns(table)).some((column) => column.name === 'tenant_id'))
      .map(getTableName)
      .toSorted();
    expect(result.workspaceTables).toEqual(runtimeTables);
  });
});
