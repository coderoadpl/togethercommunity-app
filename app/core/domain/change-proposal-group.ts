import { z } from 'zod';

import {
  CHANGE_PROPOSAL_LIMITS,
  changeProposalDisplayStatus,
  changeProposalExpiresAt,
  changeProposalIdentifierSchema,
  changeProposalKeyReceiptSchema,
  changeProposalKeyStateSchema,
  changeProposalOwnerDetailSchema,
  changeProposalTimestampSchema,
  registeredChangeProposalOperation,
  registeredChangeProposalOperationSchema,
  type ChangeProposal,
  type ChangeProposalInput,
  type ChangeProposalKeyReceipt,
  type ChangeProposalOwnerDetail,
  type RegisteredChangeProposalOperation,
} from './change-proposal.js';
import { appError, validation, type AppError } from './errors.js';
import { err, ok, type Result } from './result.js';

export const CHANGE_PROPOSAL_GROUP_LIMITS = {
  itemsPerGroup: 50,
  openGroupsPerKey: 20,
} as const;

export type ChangeProposalGroupCap = 'group_items' | 'key_open_groups';

const groupCapMessages: Record<ChangeProposalGroupCap, string> = {
  group_items: `This group already holds ${String(CHANGE_PROPOSAL_GROUP_LIMITS.itemsPerGroup)} proposals`,
  key_open_groups: `This key already has ${String(CHANGE_PROPOSAL_GROUP_LIMITS.openGroupsPerKey)} open groups`,
};

export const changeProposalGroupCapExceeded = (cap: ChangeProposalGroupCap): AppError =>
  appError('conflict', groupCapMessages[cap], { changeProposalCap: cap });

const OPERATIONS_ONCE_PER_GROUP: readonly string[] = ['shipx.set-sender'];

/** A group holds at most one item of an operation that replaces a whole workspace value, so the owner never approves two versions of it at once. */
export const changeProposalGroupRepeatedItem = (
  items: readonly Pick<ChangeProposal, 'id' | 'operation'>[],
  operation: string,
): string | null => OPERATIONS_ONCE_PER_GROUP.includes(operation)
  ? items.find((item) => item.operation === operation)?.id ?? null
  : null;

export const changeProposalGroupItemRepeated = (operation: string, existingId: string): AppError =>
  appError('conflict', `A group holds at most one ${operation} proposal and this group already has one; nothing was stored`, { changeProposalGroupItem: existingId });

export const changeProposalGroupSchema = z.object({
  id: changeProposalIdentifierSchema,
  tenantId: z.string().min(1),
  title: z.string().min(1).max(CHANGE_PROPOSAL_LIMITS.groupTitleMaxLength),
  proposedByKeyId: changeProposalIdentifierSchema,
  createdAt: changeProposalTimestampSchema,
}).strict();

export type ChangeProposalGroup = z.output<typeof changeProposalGroupSchema>;

export const createChangeProposalGroupInputSchema = z.object({
  title: z.string().trim().min(1).max(CHANGE_PROPOSAL_LIMITS.groupTitleMaxLength),
}).strict();

export type CreateChangeProposalGroupInput = z.input<typeof createChangeProposalGroupInputSchema>;

export const submitGroupedChangeProposalInputSchema = z.object({
  groupId: changeProposalIdentifierSchema,
  operation: registeredChangeProposalOperationSchema,
  input: z.unknown(),
}).strict();

export type SubmitGroupedChangeProposalInput = z.input<typeof submitGroupedChangeProposalInputSchema>;

export const approveChangeProposalGroupInputSchema = z.object({
  id: changeProposalIdentifierSchema,
  itemIds: z.array(changeProposalIdentifierSchema).min(1).max(CHANGE_PROPOSAL_GROUP_LIMITS.itemsPerGroup),
}).strict();

export type ApproveChangeProposalGroupInput = z.input<typeof approveChangeProposalGroupInputSchema>;

const changeProposalGroupStatusSchema = z.enum(['open', 'expired', 'applied', 'rejected', 'withdrawn', 'stale', 'failed']);

