// The copies of release code in this file are frozen at build cae873d9, the release with coupon creation and without the coupon archive,
// so these cases show what a rollback to that release does with the archive proposals this branch stores; they must never follow the live code.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  accessItemIds,
  appError,
  buildCouponCreation,
  changeProposalAccessChange,
  changeProposalKeyState,
  changeProposalRenamesCourseStructure,
  changeProposalStagedFileId,
  changeProposalStoredRenameFits,
  couponCreateFieldsOf,
  couponCreateProposalInputSchema,
  couponReviewScopeProductIds,
  courseReachFacts,
  describesTheRequest,
  err,
  isChangeProposalReference,
  ok,
  type ChangeProposalAccessLabels,
  type ChangeProposalInput,
  type ChangeProposalOwnerFacts,
  type ChangeProposalOwnerView,
  type ChangeProposalProposedFile,
  type ChangeProposalTargetCourse,
  type ChangeProposalTargetPrice,
  type Identity,
  type ShopManagementKey,
} from '#core/domain/index.js';
import { keyNamed, type ApprovalOutcome } from '#core/server/change-proposal-access.js';
import {
  changeProposalTouchedFieldsMoved,
  sameChangeProposalEffect,
  shopManagementKeyCapabilities,
  submitChangeProposal,
  type ChangeProposalGroupRepository,
  type ChangeProposalPeopleReader,
  type ChangeProposalProposer,
  type ChangeProposalRunDeps,
  type ChangeProposalTargetLabelReader,
  type ChangeProposalTargetLabelRequest,
  type ChangeProposalTransactionScope,
  type Ctx,
  type KeyDownloadFileRepository,
  type PreparedChangeProposalOperation,
  type ShopManagementKeyRepository,
} from '#core/server/index.js';
import {
  changeProposalOwnerViewFakes,
  createChangeProposalStoreFake,
  createChangeProposalTransactionFake,
  createQuarantinedImagesFake,
  createUnreadNotificationsFake,
  emptyCatalogState,
  fakeContentHash,
} from '#core/server/testing/change-proposal-fakes.js';
import { noProposedFiles } from '#core/server/testing/key-download-fakes.js';
import type { changeProposalGroupReferences } from '#core/server/usecases/change-proposal-apply.js';

const changeProposalTargetKindSchema = z.enum(['product', 'price', 'sales-link', 'settings', 'course', 'lesson', 'module', 'coupon']);

type ChangeProposalTargetKind = z.output<typeof changeProposalTargetKindSchema>;

const knownChangeProposalTargetKind = (kind: string): ChangeProposalTargetKind | null => {
  const known = changeProposalTargetKindSchema.safeParse(kind);
  return known.success ? known.data : null;
};

type ChangeProposalFamily = 'catalog' | 'settings' | 'integrations' | 'courses' | 'coupons';

interface ChangeProposalOperationDefinition {
  operation: string;
  family: ChangeProposalFamily;
  targetKind: ChangeProposalTargetKind;
}

const CHANGE_PROPOSAL_OPERATION_DEFINITIONS = [
  { operation: 'product.create', family: 'catalog', targetKind: 'product' },
  { operation: 'product.update', family: 'catalog', targetKind: 'product' },
  { operation: 'product.publish', family: 'catalog', targetKind: 'product' },
  { operation: 'product.unpublish', family: 'catalog', targetKind: 'product' },
  { operation: 'product.delete-draft', family: 'catalog', targetKind: 'product' },
  { operation: 'price.create', family: 'catalog', targetKind: 'product' },
  { operation: 'price.deactivate', family: 'catalog', targetKind: 'price' },
  { operation: 'stock.enable', family: 'catalog', targetKind: 'product' },
  { operation: 'stock.adjust', family: 'catalog', targetKind: 'product' },
  { operation: 'stock.set-threshold', family: 'catalog', targetKind: 'product' },
  { operation: 'sales-link.create', family: 'catalog', targetKind: 'sales-link' },
  { operation: 'sales-link.update', family: 'catalog', targetKind: 'sales-link' },
  { operation: 'sales-link.delete', family: 'catalog', targetKind: 'sales-link' },
  { operation: 'settings.update', family: 'settings', targetKind: 'settings' },
  { operation: 'product.set-access', family: 'catalog', targetKind: 'product' },
  { operation: 'shipx.set-sender', family: 'integrations', targetKind: 'settings' },
  { operation: 'course.create', family: 'courses', targetKind: 'course' },
  { operation: 'course.update', family: 'courses', targetKind: 'course' },
  { operation: 'course.archive', family: 'courses', targetKind: 'course' },
  { operation: 'course.restore', family: 'courses', targetKind: 'course' },
  { operation: 'lesson.create', family: 'courses', targetKind: 'lesson' },
  { operation: 'lesson.update', family: 'courses', targetKind: 'lesson' },
  { operation: 'module.update', family: 'courses', targetKind: 'module' },
  { operation: 'coupon.create', family: 'coupons', targetKind: 'coupon' },
] as const satisfies readonly ChangeProposalOperationDefinition[];

