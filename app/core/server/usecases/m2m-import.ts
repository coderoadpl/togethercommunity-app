import {
  appError,
  buildSnapshot,
  canonicalImportPayload,
  computeCourseModuleName,
  err,
  IMPORT_VERSION_AUTHOR_FALLBACK,
  importContentKindSchema,
  importKindSchema,
  importRecordSchema,
  importCourseRecordSchema,
  importLessonRecordSchema,
  importModuleRecordSchema,
  importProductRecordSchema,
  productImagesSchema,
  resolveProductVat,
  salesChannelAllowed,
  personalizationAllowed,
  PERSONALIZATION_MEMBERSHIP_MESSAGE,
  SALES_LINKS_ONLY_MEMBERSHIP_MESSAGE,
  importPublicAssetPathSchema,
  importValidateRequestSchema,
  importWriteRequestSchema,
  ok,
  slugReserved,
  trimTrailing,
  validation,
  type AccessItem,
  type AppError,
  type Chapter,
  type Course,
  type CourseLesson,
  type CourseModule,
  type EntityKind,
  type ImportAuditEvent,
  type ImportBatchResponse,
  type ImportBatchResult,
  type ImportContentKind,
  type ImportCourseRecord,
  type ImportLessonRecord,
  type LessonEditionInput,
  type ImportModuleRecord,
  type ImportProductRecord,
  type ImportValidationResponse,
  type ImportValidateRequest,
  type ImportWriteRequest,
  type ImportKind,
  type ImportRecord,
  type Product,
  type ProductImage,
  type Result,
  type TenantApiKey,
} from '#core/domain/index.js';

import {
  cacheImportContentReaders,
  checkImportCreatedAt,
  emptyImportReferenceMaps,
  memoizeImportRead,
  rememberImportReference,
  resolveImportReference,
  type ImportReferenceMaps,
} from './m2m-import-context.js';

import { authorizeRequiredTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import { tenantUrl } from '../tenant-url.js';
import type {
  ApiKeyRateLimitRepository,
  Clock,
  ContentHash,
  CourseContentWriteReachability,
  CourseLessonRepository,
  CourseModuleRepository,
  CourseRepository,
  EntityVersionRecord,
  IdGenerator,
  ImportAuditEventRepository,
  ImportContentMutation,
  ImportContentPlan,
  ImportContentRepository,
  ImportLockedState,
  ImportLockedTarget,
  ProductRepository,
  TenantRepository,
  TenantDomainRepository,
} from '../ports.js';
import { aggregateAccessItems, buildAccessLookup } from './access.js';
import {
  prepareM2mRedirectValidationRecord,
  type M2mImportRedirectReaders,
} from './m2m-import-redirects.js';
import {
  prepareM2mUsersValidationRecord,
  type M2mImportUsersReaders,
} from './m2m-import-users.js';

type ImportReaders = {
  tenants?: Pick<TenantRepository, 'findSettings'>;
  courses: Pick<CourseRepository, 'findById'>;
  modules: Pick<CourseModuleRepository, 'findById' | 'list'>;
  lessons: Pick<CourseLessonRepository, 'findById'>;
  products: Pick<ProductRepository, 'findById' | 'listByTenant' | 'listPublishedByTenant'>;
  importAuditEvents: Pick<ImportAuditEventRepository, 'findLatestByImportKey'>;
  hash: ContentHash;
};

type ImportAssetUrlDeps = {
  tenantDomains: Pick<TenantDomainRepository, 'listByTenant'>;
  appBaseUrl: string;
  baseDomain: string;
  singleTenantMode: boolean;
};

export type M2mImportValidationDeps = ImportReaders
  & M2mImportUsersReaders
  & M2mImportRedirectReaders
  & ImportAssetUrlDeps
  & { clock: Clock };

export type M2mImportContentDeps = ImportReaders & ImportAssetUrlDeps & {
  importContent: ImportContentRepository;
  ids: IdGenerator;
  clock: Clock;
};

export type M2mImportRateLimitDeps = {
  importHourlyValidationRecordLimit: number;
  importDailyMemberRecordLimit: number;
  importDailyRecordLimit: number;
  rateLimits: ApiKeyRateLimitRepository;
  clock: Clock;
};

type PredictedAction = {
  action: 'created' | 'updated' | 'unchanged';
  id: string;
};

type PreparedContent = { omitsCreatedAt: boolean } & (
  | { kind: 'course'; importKey: string; payloadHash: string; action: PredictedAction['action']; resource: Course }
  | { kind: 'module'; importKey: string; payloadHash: string; action: PredictedAction['action']; resource: CourseModule }
  | { kind: 'lesson'; importKey: string; payloadHash: string; action: PredictedAction['action']; resource: CourseLesson; edition?: LessonEditionInput }
  | { kind: 'product'; importKey: string; payloadHash: string; action: PredictedAction['action']; resource: Product; resourceFrom: (stored: Product | null) => Result<Product, AppError> }
);

type PublishedReachability = {
  courseIds: Set<string>;
  moduleIds: Set<string>;
  lessonIds: Set<string>;
};

type ImportNormalizationInfo = {
  message: string;
};

type ImportAssetUrlNormalizer = (value: string | null) => Promise<{ value: string | null; changed: boolean }>;

const hostnameOf = (value: string): string =>
  trimTrailing(value, '.').toLowerCase();

const tenantHostnames = async (
  tenantId: string,
  tenantSlug: string | null,
  deps: ImportAssetUrlDeps,
): Promise<Set<string>> => {
  const hostnames = new Set<string>();
  const tenantHost = deps.singleTenantMode
    ? new URL(deps.appBaseUrl).hostname
    : new URL(tenantUrl(tenantSlug, '/', deps)).hostname;
  hostnames.add(hostnameOf(tenantHost));
  const domains = await deps.tenantDomains.listByTenant(tenantId);
  for (const domain of domains) {
    if (domain.kind === 'custom' && domain.verified) hostnames.add(hostnameOf(domain.domain));
  }
  return hostnames;
};

const createImportAssetUrlNormalizer = (
  tenantId: string,
  tenantSlug: string | null,
  deps: ImportAssetUrlDeps,
): ImportAssetUrlNormalizer => {
  let cachedHostnames: Promise<Set<string>> | undefined;
  return async (value) => {
    if (value === null) return { value, changed: false };
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return { value, changed: false };
    }
    if (!importPublicAssetPathSchema.safeParse(url.pathname).success) return { value, changed: false };
    const hostnames = await (cachedHostnames ??= tenantHostnames(tenantId, tenantSlug, deps));
    return hostnames.has(hostnameOf(url.hostname))
      ? { value: url.pathname, changed: url.pathname !== value }
      : { value, changed: false };
  };
};