export type ChangeProposalGroupStatus = z.output<typeof changeProposalGroupStatusSchema>;

export const changeProposalGroupExpiresAt = (
  group: Pick<ChangeProposalGroup, 'createdAt'>,
  items: readonly Pick<ChangeProposal, 'expiresAt'>[],
): string => items[0]?.expiresAt ?? changeProposalExpiresAt(group.createdAt);

export const changeProposalGroupStatus = (
  group: Pick<ChangeProposalGroup, 'createdAt'>,
  items: readonly Pick<ChangeProposal, 'status' | 'expiresAt'>[],
  now: string,
): ChangeProposalGroupStatus => {
  const settled = items.filter((item) => item.status !== 'pending');
  if (settled.length === 0) {
    return Date.parse(changeProposalGroupExpiresAt(group, items)) <= Date.parse(now) ? 'expired' : 'open';
  }
  if (settled.some((item) => item.status === 'failed')) return 'failed';
  const [first] = settled;
  return first === undefined || first.status === 'pending' ? 'stale' : first.status;
};

export const changeProposalGroupOpen = (
  group: Pick<ChangeProposalGroup, 'createdAt'>,
  items: readonly Pick<ChangeProposal, 'status' | 'expiresAt'>[],
  now: string,
): boolean => changeProposalGroupStatus(group, items, now) === 'open';

export const changeProposalGroupHeldByKey = (items: readonly Pick<ChangeProposal, 'proposedByKeyId'>[], keyId: string): boolean =>
  items.every((item) => item.proposedByKeyId === keyId);

export const changeProposalGroupConflict = (
  group: Pick<ChangeProposalGroup, 'id' | 'createdAt'>,
  items: readonly Pick<ChangeProposal, 'id' | 'status' | 'expiresAt'>[],
  now: string,
  message = 'This change proposal group is no longer open',
): AppError => appError('conflict', message, {
  changeProposalGroupStatus: changeProposalGroupStatus(group, items, now),
  changeProposalStatuses: items.map((item) => ({ id: item.id, status: changeProposalDisplayStatus(item, now) })),
});

export const groupedChangeProposalDecisionRefused = (proposal: Pick<ChangeProposal, 'groupId'>): AppError =>
  appError(
    'conflict',
    'This change proposal belongs to a group; approve, reject or withdraw it with the whole group',
    { changeProposalGroupId: proposal.groupId },
  );

export const changeProposalGroupItemNote = (offending: Pick<ChangeProposal, 'id' | 'groupPosition'>): string =>
  `Not applied: item ${String(offending.groupPosition ?? 0)} (${offending.id}) of this group could not be applied, so nothing in the group was changed`;

export type ChangeProposalReferenceKind = 'product' | 'price' | 'sales-link' | 'course' | 'lesson' | 'module';

const CHANGE_PROPOSAL_REFERENCE_PREFIX = '$proposal:';

const REFERENCE_LIKE_PREFIX = '$proposal';

const referenceIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export const changeProposalReference = (proposalId: string): string => `${CHANGE_PROPOSAL_REFERENCE_PREFIX}${proposalId}`;

export const isChangeProposalReference = (value: string): boolean => value.startsWith(CHANGE_PROPOSAL_REFERENCE_PREFIX);

const referencedProposalId = (value: string): string | null => {
  if (!value.startsWith(CHANGE_PROPOSAL_REFERENCE_PREFIX)) return null;
  const id = value.slice(CHANGE_PROPOSAL_REFERENCE_PREFIX.length);
  return referenceIdPattern.test(id) ? id : null;
};

export interface ChangeProposalReferencePath {
  path: readonly string[];
  kind: ChangeProposalReferenceKind;
}

const at = (kind: ChangeProposalReferenceKind, ...path: string[]): ChangeProposalReferencePath => ({ path, kind });

const productId = (field: string): ChangeProposalReferencePath => at('product', field);

const ACCESS_ITEM_COURSES = at('course', 'accessItems', '*', 'courseId');

const MODULE_COURSE = at('course', 'courseId');

