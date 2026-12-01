// Build a4a2e295, the release before the course shells and the rollback target this test checks. The literal copies were taken
// from build d5857f06, leaving out only `export` and comments. The files they come from, core/domain/shop-management-key.ts,
// core/domain/change-proposal.ts, core/domain/change-proposal-group.ts, core/domain/commerce.ts,
// core/contract/change-proposals.ts and core/server/usecases/change-proposal-groups.ts, are unchanged from d5857f06 in
// a4a2e295, so they are literal copies of a4a2e295 too and must never follow the live code. Production release d48eaaa1,
// which carries a4a2e295, also changes core/domain/shop-management-key.ts by the purchase-smoke purpose alone; the copies
// leave that purpose out, as it adds no scope and maps no scope to capabilities. The copies are: every declaration from
// shopManagementScopeSchema to checkChangeProposalReferences, firstInapplicable, and every declaration from
// priceKindSchema to changeProposalRejectOutputSchema. Not copies: ApprovalOutcome, with a `runs` outcome the build does
// not have; applyLockedProposalUntilTheTargetLock, a model of that build's approval step up to its target lock, in which a
// callback stands in for the target lock; groupApprovalUntilReplay, a model of that build's choice between ending a group
// stale and replaying its items; parseProposal; and inBuildFormat, a model of the build's owner view of a course proposal:
// this branch's view without targetCourse and with no target label.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { changeProposals, courses, products, tenantAdmins, tenants, user } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { err, ok, validation, type AppError, type Capability, type Identity, type Result, type ShopManagementScope as LiveShopManagementScope } from '#core/domain/index.js';
import {
  createChangeProposalGroup,
  createShopManagementKey,
  getChangeProposalGroup,
  listChangeProposals,
  listShopManagementKeys,
  rejectChangeProposal,
  revokeShopManagementKey,
  shopManagementKeyCapabilities,
  submitChangeProposal,
  submitGroupedChangeProposal,
  type Ctx,
} from '#core/server/index.js';

import { createDeps } from '../apps/server/src/composition.js';
import { envSchema } from '../apps/server/src/env.js';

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

const scopeRefusedInProposeMode = (scope: ShopManagementScope): boolean =>
  SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE.some((refused) => refused === scope);

const readScopeRequiredInProposeMode: Partial<Record<ShopManagementScope, ShopManagementScope>> = {
  'shop:catalog:write': 'shop:catalog:read',
  'shop:settings:write': 'shop:settings:read',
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
  if (input.mode !== 'propose') return;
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

const changeProposalTargetKindSchema = z.enum(['product', 'price', 'sales-link', 'settings']);

type ChangeProposalTargetKind = z.output<typeof changeProposalTargetKindSchema>;

const knownChangeProposalTargetKind = (kind: string): ChangeProposalTargetKind | null => {
  const known = changeProposalTargetKindSchema.safeParse(kind);
  return known.success ? known.data : null;
};

type ChangeProposalFamily = 'catalog' | 'settings' | 'integrations';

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
] as const satisfies readonly ChangeProposalOperationDefinition[];

const CHANGE_PROPOSAL_FILE_OPERATION_DEFINITIONS = [
  { operation: 'download.add', family: 'catalog', targetKind: 'product' },
  { operation: 'download.replace', family: 'catalog', targetKind: 'product' },
  { operation: 'download.remove', family: 'catalog', targetKind: 'product' },
] as const satisfies readonly ChangeProposalOperationDefinition[];

const REGISTERED_OPERATION_DEFINITIONS: readonly ChangeProposalOperationDefinition[] = [
  ...CHANGE_PROPOSAL_OPERATION_DEFINITIONS,
  ...CHANGE_PROPOSAL_FILE_OPERATION_DEFINITIONS,
];

type ChangeProposalOperationName = (typeof CHANGE_PROPOSAL_OPERATION_DEFINITIONS)[number]['operation'];

type ChangeProposalFileOperationName = (typeof CHANGE_PROPOSAL_FILE_OPERATION_DEFINITIONS)[number]['operation'];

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