const CHANGE_PROPOSAL_FILE_OPERATION_DEFINITIONS = [
  { operation: 'download.add', family: 'catalog', targetKind: 'product' },
  { operation: 'download.replace', family: 'catalog', targetKind: 'product' },
  { operation: 'download.remove', family: 'catalog', targetKind: 'product' },
] as const satisfies readonly ChangeProposalOperationDefinition[];

const CHANGE_PROPOSAL_GROUPED_OPERATION_DEFINITIONS = [
  { operation: 'module.create', family: 'courses', targetKind: 'module' },
] as const satisfies readonly ChangeProposalOperationDefinition[];

const REGISTERED_OPERATION_DEFINITIONS: readonly ChangeProposalOperationDefinition[] = [
  ...CHANGE_PROPOSAL_OPERATION_DEFINITIONS,
  ...CHANGE_PROPOSAL_FILE_OPERATION_DEFINITIONS,
  ...CHANGE_PROPOSAL_GROUPED_OPERATION_DEFINITIONS,
];

type ChangeProposalOperationName = (typeof CHANGE_PROPOSAL_OPERATION_DEFINITIONS)[number]['operation'];

type ChangeProposalFileOperationName = (typeof CHANGE_PROPOSAL_FILE_OPERATION_DEFINITIONS)[number]['operation'];

type ChangeProposalGroupedOperationName = (typeof CHANGE_PROPOSAL_GROUPED_OPERATION_DEFINITIONS)[number]['operation'];

const nonEmpty = <T extends string>(values: readonly T[]): [T, ...T[]] => {
  const [first, ...rest] = values;
  if (first === undefined) throw new Error('A change proposal enumeration needs at least one value');
  return [first, ...rest];
};

const changeProposalOperationSchema = z.enum(
  nonEmpty<ChangeProposalOperationName>(CHANGE_PROPOSAL_OPERATION_DEFINITIONS.map((definition) => definition.operation)),
);

const changeProposalFileOperationSchema = z.enum(
  nonEmpty<ChangeProposalFileOperationName>(CHANGE_PROPOSAL_FILE_OPERATION_DEFINITIONS.map((definition) => definition.operation)),
);

const changeProposalGroupedOperationSchema = z.enum(
  nonEmpty<ChangeProposalGroupedOperationName>(CHANGE_PROPOSAL_GROUPED_OPERATION_DEFINITIONS.map((definition) => definition.operation)),
);

const registeredChangeProposalOperationSchema = z.enum([
  ...changeProposalOperationSchema.options,
  ...changeProposalFileOperationSchema.options,
  ...changeProposalGroupedOperationSchema.options,
]);

type RegisteredChangeProposalOperation = z.output<typeof registeredChangeProposalOperationSchema>;

const registeredChangeProposalOperation = (operation: string): RegisteredChangeProposalOperation | null => {
  const known = registeredChangeProposalOperationSchema.safeParse(operation);
  return known.success ? known.data : null;
};

const unknownChangeProposalOperationNote = (operation: string): string =>
  `This release does not know the operation "${operation}", so the proposal cannot be applied; nothing was changed`;

const operationDefinition = (operation: RegisteredChangeProposalOperation): ChangeProposalOperationDefinition => {
  const found = REGISTERED_OPERATION_DEFINITIONS.find((definition) => definition.operation === operation);
  if (found === undefined) throw new Error(`Unknown change proposal operation "${operation}"`);
  return found;
};

const changeProposalTargetKind = (operation: RegisteredChangeProposalOperation): ChangeProposalTargetKind =>
  operationDefinition(operation).targetKind;

const NOTE_TARGET_KIND_MAX_CODE_POINTS = 64;

const noteTargetKind = (kind: string): string => {
  const codePoints = Array.from(kind);
  return codePoints.length <= NOTE_TARGET_KIND_MAX_CODE_POINTS ? kind : `${codePoints.slice(0, NOTE_TARGET_KIND_MAX_CODE_POINTS).join('')}...`;
};

const foreignTargetKindNote = (operation: string, expected: ChangeProposalTargetKind, stored: string): string =>
  `This release applies the operation "${operation}" only to a ${expected} target, not to a "${noteTargetKind(stored)}" target, so the proposal cannot be applied; nothing was changed`;

const changeProposalNotApplicableNote = (proposal: { operation: string; target: { kind: string } }): string | null => {
  const known = registeredChangeProposalOperation(proposal.operation);
  if (known === null) return unknownChangeProposalOperationNote(proposal.operation);
  const expected = changeProposalTargetKind(known);
  return proposal.target.kind === expected ? null : foreignTargetKindNote(proposal.operation, expected, proposal.target.kind);
};

