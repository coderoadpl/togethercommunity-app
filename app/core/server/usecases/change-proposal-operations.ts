import {
  appError,
  CHANGE_PROPOSAL_COURSE_REACH_LIMITS,
  CHANGE_PROPOSAL_COURSE_REACH_TOO_LARGE_NOTE,
  CHANGE_PROPOSAL_COURSE_STRUCTURE_TOO_LARGE_NOTE,
  CHANGE_PROPOSAL_INPUT_SCHEMAS,
  CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS,
  changeProposalCourseReachTooLarge,
  changeProposalCourseStructureTooLarge,
  changeProposalEffectWithinLimit,
  changeProposalInputSchema,
  changeProposalSubmitCapability,
  buildCouponCreation,
  codeUnitOrder,
  COUPON_PROPOSAL_CODE_TAKEN,
  couponCreateFieldsOf,
  couponEventSchema,
  couponProposalWindowRefusal,
  courseDescriptionProposalInputSchema,
  courseUpdateProposalInputSchema,
  courseUpdateSetsDescription,
  keptPositionRefusal,
  LESSON_PREVIEW_NEEDS_PUBLIC_COURSE,
  lessonContentTooLarge,
  lessonContentTooLargeError,
  lessonPlacingCourseSchema,
  lessonPreviewAllowed,
  comparableAccessList,
  computeCourseModuleName,
  err,
  notFound,
  ok,
  resolvedLessonContents,
  shipxSenderSnapshot,
  shopSettingsSchema,
  storedLessonContentsSchema,
  storedProductCompliance,
  MODULE_CREATE_NEEDS_GROUP,
  validation,
  type AppError,
  type Capability,
  type ChangeProposalEffect,
  type ChangeProposalInput,
  type ChangeProposalReferencePath,
  type ChangeProposalTarget,
  type Coupon,
  type CouponArchiveProposalInput,
  type CouponCreateProposalInput,
  type CourseIdProposalInput,
  type CourseDescriptionProposalInput,
  type CourseUpdateProposalInput,
  type LessonContentProposalInput,
  type LessonDurationProposalInput,
  type LessonPreviewProposalInput,
  type LessonUpdateProposalInput,
  type ModuleCreateProposalInput,
  type ModuleUpdateProposalInput,
  type Product,
  type ProductDownloadAsset,
  type ProductPrice,
  type RegisteredChangeProposalOperation,
  type Result,
  type SalesLink,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import { storageWithDeletesAfterCommit } from '../change-proposal-effects.js';
import type { FurgonetkaServiceCheck } from '../furgonetka-ports.js';
import { proposedLessonContentRefusal } from '../lesson-content-check.js';
import type { Ctx } from '../context.js';
import type { KeyDownloadFileRepository } from '../key-download-ports.js';
import type {
  ChangeProposalRepositories,
  ChangeProposalTargetLockPurpose,
  ChangeProposalTransactionScope,
  Clock,
  IdGenerator,
  LessonPlacementIds,
  StorageProvider,
} from '../ports.js';
import {
  changeCourseArchiveInScope,
  createCourse,
  createLessonShell,
  createModuleInCourse,
  renameCourse,
  renameLessonInScope,
  renameModuleInScope,
  replaceLessonContentsInScope,
  setCourseDescriptionInScope,
  setLessonDurationInScope,
  setLessonPreviewInScope,
  updateCourseReach,
  updateProductAccessItems,
} from './course-management.js';
import { attachStagedProductDownload, removeProductDownloadFile } from './product-download-files.js';
import { createProductPrice, deactivateProductPrice } from './product-prices.js';
import { deleteProductDraft } from './product-drafts.js';
import type { ProductAccessCheck } from './product-access-items.js';
import { createProduct, publishProduct, unpublishProduct, updateProduct } from './products.js';
import { createSalesLink, deleteSalesLink, updateSalesLink } from './sales-links.js';
import { applyShipxSender, SHIPX_SENDER_INVALID_MESSAGE, type ShipxSenderOperationScope } from './shipx-sender.js';
import { updateShopSettings } from './shop-settings.js';
import { adjustProductStock, enableProductStock, setProductStockThreshold } from './stock.js';

type ChangeProposalSnapshot = ChangeProposalInput;

// Proposal transactions must not call the carrier; approval passes only bindings checked before the lock.
export interface ChangeProposalRunDeps {
  verifiedFurgonetkaBindings?: FurgonetkaServiceCheck;
  ids: IdGenerator;
  clock: Clock;
  storage: StorageProvider;
  logger: { error(message: string): void };
}

/** The key that made the proposal; an operation that attaches a staged file attaches only a file of this key. */
export interface ChangeProposalProposer {
  keyId: string;
  stage: 'submission' | 'approval';
  proposalId?: string;
}

interface ChangeProposalTooLarge {
  error: AppError;
  note: string;
}

const REACH_TOO_LARGE: ChangeProposalTooLarge = { error: changeProposalCourseReachTooLarge(), note: CHANGE_PROPOSAL_COURSE_REACH_TOO_LARGE_NOTE };

const STRUCTURE_TOO_LARGE: ChangeProposalTooLarge = { error: changeProposalCourseStructureTooLarge(), note: CHANGE_PROPOSAL_COURSE_STRUCTURE_TOO_LARGE_NOTE };

const accessCheckOf = (proposer: ChangeProposalProposer): ProductAccessCheck => proposer.stage === 'submission' ? 'at-approval' : 'now';

export interface PreparedChangeProposalOperation {
  input: ChangeProposalInput;
  target: ChangeProposalTarget;
  lockPurpose: ChangeProposalTargetLockPurpose;
  lockedCourseIds: readonly string[];
  namedProductIds: readonly string[];
  mayBumpContentVersion: boolean;
  /** Set when the decision rests on where a lesson is placed: the placement is locked first and must be among the rows the lock step took. */
  placementHeld: ((before: ChangeProposalSnapshot, held: LessonPlacementIds) => boolean) | null;
  snapshot(repositories: ChangeProposalRepositories, tenantId: string, resourceId: string | null): Promise<ChangeProposalSnapshot>;
  snapshotAfter(repositories: ChangeProposalRepositories, tenantId: string, resourceId: string | null): Promise<ChangeProposalSnapshot>;
  /** Where the snapshot holds an id an earlier item of a group may have created, so it is compared in its reference form. */
  snapshotReferences: readonly ChangeProposalReferencePath[];
  /** Orders the snapshot's unordered collections by the id each entry finally carries, so it must run after any id replacement. */
  canonical(snapshot: ChangeProposalSnapshot): ChangeProposalSnapshot;
  effect(before: ChangeProposalSnapshot, after: ChangeProposalSnapshot): ChangeProposalEffect;
  comparable: ChangeProposalComparable;
  refusesEmptyEffect: boolean;
  exceedsBounds(snapshot: ChangeProposalSnapshot): boolean;
  tooLarge: ChangeProposalTooLarge;
  missingTarget: AppError | null;
  invalidInputMessage: string;
  submissionRefusal(now: string): AppError | null;
  snapshotRefusal(before: ChangeProposalSnapshot): AppError | null;
  previewPrivateChange: ((before: ChangeProposalSnapshot) => Result<ChangeProposalEffect, AppError>) | null;
  run(ctx: Ctx, scope: ChangeProposalTransactionScope, deps: ChangeProposalRunDeps, proposer: ChangeProposalProposer): Promise<Result<string | null, AppError>>;
}

interface ChangeProposalOperationEntry {
  capability: Capability;
  invalidInputMessage: string;
  prepare(rawInput: unknown): Result<PreparedChangeProposalOperation, AppError>;
}

interface InputParser<I> {
  safeParse(value: unknown): { success: true; data: I } | { success: false; error: { flatten(): unknown } };
}

interface ChangeProposalOperationDefinition<I> {
  schema: InputParser<I>;
  invalidInputMessage: string;
  target(input: I): ChangeProposalTarget;
  lockPurpose?: ChangeProposalTargetLockPurpose;
  lockedCourseIds?(input: I): string[];
  namedProductIds?(input: I): string[];
  mayBumpContentVersion: boolean;
  placementHeld?(input: I, before: ChangeProposalSnapshot, held: LessonPlacementIds): boolean;
  snapshot(repositories: ChangeProposalRepositories, tenantId: string, input: I, resourceId: string | null): Promise<ChangeProposalSnapshot>;
  snapshotAfter?(repositories: ChangeProposalRepositories, tenantId: string, input: I, resourceId: string | null): Promise<ChangeProposalSnapshot>;
  snapshotReferences?: readonly ChangeProposalReferencePath[];
  unorderedById?: readonly string[];
  orderedByCodeUnit?: readonly string[];
  refusesEmptyEffect?: true;
  effect?(before: ChangeProposalSnapshot, after: ChangeProposalSnapshot): ChangeProposalEffect;
  effectOf?(input: I): (before: ChangeProposalSnapshot, after: ChangeProposalSnapshot) => ChangeProposalEffect;
  comparable?: ChangeProposalComparable;
  tooLarge?: ChangeProposalTooLarge;
  missingTarget?(): AppError;
  submissionRefusal?(input: I, now: string): AppError | null;
  snapshotRefusal?(input: I, before: ChangeProposalSnapshot): AppError | null;
  previewPrivateChange?(input: I, before: ChangeProposalSnapshot): Result<ChangeProposalEffect, AppError>;
  run(ctx: Ctx, input: I, scope: ChangeProposalTransactionScope, deps: ChangeProposalRunDeps, proposer: ChangeProposalProposer): Promise<Result<string | null, AppError>>;
}

const jsonRoundTrip = (value: unknown): unknown => {
  const encoded = JSON.stringify(value);
  const decoded: unknown = encoded === undefined ? null : JSON.parse(encoded);
  return decoded;
};

const toSnapshot = (value: unknown): ChangeProposalSnapshot => changeProposalInputSchema.parse(jsonRoundTrip(value));

const canonical = (value: unknown): string => JSON.stringify(value, (_key, nested: unknown) => {
  if (nested === null || typeof nested !== 'object' || Array.isArray(nested)) return nested;
  return Object.fromEntries(Object.entries(nested).sort(([left], [right]) => left.localeCompare(right)));
});

export type ChangeProposalComparable = (field: string, value: unknown) => unknown;

const asStored: ChangeProposalComparable = (_field, value) => value;

const fieldDiff = (comparable: ChangeProposalComparable) => (before: ChangeProposalSnapshot, after: ChangeProposalSnapshot): ChangeProposalEffect => {
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const effect: ChangeProposalEffect = {};
  for (const field of fields) {
    const was = before[field] ?? null;
    const becomes = after[field] ?? null;
    if (canonical(comparable(field, was)) !== canonical(comparable(field, becomes))) effect[field] = { before: was, after: becomes };
  }
  return effect;
};

const changeProposalFieldDiff = fieldDiff(asStored);

const comparableEffect = (effect: ChangeProposalEffect, comparable: ChangeProposalComparable) =>
  Object.fromEntries(Object.entries(effect).map(([field, change]) => [field, 'delta' in change
    ? change
    : { before: comparable(field, change.before), after: comparable(field, change.after) }]));

export const sameChangeProposalEffect = (
  left: ChangeProposalEffect,
  right: ChangeProposalEffect,
  comparable: ChangeProposalComparable = asStored,
): boolean => canonical(comparableEffect(left, comparable)) === canonical(comparableEffect(right, comparable));

export const changeProposalChangedEntries = (effect: ChangeProposalEffect): string[] =>
  Object.entries(effect).flatMap(([field, change]) => 'delta' in change || canonical(change.before) !== canonical(change.after) ? [field] : []);

export const changeProposalTouchedFieldsMoved = (
  stored: ChangeProposalEffect,
  before: ChangeProposalSnapshot,
  comparable: ChangeProposalComparable = asStored,
): boolean =>
  Object.entries(stored).some(([field, change]) => 'delta' in change
    ? typeof before[field] !== 'number'
    : canonical(comparable(field, before[field] ?? null)) !== canonical(comparable(field, change.before)));

const stockDeltaEffect = (before: ChangeProposalSnapshot, after: ChangeProposalSnapshot): ChangeProposalEffect => {
  const { onHand: onHandBefore, ...restBefore } = before;
  const { onHand: onHandAfter, ...restAfter } = after;
  const effect = changeProposalFieldDiff(restBefore, restAfter);
  const delta = (typeof onHandAfter === 'number' ? onHandAfter : 0) - (typeof onHandBefore === 'number' ? onHandBefore : 0);
  return delta === 0 ? effect : { ...effect, onHand: { delta } };
};

const productFields = (product: Product) => ({
  type: product.type,
  slug: product.slug,
  title: product.title,
  description: product.description,
  coverUrl: product.coverUrl,
  ...(product.images === undefined || product.images.length === 0 ? {} : { images: product.images }),
  priceCents: product.priceCents,
  currency: product.currency,
  published: product.published,
  visibility: product.visibility,
  salesChannel: product.salesChannel,
  deliveryMethod: product.deliveryMethod,
  parcelTemplate: product.parcelTemplate ?? null,
  compliance: storedProductCompliance(product.compliance),
  personalization: product.personalization ?? null,
  variantGroup: product.variantGroup ?? null,
  variantLabel: product.variantLabel ?? null,
  variantPosition: product.variantPosition ?? null,
  vatRate: product.vatRate ?? null,
  vatExemptionBasis: product.vatExemptionBasis ?? null,
  accessItems: product.accessItems,
});

const priceFields = (price: ProductPrice) => ({
  kind: price.kind,
  interval: price.interval,
  amountCents: price.amountCents,
  currency: price.currency,
});

const byDisplayOrder = (left: ReturnType<typeof priceFields>, right: ReturnType<typeof priceFields>): number =>
  canonical(left).localeCompare(canonical(right));

const productSnapshot = async (
  repositories: ChangeProposalRepositories,
  tenantId: string,
  productId: string | null,
): Promise<ChangeProposalSnapshot> => {
  const product = productId === null ? null : await repositories.products.findById(tenantId, productId);
  if (product === null) return { exists: false };
  const activePrices = await repositories.prices.listActiveByProducts(tenantId, [product.id]);
  return toSnapshot({
    exists: true,
    ...productFields(product),
    activePrices: activePrices.map(priceFields).sort(byDisplayOrder),
  });
};

type SnapshotValue = ChangeProposalSnapshot[string];

const entryId = (entry: SnapshotValue): string => {
  if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
    const id = entry['id'];
    if (typeof id === 'string') return id;
  }
  return canonical(entry);
};

