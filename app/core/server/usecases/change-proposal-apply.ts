import {
  appError,
  changeProposalApplicable,
  changeProposalCreatedKind,
  changeProposalExpired,
  changeProposalLessonContentTarget,
  changeProposalLessonDurationTarget,
  changeProposalLessonPreviewTarget,
  changeProposalNeedsGroup,
  changeProposalNotApplicableNote,
  changeProposalReference,
  changeProposalRenameTarget,
  changeProposalStoredDescriptionFits,
  changeProposalStoredRenameFits,
  changeProposalsBusy,
  checkChangeProposalReferences,
  checkUngroupedChangeProposalReferences,
  describesTheRequest,
  err,
  isChangeProposalReference,
  isCouponProposalOperation,
  mapChangeProposalReferencePaths,
  ok,
  registeredChangeProposalOperation,
  resolveChangeProposalReferences,
  validation,
  type AppError,
  type ChangeProposal,
  type ChangeProposalEffect,
  type ChangeProposalInput,
  type ChangeProposalReferenceKind,
  type ChangeProposalReferencePath,
  type RegisteredChangeProposalOperation,
  type Result,
} from '#core/domain/index.js';

import { sameTarget, type ApprovalOutcome } from '../change-proposal-access.js';
import type { Ctx } from '../context.js';
import type { ChangeProposalTransactionScope, LessonPlacementIds } from '../ports.js';
import {
  CHANGE_PROPOSAL_OPERATIONS,
  CHANGE_PROPOSAL_RUN_STALE,
  changeProposalChangedEntries,
  changeProposalTouchedFieldsMoved,
  sameChangeProposalEffect,
  type ChangeProposalProposer,
  type ChangeProposalRunDeps,
  type PreparedChangeProposalOperation,
} from './change-proposal-operations.js';

export const changeProposalGroupReferences = () => {
  const createdBy = new Map<string, string>();
  const referenceOf = new Map<string, { reference: string; kind: ChangeProposalReferenceKind }>();
  return {
    idOf: (proposalId: string): string | null => createdBy.get(proposalId) ?? null,
    record: (proposalId: string, resourceId: string, kind: ChangeProposalReferenceKind): void => {
      createdBy.set(proposalId, resourceId);
      referenceOf.set(resourceId, { reference: changeProposalReference(proposalId), kind });
    },
    referenceForm: (snapshot: ChangeProposalInput, paths: readonly ChangeProposalReferencePath[]): ChangeProposalInput =>
      mapChangeProposalReferencePaths(snapshot, paths, (text, kind) => {
        const created = referenceOf.get(text);
        return created?.kind === kind ? created.reference : text;
      }),
  };
};

type ChangeProposalGroupReferences = ReturnType<typeof changeProposalGroupReferences>;

interface GroupItemContext {
  proposalId: string;
  operation: RegisteredChangeProposalOperation;
  references: ChangeProposalGroupReferences;
  held: LessonPlacementIds;
}

const storedForm = (
  operation: PreparedChangeProposalOperation,
  group: GroupItemContext | null,
  snapshot: ChangeProposalInput,
): ChangeProposalInput => operation.canonical(group === null ? snapshot : group.references.referenceForm(snapshot, operation.snapshotReferences));

const recordCreated = (group: GroupItemContext | null, resourceId: string | null): void => {
  const kind = group === null ? null : changeProposalCreatedKind(group.operation);
  if (group === null || resourceId === null || kind === null) return;
  group.references.record(group.proposalId, resourceId, kind);
};

const NOTHING_HELD: LessonPlacementIds = { courseIds: [], moduleIds: [] };

const SETTINGS_ROW = { kind: 'settings', id: null } as const;

const writesSettingsRow = ({ target, mayBumpContentVersion }: PreparedChangeProposalOperation): boolean =>
  target.kind === 'settings' || mayBumpContentVersion;

const targetsProductOrPrice = ({ target }: PreparedChangeProposalOperation): boolean => target.kind === 'product' || target.kind === 'price';