const CHANGE_PROPOSAL_STORED_OPERATION_MAX_LENGTH = 64;

const changeProposalStoredOperationSchema = z.string()
  .max(CHANGE_PROPOSAL_STORED_OPERATION_MAX_LENGTH)
  .regex(/^[a-z]+(-[a-z]+)*[.][a-z]+(-[a-z]+)*$/);

const changeProposalStatusSchema = z.enum(['pending', 'applied', 'rejected', 'stale', 'withdrawn', 'failed']);

type ChangeProposalStatus = z.output<typeof changeProposalStatusSchema>;

type ChangeProposalTerminalStatus = Exclude<ChangeProposalStatus, 'pending'>;

const changeProposalDisplayStatusSchema = z.enum([...changeProposalStatusSchema.options, 'expired']);

type ChangeProposalDisplayStatus = z.output<typeof changeProposalDisplayStatusSchema>;

const CHANGE_PROPOSAL_LIMITS = {
  pendingPerKey: 200,
  pendingCouponsPerKey: 50,
  pendingPerWorkspace: 1_000,
  createdPerKeyPerWindow: 500,
  creationWindowMs: 24 * 60 * 60 * 1000,
  effectMaxBytes: 1_280 * 1024,
  decisionNoteMaxLength: 500,
  groupTitleMaxLength: 500,
  eventNoteMaxLength: 500,
  keyNameMaxLength: 120,
  identifierMaxLength: 200,
  failureCodeMaxLength: 64,
  failureMessageMaxLength: 2_000,
} as const;

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(jsonValueSchema),
  z.record(z.string(), jsonValueSchema),
]));

const changeProposalInputSchema = z.record(z.string(), jsonValueSchema);

const changeProposalFieldChangeSchema = z.object({ before: jsonValueSchema, after: jsonValueSchema }).strict();

const changeProposalDeltaChangeSchema = z.object({ delta: z.number().int() }).strict();

const changeProposalEffectSchema = z.record(
  z.string().min(1),
  z.union([changeProposalFieldChangeSchema, changeProposalDeltaChangeSchema]),
);

const changeProposalTimestampSchema = z.string().datetime({ precision: 3 });

const changeProposalIdentifierSchema = z.string().min(1).max(CHANGE_PROPOSAL_LIMITS.identifierMaxLength);

const changeProposalStoredTargetSchema = z.object({
  kind: z.string().min(1),
  id: changeProposalIdentifierSchema.nullable(),
}).strict();

const changeProposalRowShape = {
  id: changeProposalIdentifierSchema,
  tenantId: z.string().min(1),
  groupId: changeProposalIdentifierSchema.nullable(),
  groupPosition: z.number().int().min(1).nullable(),
  operation: changeProposalStoredOperationSchema,
  input: changeProposalInputSchema,
  effect: changeProposalEffectSchema,
  target: changeProposalStoredTargetSchema,
  status: changeProposalStatusSchema,
  proposedByKeyId: changeProposalIdentifierSchema,
  proposedByKeyName: z.string().min(1).max(CHANGE_PROPOSAL_LIMITS.keyNameMaxLength),
  proposedByIssuerUserId: z.string().min(1),
  createdAt: changeProposalTimestampSchema,
  expiresAt: changeProposalTimestampSchema,
  decidedByUserId: z.string().min(1).nullable(),
  decidedAt: changeProposalTimestampSchema.nullable(),
  decisionNote: z.string().max(CHANGE_PROPOSAL_LIMITS.decisionNoteMaxLength).nullable(),
  appliedResourceId: changeProposalIdentifierSchema.nullable(),
  failureCode: z.string().min(1).max(CHANGE_PROPOSAL_LIMITS.failureCodeMaxLength).nullable(),
  failureMessage: z.string().max(CHANGE_PROPOSAL_LIMITS.failureMessageMaxLength).nullable(),
};

const groupPositionNeedsGroup = (proposal: { groupId: string | null; groupPosition: number | null }, context: z.RefinementCtx): void => {
  if ((proposal.groupId === null) !== (proposal.groupPosition === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['groupPosition'], message: 'A group position needs a group and a group needs a position' });
  }
};

const storedChangeProposalSchema = z.object(changeProposalRowShape).strict().superRefine(groupPositionNeedsGroup);

type ChangeProposal = z.output<typeof storedChangeProposalSchema>;

const changeProposalExpired = (proposal: Pick<ChangeProposal, 'status' | 'expiresAt'>, now: string): boolean =>
  proposal.status === 'pending' && Date.parse(proposal.expiresAt) <= Date.parse(now);