const sortedById = (snapshot: ChangeProposalSnapshot, fields: readonly string[]): ChangeProposalSnapshot => {
  const sorted: ChangeProposalSnapshot = { ...snapshot };
  for (const field of fields) {
    const value = snapshot[field];
    if (Array.isArray(value)) sorted[field] = value.toSorted((left, right) => entryId(left).localeCompare(entryId(right)));
  }
  return sorted;
};

const isText = (entry: SnapshotValue): entry is string => typeof entry === 'string';

const sortedByCodeUnit = (snapshot: ChangeProposalSnapshot, fields: readonly string[]): ChangeProposalSnapshot => {
  const sorted: ChangeProposalSnapshot = { ...snapshot };
  for (const field of fields) {
    const value = snapshot[field];
    if (Array.isArray(value)) sorted[field] = [...new Set(value.filter(isText))].sort(codeUnitOrder);
  }
  return sorted;
};

const downloadFields = (asset: ProductDownloadAsset) => ({
  id: asset.id,
  fileName: asset.fileName,
  sizeBytes: asset.sizeBytes,
  status: asset.status,
  versionNumber: asset.versionNumber,
});

const productDeletionSnapshot = async (
  repositories: ChangeProposalRepositories,
  tenantId: string,
  productId: string,
): Promise<ChangeProposalSnapshot> => {
  const product = await repositories.products.findById(tenantId, productId);
  if (product === null) return { exists: false };
  const prices = await repositories.prices.listByProduct(tenantId, product.id);
  const downloads = await repositories.downloadAssets.listByProduct(tenantId, product.id);
  const stock = await repositories.stock.find(tenantId, product.id);
  return toSnapshot({
    exists: true,
    ...productFields(product),
    prices: prices.map((price) => ({ id: price.id, ...priceFields(price), active: price.active })),
    downloads: downloads.map(downloadFields),
    stock: stock === null
      ? { tracked: false, onHand: null, reserved: null, lowStockThreshold: null }
      : { tracked: true, onHand: stock.onHand, reserved: stock.reserved, lowStockThreshold: stock.lowStockThreshold },
  });
};

const priceSnapshot = async (
  repositories: ChangeProposalRepositories,
  tenantId: string,
  priceId: string,
): Promise<ChangeProposalSnapshot> => {
  const price = await repositories.prices.findById(tenantId, priceId);
  if (price === null) return { exists: false };
  return toSnapshot({ exists: true, productId: price.productId, ...priceFields(price), active: price.active });
};

