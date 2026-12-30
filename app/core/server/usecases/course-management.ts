import {
  archiveCourseInputSchema,
  attachModuleToCourseInputSchema,
  buildSnapshot,
  CHANGE_PROPOSAL_COURSE_REFUSALS,
  courseReachActivatesStoredSalesUrl,
  courseSalesUrlPassesProposalRule,
  computeCourseModuleName,
  deleteCourseLessonInputSchema,
  detachModuleFromCourseInputSchema,
  err,
  LESSON_PREVIEW_NEEDS_PUBLIC_COURSE,
  lessonPreviewAllowed,
  newCourseLessonSchema,
  newCourseModuleSchema,
  newCourseSchema,
  notFound,
  ok,
  resolvedLessonContents,
  restoreCourseInputSchema,
  sameAccessItems,
  sameLessonContents,
  updateCourseInputSchema,
  updateCourseLessonInputSchema,
  updateCourseModuleInputSchema,
  updateProductAccessItemsInputSchema,
  appError,
  validation,
  type AccessItem,
  type AppError,
  type Chapter,
  type Capability,
  type Course,
  type CourseLesson,
  type CourseModule,
  type EntityKind,
  type LessonReferenceChapter,
  type LessonReferenceCourse,
  type LessonReferenceProduct,
  type LessonReferences,
  type Product,
  type ProposedLessonContentEntry,
  type Result,
  type UpdateProductAccessItemsInput,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { authorizeTenant } from '../authorize.js';
import type {
  Clock,
  ConsentDefinitionRepository,
  CourseArchiveRepository,
  CourseDescriptionRepository,
  CourseFieldChanges,
  CourseLessonFieldChanges,
  CourseLessonRepository,
  CourseModuleFieldChanges,
  CourseModuleRepository,
  CourseRepository,
  CourseReachChanges,
  CourseReachRepository,
  CourseRenameRepository,
  CourseStoredReachState,
  CourseStructureRepository,
  CourseWriteTransaction,
  EntityVersionRecord,
  IdGenerator,
  LessonAttachmentRepository,
  MemberCourseProgressRepository,
  ProductRepository,
  StorageProvider,
  TenantSecretResolver,
} from '../ports.js';
import { coursesContainingLesson } from './access.js';
import { deleteLessonAttachmentObjects } from './lesson-attachments.js';
import { checkProductAccessItems, PRODUCT_ACCESS_COURSE_MESSAGE, type ProductAccessCatalog, type ProductAccessCheck } from './product-access-items.js';

export interface CourseManagementDeps {
  logger: { error(message: string): void };
  courses: CourseRepository;
  modules: CourseModuleRepository;
  lessons: CourseLessonRepository;
  products: ProductRepository;
  progress: MemberCourseProgressRepository;
  attachments: LessonAttachmentRepository;
  storage: StorageProvider;
  secretResolver: TenantSecretResolver;
  ids: IdGenerator;
  clock: Clock;
}

export interface CourseWriteDeps extends CourseManagementDeps {
  courseWrites: CourseWriteTransaction;
}

const requireStaffTenant = (ctx: Ctx, capability: Capability): Result<string, AppError> =>
  authorizeTenant(ctx, capability);

/**
 * Builds the previous-state snapshot the write-through path persists in the
 * same transaction as the update. Failure means the live entity no longer
 * matches the current snapshot schema — the versioning gate should have caught
 * that, so we surface it rather than silently skip the snapshot.
 */
const snapshotOf = (
  ctx: Ctx,
  kind: EntityKind,
  entityId: string,
  previous: unknown,
  deps: Pick<CourseManagementDeps, 'ids' | 'clock'>,
): Result<EntityVersionRecord, AppError> => {
  const built = buildSnapshot(kind, previous);
  if (!built.ok) return built;
  return ok({
    id: deps.ids.nextId(),
    entityKind: kind,
    entityId,
    schemaVersion: built.value.schemaVersion,
    payload: built.value.payload,
    createdAt: deps.clock.nowIso(),
    createdBy: ctx.identity.userId,
  });
};

const unique = (ids: string[]): string[] => [...new Set(ids)];

const lessonIdsInChapters = (chapters: Chapter[]): string[] =>
  unique(chapters.flatMap((chapter) => chapter.contents.map((content) => content.lessonId)));

const validateCourseIds = async (
  tenantId: string,
  courseIds: string[],
  deps: Pick<CourseManagementDeps, 'courses'>,
): Promise<Result<void, AppError>> => {
  const ids = unique(courseIds);
  if (ids.length === 0) return ok(undefined);
  const courses = await deps.courses.findByIds(tenantId, ids);
  if (courses.length !== ids.length) return err(validation('Module references unknown courses'));
  return ok(undefined);
};

const coursesReferencingLesson = async (
  tenantId: string,
  lessonId: string,
  deps: Pick<CourseManagementDeps, 'courses' | 'modules'>,
): Promise<Course[]> => {
  const [courses, modules] = await Promise.all([deps.courses.list(tenantId), deps.modules.list(tenantId)]);
  return coursesContainingLesson(lessonId, courses, modules);
};

/**
 * A free preview is only reachable anonymously through a publicly visible
 * course, so enabling it without one would advertise a lesson nobody can open.
 */
const previewAllowed = async (
  tenantId: string,
  lessonId: string,
  repositories: { courses: Pick<CourseRepository, 'list'>; modules: Pick<CourseModuleRepository, 'list'> },
): Promise<boolean> => {
  const courses = await repositories.courses.list(tenantId);
  const modules = await repositories.modules.list(tenantId);
  return coursesContainingLesson(lessonId, courses, modules).some((course) => course.publiclyVisible);
};

const validateChapterLessons = async (
  tenantId: string,
  chapters: Chapter[],
  deps: { lessons: Pick<CourseLessonRepository, 'findByIds'> },
): Promise<Result<void, AppError>> => {
  const lessonIds = lessonIdsInChapters(chapters);
  if (lessonIds.length === 0) return ok(undefined);
  const lessons = await deps.lessons.findByIds(tenantId, lessonIds);
  if (lessons.length !== lessonIds.length) {
    return err(validation('Module chapters may only reference lessons from the same tenant'));
  }
  return ok(undefined);
};

export const listCourses = async (
  ctx: Ctx,
  deps: CourseManagementDeps,
  query: { archived?: boolean } = {},
): Promise<Result<Course[], AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:read');
  if (!tenant.ok) return tenant;
  const courses = await deps.courses.list(tenant.value);
  return ok(courses.filter((course) => Boolean(course.archivedAt) === (query.archived === true)));
};