const registeredChangeProposalOperationSchema = z.enum([
  ...changeProposalOperationSchema.options,
  ...changeProposalFileOperationSchema.options,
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

type ChangeProposal = z.output<typeof storedChangeProposalSchema>;

const changeProposalExpired = (proposal: Pick<ChangeProposal, 'status' | 'expiresAt'>, now: string): boolean =>
  proposal.status === 'pending' && Date.parse(proposal.expiresAt) <= Date.parse(now);

type ChangeProposalReferenceKind = 'product' | 'price' | 'sales-link';

const CHANGE_PROPOSAL_REFERENCE_PREFIX = '$proposal:';

const REFERENCE_LIKE_PREFIX = '$proposal';

const referenceIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

const changeProposalReference = (proposalId: string): string => `${CHANGE_PROPOSAL_REFERENCE_PREFIX}${proposalId}`;

const referencedProposalId = (value: string): string | null => {
  if (!value.startsWith(CHANGE_PROPOSAL_REFERENCE_PREFIX)) return null;
  const id = value.slice(CHANGE_PROPOSAL_REFERENCE_PREFIX.length);
  return referenceIdPattern.test(id) ? id : null;
};

interface ReferencePosition {
  field: string;
  list: boolean;
  kind: ChangeProposalReferenceKind;
}

const productId = (field: string): ReferencePosition => ({ field, list: false, kind: 'product' });

const REFERENCE_POSITIONS: Readonly<Record<RegisteredChangeProposalOperation, readonly ReferencePosition[]>> = {
  'product.create': [],
  'product.update': [productId('id')],
  'product.publish': [productId('id')],
  'product.unpublish': [productId('id')],
  'product.delete-draft': [productId('productId')],
  'price.create': [productId('productId')],
  'price.deactivate': [{ field: 'id', list: false, kind: 'price' }],
  'stock.enable': [productId('productId')],
  'stock.adjust': [productId('productId')],
  'stock.set-threshold': [productId('productId')],
  'sales-link.create': [{ field: 'productIds', list: true, kind: 'product' }],
  'sales-link.update': [{ field: 'id', list: false, kind: 'sales-link' }, { field: 'productIds', list: true, kind: 'product' }],
  'sales-link.delete': [{ field: 'id', list: false, kind: 'sales-link' }],
  'settings.update': [],
  'product.set-access': [productId('id')],
  'shipx.set-sender': [],
  'download.add': [productId('productId')],
  'download.replace': [productId('productId')],
  'download.remove': [productId('productId')],
};

const CREATED_KIND: Readonly<Partial<Record<RegisteredChangeProposalOperation, ChangeProposalReferenceKind>>> = {
  'product.create': 'product',
  'price.create': 'price',
  'sales-link.create': 'sales-link',
};

const changeProposalCreatedKind = (operation: string): ChangeProposalReferenceKind | null => {
  const known = registeredChangeProposalOperation(operation);
  return known === null ? null : CREATED_KIND[known] ?? null;
};

interface ReferenceUse {
  proposalId: string;
  kind: ChangeProposalReferenceKind;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

type InputPath = ReadonlyArray<string | number>;

const pathKey = (path: InputPath): string => JSON.stringify(path);

const pathLabel = (path: InputPath): string => path.map(String).join('.');

const positionPaths = (operation: RegisteredChangeProposalOperation, input: Record<string, unknown>): Map<string, ChangeProposalReferenceKind> => {
  const paths = new Map<string, ChangeProposalReferenceKind>();
  for (const position of REFERENCE_POSITIONS[operation]) {
    const value = input[position.field];
    if (!position.list) {
      paths.set(pathKey([position.field]), position.kind);
      continue;
    }
    if (Array.isArray(value)) value.forEach((_entry, index) => paths.set(pathKey([position.field, index]), position.kind));
  }
  return paths;
};

const referenceLikeStrings = (value: unknown, path: InputPath, found: Array<{ path: InputPath; value: string }>): void => {
  if (typeof value === 'string') {
    if (value.startsWith(REFERENCE_LIKE_PREFIX)) found.push({ path, value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => referenceLikeStrings(entry, [...path, index], found));
    return;
  }
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) referenceLikeStrings(entry, [...path, key], found);
  }
};

const referenceRefused = (message: string): Result<never, AppError> => err(validation(message));

const referenceUses = (operation: RegisteredChangeProposalOperation, input: unknown): Result<ReferenceUse[], AppError> => {
  if (!isRecord(input)) return ok([]);
  const positions = positionPaths(operation, input);
  const found: Array<{ path: InputPath; value: string }> = [];
  referenceLikeStrings(input, [], found);
  const uses: ReferenceUse[] = [];
  for (const { path, value } of found) {
    const kind = positions.get(pathKey(path));
    if (kind === undefined) {
      return referenceRefused(`"${pathLabel(path)}" cannot hold a proposal reference; a reference stands only where ${operation} takes the id of a product, price or sales link`);
    }
    const proposalId = referencedProposalId(value);
    if (proposalId === null) return referenceRefused(`"${pathLabel(path)}" is not a valid proposal reference; write ${CHANGE_PROPOSAL_REFERENCE_PREFIX}<proposal id>`);
    uses.push({ proposalId, kind });
  }
  return ok(uses);
};

const checkChangeProposalReferences = (
  operation: RegisteredChangeProposalOperation,
  input: unknown,
  earlierItems: readonly Pick<ChangeProposal, 'id' | 'operation'>[],
): Result<void, AppError> => {
  const uses = referenceUses(operation, input);
  if (!uses.ok) return uses;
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

const firstInapplicable = (items: readonly ChangeProposal[]): ChangeProposal | undefined =>
  items.find((item) => !changeProposalApplicable(item));

const priceKindSchema = z.enum(['one_time', 'recurring']);

const priceIntervalSchema = z.enum(['day', 'week', 'month', 'year']);

const changeProposalDisplayStatusSchema = z.enum([...changeProposalStatusSchema.options, 'expired']);

const changeProposalKeyStateSchema = z.enum(['active', 'expired', 'revoked', 'purged']);

const changeProposalIssuerSchema = z.object({
  issuerUserId: z.string(),
  issuerEmail: z.string().nullable(),
  issuerIsVerifiedOwner: z.boolean(),
  issuerIsFormerTeamMember: z.boolean(),
}).strict();

const changeProposalTargetPriceSchema = z.object({
  kind: priceKindSchema,
  interval: priceIntervalSchema.nullable(),
  intervalCount: z.number().int().min(1),
  amountCents: z.number().int().min(0),
  currency: z.string(),
}).strict();

const changeProposalProposedFileSchema = z.object({
  id: z.string(),
  available: z.boolean(),
  copiedFrom: z.object({
    productId: z.string(),
    productTitle: z.string().nullable(),
    versionNumber: z.number().int(),
  }).strict().nullable(),
}).strict();

const changeProposalAccessLabelSchema = z.object({ id: z.string(), title: z.string().nullable() }).strict();

const changeProposalAccessLabelsSchema = z.object({
  courses: z.array(changeProposalAccessLabelSchema),
  modules: z.array(changeProposalAccessLabelSchema),
  lessons: z.array(changeProposalAccessLabelSchema),
  archivedCourses: z.array(z.string()).optional(),
}).strict();

const changeProposalOwnerViewSchema = z.object({
  id: z.string(),
  groupId: z.string().nullable(),
  groupTitle: z.string().nullable(),
  groupPosition: z.number().int().nullable(),
  operation: changeProposalStoredOperationSchema,
  target: changeProposalStoredTargetSchema,
  targetLabel: z.string().nullable(),
  targetPrice: changeProposalTargetPriceSchema.nullable(),
  input: changeProposalInputSchema,
  effect: changeProposalEffectSchema,
  status: changeProposalDisplayStatusSchema,
  proposedBy: z.object({
    keyId: z.string(),
    keyName: z.string(),
    keyState: changeProposalKeyStateSchema,
  }).merge(changeProposalIssuerSchema).strict(),
  createdAt: z.string(),
  expiresAt: z.string(),
  decidedByUserId: z.string().nullable(),
  decidedByEmail: z.string().nullable(),
  decidedByIsFormerTeamMember: z.boolean(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
  appliedResourceId: z.string().nullable(),
  failureCode: z.string().nullable(),
  failureMessage: z.string().nullable(),
  proposedFiles: z.array(changeProposalProposedFileSchema).optional(),
  accessLabels: changeProposalAccessLabelsSchema.optional(),
}).strict();

const changeProposalOwnerPageSchema = z.object({
  proposals: z.array(changeProposalOwnerViewSchema),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
}).strict();

const changeProposalsListOutputSchema = changeProposalOwnerPageSchema;

const changeProposalRejectOutputSchema = z.object({ proposal: changeProposalOwnerViewSchema });

type ApprovalOutcome = { status: 'expired'; at: string } | { status: 'stale'; note: string | null; at: string } | { status: 'runs' };

const applyLockedProposalUntilTheTargetLock = (
  proposal: ChangeProposal,
  afterProposalLock: string,
  earlier: readonly ChangeProposal[] | null,
  lockTarget: (known: RegisteredChangeProposalOperation) => ApprovalOutcome,
): ApprovalOutcome => {
  if (changeProposalExpired(proposal, afterProposalLock)) return { status: 'expired', at: afterProposalLock };
  const notApplicable = changeProposalNotApplicableNote(proposal);
  const known = registeredChangeProposalOperation(proposal.operation);
  if (notApplicable !== null || known === null) return { status: 'stale', note: notApplicable, at: afterProposalLock };
  if (earlier !== null && !checkChangeProposalReferences(known, proposal.input, earlier).ok) return { status: 'stale', note: null, at: afterProposalLock };
  return lockTarget(known);
};

type ChangeProposalRow = typeof changeProposals.$inferSelect;

const parseProposal = (row: ChangeProposalRow): ChangeProposal => storedChangeProposalSchema.parse({
  id: row.id,
  tenantId: row.tenantId,
  groupId: row.groupId,
  groupPosition: row.groupPosition,
  operation: row.operation,
  input: row.input,
  effect: row.effect,
  target: { kind: row.targetKind, id: row.targetId },
  status: row.status,
  proposedByKeyId: row.proposedByKeyId,
  proposedByKeyName: row.proposedByKeyName,
  proposedByIssuerUserId: row.proposedByIssuerUserId,
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
  decidedByUserId: row.decidedByUserId,
  decidedAt: row.decidedAt,
  decisionNote: row.decisionNote,
  appliedResourceId: row.appliedResourceId,
  failureCode: row.failureCode,
  failureMessage: row.failureMessage,
});

const OWNER = 'user-c2a-rollback-owner';
const T0 = '2026-11-15T10:00:00.000Z';
const EXPIRES_AT = '2026-11-20T00:00:00.000Z';
const COURSE_SCOPES: LiveShopManagementScope[] = ['shop:catalog:read', 'shop:catalog:write', 'shop:courses:read', 'shop:courses:write'];

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let keyId = '';
let groupId = '';
const singles: string[] = [];

const owner: Ctx = {
  identity: {
    userId: OWNER, email: 'c2a-rollback-owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
    tenantId: 'acme', tenantSlug: 'acme', tenantName: 'Workspace', staffRole: 'owner', memberId: null, image: null,
    memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  } satisfies Identity,
};

const keyCtx = (): Ctx => ({
  identity: owner.identity,
  capabilities: shopManagementKeyCapabilities({ scopes: COURSE_SCOPES, mode: 'propose' }),
  machineActor: { kind: 'shop_management_key', apiKeyId: keyId, mode: 'propose' },
});

const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const storedRows = async (): Promise<ChangeProposal[]> => (await database.db.select().from(changeProposals)).map(parseProposal);

const neverLocks = (): ApprovalOutcome => { throw new Error('release a4a2e295 locked a target of an operation it does not know'); };

const groupApprovalUntilReplay = (
  items: readonly ChangeProposal[],
  afterLock: string,
  replay: (item: ChangeProposal) => ApprovalOutcome,
): ApprovalOutcome => {
  const notApplicable = firstInapplicable(items);
  if (notApplicable !== undefined) return { status: 'stale', note: changeProposalNotApplicableNote(notApplicable), at: afterLock };
  for (const item of items) {
    const outcome = replay(item);
    if (outcome.status !== 'runs') return outcome;
  }
  return { status: 'runs' };
};

const neverReplays = (item: ChangeProposal): ApprovalOutcome => {
  throw new Error(`release a4a2e295 replayed ${item.operation} of a group it cannot apply`);
};

let mixedGroupId = '';

beforeAll(async () => {
  database = await createTestDatabase(
    'together_c2a_rollback_a4a2e295_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres',
  );
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: 'http://localhost:48730', APP_BASE_DOMAIN: 'localhost',
    BETTER_AUTH_SECRET: 'c2a-rollback-test-secret-at-least-32-characters',
  }), { db: database.db, clock: { nowIso: () => T0 } });
  await database.db.insert(user).values({ id: OWNER, name: 'Owner', email: 'c2a-rollback-owner@example.test', emailVerified: true });
  await database.db.insert(tenants).values({ id: 'acme', slug: 'acme', name: 'Workspace', createdAt: T0 });
  await database.db.insert(tenantAdmins).values({ id: 'grant-acme', tenantId: 'acme', userId: OWNER, role: 'owner' });
  await database.db.insert(courses).values({ id: 'course-live', tenantId: 'acme', name: 'Live course', description: '', createdAt: T0 });
  await database.db.insert(products).values({
    id: 'product-guide', tenantId: 'acme', slug: 'guide', title: 'Field guide', type: 'digital_download', description: '', priceCents: 0, currency: 'EUR', createdAt: T0,
  });
  const created = unwrap(await createShopManagementKey(owner, { name: 'Course agent', scopes: COURSE_SCOPES, expiresAt: EXPIRES_AT, mode: 'propose' }, deps));
  keyId = created.apiKey.id;
  singles.push(unwrap(await submitChangeProposal(keyCtx(), { operation: 'course.create', input: { name: 'Field course' } }, deps)).id);
  singles.push(unwrap(await submitChangeProposal(keyCtx(), { operation: 'course.update', input: { id: 'course-live', name: 'Live course, renamed' } }, deps)).id);
  groupId = unwrap(await createChangeProposalGroup(keyCtx(), { title: 'Course launch' }, deps)).id;
  const first = unwrap(await submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'course.create', input: { name: 'Grouped course' } }, deps));
  const reference = `$proposal:${first.items[0]?.id ?? ''}`;
  for (const [operation, input] of [
    ['product.create', { title: 'Course pack', slug: 'course-pack', type: 'digital_download', priceCents: 0, currency: 'EUR', accessItems: [{ level: 'course', courseId: reference }] }],
    ['product.set-access', { id: 'product-guide', accessItems: [{ level: 'course', courseId: reference }] }],
  ] as const) {
    unwrap(await submitGroupedChangeProposal(keyCtx(), { groupId, operation, input }, deps));
  }
  mixedGroupId = unwrap(await createChangeProposalGroup(keyCtx(), { title: 'Guide and course' }, deps)).id;
  unwrap(await submitGroupedChangeProposal(keyCtx(), { groupId: mixedGroupId, operation: 'product.update', input: { id: 'product-guide', title: 'Field guide, second edition' } }, deps));
  unwrap(await submitGroupedChangeProposal(keyCtx(), { groupId: mixedGroupId, operation: 'course.create', input: { name: 'Second course' } }, deps));
}, 120_000);