const stockSnapshot = async (
  repositories: ChangeProposalRepositories,
  tenantId: string,
  productId: string,
): Promise<ChangeProposalSnapshot> => {
  const level = await repositories.stock.find(tenantId, productId);
  return level === null
    ? { tracked: false, onHand: null, lowStockThreshold: null }
    : { tracked: true, onHand: level.onHand, lowStockThreshold: level.lowStockThreshold };
};

const salesLinkSnapshot = async (
  repositories: ChangeProposalRepositories,
  tenantId: string,
  linkId: string | null,
): Promise<ChangeProposalSnapshot> => {
  const link = linkId === null ? null : await repositories.salesLinks.findById(tenantId, linkId);
  if (link === null) return { exists: false };
  return toSnapshot({
    exists: true,
    slug: link.slug,
    title: link.title,
    heading: link.heading,
    description: link.description,
    productIds: link.productIds,
    active: link.active,
    listed: link.listed,
    variantGroup: link.variantGroup,
    variantLabel: link.variantLabel,
    coverUrl: link.coverUrl,
    validFrom: link.validFrom,
    validTo: link.validTo,
    cancelReturnUrl: link.cancelReturnUrl ?? null,
    revision: link.revision,
  });
};

const SHOP_SETTINGS_FIELDS = shopSettingsSchema.keyof().options;

const settingsSnapshot = async (repositories: ChangeProposalRepositories, tenantId: string): Promise<ChangeProposalSnapshot> => {
  const settings = await repositories.tenants.findSettings(tenantId);
  if (settings === null) return { exists: false };
  return toSnapshot(Object.fromEntries(SHOP_SETTINGS_FIELDS.map((field) => [field, settings[field] ?? null])));
};

const productAccessSnapshot = async (
  repositories: ChangeProposalRepositories,
  tenantId: string,
  productId: string,
): Promise<ChangeProposalSnapshot> => {
  const product = await repositories.products.findById(tenantId, productId);
  return product === null ? { exists: false } : toSnapshot({ exists: true, accessItems: product.accessItems });
};

const productFilesSnapshot = async (
  repositories: ChangeProposalRepositories,
  tenantId: string,
  productId: string,
): Promise<ChangeProposalSnapshot> => {
  const product = await repositories.products.findById(tenantId, productId);
  if (product === null) return { exists: false };
  return toSnapshot({ exists: true, type: product.type, files: await repositories.productFiles.listReady(tenantId, productId) });
};

const courseSnapshot = async (
  repositories: ChangeProposalRepositories,
  tenantId: string,
  courseId: string | null,
): Promise<ChangeProposalSnapshot> => {
  const course = courseId === null ? null : await repositories.courses.findById(tenantId, courseId);
  if (course === null) return { exists: false };
  return toSnapshot({
    exists: true,
    name: course.name,
    description: course.description,
    imageUrl: course.imageUrl,
    salesUrl: course.salesUrl ?? null,
    publiclyVisible: course.publiclyVisible,
    archived: Boolean(course.archivedAt),
    moduleOrder: course.moduleOrder,
  });
};

const courseRenameSnapshot = async (
  repositories: ChangeProposalRepositories,
  tenantId: string,
  courseId: string,
): Promise<ChangeProposalSnapshot> => {
  const stored = await repositories.courses.findStoredRenameState(tenantId, courseId);
  return stored === null ? { exists: false } : { exists: true, ...stored };
};

// A rename shows on a public page only while the course is public and not archived, so the effect records both as they
// were at submission, and an approval where either differs ends stale instead of renaming a page the review did not name.
const courseRenameEffect = (before: ChangeProposalSnapshot, after: ChangeProposalSnapshot): ChangeProposalEffect => {
  const effect = changeProposalFieldDiff(before, after);
  if (Object.keys(effect).length === 0) return effect;
  const kept = (field: string) => ({ before: before[field] ?? null, after: after[field] ?? null });
  return { ...effect, publiclyVisible: kept('publiclyVisible'), archived: kept('archived') };
};

const TOO_LARGE = 'tooLarge';

const PLACEMENT_FIELDS = ['placedModuleIds', 'previewLessonIds', 'previewsOpenElsewhere'] as const;

const courseReachPage = async (repositories: ChangeProposalRepositories, tenantId: string, courseId: string): Promise<ChangeProposalSnapshot> => {
  const stored = await repositories.courses.findStoredReachState(tenantId, courseId);
  return stored === null ? { exists: false } : { exists: true, ...stored };
};

const courseReachSnapshot = async (repositories: ChangeProposalRepositories, tenantId: string, courseId: string): Promise<ChangeProposalSnapshot> => {
  const page = await courseReachPage(repositories, tenantId, courseId);
  if (page['exists'] !== true) return page;
  const placement = await repositories.courses.lockPlacement(tenantId, courseId, CHANGE_PROPOSAL_COURSE_REACH_LIMITS);
  if (placement.kind === 'too_large') return { ...page, [TOO_LARGE]: true };
  return toSnapshot({
    ...page,
    placedModuleIds: placement.placedModuleIds,
    previewLessonIds: placement.previewLessonIds,
    previewsOpenElsewhere: placement.previewsOpenElsewhere,
  });
};

const picked = (snapshot: ChangeProposalSnapshot, fields: readonly string[]): ChangeProposalSnapshot =>
  Object.fromEntries(fields.flatMap((field) => {
    const value = snapshot[field];
    return value === undefined ? [] : [[field, value]];
  }));

// A kept entry is the one value read under the locks before the write, on both sides, and the read after the write is
// compared on the proposed fields only, so a permitted live change between the two reads is never stored as an effect.
const courseReachEffect = (business: readonly string[], kept: readonly string[]) =>
  (before: ChangeProposalSnapshot, after: ChangeProposalSnapshot): ChangeProposalEffect => {
    const effect = changeProposalFieldDiff(picked(before, business), picked(after, business));
    if (Object.keys(effect).length === 0) return effect;
    const unchanged = kept.filter((field) => !Object.hasOwn(effect, field));
    return { ...effect, ...Object.fromEntries(unchanged.map((field) => [field, { before: before[field] ?? null, after: before[field] ?? null }])) };
  };

const VISIBILITY_KEPT = ['publiclyVisible', 'archived', 'salesUrl', ...PLACEMENT_FIELDS];

const SALES_ADDRESS_KEPT = ['publiclyVisible', 'archived', 'salesUrl', 'previewLessonIds'];

const ARCHIVE_KEPT = ['publiclyVisible', 'previewLessonIds', 'previewsOpenElsewhere'];

const RESTORE_KEPT = ['publiclyVisible', 'salesUrl', ...PLACEMENT_FIELDS];

// The key reads every course of its workspace, so a missing one answers the same refusal the course read does.
const courseNotFound = (): AppError => notFound('Course not found');

const courseMissingForKey = <T>(result: Result<T, AppError>): Result<T, AppError> =>
  !result.ok && result.error.code === 'not_found' ? err(courseNotFound()) : result;

const courseDeps = (scope: ChangeProposalTransactionScope, deps: ChangeProposalRunDeps) => ({
  courses: scope.repositories.courses,
  products: scope.repositories.products,
  ids: deps.ids,
  clock: deps.clock,
});

// The removal's owed deletion was written in the uncommitted transaction, which no other connection may see or wait
// for: its storage delete waits for the commit, and the sweep removes the owed row once a delete succeeds.
const owedDeletionsLeftToTheSweep: Pick<KeyDownloadFileRepository, 'finishDeletion'> = {
  finishDeletion: async (_tenantId, _objectKey, _now, remove) => {
    await remove();
    return 'kept';
  },
};

const resourceIdOf = <T extends { id: string }>(result: Result<T, AppError>): Result<string | null, AppError> =>
  result.ok ? ok(result.value.id) : result;

const idOnSuccess = <T>(productId: string, result: Result<T, AppError>): Result<string | null, AppError> =>
  result.ok ? ok(productId) : result;

const salesLinkIdOf = (result: Result<{ salesLink: SalesLink }, AppError>): Result<string | null, AppError> =>
  result.ok ? ok(result.value.salesLink.id) : result;

const withoutResourceId = <T>(result: Result<T, AppError>): Result<string | null, AppError> =>
  result.ok ? ok(null) : result;

const boundedPrivateEffect = (effect: ChangeProposalEffect): ChangeProposalEffect =>
  changeProposalEffectWithinLimit(effect) ? effect : {};

