import { readFileSync, readdirSync } from 'node:fs';
import { join, posix, relative } from 'node:path';
import ts from 'typescript';

export interface LockIsolationSource {
  file: string;
  source: string;
}

export interface LockIsolationAudit {
  openings: number;
  lockTakers: number;
  violations: string[];
  staleExceptions: string[];
}

const REQUIRED_LEVEL = 'read committed';
const REPLACEABLE_LEVEL = ' as a literal after every spread, computed or repeated member, in place or in a constant declared `as const` without a type annotation';

export const LOCK_ISOLATION_EXCEPTIONS: Readonly<Record<string, string>> = {
  'backfill-erased-addresses.ts#createErasedAddressBackfillRepository.readSnapshot':
    'hands its caller two reads of one read-only REPEATABLE READ snapshot and takes no lock',
  'entitlement-subjects.ts#createEntitlementSubjectReader.readInSnapshot':
    'hands its caller reads of one read-only REPEATABLE READ snapshot and takes no lock',
  'marketing-contact-audience.ts#createMarketingContactAudienceRepository.createSnapshot':
    'copies an audience from one REPEATABLE READ snapshot; a change of the locked campaign fails it instead of being read',
  'marketing-contact-campaign-transactions.ts#createMarketingContactCampaignTransaction.schedule':
    'schedules from one REPEATABLE READ snapshot and answers the serialization failure of a concurrent campaign change with a conflict',
  'repositories.ts#createTenantSecretRepository.upsertMany':
    'states READ COMMITTED exactly when it takes the workspace row lock',
};

const ROW_LOCK_STRENGTH = /^(?:no key update|update|key share|share)$/;
const ADVISORY_LOCK = /pg_(?:try_)?advisory_(?:xact_)?lock/i;
const SQL_ROW_LOCK = /\bfor\s+(?:(?:no\s+key\s+)?update|(?:key\s+)?share)\b/i;
const TABLE_LOCK_WITH_KEYWORD = /\block\s+table\b/i;
const TABLE_LOCK_WITH_MODE =
  /\block\b[^;]*?\bin\s+(?:access\s+share|row\s+share|row\s+exclusive|share\s+update\s+exclusive|share|share\s+row\s+exclusive|exclusive|access\s+exclusive)\s+mode\b/i;
const SQL_IDENTIFIER = String.raw`(?:(?:u&)?"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{M}\p{N}_$]*)`;
const SQL_NAME = String.raw`${SQL_IDENTIFIER}(?:\s*\.\s*${SQL_IDENTIFIER})*`;
const SQL_RELATION = String.raw`(?:only\s*\(\s*${SQL_NAME}\s*\)|(?:only\b\s*)?${SQL_NAME}(?:\s*\*)?)`;
const BARE_TABLE_LOCK = new RegExp(
  String.raw`(?:^|;)\s*lock\b\s*${SQL_RELATION}(?:\s*,\s*${SQL_RELATION})*(?:\s*\bnowait)?\s*(?:;|$)`, 'iu');
const SQL_LOCKS = [ADVISORY_LOCK, SQL_ROW_LOCK, TABLE_LOCK_WITH_KEYWORD, TABLE_LOCK_WITH_MODE];
const SQL_RUNNERS: ReadonlySet<string> = new Set(['execute', 'query', 'raw']);
const blockComment = (nested: string): string => String.raw`/\*(?:${nested}(?!/\*|\*/)[\s\S])*\*/`;
const SQL_COMMENT = new RegExp(String.raw`${blockComment(`${blockComment('')}|`)}|--[^\n]*`, 'g');
const INTERPOLATIONS = ['interpolated', ' interpolated '];

const takesSqlLock = (text: string, locks: readonly RegExp[]): boolean =>
  [text, text.replace(SQL_COMMENT, ' ')].some((sql) => locks.some((lock) => lock.test(sql)));