// A course the group's ordered pass did not find can exist again when its item runs, so in a group this course lock
// can come after a lesson; only a lock timeout or deadlock there answers busy, a wait that ends in time applies.
const lockTarget = async (
  operation: PreparedChangeProposalOperation,
  tenantId: string,
  scope: ChangeProposalTransactionScope,
  groupHeld: LessonPlacementIds | null,
): Promise<{ found: boolean; held: LessonPlacementIds }> => {
  const { targets } = scope.repositories;
  if (operation.lockedCourseIds.length > 0) await targets.lockCourses(tenantId, operation.lockedCourseIds);
  const lessonId = operation.target.id;
  const held = operation.placementHeld === null || lessonId === null
    ? NOTHING_HELD
    : groupHeld ?? await targets.lockLessonPlacement(tenantId, await scope.repositories.structure.lessonPlacement(tenantId, lessonId));
  if (groupHeld === null && targetsProductOrPrice(operation) && writesSettingsRow(operation)) await targets.lock(tenantId, SETTINGS_ROW);
  return { found: await targets.lock(tenantId, operation.target, operation.lockPurpose), held };
};

const placementHeld = (operation: PreparedChangeProposalOperation, before: ChangeProposalInput, held: LessonPlacementIds): boolean =>
  operation.placementHeld === null || operation.placementHeld(before, held);

type LockedGroupItem = Pick<ChangeProposal, 'operation' | 'input' | 'target'>;

const preparedGroupItem = (item: LockedGroupItem): PreparedChangeProposalOperation | null => {
  const known = registeredChangeProposalOperation(item.operation);
  if (known === null || !changeProposalApplicable(item)) return null;
  const prepared = CHANGE_PROPOSAL_OPERATIONS[known].prepare(item.input);
  return prepared.ok ? prepared.value : null;
};

const liveIdsInOrder = (ids: ReadonlyArray<string | null>): string[] =>
  [...new Set(ids.flatMap((id) => id === null || isChangeProposalReference(id) ? [] : [id]))].sort();

// A payment may hold the workspace's settings row before it waits for a stock row or the sales-link lock, so the
// settings row comes first. A sales-link save takes the sales-link lock before the products it names, and the importer
// takes products in id order, so both follow in that order.
const lockGroupProducts = async (
  tenantId: string,
  operations: readonly PreparedChangeProposalOperation[],
  scope: ChangeProposalTransactionScope,
): Promise<void> => {
  const { targets } = scope.repositories;
  const targetIds = (kind: 'product' | 'price', among = operations) =>
    liveIdsInOrder(among.flatMap(({ target }) => target.kind === kind ? [target.id] : []));
  const products = {
    salesLinks: operations.some(({ target }) => target.kind === 'sales-link'),
    changedProductIds: targetIds('product'),
    exclusiveProductIds: targetIds('product', operations.filter(({ lockPurpose }) => lockPurpose !== 'change')),
    linkedProductIds: liveIdsInOrder(operations.flatMap(({ namedProductIds }) => namedProductIds)),
    priceIds: targetIds('price'),
  };
  if (operations.some(writesSettingsRow)) await targets.lock(tenantId, SETTINGS_ROW);
  const namesProducts = [products.changedProductIds, products.linkedProductIds, products.priceIds].some((ids) => ids.length > 0);
  if (products.salesLinks || namesProducts) await targets.lockGroupProducts(tenantId, products);
};

const lockedLessonOrModule = (item: LockedGroupItem): { kind: 'lesson' | 'module'; id: string } | null => {
  if (!changeProposalApplicable(item)) return null;
  const lesson = changeProposalLessonContentTarget(item) ?? changeProposalLessonDurationTarget(item) ?? changeProposalLessonPreviewTarget(item);
  return lesson === null ? changeProposalRenameTarget(item) : { kind: 'lesson', id: lesson };
};

const previewLessonOf = (item: LockedGroupItem): string | null => {
  const lessonId = changeProposalApplicable(item) ? changeProposalLessonPreviewTarget(item) : null;
  return lessonId === null || isChangeProposalReference(lessonId) ? null : lessonId;
};

const lockedRenameTarget = (item: LockedGroupItem, kind: 'lesson' | 'module'): string | null => {
  const target = lockedLessonOrModule(item);
  return target === null || target.kind !== kind || isChangeProposalReference(target.id) ? null : target.id;
};

const renameTargetsOf = (items: readonly LockedGroupItem[], kind: 'lesson' | 'module'): string[] =>
  [...new Set(items.flatMap((item) => lockedRenameTarget(item, kind) ?? []))].sort();

