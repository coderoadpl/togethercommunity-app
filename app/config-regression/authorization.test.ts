import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { ok, requiresVerifiedEmail, type Capability } from '../core/domain/index.js';
import { authorizeTenant } from '../core/server/index.js';
import { schedulerContext, snsWebhookContext } from '../apps/server/src/marketing-worker-context.js';
import { collectPermissionInventory } from '../scripts/permission-inventory.js';
import { collectRuntimeRoutes } from '../scripts/generate-route-table.mjs';
import {
  TENANT_SCOPE_EXCEPTIONS,
  auditTenantRepositoryScopes,
  collectTenantScopeSources,
} from '../scripts/tenant-scope-check.js';

const appRoot = join(import.meta.dirname, '..');
const coreServerRoot = join(appRoot, 'core', 'server');
const useCasesRoot = join(coreServerRoot, 'usecases');
const internalAppPath = join(appRoot, 'apps', 'server', 'src', 'internal-app.ts');
const compositionPath = join(appRoot, 'apps', 'server', 'src', 'composition.ts');
const exportedCtxUseCase = /export const (\w+)\s*=\s*(?:async\s*)?\(\s*(?:ctx:\s*Ctx|octx:\s*OrganizationCtx)\b/g;
const SCHEDULED_STEP_CAPABILITIES: readonly Capability[] = [
  'scheduler:dispatch',
  'marketing:campaign:dispatch',
  'marketing:message:send',
];
const repositoryAccess = /\bdeps(?:\.\w+)+\s*\(/;
const AUTH_ONLY: Record<string, string> = {
  'community-access.ts#requireActor': 'caller-supplied capability authorization utility',
  'community-access.ts#requireMemberOrStaff': 'caller-supplied capability authorization utility',
  'community-access.ts#requireUnbannedMember': 'caller-supplied capability authorization utility',
  'community-access.ts#requireTenant': 'caller-supplied capability authorization utility',
};

interface UseCaseSource {
  subject: string;
  body: string;
}

const collectUseCaseSources = (): UseCaseSource[] => {
  const found: UseCaseSource[] = [];
  for (const file of readdirSync(useCasesRoot).filter(
    (name) => name.endsWith('.ts') && !name.endsWith('.test.ts'),
  )) {
    const source = readFileSync(join(useCasesRoot, file), 'utf8');
    const matches = [...source.matchAll(exportedCtxUseCase)];
    matches.forEach((match, index) => {
      found.push({
        subject: `${file}#${match[1] ?? ''}`,
        body: source.slice(match.index, matches[index + 1]?.index ?? source.length),
      });
    });
  }
  return found;
};

const routeHandlersAfterIdentity = (): Array<{ subject: string; body: string }> => {
  const source = readFileSync(internalAppPath, 'utf8');
  const identityMiddleware = source.indexOf("app.use('/api/*'");
  const sourceFile = ts.createSourceFile(
    internalAppPath,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const found: Array<{ subject: string; body: string }> = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.expression.getText(sourceFile) === 'app'
      && ['get', 'post', 'put', 'patch', 'delete'].includes(node.expression.name.text)
      && node.getStart(sourceFile) > identityMiddleware
    ) {
      const handler = node.arguments.at(-1);
      if (handler !== undefined) {
        found.push({
          subject: `${node.expression.name.text.toUpperCase()} ${node.arguments[0]?.getText(sourceFile) ?? ''}`,
          body: handler.getText(sourceFile),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

const productionServerSources = (directory = coreServerRoot): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : productionServerSources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });

const calledPortMethods = (portMethods: ReadonlyMap<string, readonly string[]>): Set<string> => {
  const called = new Set<string>();
  for (const path of productionServerSources()) {
    const source = readFileSync(path, 'utf8');
    const sourceFile = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const dependedOn = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
        const [port, picked] = node.typeName.text === 'Pick' ? node.typeArguments ?? [] : [];
        if (port !== undefined && ts.isTypeReferenceNode(port) && ts.isIdentifier(port.typeName) && picked !== undefined) {
          const literals = ts.isUnionTypeNode(picked) ? picked.types : [picked];
          for (const literal of literals) {
            if (ts.isLiteralTypeNode(literal) && ts.isStringLiteral(literal.literal)) {
              dependedOn.add(`${port.typeName.text}.${literal.literal.text}`);
            }
          }
          return;
        }
        for (const method of portMethods.get(node.typeName.text) ?? []) dependedOn.add(`${node.typeName.text}.${method}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    for (const subject of dependedOn) {
      const method = subject.slice(subject.indexOf('.') + 1);
      if (new RegExp(`\\.${method}\\(`).test(source)) called.add(subject);
    }
  }
  return called;
};

describe('authorization fail-closed probes', () => {
  it('declares a closed capability for every real route and exported Ctx use-case', () => {
    const inventory = collectPermissionInventory();
    const runtimeRoutes = collectRuntimeRoutes().map(
      (route) => `${route.method} ${route.path}`,
    );
    expect(inventory.routes.map((row) => row.subject)).toEqual(runtimeRoutes);
    expect(inventory.routes.every((row) => row.capability !== null)).toBe(true);

    const useCases = collectUseCaseSources();
    expect(inventory.useCases.map((row) => row.subject).sort()).toEqual(
      useCases
        .filter((useCase) => !(useCase.subject in AUTH_ONLY))
        .map((useCase) => useCase.subject)
        .sort(),
    );
    expect(inventory.useCases.every((row) => row.capability !== null)).toBe(true);
  });

  it('requires one declared authorization capability for every exported Ctx use-case', () => {
    const inventory = new Map(
      collectPermissionInventory().useCases.map((row) => [row.subject, row.capability]),
    );
    const offenders = collectUseCaseSources()
      .filter((useCase) => !(useCase.subject in AUTH_ONLY) && !inventory.has(useCase.subject))
      .map((useCase) => useCase.subject);
    expect(offenders).toEqual([]);
  });

  it('keeps authentication-only and authorization-utility exceptions current', () => {
    const names = new Set(collectUseCaseSources().map((useCase) => useCase.subject));
    expect(Object.keys(AUTH_ONLY).filter((subject) => !names.has(subject))).toEqual([]);
  });

  it('requires authorization before an identity-middleware route reaches a repository directly', () => {
    const repositoryBacked = routeHandlersAfterIdentity()
      .filter((route) => repositoryAccess.test(route.body));
    expect(repositoryBacked.length).toBeGreaterThanOrEqual(2);
    const offenders = repositoryBacked
      .filter((route) => {
        const gate = route.body.search(/\bauthorize(?:RequiredTenant|Tenant)?\s*\(/);
        const repository = route.body.search(repositoryAccess);
        return gate === -1 || gate > repository;
      })
      .map((route) => route.subject);
    expect(offenders).toEqual([]);
  });

  it('authorizes the wired marketing scheduler context for every scheduled step', () => {
    const ctx = schedulerContext('tenant-1');
    for (const capability of SCHEDULED_STEP_CAPABILITIES) {
      expect(authorizeTenant(ctx, capability)).toEqual(ok('tenant-1'));
    }
    expect(authorizeTenant(snsWebhookContext('tenant-1'), 'webhook:process')).toEqual(ok('tenant-1'));
    expect(authorizeTenant(snsWebhookContext('tenant-1'), 'scheduler:dispatch').ok).toBe(false);
  });

  it('builds marketing worker contexts only through the capability-carrying helpers', () => {
    expect(readFileSync(compositionPath, 'utf8')).not.toMatch(/\bidentity:/);
  });

  it('covers every repository method with tenant scope or a justified platform exception', () => {
    const audit = auditTenantRepositoryScopes(collectTenantScopeSources());
    expect(audit.scoped.map((method) => method.subject)).toEqual(
      expect.arrayContaining([
        'ProductRepository.listByTenant',
        'MemberErasurePort.pseudonymize',
        'TenantSecretResolver.resolve',
        'UserDisplayReader.findDisplayNames',
      ]),
    );
    expect(audit.violations).toEqual([]);
    expect(audit.staleExceptions).toEqual([]);
    expect(audit.staleExcludedPorts).toEqual([]);
  });

  it('keeps every organization and account identity exception on a method that a core server module depends on and calls', () => {
    const audit = auditTenantRepositoryScopes(collectTenantScopeSources());
    const portMethods = new Map<string, string[]>();
    for (const method of audit.methods) portMethods.set(method.repository, [...portMethods.get(method.repository) ?? [], method.method]);
    const called = calledPortMethods(portMethods);
    const subjects = Object.keys(TENANT_SCOPE_EXCEPTIONS)
      .filter((subject) => subject.startsWith('Organization') || subject.startsWith('AccountIdentityReader.'));
    expect(subjects.length).toBeGreaterThanOrEqual(8);
    expect(subjects.filter((subject) => !called.has(subject))).toEqual([]);
  });

  it('rejects unscoped interface and type-alias ports in a standalone source', () => {
    const audit = auditTenantRepositoryScopes(
      [{
        file: 'synthetic.ts',
        source: `
          interface DeliberatelyUnscopedReader { findById(id: string): Promise<unknown>; }
          type DeliberatelyUnscopedRepository = { findById(id: string): Promise<unknown> };
        `,
      }],
      {},
      {},
    );
    expect(audit.violations.map((violation) => violation.subject)).toEqual(
      expect.arrayContaining([
        'DeliberatelyUnscopedReader.findById',
        'DeliberatelyUnscopedRepository.findById',
      ]),
    );
  });

  it('accepts required tenant object fields but rejects weak direct tenant parameters', () => {
    const audit = auditTenantRepositoryScopes(
      [{
        file: 'synthetic.ts',
        source: `
          interface ParameterShapesRepository {
            direct(tenantId: string): Promise<void>;
            object(input: { tenantId: string; id: string }): Promise<void>;
            nullableObject(input: { tenantId: string | null }): Promise<void>;
            optional(tenantId?: string): Promise<void>;
            nullable(tenantId: string | null): Promise<void>;
            optionalObject(input: { tenantId?: string }): Promise<void>;
          }
        `,
      }],
      {},
      {},
    );
    expect(audit.scoped.map((method) => method.method)).toEqual([
      'direct',
      'object',
    ]);
    expect(audit.violations.map((violation) => violation.method)).toEqual([
      'nullableObject',
      'optional',
      'nullable',
      'optionalObject',
    ]);
  });

  it('rejects adapter implementations that ignore their tenant parameter', () => {
    const audit = auditTenantRepositoryScopes(
      [{
        file: 'adapters/db/synthetic.ts',
        source: `
          const repository = {
            scoped: async (tenantId: string, id: string) => ({ tenantId, id }),
            ignored: async (_tenantId: string, id: string) => id,
          };
        `,
      }],
      {},
      {},
    );
    expect(audit.ignoredTenantParameters.map((method) => method.method)).toEqual(['ignored']);
  });

  it('resolves named tenant inputs and audits intersection type aliases', () => {
    const audit = auditTenantRepositoryScopes(
      [{
        file: 'synthetic.ts',
        source: `
          interface ScopedInput { tenantId: string; id: string }
          type NullableInput = { tenantId: string | null };
          interface NamedInputRepository {
            scoped(input: ScopedInput): Promise<void>;
            nullable(input: NullableInput): Promise<void>;
          }
          type IntersectionRepository = { marker: string } & {
            scoped(input: ScopedInput): Promise<void>;
            unscoped(id: string): Promise<void>;
          };
        `,
      }],
      {},
      {},
    );
    expect(audit.scoped.map((method) => method.subject)).toEqual([
      'NamedInputRepository.scoped',
      'IntersectionRepository.scoped',
    ]);
    expect(audit.violations.map((method) => method.subject)).toEqual([
      'NamedInputRepository.nullable',
      'IntersectionRepository.unscoped',
    ]);
  });

  it('keeps excluded ports current after their callable members are removed', () => {
    const audit = auditTenantRepositoryScopes(
      [{ file: 'synthetic.ts', source: 'interface Clock { readonly now: string }' }],
      {},
      { Clock: 'Time source with no persistence access.' },
    );
    expect(audit.excludedPorts).toEqual(['Clock']);
    expect(audit.staleExcludedPorts).toEqual([]);
  });
});

it('documents linked-workspace webhook admission and the limits of payment account proof', () => {
  const doc = (name: string) => readFileSync(join(appRoot, 'docs', name), 'utf8').replace(/\s+/g, ' ');
  expect(doc('security.md')).toContain("currently linked to the route's organization");
  expect(doc('security.md')).toContain('valid organization-route grace');
  expect(TENANT_SCOPE_EXCEPTIONS['OrganizationStripeWebhookReader.findOwners']).toContain('valid organization-route grace');
  expect(doc('payments.md')).toContain('keys used at the time of the proof');
  expect(doc('payments.md')).not.toContain('That configuration reaches the same Stripe account:');
  expect(requiresVerifiedEmail('tenant:config-source:write')).toBe(true);
  expect(doc('cli.md')).toContain('direct owner with a verified e-mail address may');
});

it('documents the single-use test purchase token for a separate Checkout host', () => {
  const doc = (name: string) => readFileSync(join(appRoot, 'docs', name), 'utf8').replace(/\s+/g, ' ');
  const security = doc('security.md');
  expect(security).toContain('a request whose `Origin` is not the host it arrived on is refused with the origin guard\'s `403`, whatever its credential. A verified bearer session without an `Origin` still mints.');
  expect(security).toContain('The token is valid for 10 minutes and can be redeemed once.');
  expect(security).toContain('The database stores only its SHA-256 digest; the plain value appears in no log line, telemetry attribute or error text.');
  expect(security).toContain('The token travels in the URL fragment of the Checkout link');
  expect(security).toContain('A request body is acceptable for the same reason as a password form');
  expect(security).toContain('so of two concurrent exchanges exactly one succeeds');
  expect(security).toContain('The marker and the staff test-mode cookie are both cleared when a redirect test checkout session is created; for an inline payment form it stays until the test payment is confirmed as paid, and otherwise it lapses after its hour.');
  expect(security).toContain('only where the Checkout host the workspace resolves differs from the Studio host the request arrived on; on a shared host, and for a request whose `Host` is missing or unreadable, it refuses with a `validation` error');
  expect(security).toContain('turning the switch off clears the marker too, so selecting live runs live.');
  expect(security).toContain('a server that resolves another mode refuses it with `Checkout mode changed` and creates no session, and the page reads the mode again.');
  expect(security).toContain('Without a valid marker a public host always runs live mode');
  expect(security).toContain('Where Studio and Checkout share a host, the staff switch works as before and needs no token.');
  const payments = doc('payments.md');
  expect(payments).toContain('a single-use link valid for 10 minutes');
  expect(payments).toContain('The token is stored only as a hash and travels in the link\'s fragment, never in a query string');
  expect(payments).toContain('is refused with one answer and does not itself enable test mode; a marker already valid on that host or the staff switch still decides the mode.');
  expect(payments).toContain('a test-purchase marker established from a staff member\'s link (for that staff member only)');
  expect(doc('migration-release-classes.md')).toContain('the scheduled purge deletes each row one day after it expires');
});