const normalizeField = async (
  label: string,
  value: string | null,
  normalizeAssetUrl: ImportAssetUrlNormalizer,
): Promise<{ value: string | null; info: ImportNormalizationInfo | null }> => {
  const normalized = await normalizeAssetUrl(value);
  return {
    value: normalized.value,
    info: normalized.changed ? { message: `${label} normalized to ${normalized.value ?? ''}` } : null,
  };
};

const normalizeProductAssetUrls = async <R extends { coverUrl: string | null; images?: ProductImage[] | undefined }>(
  record: R,
  normalizeAssetUrl: ImportAssetUrlNormalizer,
): Promise<{ record: R; infos: ImportNormalizationInfo[] }> => {
  const coverUrl = await normalizeField('coverUrl', record.coverUrl, normalizeAssetUrl);
  const images = record.images === undefined ? undefined : await Promise.all(record.images.map(async (image, index) => {
    const url = await normalizeField(`images[${String(index)}].url`, image.url, normalizeAssetUrl);
    return { image: { url: url.value ?? image.url, alt: image.alt }, info: url.info };
  }));
  return {
    record: {
      ...record,
      coverUrl: coverUrl.value,
      ...(images === undefined ? {} : { images: images.map((entry) => entry.image) }),
    },
    infos: [coverUrl.info, ...(images ?? []).map((entry) => entry.info)].filter((info) => info !== null),
  };
};

type ContentImportRecord = Extract<ImportRecord, { kind: ImportContentKind }>;

const parseContentRecord = (kind: ImportContentKind, record: unknown) => {
  if (kind === 'course') return importCourseRecordSchema.transform((data) => ({ ...data, kind })).safeParse(record);
  if (kind === 'module') return importModuleRecordSchema.transform((data) => ({ ...data, kind })).safeParse(record);
  if (kind === 'lesson') return importLessonRecordSchema.transform((data) => ({ ...data, kind })).safeParse(record);
  return importProductRecordSchema.transform((data) => ({ ...data, kind })).safeParse(record);
};

const normalizeContentAssetUrls = async (
  record: ContentImportRecord,
  normalizeAssetUrl: ImportAssetUrlNormalizer,
): Promise<{
  record: ContentImportRecord;
  infos: ImportNormalizationInfo[];
}> => {
  if ('imageUrl' in record) {
    const imageUrl = await normalizeField('imageUrl', record.imageUrl, normalizeAssetUrl);
    return {
      record: { ...record, imageUrl: imageUrl.value },
      infos: imageUrl.info === null ? [] : [imageUrl.info],
    };
  }
  if ('coverUrl' in record) return normalizeProductAssetUrls(record, normalizeAssetUrl);
  return { record, infos: [] };
};

const normalizeImportRecordAssetUrls = async (
  record: ImportRecord,
  normalizeAssetUrl: ImportAssetUrlNormalizer,
): Promise<{ record: ImportRecord; infos: ImportNormalizationInfo[] }> => {
  if (record.kind === 'course') {
    const imageUrl = await normalizeField('imageUrl', record.imageUrl, normalizeAssetUrl);
    return {
      record: { ...record, imageUrl: imageUrl.value },
      infos: imageUrl.info === null ? [] : [imageUrl.info],
    };
  }
  if (record.kind === 'product') return normalizeProductAssetUrls(record, normalizeAssetUrl);
  return { record, infos: [] };
};

const reachabilityOf = ({ publishedProducts, modules: allModules }: CourseContentWriteReachability): PublishedReachability => {
  const accessItems = aggregateAccessItems(publishedProducts);
  const lookup = buildAccessLookup(accessItems);
  const courseIds = new Set(accessItems.map((item) => item.courseId));
  const reachableModules = allModules.filter((module) =>
    lookup.moduleIds.has(module.id) || module.courseIds.some((courseId) => courseIds.has(courseId)),
  );
  const moduleIds = new Set([
    ...lookup.moduleIds,
    ...reachableModules.map((module) => module.id),
  ]);
  const lessonIds = new Set([
    ...lookup.lessonIds,
    ...reachableModules.flatMap((module) =>
      module.chapters.flatMap((chapter) => chapter.contents.map((content) => content.lessonId)),
    ),
  ]);
  return { courseIds, moduleIds, lessonIds };
};

const publishedReachability = async (
  tenantId: string,
  deps: ImportReaders,
): Promise<PublishedReachability> => reachabilityOf({
  publishedProducts: await deps.products.listPublishedByTenant(tenantId),
  modules: await deps.modules.list(tenantId),
});

const lazyPublishedReachability = (
  tenantId: string,
  deps: ImportReaders,
): (() => Promise<PublishedReachability>) => {
  let cached: Promise<PublishedReachability> | undefined;
  return () => cached ??= publishedReachability(tenantId, deps);
};