const changeCourseArchive = async (
  ctx: Ctx,
  courseId: string,
  archived: boolean,
  deps: CourseWriteDeps,
): Promise<Result<Course, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const written = await deps.courseWrites.run(tenant.value, { courseId }, async (locked, repositories) => {
    const existing = locked.course;
    if (existing === null) return err(notFound(`No course "${courseId}" in this tenant`));
    if (Boolean(existing.archivedAt) === archived) return ok({ course: existing, changed: false });
    const snapshot = snapshotOf(ctx, 'course', existing.id, existing, deps);
    if (!snapshot.ok) return snapshot;
    const saved = await repositories.courses.setArchived(
      tenant.value, courseId, archived ? deps.clock.nowIso() : null, snapshot.value,
    );
    if (saved.kind === 'not_found') return err(notFound(`No course "${courseId}" in this tenant`));
    if (saved.kind === 'referenced') {
      return err(validation(`Course is referenced by products: ${saved.productTitles.join(', ')}`));
    }
    return ok({ course: saved.course, changed: true });
  });
  if (!written.ok) return written;
  if (written.value.changed) await deps.products.bumpContentVersion(tenant.value);
  return ok(written.value.course);
};

export const archiveCourse = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseWriteDeps,
): Promise<Result<Course, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const parsed = archiveCourseInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid course archive', parsed.error.flatten()));
  return changeCourseArchive(ctx, parsed.data.courseId, true, deps);
};

export const restoreCourse = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseWriteDeps,
): Promise<Result<Course, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const parsed = restoreCourseInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid course restore', parsed.error.flatten()));
  return changeCourseArchive(ctx, parsed.data.courseId, false, deps);
};

export const listModules = async (
  ctx: Ctx,
  deps: CourseManagementDeps,
): Promise<Result<CourseModule[], AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:read');
  if (!tenant.ok) return tenant;
  return ok(await deps.modules.list(tenant.value));
};

export const listLessons = async (
  ctx: Ctx,
  deps: CourseManagementDeps,
): Promise<Result<CourseLesson[], AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:read');
  if (!tenant.ok) return tenant;
  return ok(await deps.lessons.list(tenant.value));
};

interface CourseShellDeps {
  products: Pick<ProductRepository, 'bumpContentVersion'>;
  ids: IdGenerator;
  clock: Clock;
}

export const createCourse = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseShellDeps & { courses: Pick<CourseRepository, 'create'> },
): Promise<Result<Course, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const parsed = newCourseSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid course', parsed.error.flatten()));

  const course: Course = {
    id: deps.ids.nextId(),
    tenantId: tenant.value,
    name: parsed.data.name,
    description: parsed.data.description,
    imageUrl: parsed.data.imageUrl,
    salesUrl: parsed.data.salesUrl ?? null,
    moduleOrder: [],
    publiclyVisible: parsed.data.publiclyVisible,
    archivedAt: null,
    legacyId: parsed.data.legacyId,
    createdAt: deps.clock.nowIso(),
  };
  await deps.courses.create(tenant.value, course);
  if (course.publiclyVisible) await deps.products.bumpContentVersion(tenant.value);
  return ok(course);
};

const orderedModules = async (
  tenantId: string,
  course: Course,
  moduleOrder: string[],
  mode: 'strict' | 'attached-only',
  modules: Pick<CourseModuleRepository, 'list'>,
): Promise<Result<string[], AppError>> => {
  const duplicates = (order: string[]) => unique(order).length !== order.length;
  const duplicateError = () => err(validation('Module order may not contain duplicate module ids'));
  if (mode === 'strict' && duplicates(moduleOrder)) return duplicateError();
  const attached = (await modules.list(tenantId)).filter((module) => module.courseIds.includes(course.id));
  const attachedIds = new Set(attached.map((module) => module.id));
  const requested = mode === 'attached-only' ? moduleOrder.filter((moduleId) => attachedIds.has(moduleId)) : moduleOrder;
  if (mode === 'attached-only' && duplicates(requested)) return duplicateError();
  if (requested.some((moduleId) => !attachedIds.has(moduleId))) {
    return err(validation('Module order may only reference modules attached to this course'));
  }
  const requestedSet = new Set(requested);
  const trailing = attached.filter((module) => !requestedSet.has(module.id)).map((module) => module.id);
  return ok([...requested, ...trailing]);
};

