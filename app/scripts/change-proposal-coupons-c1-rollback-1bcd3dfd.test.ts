// Literal copies of build 1bcd3dfd, the release before the coupon scopes, without `export` and comments: the scope, key and capability code of
// core/domain/shop-management-key.ts; the target kinds, operation registry, stored proposal reader and statuses of core/domain/change-proposal.ts;
// decideSingleProposal of core/server/usecases/change-proposals.ts with the shapes core/server/ports.ts declares beside it, ChangeProposalTransition
// copied as a shape; applyLockedProposal and GroupContext of core/server/usecases/change-proposal-apply.ts, whose helpers past its not-applicable
// return are fakes that throw; ownerSessionTenant of core/server/owner-session.ts and the revocation of core/server/usecases/shop-management-keys.ts.
// They must never follow the live code.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  appError,
  changeProposalStoredRenameFits,
  describesTheRequest,
  err,
  forbidden,
  notFound,
  ok,
  toShopManagementKeyPublic,
  type AppError,
  type Capability,
  type ChangeProposalInput,
  type Identity,
  type Product,
  type Result,
  type ShopManagementKey as LiveShopManagementKey,
  type ShopManagementKeyEvent,
  type ShopManagementKeyPublic,
  type ShopManagementKeysSwitch,
} from '#core/domain/index.js';
import type { ApprovalOutcome } from '#core/server/change-proposal-access.js';
import {
  authorizeTenant,
  changeProposalTouchedFieldsMoved,
  releaseQuarantinedImages,
  releaseStagedFiles,
  sameChangeProposalEffect,
  shopManagementKeyCapabilities,
  submitChangeProposal,
  type ApiKeyCrypto,
  type ChangeProposalFileReleaseDeps,
  type ChangeProposalImageReleaseDeps,
  type ChangeProposalProposer,
  type ChangeProposalRunDeps,
  type ChangeProposalTransactionScope,
  type ChangeProposalWithdrawal,
  type Ctx,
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

const shopManagementScopeSchema = z.enum([
  'shop:catalog:read',
  'shop:catalog:write',
  'shop:orders:read',
  'shop:fulfilment:write',
  'shop:settings:read',
  'shop:settings:write',
  'shop:integrations:read',
  'shop:integrations:write',
  'shop:courses:read',
  'shop:courses:write',
]);

type ShopManagementScope = z.output<typeof shopManagementScopeSchema>;

const isKnownShopManagementScope = (scope: string): scope is ShopManagementScope =>
  shopManagementScopeSchema.safeParse(scope).success;

const storedShopManagementScopeSchema = z.string().min(1);

const shopManagementKeyModeSchema = z.enum(['direct', 'propose']);

type ShopManagementKeyMode = z.output<typeof shopManagementKeyModeSchema>;

const SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE = [
  'shop:fulfilment:write',
] as const satisfies readonly ShopManagementScope[];

const SHOP_MANAGEMENT_SCOPE_PAIRS_REFUSED_IN_PROPOSE_MODE = [
  ['shop:integrations:read', 'shop:integrations:write'],
] as const satisfies ReadonlyArray<readonly [ShopManagementScope, ShopManagementScope]>;

const SHOP_MANAGEMENT_SCOPES_REFUSED_IN_DIRECT_MODE = [
  'shop:courses:write',
] as const satisfies readonly ShopManagementScope[];

const scopeRefusedInProposeMode = (scope: ShopManagementScope): boolean =>
  SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE.some((refused) => refused === scope);

const shopManagementScopeRefusedInDirectMode = (scope: string): boolean =>
  SHOP_MANAGEMENT_SCOPES_REFUSED_IN_DIRECT_MODE.some((refused) => refused === scope);

const readScopeRequiredInProposeMode: Partial<Record<ShopManagementScope, ShopManagementScope>> = {
  'shop:catalog:write': 'shop:catalog:read',
  'shop:settings:write': 'shop:settings:read',
  'shop:courses:write': 'shop:courses:read',
};

const shopManagementKeySchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  name: z.string(),
  keyHash: z.string().min(1),
  scopes: z.array(storedShopManagementScopeSchema).min(1),
  mode: shopManagementKeyModeSchema,
  issuedByUserId: z.string().min(1),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable(),
});