const MODULE_LESSONS = at('lesson', 'chapters', '*', 'lessons', '*');

const REFERENCE_POSITIONS: Readonly<Record<RegisteredChangeProposalOperation, readonly ChangeProposalReferencePath[]>> = {
  'product.create': [ACCESS_ITEM_COURSES],
  'product.update': [productId('id')],
  'product.publish': [productId('id')],
  'product.unpublish': [productId('id')],
  'product.delete-draft': [productId('productId')],
  'price.create': [productId('productId')],
  'price.deactivate': [at('price', 'id')],
  'stock.enable': [productId('productId')],
  'stock.adjust': [productId('productId')],
  'stock.set-threshold': [productId('productId')],
  'sales-link.create': [at('product', 'productIds', '*')],
  'sales-link.update': [at('sales-link', 'id'), at('product', 'productIds', '*')],
  'sales-link.delete': [at('sales-link', 'id')],
  'settings.update': [],
  'product.set-access': [productId('id'), ACCESS_ITEM_COURSES],
  'shipx.set-sender': [],
  'download.add': [productId('productId')],
  'download.replace': [productId('productId')],
  'download.remove': [productId('productId')],
  'course.create': [],
  'course.update': [at('course', 'id')],
  'course.archive': [],
  'course.restore': [],
  'lesson.create': [],
  'module.create': [MODULE_COURSE, MODULE_LESSONS],
  'lesson.update': [],
  'lesson.update-content': [],
  'lesson.set-duration': [],
  'lesson.set-preview': [],
  'module.update': [],
  'coupon.create': [],
  'coupon.archive': [],
};

const LIVE_ID_ONLY: Readonly<Partial<Record<RegisteredChangeProposalOperation, string>>> = {
  'lesson.update': 'a lesson rename names a live lesson by its id; a lesson an item of a group creates is named in that item',
  'lesson.update-content': 'a lesson content change names a live lesson by its id; propose the content of a lesson an item of this group creates once that group is approved',
  'lesson.set-duration': 'a lesson duration change names a live lesson by its id; propose the duration of a lesson an item of this group creates once that group is approved',
  'lesson.set-preview': 'a lesson preview change names a live lesson by its id; propose the preview flag of a lesson an item of this group creates once that group is approved',
  'module.update': 'a module rename names a live module by its id; a module an item of a group creates is named in that item',
};

const COURSE_DESCRIPTION_LIVE_ID_ONLY = 'a course description change names a live course by its id; propose the description of a course an item of this group creates once that group is approved';

const setsCourseDescription = (operation: RegisteredChangeProposalOperation, input: Record<string, unknown>): boolean =>
  operation === 'course.update' && Object.hasOwn(input, 'description');

const referencePositionsOf = (operation: RegisteredChangeProposalOperation, input: Record<string, unknown>): readonly ChangeProposalReferencePath[] =>
  setsCourseDescription(operation, input) ? [] : REFERENCE_POSITIONS[operation];

const liveIdOnlyOf = (operation: RegisteredChangeProposalOperation, input: Record<string, unknown>): string | undefined =>
  setsCourseDescription(operation, input) ? COURSE_DESCRIPTION_LIVE_ID_ONLY : LIVE_ID_ONLY[operation];

// A module of this release goes only into a course and places only lessons that earlier items of its group create, so
// these positions hold a reference at submission and at approval; a literal id there is refused, never resolved.
const REQUIRED_REFERENCE_POSITIONS: Readonly<Partial<Record<RegisteredChangeProposalOperation, readonly ChangeProposalReferencePath[]>>> = {
  'module.create': [MODULE_COURSE, MODULE_LESSONS],
};

const REQUIRED_REFERENCE_MESSAGES: Readonly<Partial<Record<ChangeProposalReferenceKind, string>>> = {
  course: 'must name the course an earlier item of this group creates, as $proposal:<item id>; a new module goes only into a course proposed in the same group',
  lesson: 'must name a lesson an earlier item of this group creates, as $proposal:<item id>; a new module places only lessons proposed in the same group',
};

