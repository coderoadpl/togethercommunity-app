// Literal copies without `export` and comments from build 0d86bb1d, the release before lesson duration and preview proposals: the registry
// declarations changeProposalNotApplicableNote and changeProposalApplicable use, decideSingleProposal, applyLockedProposal, labelRequest and
// the CLI notApplicableLabel; they must never follow the live code. The reader, changeProposalExpired and the helpers imported below are this
// branch's, which carries the reader and changeProposalExpired unchanged from 0d86bb1d.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  appError,
  changeProposalExpired,
  changeProposalRenamesCourseStructure,
  changeProposalStagedFileId,
  changeProposalStoredRenameFits,
  changeProposalUpdatesLessonContent,
  describesTheRequest,
  err,
  isChangeProposalReference,
  ok,
  storedChangeProposalSchema,
  type ChangeProposal,
  type ChangeProposalInput,
  type ChangeProposalOwnerView,
  type Course,
  type CourseLesson,
  type CourseModule,
  type Identity,
  type ShopManagementKey,
} from '#core/domain/index.js';
import type { ApprovalOutcome } from '#core/server/change-proposal-access.js';
import {
  CHANGE_PROPOSAL_RUN_STALE,
  changeProposalTouchedFieldsMoved,
  sameChangeProposalEffect,
  shopManagementKeyCapabilities,
  submitChangeProposal,
  type ChangeProposalDecision,
  type ChangeProposalProposer,
  type ChangeProposalRunDeps,
  type ChangeProposalTargetLabelRequest,
  type ChangeProposalTransactionScope,
  type ChangeProposalTransition,
  type Clock,
  type Ctx,
  type IdGenerator,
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
  { operation: 'lesson.update-content', family: 'courses', targetKind: 'lesson' },
  { operation: 'module.update', family: 'courses', targetKind: 'module' },
  { operation: 'coupon.create', family: 'coupons', targetKind: 'coupon' },
  { operation: 'coupon.archive', family: 'coupons', targetKind: 'coupon' },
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

const changeProposalApplicable = (proposal: { operation: string; target: { kind: string } }): boolean =>
  changeProposalNotApplicableNote(proposal) === null;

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
    const named = changeProposalRenamesCourseStructure(proposal) || changeProposalUpdatesLessonContent(proposal);
    return named && id !== null && !isChangeProposalReference(id) ? { kind, id } : null;
  }
  const applied = proposal.status === 'applied' ? proposal.appliedResourceId : null;
  if (proposal.operation === 'price.create' && applied !== null) return { kind: 'price', id: applied };
  if (id !== null && !isChangeProposalReference(id)) return { kind, id };
  if (proposal.operation === 'price.create' || applied === null || changeProposalStagedFileId(proposal.operation, proposal.input) !== null) return null;
  return { kind, id: applied };
};

const notApplicableLabel = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target'>): string => {
  if (changeProposalApplicable(proposal)) return '';
  return registeredChangeProposalOperation(proposal.operation) === null
    ? ' (unknown to this version, cannot be applied)'
    : ' (cannot be applied by this version)';
};

const TENANT = 'tenant-acme';
const NOW = '2026-03-01T10:00:00.000Z';
const CREATED_AT = '2026-01-01T00:00:00.000Z';
const KEY_ID = 'key-lesson-flags-rollback';
const unknownNote = (operation: string): string =>
  `This release does not know the operation "${operation}", so the proposal cannot be applied; nothing was changed`;

const identity: Identity = {
  userId: 'user-issuer', email: 'issuer@example.test', name: 'Issuer', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
};

const proposeKey: ShopManagementKey = {
  id: KEY_ID, tenantId: TENANT, name: 'Course agent', keyHash: `hash-${KEY_ID}`, scopes: ['shop:courses:read', 'shop:courses:write'],
  mode: 'propose', issuedByUserId: 'user-issuer', createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
};

const keyCtx: Ctx = { identity, capabilities: shopManagementKeyCapabilities(proposeKey), machineActor: { kind: 'shop_management_key', apiKeyId: KEY_ID, mode: 'propose' } };

const lesson = (id: string, name: string): CourseLesson => ({
  id, tenantId: TENANT, name, isPreview: false, durationMinutes: 30, contents: [], legacyId: null, createdAt: CREATED_AT,
});

const publicCourse: Course = {
  id: 'course-studio', tenantId: TENANT, name: 'Studio', description: '', imageUrl: null, salesUrl: null, moduleOrder: ['module-studio'],
  publiclyVisible: true, archivedAt: null, legacyId: null, createdAt: CREATED_AT,
};

const studioModule: CourseModule = {
  id: 'module-studio', tenantId: TENANT, courseIds: ['course-studio'], title: 'Studio', prefix: null, name: 'Studio', legacyId: null, createdAt: CREATED_AT,
  chapters: [{ id: 'chapter-studio', name: 'Chapter', contents: [
    { id: 'item-clay', name: 'Clay', lessonId: 'lesson-clay' },
    { id: 'item-kiln', name: 'Kiln', lessonId: 'lesson-kiln' },
    { id: 'item-glaze', name: 'Glaze', lessonId: 'lesson-glaze' },
  ] }],
};

