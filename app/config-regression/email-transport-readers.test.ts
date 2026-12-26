import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { EMAIL_TRANSPORT_KEYS, ORGANIZATION_SECRET_GROUP } from '#core/domain/index.js';

const appRoot = join(import.meta.dirname, '..');
const sqlOwners = new Set([
  'adapters/db/organizations.ts',
  'adapters/db/workspace-email-source.ts',
  'adapters/db/workspace-payment-source.ts',
  'adapters/db/organization-stripe.ts',
  'adapters/db/repositories.ts',
  'adapters/db/marketing-repositories.ts',
  'adapters/db/furgonetka-settings.ts',
  'adapters/db/workspace-furgonetka-source.ts',
  'adapters/db/organization-storage.ts',
  'adapters/db/workspace-storage-source.ts',
]);
const literalOwners = new Set([
  'core/server/usecases/tenant-secrets.ts',
  'adapters/email/transactional-resolvers.ts',
  'adapters/email/marketing-credentials.ts',
]);
const privateInventoryOwners = new Set(['core/server/usecases/tenant-secrets.ts', 'core/server/usecases/deep-health.ts']);
const keys: ReadonlySet<string> = new Set(EMAIL_TRANSPORT_KEYS);

const tableName = (node: ts.Expression): string => ts.isIdentifier(node) ? node.text : ts.isPropertyAccessExpression(node) ? node.name.text : '';
const emailTable = (node: ts.Expression): boolean => /^(?:tenantSecrets|organizationSecrets|tenantSesSettings)$/.test(tableName(node));