export const updateCourse = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseWriteDeps,
  options: { restoredModuleOrder?: string[] } = {},
): Promise<Result<Course, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const parsed = updateCourseInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid course update', parsed.error.flatten()));
  const request = parsed.data;
  const orderRequest = options.restoredModuleOrder === undefined
    ? request.moduleOrder === undefined ? null : { order: request.moduleOrder, mode: 'strict' as const }
    : { order: options.restoredModuleOrder, mode: 'attached-only' as const };

  const written = await deps.courseWrites.run(tenant.value, { courseId: request.id }, async (locked, repositories) => {
    const existing = locked.course;
    if (existing === null) return err(notFound(`No course "${request.id}" in this tenant`));

    const moduleOrder = orderRequest === null
      ? null
      : await orderedModules(tenant.value, existing, orderRequest.order, orderRequest.mode, repositories.modules);
    if (moduleOrder !== null && !moduleOrder.ok) return moduleOrder;

    const snapshot = snapshotOf(ctx, 'course', existing.id, existing, deps);
    if (!snapshot.ok) return snapshot;

    const changes: CourseFieldChanges = {
      ...(request.name === undefined ? {} : { name: request.name }),
      ...(request.description === undefined ? {} : { description: request.description }),
      ...(request.imageUrl === undefined ? {} : { imageUrl: request.imageUrl }),
      ...(request.salesUrl === undefined ? {} : { salesUrl: request.salesUrl }),
      ...(moduleOrder === null ? {} : { moduleOrder: moduleOrder.value }),
      ...(request.publiclyVisible === undefined ? {} : { publiclyVisible: request.publiclyVisible }),
    };
    const saved = await repositories.courses.updateFields(tenant.value, existing.id, changes, snapshot.value);
    if (!saved) return err(notFound(`No course "${request.id}" in this tenant`));
    return ok({ existing, saved });
  });
  if (!written.ok) return written;
  const { existing, saved } = written.value;
  const offerChanged = saved.name !== existing.name || saved.description !== existing.description
    || saved.imageUrl !== existing.imageUrl || saved.salesUrl !== existing.salesUrl;
  if (saved.publiclyVisible !== existing.publiclyVisible || (saved.publiclyVisible && offerChanged)) {
    await deps.products.bumpContentVersion(tenant.value);
  }
  return ok(saved);
};

const courseRenameInputSchema = updateCourseInputSchema.pick({ id: true, name: true }).required({ name: true }).strict();

export const renameCourse = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseShellDeps & { courses: Pick<CourseRepository, 'findById'> & Pick<CourseRenameRepository, 'rename'> },
): Promise<Result<Course, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const parsed = courseRenameInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid course rename', parsed.error.flatten()));

  const existing = await deps.courses.findById(tenant.value, parsed.data.id);
  if (!existing) return err(notFound(`No course "${parsed.data.id}" in this tenant`));
  const snapshot = snapshotOf(ctx, 'course', existing.id, existing, deps);
  if (!snapshot.ok) return snapshot;
  const saved = await deps.courses.rename(tenant.value, existing.id, parsed.data.name, snapshot.value);
  if (!saved) return err(notFound(`No course "${parsed.data.id}" in this tenant`));
  if (saved.publiclyVisible && saved.name !== existing.name) await deps.products.bumpContentVersion(tenant.value);
  return ok(saved);
};

export const setCourseDescriptionInScope = async (
  ctx: Ctx,
  input: { id: string; description: string },
  deps: CourseShellDeps & { courses: Pick<CourseRepository, 'findById'> & CourseDescriptionRepository },
): Promise<Result<Course, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const existing = await deps.courses.findById(tenant.value, input.id);
  if (!existing) return err(notFound(`No course "${input.id}" in this tenant`));
  if (existing.description === input.description) return ok(existing);
  const snapshot = snapshotOf(ctx, 'course', existing.id, existing, deps);
  if (!snapshot.ok) return snapshot;
  const saved = await deps.courses.setDescription(tenant.value, existing.id, input.description, snapshot.value);
  if (!saved) return err(notFound(`No course "${input.id}" in this tenant`));
  if (saved.publiclyVisible && saved.description !== existing.description) await deps.products.bumpContentVersion(tenant.value);
  return ok(saved);
};

type CourseReachCourses = Pick<CourseRepository, 'findById'> & Pick<CourseReachRepository, 'findStoredReachState'>;

const storedSalesUrlRefusedOnOpening = (
  stored: CourseStoredReachState,
  after: { publiclyVisible: boolean; archived: boolean },
  salesUrlProposed: boolean,
): boolean => stored.salesUrl !== null
  && courseReachActivatesStoredSalesUrl(stored, after, salesUrlProposed)
  && !courseSalesUrlPassesProposalRule(stored.salesUrl);

const courseInScope = async (
  tenantId: string,
  courseId: string,
  courses: CourseReachCourses,
): Promise<Result<{ existing: Course; stored: CourseStoredReachState }, AppError>> => {
  const existing = await courses.findById(tenantId, courseId);
  const stored = existing === null ? null : await courses.findStoredReachState(tenantId, courseId);
  return existing === null || stored === null ? err(notFound(`No course "${courseId}" in this tenant`)) : ok({ existing, stored });
};

