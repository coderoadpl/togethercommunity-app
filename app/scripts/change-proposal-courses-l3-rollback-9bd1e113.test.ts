// Build 9bd1e113, the release before this one, is the rollback target. Literal copies without `export` and comments, taken from build 9bd1e113:
// from core/domain/change-proposal.ts the ranges changeProposalTargetKindSchema to changeProposalApplicable and JsonValue to storedChangeProposalSchema,
// changeProposalStatusSchema, CHANGE_PROPOSAL_LIMITS, changeProposalDisplayStatusSchema, ChangeProposalDisplayStatus, changeProposalExpired,
// changeProposalDisplayStatus and changeProposalExpiresAt with its lifetime; decideSingleProposal from core/server/usecases/change-proposals.ts;
// changeProposalGroupStatus and changeProposalGroupExpiresAt from core/domain/change-proposal-group.ts; everyItem, expiryEvent, decideOpenGroup and
// firstInapplicable from core/server/usecases/change-proposal-groups.ts. The interfaces between them are the shapes core/server/ports.ts declares there.
// These are literal copies of 9bd1e113 and must never follow the live code.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ok, type CourseLesson, type CourseModule, type Identity, type ShopManagementKey } from '#core/domain/index.js';
import {
  createChangeProposalGroup,
  getChangeProposalGroup,
  shopManagementKeyCapabilities,
  submitChangeProposal,
  submitGroupedChangeProposal,
  type Ctx,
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

const changeProposalTargetKindSchema = z.enum(['product', 'price', 'sales-link', 'settings', 'course', 'lesson', 'module']);

type ChangeProposalTargetKind = z.output<typeof changeProposalTargetKindSchema>;

type ChangeProposalFamily = 'catalog' | 'settings' | 'integrations' | 'courses';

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

const CHANGE_PROPOSAL_STORED_OPERATION_MAX_LENGTH = 64;

const changeProposalStoredOperationSchema = z.string()
  .max(CHANGE_PROPOSAL_STORED_OPERATION_MAX_LENGTH)
  .regex(/^[a-z]+(-[a-z]+)*[.][a-z]+(-[a-z]+)*$/);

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

const changeProposalStatusSchema = z.enum(['pending', 'applied', 'rejected', 'stale', 'withdrawn', 'failed']);

const CHANGE_PROPOSAL_LIMITS = {
  pendingPerKey: 200,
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

const changeProposalDisplayStatusSchema = z.enum([...changeProposalStatusSchema.options, 'expired']);

type ChangeProposalDisplayStatus = z.output<typeof changeProposalDisplayStatusSchema>;

type ChangeProposal = z.output<typeof storedChangeProposalSchema>;

const changeProposalExpired = (proposal: Pick<ChangeProposal, 'status' | 'expiresAt'>, now: string): boolean =>
  proposal.status === 'pending' && Date.parse(proposal.expiresAt) <= Date.parse(now);

const changeProposalDisplayStatus = (
  proposal: Pick<ChangeProposal, 'status' | 'expiresAt'>,
  now: string,
): ChangeProposalDisplayStatus => changeProposalExpired(proposal, now) ? 'expired' : proposal.status;

const CHANGE_PROPOSAL_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

const changeProposalExpiresAt = (createdAt: string): string =>
  new Date(Date.parse(createdAt) + CHANGE_PROPOSAL_LIFETIME_MS).toISOString();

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
  status: Exclude<ChangeProposal['status'], 'pending'>;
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

interface ChangeProposalGroup {
  id: string;
  tenantId: string;
  title: string;
  proposedByKeyId: string;
  createdAt: string;
}

interface ChangeProposalGroupWithItems {
  group: ChangeProposalGroup;
  items: ChangeProposal[];
}

interface ChangeProposalGroupItemTransition {
  id: string;
  transition: ChangeProposalTransition;
}

type ChangeProposalGroupDecision =
  | { kind: 'move'; at: string; transitions: readonly ChangeProposalGroupItemTransition[] }
  | { kind: 'record_expiry'; at: string; event: (proposalId: string) => ChangeProposalEventDraft }
  | { kind: 'refuse'; at: string };

const changeProposalGroupStatusSchema = z.enum(['open', 'expired', 'applied', 'rejected', 'withdrawn', 'stale', 'failed']);

type ChangeProposalGroupStatus = z.output<typeof changeProposalGroupStatusSchema>;

const changeProposalGroupExpiresAt = (
  group: Pick<ChangeProposalGroup, 'createdAt'>,
  items: readonly Pick<ChangeProposal, 'expiresAt'>[],
): string => items[0]?.expiresAt ?? changeProposalExpiresAt(group.createdAt);

const changeProposalGroupStatus = (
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

const everyItem = (
  items: readonly ChangeProposal[],
  transition: (item: ChangeProposal) => ChangeProposalTransition,
): ChangeProposalGroupItemTransition[] => items.map((item) => ({ id: item.id, transition: transition(item) }));

const expiryEvent = (ids: IdGenerator, at: string, actor: { actorUserId: string | null; apiKeyId: string | null }) =>
  (): ChangeProposalEventDraft => ({ id: ids.nextId(), ...actor, note: null, at });

type GroupActor = { actorUserId: string | null; apiKeyId: string | null };

const decideOpenGroup = (
  locked: ChangeProposalGroupWithItems,
  clock: Clock,
  ids: IdGenerator,
  actor: GroupActor,
  transition: (item: ChangeProposal, at: string) => ChangeProposalTransition,
): ChangeProposalGroupDecision => {
  const at = clock.nowIso();
  const status = changeProposalGroupStatus(locked.group, locked.items, at);
  if (locked.items.length > 0 && status === 'expired') return { kind: 'record_expiry', at, event: expiryEvent(ids, at, actor) };
  if (locked.items.length === 0 || status !== 'open') return { kind: 'refuse', at };
  return { kind: 'move', at, transitions: everyItem(locked.items, (item) => transition(item, at)) };
};

const firstInapplicable = (items: readonly ChangeProposal[]): ChangeProposal | undefined =>
  items.find((item) => !changeProposalApplicable(item));

const TENANT = 'tenant-acme';
const NOW = '2026-03-01T10:00:00.000Z';
const KEY_ID = 'key-l3-rollback';
const CREATED_AT = '2026-01-01T00:00:00.000Z';

const identity: Identity = {
  userId: 'user-issuer', email: 'issuer@example.test', name: 'Issuer', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
};

const key: ShopManagementKey = {
  id: KEY_ID, tenantId: TENANT, name: 'Course agent', keyHash: 'hash', scopes: ['shop:courses:read', 'shop:courses:write'], mode: 'propose',
  issuedByUserId: 'user-issuer', createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
};

const keyCtx: Ctx = { identity, capabilities: shopManagementKeyCapabilities(key), machineActor: { kind: 'shop_management_key', apiKeyId: KEY_ID, mode: 'propose' } };

const storedLesson: CourseLesson = { id: 'lesson-glaze', tenantId: TENANT, name: 'Glaze', isPreview: false, contents: [], legacyId: null, createdAt: CREATED_AT };

const storedModule: CourseModule = {
  id: 'module-firing', tenantId: TENANT, courseIds: [], title: 'Firing', prefix: 'Part 1', name: 'Part 1 - Firing', legacyId: null, createdAt: CREATED_AT,
  chapters: [{ id: 'chapter-firing', name: 'Kiln', contents: [{ id: 'content-glaze', name: 'Glaze', lessonId: 'lesson-glaze' }] }],
};

const thisRelease = () => {
  const state = emptyCatalogState();
  state.lessons.push(storedLesson);
  state.modules.push(storedModule);
  const store = createChangeProposalStoreFake([key]);
  const accounts = [{ userId: 'user-issuer', email: 'issuer@example.test', ownerOf: [TENANT] }];
  let sequence = 0;
  const refuse = () => { throw new Error('No storage call is expected'); };
  const deps = {
    changeProposalTransaction: createChangeProposalTransactionFake(state, store, { resolve: async () => ok('{}') }),
    changeProposals: store.repository,
    changeProposalGroups: store.groups,
    changeProposalEvents: store.events,
    shopManagementKeys: { listByTenant: async () => [key] },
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
  const stored = (id: string): ChangeProposal => storedChangeProposalSchema.parse(JSON.parse(JSON.stringify(store.proposals.find((proposal) => proposal.id === id))));
  const single = async (operation: 'lesson.update' | 'module.update', input: Record<string, unknown>): Promise<ChangeProposal> => {
    const submitted = await submitChangeProposal(keyCtx, { operation, input }, deps);
    if (!submitted.ok) throw new Error(submitted.error.message);
    return stored(submitted.value.id);
  };
  const renameGroup = async (): Promise<ChangeProposalGroupWithItems> => {
    const created = await createChangeProposalGroup(keyCtx, { title: 'Renames' }, deps);
    if (!created.ok) throw new Error(created.error.message);
    for (const [operation, input] of [
      ['lesson.create', { name: 'Clay' }],
      ['lesson.update', { id: storedLesson.id, name: 'Glazing' }],
      ['module.update', { id: storedModule.id, title: 'Kiln firing', prefix: null }],
    ] as const) {
      const joined = await submitGroupedChangeProposal(keyCtx, { groupId: created.value.id, operation, input }, deps);
      if (!joined.ok) throw new Error(`${operation}: ${joined.error.message}`);
    }
    const shown = await getChangeProposalGroup({ identity }, { id: created.value.id }, deps);
    if (!shown.ok) throw new Error(shown.error.message);
    return { group: { id: created.value.id, tenantId: TENANT, title: 'Renames', proposedByKeyId: KEY_ID, createdAt: NOW }, items: shown.value.items.map((item) => stored(item.id)) };
  };
  return {
    lessonRename: () => single('lesson.update', { id: storedLesson.id, name: 'Glazing' }),
    moduleRename: () => single('module.update', { id: storedModule.id, prefix: null }),
    renameGroup,
  };
};

const terminal = (status: 'rejected' | 'withdrawn', actor: GroupActor) => (_item: ChangeProposal, at: string): ChangeProposalTransition => ({
  status,
  decidedByUserId: actor.actorUserId,
  decidedAt: at,
  decisionNote: null,
  appliedResourceId: null,
  failureCode: null,
  failureMessage: null,
  event: { id: 'event', ...actor, note: null, at },
});

const clock = { nowIso: () => NOW };

const ids = { nextId: () => 'event-id' };

describe('build 9bd1e113 beside lesson and module renames', () => {
  it('reads every rename row, single or in a group, as pending with the copied reader, and the copied registry knows the lesson and module kinds but neither rename operation', async () => {
    const release = thisRelease();
    const rows = [await release.lessonRename(), await release.moduleRename(), ...(await release.renameGroup()).items];
    expect(rows.map((row) => ({ operation: row.operation, kind: row.target.kind, status: changeProposalDisplayStatusSchema.parse(changeProposalDisplayStatus(row, NOW)) }))).toEqual([
      { operation: 'lesson.update', kind: 'lesson', status: 'pending' },
      { operation: 'module.update', kind: 'module', status: 'pending' },
      { operation: 'lesson.create', kind: 'lesson', status: 'pending' },
      { operation: 'lesson.update', kind: 'lesson', status: 'pending' },
      { operation: 'module.update', kind: 'module', status: 'pending' },
    ]);
    for (const row of rows.filter((entry) => entry.operation !== 'lesson.create')) {
      expect(registeredChangeProposalOperation(row.operation)).toBeNull();
      expect(changeProposalTargetKindSchema.safeParse(row.target.kind).success).toBe(true);
      expect(changeProposalNotApplicableNote(row)).toBe(`This release does not know the operation "${row.operation}", so the proposal cannot be applied; nothing was changed`);
    }
    expect(rows.map((row) => row.target)).toEqual([
      { kind: 'lesson', id: storedLesson.id },
      { kind: 'module', id: storedModule.id },
      { kind: 'lesson', id: null },
      { kind: 'lesson', id: storedLesson.id },
      { kind: 'module', id: storedModule.id },
    ]);
  });

  it('moves a pending single rename row to rejected with the copied single decision, and an open group that holds renames to rejected or withdrawn with the copied group decision', async () => {
    const release = thisRelease();
    const owner = { actorUserId: 'user-owner', apiKeyId: null };
    for (const row of [await release.lessonRename(), await release.moduleRename()]) {
      expect(decideSingleProposal(row, { ids, clock }, owner, (at) => terminal('rejected', owner)(row, at)), row.operation).toMatchObject({ kind: 'move', transition: { status: 'rejected' } });
    }
    const group = await release.renameGroup();
    expect(changeProposalGroupStatusSchema.parse(changeProposalGroupStatus(group.group, group.items, NOW))).toBe('open');
    for (const [status, actor] of [['rejected', owner], ['withdrawn', { actorUserId: null, apiKeyId: KEY_ID }]] as const) {
      const decision = decideOpenGroup(group, clock, ids, actor, terminal(status, actor));
      expect(decision.kind).toBe('move');
      expect(decision.kind === 'move' ? decision.transitions.map((entry) => entry.transition.status) : []).toEqual([status, status, status]);
    }
  });

  it('finds the lesson rename the first item of a group that does not apply, after an applicable new lesson, and finds a single module rename one that does not apply', async () => {
    const release = thisRelease();
    const group = await release.renameGroup();
    const [created, renamed] = group.items;
    expect(created === undefined ? undefined : changeProposalNotApplicableNote(created)).toBeNull();
    expect(firstInapplicable(group.items)?.id).toBe(renamed?.id);
    expect(firstInapplicable([await release.moduleRename()])?.operation).toBe('module.update');
  });
});