const memberName = (member: ts.ObjectLiteralElementLike): string | undefined =>
  member.name !== undefined && (ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name)) ? member.name.text : undefined;

type Wrapper = ts.AsExpression | ts.ParenthesizedExpression | ts.SatisfiesExpression | ts.NonNullExpression;

const isWrapper = (node: ts.Node): node is Wrapper =>
  ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node);

const unwrap = (node: ts.Expression): ts.Expression => isWrapper(node) ? unwrap(node.expression) : node;

const isWrittenAsStatement = ({ parent }: ts.Node): boolean =>
  isWrapper(parent) ? isWrittenAsStatement(parent) : ts.isTaggedTemplateExpression(parent) || ts.isVariableDeclaration(parent)
  || (ts.isPropertyAssignment(parent) && memberName(parent) === 'text')
  || (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression) && SQL_RUNNERS.has(parent.expression.name.text));

const sqlLocksIn = (node: ts.Node): readonly RegExp[] => isWrittenAsStatement(node) ? [...SQL_LOCKS, BARE_TABLE_LOCK] : SQL_LOCKS;

const isFunction = (node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node);

const isTransactionCall = (node: ts.Node): node is ts.CallExpression & { expression: ts.PropertyAccessExpression } =>
  ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'transaction';

const takesLockItself = (node: ts.Node): boolean => {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'for') {
    const [strength] = node.arguments;
    return strength !== undefined && (!ts.isStringLiteral(strength) || ROW_LOCK_STRENGTH.test(strength.text));
  }
  if (ts.isTemplateExpression(node)) {
    const pieces = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
    return INTERPOLATIONS.some((interpolation) => takesSqlLock(pieces.join(interpolation), sqlLocksIn(node)));
  }
  return ts.isStringLiteralLike(node) && takesSqlLock(node.text, sqlLocksIn(node));
};

const isReference = (node: ts.Identifier): boolean => {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node;
  if (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)) return parent.initializer === node;
  return !ts.isFunctionDeclaration(parent) && !ts.isMethodDeclaration(parent);
};

const bindsName = (name: ts.BindingName, wanted: string): boolean =>
  ts.isIdentifier(name)
    ? name.text === wanted
    : name.elements.some((element) => ts.isBindingElement(element) && bindsName(element.name, wanted));

const statementsOf = (node: ts.Node): readonly ts.Statement[] =>
  ts.isSourceFile(node) || ts.isBlock(node) || ts.isCaseOrDefaultClause(node) ? node.statements : [];

const declarationIn = (statements: readonly ts.Statement[], name: string): ts.VariableDeclaration | ts.FunctionDeclaration | undefined => {
  for (const statement of statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
    if (!ts.isVariableStatement(statement)) continue;
    const variable = statement.declarationList.declarations.find((declaration) => bindsName(declaration.name, name));
    if (variable !== undefined) return variable;
  }
  return undefined;
};

const loopVariable = (scope: ts.Node, name: string): ts.VariableDeclaration | undefined =>
  (ts.isForOfStatement(scope) || ts.isForInStatement(scope) || ts.isForStatement(scope))
    && scope.initializer !== undefined && ts.isVariableDeclarationList(scope.initializer)
    ? scope.initializer.declarations.find((declaration) => bindsName(declaration.name, name))
    : undefined;

const valueSourceOf = (declaration: ts.VariableDeclaration): ts.Expression | undefined =>
  ts.isForOfStatement(declaration.parent.parent) ? declaration.parent.parent.expression : declaration.initializer;

const memberValue = (member: ts.ObjectLiteralElementLike): ts.Expression[] => {
  if (ts.isPropertyAssignment(member)) return [member.initializer];
  if (ts.isShorthandPropertyAssignment(member)) return [member.name];
  return ts.isSpreadAssignment(member) ? [member.expression] : [];
};