export const updateCourseReach = async (
  ctx: Ctx,
  input: CourseReachChanges & { id: string },
  deps: CourseShellDeps & { courses: CourseReachCourses & Pick<CourseReachRepository, 'patchReach'> },
): Promise<Result<Course, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const found = await courseInScope(tenant.value, input.id, deps.courses);
  if (!found.ok) return found;
  const { existing, stored } = found.value;
  const publiclyVisible = input.publiclyVisible ?? stored.publiclyVisible;
  if (storedSalesUrlRefusedOnOpening(stored, { publiclyVisible, archived: stored.archived }, input.salesUrl !== undefined)) {
    return err(validation(CHANGE_PROPOSAL_COURSE_REFUSALS.storedSalesUrlBecomesActive));
  }
  const snapshot = snapshotOf(ctx, 'course', existing.id, existing, deps);
  if (!snapshot.ok) return snapshot;
  const changes: CourseReachChanges = {
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.publiclyVisible === undefined ? {} : { publiclyVisible: input.publiclyVisible }),
    ...(input.salesUrl === undefined ? {} : { salesUrl: input.salesUrl }),
  };
  const saved = await deps.courses.patchReach(tenant.value, existing.id, changes, snapshot.value);
  if (!saved) return err(notFound(`No course "${input.id}" in this tenant`));
  const offerChanged = (input.name !== undefined && input.name !== stored.name)
    || (input.salesUrl !== undefined && input.salesUrl !== stored.salesUrl);
  if (publiclyVisible !== stored.publiclyVisible || (publiclyVisible && offerChanged)) await deps.products.bumpContentVersion(tenant.value);
  return ok(saved);
};

export const changeCourseArchiveInScope = async (
  ctx: Ctx,
  input: { courseId: string; archived: boolean },
  deps: CourseShellDeps & { courses: CourseReachCourses & Pick<CourseArchiveRepository, 'setArchived'> },
): Promise<Result<Course, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const found = await courseInScope(tenant.value, input.courseId, deps.courses);
  if (!found.ok) return found;
  const { existing, stored } = found.value;
  if (stored.archived === input.archived) return ok(existing);
  if (storedSalesUrlRefusedOnOpening(stored, { publiclyVisible: stored.publiclyVisible, archived: input.archived }, false)) {
    return err(validation(CHANGE_PROPOSAL_COURSE_REFUSALS.storedSalesUrlBlocksRestore));
  }
  const snapshot = snapshotOf(ctx, 'course', existing.id, existing, deps);
  if (!snapshot.ok) return snapshot;
  const saved = await deps.courses.setArchived(tenant.value, existing.id, input.archived ? deps.clock.nowIso() : null, snapshot.value);
  if (saved.kind === 'not_found') return err(notFound(`No course "${input.courseId}" in this tenant`));
  if (saved.kind === 'referenced') return err(validation(CHANGE_PROPOSAL_COURSE_REFUSALS.namedByProduct));
  await deps.products.bumpContentVersion(tenant.value);
  return ok(saved.course);
};

export const createLessonShell = async (
  ctx: Ctx,
  input: { name: string },
  deps: Pick<CourseShellDeps, 'ids' | 'clock'> & { structure: Pick<CourseStructureRepository, 'createLesson'> },
): Promise<Result<CourseLesson, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const lesson: CourseLesson = {
    id: deps.ids.nextId(),
    tenantId: tenant.value,
    name: input.name,
    isPreview: false,
    contents: [],
    legacyId: null,
    createdAt: deps.clock.nowIso(),
  };
  await deps.structure.createLesson(tenant.value, lesson);
  return ok(lesson);
};

export const renameLessonInScope = async (
  ctx: Ctx,
  input: { id: string; name: string },
  deps: CourseShellDeps & { lessons: Pick<CourseLessonRepository, 'findByIds'>; structure: Pick<CourseStructureRepository, 'renameLesson'> },
): Promise<Result<{ id: string }, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const [existing] = await deps.lessons.findByIds(tenant.value, [input.id]);
  if (existing === undefined) return err(notFound(`No lesson "${input.id}" in this tenant`));
  const snapshot = snapshotOf(ctx, 'course_lesson', existing.id, existing, deps);
  if (!snapshot.ok) return snapshot;
  if (!await deps.structure.renameLesson(tenant.value, existing.id, input.name, snapshot.value)) {
    return err(notFound(`No lesson "${input.id}" in this tenant`));
  }
  if (existing.isPreview) await deps.products.bumpContentVersion(tenant.value);
  return ok({ id: existing.id });
};

export const replaceLessonContentsInScope = async (
  ctx: Ctx,
  input: { id: string; contents: readonly ProposedLessonContentEntry[] },
  deps: CourseShellDeps & {
    lessons: Pick<CourseLessonRepository, 'findByIds'>;
    structure: Pick<CourseStructureRepository, 'lessonContentForProposal' | 'replaceLessonContents'>;
  },
): Promise<Result<{ id: string }, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const stored = await deps.structure.lessonContentForProposal(tenant.value, input.id);
  const [existing] = await deps.lessons.findByIds(tenant.value, [input.id]);
  if (stored === null || existing === undefined) return err(notFound(`No lesson "${input.id}" in this tenant`));
  const contents = resolvedLessonContents(input.contents, stored.contents);
  if (contents === null) return err(validation('The new lesson content names a block the current content does not hold'));
  if (sameLessonContents(contents, stored.contents)) return ok({ id: existing.id });
  const snapshot = snapshotOf(ctx, 'course_lesson', existing.id, existing, deps);
  if (!snapshot.ok) return snapshot;
  if (!await deps.structure.replaceLessonContents(tenant.value, existing.id, contents, snapshot.value)) {
    return err(notFound(`No lesson "${input.id}" in this tenant`));
  }
  if (existing.isPreview) await deps.products.bumpContentVersion(tenant.value);
  return ok({ id: existing.id });
};