const reachableIds = (
  reachability: PublishedReachability,
  kind: Exclude<ImportContentKind, 'product'>,
): Set<string> => {
  if (kind === 'course') return reachability.courseIds;
  if (kind === 'module') return reachability.moduleIds;
  return reachability.lessonIds;
};

const reachableTargetRefusal = (
  kind: Exclude<ImportContentKind, 'product'>,
  importKey: string,
  target: { action: 'created' | 'updated'; id: string },
  reachability: PublishedReachability,
): AppError | null => {
  if (!reachableIds(reachability, kind).has(target.id)) return null;
  return appError('conflict', target.action === 'created'
    ? `The ${kind} id "${importKey}" is reachable from a published product and cannot be created`
    : `Imported ${kind} "${importKey}" is reachable from a published product and cannot be updated`);
};

const reachableCourseAttachmentRefusal = (
  importKey: string,
  courseIds: string[],
  reachability: PublishedReachability,
): AppError | null => courseIds.some((courseId) => reachability.courseIds.has(courseId))
  ? appError('conflict', `Imported module "${importKey}" would attach to a course reachable from a published product`)
  : null;

const reachabilityRefusal = (prepared: PreparedContent, reachability: PublishedReachability): AppError | null => {
  if (prepared.kind === 'product' || prepared.action === 'unchanged') return null;
  const attachment = prepared.kind === 'module'
    ? reachableCourseAttachmentRefusal(prepared.importKey, prepared.resource.courseIds, reachability)
    : null;
  return attachment ?? reachableTargetRefusal(
    prepared.kind, prepared.importKey, { action: prepared.action, id: prepared.resource.id }, reachability,
  );
};

const findTarget = async (
  tenantId: string,
  kind: ImportContentKind,
  id: string,
  deps: ImportReaders,
): Promise<{ id: string; published?: boolean; archivedAt?: string | null | undefined } | null> => {
  if (kind === 'course') return deps.courses.findById(tenantId, id);
  if (kind === 'module') return deps.modules.findById(tenantId, id);
  if (kind === 'lesson') return deps.lessons.findById(tenantId, id);
  return deps.products.findById(tenantId, id);
};

const resolveReference = (
  tenantId: string,
  kind: ImportContentKind,
  key: string,
  references: ImportReferenceMaps,
  deps: ImportReaders,
): Promise<Result<string, AppError>> => resolveImportReference(
  tenantId,
  kind,
  key,
  references,
  () => deps.importAuditEvents.findLatestByImportKey(tenantId, kind, key),
  (id) => findTarget(tenantId, kind, id, deps),
);

const resolveKeys = async (
  tenantId: string,
  kind: ImportContentKind,
  keys: string[],
  references: ImportReferenceMaps,
  deps: ImportReaders,
): Promise<Result<string[], AppError>> => {
  const ids: string[] = [];
  for (const key of keys) {
    const resolved = await resolveReference(tenantId, kind, key, references, deps);
    if (!resolved.ok) return resolved;
    ids.push(resolved.value);
  }
  return ok(ids);
};

const predictAction = async (
  tenantId: string,
  kind: ImportContentKind,
  importKey: string,
  payloadHash: string,
  deps: ImportReaders,
  reachable: () => Promise<PublishedReachability>,
): Promise<Result<PredictedAction, AppError>> => {
  const audit = await deps.importAuditEvents.findLatestByImportKey(tenantId, kind, importKey);
  if (audit === null) {
    const collision = await findTarget(tenantId, kind, importKey, deps);
    if (collision !== null) {
      return err(appError('conflict', `The ${kind} id "${importKey}" already belongs to a non-imported resource`));
    }
    if (kind !== 'product') {
      const refusal = reachableTargetRefusal(kind, importKey, { action: 'created', id: importKey }, await reachable());
      if (refusal !== null) return err(refusal);
    }
    return ok({ action: 'created', id: importKey });
  }
  const target = await findTarget(tenantId, kind, audit.resourceId, deps);
  if (target === null) {
    return err(appError('conflict', `Imported ${kind} "${importKey}" no longer exists`));
  }
  if (audit.payloadHash === payloadHash) {
    return ok({ action: 'unchanged', id: target.id });
  }
  if (kind === 'product' && target.published === true) {
    return err(appError('conflict', `Imported product "${importKey}" is published and cannot be updated`));
  }
  if (kind !== 'product') {
    const refusal = reachableTargetRefusal(kind, importKey, { action: 'updated', id: target.id }, await reachable());
    if (refusal !== null) return err(refusal);
  }
  return ok({ action: 'updated', id: target.id });
};

const prepareCourse = async (
  tenantId: string,
  record: ImportCourseRecord,
  payloadHash: string,
  references: ImportReferenceMaps,
  deps: ImportReaders,
  reachable: () => Promise<PublishedReachability>,
  now: string,
): Promise<Result<PreparedContent, AppError>> => {
  const moduleOrder = await resolveKeys(tenantId, 'module', record.moduleOrder, references, deps);
  if (!moduleOrder.ok) return moduleOrder;
  const predicted = await predictAction(tenantId, 'course', record.importKey, payloadHash, deps, reachable);
  if (!predicted.ok) return predicted;
  const existing = await deps.courses.findById(tenantId, predicted.value.id);
  return ok({
    kind: 'course',
    importKey: record.importKey,
    payloadHash,
    action: predicted.value.action,
    omitsCreatedAt: record.createdAt === undefined,
    resource: {
      id: predicted.value.id,
      tenantId,
      name: record.name,
      description: record.description,
      imageUrl: record.imageUrl,
      moduleOrder: moduleOrder.value,
      publiclyVisible: false,
      archivedAt: existing?.archivedAt ?? null,
      legacyId: record.legacyId ?? null,
      createdAt: record.createdAt ?? now,
    },
  });
};

