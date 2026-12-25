import { lockActiveCourses, lockCourseRows } from './course-reference-lock.js';
import { and, asc, eq, sql } from 'drizzle-orm';

import {
  courseLessonSchema,
  courseModuleSchema,
  courseSchema,
  productSchema,
  storedProductCompliance,
} from '#core/domain/index.js';
import type { ImportContentMutation, ImportContentRepository, ImportReachabilityState } from '#core/server/index.js';

import { changeProposalTransactionLock } from './change-proposal-bounds.js';
import type { Db } from './client.js';
import { createLessonEditionRepository } from './lesson-editions.js';
import { insertEntityVersion } from './entity-versions.js';
import { insertImportAuditEvent } from './import-audit.js';
import { uniqueViolation, uniqueViolationIn } from './pg-errors.js';
import { createCourseModuleRepository, createProductRepository } from './repositories.js';
import {
  entityVersions,
  courseLessons,
  courseModules,
  courses,
  products,
} from './schema.js';

const createResource = async (
  executor: Db,
  tenantId: string,
  mutation: ImportContentMutation,
): Promise<void> => {
  if (mutation.kind === 'course') {
    const course = courseSchema.parse(mutation.resource);
    await executor.insert(courses).values({ ...course, tenantId });
    return;
  }
  if (mutation.kind === 'module') {
    const module = courseModuleSchema.parse(mutation.resource);
    await executor.insert(courseModules).values({
      id: module.id,
      tenantId,
      courseIds: module.courseIds,
      title: module.title,
      prefix: module.prefix,
      chapters: module.chapters,
      legacyId: module.legacyId,
      createdAt: module.createdAt,
    });
    return;
  }
  if (mutation.kind === 'lesson') {
    const lesson = courseLessonSchema.parse(mutation.resource);
    await executor.insert(courseLessons).values({ ...lesson, tenantId });
    return;
  }
  const product = productSchema.parse(mutation.resource);
  await executor.insert(products).values({
    ...product,
    compliance: storedProductCompliance(product.compliance),
    tenantId,
    checkoutConsentDefinitionIds: product.checkoutConsentDefinitionIds ?? [],
  });
};

const updateResource = async (
  executor: Db,
  tenantId: string,
  mutation: ImportContentMutation,
): Promise<boolean> => {
  if (mutation.kind === 'course') {
    const course = courseSchema.parse(mutation.resource);
    const rows = await executor.update(courses).set({
      name: course.name,
      description: course.description,
      imageUrl: course.imageUrl,
      moduleOrder: course.moduleOrder,
      legacyId: course.legacyId,
      createdAt: course.createdAt,
    }).where(and(eq(courses.tenantId, tenantId), eq(courses.id, course.id))).returning({ id: courses.id });
    return rows.length === 1;
  }
  if (mutation.kind === 'module') {
    const module = courseModuleSchema.parse(mutation.resource);
    const rows = await executor.update(courseModules).set({
      courseIds: module.courseIds,
      title: module.title,
      prefix: module.prefix,
      chapters: module.chapters,
      legacyId: module.legacyId,
      createdAt: module.createdAt,
    }).where(and(eq(courseModules.tenantId, tenantId), eq(courseModules.id, module.id)))
      .returning({ id: courseModules.id });
    return rows.length === 1;
  }
  if (mutation.kind === 'lesson') {
    const lesson = courseLessonSchema.parse(mutation.resource);
    const rows = await executor.update(courseLessons).set({
      name: lesson.name,
      isPreview: lesson.isPreview,
      contents: lesson.contents,
      durationMinutes: lesson.durationMinutes ?? null,
      legacyId: lesson.legacyId,
      createdAt: lesson.createdAt,
    }).where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, lesson.id)))
      .returning({ id: courseLessons.id });
    return rows.length === 1;
  }
  const product = productSchema.parse(mutation.resource);
  const rows = await executor.update(products).set({
    type: product.type,
    slug: product.slug,
    title: product.title,
    description: product.description,
    coverUrl: product.coverUrl,
    ...(product.images === undefined ? {} : { images: product.images }),
    priceCents: product.priceCents,
    vatRate: product.vatRate ?? null,
    vatExemptionBasis: product.vatExemptionBasis ?? null,
    currency: product.currency,
    compliance: storedProductCompliance(product.compliance),
    variantGroup: product.variantGroup ?? null,
    variantLabel: product.variantLabel ?? null,
    variantPosition: product.variantPosition ?? null,
    salesChannel: product.salesChannel,
    ...(product.personalization === undefined ? {} : { personalization: product.personalization }),
    accessItems: product.accessItems,
    legacyId: product.legacyId,
    createdAt: product.createdAt,
  }).where(and(
    eq(products.tenantId, tenantId),
    eq(products.id, product.id),
    eq(products.published, false),
  )).returning({ id: products.id });
  return rows.length === 1;
};