export const setLessonDurationInScope = async (
  ctx: Ctx,
  input: { id: string; durationMinutes: number | null },
  deps: CourseShellDeps & {
    lessons: Pick<CourseLessonRepository, 'findByIds'>;
    structure: Pick<CourseStructureRepository, 'lessonDurationForProposal' | 'setLessonDuration'>;
  },
): Promise<Result<{ id: string }, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const stored = await deps.structure.lessonDurationForProposal(tenant.value, input.id);
  const [existing] = await deps.lessons.findByIds(tenant.value, [input.id]);
  if (stored === null || existing === undefined) return err(notFound(`No lesson "${input.id}" in this tenant`));
  if (stored.durationMinutes === input.durationMinutes) return ok({ id: existing.id });
  const snapshot = snapshotOf(ctx, 'course_lesson', existing.id, existing, deps);
  if (!snapshot.ok) return snapshot;
  if (!await deps.structure.setLessonDuration(tenant.value, existing.id, input.durationMinutes, snapshot.value)) {
    return err(notFound(`No lesson "${input.id}" in this tenant`));
  }
  if (existing.isPreview) await deps.products.bumpContentVersion(tenant.value);
  return ok({ id: existing.id });
};

export const setLessonPreviewInScope = async (
  ctx: Ctx,
  input: { id: string; isPreview: boolean },
  deps: CourseShellDeps & {
    lessons: Pick<CourseLessonRepository, 'findByIds'>;
    structure: Pick<CourseStructureRepository, 'lessonPreviewForProposal' | 'setLessonPreview'>;
  },
): Promise<Result<{ id: string }, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const stored = await deps.structure.lessonPreviewForProposal(tenant.value, input.id);
  const [existing] = await deps.lessons.findByIds(tenant.value, [input.id]);
  if (stored === null || existing === undefined) return err(notFound(`No lesson "${input.id}" in this tenant`));
  if (stored.isPreview === input.isPreview) return ok({ id: existing.id });
  if (input.isPreview && !lessonPreviewAllowed(stored.placingCourses)) return err(validation(LESSON_PREVIEW_NEEDS_PUBLIC_COURSE));
  const snapshot = snapshotOf(ctx, 'course_lesson', existing.id, existing, deps);
  if (!snapshot.ok) return snapshot;
  if (!await deps.structure.setLessonPreview(tenant.value, existing.id, input.isPreview, snapshot.value)) {
    return err(notFound(`No lesson "${input.id}" in this tenant`));
  }
  await deps.products.bumpContentVersion(tenant.value);
  return ok({ id: existing.id });
};

export const renameModuleInScope = async (
  ctx: Ctx,
  input: { id: string } & Pick<CourseModuleFieldChanges, 'title' | 'prefix'>,
  deps: Pick<CourseShellDeps, 'ids' | 'clock'> & { modules: Pick<CourseModuleRepository, 'findByIds'>; structure: Pick<CourseStructureRepository, 'renameModule'> },
): Promise<Result<{ id: string }, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const [existing] = await deps.modules.findByIds(tenant.value, [input.id]);
  if (existing === undefined) return err(notFound(`No module "${input.id}" in this tenant`));
  const snapshot = snapshotOf(ctx, 'course_module', existing.id, existing, deps);
  if (!snapshot.ok) return snapshot;
  const changes = {
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
  };
  return await deps.structure.renameModule(tenant.value, existing.id, changes, snapshot.value)
    ? ok({ id: existing.id })
    : err(notFound(`No module "${input.id}" in this tenant`));
};

export interface ModuleInCourseInput {
  courseId: string;
  title: string;
  prefix: string | null;
  chapters: Array<{ id: string; name: string; entries: Array<{ id: string; lessonId: string }> }>;
}

export const createModuleInCourse = async (
  ctx: Ctx,
  input: ModuleInCourseInput,
  deps: Pick<CourseShellDeps, 'ids' | 'clock'> & { structure: Pick<CourseStructureRepository, 'lessonShells' | 'insertModuleInCourse'> },
): Promise<Result<CourseModule, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const lessonIds = unique(input.chapters.flatMap((chapter) => chapter.entries.map((entry) => entry.lessonId)));
  const shells = await deps.structure.lessonShells(tenant.value, lessonIds);
  const names = new Map(shells.map((shell) => [shell.id, shell.name]));
  if (lessonIds.some((lessonId) => !names.has(lessonId))) return err(validation('Module chapters may only reference lessons from the same tenant'));
  const module: CourseModule = {
    id: deps.ids.nextId(),
    tenantId: tenant.value,
    courseIds: [input.courseId],
    title: input.title,
    prefix: input.prefix,
    name: computeCourseModuleName(input.prefix, input.title),
    chapters: input.chapters.map((chapter) => ({
      id: chapter.id,
      name: chapter.name,
      contents: chapter.entries.map((entry) => ({ id: entry.id, name: names.get(entry.lessonId) ?? '', lessonId: entry.lessonId })),
    })),
    legacyId: null,
    createdAt: deps.clock.nowIso(),
  };
  const inserted = await deps.structure.insertModuleInCourse(tenant.value, input.courseId, module);
  return inserted ? ok(module) : err(notFound(`No course "${input.courseId}" in this tenant`));
};

export const createModule = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseManagementDeps,
): Promise<Result<CourseModule, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const parsed = newCourseModuleSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid module', parsed.error.flatten()));

  const courseCheck = await validateCourseIds(tenant.value, parsed.data.courseIds, deps);
  if (!courseCheck.ok) return courseCheck;
  const lessonCheck = await validateChapterLessons(tenant.value, parsed.data.chapters, deps);
  if (!lessonCheck.ok) return lessonCheck;

  const module: CourseModule = {
    id: deps.ids.nextId(),
    tenantId: tenant.value,
    courseIds: unique(parsed.data.courseIds),
    title: parsed.data.title,
    prefix: parsed.data.prefix,
    name: computeCourseModuleName(parsed.data.prefix, parsed.data.title),
    chapters: parsed.data.chapters,
    legacyId: parsed.data.legacyId,
    createdAt: deps.clock.nowIso(),
  };
  await deps.modules.create(tenant.value, module);
  return ok(module);
};