const shopManagementKeyPublicSchema = shopManagementKeySchema.omit({ keyHash: true });

const createShopManagementKeyInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(shopManagementScopeSchema).min(1),
  expiresAt: z.string().datetime(),
  mode: shopManagementKeyModeSchema.default('direct'),
}).strict().superRefine((input, context) => {
  if (input.mode === 'direct') {
    input.scopes.forEach((scope, index) => {
      if (shopManagementScopeRefusedInDirectMode(scope)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['scopes', index],
          message: `${scope} cannot be granted to a direct-mode key`,
        });
      }
    });
    return;
  }
  input.scopes.forEach((scope, index) => {
    if (scopeRefusedInProposeMode(scope)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scopes', index],
        message: `${scope} cannot be granted to a propose-mode key`,
      });
    }
    const readScope = readScopeRequiredInProposeMode[scope];
    if (readScope !== undefined && !input.scopes.includes(readScope)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scopes', index],
        message: `${scope} on a propose-mode key needs ${readScope} as well`,
      });
    }
  });
  for (const [first, second] of SHOP_MANAGEMENT_SCOPE_PAIRS_REFUSED_IN_PROPOSE_MODE) {
    if (input.scopes.includes(first) && input.scopes.includes(second)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scopes', input.scopes.indexOf(second)],
        message: `${first} and ${second} cannot be granted together to a propose-mode key: ${second} reads the sender through its own narrow read, and ${first} would add secret names and masked previews`,
      });
    }
  }
});

const capabilitiesByShopManagementScope: Record<ShopManagementScope, readonly Capability[]> = {
  'shop:catalog:read': ['product:read', 'product:price:read'],
  'shop:catalog:write': ['product:write', 'product:price:write', 'product:publish'],
  'shop:orders:read': ['order:read', 'order:export'],
  'shop:fulfilment:write': ['order:write'],
  'shop:settings:read': ['tenant:settings:read'],
  'shop:settings:write': ['tenant:settings:write'],
  'shop:integrations:read': ['tenant:secret:read'],
  'shop:integrations:write': ['tenant:secret:write'],
  'shop:courses:read': ['course:catalog:read'],
  'shop:courses:write': [],
};

const proposeModeCapabilitiesByShopManagementScope: Record<ShopManagementScope, readonly Capability[]> = {
  'shop:catalog:read': ['product:read', 'product:price:read'],
  'shop:catalog:write': ['proposal:submit:catalog', 'proposal:asset:upload'],
  'shop:orders:read': ['order:read', 'order:export'],
  'shop:fulfilment:write': [],
  'shop:settings:read': ['tenant:settings:read'],
  'shop:settings:write': ['proposal:submit:settings', 'proposal:asset:upload'],
  'shop:integrations:read': ['tenant:secret:read'],
  'shop:integrations:write': ['proposal:submit:integrations', 'integration:settings:read'],
  'shop:courses:read': ['course:catalog:read'],
  'shop:courses:write': ['proposal:submit:courses'],
};

const capabilitiesByShopManagementKeyMode: Record<ShopManagementKeyMode, Record<ShopManagementScope, readonly Capability[]>> = {
  direct: capabilitiesByShopManagementScope,
  propose: proposeModeCapabilitiesByShopManagementScope,
};

const scopeIndependentCapabilitiesByMode: Record<ShopManagementKeyMode, readonly Capability[]> = {
  direct: [],
  propose: ['proposal:own:manage'],
};

const shopManagementCapabilities = (
  scopes: readonly string[],
  mode: ShopManagementKeyMode,
): readonly Capability[] =>
  [...new Set([
    ...scopes.filter(isKnownShopManagementScope).flatMap((scope) => capabilitiesByShopManagementKeyMode[mode][scope]),
    ...scopeIndependentCapabilitiesByMode[mode],
  ])];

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
  { operation: 'lesson.update', family: 'courses', targetKind: 'lesson' },
  { operation: 'module.update', family: 'courses', targetKind: 'module' },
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

type ChangeProposalGroupReferences = ReturnType<typeof changeProposalGroupReferences>;