const prepareModule = async (
  tenantId: string,
  record: ImportModuleRecord,
  payloadHash: string,
  references: ImportReferenceMaps,
  deps: ImportReaders,
  reachable: () => Promise<PublishedReachability>,
  now: string,
): Promise<Result<PreparedContent, AppError>> => {
  const courseIds = await resolveKeys(tenantId, 'course', record.courseKeys, references, deps);
  if (!courseIds.ok) return courseIds;
  const attachmentRefusal = reachableCourseAttachmentRefusal(record.importKey, courseIds.value, await reachable());
  if (attachmentRefusal !== null) return err(attachmentRefusal);
  const chapters: Chapter[] = [];
  for (const chapter of record.chapters) {
    const contents: Chapter['contents'] = [];
    for (const content of chapter.contents) {
      const lessonId = await resolveReference(tenantId, 'lesson', content.lessonKey, references, deps);
      if (!lessonId.ok) return lessonId;
      contents.push({ id: content.id, name: content.name, lessonId: lessonId.value });
    }
    chapters.push({ id: chapter.id, name: chapter.name, contents });
  }
  const predicted = await predictAction(tenantId, 'module', record.importKey, payloadHash, deps, reachable);
  if (!predicted.ok) return predicted;
  return ok({
    kind: 'module',
    importKey: record.importKey,
    payloadHash,
    action: predicted.value.action,
    omitsCreatedAt: record.createdAt === undefined,
    resource: {
      id: predicted.value.id,
      tenantId,
      courseIds: courseIds.value,
      title: record.title,
      prefix: record.prefix,
      name: computeCourseModuleName(record.prefix, record.title),
      chapters,
      legacyId: record.legacyId ?? null,
      createdAt: record.createdAt ?? now,
    },
  });
};

const prepareLesson = async (
  tenantId: string,
  record: ImportLessonRecord,
  payloadHash: string,
  deps: ImportReaders,
  reachable: () => Promise<PublishedReachability>,
  now: string,
): Promise<Result<PreparedContent, AppError>> => {
  const predicted = await predictAction(tenantId, 'lesson', record.importKey, payloadHash, deps, reachable);
  if (!predicted.ok) return predicted;
  return ok({
    kind: 'lesson',
    ...(record.edition === undefined ? {} : { edition: record.edition }),
    importKey: record.importKey,
    payloadHash,
    action: predicted.value.action,
    omitsCreatedAt: record.createdAt === undefined,
    resource: {
      id: predicted.value.id,
      tenantId,
      name: record.name,
      isPreview: record.isPreview,
      contents: record.contents,
      ...(record.durationMinutes === undefined ? {} : { durationMinutes: record.durationMinutes }),
      legacyId: record.legacyId ?? null,
      createdAt: record.createdAt ?? now,
    },
  });
};

const resolveAccessItems = async (
  tenantId: string,
  record: ImportProductRecord,
  references: ImportReferenceMaps,
  deps: ImportReaders,
): Promise<Result<AccessItem[], AppError>> => {
  const accessItems: AccessItem[] = [];
  for (const item of record.accessItems) {
    const courseId = await resolveReference(tenantId, 'course', item.courseKey, references, deps);
    if (!courseId.ok) return courseId;
    if (item.level === 'course') {
      const excludedModuleIds = item.excludedModuleKeys === undefined
        ? undefined
        : await resolveKeys(tenantId, 'module', item.excludedModuleKeys, references, deps);
      if (excludedModuleIds !== undefined && !excludedModuleIds.ok) return excludedModuleIds;
      accessItems.push({
        level: 'course',
        courseId: courseId.value,
        ...(excludedModuleIds === undefined ? {} : { excludedModuleIds: excludedModuleIds.value }),
      });
      continue;
    }
    if (item.level === 'modules') {
      const moduleIds = await resolveKeys(tenantId, 'module', item.moduleKeys, references, deps);
      if (!moduleIds.ok) return moduleIds;
      accessItems.push({ level: 'modules', courseId: courseId.value, moduleIds: moduleIds.value });
      continue;
    }
    const lessonIds = await resolveKeys(tenantId, 'lesson', item.lessonKeys, references, deps);
    if (!lessonIds.ok) return lessonIds;
    accessItems.push({ level: 'lessons', courseId: courseId.value, lessonIds: lessonIds.value });
  }
  return ok(accessItems);
};

const storedProductFields = (
  record: ImportProductRecord,
  stored: Product | null,
): Result<{ salesChannel: Product['salesChannel']; images: ProductImage[] }, AppError> => {
  const salesChannel = record.salesChannel ?? stored?.salesChannel ?? 'any';
  if (!salesChannelAllowed(record.type, salesChannel)) return err(validation(SALES_LINKS_ONLY_MEMBERSHIP_MESSAGE));
  const images = productImagesSchema.safeParse(record.images ?? stored?.images ?? []);
  if (!images.success) return err(validation('Invalid product images', images.error.flatten()));
  if (!personalizationAllowed(record.type, record.personalization === undefined ? stored?.personalization : record.personalization)) {
    return err(validation(PERSONALIZATION_MEMBERSHIP_MESSAGE));
  }
  return ok({ salesChannel, images: images.data });
};