export const updateModule = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseWriteDeps,
): Promise<Result<CourseModule, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const parsed = updateCourseModuleInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid module update', parsed.error.flatten()));
  const request = parsed.data;

  return deps.courseWrites.run(tenant.value, { moduleId: request.id }, async (locked, repositories) => {
    const existing = locked.module;
    if (existing === null) return err(notFound(`No module "${request.id}" in this tenant`));

    if (request.chapters) {
      const lessonCheck = await validateChapterLessons(tenant.value, request.chapters, repositories);
      if (!lessonCheck.ok) return lessonCheck;
    }

    const snapshot = snapshotOf(ctx, 'course_module', existing.id, existing, deps);
    if (!snapshot.ok) return snapshot;

    const changes: CourseModuleFieldChanges = {
      ...(request.title === undefined ? {} : { title: request.title }),
      ...(request.prefix === undefined ? {} : { prefix: request.prefix }),
      ...(request.chapters === undefined ? {} : { chapters: request.chapters }),
    };
    const saved = await repositories.modules.updateFields(tenant.value, existing.id, changes, snapshot.value);
    return saved ? ok(saved) : err(notFound(`No module "${request.id}" in this tenant`));
  });
};

export const createLesson = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseManagementDeps,
): Promise<Result<CourseLesson, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const parsed = newCourseLessonSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid lesson', parsed.error.flatten()));
  if (parsed.data.isPreview) return err(validation(LESSON_PREVIEW_NEEDS_PUBLIC_COURSE));

  const lesson: CourseLesson = {
    id: deps.ids.nextId(),
    tenantId: tenant.value,
    name: parsed.data.name,
    isPreview: parsed.data.isPreview,
    contents: parsed.data.contents,
    ...(parsed.data.durationMinutes === undefined
      ? {}
      : { durationMinutes: parsed.data.durationMinutes }),
    legacyId: parsed.data.legacyId,
    createdAt: deps.clock.nowIso(),
  };
  await deps.lessons.create(tenant.value, lesson);
  if (lesson.isPreview) await deps.products.bumpContentVersion(tenant.value);
  return ok(lesson);
};

export const updateLesson = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseWriteDeps,
): Promise<Result<CourseLesson, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const parsed = updateCourseLessonInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid lesson update', parsed.error.flatten()));
  const request = parsed.data;

  const written = await deps.courseWrites.run(tenant.value, { lessonId: request.id }, async (locked, repositories) => {
    const existing = locked.lesson;
    if (existing === null) return err(notFound(`No lesson "${request.id}" in this tenant`));

    if (request.isPreview === true && !existing.isPreview) {
      const allowed = await previewAllowed(tenant.value, existing.id, repositories);
      if (!allowed) return err(validation(LESSON_PREVIEW_NEEDS_PUBLIC_COURSE));
    }

    const snapshot = snapshotOf(ctx, 'course_lesson', existing.id, existing, deps);
    if (!snapshot.ok) return snapshot;

    const changes: CourseLessonFieldChanges = {
      ...(request.name === undefined ? {} : { name: request.name }),
      ...(request.isPreview === undefined ? {} : { isPreview: request.isPreview }),
      ...(request.contents === undefined ? {} : { contents: request.contents }),
      ...(request.durationMinutes === undefined ? {} : { durationMinutes: request.durationMinutes }),
    };
    const saved = await repositories.lessons.updateFields(tenant.value, existing.id, changes, snapshot.value);
    if (saved === null) return err(notFound(`No lesson "${request.id}" in this tenant`));
    return ok({ lesson: saved, reachesPreview: existing.isPreview || saved.isPreview });
  });
  if (!written.ok) return written;
  if (written.value.reachesPreview) await deps.products.bumpContentVersion(tenant.value);
  return ok(written.value.lesson);
};

export const attachModuleToCourse = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseWriteDeps,
): Promise<Result<CourseModule, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const parsed = attachModuleToCourseInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid module attachment', parsed.error.flatten()));
  const { courseId, moduleId } = parsed.data;

  return deps.courseWrites.run(tenant.value, { courseId, moduleId }, async ({ course, module }, repositories) => {
    if (!course) return err(notFound(`No course "${courseId}" in this tenant`));
    if (!module) return err(notFound(`No module "${moduleId}" in this tenant`));
    if (module.courseIds.includes(course.id)) return ok(module);

    const saved = await repositories.modules.updateFields(tenant.value, module.id, { courseIds: [...module.courseIds, course.id] });
    if (!saved) return err(notFound(`No module "${moduleId}" in this tenant`));

    if (!course.moduleOrder.includes(module.id)) {
      const snapshot = snapshotOf(ctx, 'course', course.id, course, deps);
      if (!snapshot.ok) return snapshot;
      const ordered = await repositories.courses.updateFields(
        tenant.value, course.id, { moduleOrder: [...course.moduleOrder, module.id] }, snapshot.value,
      );
      if (!ordered) return err(notFound(`No course "${courseId}" in this tenant`));
    }
    return ok(saved);
  });
}

