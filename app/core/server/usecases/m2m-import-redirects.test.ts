import { describe, expect, it } from 'vitest';

import {
  capabilitiesForApiKey,
  canonicalImportPayload,
  importRedirectRecordSchema,
  normalizeRedirectPath,
  type Course,
  type CourseLesson,
  type CourseModule,
  type ImportAuditEvent,
  type TenantApiKey,
  type TenantRedirect,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { importM2mRedirects, type M2mImportRedirectDeps } from './m2m-import-redirects.js';
import { validateM2mImport, type M2mImportValidationDeps } from './m2m-import.js';

const NOW = '1998-08-14T10:00:00.000Z';
const TENANT_ID = 'tenant-1';

const apiKey: TenantApiKey = {
  id: 'key-1',
  tenantId: TENANT_ID,
  name: 'Migration',
  keyHash: 'hash',
  scopes: ['import:content'],
  createdAt: NOW,
  expiresAt: null,
  revokedAt: null,
};

const ctx: Ctx = {
  identity: {
    userId: 'api-key',
    email: 'api-key@invalid.test',
    name: 'Migration API',
    emailVerified: true,
    tenantAccess: 'member',
    tenantId: TENANT_ID,
    tenantSlug: 'tenant',
    tenantName: 'Tenant',
    staffRole: null,
    memberId: null,
    image: null,
    memberDisplayName: null,
    memberBannedAt: null,
    memberDmOptOutAt: null,
    memberLanguage: null,
    memberVideoAutoplay: false,
  },
  capabilities: capabilitiesForApiKey(apiKey),
};

const lesson: CourseLesson = {
  id: 'lesson-intro',
  tenantId: TENANT_ID,
  name: 'Lesson',
  isPreview: false,
  contents: [],
  legacyId: null,
  createdAt: NOW,
};

const course: Course = {
  id: 'course-js',
  tenantId: TENANT_ID,
  name: 'Course',
  description: '',
  imageUrl: null,
  moduleOrder: ['module-basics'],
  publiclyVisible: false,
  legacyId: null,
  createdAt: NOW,
};

const courseModule: CourseModule = {
  id: 'module-basics',
  tenantId: TENANT_ID,
  courseIds: [course.id],
  title: 'Module',
  prefix: null,
  name: 'Module',
  chapters: [{
    id: 'chapter-1',
    name: 'Chapter',
    contents: [{ id: 'content-1', name: 'Lesson', lessonId: lesson.id }],
  }],
  legacyId: null,
  createdAt: NOW,
};

const harness = () => {
  let sequence = 0;
  const redirects = new Map<string, TenantRedirect>();
  const audits = new Map<string, ImportAuditEvent>();
  const importedContent = (importKey: string, resourceId: string): ImportAuditEvent => ({
    id: `audit-${importKey}`,
    tenantId: TENANT_ID,
    apiKeyId: apiKey.id,
    kind: 'course',
    importKey,
    resourceId,
    action: 'created',
    payloadHash: 'a'.repeat(64),
    at: NOW,
  });
  audits.set('course:course-source', { ...importedContent('course-source', course.id) });
  audits.set('module:module-source', {
    ...importedContent('module-source', courseModule.id),
    kind: 'module',
  });
  audits.set('lesson:lesson-source', {
    ...importedContent('lesson-source', lesson.id),
    kind: 'lesson',
  });
  const deps: M2mImportRedirectDeps = {
    courses: { findById: async (_tenantId, id) => id === course.id ? course : null },
    modules: { findById: async (_tenantId, id) => id === courseModule.id ? courseModule : null },
    lessons: { findById: async (_tenantId, id) => id === lesson.id ? lesson : null },
    importAuditEvents: {
      findLatestByImportKey: async (_tenantId, kind, importKey) =>
        audits.get(`${kind}:${importKey}`) ?? null,
    },
    redirects: {
      findById: async (_tenantId, id) => redirects.get(id) ?? null,
      findByFromPath: async (_tenantId, fromPath) =>
        [...redirects.values()].find((redirect) => redirect.fromPath === fromPath) ?? null,
      listPage: async () => ({ redirects: [...redirects.values()], total: redirects.size }),
      create: async () => 'saved' as const,
      update: async () => null,
      deleteById: async () => false,
      incrementHit: async () => undefined,
      commit: async (_tenantId, mutation) => {
        redirects.set(mutation.resource.id, mutation.resource);
        audits.set(`redirect:${mutation.event.importKey}`, mutation.event);
        return 'saved';
      },
    },
    ids: { nextId: () => `id-${sequence += 1}` },
    clock: { nowIso: () => NOW },
    hash: { sha256: (content) => String(content) },
  };
  return { deps, redirects, audits };
};

const validationHarness = () => {
  const h = harness();
  const deps: M2mImportValidationDeps = {
    ...h.deps,
    modules: { ...h.deps.modules, list: async () => [courseModule] },
    products: {
      findById: async () => null,
      listByTenant: async () => [],
      listPublishedByTenant: async () => [],
    },
    importUsers: {
      findAuthUserByEmail: async () => null,
      findMemberById: async () => null,
      findMemberByEmail: async () => null,
      findGrantById: async () => null,
      findGrantByPair: async () => null,
      findProgressById: async () => null,
      findProgressByPair: async () => null,
    },
    tenantDomains: { listByTenant: async () => [] },
    appBaseUrl: 'http://localhost:48730',
    baseDomain: 'localhost',
    singleTenantMode: false,
  };
  return { ...h, deps, writeDeps: h.deps };
};

const write = (records: unknown[]) => ({ datasetVersion: 'together-import/v1' as const, records });

const redirectRecord = (overrides: Record<string, unknown> = {}) => ({
  importKey: 'redirect-course',
  fromPath: '/course/javascript',
  target: { kind: 'course', importKey: 'course-source' },
  permanent: true,
  ...overrides,
});

const legacyRedirectHarness = (fromPath: string) => {
  const h = validationHarness();
  const record = importRedirectRecordSchema.parse(redirectRecord({ fromPath }));
  const stored: TenantRedirect = {
    id: 'legacy-redirect',
    tenantId: TENANT_ID,
    fromPath: normalizeRedirectPath(fromPath),
    targetKind: 'course',
    targetId: course.id,
    targetPath: `/my/courses/${course.id}`,
    targetAnchor: null,
    permanent: true,
    locked: false,
    hitCount: 9,
    lastHitAt: NOW,
    origin: 'import',
    createdBy: null,
    createdAt: NOW,
  };
  h.redirects.set(stored.id, stored);
  h.audits.set(`redirect:${record.importKey}`, {
    id: 'audit-legacy-redirect',
    tenantId: TENANT_ID,
    apiKeyId: apiKey.id,
    kind: 'redirect',
    importKey: record.importKey,
    resourceId: stored.id,
    action: 'created',
    payloadHash: h.deps.hash.sha256(canonicalImportPayload(record)),
    at: NOW,
  });
  return { ...h, record, stored };
};

describe('m2m redirect import', () => {
  it('resolves a course target to its member page and stores the normalised path', async () => {
    const h = harness();

    const result = await importM2mRedirects(ctx, apiKey, write([
      redirectRecord({ fromPath: '/Course/JavaScript/' }),
    ]), h.deps);

    expect(result).toMatchObject({ ok: true, value: { summary: { created: 1, failed: 0 } } });
    expect(h.redirects.get('redirect-course')).toMatchObject({
      fromPath: '/course/javascript',
      targetKind: 'course',
      targetId: course.id,
      targetPath: `/my/courses/${course.id}`,
      permanent: true,
    });
  });

  it('resolves a lesson target inside its course', async () => {
    const h = harness();

    await importM2mRedirects(ctx, apiKey, write([
      redirectRecord({
        importKey: 'redirect-lesson',
        fromPath: '/course/javascript/intro',
        target: { kind: 'lesson', importKey: 'lesson-source', courseKey: 'course-source' },
        permanent: false,
      }),
    ]), h.deps);

    expect(h.redirects.get('redirect-lesson')).toMatchObject({
      targetKind: 'lesson',
      targetId: lesson.id,
      targetPath: `/my/courses/${course.id}/lessons/${lesson.id}`,
      permanent: false,
    });
  });

  it('resolves a module target to the course page that holds it', async () => {
    const h = harness();

    await importM2mRedirects(ctx, apiKey, write([
      redirectRecord({
        importKey: 'redirect-module',
        fromPath: '/course/javascript/modul',
        target: { kind: 'module-as-course', importKey: 'module-source' },
      }),
    ]), h.deps);

    expect(h.redirects.get('redirect-module')).toMatchObject({
      targetKind: 'module-as-course',
      targetId: courseModule.id,
      targetPath: `/my/courses/${course.id}`,
    });
  });

  it('keeps a literal path target as written', async () => {
    const h = harness();

    await importM2mRedirects(ctx, apiKey, write([
      redirectRecord({
        importKey: 'redirect-path',
        target: { kind: 'path', path: '/my' },
      }),
    ]), h.deps);

    expect(h.redirects.get('redirect-path')).toMatchObject({
      targetKind: 'path',
      targetId: null,
      targetPath: '/my',
    });
  });

  it('repeats as unchanged and follows an edited payload', async () => {
    const h = harness();

    const first = await importM2mRedirects(ctx, apiKey, write([redirectRecord()]), h.deps);
    const repeat = await importM2mRedirects(ctx, apiKey, write([redirectRecord()]), h.deps);
    const edited = await importM2mRedirects(ctx, apiKey, write([
      redirectRecord({ permanent: false }),
    ]), h.deps);

    expect(first).toMatchObject({ ok: true, value: { summary: { created: 1 } } });
    expect(repeat).toMatchObject({ ok: true, value: { summary: { unchanged: 1 } } });
    expect(edited).toMatchObject({ ok: true, value: { summary: { updated: 1 } } });
    expect(h.redirects.get('redirect-course')?.permanent).toBe(false);
  });

  it('refuses a source path another redirect already answers', async () => {
    const h = harness();

    await importM2mRedirects(ctx, apiKey, write([redirectRecord()]), h.deps);
    const result = await importM2mRedirects(ctx, apiKey, write([
      redirectRecord({ importKey: 'redirect-other' }),
    ]), h.deps);

    expect(result).toMatchObject({
      ok: true,
      value: { results: [{ action: 'error', error: { code: 'conflict' } }] },
    });
  });

  it('reports a conflict for a manual redirect on the same path and leaves it untouched', async () => {
    const h = harness();
    const manual = {
      id: 'redirect-manual',
      tenantId: TENANT_ID,
      fromPath: '/course/javascript',
      targetKind: 'path' as const,
      targetId: null,
      targetPath: '/my',
      targetAnchor: null,
      permanent: false,
      locked: false,
      hitCount: 0,
      lastHitAt: null,
      origin: 'manual' as const,
      createdBy: 'user-owner',
      createdAt: NOW,
    };
    h.redirects.set(manual.id, manual);

    const result = await importM2mRedirects(ctx, apiKey, write([redirectRecord()]), h.deps);

    expect(result).toMatchObject({
      ok: true,
      value: { results: [{ action: 'error', error: { code: 'conflict' } }] },
    });
    expect(h.redirects.get('redirect-manual')).toEqual(manual);
    expect(h.redirects.has('redirect-course')).toBe(false);
  });

  it('does not overwrite a locked manual redirect referenced by import history', async () => {
    const h = harness();
    const manual: TenantRedirect = {
      id: 'redirect-manual-locked',
      tenantId: TENANT_ID,
      fromPath: '/course/javascript',
      targetKind: 'path',
      targetId: null,
      targetPath: '/my',
      targetAnchor: null,
      permanent: false,
      locked: true,
      hitCount: 9,
      lastHitAt: NOW,
      origin: 'manual',
      createdBy: 'user-owner',
      createdAt: NOW,
    };
    h.redirects.set(manual.id, manual);
    h.audits.set('redirect:redirect-course', {
      id: 'audit-redirect-course',
      tenantId: TENANT_ID,
      apiKeyId: apiKey.id,
      kind: 'redirect',
      importKey: 'redirect-course',
      resourceId: manual.id,
      action: 'created',
      payloadHash: 'old',
      at: NOW,
    });

    const result = await importM2mRedirects(ctx, apiKey, write([redirectRecord()]), h.deps);

    expect(result).toMatchObject({
      ok: true,
      value: { results: [{ action: 'error', error: { code: 'conflict' } }] },
    });
    expect(h.redirects.get(manual.id)).toEqual(manual);
  });

  it('does not overwrite a locked imported redirect', async () => {
    const h = harness();
    await importM2mRedirects(ctx, apiKey, write([redirectRecord()]), h.deps);
    const imported = h.redirects.get('redirect-course');
    if (imported === undefined) throw new Error('Imported redirect missing');
    h.redirects.set(imported.id, {
      ...imported,
      targetPath: '/my/locked-target',
      locked: true,
      hitCount: 9,
      lastHitAt: NOW,
    });

    const result = await importM2mRedirects(ctx, apiKey, write([
      redirectRecord({ permanent: false }),
    ]), h.deps);

    expect(result).toMatchObject({
      ok: true,
      value: { results: [{ action: 'error', error: { code: 'conflict' } }] },
    });
    expect(h.redirects.get(imported.id)).toMatchObject({
      targetPath: '/my/locked-target',
      permanent: true,
      locked: true,
      hitCount: 9,
      lastHitAt: NOW,
    });
  });

  it('stores an imported redirect as import-owned', async () => {
    const h = harness();

    await importM2mRedirects(ctx, apiKey, write([redirectRecord()]), h.deps);

    expect(h.redirects.get('redirect-course')).toMatchObject({ origin: 'import', createdBy: null });
  });

  it('recreates an imported redirect the studio deleted', async () => {
    const h = harness();

    await importM2mRedirects(ctx, apiKey, write([redirectRecord()]), h.deps);
    h.redirects.delete('redirect-course');
    const result = await importM2mRedirects(ctx, apiKey, write([redirectRecord()]), h.deps);

    expect(result).toMatchObject({ ok: true, value: { summary: { created: 1, failed: 0 } } });
    expect(h.redirects.get('redirect-course')).toMatchObject({ fromPath: '/course/javascript' });
  });

  it('refuses a target that no import created', async () => {
    const h = harness();

    const result = await importM2mRedirects(ctx, apiKey, write([
      redirectRecord({ target: { kind: 'course', importKey: 'course-unknown' } }),
    ]), h.deps);

    expect(result).toMatchObject({
      ok: true,
      value: { results: [{ action: 'error', error: { code: 'conflict' } }] },
    });
  });

  it('rejects a source path that is not a path', async () => {
    const h = harness();

    const result = await importM2mRedirects(ctx, apiKey, write([
      redirectRecord({ fromPath: 'course/javascript' }),
    ]), h.deps);

    expect(result).toMatchObject({
      ok: true,
      value: { results: [{ action: 'error', error: { code: 'validation' } }] },
    });
  });

  it.each([
    ['a protocol-relative source path', { fromPath: '//evil.example' }],
    ['a backslash source path', { fromPath: '/\\evil.example' }],
    ['a protocol-relative path target', { target: { kind: 'path', path: '//evil.example' } }],
    ['a backslash path target', { target: { kind: 'path', path: '/\\evil.example' } }],
  ])('rejects %s that would leave the workspace origin', async (_case, overrides) => {
    const h = harness();

    const result = await importM2mRedirects(ctx, apiKey, write([
      redirectRecord(overrides),
    ]), h.deps);

    expect(result).toMatchObject({
      ok: true,
      value: { results: [{ action: 'error', error: { code: 'validation' } }] },
    });
    expect(h.redirects.size).toBe(0);
  });

  it.each(['/shop', '/Shop/old-product/', '/p', '/p/old-product', '/cart', '/cart/old', '/panel'])('rejects reserved source %s in both import and validation without writing', async (fromPath) => {
    const h = validationHarness();
    const record = redirectRecord({ fromPath });
    expect(await importM2mRedirects(ctx, apiKey, write([record]), h.writeDeps)).toMatchObject({
      ok: true, value: { summary: { failed: 1 }, results: [{ action: 'error', error: { code: 'validation' } }] },
    });
    expect(await validateM2mImport(ctx, write([{ kind: 'redirect', ...record }]), h.deps)).toMatchObject({
      ok: true, value: { valid: false, errors: [{ error: { code: 'validation' } }] },
    });
    expect(h.redirects.size).toBe(0);
    expect([...h.audits.values()].filter((event) => event.kind === 'redirect')).toEqual([]);
  });

  it.each(['/shop', '/Shop/old-product/', '/p/old-product', '/cart'])('repeats and retargets the existing reserved import %s with matching validation plans', async (fromPath) => {
    const h = legacyRedirectHarness(fromPath);
    const auditsBefore = [...h.audits.values()];
    expect(await validateM2mImport(ctx, write([{ kind: 'redirect', ...h.record }]), h.deps)).toMatchObject({
      ok: true, value: { valid: true, plan: { unchanged: { redirect: 1 } } },
    });
    expect(h.redirects.get(h.stored.id)).toEqual(h.stored);
    expect([...h.audits.values()]).toEqual(auditsBefore);
    expect(await importM2mRedirects(ctx, apiKey, write([h.record]), h.writeDeps)).toMatchObject({
      ok: true, value: { summary: { unchanged: 1, failed: 0 } },
    });

    const retargeted = { ...h.record, fromPath: `${h.stored.fromPath}/`, target: { kind: 'path', path: '/my' } };
    const auditsAfterRepeat = [...h.audits.values()];
    expect(await validateM2mImport(ctx, write([{ kind: 'redirect', ...retargeted }]), h.deps)).toMatchObject({
      ok: true, value: { valid: true, plan: { update: { redirect: 1 } } },
    });
    expect(h.redirects.get(h.stored.id)).toEqual(h.stored);
    expect([...h.audits.values()]).toEqual(auditsAfterRepeat);
    expect(await importM2mRedirects(ctx, apiKey, write([retargeted]), h.writeDeps)).toMatchObject({
      ok: true, value: { summary: { updated: 1, failed: 0 } },
    });
    expect(h.redirects.get(h.stored.id)).toMatchObject({
      id: h.stored.id, fromPath: h.stored.fromPath, targetKind: 'path', targetPath: '/my',
      hitCount: 9, lastHitAt: NOW, createdAt: NOW,
    });
    expect(h.redirects.size).toBe(1);
  });

  it.each(['deleted', 'different-source', 'different-identity', 'missing-audit', 'locked'] as const)('refuses a reserved import with %s in writing and validation', async (scenario) => {
    const h = legacyRedirectHarness('/shop/old-product');
    if (scenario === 'deleted') h.redirects.delete(h.stored.id);
    if (scenario === 'different-source') h.redirects.set(h.stored.id, { ...h.stored, fromPath: '/course/old-product' });
    if (scenario === 'missing-audit') h.audits.delete(`redirect:${h.record.importKey}`);
    if (scenario === 'locked') h.redirects.set(h.stored.id, { ...h.stored, locked: true });
    const record = scenario === 'different-identity' ? { ...h.record, importKey: 'other-import' } : h.record;
    const redirectsBefore = [...h.redirects.values()];
    const auditsBefore = [...h.audits.values()];
    const code = scenario === 'locked' ? 'conflict' : 'validation';

    expect(await validateM2mImport(ctx, write([{ kind: 'redirect', ...record }]), h.deps)).toMatchObject({
      ok: true, value: { valid: false, errors: [{ error: { code } }] },
    });
    expect(await importM2mRedirects(ctx, apiKey, write([record]), h.writeDeps)).toMatchObject({
      ok: true, value: { summary: { failed: 1 }, results: [{ action: 'error', error: { code } }] },
    });
    expect([...h.redirects.values()]).toEqual(redirectsBefore);
    expect([...h.audits.values()]).toEqual(auditsBefore);
  });

  it('plans a redirect during validation without writing it', async () => {
    const h = validationHarness();

    const result = await validateM2mImport(ctx, write([
      { kind: 'redirect', ...redirectRecord() },
    ]), h.deps);

    expect(result).toMatchObject({ ok: true, value: { valid: true } });
    expect(result.ok && result.value.plan.create['redirect']).toBe(1);
    expect(h.redirects.size).toBe(0);
  });

  it('fails validation when two records in one call claim the same source path', async () => {
    const h = validationHarness();

    const result = await validateM2mImport(ctx, write([
      { kind: 'redirect', ...redirectRecord() },
      { kind: 'redirect', ...redirectRecord({ importKey: 'redirect-other' }) },
    ]), h.deps);

    expect(result).toMatchObject({
      ok: true,
      value: {
        valid: false,
        errors: [{ index: 1, importKey: 'redirect-other', error: { code: 'conflict' } }],
      },
    });
  });
});

it.each([
  { kind: 'course', importKey: 'course-source' },
  { kind: 'module-as-course', importKey: 'module-source' },
  { kind: 'lesson', importKey: 'lesson-source', courseKey: 'course-source' },
])('rejects archived courses in imported $kind redirects until restored', async (target) => {
  const h = harness();
  const archived: Course = { ...course, archivedAt: NOW };
  h.deps.courses.findById = async () => archived;
  const input = write([redirectRecord({ target })]);
  expect(await importM2mRedirects(ctx, apiKey, input, h.deps)).toMatchObject({
    ok: true, value: { results: [{ action: 'error', error: { code: 'conflict' } }], summary: { failed: 1 } },
  });
  archived.archivedAt = null;
  expect(await importM2mRedirects(ctx, apiKey, input, h.deps)).toMatchObject({
    ok: true, value: { summary: { created: 1 } },
  });
});