interface GroupContext {
  keyId: string;
  earlier: readonly ChangeProposal[];
  references: ChangeProposalGroupReferences;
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
  if (changeProposalTouchedFieldsMoved(proposal.effect, before, operation.comparable)) return { status: 'stale', note: null, at };
  const effectChanged = appError('conflict', 'The live state changed since this change was proposed');
  const applied = await scope.savepoint(async (nested) => {
    const ran = await operation.run(ctx, nested, deps, { keyId: proposal.proposedByKeyId, stage, proposalId: proposal.id });
    if (!ran.ok) return ran;
    recordCreated(itemContext, ran.value);
    const after = storedForm(operation, itemContext, await operation.snapshotAfter(nested.repositories, tenantId, ran.value ?? operation.target.id));
    return sameChangeProposalEffect(operation.effect(before, after), proposal.effect, operation.comparable) ? ran : err(effectChanged);
  });
  if (applied.ok) return { status: 'applied', appliedResourceId: applied.value, at };
  if (applied.error === effectChanged) return { status: 'stale', note: null, at };
  return describesTheRequest(applied.error) ? { status: 'failed', error: applied.error, at } : { status: 'aborted', error: applied.error };
};

const ownerSessionTenant = (
  ctx: Ctx,
  tenant: Result<string, AppError>,
  refusal: string,
): Result<string, AppError> => {
  if (!tenant.ok) return tenant;
  const realOwnerSession = ctx.identity.staffRole === 'owner'
    && ctx.identity.emailVerified
    && ctx.impersonation === undefined
    && ctx.capabilities === undefined
    && ctx.machineActor === undefined;
  return realOwnerSession ? tenant : err(forbidden(refusal));
};

interface ShopManagementKeyDeps {
  shopManagementKeys: ShopManagementKeyRepository;
  apiKeyCrypto: ApiKeyCrypto;
  ids: IdGenerator;
  clock: Clock;
  shopManagementKeysSwitch: ShopManagementKeysSwitch;
}

const keyOwnerSession = (ctx: Ctx, tenant: Result<string, AppError>): Result<string, AppError> =>
  ownerSessionTenant(ctx, tenant, 'Shop management keys require a verified owner session');

const lifecycleEvent = (
  ctx: Ctx,
  tenantId: string,
  kind: 'created' | 'revoked' | 'purged',
  apiKeyId: string,
  deps: Pick<ShopManagementKeyDeps, 'ids' | 'clock'>,
): ShopManagementKeyEvent => ({
  id: deps.ids.nextId(),
  tenantId,
  apiKeyId,
  kind,
  actorUserId: ctx.identity.userId,
  method: null,
  route: null,
  resourceId: null,
  at: deps.clock.nowIso(),
});

const proposalWithdrawal = (
  ctx: Ctx,
  deps: Pick<ShopManagementKeyDeps, 'ids' | 'clock'>,
): ChangeProposalWithdrawal => ({
  at: deps.clock.nowIso(),
  actorUserId: ctx.identity.userId,
  nextEventId: () => deps.ids.nextId(),
});

const revokeShopManagementKey = async (
  ctx: Ctx,
  input: { id: string },
  deps: Pick<ShopManagementKeyDeps, 'shopManagementKeys' | 'ids' | 'clock'> & ChangeProposalImageReleaseDeps & ChangeProposalFileReleaseDeps,
): Promise<Result<ShopManagementKeyPublic, AppError>> => {
  const tenant = keyOwnerSession(ctx, authorizeTenant(ctx, 'api-key:write'));
  if (!tenant.ok) return tenant;
  const revoked = await deps.shopManagementKeys.revoke(
    tenant.value,
    input.id,
    deps.clock.nowIso(),
    lifecycleEvent(ctx, tenant.value, 'revoked', input.id, deps),
    proposalWithdrawal(ctx, deps),
  );
  if (!revoked) return err(notFound(`No active shop management key "${input.id}" in this tenant`));
  if (revoked.mode === 'propose') {
    await releaseQuarantinedImages(tenant.value, { kind: 'key', apiKeyId: revoked.id }, deps);
    await releaseStagedFiles(tenant.value, { kind: 'key', apiKeyId: revoked.id }, deps);
  }
  return ok(toShopManagementKeyPublic(revoked));
};