export const detachModuleFromCourse = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseWriteDeps,
): Promise<Result<CourseModule, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const parsed = detachModuleFromCourseInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid module detachment', parsed.error.flatten()));
  const { courseId, moduleId } = parsed.data;

  return deps.courseWrites.run(tenant.value, { courseId, moduleId }, async ({ course, module }, repositories) => {
    if (!course) return err(notFound(`No course "${courseId}" in this tenant`));
    if (!module) return err(notFound(`No module "${moduleId}" in this tenant`));
    if (!module.courseIds.includes(course.id)) return ok(module);

    const saved = await repositories.modules.updateFields(tenant.value, module.id, {
      courseIds: module.courseIds.filter((attachedCourseId) => attachedCourseId !== course.id),
    });
    if (!saved) return err(notFound(`No module "${moduleId}" in this tenant`));

    if (course.moduleOrder.includes(module.id)) {
      const snapshot = snapshotOf(ctx, 'course', course.id, course, deps);
      if (!snapshot.ok) return snapshot;
      const ordered = await repositories.courses.updateFields(
        tenant.value, course.id, { moduleOrder: course.moduleOrder.filter((orderedId) => orderedId !== module.id) }, snapshot.value,
      );
      if (!ordered) return err(notFound(`No course "${courseId}" in this tenant`));
    }
    return ok(saved);
  });
}

const collectLessonReferences = async (
  tenantId: string,
  lesson: CourseLesson,
  deps: Pick<CourseManagementDeps, 'courses' | 'modules' | 'products' | 'progress'>,
): Promise<LessonReferences> => {
  const [modules, products, progressCount, referencingCourses] = await Promise.all([
    deps.modules.list(tenantId),
    deps.products.listByTenant(tenantId),
    deps.progress.countReferencingLesson(tenantId, lesson.id),
    coursesReferencingLesson(tenantId, lesson.id, deps),
  ]);

  const chapters: LessonReferenceChapter[] = [];
  for (const module of modules) {
    for (const chapter of module.chapters) {
      for (const content of chapter.contents) {
        if (content.lessonId !== lesson.id) continue;
        chapters.push({
          moduleId: module.id,
          moduleName: module.name,
          chapterId: chapter.id,
          chapterName: chapter.name,
          contentId: content.id,
          contentName: content.name,
        });
      }
    }
  }

  const referencesLesson = (item: AccessItem): boolean =>
    item.level === 'lessons' && item.lessonIds.includes(lesson.id);
  const productRefs: LessonReferenceProduct[] = products
    .filter((product) => product.accessItems.some(referencesLesson))
    .map((product) => ({ productId: product.id, productTitle: product.title }));

  const courseRefs: LessonReferenceCourse[] = referencingCourses.map((course) => ({
    courseId: course.id,
    courseName: course.name,
    publiclyVisible: course.publiclyVisible,
  }));

  return {
    lessonId: lesson.id,
    lessonName: lesson.name,
    chapters,
    courses: courseRefs,
    products: productRefs,
    progressCount,
  };
};

export const listLessonReferences = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseManagementDeps,
): Promise<Result<LessonReferences, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:read');
  if (!tenant.ok) return tenant;
  const parsed = deleteCourseLessonInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid lesson reference query', parsed.error.flatten()));

  const lesson = await deps.lessons.findById(tenant.value, parsed.data.id);
  if (!lesson) return err(notFound(`No lesson "${parsed.data.id}" in this tenant`));

  return ok(await collectLessonReferences(tenant.value, lesson, deps));
};

const withoutLesson = (item: AccessItem, lessonId: string): AccessItem | null => {
  if (item.level !== 'lessons') return item;
  const lessonIds = item.lessonIds.filter((id) => id !== lessonId);
  if (lessonIds.length === 0) return null;
  return { ...item, lessonIds };
};

const LESSON_CLEANUP_ATTEMPTS = 3;

export const deleteLesson = async (
  ctx: Ctx,
  input: unknown,
  deps: CourseWriteDeps,
): Promise<Result<LessonReferences, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'course:write');
  if (!tenant.ok) return tenant;
  const parsed = deleteCourseLessonInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid lesson deletion', parsed.error.flatten()));

  const lesson = await deps.lessons.findById(tenant.value, parsed.data.id);
  if (!lesson) return err(notFound(`No lesson "${parsed.data.id}" in this tenant`));

  const references = await collectLessonReferences(tenant.value, lesson, deps);

  await deleteLessonAttachmentObjects(ctx, lesson.id, deps);

  const deleted = await deps.lessons.delete(tenant.value, lesson.id);
  if (!deleted) return err(notFound(`No lesson "${parsed.data.id}" in this tenant`));
  const cleaned = await removeDeletedLessonReferences(ctx, tenant.value, lesson, deps);

  return cleaned.ok ? ok(references) : cleaned;
};

const removeDeletedLessonReferences = async (
  ctx: Ctx,
  tenantId: string,
  lesson: CourseLesson,
  deps: CourseWriteDeps,
): Promise<Result<void, AppError>> => {
  const passOverBusy = (subject: string, cleaned: Result<void, AppError> | 'busy'): Result<void, AppError> => {
    if (cleaned !== 'busy') return cleaned;
    deps.logger.error(`[lesson-delete] tenant "${tenantId}" deleted lesson "${lesson.id}" but could not update ${subject}: it stayed busy`);
    return ok(undefined);
  };

  if (lesson.isPreview) {
    const bumped = passOverBusy('the content version', await bumpContentVersionUnlessBusy(tenantId, deps));
    if (!bumped.ok) return bumped;
  }
  for (const listed of await deps.modules.list(tenantId)) {
    if (!moduleNamesLesson(listed, lesson.id)) continue;
    const cleaned = passOverBusy(`module "${listed.id}"`, await removeLessonFromModule(ctx, tenantId, listed.id, lesson.id, deps));
    if (!cleaned.ok) return cleaned;
  }
  for (const listed of await deps.products.listByTenant(tenantId)) {
    if (!namesLesson(listed, lesson.id)) continue;
    const cleaned = passOverBusy(`product "${listed.id}"`, await removeLessonFromProduct(ctx, tenantId, listed.id, lesson.id, deps));
    if (!cleaned.ok) return cleaned;
  }
  return ok(undefined);
};