const thisBranch = async () => {
  const state = emptyCatalogState();
  state.courses.push(publicCourse);
  state.modules.push(studioModule);
  state.lessons.push(lesson('lesson-clay', 'Clay'), lesson('lesson-kiln', 'Kiln'), lesson('lesson-glaze', 'Glaze'));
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
  const rename = await stored({ operation: 'lesson.update', input: { id: 'lesson-glaze', name: 'Glazes' } });
  const duration = await stored({ operation: 'lesson.set-duration', input: { id: 'lesson-clay', durationMinutes: 45 } });
  const preview = await stored({ operation: 'lesson.set-preview', input: { id: 'lesson-kiln', isPreview: true } });
  return { rename, rows: [duration, preview] as const, deps, state };
};

const flagsOf = (state: ReturnType<typeof emptyCatalogState>) => state.lessons.map(({ id, name, isPreview, durationMinutes }) => ({ id, name, isPreview, durationMinutes }));

const UNCHANGED = [
  { id: 'lesson-clay', name: 'Clay', isPreview: false, durationMinutes: 30 },
  { id: 'lesson-kiln', name: 'Kiln', isPreview: false, durationMinutes: 30 },
  { id: 'lesson-glaze', name: 'Glaze', isPreview: false, durationMinutes: 30 },
];

const terminal = (status: 'rejected' | 'withdrawn', actor: { actorUserId: string | null; apiKeyId: string | null }) => (at: string): ChangeProposalTransition => ({
  status, decidedByUserId: actor.actorUserId, decidedAt: at, decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
  event: { id: 'event', ...actor, note: null, at },
});

describe('build 0d86bb1d beside pending lesson duration and preview proposals', () => {
  it('stores the rows as pending beside a lesson rename, and the copied registry knows the rename but neither flag change, each of which gets the note naming its operation', async () => {
    const { rename, rows } = await thisBranch();
    expect([rename, ...rows].map(({ operation, target, groupId, status }) => ({ operation, target, groupId, status }))).toEqual([
      { operation: 'lesson.update', target: { kind: 'lesson', id: 'lesson-glaze' }, groupId: null, status: 'pending' },
      { operation: 'lesson.set-duration', target: { kind: 'lesson', id: 'lesson-clay' }, groupId: null, status: 'pending' },
      { operation: 'lesson.set-preview', target: { kind: 'lesson', id: 'lesson-kiln' }, groupId: null, status: 'pending' },
    ]);
    expect(registeredChangeProposalOperation(rename.operation)).toBe('lesson.update');
    expect(changeProposalNotApplicableNote(rename)).toBeNull();
    for (const row of rows) {
      expect(registeredChangeProposalOperation(row.operation)).toBeNull();
      expect(changeProposalNotApplicableNote(row)).toBe(unknownNote(row.operation));
    }
  });

  it('marks each flag change unknown to that version with the copied marker of the owner CLI, and the rename with none', async () => {
    const { rename, rows } = await thisBranch();
    expect(notApplicableLabel(rename)).toBe('');
    expect(rows.map(notApplicableLabel)).toEqual([' (unknown to this version, cannot be applied)', ' (unknown to this version, cannot be applied)']);
  });

  it('moves each with the copied single decision, rejected by the owner or withdrawn by its key, the lessons untouched', async () => {
    const { rows, state } = await thisBranch();
    const deps = { ids: { nextId: () => 'event-id' }, clock: { nowIso: () => NOW } };
    for (const row of rows) {
      for (const [status, actor] of [['rejected', { actorUserId: 'user-owner', apiKeyId: null }], ['withdrawn', { actorUserId: null, apiKeyId: KEY_ID }]] as const) {
        expect(decideSingleProposal(row, deps, actor, terminal(status, actor))).toEqual({ kind: 'move', at: NOW, transition: terminal(status, actor)(NOW) });
      }
    }
    expect(flagsOf(state)).toEqual(UNCHANGED);
  });

  it('closes each approval as stale with its note through the copied apply, reaching nothing of the transaction scope, the lessons untouched', async () => {
    const { rows, deps, state } = await thisBranch();
    for (const row of rows) {
      const reached: string[] = [];
      const recording = <T extends object>(target: T): T =>
        new Proxy(target, { get: (object, property, receiver) => { reached.push(String(property)); return Reflect.get(object, property, receiver); } });
      const outcome = await deps.changeProposalTransaction.run(TENANT, async (scope) => ok(await applyLockedProposal(row, { identity }, recording(scope), deps)));

      expect(outcome).toEqual({ ok: true, value: { status: 'stale', note: unknownNote(row.operation), at: NOW } });
      expect(reached).toEqual([]);
    }
    expect(flagsOf(state)).toEqual(UNCHANGED);
  });

  it('asks no lesson label for either with the copied label request of the owner list, which asks one for the rename', async () => {
    const { rename, rows } = await thisBranch();
    expect(labelRequest(rename)).toEqual({ kind: 'lesson', id: 'lesson-glaze' });
    expect(rows.map(labelRequest)).toEqual([null, null]);
  });
});