const lockTarget = async (tx: Db, tenantId: string, mutation: ImportContentMutation): Promise<void> => {
  const { id } = mutation.resource;
  if (mutation.kind === 'course') await lockCourseRows(tx, tenantId, [id]);
  if (mutation.kind === 'module') {
    await tx.select({ id: courseModules.id }).from(courseModules)
      .where(and(eq(courseModules.tenantId, tenantId), eq(courseModules.id, id))).for('update');
  }
  if (mutation.kind === 'lesson') {
    await tx.select({ id: courseLessons.id }).from(courseLessons)
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, id))).for('update');
  }
};

const lockReachability = async (
  tx: Db,
  tenantId: string,
  mutation: ImportContentMutation,
): Promise<ImportReachabilityState> => {
  // A group approval locks product rows in item order, which the ordered lock below would deadlock with, so the two never overlap.
  await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtextextended(${changeProposalTransactionLock(tenantId)}, 0))`);
  await lockTarget(tx, tenantId, mutation);
  await tx.select({ id: products.id }).from(products)
    .where(eq(products.tenantId, tenantId)).orderBy(asc(products.id)).for('share');
  const publishedProducts = await createProductRepository(tx).listPublishedByTenant(tenantId);
  const modules = publishedProducts.length === 0 ? [] : await createCourseModuleRepository(tx).list(tenantId);
  return { publishedProducts, modules };
};

const intraTenantConflictConstraints = [
  'courses_tenant_legacy_uidx',
  'course_modules_tenant_legacy_uidx',
  'course_lessons_tenant_legacy_uidx',
  'products_tenant_legacy_uidx',
];

class EditionConflictError extends Error {}

export const createImportContentRepository = (db: Db): ImportContentRepository => ({
  commit: async (tenantId, mutation, refusalFor) => {
    try {
      return await db.transaction(async (tx) => {
        if (mutation.kind === 'product' && !await lockActiveCourses(
          tx, tenantId, productSchema.parse(mutation.resource).accessItems.map((item) => item.courseId),
        )) return 'conflict';
        if (mutation.kind !== 'product' && mutation.action !== 'unchanged') {
          const refused = refusalFor(await lockReachability(tx, tenantId, mutation));
          if (refused !== null) return { refused };
        }
        if (mutation.action === 'created') await createResource(tx, tenantId, mutation);
        if (mutation.action === 'updated' && !await updateResource(tx, tenantId, mutation)) return 'conflict';
        if (mutation.kind === 'lesson' && mutation.edition !== undefined) {
          await tx.select({ id: courseLessons.id }).from(courseLessons).where(and(
            eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, mutation.resource.id),
          )).for('update');
        }
        if (mutation.version !== undefined) await insertEntityVersion(tx, tenantId, mutation.version);
        if (mutation.kind === 'lesson' && mutation.edition !== undefined && mutation.version !== undefined) {
          const repository = createLessonEditionRepository(tx);
          const existing = await repository.find(tenantId, mutation.resource.id, mutation.edition.number);
          if (existing !== null) {
            await tx.update(entityVersions).set({ editionNote: mutation.edition.note ?? null }).where(and(
              eq(entityVersions.tenantId, tenantId), eq(entityVersions.id, existing.id),
            ));
          } else {
            const marked = await repository.mark(tenantId, mutation.version, mutation.edition, mutation.event.at, null);
            if (marked === 'conflict') throw new EditionConflictError('Concurrent edition marking');
          }
        }
        await insertImportAuditEvent(tx, tenantId, mutation.event);
        return 'saved';
      }, { isolationLevel: 'read committed' });
    } catch (cause) {
      if (cause instanceof EditionConflictError) return 'conflict';
      if (mutation.kind === 'product' && uniqueViolation(cause, 'products_tenant_slug_uidx')) {
        return 'slug_taken';
      }
      if (uniqueViolationIn(cause, intraTenantConflictConstraints)) return 'conflict';
      throw cause;
    }
  },
});