const define = <I>(definition: ChangeProposalOperationDefinition<I>) => (rawInput: unknown): Result<PreparedChangeProposalOperation, AppError> => {
  const first = definition.schema.safeParse(rawInput);
  if (!first.success) return err(validation(definition.invalidInputMessage, first.error.flatten()));
  const stored = changeProposalInputSchema.safeParse(jsonRoundTrip(first.data));
  if (!stored.success) return err(validation(definition.invalidInputMessage, stored.error.flatten()));
  const replayed = definition.schema.safeParse(stored.data);
  if (!replayed.success) return err(validation(definition.invalidInputMessage, replayed.error.flatten()));
  const input = replayed.data;
  const { placementHeld, previewPrivateChange } = definition;
  return ok({
    input: stored.data,
    target: definition.target(input),
    lockPurpose: definition.lockPurpose ?? 'change',
    lockedCourseIds: definition.lockedCourseIds?.(input) ?? [],
    namedProductIds: definition.namedProductIds?.(input) ?? [],
    mayBumpContentVersion: definition.mayBumpContentVersion,
    placementHeld: placementHeld === undefined ? null : (before, held) => placementHeld(input, before, held),
    snapshot: (repositories, tenantId, resourceId) => definition.snapshot(repositories, tenantId, input, resourceId),
    snapshotAfter: (repositories, tenantId, resourceId) => (definition.snapshotAfter ?? definition.snapshot)(repositories, tenantId, input, resourceId),
    snapshotReferences: definition.snapshotReferences ?? [],
    canonical: (snapshot) => sortedByCodeUnit(sortedById(snapshot, definition.unorderedById ?? []), definition.orderedByCodeUnit ?? []),
    effect: definition.effectOf?.(input) ?? definition.effect ?? fieldDiff(definition.comparable ?? asStored),
    comparable: definition.comparable ?? asStored,
    refusesEmptyEffect: definition.refusesEmptyEffect === true,
    exceedsBounds: (snapshot) => snapshot[TOO_LARGE] === true,
    tooLarge: definition.tooLarge ?? REACH_TOO_LARGE,
    missingTarget: definition.missingTarget?.() ?? null,
    invalidInputMessage: definition.invalidInputMessage,
    submissionRefusal: (now) => definition.submissionRefusal?.(input, now) ?? null,
    snapshotRefusal: (before) => definition.snapshotRefusal?.(input, before) ?? null,
    previewPrivateChange: previewPrivateChange === undefined ? null : (before) => previewPrivateChange(input, before),
    run: (ctx, scope, deps, proposer) => definition.run(ctx, input, scope, deps, proposer),
  });
};

const courseUpdateTarget = (input: { id: string }): ChangeProposalTarget => ({ kind: 'course', id: input.id });

const prepareCourseRename = define<CourseUpdateProposalInput>({
  schema: courseUpdateProposalInputSchema,
  invalidInputMessage: 'Invalid course rename',
  target: courseUpdateTarget,
  mayBumpContentVersion: true,
  lockedCourseIds: (input) => [input.id],
  snapshot: (repositories, tenantId, input) => courseRenameSnapshot(repositories, tenantId, input.id),
  refusesEmptyEffect: true,
  effect: courseRenameEffect,
  missingTarget: courseNotFound,
  run: async (ctx, input, scope, deps) =>
    courseMissingForKey(resourceIdOf(await renameCourse(ctx, { id: input.id, name: input.name }, courseDeps(scope, deps)))),
});

const REACH_FIELDS: readonly string[] = ['publiclyVisible', 'salesUrl'];

const namesCourseReach = (rawInput: unknown): boolean =>
  rawInput !== null && typeof rawInput === 'object' && !Array.isArray(rawInput)
  && Object.entries(rawInput).some(([field, value]) => REACH_FIELDS.includes(field) && value !== undefined);

const prepareCourseReachUpdate = define<CourseUpdateProposalInput>({
  schema: courseUpdateProposalInputSchema,
  invalidInputMessage: 'Invalid course update',
  target: courseUpdateTarget,
  mayBumpContentVersion: true,
  lockedCourseIds: (input) => [input.id],
  snapshot: (repositories, tenantId, input) => courseReachSnapshot(repositories, tenantId, input.id),
  snapshotAfter: (repositories, tenantId, input) => courseReachPage(repositories, tenantId, input.id),
  orderedByCodeUnit: PLACEMENT_FIELDS,
  refusesEmptyEffect: true,
  missingTarget: courseNotFound,
  effectOf: (input) => courseReachEffect(
    (['name', 'publiclyVisible', 'salesUrl'] as const).filter((field) => input[field] !== undefined),
    input.publiclyVisible === undefined ? SALES_ADDRESS_KEPT : VISIBILITY_KEPT,
  ),
  run: async (ctx, input, scope, deps) => courseMissingForKey(resourceIdOf(await updateCourseReach(ctx, {
    id: input.id,
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.publiclyVisible === undefined ? {} : { publiclyVisible: input.publiclyVisible }),
    ...(input.salesUrl === undefined ? {} : { salesUrl: input.salesUrl }),
  }, courseDeps(scope, deps)))),
});

const courseDescriptionSnapshot = async (
  repositories: ChangeProposalRepositories,
  tenantId: string,
  courseId: string,
): Promise<ChangeProposalSnapshot> => {
  const course = await repositories.courses.findById(tenantId, courseId);
  return course === null
    ? { exists: false }
    : { exists: true, description: course.description, publiclyVisible: course.publiclyVisible, archived: Boolean(course.archivedAt) };
};

const courseDescriptionEffect = (before: ChangeProposalSnapshot, after: ChangeProposalSnapshot): ChangeProposalEffect => ({
  description: { before: before['description'] ?? null, after: after['description'] ?? null },
  publiclyVisible: { before: before['publiclyVisible'] ?? null, after: after['publiclyVisible'] ?? null },
  archived: { before: before['archived'] ?? null, after: after['archived'] ?? null },
});

const prepareCourseDescription = define<CourseDescriptionProposalInput>({
  schema: courseDescriptionProposalInputSchema,
  invalidInputMessage: 'Invalid course description',
  target: courseUpdateTarget,
  mayBumpContentVersion: true,
  lockedCourseIds: (input) => [input.id],
  snapshot: (repositories, tenantId, input) => courseDescriptionSnapshot(repositories, tenantId, input.id),
  effect: courseDescriptionEffect,
  previewPrivateChange: (input, before) => before['exists'] !== true
    ? err(courseNotFound())
    : ok(boundedPrivateEffect(courseDescriptionEffect(before, { ...before, description: input.description }))),
  missingTarget: courseNotFound,
  run: async (ctx, input, scope, deps) => courseMissingForKey(resourceIdOf(await setCourseDescriptionInScope(ctx, input, courseDeps(scope, deps)))),
});

const courseUpdateVariant = (rawInput: unknown) => {
  if (courseUpdateSetsDescription(rawInput)) return prepareCourseDescription;
  return namesCourseReach(rawInput) ? prepareCourseReachUpdate : prepareCourseRename;
};

const courseArchiveDefinition = (archived: boolean): ChangeProposalOperationDefinition<CourseIdProposalInput> => ({
  schema: CHANGE_PROPOSAL_INPUT_SCHEMAS[archived ? 'course.archive' : 'course.restore'],
  invalidInputMessage: archived ? 'Invalid course archive' : 'Invalid course restore',
  target: (input) => ({ kind: 'course', id: input.courseId }),
  mayBumpContentVersion: true,
  lockedCourseIds: (input) => [input.courseId],
  snapshot: (repositories, tenantId, input) => courseReachSnapshot(repositories, tenantId, input.courseId),
  snapshotAfter: (repositories, tenantId, input) => courseReachPage(repositories, tenantId, input.courseId),
  orderedByCodeUnit: PLACEMENT_FIELDS,
  refusesEmptyEffect: true,
  missingTarget: courseNotFound,
  effect: courseReachEffect(['archived'], archived ? ARCHIVE_KEPT : RESTORE_KEPT),
  run: async (ctx, input, scope, deps) =>
    courseMissingForKey(resourceIdOf(await changeCourseArchiveInScope(ctx, { courseId: input.courseId, archived }, courseDeps(scope, deps)))),
});

const lessonSnapshot = async (repositories: ChangeProposalRepositories, tenantId: string, lessonId: string | null): Promise<ChangeProposalSnapshot> => {
  const [lesson] = lessonId === null ? [] : await repositories.structure.lessonShells(tenantId, [lessonId]);
  return lesson === undefined ? { exists: false } : { exists: true, name: lesson.name, isPreview: lesson.isPreview, contentBlocks: lesson.contentBlocks };
};

const placedLessonCount = (input: ModuleCreateProposalInput): number =>
  input.chapters.reduce((total, chapter) => total + chapter.lessons.length, 0);