const CREATED_KIND: Readonly<Partial<Record<RegisteredChangeProposalOperation, ChangeProposalReferenceKind>>> = {
  'product.create': 'product',
  'price.create': 'price',
  'sales-link.create': 'sales-link',
  'course.create': 'course',
  'lesson.create': 'lesson',
  'module.create': 'module',
};

export const changeProposalCreatedKind = (operation: string): ChangeProposalReferenceKind | null => {
  const known = registeredChangeProposalOperation(operation);
  return known === null ? null : CREATED_KIND[known] ?? null;
};

export const CHANGE_PROPOSAL_SNAPSHOT_REFERENCE_PATHS = {
  product: [ACCESS_ITEM_COURSES],
  productDeletion: [ACCESS_ITEM_COURSES, at('price', 'prices', '*', 'id')],
  price: [productId('productId')],
  salesLink: [at('product', 'productIds', '*')],
  productAccess: [ACCESS_ITEM_COURSES],
  module: [at('course', 'courseIds', '*'), at('lesson', 'chapters', '*', 'contents', '*', 'lessonId'), at('module', 'courseModuleOrder', '*')],
} as const satisfies Record<string, readonly ChangeProposalReferencePath[]>;

interface ReferenceUse {
  proposalId: string;
  kind: ChangeProposalReferenceKind;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

type InputPath = ReadonlyArray<string | number>;

const pathKey = (path: InputPath): string => JSON.stringify(path);

const pathLabel = (path: InputPath): string => path.map(String).join('.');

const concretePaths = (value: unknown, pattern: readonly string[], prefix: InputPath = []): InputPath[] => {
  const [head, ...rest] = pattern;
  if (head === undefined) return [prefix];
  if (head === '*') {
    return Array.isArray(value) ? value.flatMap((entry, index) => concretePaths(entry, rest, [...prefix, index])) : [];
  }
  return isRecord(value) && Object.hasOwn(value, head) ? concretePaths(value[head], rest, [...prefix, head]) : [];
};

const typedPaths = (positions: readonly ChangeProposalReferencePath[], value: unknown): Map<string, ChangeProposalReferenceKind> => {
  const paths = new Map<string, ChangeProposalReferenceKind>();
  for (const position of positions) {
    for (const path of concretePaths(value, position.path)) paths.set(pathKey(path), position.kind);
  }
  return paths;
};

const stringsStartingWith = (
  prefix: string,
  value: unknown,
  path: InputPath,
  found: Array<{ path: InputPath; value: string }>,
): void => {
  if (typeof value === 'string') {
    if (value.startsWith(prefix)) found.push({ path, value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => stringsStartingWith(prefix, entry, [...path, index], found));
    return;
  }
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) stringsStartingWith(prefix, entry, [...path, key], found);
  }
};

const referenceLikeStrings = (value: unknown, path: InputPath, found: Array<{ path: InputPath; value: string }>): void =>
  stringsStartingWith(REFERENCE_LIKE_PREFIX, value, path, found);

const referenceRefused = (message: string): Result<never, AppError> => err(validation(message));

const referenceUses = (operation: RegisteredChangeProposalOperation, input: unknown): Result<ReferenceUse[], AppError> => {
  if (!isRecord(input)) return ok([]);
  const positions = typedPaths(referencePositionsOf(operation, input), input);
  const found: Array<{ path: InputPath; value: string }> = [];
  referenceLikeStrings(input, [], found);
  const uses: ReferenceUse[] = [];
  for (const { path, value } of found) {
    const kind = positions.get(pathKey(path));
    if (kind === undefined) {
      const liveOnly = liveIdOnlyOf(operation, input);
      if (liveOnly !== undefined) return referenceRefused(`"${pathLabel(path)}" cannot hold a proposal reference: ${liveOnly}`);
      return referenceRefused(`"${pathLabel(path)}" cannot hold a proposal reference; a reference stands only where ${operation} takes the id of a product, price, sales link, course or lesson`);
    }
    const proposalId = referencedProposalId(value);
    if (proposalId === null) return referenceRefused(`"${pathLabel(path)}" is not a valid proposal reference; write ${CHANGE_PROPOSAL_REFERENCE_PREFIX}<proposal id>`);
    uses.push({ proposalId, kind });
  }
  return ok(uses);
};