const alternativesOf = (expression: ts.Expression): ts.Expression[] => {
  const value = unwrap(expression);
  return ts.isConditionalExpression(value) ? [value.whenTrue, value.whenFalse].flatMap(alternativesOf) : [value];
};

const returnedExpressions = (declaration: ts.Node): ts.Expression[] => {
  if (!isFunction(declaration) || declaration.body === undefined) return [];
  if (!ts.isBlock(declaration.body)) return alternativesOf(declaration.body);
  const returned: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (isFunction(node)) return;
    if (ts.isReturnStatement(node) && node.expression !== undefined) returned.push(...alternativesOf(node.expression));
    ts.forEachChild(node, visit);
  };
  visit(declaration.body);
  return returned;
};

const decidingMember = (object: ts.ObjectLiteralExpression, name: string): ts.ObjectLiteralElementLike | undefined =>
  object.properties.findLast((member) => memberName(member) === undefined || memberName(member) === name);

const setsRequiredLevel = (member: ts.ObjectLiteralElementLike | undefined): boolean => {
  if (member === undefined || !ts.isPropertyAssignment(member) || memberName(member) !== 'isolationLevel') return false;
  const value = unwrap(member.initializer);
  return ts.isStringLiteralLike(value) && value.text === REQUIRED_LEVEL;
};

const ownerOf = (node: ts.Node): string => {
  const names: string[] = [];
  for (let current = node.parent; !ts.isSourceFile(current); current = current.parent) {
    if (ts.isPropertyAssignment(current) || ts.isMethodDeclaration(current)) names.unshift(current.name.getText());
    if (ts.isFunctionDeclaration(current) && current.name !== undefined) names.unshift(current.name.text);
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name) && ts.isSourceFile(current.parent.parent.parent)) {
      names.unshift(current.name.text);
    }
  }
  return names.join('.');
};

type Declaration = ts.VariableDeclaration | ts.FunctionDeclaration | ts.ParameterDeclaration | ts.SourceFile;

const isConstAssertion = (expression: ts.Expression): boolean => {
  if (ts.isParenthesizedExpression(expression) || ts.isSatisfiesExpression(expression)) return isConstAssertion(expression.expression);
  return ts.isAsExpression(expression) && ts.isConstTypeReference(expression.type);
};

const isNamedConstant = (declaration: ts.VariableDeclaration): boolean =>
  ts.isVariableDeclarationList(declaration.parent) && (declaration.parent.flags & ts.NodeFlags.Const) !== 0
  && declaration.type === undefined && declaration.initializer !== undefined && isConstAssertion(declaration.initializer);

type StatedLevel = 'required' | 'replaceable' | 'other';

class LockGraph {
  private readonly files: ReadonlyMap<string, ts.SourceFile>;