const changeProposalDisplayStatus = (
  proposal: Pick<ChangeProposal, 'status' | 'expiresAt'>,
  now: string,
): ChangeProposalDisplayStatus => changeProposalExpired(proposal, now) ? 'expired' : proposal.status;

interface IdGenerator {
  nextId(): string;
}

interface Clock {
  nowIso(): string;
}

interface ChangeProposalEventDraft {
  id: string;
  actorUserId: string | null;
  apiKeyId: string | null;
  note: string | null;
  at: string;
}

interface ChangeProposalTransition {
  status: ChangeProposalTerminalStatus;
  decidedByUserId: string | null;
  decidedAt: string;
  decisionNote: string | null;
  appliedResourceId: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  event: ChangeProposalEventDraft;
}

type ChangeProposalDecision =
  | { kind: 'move'; at: string; transition: ChangeProposalTransition }
  | { kind: 'record_expiry'; at: string; event: ChangeProposalEventDraft }
  | { kind: 'refuse'; at: string };

const decideSingleProposal = (
  locked: ChangeProposal,
  deps: { ids: IdGenerator; clock: Clock },
  actor: { actorUserId: string | null; apiKeyId: string | null },
  transition: (at: string) => ChangeProposalTransition,
): ChangeProposalDecision => {
  const at = deps.clock.nowIso();
  if (locked.status !== 'pending' || locked.groupId !== null) return { kind: 'refuse', at };
  if (changeProposalExpired(locked, at)) return { kind: 'record_expiry', at, event: { id: deps.ids.nextId(), ...actor, note: null, at } };
  return { kind: 'move', at, transition: transition(at) };
};

const CHANGE_PROPOSAL_RUN_STALE = appError('conflict', 'The change can no longer be made as proposed');

interface GroupContext {
  keyId: string;
  earlier: readonly ChangeProposal[];
  references: ReturnType<typeof changeProposalGroupReferences>;
}

const notReached = (): never => { throw new Error('An unknown operation returns before this helper'); };
const runnableOperation: (...args: readonly unknown[]) => PreparedChangeProposalOperation | null = notReached;
const lockTarget: (...args: readonly unknown[]) => Promise<boolean> = notReached;
const storedForm: (...args: readonly unknown[]) => ChangeProposalInput = notReached;
const recordCreated: (...args: readonly unknown[]) => void = notReached;