const createdCourseGrantRefusal = (operation: RegisteredChangeProposalOperation, input: unknown): Result<void, AppError> => {
  if (!REFERENCE_POSITIONS[operation].includes(ACCESS_ITEM_COURSES) || !isRecord(input) || !Array.isArray(input['accessItems'])) return ok(undefined);
  for (const [index, item] of input['accessItems'].entries()) {
    if (!isRecord(item) || typeof item['courseId'] !== 'string' || !isChangeProposalReference(item['courseId'])) continue;
    const excluded = item['excludedModuleIds'];
    if (item['level'] !== 'course' || (Array.isArray(excluded) && excluded.length > 0)) {
      return referenceRefused(`"accessItems.${String(index)}" names a course an earlier item of this group creates, so it may only grant the whole course, without modules, lessons or excluded modules`);
    }
  }
  return ok(undefined);
};

const valueAt = (value: unknown, path: InputPath): unknown => path.reduce<unknown>((entry, key) => {
  if (typeof key === 'number') return Array.isArray(entry) ? entry[key] : undefined;
  return isRecord(entry) ? entry[key] : undefined;
}, value);

const requiredReferencesMissing = (operation: RegisteredChangeProposalOperation, input: unknown): Result<void, AppError> => {
  for (const position of REQUIRED_REFERENCE_POSITIONS[operation] ?? []) {
    for (const path of concretePaths(input, position.path)) {
      const value = valueAt(input, path);
      if (typeof value !== 'string' || !isChangeProposalReference(value)) {
        return referenceRefused(`"${pathLabel(path)}" ${REQUIRED_REFERENCE_MESSAGES[position.kind] ?? `must hold a proposal reference to a ${position.kind}`}`);
      }
    }
  }
  return ok(undefined);
};

export const checkChangeProposalReferences = (
  operation: RegisteredChangeProposalOperation,
  input: unknown,
  earlierItems: readonly Pick<ChangeProposal, 'id' | 'operation'>[],
): Result<void, AppError> => {
  const uses = referenceUses(operation, input);
  if (!uses.ok) return uses;
  const required = requiredReferencesMissing(operation, input);
  if (!required.ok) return required;
  const grants = createdCourseGrantRefusal(operation, input);
  if (!grants.ok) return grants;
  for (const use of uses.value) {
    const earlier = earlierItems.find((item) => item.id === use.proposalId);
    if (earlier === undefined) {
      return referenceRefused(`${changeProposalReference(use.proposalId)} names no earlier proposal of this group`);
    }
    const created = changeProposalCreatedKind(earlier.operation);
    if (created !== use.kind) {
      return referenceRefused(`${changeProposalReference(use.proposalId)} does not create a ${use.kind}, so it cannot stand where a ${use.kind} id is expected`);
    }
  }
  return ok(undefined);
};

export const checkUngroupedChangeProposalReferences = (input: unknown): Result<void, AppError> => {
  const found: Array<{ path: InputPath; value: string }> = [];
  stringsStartingWith(CHANGE_PROPOSAL_REFERENCE_PREFIX, input, [], found);
  const [first] = found;
  return first === undefined
    ? ok(undefined)
    : referenceRefused(`"${pathLabel(first.path)}" starts with ${CHANGE_PROPOSAL_REFERENCE_PREFIX}: a proposal reference stands only in an item of a group, and no value of a proposal outside a group may start like one`);
};

type JsonValue = ChangeProposalInput[string];

const mapAtPattern = (value: JsonValue, pattern: readonly string[], replace: (text: string) => string): JsonValue => {
  const [head, ...rest] = pattern;
  if (head === undefined) return typeof value === 'string' ? replace(value) : value;
  if (head === '*') {
    if (!Array.isArray(value)) return value;
    let changed = false;
    const mapped = value.map((entry) => {
      const next = mapAtPattern(entry, rest, replace);
      if (next !== entry) changed = true;
      return next;
    });
    return changed ? mapped : value;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, head)) return value;
  const entry = value[head];
  if (entry === undefined) return value;
  const next = mapAtPattern(entry, rest, replace);
  return next === entry ? value : { ...value, [head]: next };
};