// The course is created earlier in the same group, so the modules and placements counted here are rows of this
// transaction; the bounds are the reach proposals' bounds, so a course built by proposals stays eligible for them.
const moduleSnapshot = async (
  repositories: ChangeProposalRepositories,
  tenantId: string,
  input: ModuleCreateProposalInput,
  moduleId: string | null,
): Promise<ChangeProposalSnapshot> => {
  const courseModuleOrder = await repositories.structure.storedModuleOrder(tenantId, input.courseId);
  if (moduleId === null) {
    if (courseModuleOrder === null) return { exists: false, courseModuleOrder: null };
    const placement = await repositories.courses.lockPlacement(tenantId, input.courseId, {
      placedModules: CHANGE_PROPOSAL_COURSE_REACH_LIMITS.placedModules - 1,
      lessonPlacements: CHANGE_PROPOSAL_COURSE_REACH_LIMITS.lessonPlacements - placedLessonCount(input),
    });
    return placement.kind === 'too_large' ? { exists: false, courseModuleOrder, [TOO_LARGE]: true } : { exists: false, courseModuleOrder };
  }
  const module = await repositories.structure.moduleShell(tenantId, moduleId);
  if (module === null) return { exists: false, courseModuleOrder };
  return toSnapshot({
    exists: true,
    title: module.title,
    prefix: module.prefix,
    name: computeCourseModuleName(module.prefix, module.title),
    courseIds: module.courseIds,
    chapters: module.chapters,
    courseModuleOrder,
  });
};

// Derived from the server-made proposal id and the positions, so they are the same in the dry run of the submission
// and at the approval, where the stored effect compares them, and repeat no id of another proposal.
const chapterIdsOf = (proposalId: string, input: ModuleCreateProposalInput) => input.chapters.map((chapter, chapterIndex) => ({
  id: `${proposalId}.c${String(chapterIndex + 1)}`,
  name: chapter.name,
  entries: chapter.lessons.map((lessonId, lessonIndex) => ({ id: `${proposalId}.c${String(chapterIndex + 1)}.e${String(lessonIndex + 1)}`, lessonId })),
}));

const structureDeps = (scope: ChangeProposalTransactionScope, deps: ChangeProposalRunDeps) => ({
  structure: scope.repositories.structure,
  ids: deps.ids,
  clock: deps.clock,
});

const lessonNameSnapshot = async (repositories: ChangeProposalRepositories, tenantId: string, lessonId: string): Promise<ChangeProposalSnapshot> => {
  const [lesson] = await repositories.structure.lessonShells(tenantId, [lessonId]);
  return lesson === undefined ? { exists: false } : { exists: true, name: lesson.name };
};

const moduleNameSnapshot = async (repositories: ChangeProposalRepositories, tenantId: string, moduleId: string): Promise<ChangeProposalSnapshot> => {
  const module = await repositories.structure.moduleShell(tenantId, moduleId);
  return module === null ? { exists: false } : { exists: true, title: module.title, prefix: module.prefix };
};

const lessonNotFound = (): AppError => notFound('Lesson not found');

const lessonContentSnapshot = async (repositories: ChangeProposalRepositories, tenantId: string, lessonId: string): Promise<ChangeProposalSnapshot> => {
  const stored = await repositories.structure.lessonContentForProposal(tenantId, lessonId);
  return stored === null ? { exists: false } : toSnapshot({ exists: true, ...stored });
};

const LESSON_CONTENT_KEPT = ['isPreview', 'publicCourseIds'] as const;

// Every field is stored even when nothing changes: a proposal equal to the live content is accepted, and its approval
// still compares the content and the reach facts the owner read.
const lessonContentEffect = (before: ChangeProposalSnapshot, after: ChangeProposalSnapshot): ChangeProposalEffect => ({
  contents: { before: before['contents'] ?? null, after: after['contents'] ?? null },
  ...Object.fromEntries(LESSON_CONTENT_KEPT.map((field) => [field, { before: before[field] ?? null, after: before[field] ?? null }])),
});

const lessonContentInputRefusal = (input: LessonContentProposalInput): AppError | null => {
  const refusal = proposedLessonContentRefusal(input.contents);
  return refusal === null ? null : validation(refusal.message, refusal.details);
};

const lessonContentSnapshotRefusal = (input: LessonContentProposalInput, before: ChangeProposalSnapshot): AppError | null => {
  if (before['exists'] !== true) return null;
  const stored = storedLessonContentsSchema.safeParse(before['contents']);
  if (!stored.success) return CHANGE_PROPOSAL_RUN_STALE;
  if (lessonContentTooLarge(stored.data)) return lessonContentTooLargeError();
  const kept = keptPositionRefusal(input.contents, stored.data.length);
  return lessonContentInputRefusal(input) ?? (kept === null ? null : validation(kept.message));
};

const previewPrivateLessonContent = (input: LessonContentProposalInput, before: ChangeProposalSnapshot): Result<ChangeProposalEffect, AppError> => {
  const invalid = lessonContentInputRefusal(input);
  if (invalid !== null) return err(invalid);
  if (before['exists'] !== true) return err(lessonNotFound());
  const stored = storedLessonContentsSchema.safeParse(before['contents']);
  if (!stored.success) return ok({});
  const kept = keptPositionRefusal(input.contents, stored.data.length);
  if (kept !== null) return err(validation(kept.message));
  if (lessonContentTooLarge(stored.data)) return ok({});
  const contents = resolvedLessonContents(input.contents, stored.data);
  return contents === null ? ok({}) : ok(boundedPrivateEffect(lessonContentEffect(before, toSnapshot({ contents }))));
};

const lessonDurationSnapshot = async (repositories: ChangeProposalRepositories, tenantId: string, lessonId: string): Promise<ChangeProposalSnapshot> => {
  const stored = await repositories.structure.lessonDurationForProposal(tenantId, lessonId);
  return stored === null ? { exists: false } : { exists: true, durationMinutes: stored.durationMinutes };
};

const lessonPreviewSnapshot = async (repositories: ChangeProposalRepositories, tenantId: string, lessonId: string): Promise<ChangeProposalSnapshot> => {
  const stored = await repositories.structure.lessonPreviewForProposal(tenantId, lessonId);
  return stored === null ? { exists: false } : toSnapshot({ exists: true, ...stored });
};

const lessonPreviewSnapshotRefusal = (input: LessonPreviewProposalInput, before: ChangeProposalSnapshot): AppError | null => {
  if (before['exists'] !== true || !input.isPreview || before['isPreview'] !== false) return null;
  const placing = lessonPlacingCourseSchema.array().safeParse(before['placingCourses']);
  if (!placing.success) return CHANGE_PROPOSAL_RUN_STALE;
  return lessonPreviewAllowed(placing.data) ? null : validation(LESSON_PREVIEW_NEEDS_PUBLIC_COURSE);
};

const lessonPreviewPlacementHeld = (input: LessonPreviewProposalInput, before: ChangeProposalSnapshot, held: LessonPlacementIds): boolean => {
  if (!input.isPreview || before['exists'] !== true) return true;
  const placing = lessonPlacingCourseSchema.array().safeParse(before['placingCourses']);
  const moduleIds = before['placingModuleIds'];
  if (!placing.success || !Array.isArray(moduleIds)) return false;
  return placing.data.every((course) => held.courseIds.includes(course.id))
    && moduleIds.every((id) => typeof id === 'string' && held.moduleIds.includes(id));
};

const moduleNotFound = (): AppError => notFound('Module not found');

const missingAs = (refusal: () => AppError) => <T>(result: Result<T, AppError>): Result<T, AppError> =>
  !result.ok && result.error.code === 'not_found' ? err(refusal()) : result;

const MODULE_NAME_FIELDS = ['title', 'prefix'] as const;

const catalogDeps = (scope: ChangeProposalTransactionScope, deps: ChangeProposalRunDeps, accessCheck: ProductAccessCheck = 'now') => ({
  tenants: scope.repositories.tenants,
  products: scope.repositories.products,
  prices: scope.repositories.prices,
  downloadAssets: scope.repositories.downloadAssets,
  spaces: scope.repositories.spaces,
  stock: scope.repositories.stock,
  courses: scope.repositories.courses,
  modules: scope.repositories.modules,
  lessons: scope.repositories.lessons,
  ids: deps.ids,
  clock: deps.clock,
  accessCheck,
});

const salesLinkDeps = (scope: ChangeProposalTransactionScope, deps: ChangeProposalRunDeps) => ({
  salesLinks: scope.repositories.salesLinks,
  products: scope.repositories.products,
  prices: scope.repositories.prices,
  tenants: scope.repositories.tenants,
  ids: deps.ids,
  clock: deps.clock,
});

