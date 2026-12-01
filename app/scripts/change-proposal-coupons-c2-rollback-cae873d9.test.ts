// The copies of release code in this file are frozen at build cae873d9, the release with coupon creation and without the coupon archive,
// so these cases show what a rollback to that release does with the archive proposals this branch stores; they must never follow the live code.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  accessItemIds,
  appError,
  buildCouponCreation,
  changeProposalAccessChange,
  changeProposalDisplayStatus,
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
  type ChangeProposal,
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
  type ChangeProposalProposer,
  type ChangeProposalRunDeps,
  type ChangeProposalTargetLabelRequest,
  type ChangeProposalTransactionScope,
  type Ctx,
  type PreparedChangeProposalOperation,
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

const changeProposalExpired = (proposal: Pick<ChangeProposal, 'status' | 'expiresAt'>, now: string): boolean =>
  proposal.status === 'pending' && Date.parse(proposal.expiresAt) <= Date.parse(now);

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

const labelKey = ({ kind, id }: ChangeProposalTargetLabelRequest): string => `${kind}:${id}`;

const accessIdsOf = (proposal: Pick<ChangeProposal, 'operation' | 'input' | 'effect'>) => {
  const reach = courseReachFacts(proposal);
  if (reach !== null) {
    return reach.placement === null
      ? null
      : { courseIds: [], moduleIds: reach.placement.placedModuleIds ?? [], lessonIds: reach.placement.previewLessonIds };
  }
  const change = changeProposalAccessChange(proposal);
  return change === null ? null : accessItemIds([...change.before, ...change.after]);
};

interface ChangeProposalPersonFacts { email: string | null; verifiedOwner: boolean; formerTeamMember: boolean }

interface OwnerReads {
  keys: readonly ShopManagementKey[];
  groups: ReadonlyArray<{ id: string; title: string }>;
  person: (userId: string | null) => ChangeProposalPersonFacts;
}

const ownerFactsOf = (proposals: readonly FactsSubject[], { keys, groups, person }: OwnerReads, now: string) => {
  const requests = new Map<string, ChangeProposalTargetLabelRequest>();
  for (const proposal of proposals) {
    const request = labelRequest(proposal);
    if (request !== null) requests.set(labelKey(request), request);
    for (const id of couponReviewScopeProductIds(proposal)) requests.set(labelKey({ kind: 'product', id }), { kind: 'product', id });
  }
  const labels = new Map<string, { label: string; price: ChangeProposalTargetPrice | null; course: ChangeProposalTargetCourse | null }>();
  const proposedFilesOf = (proposal: FactsSubject): ChangeProposalProposedFile[] =>
    changeProposalStagedFileId(proposal.operation, proposal.input) === null ? [] : notReached();
  const accessLabelsOf = (proposal: FactsSubject): ChangeProposalAccessLabels | null => accessIdsOf(proposal) === null ? null : notReached();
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
  return { requests, factsOf };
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
  id: KEY_ID, tenantId: TENANT, name: 'Coupon agent', keyHash: `hash-${KEY_ID}`, scopes: ['shop:coupons:read', 'shop:coupons:write'], mode: 'propose',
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
  const submitted = await submitChangeProposal(keyCtx, { operation: 'coupon.archive', input: { couponId: coupon.id } }, deps);
  if (!submitted.ok) throw new Error(submitted.error.message);
  const row = store.proposals.find((proposal) => proposal.id === submitted.value.id);
  if (row === undefined) throw new Error('missing proposal');
  expect(state.coupons.map(({ tenantId, id, status }) => ({ tenantId, id, status }))).toEqual([{ tenantId: TENANT, id: coupon.id, status: 'active' }]);
  return { row: structuredClone(row), deps, state };
};

const recording = <T extends object>(target: T, reached: string[]): T =>
  new Proxy(target, { get: (object, property, receiver) => { reached.push(String(property)); return Reflect.get(object, property, receiver); } });

describe('build cae873d9 beside a pending coupon archive proposal', () => {
  it('knows coupon creation but not the archive, and gives the archive proposal the note naming its operation', async () => {
    const { row } = await thisBranch();
    expect(registeredChangeProposalOperation('coupon.create')).toBe('coupon.create');
    expect(row).toMatchObject({ tenantId: TENANT, operation: 'coupon.archive', target: { kind: 'coupon', id: coupon.id }, status: 'pending' });
    expect(registeredChangeProposalOperation(row.operation)).toBeNull();
    expect(changeProposalNotApplicableNote(row)).toBe(ARCHIVE_NOTE);
  });

  it('closes its approval as stale with that note through the copied outcome, reaching nothing of the transaction scope, the coupon still active', async () => {
    const { row, deps, state } = await thisBranch();
    const reached: string[] = [];
    const outcome = await deps.changeProposalTransaction.run(TENANT, async (scope) => ok(await applyLockedProposal(row, { identity }, recording(scope, reached), deps)));

    expect(outcome).toEqual({ ok: true, value: { status: 'stale', note: ARCHIVE_NOTE, at: NOW } });
    expect(reached).toEqual([]);
    expect(state.coupons.map(({ tenantId, id, status }) => ({ tenantId, id, status }))).toEqual([{ tenantId: TENANT, id: coupon.id, status: 'active' }]);
    expect(state.couponEvents.map(({ couponId, type }) => ({ couponId, type }))).toEqual([{ couponId: coupon.id, type: 'created' }]);
  });

  it('lists it for the owner as pending with the copied projection: the stored operation, coupon id and change, no label, price or product list', async () => {
    const { row } = await thisBranch();
    const person = (userId: string | null): ChangeProposalPersonFacts => userId === 'user-issuer'
      ? { email: 'issuer@example.test', verifiedOwner: true, formerTeamMember: false }
      : { email: null, verifiedOwner: false, formerTeamMember: true };
    const { requests, factsOf } = ownerFactsOf([row], { keys: [proposeKey], groups: [], person }, NOW);
    const view = toChangeProposalOwnerView(row, factsOf(row), NOW);

    expect(requests.size).toBe(0);
    expect(view).toMatchObject({
      operation: 'coupon.archive', target: { kind: 'coupon', id: coupon.id }, input: { couponId: coupon.id }, effect: row.effect,
      status: 'pending', targetLabel: null, targetPrice: null, groupId: null, decidedByUserId: null,
      proposedBy: { keyId: KEY_ID, keyState: 'active', issuerEmail: 'issuer@example.test' },
    });
    for (const key of ['proposedFiles', 'accessLabels', 'targetCourse', 'scopeProducts']) expect(Object.keys(view)).not.toContain(key);
    expect(changeProposalNotApplicableNote(view)).toBe(ARCHIVE_NOTE);
  });
});