// Only the typed positions map: authored text that happens to equal a created id must stay as written, or the stored
// effect and its comparison at approval would hold a reference the proposal never wrote.
export const mapChangeProposalReferencePaths = (
  value: ChangeProposalInput,
  positions: readonly ChangeProposalReferencePath[],
  replace: (text: string, kind: ChangeProposalReferenceKind) => string,
): ChangeProposalInput => {
  let mapped = value;
  for (const position of positions) {
    const [head, ...rest] = position.path;
    if (head === undefined || head === '*') continue;
    const entry = mapped[head];
    if (entry === undefined) continue;
    const next = mapAtPattern(entry, rest, (text) => replace(text, position.kind));
    if (next !== entry) mapped = { ...mapped, [head]: next };
  }
  return mapped;
};

export const resolveChangeProposalReferences = (
  operation: RegisteredChangeProposalOperation,
  input: ChangeProposalInput,
  createdIdOf: (proposalId: string) => string | null,
): ChangeProposalInput | null => {
  let unresolved = false;
  const resolved = mapChangeProposalReferencePaths(input, REFERENCE_POSITIONS[operation], (value) => {
    const proposalId = referencedProposalId(value);
    if (proposalId === null) return value;
    const created = createdIdOf(proposalId);
    if (created === null) unresolved = true;
    return created ?? value;
  });
  return unresolved ? null : resolved;
};

const groupProposerSchema = z.object({
  keyId: z.string(),
  keyName: z.string().nullable(),
  issuerUserId: z.string().nullable(),
  issuerEmail: z.string().nullable(),
  issuerIsVerifiedOwner: z.boolean(),
  issuerIsFormerTeamMember: z.boolean(),
  keyState: changeProposalKeyStateSchema,
}).strict();

export type ChangeProposalGroupProposer = Omit<z.output<typeof groupProposerSchema>, 'keyId'>;

export const changeProposalGroupOwnerViewSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: changeProposalGroupStatusSchema,
  proposedBy: groupProposerSchema,
  createdAt: z.string(),
  expiresAt: z.string(),
  items: z.array(changeProposalOwnerDetailSchema),
}).strict();

export type ChangeProposalGroupOwnerView = z.output<typeof changeProposalGroupOwnerViewSchema>;

export const changeProposalGroupKeyReceiptSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: changeProposalGroupStatusSchema,
  createdAt: z.string(),
  expiresAt: z.string(),
  items: z.array(changeProposalKeyReceiptSchema),
}).strict();

export type ChangeProposalGroupKeyReceipt = z.output<typeof changeProposalGroupKeyReceiptSchema>;

export const toChangeProposalGroupKeyReceipt = (
  group: ChangeProposalGroup,
  items: readonly ChangeProposal[],
  receipts: readonly ChangeProposalKeyReceipt[],
  now: string,
): ChangeProposalGroupKeyReceipt => ({
  id: group.id,
  title: group.title,
  status: changeProposalGroupStatus(group, items, now),
  createdAt: group.createdAt,
  expiresAt: changeProposalGroupExpiresAt(group, items),
  items: [...receipts],
});

export const toChangeProposalGroupOwnerView = (
  group: ChangeProposalGroup,
  items: readonly ChangeProposal[],
  proposer: ChangeProposalGroupProposer,
  details: readonly ChangeProposalOwnerDetail[],
  now: string,
): ChangeProposalGroupOwnerView => ({
  id: group.id,
  title: group.title,
  status: changeProposalGroupStatus(group, items, now),
  proposedBy: { keyId: group.proposedByKeyId, ...proposer },
  createdAt: group.createdAt,
  expiresAt: changeProposalGroupExpiresAt(group, items),
  items: [...details],
});