const TENANT = 'tenant-acme';
const NOW = '2026-03-01T10:00:00.000Z';
const KEY_ID = 'key-coupon-rollback';
const DIRECT_KEY_ID = 'key-coupon-rollback-direct';
const COUPON_SCOPES = ['shop:coupons:read', 'shop:coupons:write'];

const identity: Identity = {
  userId: 'user-issuer', email: 'issuer@example.test', name: 'Issuer', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
};

const issued = (id: string, scopes: LiveShopManagementKey['scopes'], mode: LiveShopManagementKey['mode']): LiveShopManagementKey => ({
  id, tenantId: TENANT, name: 'Coupon agent', keyHash: `hash-${id}`, scopes, mode,
  issuedByUserId: 'user-issuer', createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
});

const proposeKey = issued(KEY_ID, ['shop:catalog:read', 'shop:coupons:read', 'shop:coupons:write'], 'propose');

const directKey = issued(DIRECT_KEY_ID, ['shop:catalog:read', 'shop:coupons:read'], 'direct');

const keyCtx: Ctx = { identity, capabilities: shopManagementKeyCapabilities(proposeKey), machineActor: { kind: 'shop_management_key', apiKeyId: KEY_ID, mode: 'propose' } };

const mug: Product = {
  id: 'product-mug', tenantId: TENANT, type: 'physical', slug: 'mug', title: 'Mug', description: '', coverUrl: null,
  priceCents: 4_000, currency: 'PLN', published: true, visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup',
  accessItems: [], legacyId: null, createdAt: '2026-01-01T00:00:00.000Z', vatRate: null, vatExemptionBasis: null,
};

const thisRelease = async () => {
  const state = emptyCatalogState();
  state.products.push(mug);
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
  const rows: ChangeProposal[] = [];
  for (const input of [
    { code: 'spring10', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'one_time' },
    { code: 'mug-500', kind: 'amount', value: 500, currency: 'PLN', scope: { kind: 'products', productIds: [mug.id] }, appliesTo: 'both', recurringDuration: 'forever' },
  ]) {
    const submitted = await submitChangeProposal(keyCtx, { operation: 'coupon.create', input }, deps);
    if (!submitted.ok) throw new Error(submitted.error.message);
    rows.push(storedChangeProposalSchema.parse(JSON.parse(JSON.stringify(store.proposals.find((proposal) => proposal.id === submitted.value.id)))));
  }
  expect(state.coupons).toEqual([]);
  return { rows, deps, state };
};

const recording = <T extends object>(target: T, reached: string[]): T =>
  new Proxy(target, { get: (object, property, receiver) => { reached.push(String(property)); return Reflect.get(object, property, receiver); } });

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