// The live write of a product's access items locks its courses before the product row; taking the courses of every
// item before any item locks a product keeps that order, so a group never waits on it in a cycle.
// A course the group itself creates exists only inside the transaction, so no other writer can hold it. Renamed
// modules and then the lessons renamed or given new content, duration or preview flag follow, each in id order, so two
// groups that change the same rows take them in one order. The courses and modules that place a lesson whose preview
// flag changes join those sets as they stood when this step read them. `held` names only the rows these ordered passes
// returned, so no placement decision rests on a row they did not lock; an item turning the preview flag on whose
// placement names a row outside `held` is refused as busy instead of locking that row out of order.
export const lockGroupRows = async <T extends LockedGroupItem>(
  tenantId: string,
  items: readonly T[],
  scope: ChangeProposalTransactionScope,
): Promise<{ missing: T | null; held: LessonPlacementIds }> => {
  const { targets } = scope.repositories;
  const previewLessons = [...new Set(items.flatMap((item) => previewLessonOf(item) ?? []))].sort();
  const placements: LessonPlacementIds[] = [];
  for (const lessonId of previewLessons) placements.push(await scope.repositories.structure.lessonPlacement(tenantId, lessonId));
  const placingCourses = [...new Set(placements.flatMap((placement) => placement.courseIds))].sort();
  const operations = items.flatMap((item) => preparedGroupItem(item) ?? []);
  const courseIds = [...new Set([...liveIdsInOrder(operations.flatMap(({ lockedCourseIds }) => lockedCourseIds)), ...placingCourses])].sort();
  const lockedCourses = new Set(courseIds.length === 0 ? [] : await targets.lockCourses(tenantId, courseIds));
  const heldCourses = placingCourses.filter((id) => lockedCourses.has(id));
  const renamedModules = new Set(renameTargetsOf(items, 'module'));
  const placingModules = new Set(placements.flatMap((placement) => placement.moduleIds));
  const heldModules: string[] = [];
  const held = (): LessonPlacementIds => ({ courseIds: heldCourses, moduleIds: heldModules });
  for (const id of [...new Set([...renamedModules, ...placingModules])].sort()) {
    const found = await targets.lock(tenantId, { kind: 'module', id });
    if (found && placingModules.has(id)) heldModules.push(id);
    if (!found && renamedModules.has(id)) return { missing: items.find((item) => lockedRenameTarget(item, 'module') === id) ?? null, held: held() };
  }
  for (const id of renameTargetsOf(items, 'lesson')) {
    if (!(await targets.lock(tenantId, { kind: 'lesson', id }))) return { missing: items.find((item) => lockedRenameTarget(item, 'lesson') === id) ?? null, held: held() };
  }
  await lockGroupProducts(tenantId, operations, scope);
  return { missing: null, held: held() };
};

export const previewChangeProposal = async (
  operation: PreparedChangeProposalOperation,
  tenantId: string,
  ctx: Ctx,
  scope: ChangeProposalTransactionScope,
  deps: ChangeProposalRunDeps,
  group: GroupItemContext | null,
  proposer: ChangeProposalProposer,
  authorizeLocked: (() => Promise<Result<null, AppError>>) | null = null,
): Promise<Result<ChangeProposalEffect, AppError>> => {
  const locked = await lockTarget(operation, tenantId, scope, group?.held ?? null);
  if (!locked.found && operation.missingTarget !== null) return err(operation.missingTarget);
  const authorized = await authorizeLocked?.();
  if (authorized !== undefined && !authorized.ok) return authorized;
  const snapshot = await operation.snapshot(scope.repositories, tenantId, operation.target.id);
  if (!placementHeld(operation, snapshot, locked.held)) return err(changeProposalsBusy());
  const before = storedForm(operation, group, snapshot);
  if (operation.exceedsBounds(before)) return err({ ...operation.tooLarge.error });
  if (operation.previewPrivateChange !== null) return operation.previewPrivateChange(before);
  const refused = operation.snapshotRefusal(before);
  if (refused !== null) return err(refused);
  const ran = await operation.run(ctx, scope, deps, proposer);
  if (!ran.ok) return ran;
  recordCreated(group, ran.value);
  const after = storedForm(operation, group, await operation.snapshotAfter(scope.repositories, tenantId, ran.value ?? operation.target.id));
  const effect = operation.effect(before, after);
  if (operation.refusesEmptyEffect && changeProposalChangedEntries(effect).length === 0) {
    return err(validation(`${operation.invalidInputMessage}: it would change nothing the owner can see`));
  }
  return ok(effect);
};

interface GroupContext {
  keyId: string;
  earlier: readonly ChangeProposal[];
  references: ChangeProposalGroupReferences;
  held: LessonPlacementIds;
}