afterAll(async () => { await database?.close(); });

describe('release a4a2e295 beside a key holding shop:courses:write', () => {
  it('reads the stored key with the copied key schema, the scopes exactly as stored, and parses this branch\'s key list with the copied public schema', async () => {
    const [row] = await database.db.query.shopManagementKeys.findMany();
    expect(shopManagementKeySchema.parse(row).scopes).toEqual(COURSE_SCOPES);
    const listed = z.array(shopManagementKeyPublicSchema).parse(unwrap(await listShopManagementKeys(owner, deps)));
    expect(listed.map((key) => ({ id: key.id, scopes: key.scopes }))).toEqual([{ id: keyId, scopes: COURSE_SCOPES }]);
  });

  it('gives the scope no capability under the copied scope-to-capability mapping in either mode, so a key holding it proposes no course there', () => {
    expect(isKnownShopManagementScope('shop:courses:write')).toBe(false);
    expect(shopManagementCapabilities(['shop:courses:write'], 'direct')).toEqual([]);
    expect(shopManagementCapabilities(['shop:courses:write'], 'propose')).toEqual(['proposal:own:manage']);
    const granted: readonly Capability[] = shopManagementCapabilities(COURSE_SCOPES, 'propose');
    expect(granted).toEqual(shopManagementCapabilities(COURSE_SCOPES.filter((scope) => scope !== 'shop:courses:write'), 'propose'));
    expect(granted).not.toContain('proposal:submit:courses');
  });

  it('refuses to issue a key with the scope in either mode under the copied creation schema', () => {
    for (const mode of ['direct', 'propose'] as const) {
      expect(createShopManagementKeyInputSchema.safeParse({ name: 'Courses', scopes: ['shop:courses:read', 'shop:courses:write'], expiresAt: EXPIRES_AT, mode }).success).toBe(false);
    }
  });

  it('keeps the scope as stored on a revoked key, read with the copied key schema', async () => {
    const revocable = unwrap(await createShopManagementKey(owner, { name: 'Course agent to revoke', scopes: COURSE_SCOPES, expiresAt: EXPIRES_AT, mode: 'propose' }, deps));
    unwrap(await revokeShopManagementKey(owner, { id: revocable.apiKey.id }, deps));
    const row = (await database.db.query.shopManagementKeys.findMany()).find((candidate) => candidate.id === revocable.apiKey.id);
    expect(shopManagementKeySchema.parse(row)).toMatchObject({ scopes: COURSE_SCOPES, revokedAt: T0 });
  });
});