  constructor(sources: readonly LockIsolationSource[]) {
    this.files = new Map(sources.map(({ file, source }) =>
      [file, ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)]));
  }

  openings(): Array<{ call: ts.CallExpression; file: string }> {
    const found: Array<{ call: ts.CallExpression; file: string }> = [];
    for (const [file, sourceFile] of this.files) {
      const visit = (node: ts.Node): void => {
        if (isTransactionCall(node) && !this.isSavepoint(node)) found.push({ call: node, file });
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
    return found;
  }

  statedLevel(options: ts.Expression | undefined): StatedLevel {
    if (options === undefined) return 'other';
    const value = unwrap(options);
    if (ts.isIdentifier(value) || ts.isPropertyAccessExpression(value)) {
      const declaration = this.declarationOf(value);
      if (declaration === undefined || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return 'other';
      const level = this.statedLevel(declaration.initializer);
      return level === 'required' && !isNamedConstant(declaration) ? 'replaceable' : level;
    }
    if (!ts.isObjectLiteralExpression(value)) return 'other';
    if (setsRequiredLevel(decidingMember(value, 'isolationLevel'))) return 'required';
    return value.properties.some(setsRequiredLevel) ? 'replaceable' : 'other';
  }

  reasonToState(opening: ts.CallExpression): string | null {
    const [work] = opening.arguments;
    if (work === undefined) return null;
    if (this.takesLock(work, new Set())) return 'takes a lock';
    if (!isFunction(work)) return 'runs work this check cannot follow';
    return this.handsTransactionToCaller(work) ? 'hands its transaction to work this check cannot follow' : null;
  }

  private isSavepoint(call: ts.CallExpression & { expression: ts.PropertyAccessExpression }): boolean {
    const receiver = call.expression.expression;
    if (!ts.isIdentifier(receiver)) return false;
    const declaration = this.resolve(receiver);
    return declaration !== undefined && ts.isParameter(declaration)
      && isTransactionCall(declaration.parent.parent) && declaration.parent.parent.arguments[0] === declaration.parent;
  }

  private takesLock(node: ts.Node, visited: Set<ts.Node>): boolean {
    if (visited.has(node) || ts.isTypeNode(node)) return false;
    visited.add(node);
    if (takesLockItself(node)) return true;
    if (ts.isPropertyAccessExpression(node)) {
      const exported = this.namespaceMember(node);
      if (exported !== undefined) return this.takesLock(this.repositoryFactory(exported) ?? exported, visited);
      const methods = this.repositoryMethods(node);
      if (methods !== null) return methods.some((method) => this.takesLock(method, visited)) || this.argumentsTakeLock(node.expression, visited);
    }
    if (ts.isVariableDeclaration(node) && this.repositoryFactory(node) !== null) return this.argumentsTakeLock(node.initializer, visited);
    if (ts.isIdentifier(node) && isReference(node)) {
      const declaration = this.resolve(node);
      if (declaration !== undefined && !ts.isParameter(declaration)
        && this.takesLock(this.repositoryFactory(declaration) ?? declaration, visited)) return true;
    }
    return ts.forEachChild(node, (child) => this.takesLock(child, visited) || undefined) ?? false;
  }

  private argumentsTakeLock(construction: ts.Expression | undefined, visited: Set<ts.Node>): boolean {
    const target = construction === undefined ? undefined : unwrap(construction);
    return target !== undefined && ts.isCallExpression(target) && target.arguments.some((argument) => this.takesLock(argument, visited));
  }

  private repositoryFactory(declaration: ts.Node): ts.Node | null {
    if (!ts.isVariableDeclaration(declaration) || declaration.initializer === undefined) return null;
    if (!ts.isCallExpression(unwrap(declaration.initializer))) return null;
    const factory = this.factoryOf(declaration.initializer);
    return factory !== null && returnedExpressions(factory).some(ts.isObjectLiteralExpression) ? factory : null;
  }

  private repositoryMethods(access: ts.PropertyAccessExpression): ts.Node[] | null {
    const factory = this.factoryOf(access.expression);
    if (factory === null) return null;
    const methods = returnedExpressions(factory).map((returned) => ts.isObjectLiteralExpression(returned)
      ? decidingMember(returned, access.name.text)
      : undefined);
    return methods.length > 0 && methods.every((method) => method !== undefined && memberName(method) !== undefined)
      ? methods.filter((method) => method !== undefined)
      : null;
  }

  private factoryOf(expression: ts.Expression): ts.Node | null {
    const value = unwrap(expression);
    if (ts.isIdentifier(value)) {
      const declaration = this.resolve(value);
      return declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined
        && ts.isCallExpression(unwrap(declaration.initializer))
        ? this.factoryOf(declaration.initializer)
        : null;
    }
    if (!ts.isCallExpression(value)) return null;
    const declaration = this.declarationOf(value.expression);
    if (declaration === undefined || ts.isParameter(declaration) || ts.isSourceFile(declaration)) return null;
    return ts.isVariableDeclaration(declaration) ? declaration.initializer ?? null : declaration;
  }

  private handsTransactionToCaller(work: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration): boolean {
    const transactions = new Set<ts.Node>(work.parameters.slice(0, 1));
    const visit = (node: ts.Node): boolean => {
      if (isTransactionCall(node) && this.isSavepoint(node)) {
        const [savepointWork] = node.arguments;
        if (savepointWork === undefined || !isFunction(savepointWork)) return true;
        savepointWork.parameters.slice(0, 1).forEach((savepoint) => transactions.add(savepoint));
      }
      if (ts.isCallExpression(node)
        && this.parametersBehind(node.expression).some((callee) => !transactions.has(callee))
        && node.arguments.some((argument) => this.carries(argument, transactions, new Set()))) return true;
      return ts.forEachChild(node, (child) => visit(child) || undefined) ?? false;
    };
    return work.body !== undefined && visit(work.body);
  }

  private parametersBehind(callee: ts.Expression, visited = new Set<ts.Node>()): ts.ParameterDeclaration[] {
    const value = unwrap(callee);
    if (visited.has(value)) return [];
    visited.add(value);
    if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value) || ts.isCallExpression(value)) {
      return this.parametersBehind(value.expression, visited);
    }
    if (ts.isConditionalExpression(value)) return [value.whenTrue, value.whenFalse].flatMap((branch) => this.parametersBehind(branch, visited));
    if (ts.isBinaryExpression(value)) return [value.left, value.right].flatMap((side) => this.parametersBehind(side, visited));
    if (ts.isObjectLiteralExpression(value)) return value.properties.flatMap(memberValue).flatMap((member) => this.parametersBehind(member, visited));
    if (ts.isArrayLiteralExpression(value)) return value.elements.flatMap((element) => this.parametersBehind(element, visited));
    const declaration = ts.isIdentifier(value) ? this.resolve(value) : undefined;
    if (declaration === undefined) return [];
    if (ts.isParameter(declaration)) return [declaration];
    const source = ts.isVariableDeclaration(declaration) ? valueSourceOf(declaration) : undefined;
    return source === undefined ? [] : this.parametersBehind(source, visited);
  }

  private carries(node: ts.Node, transactions: ReadonlySet<ts.Node>, visited: Set<ts.Node>): boolean {
    if (visited.has(node) || ts.isAwaitExpression(node)) return false;
    visited.add(node);
    if (ts.isIdentifier(node) && (isReference(node) || ts.isShorthandPropertyAssignment(node.parent))) {
      const declaration = this.resolve(node);
      if (declaration !== undefined && transactions.has(declaration)) return true;
      return declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined
        && this.carries(declaration.initializer, transactions, visited);
    }
    return ts.forEachChild(node, (child) => this.carries(child, transactions, visited) || undefined) ?? false;
  }

  private declarationOf(expression: ts.Expression): Declaration | undefined {
    if (ts.isIdentifier(expression)) return this.resolve(expression);
    return ts.isPropertyAccessExpression(expression) ? this.namespaceMember(expression) : undefined;
  }

  private namespaceMember(access: ts.PropertyAccessExpression): Declaration | undefined {
    const namespace = this.declarationOf(access.expression);
    return namespace !== undefined && ts.isSourceFile(namespace) ? this.exportedBy(namespace, access.name.text) : undefined;
  }

  private resolve(identifier: ts.Identifier): Declaration | undefined {
    for (let scope: ts.Node = identifier; ; scope = scope.parent) {
      if (isFunction(scope)) {
        const parameter = scope.parameters.find((candidate) => bindsName(candidate.name, identifier.text));
        if (parameter !== undefined) return parameter;
      }
      const declaration = loopVariable(scope, identifier.text) ?? declarationIn(statementsOf(scope), identifier.text);
      if (declaration !== undefined) return declaration;
      if (ts.isSourceFile(scope)) return this.imported(scope, identifier.text);
    }
  }

  private imported(sourceFile: ts.SourceFile, name: string): Declaration | undefined {
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const bindings = statement.importClause?.namedBindings;
      const module = this.module(sourceFile.fileName, statement.moduleSpecifier);
      if (bindings === undefined || module === undefined) continue;
      if (ts.isNamespaceImport(bindings)) {
        if (bindings.name.text === name) return module;
        continue;
      }
      const binding = bindings.elements.find((element) => element.name.text === name);
      if (binding !== undefined) return this.exportedBy(module, (binding.propertyName ?? binding.name).text);
    }
    return undefined;
  }

  private module(from: string, specifier: ts.Expression | undefined): ts.SourceFile | undefined {
    if (specifier === undefined || !ts.isStringLiteral(specifier)) return undefined;
    const path = specifier.text.startsWith('#') ? specifier.text.slice(1) : posix.join(posix.dirname(from), specifier.text);
    return this.files.get(path.replace(/\.js$/, '.ts'));
  }

  private exportedBy(module: ts.SourceFile, name: string): Declaration | undefined {
    const declaration = declarationIn(module.statements, name);
    if (declaration !== undefined) return declaration;
    for (const statement of module.statements) {
      if (!ts.isExportDeclaration(statement)) continue;
      const found = this.forwarded(module, statement, name);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  private forwarded(module: ts.SourceFile, { exportClause, moduleSpecifier }: ts.ExportDeclaration, name: string): Declaration | undefined {
    const source = this.module(module.fileName, moduleSpecifier);
    if (exportClause === undefined) return source && this.exportedBy(source, name);
    if (ts.isNamespaceExport(exportClause)) return exportClause.name.text === name ? source : undefined;
    const element = exportClause.elements.find((candidate) => candidate.name.text === name);
    if (element === undefined) return undefined;
    const original = (element.propertyName ?? element.name).text;
    if (moduleSpecifier !== undefined) return source && this.exportedBy(source, original);
    return declarationIn(module.statements, original) ?? this.imported(module, original);
  }
}

export const auditLockIsolation = (
  sources: readonly LockIsolationSource[],
  exceptions: Readonly<Record<string, string>> = LOCK_ISOLATION_EXCEPTIONS,
): LockIsolationAudit => {
  const graph = new LockGraph(sources);
  const openings = graph.openings();
  const usedExceptions = new Set<string>();
  const violations: string[] = [];
  let lockTakers = 0;
  for (const { call, file } of openings) {
    const reason = graph.reasonToState(call);
    if (reason === null) continue;
    lockTakers += 1;
    const level = graph.statedLevel(call.arguments[1]);
    if (level === 'required') continue;
    const subject = `${posix.basename(file)}#${ownerOf(call)}`;
    if (exceptions[subject] !== undefined) {
      usedExceptions.add(subject);
      continue;
    }
    const line = call.getSourceFile().getLineAndCharacterOfPosition(call.getStart()).line + 1;
    violations.push(`${file}:${String(line)} ${subject} ${reason} and must state { isolationLevel: '${REQUIRED_LEVEL}' }${level === 'replaceable' ? REPLACEABLE_LEVEL : ''}`);
  }
  return {
    openings: openings.length,
    lockTakers,
    violations,
    staleExceptions: Object.keys(exceptions).filter((subject) => !usedExceptions.has(subject)),
  };
};

const appRoot = join(import.meta.dirname, '..');

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path);
    return entry.name.endsWith('.ts') && !/\.(?:test|fixture|d)\.ts$/.test(entry.name) ? [path] : [];
  });

export const collectLockIsolationSources = (): LockIsolationSource[] =>
  ['adapters', 'apps/server/src', 'scripts'].flatMap((root) => sourceFiles(join(appRoot, root))).map((path) => ({
    file: relative(appRoot, path).replaceAll('\\', '/'),
    source: readFileSync(path, 'utf8'),
  }));