const referencesFit = (input: ChangeProposalInput, known: RegisteredChangeProposalOperation, group: GroupContext | null): boolean =>
  group === null
    ? !changeProposalNeedsGroup(known) && checkUngroupedChangeProposalReferences(input).ok
    : checkChangeProposalReferences(known, input, group.earlier).ok;

const runnableOperation = (
  proposal: ChangeProposal,
  known: RegisteredChangeProposalOperation,
  group: GroupContext | null,
): PreparedChangeProposalOperation | null => {
  if (group !== null && isCouponProposalOperation(known)) return null;
  if ((group !== null && proposal.proposedByKeyId !== group.keyId) || !referencesFit(proposal.input, known, group)) return null;
  const stored = CHANGE_PROPOSAL_OPERATIONS[known].prepare(proposal.input);
  if (!stored.ok || !sameTarget(stored.value.target, proposal.target) || !referencesFit(stored.value.input, known, group)) return null;
  if (group === null) return stored.value;
  const resolved = resolveChangeProposalReferences(known, stored.value.input, group.references.idOf);
  if (resolved === null) return null;
  const prepared = CHANGE_PROPOSAL_OPERATIONS[known].prepare(resolved);
  return prepared.ok ? prepared.value : null;
};

export const applyLockedProposal = async (
  proposal: ChangeProposal,
  ctx: Ctx,
  scope: ChangeProposalTransactionScope,
  deps: ChangeProposalRunDeps,
  group: GroupContext | null = null,
  stage: ChangeProposalProposer['stage'] = 'approval',
): Promise<ApprovalOutcome> => {
  const afterProposalLock = deps.clock.nowIso();
  if (changeProposalExpired(proposal, afterProposalLock)) return { status: 'expired', at: afterProposalLock };
  const notApplicable = changeProposalNotApplicableNote(proposal);
  const known = registeredChangeProposalOperation(proposal.operation);
  if (notApplicable !== null || known === null) return { status: 'stale', note: notApplicable, at: afterProposalLock };
  const operation = runnableOperation(proposal, known, group);
  if (operation === null || !changeProposalStoredRenameFits(proposal) || !changeProposalStoredDescriptionFits(proposal)) {
    return { status: 'stale', note: null, at: afterProposalLock };
  }
  if (operation.previewPrivateChange !== null && Object.keys(proposal.effect).length === 0) {
    return { status: 'stale', note: null, at: afterProposalLock };
  }
  const itemContext = group === null ? null : { proposalId: proposal.id, operation: known, references: group.references, held: group.held };
  const { tenantId } = proposal;
  const locked = await lockTarget(operation, tenantId, scope, group?.held ?? null);
  const snapshot = locked.found || operation.missingTarget === null ? await operation.snapshot(scope.repositories, tenantId, operation.target.id) : null;
  const at = deps.clock.nowIso();
  if (changeProposalExpired(proposal, at)) return { status: 'expired', at };
  if (snapshot === null) return { status: 'stale', note: null, at };
  if (!placementHeld(operation, snapshot, locked.held)) return { status: 'aborted', error: changeProposalsBusy() };
  const before = storedForm(operation, itemContext, snapshot);
  if (operation.exceedsBounds(before)) return { status: 'stale', note: operation.tooLarge.note, at };
  if (changeProposalTouchedFieldsMoved(proposal.effect, before, operation.comparable) || operation.snapshotRefusal(before) !== null) {
    return { status: 'stale', note: null, at };
  }
  const effectChanged = appError('conflict', 'The live state changed since this change was proposed');
  const applied = await scope.savepoint(async (nested) => {
    const ran = await operation.run(ctx, nested, deps, { keyId: proposal.proposedByKeyId, stage, proposalId: proposal.id });
    if (!ran.ok) return ran;
    recordCreated(itemContext, ran.value);
    const after = storedForm(operation, itemContext, await operation.snapshotAfter(nested.repositories, tenantId, ran.value ?? operation.target.id));
    return sameChangeProposalEffect(operation.effect(before, after), proposal.effect, operation.comparable) ? ran : err(effectChanged);
  });
  if (applied.ok) return { status: 'applied', appliedResourceId: applied.value, at };
  if (applied.error === effectChanged || applied.error === CHANGE_PROPOSAL_RUN_STALE) return { status: 'stale', note: null, at };
  return describesTheRequest(applied.error) ? { status: 'failed', error: applied.error, at } : { status: 'aborted', error: applied.error };
};
