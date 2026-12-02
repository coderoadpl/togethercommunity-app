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
  changeProposalStoredRenameFits,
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
import type { ChangeProposalTransactionScope } from '../ports.js';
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

const lockTarget = async (operation: PreparedChangeProposalOperation, tenantId: string, scope: ChangeProposalTransactionScope): Promise<boolean> => {
  if (operation.lockedCourseIds.length > 0) await scope.repositories.targets.lockCourses(tenantId, operation.lockedCourseIds);
  return scope.repositories.targets.lock(tenantId, operation.target, operation.lockPurpose);
};

const coursesLockedBy = (item: Pick<ChangeProposal, 'operation' | 'input' | 'target'>): readonly string[] => {
  const known = registeredChangeProposalOperation(item.operation);
  if (known === null || !changeProposalApplicable(item)) return [];
  const prepared = CHANGE_PROPOSAL_OPERATIONS[known].prepare(item.input);
  return prepared.ok ? prepared.value.lockedCourseIds.filter((id) => !isChangeProposalReference(id)) : [];
};

type LockedGroupItem = Pick<ChangeProposal, 'operation' | 'input' | 'target'>;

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
// flag changes join those sets, so its own lock later finds them held instead of taking them out of order.
export const lockGroupRows = async <T extends LockedGroupItem>(
  tenantId: string,
  items: readonly T[],
  scope: ChangeProposalTransactionScope,
): Promise<T | null> => {
  const previewLessons = [...new Set(items.flatMap((item) => previewLessonOf(item) ?? []))].sort();
  const placements: Array<{ courseIds: string[]; moduleIds: string[] }> = [];
  for (const lessonId of previewLessons) placements.push(await scope.repositories.structure.lessonPlacement(tenantId, lessonId));
  const courseIds = [...new Set([...items.flatMap(coursesLockedBy), ...placements.flatMap((placement) => placement.courseIds)])].sort();
  if (courseIds.length > 0) await scope.repositories.targets.lockCourses(tenantId, courseIds);
  const renamedModules = new Set(renameTargetsOf(items, 'module'));
  const placingModules = [...new Set(placements.flatMap((placement) => placement.moduleIds))].filter((id) => !renamedModules.has(id));
  for (const id of [...renamedModules, ...placingModules].sort()) {
    const found = await scope.repositories.targets.lock(tenantId, { kind: 'module', id });
    if (!found && renamedModules.has(id)) return items.find((item) => lockedRenameTarget(item, 'module') === id) ?? null;
  }
  for (const id of renameTargetsOf(items, 'lesson')) {
    if (!(await scope.repositories.targets.lock(tenantId, { kind: 'lesson', id }))) return items.find((item) => lockedRenameTarget(item, 'lesson') === id) ?? null;
  }
  return null;
};

export const previewChangeProposal = async (
  operation: PreparedChangeProposalOperation,
  tenantId: string,
  ctx: Ctx,
  scope: ChangeProposalTransactionScope,
  deps: ChangeProposalRunDeps,
  group: GroupItemContext | null,
  proposer: ChangeProposalProposer,
): Promise<Result<ChangeProposalEffect, AppError>> => {
  const locked = await lockTarget(operation, tenantId, scope);
  if (!locked && operation.missingTarget !== null) return err(operation.missingTarget);
  const before = storedForm(operation, group, await operation.snapshot(scope.repositories, tenantId, operation.target.id));
  if (operation.exceedsBounds(before)) return err({ ...operation.tooLarge.error });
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
  if (operation === null || !changeProposalStoredRenameFits(proposal)) return { status: 'stale', note: null, at: afterProposalLock };
  const itemContext = group === null ? null : { proposalId: proposal.id, operation: known, references: group.references };
  const { tenantId } = proposal;
  const locked = await lockTarget(operation, tenantId, scope);
  const snapshot = locked || operation.missingTarget === null ? await operation.snapshot(scope.repositories, tenantId, operation.target.id) : null;
  const at = deps.clock.nowIso();
  if (changeProposalExpired(proposal, at)) return { status: 'expired', at };
  if (snapshot === null) return { status: 'stale', note: null, at };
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