const prepareProduct = async (
  tenantId: string,
  record: ImportProductRecord,
  payloadHash: string,
  references: ImportReferenceMaps,
  deps: ImportReaders,
  reachable: () => Promise<PublishedReachability>,
  now: string,
): Promise<Result<PreparedContent, AppError>> => {
  if (record.type === 'physical' && record.accessItems.length > 0) {
    return err(validation('Physical products cannot grant access items'));
  }
  const settings = await deps.tenants?.findSettings(tenantId) ?? null;
  if (record.vatRate === 'exempt' && resolveProductVat(record, settings) === null) {
    return err(validation('VAT exemption requires a legal basis'));
  }
  const vat = resolveProductVat(record, settings);
  const accessItems = await resolveAccessItems(tenantId, record, references, deps);
  if (!accessItems.ok) return accessItems;
  const predicted = await predictAction(tenantId, 'product', record.importKey, payloadHash, deps, reachable);
  if (!predicted.ok) return predicted;
  const tenantProducts = await deps.products.listByTenant(tenantId);
  const slugOwner = tenantProducts.find((product) => product.slug === record.slug);
  if (slugOwner !== undefined && slugOwner.id !== predicted.value.id) {
    return err(slugReserved(`A product with slug "${record.slug}" already exists`));
  }
  const resourceFrom = (stored: Product | null): Result<Product, AppError> => {
    const kept = storedProductFields(record, stored);
    if (!kept.ok) return kept;
    return ok({
      id: predicted.value.id,
      tenantId,
      type: record.type,
      vatRate: record.vatRate ?? null,
      vatExemptionBasis: record.vatRate === 'exempt' && vat?.kind === 'exempt' ? vat.basis : null,
      slug: record.slug,
      title: record.title,
      description: record.description,
      coverUrl: record.coverUrl,
      images: kept.value.images,
      priceCents: record.priceCents,
      currency: record.currency,
      visibility: 'listed',
      salesChannel: kept.value.salesChannel,
      deliveryMethod: 'pickup',
      compliance: record.compliance ?? null,
      ...(record.personalization === undefined ? {} : { personalization: record.personalization }),
      variantGroup: record.variantGroup ?? null,
      variantLabel: record.variantLabel ?? null,
      variantPosition: record.variantPosition ?? null,
      published: false,
      accessItems: accessItems.value,
      checkoutConsentDefinitionIds: [],
      legacyId: record.legacyId ?? null,
      createdAt: record.createdAt ?? stored?.createdAt ?? now,
    });
  };
  const resource = resourceFrom(tenantProducts.find((product) => product.id === predicted.value.id) ?? null);
  if (!resource.ok) return resource;
  return ok({
    kind: 'product',
    importKey: record.importKey,
    payloadHash,
    action: predicted.value.action,
    omitsCreatedAt: record.createdAt === undefined,
    resource: resource.value,
    resourceFrom,
  });
};

const prepareRecord = async (
  tenantId: string,
  record: ContentImportRecord,
  payloadHash: string,
  references: ImportReferenceMaps,
  deps: ImportReaders,
  reachable: () => Promise<PublishedReachability>,
  now: string,
): Promise<Result<PreparedContent, AppError>> => {
  if (record.kind === 'course') return prepareCourse(tenantId, record, payloadHash, references, deps, reachable, now);
  if (record.kind === 'module') return prepareModule(tenantId, record, payloadHash, references, deps, reachable, now);
  if (record.kind === 'lesson') return prepareLesson(tenantId, record, payloadHash, deps, reachable, now);
  return prepareProduct(tenantId, record, payloadHash, references, deps, reachable, now);
};

const recordIdentity = (value: unknown, index: number): { kind?: ImportKind; importKey: string } => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { importKey: `record-${index}` };
  const record = Object.fromEntries(Object.entries(value));
  const kind = importKindSchema.safeParse(record['kind']);
  const importKey = typeof record['importKey'] === 'string' ? record['importKey'] : `record-${index}`;
  return { ...(kind.success ? { kind: kind.data } : {}), importKey };
};

const summarize = (results: ImportBatchResult[]): ImportBatchResponse['summary'] => ({
  created: results.filter((result) => result.action === 'created').length,
  updated: results.filter((result) => result.action === 'updated').length,
  unchanged: results.filter((result) => result.action === 'unchanged').length,
  failed: results.filter((result) => result.action === 'error').length,
});

const ENTITY_KIND_BY_IMPORT_KIND: Record<ImportContentKind, EntityKind> = {
  course: 'course',
  module: 'course_module',
  lesson: 'course_lesson',
  product: 'product',
};

/**
 * The import records the state it writes, so a batch leaves the same readable
 * trail as a studio edit. An unchanged record writes nothing unless it marks an edition.
 */
const versionFor = (
  prepared: PreparedContent,
  apiKey: TenantApiKey,
  deps: Pick<M2mImportContentDeps, 'ids'>,
  now: string,
): Result<EntityVersionRecord | undefined, AppError> => {
  if (prepared.action === 'unchanged' && !(prepared.kind === 'lesson' && prepared.edition !== undefined)) return ok(undefined);
  const kind = ENTITY_KIND_BY_IMPORT_KIND[prepared.kind];
  const built = buildSnapshot(kind, prepared.resource);
  if (!built.ok) return built;
  return ok({
    id: deps.ids.nextId(),
    entityKind: kind,
    entityId: prepared.resource.id,
    schemaVersion: built.value.schemaVersion,
    payload: built.value.payload,
    createdAt: now,
    createdBy: apiKey.name.trim() === '' ? IMPORT_VERSION_AUTHOR_FALLBACK : apiKey.name.trim(),
  });
};