describe('release a4a2e295 beside course proposals', () => {
  it('reads every stored course proposal with the copied stored schema and knows neither its operation nor its target kind under the copied registries', async () => {
    const rows = (await storedRows()).filter((row) => row.operation.startsWith('course.'));
    expect(rows.map((row) => [row.operation, row.target.kind]).sort()).toEqual([['course.create', 'course'], ['course.create', 'course'], ['course.create', 'course'], ['course.update', 'course']]);
    for (const row of rows) expect(registeredChangeProposalOperation(row.operation)).toBeNull();
    expect(knownChangeProposalTargetKind('course')).toBeNull();
  });

  it('ends the approval of a single course proposal stale with the copied unknown-operation note in the model of the approval step, before any course or target lock', async () => {
    const rows = await storedRows();
    for (const id of singles) {
      const row = rows.find((candidate) => candidate.id === id);
      if (row === undefined) throw new Error(`No stored proposal ${id}`);
      expect(applyLockedProposalUntilTheTargetLock(row, T0, null, neverLocks)).toEqual({
        status: 'stale', note: `This release does not know the operation "${row.operation}", so the proposal cannot be applied; nothing was changed`, at: T0,
      });
    }
  });

  it('stops a group holding a course item at that item in the model of the approval step, before any course or target lock, so none of its items applies', async () => {
    const items = (await storedRows()).filter((row) => row.groupId === groupId).sort((left, right) => (left.groupPosition ?? 0) - (right.groupPosition ?? 0));
    expect(items.map((item) => item.operation)).toEqual(['course.create', 'product.create', 'product.set-access']);
    expect(firstInapplicable(items)?.id).toBe(items[0]?.id);
    const outcomes: ApprovalOutcome[] = [];
    for (const [index, item] of items.entries()) {
      const outcome = applyLockedProposalUntilTheTargetLock(item, T0, items.slice(0, index), () => ({ status: 'runs' }));
      outcomes.push(outcome);
      if (outcome.status !== 'runs') break;
    }
    expect(outcomes).toEqual([{ status: 'stale', note: 'This release does not know the operation "course.create", so the proposal cannot be applied; nothing was changed', at: T0 }]);
  });

  it('stops a group whose known catalogue item comes before the course item at the copied applicability decision, before replaying the earlier item', async () => {
    const items = (await storedRows()).filter((row) => row.groupId === mixedGroupId).sort((left, right) => (left.groupPosition ?? 0) - (right.groupPosition ?? 0));
    expect(items.map((item) => item.operation)).toEqual(['product.update', 'course.create']);
    const [known] = items;
    if (known === undefined) throw new Error('No known item');
    expect(applyLockedProposalUntilTheTargetLock(known, T0, [], () => ({ status: 'runs' }))).toEqual({ status: 'runs' });
    expect(firstInapplicable(items)?.id).toBe(items[1]?.id);
    expect(groupApprovalUntilReplay(items, T0, neverReplays)).toEqual({
      status: 'stale', note: 'This release does not know the operation "course.create", so the proposal cannot be applied; nothing was changed', at: T0,
    });
    expect((await database.db.select().from(products)).find((row) => row.id === 'product-guide')?.title).toBe('Field guide');
  });

  it('ends a product item that names a created course stale under the copied reference check, whose positions do not hold that path', async () => {
    const items = (await storedRows()).filter((row) => row.groupId === groupId).sort((left, right) => (left.groupPosition ?? 0) - (right.groupPosition ?? 0));
    for (const [index, item] of items.entries()) {
      if (index === 0) continue;
      const earlier = items.slice(0, index);
      expect(changeProposalApplicable(item), item.operation).toBe(true);
      const known = registeredChangeProposalOperation(item.operation);
      if (known === null) throw new Error(item.operation);
      expect(checkChangeProposalReferences(known, item.input, earlier)).toMatchObject({ ok: false, error: { code: 'validation' } });
      expect(applyLockedProposalUntilTheTargetLock(item, T0, earlier, neverLocks)).toEqual({ status: 'stale', note: null, at: T0 });
    }
  });

  const singleViews = async () => {
    const page = unwrap(await listChangeProposals(owner, { status: 'pending' }, deps));
    return singles.map((id) => {
      const view = page.proposals.find((candidate) => candidate.id === id);
      if (view === undefined) throw new Error(`No listed proposal ${id}`);
      return view;
    });
  };

  const inBuildFormat = (view: object) => ({
    ...Object.fromEntries(Object.entries(view).filter(([field]) => field !== 'targetCourse')),
    targetLabel: null,
  });

  it('reads both single course operations, in the answer shape of build a4a2e295, with the copied owner list and rejection schemas', async () => {
    const views = (await singleViews()).map(inBuildFormat);
    const listed = changeProposalsListOutputSchema.parse({ proposals: views, nextCursor: null, hasMore: false });
    expect(listed.proposals.map((view) => [view.operation, view.target.kind, view.targetLabel])).toEqual([
      ['course.create', 'course', null], ['course.update', 'course', null],
    ]);
    for (const view of views) {
      expect(changeProposalRejectOutputSchema.parse({ proposal: { ...view, status: 'rejected', decidedByUserId: OWNER, decidedAt: T0 } }).proposal.status).toBe('rejected');
    }
  });

  it('refuses an owner answer of this branch that carries targetCourse under the strict owner view schema of build a4a2e295, so clients update first', async () => {
    const rename = (await singleViews())[1];
    expect(rename).toMatchObject({ operation: 'course.update', targetCourse: { publiclyVisible: false, archived: false } });
    expect(changeProposalOwnerViewSchema.safeParse(rename).success).toBe(false);
    expect(changeProposalOwnerViewSchema.safeParse(inBuildFormat(rename ?? {})).success).toBe(true);
    expect(changeProposalsListOutputSchema.safeParse({ proposals: [rename], nextCursor: null, hasMore: false }).success).toBe(false);
  });

  it('leaves pending course proposals listed in the group and both singles rejectable through this branch\'s use-cases, their rows still read by the copied stored schema', async () => {
    const shown = unwrap(await getChangeProposalGroup(owner, { id: groupId }, deps));
    expect(shown.items.map((item) => item.operation)).toEqual(['course.create', 'product.create', 'product.set-access']);
    for (const [index, operation] of (['course.create', 'course.update'] as const).entries()) {
      expect(unwrap(await rejectChangeProposal(owner, { id: singles[index] ?? '', note: null }, deps))).toMatchObject({ status: 'rejected', operation });
    }
    const rows = await storedRows();
    expect(singles.map((id) => rows.find((row) => row.id === id)?.status)).toEqual(['rejected', 'rejected']);
  });
});