describe('build 1bcd3dfd beside the coupon scopes and coupon proposals', () => {
  it('reads a key issued with the coupon scopes, in either mode, with the copied key and public schemas, the scopes exactly as stored', () => {
    for (const key of [proposeKey, directKey]) {
      expect(shopManagementKeySchema.parse(key).scopes).toEqual(key.scopes);
      expect(shopManagementKeyPublicSchema.parse(toShopManagementKeyPublic(key)).scopes).toEqual(key.scopes);
      expect(shopManagementKeyPublicSchema.parse(toShopManagementKeyPublic({ ...key, revokedAt: NOW })).revokedAt).toBe(NOW);
    }
  });

  it('grants nothing for either coupon scope under the copied mapping, keeps exactly the grants of the known scopes beside them, and refuses to issue them', () => {
    for (const scope of COUPON_SCOPES) expect(isKnownShopManagementScope(scope), scope).toBe(false);
    for (const mode of ['direct', 'propose'] as const) {
      expect(shopManagementCapabilities(COUPON_SCOPES, mode)).toEqual(shopManagementCapabilities([], mode));
      for (const key of [proposeKey, directKey]) {
        expect(shopManagementCapabilities(key.scopes, mode)).toEqual(shopManagementCapabilities(['shop:catalog:read'], mode));
      }
      for (const scopes of [['shop:coupons:read'], ['shop:catalog:read', 'shop:coupons:read', 'shop:coupons:write']]) {
        expect(createShopManagementKeyInputSchema.safeParse({ name: 'Coupons', scopes, expiresAt: '2026-03-20T00:00:00.000Z', mode }).success).toBe(false);
      }
    }
  });

  it('reads each coupon proposal as pending with the copied reader, knows neither its operation nor its target kind, and gives it the note naming its operation', async () => {
    const { rows } = await thisRelease();
    expect(rows.map((row) => ({ operation: row.operation, target: row.target, status: changeProposalDisplayStatusSchema.parse(changeProposalDisplayStatus(row, NOW)) }))).toEqual([
      { operation: 'coupon.create', target: { kind: 'coupon', id: null }, status: 'pending' },
      { operation: 'coupon.create', target: { kind: 'coupon', id: null }, status: 'pending' },
    ]);
    for (const row of rows) {
      expect(registeredChangeProposalOperation(row.operation)).toBeNull();
      expect(changeProposalTargetKindSchema.safeParse(row.target.kind).success).toBe(false);
      expect(changeProposalApplicable(row)).toBe(false);
      expect(changeProposalNotApplicableNote(row)).toBe('This release does not know the operation "coupon.create", so the proposal cannot be applied; nothing was changed');
    }
  });

  it('moves a pending coupon proposal with the copied single decision, rejected by the owner or withdrawn by its key', async () => {
    const { rows: [row] } = await thisRelease();
    if (row === undefined) throw new Error('missing proposal');
    const deps = { ids: { nextId: () => 'event-id' }, clock: { nowIso: () => NOW } };
    for (const [status, actor] of [['rejected', { actorUserId: 'user-owner', apiKeyId: null }], ['withdrawn', { actorUserId: null, apiKeyId: KEY_ID }]] as const) {
      const decision = decideSingleProposal(row, deps, actor, terminal(status, actor));
      expect(decision.kind === 'move' ? decision.transition.status : decision.kind).toBe(status);
    }
  });

  it('closes the approval of a pending coupon proposal as stale with the note naming its operation, through the copied outcome, without touching the transaction scope', async () => {
    const { rows: [row], deps, state } = await thisRelease();
    if (row === undefined) throw new Error('missing proposal');
    const reached: string[] = [];
    const outcome = await deps.changeProposalTransaction.run(TENANT, async (scope) => ok(await applyLockedProposal(row, { identity }, recording(scope, reached), deps)));

    expect(outcome).toEqual({ ok: true, value: { status: 'stale', note: 'This release does not know the operation "coupon.create", so the proposal cannot be applied; nothing was changed', at: NOW } });
    expect(reached).toEqual([]);
    expect(state.coupons).toEqual([]);
  });

  it('revokes a propose-mode key holding the coupon scopes with the copied revocation, handing the repository one withdrawal and answering the scopes as stored', async () => {
    const { deps } = await thisRelease();
    const revocations: Array<{ id: string; revokedAt: string; event: ShopManagementKeyEvent; withdrawal: ChangeProposalWithdrawal }> = [];
    const shopManagementKeys: ShopManagementKeyRepository = {
      listByTenant: async () => [proposeKey],
      create: async () => undefined,
      findByHash: async () => null,
      revoke: async (_tenantId, id, revokedAt, event, withdrawal) => {
        revocations.push({ id, revokedAt, event, withdrawal });
        return id === proposeKey.id ? { ...proposeKey, revokedAt } : null;
      },
      purge: async () => 0,
    };

    const revoked = await revokeShopManagementKey({ identity }, { id: KEY_ID }, { ...deps, shopManagementKeys });

    if (!revoked.ok) throw new Error(revoked.error.message);
    expect(shopManagementKeyPublicSchema.parse(revoked.value)).toMatchObject({ id: KEY_ID, scopes: proposeKey.scopes, revokedAt: NOW });
    expect(revocations).toMatchObject([{ id: KEY_ID, revokedAt: NOW, event: { kind: 'revoked', apiKeyId: KEY_ID }, withdrawal: { at: NOW, actorUserId: identity.userId } }]);
  });
});