const mutationFor = (
  prepared: PreparedContent,
  apiKey: TenantApiKey,
  version: EntityVersionRecord | undefined,
  deps: Pick<M2mImportContentDeps, 'ids'>,
  at: string,
): ImportContentMutation => {
  const event = {
    id: deps.ids.nextId(),
    tenantId: prepared.resource.tenantId,
    apiKeyId: apiKey.id,
    kind: prepared.kind,
    importKey: prepared.importKey,
    resourceId: prepared.resource.id,
    action: prepared.action,
    payloadHash: prepared.payloadHash,
    at,
  };
  const versioned = version === undefined ? {} : { version };
  if (prepared.kind === 'course') return { ...versioned, kind: prepared.kind, action: prepared.action, resource: prepared.resource, event };
  if (prepared.kind === 'module') return { ...versioned, kind: prepared.kind, action: prepared.action, resource: prepared.resource, event };
  if (prepared.kind === 'lesson') return { ...versioned, ...(prepared.edition === undefined ? {} : { edition: prepared.edition }), kind: prepared.kind, action: prepared.action, resource: prepared.resource, event };
  return { ...versioned, kind: prepared.kind, action: prepared.action, resource: prepared.resource, event };
};

const planOf = (prepared: PreparedContent): ImportContentPlan => ({
  kind: prepared.kind,
  action: prepared.action,
  importKey: prepared.importKey,
  resourceId: prepared.resource.id,
  accessCourseIds: prepared.kind === 'product' ? prepared.resource.accessItems.map((item) => item.courseId) : [],
});

const changedConcurrently = (kind: ImportContentKind, importKey: string): AppError =>
  appError('conflict', `Imported ${kind} "${importKey}" changed concurrently`);

const actionOnLockedRows = (
  prepared: PreparedContent,
  { latestEvent, target }: ImportLockedState,
): PredictedAction['action'] | null => {
  if (latestEvent === null) return target === null ? 'created' : null;
  if (target === null || latestEvent.resourceId !== prepared.resource.id) return null;
  return latestEvent.payloadHash === prepared.payloadHash ? 'unchanged' : 'updated';
};

const completedFromLockedTarget = (
  prepared: PreparedContent,
  target: ImportLockedTarget | null,
): Result<PreparedContent, AppError> => {
  if (target === null) return ok(prepared);
  const createdAt = prepared.omitsCreatedAt ? target.createdAt : prepared.resource.createdAt;
  if (prepared.kind === 'course' && target.kind === 'course') {
    return ok({ ...prepared, resource: { ...prepared.resource, archivedAt: target.archivedAt, createdAt } });
  }
  if (prepared.kind === 'module') return ok({ ...prepared, resource: { ...prepared.resource, createdAt } });
  if (prepared.kind === 'lesson') return ok({ ...prepared, resource: { ...prepared.resource, createdAt } });
  if (prepared.kind !== 'product' || target.kind !== 'product') return ok(prepared);
  const resource = prepared.resourceFrom(target.product);
  return resource.ok ? ok({ ...prepared, resource: resource.value }) : resource;
};

/** The latest event of a key decides what the next import compares with, so events of a key follow the order of their commits. */
const eventInstant = (now: string, latestEvent: ImportAuditEvent | null): string =>
  latestEvent === null || Date.parse(latestEvent.at) < Date.parse(now)
    ? now
    : new Date(Date.parse(latestEvent.at) + 1).toISOString();

const decideOnLockedRows = (
  prepared: PreparedContent,
  state: ImportLockedState,
  apiKey: TenantApiKey,
  deps: Pick<M2mImportContentDeps, 'ids'>,
  now: string,
): Result<ImportContentMutation, AppError> => {
  if (actionOnLockedRows(prepared, state) !== prepared.action) {
    return err(changedConcurrently(prepared.kind, prepared.importKey));
  }
  const refusal = reachabilityRefusal(prepared, reachabilityOf(state));
  if (refusal !== null) return err(refusal);
  const completed = completedFromLockedTarget(prepared, state.target);
  if (!completed.ok) return completed;
  const version = versionFor(completed.value, apiKey, deps, now);
  if (!version.ok) return version;
  return ok(mutationFor(completed.value, apiKey, version.value, deps, eventInstant(now, state.latestEvent)));
};

export const importM2mContent = async (
  ctx: Ctx,
  apiKey: TenantApiKey,
  kind: ImportContentKind,
  input: ImportWriteRequest,
  deps: M2mImportContentDeps,
): Promise<Result<ImportBatchResponse, AppError>> => {
  const tenantId = authorizeRequiredTenant(ctx, 'import:content-write');
  if (!tenantId.ok) return tenantId;
  const cachedReaders = cacheImportContentReaders(deps);
  const modulesList = memoizeImportRead(deps.modules.list);
  deps = { ...cachedReaders.deps, modules: { ...cachedReaders.deps.modules, list: modulesList.read } };
  const now = deps.clock.nowIso();
  const reachable = lazyPublishedReachability(tenantId.value, deps);
  const envelope = importWriteRequestSchema.safeParse(input);
  if (!envelope.success) return err(validation('Invalid import batch', envelope.error.flatten()));
  const results: ImportBatchResult[] = [];
  const seen = new Map<string, string>();
  const references = emptyImportReferenceMaps();
  const normalizeAssetUrl = createImportAssetUrlNormalizer(
    tenantId.value,
    ctx.identity.tenantSlug,
    deps,
  );
  for (let index = 0; index < envelope.data.records.length; index += 1) {
    const raw = envelope.data.records[index];
    const identity = recordIdentity(raw, index);
    const parsed = parseContentRecord(kind, raw);
    if (!parsed.success) {
      results.push({
        importKey: identity.importKey,
        action: 'error',
        error: validation(`Invalid ${kind} import record`, parsed.error.flatten()),
      });
      continue;
    }
    const timestamp = checkImportCreatedAt(parsed.data, now);
    if (!timestamp.ok) {
      results.push({ importKey: parsed.data.importKey, action: 'error', error: timestamp.error });
      continue;
    }
    const normalized = await normalizeContentAssetUrls(parsed.data, normalizeAssetUrl);
    const payloadHash = deps.hash.sha256(canonicalImportPayload(payloadWithoutKind(normalized.record)));
    const previousHash = seen.get(normalized.record.importKey);
    if (previousHash !== undefined && previousHash !== payloadHash) {
      results.push({
        importKey: normalized.record.importKey,
        action: 'error',
        error: appError('conflict', `Import key "${normalized.record.importKey}" has different payloads in this batch`),
      });
      continue;
    }
    seen.set(normalized.record.importKey, payloadHash);
    const prepared = await prepareRecord(
      tenantId.value,
      normalized.record,
      payloadHash,
      references,
      deps,
      reachable,
      now,
    );
    if (!prepared.ok) {
      results.push({ importKey: normalized.record.importKey, action: 'error', error: prepared.error });
      continue;
    }
    const committed = await deps.importContent.commit(
      tenantId.value,
      planOf(prepared.value),
      (state) => decideOnLockedRows(prepared.value, state, apiKey, deps, now),
    );
    if (typeof committed === 'object') {
      results.push({ importKey: normalized.record.importKey, action: 'error', error: committed.refused });
      continue;
    }
    if (committed !== 'saved') {
      results.push({
        importKey: parsed.data.importKey,
        action: 'error',
        error: committed === 'slug_taken'
          ? slugReserved(`A product with slug "${prepared.value.kind === 'product' ? prepared.value.resource.slug : ''}" already exists`)
          : changedConcurrently(kind, normalized.record.importKey),
      });
      continue;
    }
    cachedReaders.invalidate(tenantId.value, kind, prepared.value.resource.id);
    rememberImportReference(tenantId.value, kind, normalized.record.importKey, prepared.value.resource.id, references);
    results.push({
      importKey: normalized.record.importKey,
      action: prepared.value.action,
      id: prepared.value.resource.id,
    });
  }
  return ok({ results, summary: summarize(results) });
};

