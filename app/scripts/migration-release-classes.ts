import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const releaseClassSchema = z.enum(['additive-safe', 'alone', 'window', 'unknown-needs-review']);
type ReleaseClass = z.infer<typeof releaseClassSchema>;
const declarationSchema = z.record(z.object({
  class: releaseClassSchema,
  historical: z.literal(true).optional(),
}).strict());
const classStrength: Record<ReleaseClass, number> = {
  'additive-safe': 0,
  alone: 1,
  window: 2,
  'unknown-needs-review': 3,
};
const historicalLastPrefix = 196;
const identifier = String.raw`(?:[a-z_][a-z0-9_$]*|"(?:[^"]|"")+")`;
const relation = `${identifier}(?: \\. ${identifier})?`;
const createTable = new RegExp(`^create table (${relation}) \\( `);
const createIndex = new RegExp(`^create (?:unique )?index (concurrently )?${relation} on (?:only )?(${relation}) \\(`);
const nullableColumn = new RegExp(`^alter table ${relation} add (?:column )?${identifier} (?:text|boolean|integer|bigint|jsonb|uuid|timestamptz|timestamp(?: with(?:out)? time zone)?)(?: null)?$`);
const enumType = new RegExp(`^create type ${relation} as enum \\( (?:'\\?'(?: , '\\?')*) \\)$`);

const sqlStatements = (sql: string): string[] | undefined => {
  const token = /\s+|--[^\r\n]*|\/\*[\s\S]*?\*\/|[eE]'(?:''|\\.|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|(?<dollar>\$(?:[a-zA-Z_][a-zA-Z0-9_]*)?\$)[\s\S]*?\k<dollar>|[a-zA-Z_][a-zA-Z0-9_$]*|[0-9]+|[^\s]/gy;
  const statements: string[] = [];
  let words: string[] = [];
  let offset = 0;
  while (offset < sql.length) {
    token.lastIndex = offset;
    const match = token.exec(sql);
    if (match === null) return undefined;
    const value = match[0];
    offset = token.lastIndex;
    if (/^\s|^--/.test(value)) continue;
    if (value.startsWith('/*')) {
      if (value.indexOf('/*', 2) !== -1) return undefined;
      continue;
    }
    if (value === "'" || value === '"' || value === '$' || value === '/' || value === '\\') return undefined;
    if (value === ';') {
      if (words.length > 0) statements.push(words.join(' '));
      words = [];
    } else if (value.startsWith("'") || /^[eE]'|^\$/.test(value)) {
      words.push("'?'");
    } else {
      words.push(value.startsWith('"') ? value : value.toLowerCase());
    }
  }
  if (words.length > 0) statements.push(words.join(' '));
  return statements;
};

const tableStatementClass = (statement: string, newTables: Set<string>): ReleaseClass => {
  let depth = 0;
  let lists = 0;
  let definitionEnd = -1;
  for (const match of statement.matchAll(/"(?:[^"]|"")*"|'\?'|[a-z_][a-z0-9_$]*|[()]/g)) {
    const value = match[0];
    if (value === 'as' && depth === 0) return 'window';
    if (value === '(') {
      if (depth === 0) lists++;
      depth++;
    } else if (value === ')') {
      depth--;
      if (depth < 0) return 'unknown-needs-review';
      if (depth === 0) definitionEnd = match.index;
    }
  }
  const header = createTable.exec(statement);
  const table = header?.[1];
  if (header === null || table === undefined || depth !== 0 || lists !== 1
    || definitionEnd !== statement.length - 1 || header[0].length >= definitionEnd) return 'unknown-needs-review';
  newTables.add(table);
  return 'alone';
};

const statementClass = (statement: string, newTables: Set<string>): ReleaseClass => {
  if (/^(?:drop|truncate|lock|do|update|delete|cluster|reindex)\b|^vacuum full\b/.test(statement)) return 'window';
  if (/^alter\b/.test(statement) && /\brename\b/.test(statement)) return 'window';
  if (/^alter table\b/.test(statement) && /\b(?:drop|type|set not null|set data type|set tablespace|set access method|set logged|set unlogged|attach|detach|default|generated)\b/.test(statement)) return 'window';
  if (/^create table\b/.test(statement)) return tableStatementClass(statement, newTables);

  const index = createIndex.exec(statement);
  if (index !== null && index[2] !== undefined) {
    if (index[1] !== undefined) return 'alone';
    return newTables.has(index[2]) ? 'additive-safe' : 'window';
  }
  if (nullableColumn.test(statement)) return 'additive-safe';
  if (enumType.test(statement)) return 'alone';
  return 'unknown-needs-review';
};

export const detectMigrationReleaseClass = (sql: string): ReleaseClass => {
  const statements = sqlStatements(sql);
  if (statements === undefined || statements.length === 0) return 'unknown-needs-review';
  const newTables = new Set<string>();
  let minimum: ReleaseClass = 'additive-safe';
  for (const statement of statements) {
    const detected = statementClass(statement, newTables);
    if (classStrength[detected] > classStrength[minimum]) minimum = detected;
  }
  return minimum;
};

export const migrationReleaseMinimums = (directory: string): Record<string, ReleaseClass> =>
  Object.fromEntries(readdirSync(directory).filter((file) => file.endsWith('.sql')).sort().map((file) => [
    file,
    detectMigrationReleaseClass(readFileSync(join(directory, file), 'utf8')),
  ]));

export const lintMigrationReleaseClasses = (directory: string): string[] => {
  const minimums = migrationReleaseMinimums(directory);
  const declarations = declarationSchema.parse(JSON.parse(readFileSync(join(directory, 'release-classes.json'), 'utf8')));
  const problems: string[] = [];
  for (const [file, minimum] of Object.entries(minimums)) {
    const declaration = declarations[file];
    if (declaration === undefined) {
      problems.push(`${file}: missing release class`);
      continue;
    }
    if (classStrength[declaration.class] < classStrength[minimum]) {
      problems.push(`${file}: declared ${declaration.class} is weaker than minimum ${minimum}`);
    }
    const historical = /^\d{4}_/.test(file) && Number(file.slice(0, 4)) <= historicalLastPrefix;
    if (minimum === 'unknown-needs-review' && historical && declaration.historical !== true) {
      problems.push(`${file}: historical unknown requires historical: true`);
    }
    if (declaration.historical === true && (!historical || declaration.class !== 'unknown-needs-review')) {
      problems.push(`${file}: historical marker is only for unknown migrations predating this rule`);
    }
  }
  for (const file of Object.keys(declarations)) {
    if (!Object.hasOwn(minimums, file)) problems.push(`${file}: declaration names a missing migration`);
  }
  return problems;
};