const bumpContentVersionUnlessBusy = (tenantId: string, deps: CourseWriteDeps): Promise<Result<void, AppError> | 'busy'> =>
  deps.courseWrites.runUnlessBusy(tenantId, {}, async (_locked, repositories) => {
    await repositories.products.bumpContentVersion(tenantId);
    return ok(undefined);
  });

const moduleNamesLesson = (module: CourseModule, lessonId: string): boolean =>
  module.chapters.some((chapter) => chapter.contents.some((content) => content.lessonId === lessonId));

const removeLessonFromModule = (
  ctx: Ctx,
  tenantId: string,
  moduleId: string,
  lessonId: string,
  deps: CourseWriteDeps,
): Promise<Result<void, AppError> | 'busy'> =>
  deps.courseWrites.runUnlessBusy(tenantId, { moduleId }, async ({ module }, repositories) => {
    if (module === null || !moduleNamesLesson(module, lessonId)) return ok(undefined);
    const chapters: Chapter[] = module.chapters.map((chapter) => ({
      ...chapter,
      contents: chapter.contents.filter((content) => content.lessonId !== lessonId),
    }));
    const snapshot = snapshotOf(ctx, 'course_module', module.id, module, deps);
    if (!snapshot.ok) return snapshot;
    await repositories.modules.updateFields(tenantId, module.id, { chapters }, snapshot.value);
    return ok(undefined);
  });

const namesLesson = (product: Product, lessonId: string): boolean =>
  product.accessItems.some((item) => item.level === 'lessons' && item.lessonIds.includes(lessonId));

const accessItemsWithoutLesson = (product: Product, lessonId: string): AccessItem[] | null =>
  namesLesson(product, lessonId)
    ? product.accessItems.map((item) => withoutLesson(item, lessonId)).filter((item): item is AccessItem => item !== null)
    : null;

const removeLessonFromProduct = async (
  ctx: Ctx,
  tenantId: string,
  productId: string,
  lessonId: string,
  deps: CourseManagementDeps,
): Promise<Result<void, AppError> | 'busy'> => {
  for (let attempt = 0; attempt < LESSON_CLEANUP_ATTEMPTS; attempt += 1) {
    const cleaned = await deps.products.updateAccessItems(
      tenantId,
      productId,
      (product) => accessItemsWithoutLesson(product, lessonId),
      (product) => snapshotOf(ctx, 'product', product.id, product, deps),
    );
    if (cleaned === 'busy') continue;
    if (cleaned !== null && cleaned !== 'course_unavailable' && !cleaned.ok) return cleaned;
    return ok(undefined);
  }
  return 'busy';
};

type ProductAccessItemsDeps = ProductAccessCatalog & Pick<CourseManagementDeps, 'products' | 'ids' | 'clock'> & {
  accessCheck?: ProductAccessCheck;
  checkoutConsentDefinitions: Pick<ConsentDefinitionRepository, 'findById'>;
};

const productAccessBusy = (): AppError =>
  appError('unavailable', 'The product is busy; nothing was changed, retry the request', { retryAfterSeconds: 1 });

export const updateProductAccessItems = async (
  ctx: Ctx,
  input: UpdateProductAccessItemsInput,
  deps: ProductAccessItemsDeps,
): Promise<Result<Product, AppError>> => {
  const tenant = requireStaffTenant(ctx, 'product:access:write');
  if (!tenant.ok) return tenant;
  const parsed = updateProductAccessItemsInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid product access items', parsed.error.flatten()));

  const product = await deps.products.findById(tenant.value, parsed.data.id);
  if (!product) return err(notFound(`No product "${parsed.data.id}" in this tenant`));

  if (product.type === 'physical' && parsed.data.accessItems.length > 0) {
    return err(validation('Physical products cannot grant access items'));
  }

  const storedConsentIds = new Set(product.checkoutConsentDefinitionIds ?? []);
  for (const id of new Set(parsed.data.checkoutConsentDefinitionIds ?? [])) {
    if (storedConsentIds.has(id)) continue;
    if (await deps.checkoutConsentDefinitions.findById(tenant.value, id) === null) {
      return err(validation('A checkout consent definition was not found in this workspace', { reason: 'checkout_consent_not_found' }));
    }
  }

  const accessCheck = deps.accessCheck ?? 'now';
  const accessItems = sameAccessItems(parsed.data.accessItems, product.accessItems) ? null : parsed.data.accessItems;
  if (accessItems === null && parsed.data.checkoutConsentDefinitionIds === undefined) return ok(product);
  if (accessCheck === 'now' && accessItems !== null) {
    const checked = await checkProductAccessItems(tenant.value, accessItems, deps);
    if (!checked.ok) return checked;
  }

  const updated = await deps.products.updateAccessItems(
    tenant.value,
    product.id,
    accessItems,
    (replaced) => snapshotOf(ctx, 'product', replaced.id, replaced, deps),
    parsed.data.checkoutConsentDefinitionIds,
    { archivedCourses: accessCheck === 'now' ? 'refuse' : 'write' },
  );
  if (updated === 'course_unavailable') {
    return err(validation(PRODUCT_ACCESS_COURSE_MESSAGE));
  }
  if (updated === 'busy') return err(productAccessBusy());
  if (updated === null) return err(notFound(`No product "${parsed.data.id}" in this tenant`));
  if (updated.ok && parsed.data.checkoutConsentDefinitionIds !== undefined) {
    await deps.products.bumpContentVersion(tenant.value);
  }
  return updated;
};