const payloadWithoutKind = (record: ImportRecord): unknown => {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'kind'));
};

const emptyPlanCounts = (): Record<ImportKind, number> => ({
  course: 0,
  module: 0,
  lesson: 0,
  product: 0,
  member: 0,
  grant: 0,
  progress: 0,
  redirect: 0,
});

const validateImportForTenant = async (
  ctx: Ctx,
  tenantId: string,
  input: ImportValidateRequest,
  deps: M2mImportValidationDeps,
): Promise<Result<ImportValidationResponse, AppError>> => {
  const envelope = importValidateRequestSchema.safeParse(input);
  if (!envelope.success) return err(validation('Invalid import validation request', envelope.error.flatten()));
  const cachedReaders = cacheImportContentReaders(deps);
  const modulesList = memoizeImportRead(deps.modules.list);
  deps = { ...cachedReaders.deps, modules: { ...cachedReaders.deps.modules, list: modulesList.read } };
  const now = deps.clock.nowIso();
  const reachable = lazyPublishedReachability(tenantId, deps);
  const create = emptyPlanCounts();
  const update = emptyPlanCounts();
  const unchanged = emptyPlanCounts();
  const errors: ImportValidationResponse['errors'] = [];
  const warnings: ImportValidationResponse['warnings'] = [];
  const infos: ImportValidationResponse['infos'] = [];
  const references = emptyImportReferenceMaps();
  const parsedRecords = new Map<number, ImportRecord>();
  const recordsByKey = new Map<string, ImportRecord>();
  const seen = new Set<string>();
  const memberEmails = new Map<string, string>();
  const claimedRedirectPaths = new Map<string, string>();
  const normalizeAssetUrl = createImportAssetUrlNormalizer(
    tenantId,
    ctx.identity.tenantSlug,
    deps,
  );
  for (let index = 0; index < envelope.data.records.length; index += 1) {
    const raw = envelope.data.records[index];
    const identity = recordIdentity(raw, index);
    const parsed = importRecordSchema.safeParse(raw);
    if (!parsed.success) {
      errors.push({
        index,
        ...(identity.kind === undefined ? {} : { kind: identity.kind }),
        importKey: identity.importKey,
        error: validation('Invalid import record', parsed.error.flatten()),
      });
      continue;
    }
    const timestamp = checkImportCreatedAt(parsed.data, now);
    if (!timestamp.ok) {
      errors.push({ index, kind: parsed.data.kind, importKey: parsed.data.importKey, error: timestamp.error });
      continue;
    }
    const normalized = await normalizeImportRecordAssetUrls(parsed.data, normalizeAssetUrl);
    const requiredCapability = importContentKindSchema.safeParse(parsed.data.kind).success
      || parsed.data.kind === 'redirect'
      ? 'import:content-write'
      : 'import:users-write';
    if (ctx.capabilities?.includes(requiredCapability) !== true) {
      errors.push({
          index,
          kind: normalized.record.kind,
          importKey: normalized.record.importKey,
          error: appError('forbidden', `${requiredCapability} is required for ${normalized.record.kind} records`),
      });
      continue;
    }
    if (normalized.record.kind === 'member') {
      const emailOwner = memberEmails.get(normalized.record.email);
      if (emailOwner !== undefined && emailOwner !== normalized.record.importKey) {
        errors.push({
          index,
          kind: normalized.record.kind,
          importKey: normalized.record.importKey,
          error: appError('conflict', `Another record in this call uses "${normalized.record.email}"`),
        });
        continue;
      }
      memberEmails.set(normalized.record.email, normalized.record.importKey);
    }
    const uniqueKey = `${normalized.record.kind}:${normalized.record.importKey}`;
    if (seen.has(uniqueKey)) {
      errors.push({
        index,
        kind: normalized.record.kind,
        importKey: normalized.record.importKey,
        error: appError('conflict', `Import key "${normalized.record.importKey}" is duplicated in this call`),
      });
      continue;
    }
    seen.add(uniqueKey);
    parsedRecords.set(index, normalized.record);
    recordsByKey.set(uniqueKey, normalized.record);
    references[normalized.record.kind].set(normalized.record.importKey, normalized.record.importKey);
    for (const info of normalized.infos) {
      infos.push({
        index,
        kind: normalized.record.kind,
        importKey: normalized.record.importKey,
        message: info.message,
      });
    }
  }
  for (const [index, record] of parsedRecords) {
    const prepared = record.kind === 'course' || record.kind === 'module' || record.kind === 'lesson' || record.kind === 'product'
      ? await prepareRecord(
          tenantId,
          record,
          deps.hash.sha256(canonicalImportPayload(payloadWithoutKind(record))),
          references,
          deps,
          reachable,
          now,
        )
      : record.kind === 'redirect'
        ? await prepareM2mRedirectValidationRecord(
            tenantId,
            record,
            references,
            deps,
            now,
            recordsByKey,
            claimedRedirectPaths,
          )
        : await prepareM2mUsersValidationRecord(
            tenantId,
            record,
            references,
            deps,
            now,
            recordsByKey,
          );
    if (!prepared.ok) {
      errors.push({ index, kind: record.kind, importKey: record.importKey, error: prepared.error });
      continue;
    }
    if (prepared.value.action === 'created') create[record.kind] += 1;
    if (prepared.value.action === 'updated') update[record.kind] += 1;
    if (prepared.value.action === 'unchanged') unchanged[record.kind] += 1;
    if (
      record.kind === 'grant'
      && record.expiresAt !== null
      && Date.parse(record.expiresAt) < Date.parse(now)
    ) {
      warnings.push({
        index,
        kind: record.kind,
        importKey: record.importKey,
        message: 'expiresAt is in the past — grant will import as expired',
      });
    }
  }
  errors.sort((left, right) => left.index - right.index);
  return ok({
    plan: { create, update, unchanged },
    errors,
    warnings,
    infos,
    valid: errors.length === 0,
  });
};