const settingsDeps = (scope: ChangeProposalTransactionScope, verifiedFurgonetkaBindings: FurgonetkaServiceCheck | undefined) => ({
  verifiedFurgonetkaBindings,
  coupons: scope.repositories.coupons,
  tenants: scope.repositories.tenants,
  products: scope.repositories.products,
});

// The sender operation sees only the sender column, so it cannot reach the secret resolver or storage of the scope.
const senderScope = (scope: ChangeProposalTransactionScope): ShipxSenderOperationScope => ({ shipxSender: scope.repositories.shipxSender });

const fileAttachDeps = (scope: ChangeProposalTransactionScope, deps: ChangeProposalRunDeps, proposer: ChangeProposalProposer) => ({
  keyDownloadAttach: scope.repositories.keyDownloadAttach,
  clock: deps.clock,
  stagedByKeyId: proposer.keyId,
});

const COUPON_ROW_FIELDS = [
  'code',
  'kind',
  'value',
  'currency',
  'scope',
  'appliesTo',
  'recurringDuration',
  'startsAt',
  'endsAt',
  'maxRedemptions',
  'maxRedemptionsPerMember',
  'status',
] as const satisfies readonly (keyof Coupon)[];

const couponScopeProductIds = (input: CouponCreateProposalInput): readonly string[] =>
  input.scope.kind === 'products' ? input.scope.productIds : [];

const couponCreateSnapshot = async (
  repositories: ChangeProposalRepositories,
  tenantId: string,
  input: CouponCreateProposalInput,
  couponId: string | null,
): Promise<ChangeProposalSnapshot> => {
  if (couponId !== null) {
    const coupon = await repositories.coupons.findById(tenantId, couponId);
    return coupon === null ? { exists: false } : toSnapshot({ exists: true, ...Object.fromEntries(COUPON_ROW_FIELDS.map((field) => [field, coupon[field] ?? null])) });
  }
  const productIds = couponScopeProductIds(input);
  const scopeProducts = productIds.length === 0 ? null : await repositories.coupons.lockProducts(tenantId, productIds);
  const codeFree = await repositories.coupons.codeFree(tenantId, input.code);
  return toSnapshot({ exists: false, codeFree, ...(scopeProducts === null ? {} : { scopeProducts }) });
};

export const CHANGE_PROPOSAL_RUN_STALE: AppError = appError('conflict', 'The change can no longer be made as proposed');

const couponScopeRefusal = (input: CouponCreateProposalInput, before: ChangeProposalSnapshot): AppError | null => {
  const found = before['scopeProducts'];
  const wanted = couponScopeProductIds(input).length;
  return wanted > 0 && (!Array.isArray(found) || found.length !== wanted) ? notFound('Product not found') : null;
};

const createProposedCoupon = async (
  ctx: Ctx,
  input: CouponCreateProposalInput,
  scope: ChangeProposalTransactionScope,
  deps: ChangeProposalRunDeps,
  proposer: ChangeProposalProposer,
): Promise<Result<string | null, AppError>> => {
  const tenant = authorizeTenant(ctx, 'coupon:write');
  if (!tenant.ok) return tenant;
  const { coupon, event } = buildCouponCreation(
    tenant.value,
    couponCreateFieldsOf(input),
    { couponId: deps.ids.nextId(), eventId: deps.ids.nextId() },
    deps.clock.nowIso(),
  );
  const inserted = await scope.repositories.coupons.insert(tenant.value, coupon, event);
  if (inserted.kind === 'created') return ok(inserted.coupon.id);
  return err(proposer.stage === 'submission' ? validation(COUPON_PROPOSAL_CODE_TAKEN) : CHANGE_PROPOSAL_RUN_STALE);
};

const COUPON_ARCHIVE_INVALID = 'Invalid coupon archive';

const COUPON_ARCHIVE_UNCHANGED = `${COUPON_ARCHIVE_INVALID}: it would change nothing the owner can see`;

const COUPON_ARCHIVE_KEPT = ['code', 'appliesTo', 'recurringDuration'] as const satisfies readonly (keyof Coupon)[];

const couponArchiveSnapshot = async (repositories: ChangeProposalRepositories, tenantId: string, input: CouponArchiveProposalInput): Promise<ChangeProposalSnapshot> => {
  const coupon = await repositories.coupons.findById(tenantId, input.couponId);
  return coupon === null
    ? { exists: false }
    : toSnapshot({ exists: true, status: coupon.status, ...Object.fromEntries(COUPON_ARCHIVE_KEPT.map((field) => [field, coupon[field]])) });
};

const archiveProposedCoupon = async (
  ctx: Ctx,
  input: CouponArchiveProposalInput,
  scope: ChangeProposalTransactionScope,
  deps: ChangeProposalRunDeps,
  proposer: ChangeProposalProposer,
): Promise<Result<string | null, AppError>> => {
  const tenant = authorizeTenant(ctx, 'coupon:write');
  if (!tenant.ok) return tenant;
  const event = couponEventSchema.parse({ id: deps.ids.nextId(), tenantId: tenant.value, couponId: input.couponId, type: 'archived', occurredAt: deps.clock.nowIso() });
  const archived = await scope.repositories.coupons.archive(tenant.value, input.couponId, event);
  if (archived !== null) return ok(archived.id);
  return err(proposer.stage === 'submission' ? validation(COUPON_ARCHIVE_UNCHANGED) : CHANGE_PROPOSAL_RUN_STALE);
};

const entry = <I>(operation: RegisteredChangeProposalOperation, definition: ChangeProposalOperationDefinition<I>): ChangeProposalOperationEntry => ({
  capability: changeProposalSubmitCapability(operation),
  invalidInputMessage: definition.invalidInputMessage,
  prepare: define(definition),
});

