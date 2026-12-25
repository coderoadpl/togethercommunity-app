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
const SQL_LOCK = /pg_(?:try_)?advisory_(?:xact_)?lock|\block table\b|\bfor (?:no key )?update\b|\bfor (?:key )?share\b/i;

const isFunction = (node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node);

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)
    ? unwrap(node.expression)
    : node;

const isTransactionCall = (node: ts.Node): node is ts.CallExpression & { expression: ts.PropertyAccessExpression } =>
  ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'transaction';

const takesLockItself = (node: ts.Node): boolean => {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'for') {
    const [strength] = node.arguments;
    return strength !== undefined && (!ts.isStringLiteral(strength) || ROW_LOCK_STRENGTH.test(strength.text));
  }
  return (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) && SQL_LOCK.test(node.text);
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

const returnedExpressions = (declaration: ts.Node): ts.Expression[] => {
  if (!isFunction(declaration) || declaration.body === undefined) return [];
  if (!ts.isBlock(declaration.body)) return [unwrap(declaration.body)];
  return declaration.body.statements.flatMap((statement) =>
    ts.isReturnStatement(statement) && statement.expression !== undefined ? [unwrap(statement.expression)] : []);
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

type Declaration = ts.VariableDeclaration | ts.FunctionDeclaration | ts.ParameterDeclaration;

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

  statesRequiredLevel(options: ts.Expression | undefined): boolean {
    if (options === undefined) return false;
    const value = unwrap(options);
    if (ts.isIdentifier(value)) {
      const declaration = this.resolve(value);
      return declaration !== undefined && ts.isVariableDeclaration(declaration) && this.statesRequiredLevel(declaration.initializer);
    }
    return ts.isObjectLiteralExpression(value) && value.properties.some((property) =>
      ts.isPropertyAssignment(property)
      && property.name.getText() === 'isolationLevel'
      && ts.isStringLiteral(property.initializer)
      && property.initializer.text === REQUIRED_LEVEL);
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
      ? returned.properties.find((property) => property.name?.getText() === access.name.text)
      : undefined);
    return methods.length > 0 && methods.every((method) => method !== undefined) ? methods.filter((method) => method !== undefined) : null;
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
    if (!ts.isCallExpression(value) || !ts.isIdentifier(value.expression)) return null;
    const declaration = this.resolve(value.expression);
    if (declaration === undefined || ts.isParameter(declaration)) return null;
    return ts.isVariableDeclaration(declaration) ? declaration.initializer ?? null : declaration;
  }

  private handsTransactionToCaller(work: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration): boolean {
    const [transaction] = work.parameters;
    if (transaction === undefined || !ts.isIdentifier(transaction.name)) return false;
    const visit = (node: ts.Node): boolean => {
      if (ts.isCallExpression(node)) {
        const callee = this.calledParameter(node.expression);
        if (callee !== undefined && callee !== transaction
          && node.arguments.some((argument) => this.carries(argument, transaction, new Set()))) return true;
      }
      return ts.forEachChild(node, (child) => visit(child) || undefined) ?? false;
    };
    return work.body !== undefined && visit(work.body);
  }

  private calledParameter(callee: ts.Expression): ts.ParameterDeclaration | undefined {
    if (ts.isPropertyAccessExpression(callee)) return this.calledParameter(callee.expression);
    const declaration = ts.isIdentifier(callee) ? this.resolve(callee) : undefined;
    return declaration !== undefined && ts.isParameter(declaration) ? declaration : undefined;
  }

  private carries(node: ts.Node, transaction: ts.ParameterDeclaration, visited: Set<ts.Node>): boolean {
    if (visited.has(node) || ts.isAwaitExpression(node)) return false;
    visited.add(node);
    if (ts.isIdentifier(node) && (isReference(node) || ts.isShorthandPropertyAssignment(node.parent))) {
      const declaration = this.resolve(node);
      if (declaration === transaction) return true;
      return declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined
        && this.carries(declaration.initializer, transaction, visited);
    }
    return ts.forEachChild(node, (child) => this.carries(child, transaction, visited) || undefined) ?? false;
  }

  private resolve(identifier: ts.Identifier): Declaration | undefined {
    for (let scope: ts.Node = identifier; ; scope = scope.parent) {
      if (isFunction(scope)) {
        const parameter = scope.parameters.find((candidate) => bindsName(candidate.name, identifier.text));
        if (parameter !== undefined) return parameter;
      }
      const declaration = declarationIn(statementsOf(scope), identifier.text);
      if (declaration !== undefined) return declaration;
      if (ts.isSourceFile(scope)) return this.imported(scope, identifier.text);
    }
  }

  private imported(sourceFile: ts.SourceFile, name: string): Declaration | undefined {
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
      const binding = bindings.elements.find((element) => element.name.text === name);
      if (binding === undefined) continue;
      return this.exported(sourceFile.fileName, statement.moduleSpecifier.text, (binding.propertyName ?? binding.name).text);
    }
    return undefined;
  }

  private exported(from: string, specifier: string, name: string): Declaration | undefined {
    const target = this.files.get(posix.join(posix.dirname(from), specifier.replace(/\.js$/, '.ts')));
    if (target === undefined) return undefined;
    const declaration = declarationIn(target.statements, name);
    if (declaration !== undefined) return declaration;
    for (const statement of target.statements) {
      if (!ts.isExportDeclaration(statement) || statement.moduleSpecifier === undefined || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const clause = statement.exportClause;
      const forwarded = clause === undefined ? name : ts.isNamedExports(clause)
        ? clause.elements.filter((element) => element.name.text === name).map((element) => (element.propertyName ?? element.name).text)[0]
        : undefined;
      const found = forwarded === undefined ? undefined : this.exported(target.fileName, statement.moduleSpecifier.text, forwarded);
      if (found !== undefined) return found;
    }
    return undefined;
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
    if (graph.statesRequiredLevel(call.arguments[1])) continue;
    const subject = `${posix.basename(file)}#${ownerOf(call)}`;
    if (exceptions[subject] !== undefined) {
      usedExceptions.add(subject);
      continue;
    }
    const line = call.getSourceFile().getLineAndCharacterOfPosition(call.getStart()).line + 1;
    violations.push(`${file}:${String(line)} ${subject} ${reason} and must state { isolationLevel: '${REQUIRED_LEVEL}' }`);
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