export const validateM2mImport = async (
  ctx: Ctx,
  input: ImportValidateRequest,
  deps: M2mImportValidationDeps,
): Promise<Result<ImportValidationResponse, AppError>> => {
  const tenantId = authorizeRequiredTenant(ctx, 'import:validate');
  return tenantId.ok ? validateImportForTenant(ctx, tenantId.value, input, deps) : tenantId;
};

const windowStart = (now: string, durationMs: number): string =>
  new Date(Math.floor(Date.parse(now) / durationMs) * durationMs).toISOString();

const retryAfter = (now: string, startedAt: string, durationMs: number): number =>
  Math.max(1, Math.ceil((Date.parse(startedAt) + durationMs - Date.parse(now)) / 1_000));

export const claimM2mImportRateLimit = async (
  tenantId: string,
  apiKey: TenantApiKey,
  input:
    | { mode: 'validate'; recordCount: number }
    | { mode: 'content'; recordCount: number }
    | { mode: 'users'; kind: 'member' | 'grant' | 'progress'; recordCount: number },
  deps: M2mImportRateLimitDeps,
): Promise<Result<void, AppError>> => {
  const now = deps.clock.nowIso();
  if (input.mode === 'validate') {
    const durationMs = 3_600_000;
    const startedAt = windowStart(now, durationMs);
    const claimed = await deps.rateLimits.claim(tenantId, {
      apiKeyId: apiKey.id,
      period: 'hour',
      windowStartedAt: startedAt,
      limit: 30,
    });
    if (!claimed) {
      return err(appError('rate_limited', 'Import validation rate limit exceeded', {
        period: 'hour',
        retryAfterSeconds: retryAfter(now, startedAt, durationMs),
      }));
    }
    const recordsClaimed = await deps.rateLimits.claim(tenantId, {
      apiKeyId: apiKey.id,
      period: 'import-validate-records',
      windowStartedAt: startedAt,
      limit: deps.importHourlyValidationRecordLimit,
      cost: input.recordCount,
    });
    if (recordsClaimed) return ok(undefined);
    await deps.rateLimits.release(tenantId, {
      apiKeyId: apiKey.id,
      period: 'hour',
      windowStartedAt: startedAt,
    });
    return err(appError('rate_limited', 'Import validation record limit exceeded', {
      period: 'hour',
      retryAfterSeconds: retryAfter(now, startedAt, durationMs),
    }));
  }
  const minuteDurationMs = 60_000;
  const minuteStartedAt = windowStart(now, minuteDurationMs);
  const minuteClaimed = await deps.rateLimits.claim(tenantId, {
    apiKeyId: apiKey.id,
    period: 'minute',
    windowStartedAt: minuteStartedAt,
    limit: 60,
  });
  if (!minuteClaimed) {
    return err(appError('rate_limited', 'Import request rate limit exceeded', {
      period: 'minute',
      retryAfterSeconds: retryAfter(now, minuteStartedAt, minuteDurationMs),
    }));
  }
  const dayDurationMs = 86_400_000;
  const dayStartedAt = windowStart(now, dayDurationMs);
  const dailyLimit = input.mode === 'users' && input.kind === 'member'
    ? deps.importDailyMemberRecordLimit
    : deps.importDailyRecordLimit;
  const dayClaimed = await deps.rateLimits.claim(tenantId, {
    apiKeyId: apiKey.id,
    period: 'day',
    windowStartedAt: dayStartedAt,
    limit: dailyLimit,
    cost: input.recordCount,
  });
  if (dayClaimed) return ok(undefined);
  await deps.rateLimits.release(tenantId, {
    apiKeyId: apiKey.id,
    period: 'minute',
    windowStartedAt: minuteStartedAt,
  });
  return err(appError('rate_limited', 'Import daily record limit exceeded', {
    period: 'day',
    retryAfterSeconds: retryAfter(now, dayStartedAt, dayDurationMs),
  }));
};