export const CHANGE_PROPOSAL_OPERATIONS: Readonly<Record<RegisteredChangeProposalOperation, ChangeProposalOperationEntry>> = {
  'product.create': entry('product.create', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['product.create'],
    invalidInputMessage: 'Invalid product payload',
    target: () => ({ kind: 'product', id: null }),
    mayBumpContentVersion: false,
    lockedCourseIds: (input) => input.accessItems.map((item) => item.courseId),
    snapshot: (repositories, tenantId, _input, resourceId) => productSnapshot(repositories, tenantId, resourceId),
    snapshotReferences: CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.product,
    run: async (ctx, input, scope, deps, proposer) => resourceIdOf(await createProduct(ctx, input, catalogDeps(scope, deps, accessCheckOf(proposer)))),
  }),
  'product.update': entry('product.update', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['product.update'],
    invalidInputMessage: 'Invalid product update payload',
    target: (input) => ({ kind: 'product', id: input.id }),
    mayBumpContentVersion: true,
    snapshot: (repositories, tenantId, input) => productSnapshot(repositories, tenantId, input.id),
    snapshotReferences: CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.product,
    run: async (ctx, input, scope, deps) => resourceIdOf(await updateProduct(ctx, input, catalogDeps(scope, deps))),
  }),
  'product.publish': entry('product.publish', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['product.publish'],
    invalidInputMessage: 'Invalid publish payload',
    target: (input) => ({ kind: 'product', id: input.id }),
    mayBumpContentVersion: true,
    snapshot: (repositories, tenantId, input) => productSnapshot(repositories, tenantId, input.id),
    snapshotReferences: CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.product,
    run: async (ctx, input, scope, deps) => resourceIdOf(await publishProduct(ctx, input, catalogDeps(scope, deps))),
  }),
  'product.unpublish': entry('product.unpublish', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['product.unpublish'],
    invalidInputMessage: 'Invalid unpublish payload',
    target: (input) => ({ kind: 'product', id: input.id }),
    mayBumpContentVersion: true,
    snapshot: (repositories, tenantId, input) => productSnapshot(repositories, tenantId, input.id),
    snapshotReferences: CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.product,
    run: async (ctx, input, scope, deps) => resourceIdOf(await unpublishProduct(ctx, input, catalogDeps(scope, deps))),
  }),
  'product.delete-draft': entry('product.delete-draft', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['product.delete-draft'],
    invalidInputMessage: 'Invalid product deletion payload',
    target: (input) => ({ kind: 'product', id: input.productId }),
    mayBumpContentVersion: false,
    lockPurpose: 'delete',
    snapshot: (repositories, tenantId, input) => productDeletionSnapshot(repositories, tenantId, input.productId),
    snapshotReferences: CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.productDeletion,
    unorderedById: ['prices', 'downloads'],
    run: async (ctx, input, scope, deps) => idOnSuccess(input.productId, await deleteProductDraft(ctx, input, {
      productDrafts: scope.repositories.productDrafts,
      storage: storageWithDeletesAfterCommit(deps.storage, scope.afterCommit, deps.logger),
      secretResolver: scope.secretResolver,
      logger: deps.logger,
    })),
  }),
  'price.create': entry('price.create', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['price.create'],
    invalidInputMessage: 'Invalid price payload',
    target: (input) => ({ kind: 'product', id: input.productId }),
    mayBumpContentVersion: true,
    snapshot: (repositories, tenantId, input) => productSnapshot(repositories, tenantId, input.productId),
    snapshotReferences: CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.product,
    run: async (ctx, input, scope, deps) => resourceIdOf(await createProductPrice(ctx, input, catalogDeps(scope, deps))),
  }),
  'price.deactivate': entry('price.deactivate', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['price.deactivate'],
    invalidInputMessage: 'Invalid price payload',
    target: (input) => ({ kind: 'price', id: input.id }),
    mayBumpContentVersion: true,
    snapshot: (repositories, tenantId, input) => priceSnapshot(repositories, tenantId, input.id),
    snapshotReferences: CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.price,
    run: async (ctx, input, scope, deps) => resourceIdOf(await deactivateProductPrice(ctx, input, catalogDeps(scope, deps))),
  }),
  'stock.enable': entry('stock.enable', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['stock.enable'],
    invalidInputMessage: 'Invalid stock tracking payload',
    target: (input) => ({ kind: 'product', id: input.productId }),
    mayBumpContentVersion: false,
    snapshot: (repositories, tenantId, input) => stockSnapshot(repositories, tenantId, input.productId),
    run: async (ctx, input, scope, deps) => idOnSuccess(input.productId, await enableProductStock(ctx, input, catalogDeps(scope, deps))),
  }),
  'stock.adjust': entry('stock.adjust', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['stock.adjust'],
    invalidInputMessage: 'Invalid stock adjustment payload',
    target: (input) => ({ kind: 'product', id: input.productId }),
    mayBumpContentVersion: false,
    snapshot: (repositories, tenantId, input) => stockSnapshot(repositories, tenantId, input.productId),
    effect: stockDeltaEffect,
    run: async (ctx, input, scope, deps) => idOnSuccess(input.productId, await adjustProductStock(ctx, input, catalogDeps(scope, deps))),
  }),
  'stock.set-threshold': entry('stock.set-threshold', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['stock.set-threshold'],
    invalidInputMessage: 'Invalid low-stock threshold payload',
    target: (input) => ({ kind: 'product', id: input.productId }),
    mayBumpContentVersion: false,
    snapshot: (repositories, tenantId, input) => stockSnapshot(repositories, tenantId, input.productId),
    run: async (ctx, input, scope, deps) => idOnSuccess(input.productId, await setProductStockThreshold(ctx, input, catalogDeps(scope, deps))),
  }),
  'sales-link.create': entry('sales-link.create', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['sales-link.create'],
    invalidInputMessage: 'Invalid sales link',
    target: () => ({ kind: 'sales-link', id: null }),
    mayBumpContentVersion: false,
    namedProductIds: (input) => input.productIds,
    snapshot: (repositories, tenantId, _input, resourceId) => salesLinkSnapshot(repositories, tenantId, resourceId),
    snapshotReferences: CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.salesLink,
    run: async (ctx, input, scope, deps) => salesLinkIdOf(await createSalesLink(ctx, input, salesLinkDeps(scope, deps))),
  }),
  'sales-link.update': entry('sales-link.update', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['sales-link.update'],
    invalidInputMessage: 'Invalid sales link',
    target: (input) => ({ kind: 'sales-link', id: input.id }),
    mayBumpContentVersion: false,
    namedProductIds: (input) => input.productIds,
    snapshot: (repositories, tenantId, input) => salesLinkSnapshot(repositories, tenantId, input.id),
    snapshotReferences: CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.salesLink,
    run: async (ctx, input, scope, deps) => salesLinkIdOf(await updateSalesLink(ctx, input, salesLinkDeps(scope, deps))),
  }),
  'sales-link.delete': entry('sales-link.delete', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['sales-link.delete'],
    invalidInputMessage: 'Invalid sales link deletion payload',
    target: (input) => ({ kind: 'sales-link', id: input.id }),
    mayBumpContentVersion: false,
    snapshot: (repositories, tenantId, input) => salesLinkSnapshot(repositories, tenantId, input.id),
    snapshotReferences: CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.salesLink,
    run: async (ctx, input, scope, deps) => idOnSuccess(input.id, await deleteSalesLink(ctx, input, salesLinkDeps(scope, deps))),
  }),
  'settings.update': entry('settings.update', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['settings.update'],
    invalidInputMessage: 'Invalid shop settings',
    target: () => ({ kind: 'settings', id: null }),
    mayBumpContentVersion: true,
    snapshot: (repositories, tenantId) => settingsSnapshot(repositories, tenantId),
    run: async (ctx, input, scope, deps, proposer) => withoutResourceId(await updateShopSettings(ctx, input,
      settingsDeps(scope, proposer.stage === 'submission' ? { service: async () => ok(undefined) } : deps.verifiedFurgonetkaBindings))),
  }),
  'product.set-access': entry('product.set-access', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['product.set-access'],
    invalidInputMessage: 'Invalid product access payload',
    target: (input) => ({ kind: 'product', id: input.id }),
    mayBumpContentVersion: false,
    lockedCourseIds: (input) => input.accessItems.map((item) => item.courseId),
    snapshot: (repositories, tenantId, input) => productAccessSnapshot(repositories, tenantId, input.id),
    snapshotReferences: CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.productAccess,
    comparable: (field, value) => field === 'accessItems' ? comparableAccessList(value) : value,
    refusesEmptyEffect: true,
    run: async (ctx, input, scope, deps, proposer) => idOnSuccess(input.id, await updateProductAccessItems(ctx, { id: input.id, accessItems: input.accessItems }, {
      products: scope.repositories.products,
      courses: scope.repositories.courses,
      modules: scope.repositories.modules,
      lessons: scope.repositories.lessons,
      ids: deps.ids,
      clock: deps.clock,
      checkoutConsentDefinitions: { findById: async () => null },
      accessCheck: accessCheckOf(proposer),
    })),
  }),
  'shipx.set-sender': entry('shipx.set-sender', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['shipx.set-sender'],
    invalidInputMessage: SHIPX_SENDER_INVALID_MESSAGE,
    target: () => ({ kind: 'settings', id: null }),
    mayBumpContentVersion: false,
    snapshot: async (repositories, tenantId) => shipxSenderSnapshot(await repositories.shipxSender.read(tenantId)),
    refusesEmptyEffect: true,
    run: async (ctx, input, scope) => withoutResourceId(await applyShipxSender(ctx, input, senderScope(scope))),
  }),
  'download.add': entry('download.add', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['download.add'],
    invalidInputMessage: 'Invalid product file attachment',
    target: (input) => ({ kind: 'product', id: input.productId }),
    mayBumpContentVersion: false,
    lockPurpose: 'files',
    snapshot: (repositories, tenantId, input) => productFilesSnapshot(repositories, tenantId, input.productId),
    unorderedById: ['files'],
    refusesEmptyEffect: true,
    run: async (ctx, input, scope, deps, proposer) => resourceIdOf(await attachStagedProductDownload(ctx, input, fileAttachDeps(scope, deps, proposer))),
  }),
  'download.replace': entry('download.replace', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['download.replace'],
    invalidInputMessage: 'Invalid product file attachment',
    target: (input) => ({ kind: 'product', id: input.productId }),
    mayBumpContentVersion: false,
    lockPurpose: 'files',
    snapshot: (repositories, tenantId, input) => productFilesSnapshot(repositories, tenantId, input.productId),
    unorderedById: ['files'],
    refusesEmptyEffect: true,
    run: async (ctx, input, scope, deps, proposer) => resourceIdOf(await attachStagedProductDownload(ctx, input, fileAttachDeps(scope, deps, proposer))),
  }),
  'download.remove': entry('download.remove', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['download.remove'],
    invalidInputMessage: 'Invalid product file removal',
    target: (input) => ({ kind: 'product', id: input.productId }),
    mayBumpContentVersion: false,
    lockPurpose: 'files',
    snapshot: (repositories, tenantId, input) => productFilesSnapshot(repositories, tenantId, input.productId),
    unorderedById: ['files'],
    refusesEmptyEffect: true,
    run: async (ctx, input, scope, deps) => idOnSuccess(input.productId, await removeProductDownloadFile(ctx, input, {
      keyDownloadAttach: scope.repositories.keyDownloadAttach,
      keyDownloadFiles: owedDeletionsLeftToTheSweep,
      storage: storageWithDeletesAfterCommit(deps.storage, scope.afterCommit, deps.logger),
      secretResolver: scope.secretResolver,
      clock: deps.clock,
      logger: deps.logger,
      readyOnly: true,
    })),
  }),
  'course.create': entry('course.create', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['course.create'],
    invalidInputMessage: 'Invalid course',
    target: () => ({ kind: 'course', id: null }),
    mayBumpContentVersion: true,
    snapshot: (repositories, tenantId, _input, resourceId) => courseSnapshot(repositories, tenantId, resourceId),
    run: async (ctx, input, scope, deps) => resourceIdOf(await createCourse(ctx, { name: input.name }, courseDeps(scope, deps))),
  }),
  'course.update': {
    capability: changeProposalSubmitCapability('course.update'),
    invalidInputMessage: 'Invalid course rename',
    prepare: (rawInput) => courseUpdateVariant(rawInput)(rawInput),
  },
  'course.archive': entry('course.archive', courseArchiveDefinition(true)),
  'course.restore': entry('course.restore', courseArchiveDefinition(false)),
  'lesson.create': entry('lesson.create', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['lesson.create'],
    invalidInputMessage: 'Invalid lesson',
    target: () => ({ kind: 'lesson', id: null }),
    mayBumpContentVersion: false,
    snapshot: (repositories, tenantId, _input, resourceId) => lessonSnapshot(repositories, tenantId, resourceId),
    run: async (ctx, input, scope, deps) => resourceIdOf(await createLessonShell(ctx, { name: input.name }, structureDeps(scope, deps))),
  }),
  'lesson.update': entry('lesson.update', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['lesson.update'],
    invalidInputMessage: 'Invalid lesson rename',
    target: (input: LessonUpdateProposalInput) => ({ kind: 'lesson', id: input.id }),
    mayBumpContentVersion: true,
    snapshot: (repositories, tenantId, input) => lessonNameSnapshot(repositories, tenantId, input.id),
    refusesEmptyEffect: true,
    effect: courseReachEffect(['name'], []),
    missingTarget: lessonNotFound,
    run: async (ctx, input, scope, deps) => missingAs(lessonNotFound)(resourceIdOf(await renameLessonInScope(ctx, input, {
      lessons: scope.repositories.lessons,
      structure: scope.repositories.structure,
      products: scope.repositories.products,
      ids: deps.ids,
      clock: deps.clock,
    }))),
  }),
  'lesson.update-content': entry('lesson.update-content', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['lesson.update-content'],
    invalidInputMessage: 'Invalid lesson content',
    target: (input: LessonContentProposalInput) => ({ kind: 'lesson', id: input.id }),
    mayBumpContentVersion: true,
    snapshot: (repositories, tenantId, input) => lessonContentSnapshot(repositories, tenantId, input.id),
    effect: lessonContentEffect,
    missingTarget: lessonNotFound,
    submissionRefusal: lessonContentInputRefusal,
    snapshotRefusal: lessonContentSnapshotRefusal,
    previewPrivateChange: previewPrivateLessonContent,
    run: async (ctx, input, scope, deps) => missingAs(lessonNotFound)(resourceIdOf(await replaceLessonContentsInScope(ctx, input, {
      lessons: scope.repositories.lessons,
      structure: scope.repositories.structure,
      products: scope.repositories.products,
      ids: deps.ids,
      clock: deps.clock,
    }))),
  }),
  'lesson.set-duration': entry('lesson.set-duration', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['lesson.set-duration'],
    invalidInputMessage: 'Invalid lesson duration',
    target: (input: LessonDurationProposalInput) => ({ kind: 'lesson', id: input.id }),
    mayBumpContentVersion: true,
    snapshot: (repositories, tenantId, input) => lessonDurationSnapshot(repositories, tenantId, input.id),
    refusesEmptyEffect: true,
    effect: courseReachEffect(['durationMinutes'], []),
    missingTarget: lessonNotFound,
    run: async (ctx, input, scope, deps) => missingAs(lessonNotFound)(resourceIdOf(await setLessonDurationInScope(ctx, input, {
      lessons: scope.repositories.lessons,
      structure: scope.repositories.structure,
      products: scope.repositories.products,
      ids: deps.ids,
      clock: deps.clock,
    }))),
  }),
  'lesson.set-preview': entry('lesson.set-preview', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['lesson.set-preview'],
    invalidInputMessage: 'Invalid lesson preview flag',
    target: (input: LessonPreviewProposalInput) => ({ kind: 'lesson', id: input.id }),
    mayBumpContentVersion: true,
    placementHeld: lessonPreviewPlacementHeld,
    snapshot: (repositories, tenantId, input) => lessonPreviewSnapshot(repositories, tenantId, input.id),
    unorderedById: ['placingCourses'],
    refusesEmptyEffect: true,
    effectOf: (input) => courseReachEffect(['isPreview'], input.isPreview ? ['placingCourses'] : []),
    missingTarget: lessonNotFound,
    snapshotRefusal: lessonPreviewSnapshotRefusal,
    run: async (ctx, input, scope, deps) => missingAs(lessonNotFound)(resourceIdOf(await setLessonPreviewInScope(ctx, input, {
      lessons: scope.repositories.lessons,
      structure: scope.repositories.structure,
      products: scope.repositories.products,
      ids: deps.ids,
      clock: deps.clock,
    }))),
  }),
  'module.update': entry('module.update', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['module.update'],
    invalidInputMessage: 'Invalid module rename',
    target: (input: ModuleUpdateProposalInput) => ({ kind: 'module', id: input.id }),
    mayBumpContentVersion: false,
    snapshot: (repositories, tenantId, input) => moduleNameSnapshot(repositories, tenantId, input.id),
    refusesEmptyEffect: true,
    effectOf: (input) => courseReachEffect(MODULE_NAME_FIELDS.filter((field) => input[field] !== undefined), MODULE_NAME_FIELDS),
    missingTarget: moduleNotFound,
    run: async (ctx, input, scope, deps) => missingAs(moduleNotFound)(resourceIdOf(await renameModuleInScope(ctx, {
      id: input.id,
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
    }, { modules: scope.repositories.modules, structure: scope.repositories.structure, ids: deps.ids, clock: deps.clock }))),
  }),
  'module.create': entry('module.create', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['module.create'],
    invalidInputMessage: 'Invalid module',
    target: () => ({ kind: 'module', id: null }),
    mayBumpContentVersion: false,
    snapshot: moduleSnapshot,
    snapshotReferences: CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS.module,
    tooLarge: STRUCTURE_TOO_LARGE,
    run: async (ctx, input, scope, deps, proposer) => proposer.proposalId === undefined
      ? err(validation(MODULE_CREATE_NEEDS_GROUP))
      : courseMissingForKey(resourceIdOf(await createModuleInCourse(ctx, {
        courseId: input.courseId,
        title: input.title,
        prefix: input.prefix ?? null,
        chapters: chapterIdsOf(proposer.proposalId, input),
      }, structureDeps(scope, deps)))),
  }),
  'coupon.create': entry('coupon.create', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['coupon.create'],
    invalidInputMessage: 'Invalid coupon',
    target: () => ({ kind: 'coupon', id: null }),
    mayBumpContentVersion: false,
    snapshot: couponCreateSnapshot,
    orderedByCodeUnit: ['scopeProducts'],
    effectOf: (input) => courseReachEffect(['exists', ...COUPON_ROW_FIELDS], couponScopeProductIds(input).length === 0 ? ['codeFree'] : ['codeFree', 'scopeProducts']),
    submissionRefusal: (input, now) => couponProposalWindowRefusal(input, now),
    snapshotRefusal: couponScopeRefusal,
    run: createProposedCoupon,
  }),
  'coupon.archive': entry('coupon.archive', {
    schema: CHANGE_PROPOSAL_INPUT_SCHEMAS['coupon.archive'],
    invalidInputMessage: COUPON_ARCHIVE_INVALID,
    target: (input) => ({ kind: 'coupon', id: input.couponId }),
    mayBumpContentVersion: false,
    snapshot: couponArchiveSnapshot,
    refusesEmptyEffect: true,
    missingTarget: () => notFound('Coupon not found'),
    effect: courseReachEffect(['status'], COUPON_ARCHIVE_KEPT),
    snapshotRefusal: (_input, before) => before['status'] === 'active' ? null : validation(COUPON_ARCHIVE_UNCHANGED),
    run: archiveProposedCoupon,
  }),
};