const applyLockedProposal = async (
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

interface ChangeProposalOwnerViewDeps {
  shopManagementKeys: Pick<ShopManagementKeyRepository, 'listByTenant'>;
  changeProposalGroups: Pick<ChangeProposalGroupRepository, 'listByIds'>;
  changeProposalTargetLabels: ChangeProposalTargetLabelReader;
  changeProposalPeople: ChangeProposalPeopleReader;
  keyDownloadFiles: Pick<KeyDownloadFileRepository, 'listProposed'>;
}

interface ChangeProposalPersonFacts {
  email: string | null;
  verifiedOwner: boolean;
  formerTeamMember: boolean;
}

type FactsSubject = Pick<
  ChangeProposal,
  'id' | 'operation' | 'input' | 'effect' | 'target' | 'status' | 'appliedResourceId' | 'groupId' | 'proposedByKeyId' | 'proposedByIssuerUserId' | 'decidedByUserId'
>;

const labelRequest = (proposal: FactsSubject): ChangeProposalTargetLabelRequest | null => {
  const { id } = proposal.target;
  const kind = knownChangeProposalTargetKind(proposal.target.kind);
  if (kind === null || kind === 'settings' || kind === 'coupon') return null;
  if (kind === 'lesson' || kind === 'module') {
    return changeProposalRenamesCourseStructure(proposal) && id !== null && !isChangeProposalReference(id) ? { kind, id } : null;
  }
  const applied = proposal.status === 'applied' ? proposal.appliedResourceId : null;
  if (proposal.operation === 'price.create' && applied !== null) return { kind: 'price', id: applied };
  if (id !== null && !isChangeProposalReference(id)) return { kind, id };
  if (proposal.operation === 'price.create' || applied === null || changeProposalStagedFileId(proposal.operation, proposal.input) !== null) return null;
  return { kind, id: applied };
};

type ProposedFileSubject = Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'proposedByKeyId'>;

const readProposedFiles = async (
  tenantId: string,
  proposals: readonly ProposedFileSubject[],
  deps: Pick<ChangeProposalOwnerViewDeps, 'keyDownloadFiles'>,
): Promise<(proposal: ProposedFileSubject) => ChangeProposalProposedFile[]> => {
  const ids = proposals.flatMap((proposal) => {
    const id = changeProposalStagedFileId(proposal.operation, proposal.input);
    return id === null ? [] : [id];
  });
  const rows = ids.length === 0 ? [] : await deps.keyDownloadFiles.listProposed(tenantId, ids);
  return (proposal) => {
    const id = changeProposalStagedFileId(proposal.operation, proposal.input);
    if (id === null) return [];
    const row = rows.find((candidate) => candidate.file.id === id && candidate.file.apiKeyId === proposal.proposedByKeyId);
    const source = row?.file.copiedFrom ?? null;
    return [{
      id,
      available: row?.file.proposalId === proposal.id,
      copiedFrom: source === null || row === undefined
        ? null
        : { productId: source.productId, productTitle: row.copiedFromTitle, versionNumber: source.versionNumber },
    }];
  };
};

const labelKey = ({ kind, id }: ChangeProposalTargetLabelRequest): string => `${kind}:${id}`;

const distinct = (values: ReadonlyArray<string | null>): string[] =>
  [...new Set(values.filter((value): value is string => value !== null))];

type AccessSubject = Pick<ChangeProposal, 'operation' | 'input' | 'effect'>;

const accessIdsOf = (proposal: AccessSubject) => {
  const reach = courseReachFacts(proposal);
  if (reach !== null) {
    return reach.placement === null
      ? null
      : { courseIds: [], moduleIds: reach.placement.placedModuleIds ?? [], lessonIds: reach.placement.previewLessonIds };
  }
  const change = changeProposalAccessChange(proposal);
  return change === null ? null : accessItemIds([...change.before, ...change.after]);
};

const readAccessLabels = async (
  tenantId: string,
  proposals: readonly AccessSubject[],
  deps: Pick<ChangeProposalOwnerViewDeps, 'changeProposalTargetLabels'>,
): Promise<(proposal: AccessSubject) => ChangeProposalAccessLabels | null> => {
  const wanted = proposals.map(accessIdsOf).filter((ids) => ids !== null);
  const titles = wanted.length === 0 ? null : await deps.changeProposalTargetLabels.accessTitles(tenantId, {
    courseIds: distinct(wanted.flatMap((ids) => ids.courseIds)),
    moduleIds: distinct(wanted.flatMap((ids) => ids.moduleIds)),
    lessonIds: distinct(wanted.flatMap((ids) => ids.lessonIds)),
  });
  const titleById = (found: ReadonlyArray<{ id: string; title: string }>) => new Map(found.map((entry) => [entry.id, entry.title]));
  const courseTitles = titleById(titles?.courses ?? []);
  const moduleTitles = titleById(titles?.modules ?? []);
  const lessonTitles = titleById(titles?.lessons ?? []);
  const archived = new Set((titles?.courses ?? []).filter((course) => course.archived).map((course) => course.id));
  const labelled = (ids: readonly string[], found: ReadonlyMap<string, string>) => ids.map((id) => ({ id, title: found.get(id) ?? null }));
  return (proposal) => {
    const ids = accessIdsOf(proposal);
    if (ids === null || titles === null) return null;
    const archivedCourses = ids.courseIds.filter((id) => archived.has(id));
    return {
      courses: labelled(ids.courseIds, courseTitles),
      modules: labelled(ids.moduleIds, moduleTitles),
      lessons: labelled(ids.lessonIds, lessonTitles),
      ...(archivedCourses.length === 0 ? {} : { archivedCourses }),
    };
  };
};

const FORMER_OR_UNKNOWN: ChangeProposalPersonFacts = { email: null, verifiedOwner: false, formerTeamMember: true };

const readChangeProposalPeople = async (
  tenantId: string,
  userIds: ReadonlyArray<string | null>,
  deps: Pick<ChangeProposalOwnerViewDeps, 'changeProposalPeople'>,
): Promise<(userId: string | null) => ChangeProposalPersonFacts> => {
  const ids = distinct(userIds);
  const records = ids.length === 0 ? [] : await deps.changeProposalPeople.read(tenantId, ids);
  const people = new Map(records.map((person): [string, ChangeProposalPersonFacts] => [person.userId, person.staffRole === null
    ? FORMER_OR_UNKNOWN
    : { email: person.email, verifiedOwner: person.staffRole === 'owner' && person.emailVerified, formerTeamMember: false }]));
  return (userId) => (userId === null ? undefined : people.get(userId)) ?? FORMER_OR_UNKNOWN;
};

const changeProposalOwnerFacts = async (
  tenantId: string,
  proposals: readonly FactsSubject[],
  deps: ChangeProposalOwnerViewDeps,
  now: string,
  otherPeople: ReadonlyArray<string | null> = [],
): Promise<{
  factsOf: (proposal: FactsSubject) => ChangeProposalOwnerFacts;
  person: (userId: string | null) => ChangeProposalPersonFacts;
}> => {
  const keys = await deps.shopManagementKeys.listByTenant(tenantId);
  const groups = await deps.changeProposalGroups.listByIds(tenantId, distinct(proposals.map((proposal) => proposal.groupId)));
  const requests = new Map<string, ChangeProposalTargetLabelRequest>();
  for (const proposal of proposals) {
    const request = labelRequest(proposal);
    if (request !== null) requests.set(labelKey(request), request);
    for (const id of couponReviewScopeProductIds(proposal)) requests.set(labelKey({ kind: 'product', id }), { kind: 'product', id });
  }
  const labels = new Map<string, { label: string; price: ChangeProposalTargetPrice | null; course: ChangeProposalTargetCourse | null }>(
    (requests.size === 0 ? [] : await deps.changeProposalTargetLabels.labels(tenantId, [...requests.values()]))
      .map((entry) => [labelKey(entry), { label: entry.label, price: entry.price, course: entry.course }]),
  );
  const proposedFilesOf = await readProposedFiles(tenantId, proposals, deps);
  const accessLabelsOf = await readAccessLabels(tenantId, proposals, deps);
  const person = await readChangeProposalPeople(
    tenantId,
    [...proposals.flatMap((proposal) => [proposal.proposedByIssuerUserId, proposal.decidedByUserId]), ...otherPeople],
    deps,
  );
  const factsOf = (proposal: FactsSubject): ChangeProposalOwnerFacts => {
    const request = labelRequest(proposal);
    const label = request === null ? undefined : labels.get(labelKey(request));
    const issuer = person(proposal.proposedByIssuerUserId);
    const decider = person(proposal.decidedByUserId);
    return {
      keyState: changeProposalKeyState(keyNamed(keys, proposal.proposedByKeyId), now),
      groupTitle: groups.find((group) => group.id === proposal.groupId)?.title ?? null,
      issuer: { issuerEmail: issuer.email, issuerIsVerifiedOwner: issuer.verifiedOwner, issuerIsFormerTeamMember: issuer.formerTeamMember },
      decidedBy: { email: decider.email, formerTeamMember: decider.formerTeamMember },
      targetLabel: label?.label ?? null,
      targetPrice: label?.price ?? null,
      proposedFiles: proposedFilesOf(proposal),
      accessLabels: accessLabelsOf(proposal),
      targetCourse: label?.course ?? null,
      scopeProducts: proposal.operation === 'coupon.create'
        ? couponReviewScopeProductIds(proposal).map((id) => ({ id, title: labels.get(labelKey({ kind: 'product', id }))?.label ?? null }))
        : null,
    };
  };
  return { factsOf, person };
};

const toChangeProposalOwnerView = (proposal: ChangeProposal, facts: ChangeProposalOwnerFacts, now: string): ChangeProposalOwnerView => ({
  id: proposal.id,
  groupId: proposal.groupId,
  groupTitle: proposal.groupId === null ? null : facts.groupTitle,
  groupPosition: proposal.groupPosition,
  operation: proposal.operation,
  target: proposal.target,
  targetLabel: facts.targetLabel,
  targetPrice: facts.targetPrice,
  input: proposal.input,
  effect: proposal.effect,
  status: changeProposalDisplayStatus(proposal, now),
  proposedBy: {
    keyId: proposal.proposedByKeyId,
    keyName: proposal.proposedByKeyName,
    keyState: facts.keyState,
    issuerUserId: proposal.proposedByIssuerUserId,
    ...facts.issuer,
  },
  createdAt: proposal.createdAt,
  expiresAt: proposal.expiresAt,
  decidedByUserId: proposal.decidedByUserId,
  decidedByEmail: proposal.decidedByUserId === null ? null : facts.decidedBy.email,
  decidedByIsFormerTeamMember: proposal.decidedByUserId !== null && facts.decidedBy.formerTeamMember,
  decidedAt: proposal.decidedAt,
  decisionNote: proposal.decisionNote,
  appliedResourceId: proposal.appliedResourceId,
  failureCode: proposal.failureCode,
  failureMessage: proposal.failureMessage,
  ...(facts.proposedFiles.length === 0 ? {} : { proposedFiles: facts.proposedFiles }),
  ...(facts.accessLabels === null ? {} : { accessLabels: facts.accessLabels }),
  ...(facts.targetCourse === null ? {} : { targetCourse: facts.targetCourse }),
  ...(facts.scopeProducts === null ? {} : { scopeProducts: facts.scopeProducts }),
});

const TENANT = 'tenant-acme';
const NOW = '2026-03-01T10:00:00.000Z';
const KEY_ID = 'key-coupon-archive-rollback';
const ARCHIVE_NOTE = 'This release does not know the operation "coupon.archive", so the proposal cannot be applied; nothing was changed';

const identity: Identity = {
  userId: 'user-issuer', email: 'issuer@example.test', name: 'Issuer', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
};

const proposeKey: ShopManagementKey = {
  id: KEY_ID, tenantId: TENANT, name: 'Coupon agent', keyHash: `hash-${KEY_ID}`, scopes: ['shop:catalog:read', 'shop:coupons:read', 'shop:coupons:write'], mode: 'propose',
  issuedByUserId: 'user-issuer', createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
};

const keyCtx: Ctx = { identity, capabilities: shopManagementKeyCapabilities(proposeKey), machineActor: { kind: 'shop_management_key', apiKeyId: KEY_ID, mode: 'propose' } };

const { coupon, event } = buildCouponCreation(
  TENANT,
  couponCreateFieldsOf(couponCreateProposalInputSchema.parse({ code: 'SPRING10', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'both', recurringDuration: 'forever' })),
  { couponId: 'coupon-spring', eventId: 'coupon-event-spring' },
  '2026-01-01T00:00:00.000Z',
);

const thisBranch = async () => {
  const state = emptyCatalogState();
  state.coupons.push(structuredClone(coupon));
  state.couponEvents.push(structuredClone(event));
  const store = createChangeProposalStoreFake([proposeKey]);
  const accounts = [{ userId: 'user-issuer', email: 'issuer@example.test', ownerOf: [TENANT] }];
  let sequence = 0;
  const refuse = () => { throw new Error('No storage call is expected'); };
  const deps = {
    changeProposalTransaction: createChangeProposalTransactionFake(state, store, { resolve: async () => ok('{}') }),
    changeProposals: store.repository,
    changeProposalGroups: store.groups,
    changeProposalEvents: store.events,
    shopManagementKeys: { listByTenant: async () => [proposeKey] },
    ...createUnreadNotificationsFake(accounts),
    ...changeProposalOwnerViewFakes(state, accounts),
    ...noProposedFiles(),
    storage: {
      objectUrl: (_configuration: unknown, objectKey: string) => new URL(`https://storage.example.test/${objectKey}`),
      delete: refuse, list: refuse, getObject: refuse, putObject: refuse, probe: refuse, copyObject: refuse, digestObject: refuse, probeCors: refuse,
      presignPut: refuse, presignGet: refuse, head: refuse, healthcheck: refuse, test: refuse,
    },
    quarantinedImages: createQuarantinedImagesFake(state, store).repository,
    secretResolver: { resolve: async () => ok('{}') },
    contentHash: fakeContentHash,
    logger: { error: () => undefined },
    ids: { nextId: () => `generated-${String(++sequence)}` },
    clock: { nowIso: () => NOW },
  };
  const stored = async (request: Parameters<typeof submitChangeProposal>[1]): Promise<ChangeProposal> => {
    const submitted = await submitChangeProposal(keyCtx, request, deps);
    if (!submitted.ok) throw new Error(submitted.error.message);
    return storedChangeProposalSchema.parse(JSON.parse(JSON.stringify(store.proposals.find((proposal) => proposal.id === submitted.value.id))));
  };
  const creation = await stored({ operation: 'coupon.create', input: { code: 'autumn20', kind: 'percent', value: 20, scope: { kind: 'all' }, appliesTo: 'one_time' } });
  const row = await stored({ operation: 'coupon.archive', input: { couponId: coupon.id } });
  expect(couponsOf(state)).toEqual([{ tenantId: TENANT, id: coupon.id, status: 'active' }]);
  return { creation, row, deps, state };
};

const couponsOf = (state: ReturnType<typeof emptyCatalogState>) => state.coupons.map(({ tenantId, id, status }) => ({ tenantId, id, status }));

const couponEventsOf = (state: ReturnType<typeof emptyCatalogState>) => state.couponEvents.map(({ couponId, type }) => ({ couponId, type }));

const terminal = (status: 'rejected' | 'withdrawn', actor: { actorUserId: string | null; apiKeyId: string | null }) => (at: string): ChangeProposalTransition => ({
  status,
  decidedByUserId: actor.actorUserId,
  decidedAt: at,
  decisionNote: null,
  appliedResourceId: null,
  failureCode: null,
  failureMessage: null,
  event: { id: 'event', ...actor, note: null, at },
});

const recording = <T extends object>(target: T, reached: string[]): T =>
  new Proxy(target, { get: (object, property, receiver) => { reached.push(String(property)); return Reflect.get(object, property, receiver); } });

const recordingCalls = <T extends object>(port: string, target: T, calls: unknown[][]): T =>
  new Proxy(target, {
    get: (object, property, receiver) => {
      const value: unknown = Reflect.get(object, property, receiver);
      return typeof value === 'function'
        ? (...args: unknown[]) => { calls.push([`${port}.${String(property)}`, ...args]); return Reflect.apply(value, object, args); }
        : value;
    },
  });

describe('build cae873d9 beside a pending coupon archive proposal', () => {
  it('reads the archive row with the copied reader beside a coupon creation, knows the creation but not the archive, and gives the archive the note naming its operation', async () => {
    const { creation, row } = await thisBranch();
    expect([creation, row].map((proposal) => ({
      operation: proposal.operation, target: proposal.target, groupId: proposal.groupId,
      status: changeProposalDisplayStatusSchema.parse(changeProposalDisplayStatus(proposal, NOW)),
    }))).toEqual([
      { operation: 'coupon.create', target: { kind: 'coupon', id: null }, groupId: null, status: 'pending' },
      { operation: 'coupon.archive', target: { kind: 'coupon', id: coupon.id }, groupId: null, status: 'pending' },
    ]);
    expect(row.tenantId).toBe(TENANT);
    expect(registeredChangeProposalOperation(creation.operation)).toBe('coupon.create');
    expect(changeProposalNotApplicableNote(creation)).toBeNull();
    expect(registeredChangeProposalOperation(row.operation)).toBeNull();
    expect(changeProposalNotApplicableNote(row)).toBe(ARCHIVE_NOTE);
  });

  it('moves the pending archive with the copied single decision, rejected by the owner or withdrawn by its key, the coupon untouched', async () => {
    const { row, state } = await thisBranch();
    const deps = { ids: { nextId: () => 'event-id' }, clock: { nowIso: () => NOW } };
    for (const [status, actor] of [['rejected', { actorUserId: 'user-owner', apiKeyId: null }], ['withdrawn', { actorUserId: null, apiKeyId: KEY_ID }]] as const) {
      const decision = decideSingleProposal(row, deps, actor, terminal(status, actor));
      expect(decision).toEqual({ kind: 'move', at: NOW, transition: terminal(status, actor)(NOW) });
    }
    expect(couponsOf(state)).toEqual([{ tenantId: TENANT, id: coupon.id, status: 'active' }]);
    expect(couponEventsOf(state)).toEqual([{ couponId: coupon.id, type: 'created' }]);
  });

  it('closes its approval as stale with that note through the copied outcome, reaching nothing of the transaction scope, the coupon still active', async () => {
    const { row, deps, state } = await thisBranch();
    const reached: string[] = [];
    const outcome = await deps.changeProposalTransaction.run(TENANT, async (scope) => ok(await applyLockedProposal(row, { identity }, recording(scope, reached), deps)));

    expect(outcome).toEqual({ ok: true, value: { status: 'stale', note: ARCHIVE_NOTE, at: NOW } });
    expect(reached).toEqual([]);
    expect(couponsOf(state)).toEqual([{ tenantId: TENANT, id: coupon.id, status: 'active' }]);
    expect(couponEventsOf(state)).toEqual([{ couponId: coupon.id, type: 'created' }]);
  });

  it('lists it for the owner as pending beside the coupon creation with the copied projection: the stored operation, coupon id and change, no label, price or product list', async () => {
    const { creation, row, deps } = await thisBranch();
    const calls: unknown[][] = [];
    const ports: ChangeProposalOwnerViewDeps = {
      shopManagementKeys: recordingCalls('shopManagementKeys', deps.shopManagementKeys, calls),
      changeProposalGroups: recordingCalls('changeProposalGroups', deps.changeProposalGroups, calls),
      changeProposalTargetLabels: recordingCalls('changeProposalTargetLabels', deps.changeProposalTargetLabels, calls),
      changeProposalPeople: recordingCalls('changeProposalPeople', deps.changeProposalPeople, calls),
      keyDownloadFiles: recordingCalls('keyDownloadFiles', deps.keyDownloadFiles, calls),
    };
    const { factsOf } = await changeProposalOwnerFacts(TENANT, [creation, row], ports, NOW);
    const [created, view] = [creation, row].map((proposal) => toChangeProposalOwnerView(proposal, factsOf(proposal), NOW));
    if (created === undefined || view === undefined) throw new Error('missing view');

    expect(calls).toEqual([
      ['shopManagementKeys.listByTenant', TENANT],
      ['changeProposalGroups.listByIds', TENANT, []],
      ['changeProposalPeople.read', TENANT, ['user-issuer']],
    ]);
    expect(created).toMatchObject({ operation: 'coupon.create', target: { kind: 'coupon', id: null }, status: 'pending', scopeProducts: [] });
    expect(view).toMatchObject({
      operation: 'coupon.archive', target: { kind: 'coupon', id: coupon.id }, input: { couponId: coupon.id }, effect: row.effect,
      status: 'pending', targetLabel: null, targetPrice: null, groupId: null, decidedByUserId: null,
      proposedBy: { keyId: KEY_ID, keyState: 'active', issuerEmail: 'issuer@example.test' },
    });
    for (const key of ['proposedFiles', 'accessLabels', 'targetCourse', 'scopeProducts']) expect(Object.keys(view)).not.toContain(key);
    expect(changeProposalNotApplicableNote(view)).toBe(ARCHIVE_NOTE);
  });
});

