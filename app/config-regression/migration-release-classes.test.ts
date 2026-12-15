import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  detectMigrationReleaseClass,
  lintMigrationReleaseClasses,
  migrationReleaseMinimums,
} from '../scripts/migration-release-classes.js';

const appRoot = join(import.meta.dirname, '..');
const migrations = join(appRoot, 'drizzle');
const roots: string[] = [];
const fixture = (files: Record<string, string>, declarations: unknown = {}): string => {
  const root = mkdtempSync(join(tmpdir(), 'migration-classes-'));
  roots.push(root);
  for (const [file, contents] of Object.entries(files)) writeFileSync(join(root, file), contents);
  writeFileSync(join(root, 'release-classes.json'), JSON.stringify(declarations));
  return root;
};

const expectHistoricalMinimums = (directory: string): void => {
  const isHistorical = ([file]: [string, unknown]): boolean => /^\d{4}_/.test(file) && Number(file.slice(0, 4)) <= 196;
  const expected = Object.fromEntries(Object.entries(migrationReleaseMinimums(directory)).filter(isHistorical).map(([file, minimum]) => [
    file,
    minimum === 'unknown-needs-review' ? { class: minimum, historical: true } : { class: minimum },
  ]));
  const declarations: Record<string, unknown> = JSON.parse(readFileSync(join(directory, 'release-classes.json'), 'utf8'));
  expect(Object.fromEntries(Object.entries(declarations).filter(isHistorical))).toEqual(expected);
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('migration release class detector', () => {
  it.each([
    'DROP TABLE widgets;',
    'ALTER TABLE widgets DROP COLUMN label;',
    'ALTER TABLE widgets ALTER COLUMN label TYPE integer USING label::integer;',
    'ALTER TABLE widgets ALTER COLUMN label SET DATA TYPE integer;',
    'ALTER TABLE widgets ALTER COLUMN label SET NOT NULL;',
    'ALTER TABLE widgets ADD COLUMN label text DEFAULT build_label();',
    'ALTER TABLE widgets ADD COLUMN label text GENERATED ALWAYS AS (id) STORED;',
    'ALTER TABLE widgets SET TABLESPACE archive;',
    'LOCK TABLE widgets IN ACCESS EXCLUSIVE MODE;',
    'DO $$ BEGIN PERFORM 1; END $$;',
    'DO $block$ BEGIN PERFORM 1; END $block$;',
    'UPDATE widgets SET label = \'new\';',
    'DELETE FROM widgets;',
    'UPDATE widgets SET label = \'new\' WHERE label IS NULL;',
    'ALTER TABLE widgets RENAME COLUMN label TO title;',
    'ALTER INDEX widgets_idx RENAME TO widgets_new_idx;',
    'TRUNCATE widgets;',
    'CLUSTER widgets USING widgets_idx;',
    'CREATE TABLE copied AS SELECT * FROM widgets;',
  ])('requires a window for blocking or rewriting SQL: %s', (sql) => {
    expect(detectMigrationReleaseClass(sql)).toBe('window');
  });

  it('ends line comments at a bare carriage return and rejects a weaker declaration', () => {
    const sql = `ALTER TABLE t ADD COLUMN c integer; -- note${String.fromCharCode(13)}DROP TABLE widgets;`;
    expect(detectMigrationReleaseClass(sql)).toBe('window');
    const root = fixture({ '0197_widgets.sql': sql }, { '0197_widgets.sql': { class: 'additive-safe' } });
    expect(lintMigrationReleaseClasses(root)).toEqual([expect.stringContaining('weaker than minimum window')]);
  });

  it.each([
    '/* /*/ ... -- */ */ DROP TABLE big;',
    'ALTER TABLE widgets ADD COLUMN label text; /* /*/ -- */ */ DROP TABLE big;',
  ])('rejects overlapping nested block comment openers and weaker declarations: %s', (sql) => {
    expect(detectMigrationReleaseClass(sql)).toBe('unknown-needs-review');
    const root = fixture({ '0197_widgets.sql': sql }, { '0197_widgets.sql': { class: 'additive-safe' } });
    expect(lintMigrationReleaseClasses(root)).toEqual([expect.stringContaining('weaker than minimum unknown-needs-review')]);
  });

  it('requires a window for a non-concurrent index on an existing table', () => {
    expect(detectMigrationReleaseClass('CREATE INDEX widgets_idx ON widgets (id);')).toBe('window');
  });

  it.each([
    'CREATE TABLE copied (id) AS (SELECT id FROM widgets);',
    'CREATE TABLE copied AS VALUES (1);',
    'CREATE TABLE copied AS WITH source AS (SELECT 1) SELECT * FROM source;',
    'CREATE TABLE copied (id) AS TABLE other;',
    'CREATE TABLE copied AS EXECUTE prepared_query(1);',
    'CREATE TABLE copied AS (SELECT id FROM widgets);',
  ])('requires a window for every top-level CREATE TABLE AS form: %s', (sql) => {
    expect(detectMigrationReleaseClass(sql)).toBe('window');
    const root = fixture({ '0197_widgets.sql': sql }, { '0197_widgets.sql': { class: 'additive-safe' } });
    expect(lintMigrationReleaseClasses(root)).toEqual([expect.stringContaining('weaker than minimum window')]);
  });

  it.each([
    'CREATE TABLE widgets (as_select text);',
    'CREATE TABLE widgets (label text DEFAULT CAST(\'value\' AS text));',
    'CREATE TABLE widgets ("label as select" text);',
  ])('ignores AS inside a plain table definition: %s', (sql) => {
    expect(detectMigrationReleaseClass(sql)).toBe('alone');
  });

  it.each([
    'CREATE TABLE widgets (id text) unexpected (label text);',
    'CREATE TABLE widgets (id text) (label text);',
    'CREATE TABLE widgets (id text));',
    'CREATE TABLE widgets ((id text);',
    'CREATE TABLE widgets ();',
    'CREATE TABLE widgets (id text) INHERITS (other);',
  ])('leaves unbalanced definitions and unrecognized trailing clauses unknown: %s', (sql) => {
    expect(detectMigrationReleaseClass(sql)).toBe('unknown-needs-review');
  });

  it('requires isolation for new-table migrations and accepts their local indexes', () => {
    expect(detectMigrationReleaseClass('CREATE TABLE widgets (id text PRIMARY KEY); CREATE INDEX widgets_idx ON widgets (id);')).toBe('alone');
  });

  it('does not treat an index preceding a table creation as an index on a fresh table', () => {
    expect(detectMigrationReleaseClass('CREATE INDEX widgets_idx ON widgets (id); CREATE TABLE widgets (id text);')).toBe('window');
  });

  it('does not assume IF NOT EXISTS creates a fresh table', () => {
    expect(detectMigrationReleaseClass('CREATE TABLE IF NOT EXISTS widgets (id text); CREATE INDEX widgets_idx ON widgets (id);')).toBe('unknown-needs-review');
  });

  it('does not conflate quoted relation names with schema-qualified names', () => {
    expect(detectMigrationReleaseClass('CREATE TABLE "sample.widgets" (id text); CREATE INDEX widgets_idx ON sample.widgets (id);')).toBe('window');
  });

  it('allows only a narrow nullable-column addition as additive-safe', () => {
    expect(detectMigrationReleaseClass('ALTER TABLE widgets ADD COLUMN label text;')).toBe('additive-safe');
  });

  it('does not read keywords or delimiters inside literals or comments as SQL', () => {
    expect(detectMigrationReleaseClass('-- DROP TABLE widgets;\nALTER /* DO $$ */ TABLE widgets ADD COLUMN "label" text;')).toBe('additive-safe');
    expect(detectMigrationReleaseClass('CREATE TABLE widgets (id text DEFAULT \'DROP TABLE other;\');')).toBe('alone');
  });

  it.each([
    'SELECT custom_operation();',
    'ALTER TABLE widgets ENABLE TRIGGER ALL;',
    'CREATE VIEW widget_view AS SELECT * FROM widgets;',
    '/* comment only */',
    '/* nested /* comment */ */ ALTER TABLE widgets ADD COLUMN label text;',
    'ALTER TABLE widgets ADD COLUMN label text; SELECT custom_operation();',
    'CREATE TABLE widgets (id text DEFAULT \'unterminated);',
  ])('never defaults unrecognized SQL to additive-safe: %s', (sql) => {
    expect(detectMigrationReleaseClass(sql)).toBe('unknown-needs-review');
  });

  it('keeps the minimum classification for every existing SQL file stable', () => {
    const snapshot: unknown = JSON.parse(readFileSync(join(import.meta.dirname, 'migration-release-classes.snapshot.json'), 'utf8'));
    expect(migrationReleaseMinimums(migrations)).toEqual(snapshot);
  });

  it('derives 0177 as window and 0189 as alone without filename overrides', () => {
    expect(detectMigrationReleaseClass(readFileSync(join(migrations, '0177_buyer_order_mail_index.sql'), 'utf8'))).toBe('window');
    expect(detectMigrationReleaseClass(readFileSync(join(migrations, '0189_buyer_conversations.sql'), 'utf8'))).toBe('alone');
  });
});

describe('migration release declarations', () => {
  it('fails an undeclared new migration', () => {
    const root = fixture({ '0197_widgets.sql': 'CREATE TABLE widgets (id text);' });
    expect(lintMigrationReleaseClasses(root)).toEqual(['0197_widgets.sql: missing release class']);
  });

  it('fails DROP declared additive-safe', () => {
    const root = fixture({ '0197_widgets.sql': 'DROP TABLE widgets;' }, { '0197_widgets.sql': { class: 'additive-safe' } });
    expect(lintMigrationReleaseClasses(root)).toEqual([expect.stringContaining('weaker than minimum window')]);
  });

  it('fails a non-concurrent index on an existing table declared additive-safe', () => {
    const root = fixture({ '0197_widgets.sql': 'CREATE INDEX widgets_idx ON widgets (id);' }, { '0197_widgets.sql': { class: 'additive-safe' } });
    expect(lintMigrationReleaseClasses(root)).toEqual([expect.stringContaining('weaker than minimum window')]);
  });

  it('fails declarations naming missing SQL files', () => {
    expect(lintMigrationReleaseClasses(fixture({}, { '0197_missing.sql': { class: 'alone' } }))).toEqual([
      '0197_missing.sql: declaration names a missing migration',
    ]);
  });

  it('requires historical unknowns to explicitly predate the rule', () => {
    const files = { '0000_legacy.sql': 'SELECT custom_operation();' };
    expect(lintMigrationReleaseClasses(fixture(files, { '0000_legacy.sql': { class: 'unknown-needs-review' } }))).toEqual([
      expect.stringContaining('requires historical: true'),
    ]);
    expect(lintMigrationReleaseClasses(fixture(files, { '0000_legacy.sql': { class: 'unknown-needs-review', historical: true } }))).toEqual([]);
  });

  it('does not let historical markers exempt future migrations or downgrade unknown SQL', () => {
    const files = { '0197_widgets.sql': 'SELECT custom_operation();' };
    expect(lintMigrationReleaseClasses(fixture(files, { '0197_widgets.sql': { class: 'unknown-needs-review', historical: true } }))).toEqual([
      expect.stringContaining('predating this rule'),
    ]);
    expect(lintMigrationReleaseClasses(fixture(files, { '0197_widgets.sql': { class: 'window' } }))).toEqual([
      expect.stringContaining('weaker than minimum unknown-needs-review'),
    ]);
    expect(lintMigrationReleaseClasses(fixture(files, { '0197_widgets.sql': { class: 'unknown-needs-review' } }))).toEqual([]);
  });

  it('rejects invalid class names and missing declaration files', () => {
    expect(() => lintMigrationReleaseClasses(fixture({}, { '0197_widgets.sql': { class: 'safe' } }))).toThrow();
    const root = fixture({ '0197_widgets.sql': 'CREATE TABLE widgets (id text);' });
    rmSync(join(root, 'release-classes.json'));
    expect(() => lintMigrationReleaseClasses(root)).toThrow();
  });

  it('allows a future unknown without a historical marker in directory assertions', () => {
    const root = fixture({
      '0196_legacy.sql': 'SELECT custom_operation();',
      '0197_widgets.sql': 'SELECT custom_operation();',
    }, {
      '0196_legacy.sql': { class: 'unknown-needs-review', historical: true },
      '0197_widgets.sql': { class: 'unknown-needs-review' },
    });
    expect(lintMigrationReleaseClasses(root)).toEqual([]);
    expectHistoricalMinimums(root);
  });

  it('allows future declarations stronger than their minimum in directory assertions', () => {
    const root = fixture({
      '0196_legacy.sql': 'CREATE TABLE legacy (id text);',
      '0197_widgets.sql': 'ALTER TABLE widgets ADD COLUMN label text;',
    }, {
      '0196_legacy.sql': { class: 'alone' },
      '0197_widgets.sql': { class: 'window' },
    });
    expect(lintMigrationReleaseClasses(root)).toEqual([]);
    expectHistoricalMinimums(root);
  });

  it('retains exact historical minimum assertions through prefix 0196', () => {
    const root = fixture({ '0196_legacy.sql': 'CREATE TABLE legacy (id text);' }, {
      '0196_legacy.sql': { class: 'window' },
    });
    expect(lintMigrationReleaseClasses(root)).toEqual([]);
    expect(() => expectHistoricalMinimums(root)).toThrow();
  });

  it('passes the whole current directory with every historical minimum declared', () => {
    expect(lintMigrationReleaseClasses(migrations)).toEqual([]);
    expectHistoricalMinimums(migrations);
  });

  it('wires validation only through package scripts and documents its limits', () => {
    const packageJson: { scripts: Record<string, string> } = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8'));
    expect(packageJson.scripts['migration-lint']).toContain('pnpm run migration-release-lint');
    expect(packageJson.scripts['migration-release-lint']).toBe('tsx scripts/migration-release-lint.ts');
    expect(packageJson.scripts['check']).toContain('pnpm run migration-lint');
    const tsconfig: { include: string[] } = JSON.parse(readFileSync(join(appRoot, 'tsconfig.json'), 'utf8'));
    expect(tsconfig.include).toContain('scripts/migration-release-lint.ts');
    const docs = readFileSync(join(appRoot, 'docs/migration-release-classes.md'), 'utf8');
    expect(docs).toContain('A declared class is NOT a proof and NOT an authorisation.');
    for (const file of ['migrate.ts', 'migration-runner.ts']) {
      expect(readFileSync(join(appRoot, 'adapters/db', file), 'utf8')).not.toMatch(/release-classes|migration-release/);
    }
  });
});