const violations = (file: string, text: string): string[] => {
  const found: string[] = [];
  if (!sqlOwners.has(file) && /\b(?:from|join)\s+(?:"?\w+"?\.)?"?(?:tenant_secrets|organization_secrets|tenant_ses_settings)\b/i.test(text)) found.push('direct email SQL read');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const emailKeys = new Set(['EMAIL_TRANSPORT_KEYS']);
  const containsEmailKey = (node: ts.Node): boolean => {
    if (ts.isStringLiteralLike(node)) return keys.has(node.text);
    if (ts.isIdentifier(node)) return emailKeys.has(node.text);
    return ts.forEachChild(node, (child) => containsEmailKey(child) || undefined) === true;
  };
  const collectEmailKeys = (node: ts.Node): void => {
    if (ts.isImportSpecifier(node) && (node.propertyName ?? node.name).text === 'EMAIL_TRANSPORT_KEYS') emailKeys.add(node.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined && containsEmailKey(node.initializer)) emailKeys.add(node.name.text);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && containsEmailKey(node.expression.expression)) {
      for (const argument of node.arguments) {
        if (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) {
          for (const parameter of argument.parameters) if (ts.isIdentifier(parameter.name)) emailKeys.add(parameter.name.text);
        }
      }
    }
    if (ts.isForOfStatement(node) && containsEmailKey(node.expression) && ts.isVariableDeclarationList(node.initializer)) {
      for (const declaration of node.initializer.declarations) if (ts.isIdentifier(declaration.name)) emailKeys.add(declaration.name.text);
    }
    ts.forEachChild(node, collectEmailKeys);
  };
  let previousSize = -1;
  while (previousSize !== emailKeys.size) {
    previousSize = emailKeys.size;
    collectEmailKeys(source);
  }
  const visit = (node: ts.Node): void => {
    if (ts.isTemplateSpan(node) && emailTable(node.expression) && !sqlOwners.has(file)) found.push('direct email SQL read');
    if (!sqlOwners.has(file) && ts.isPropertyAccessExpression(node) && emailTable(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'query') found.push('direct email SQL read');
    if (!sqlOwners.has(file) && ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && /^(?:tenantSecrets|organizationSecrets|tenantSesSettings)$/.test(node.argumentExpression.text) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'query') found.push('direct email SQL read');
    if (ts.isStringLiteralLike(node) && keys.has(node.text) && !literalOwners.has(file)) found.push('email key outside bundle consumers');
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      if (['resolve', 'findByKey', 'findInheritedSecret'].includes(method) && node.arguments.some(containsEmailKey)) {
        found.push('per-key email read');
      }
      if (!privateInventoryOwners.has(file) && method === 'listByTenant' && /(?:tenantSecrets|secrets)$/.test(node.expression.expression.getText(source)) && /(?:ses\.|smtp\.|resend\.)/.test(text)) {
        found.push('email inventory used outside bundle');
      }
      if (method === 'findByTenant' && file === 'core/server/usecases/tenant-setup-readiness.ts') found.push('independent sender read');
      if (['from', 'leftJoin', 'innerJoin', 'rightJoin', 'fullJoin', 'crossJoin'].includes(method) && node.arguments.some(emailTable) && !sqlOwners.has(file)) {
        found.push('direct email SQL read');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
};

const runtimeFiles = (directory: string): string[] => readdirSync(join(appRoot, directory), { withFileTypes: true }).flatMap((entry) => {
  const file = `${directory}/${entry.name}`;
  if (entry.isDirectory()) return ['testing', 'node_modules'].includes(entry.name) ? [] : runtimeFiles(file);
  return /\.tsx?$/.test(file) && !/\.(?:test|d)\.tsx?$/.test(file) ? [file] : [];
});

describe('coherent email transport reads', () => {
  it('pins the exact organization email key set', () => {
    expect([...EMAIL_TRANSPORT_KEYS].sort()).toEqual(Object.entries(ORGANIZATION_SECRET_GROUP)
      .filter(([, group]) => group === 'email_transport').map(([key]) => key).sort());
  });

  it('keeps runtime credentials and sender reads behind the bundle seam', () => {
    const found = ['api', 'adapters', 'apps/server', 'core/server'].flatMap(runtimeFiles).flatMap((file) =>
      violations(file, readFileSync(join(appRoot, file), 'utf8')).map((violation) => `${file}: ${violation}`));
    expect(found).toEqual([]);
  });

  it('rejects per-key resolution even in an approved transport consumer', () => {
    expect(violations('adapters/email/transactional-resolvers.ts', 'resolver.resolve(tenantId, "smtp.password")')).toContain('per-key email read');
    expect(violations('adapters/email/transactional-resolvers.ts', 'reader.findInheritedSecret(tenantId, "smtp.host")')).toContain('per-key email read');
  });

  it.each([
    'for (const key of EMAIL_TRANSPORT_KEYS) resolver.resolve(tenantId, key)',
    'EMAIL_TRANSPORT_KEYS.map(key => resolver.resolve(tenantId, key))',
    'resolver.resolve(tenantId, EMAIL_TRANSPORT_KEYS[0])',
    'const key = EMAIL_TRANSPORT_KEYS[0]; resolver.resolve(tenantId, key)',
    'const key = "smtp.password"; resolver.resolve(tenantId, key)',
    'const original = "smtp.host"; const key = original; reader.findInheritedSecret(tenantId, key)',
    'import { EMAIL_TRANSPORT_KEYS as mailKeys } from "module"; for (const key of mailKeys) secrets.findByKey(tenantId, key)',
  ])('rejects indirect per-key reads in approved consumers: %s', (sample) => {
    expect(violations('adapters/email/transactional-resolvers.ts', sample)).toContain('per-key email read');
  });

  it.each([
    'db.query.tenantSecrets.findMany({ where: predicate })',
    'db.query.organizationSecrets.findFirst({ where: predicate })',
    'tx.query.tenantSesSettings.findFirst({ where: predicate })',
    'db.query["tenantSecrets"].findMany()',
  ])('rejects relational reads outside SQL owners: %s', (sample) => {
    expect(violations('adapters/db/new-reader.ts', sample)).toContain('direct email SQL read');
  });

  it('rejects raw inventory, SQL, and independent readiness sender reads', () => {
    expect(violations('core/server/usecases/new-reader.ts', 'secrets.listByTenant(tenantId); const key = "ses.region";')).toContain('email inventory used outside bundle');
    expect(violations('adapters/db/new-reader.ts', 'db.select().from(organizationSecrets)')).toContain('direct email SQL read');
    expect(violations('adapters/db/new-reader.ts', 'db.select().from(schema.tenantSecrets)')).toContain('direct email SQL read');
    expect(violations('adapters/db/new-reader.ts', 'db.select().from(tenants).leftJoin(schema.tenantSecrets, predicate)')).toContain('direct email SQL read');
    expect(violations('adapters/db/new-reader.ts', 'db.execute(sql`select * from "public"."tenant_secrets"`)')).toContain('direct email SQL read');
    expect(violations('adapters/db/new-reader.ts', 'db.execute(sql`select * from tenant_secrets`)')).toContain('direct email SQL read');
    expect(violations('adapters/db/new-reader.ts', 'db.execute(sql`select * from ${tenantSecrets}`)')).toContain('direct email SQL read');
    expect(violations('core/server/usecases/tenant-setup-readiness.ts', 'deps.sesSettings.findByTenant(tenantId)')).toContain('independent sender read');
  });
});
