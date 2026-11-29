// Literal copies of schemas and steps of release 883a763a, the release on production when the sender proposal was
// added. They prove what that release does with the keys and proposals this release stores, so they must stay as that
// release shipped them and never follow the live schema.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createContentHash } from '#adapters/crypto/content-hash.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSecretResolver } from '#adapters/crypto/tenant-secret-resolver.js';
import { createChangeProposalGroupRepository } from '#adapters/db/change-proposal-groups.js';
import { createQuarantinedImageRepository } from '#adapters/db/change-proposal-images.js';
import { createChangeProposalOwnerNotifier, createChangeProposalPeopleReader } from '#adapters/db/change-proposal-people.js';
import { createChangeProposalTransaction } from '#adapters/db/change-proposal-transaction.js';
import { createChangeProposalEventRepository, createChangeProposalRepository, createChangeProposalTargetLabelReader } from '#adapters/db/change-proposals.js';
import { createKeyDownloadFileRepository } from '#adapters/db/key-download-files.js';
import { createTenantSecretRepository } from '#adapters/db/repositories.js';
import { changeProposals, products, shopManagementKeys, tenants } from '#adapters/db/schema.js';
import { createShopManagementKeyRepository } from '#adapters/db/shop-management-keys.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import type { Identity, ShopManagementKey } from '#core/domain/index.js';
import {
  approveChangeProposal,
  createChangeProposalGroup,
  getChangeProposal,
  getChangeProposalGroup,
  getChangeProposalSummary,
  rejectChangeProposal,
  shopManagementKeyCapabilities,
  submitChangeProposal,
  submitGroupedChangeProposal,
  type Ctx,
} from '#core/server/index.js';
import { createObjectStorageFake } from '#core/server/testing/object-storage-fake.js';

const shopManagementScopeSchema = z.enum([
  'shop:catalog:read',
  'shop:catalog:write',
  'shop:orders:read',
  'shop:fulfilment:write',
  'shop:settings:read',
  'shop:settings:write',
  'shop:integrations:read',
  'shop:integrations:write',
]);

type ShopManagementScope = z.output<typeof shopManagementScopeSchema>;

const shopManagementKeyModeSchema = z.enum(['direct', 'propose']);

type ShopManagementKeyMode = z.output<typeof shopManagementKeyModeSchema>;

const SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE = [
  'shop:fulfilment:write',
  'shop:integrations:write',
] as const satisfies readonly ShopManagementScope[];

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
  scopes: z.array(shopManagementScopeSchema).min(1),
  mode: shopManagementKeyModeSchema,
  issuedByUserId: z.string().min(1),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable(),
});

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
});

const proposeModeCapabilitiesByShopManagementScope: Record<ShopManagementScope, readonly string[]> = {
  'shop:catalog:read': ['product:read', 'product:price:read'],
  'shop:catalog:write': ['proposal:submit:catalog', 'proposal:asset:upload'],
  'shop:orders:read': ['order:read', 'order:export'],
  'shop:fulfilment:write': [],
  'shop:settings:read': ['tenant:settings:read'],
  'shop:settings:write': ['proposal:submit:settings', 'proposal:asset:upload'],
  'shop:integrations:read': ['tenant:secret:read'],
  'shop:integrations:write': [],
};

const scopeIndependentCapabilitiesByMode: Record<ShopManagementKeyMode, readonly string[]> = {
  direct: [],
  propose: ['proposal:own:manage'],
};

const proposeModeCapabilities = (scopes: readonly ShopManagementScope[]): readonly string[] =>
  [...new Set([
    ...scopes.flatMap((scope) => proposeModeCapabilitiesByShopManagementScope[scope]),
    ...scopeIndependentCapabilitiesByMode.propose,
  ])];

const changeProposalTargetKindSchema = z.enum(['product', 'price', 'sales-link', 'settings']);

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
] as const;

const CHANGE_PROPOSAL_FILE_OPERATION_DEFINITIONS = [
  { operation: 'download.add', family: 'catalog', targetKind: 'product' },
  { operation: 'download.replace', family: 'catalog', targetKind: 'product' },
  { operation: 'download.remove', family: 'catalog', targetKind: 'product' },
] as const;

const REGISTERED_OPERATION_DEFINITIONS = [...CHANGE_PROPOSAL_OPERATION_DEFINITIONS, ...CHANGE_PROPOSAL_FILE_OPERATION_DEFINITIONS];

type RegisteredOperation = (typeof REGISTERED_OPERATION_DEFINITIONS)[number]['operation'];

const nonEmpty = <T extends string>(values: readonly T[]): [T, ...T[]] => {
  const [first, ...rest] = values;
  if (first === undefined) throw new Error('A change proposal enumeration needs at least one value');
  return [first, ...rest];
};

const registeredChangeProposalOperationSchema = z.enum(nonEmpty<RegisteredOperation>(REGISTERED_OPERATION_DEFINITIONS.map((definition) => definition.operation)));

const registeredChangeProposalOperation = (operation: string): RegisteredOperation | null => {
  const known = registeredChangeProposalOperationSchema.safeParse(operation);
  return known.success ? known.data : null;
};

const unknownChangeProposalOperationNote = (operation: string): string =>
  `This release does not know the operation "${operation}", so the proposal cannot be applied; nothing was changed`;

const changeProposalStoredOperationSchema = z.string()
  .max(64)
  .regex(/^[a-z]+(-[a-z]+)*[.][a-z]+(-[a-z]+)*$/);

const changeProposalStatusSchema = z.enum(['pending', 'applied', 'rejected', 'stale', 'withdrawn', 'failed']);

const changeProposalDisplayStatusSchema = z.enum([...changeProposalStatusSchema.options, 'expired']);

const changeProposalEventKindSchema = z.enum(['proposed', 'applied', 'rejected', 'stale', 'withdrawn', 'expired', 'apply_failed']);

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

const changeProposalEffectSchema = z.record(
  z.string().min(1),
  z.union([z.object({ before: jsonValueSchema, after: jsonValueSchema }).strict(), z.object({ delta: z.number().int() }).strict()]),
);

const changeProposalTimestampSchema = z.string().datetime({ precision: 3 });

const changeProposalIdentifierSchema = z.string().min(1).max(200);

const changeProposalTargetSchema = z.object({ kind: changeProposalTargetKindSchema, id: changeProposalIdentifierSchema.nullable() }).strict();

const changeProposalSchema = z.object({
  id: changeProposalIdentifierSchema,
  tenantId: z.string().min(1),
  groupId: changeProposalIdentifierSchema.nullable(),
  groupPosition: z.number().int().min(1).nullable(),
  operation: changeProposalStoredOperationSchema,
  input: changeProposalInputSchema,
  effect: changeProposalEffectSchema,
  target: changeProposalTargetSchema,
  status: changeProposalStatusSchema,
  proposedByKeyId: changeProposalIdentifierSchema,
  proposedByKeyName: z.string().min(1).max(120),
  proposedByIssuerUserId: z.string().min(1),
  createdAt: changeProposalTimestampSchema,
  expiresAt: changeProposalTimestampSchema,
  decidedByUserId: z.string().min(1).nullable(),
  decidedAt: changeProposalTimestampSchema.nullable(),
  decisionNote: z.string().max(500).nullable(),
  appliedResourceId: changeProposalIdentifierSchema.nullable(),
  failureCode: z.string().min(1).max(64).nullable(),
  failureMessage: z.string().max(2_000).nullable(),
}).strict().superRefine((proposal, context) => {
  if ((proposal.groupId === null) !== (proposal.groupPosition === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['groupPosition'], message: 'A group position needs a group and a group needs a position' });
  }
  const expectedKind = REGISTERED_OPERATION_DEFINITIONS.find((definition) => definition.operation === proposal.operation)?.targetKind;
  if (expectedKind !== undefined && proposal.target.kind !== expectedKind) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['target', 'kind'], message: `${proposal.operation} targets a ${String(expectedKind)}` });
  }
});

type ChangeProposal = z.output<typeof changeProposalSchema>;

const changeProposalExpired = (proposal: Pick<ChangeProposal, 'status' | 'expiresAt'>, now: string): boolean =>
  proposal.status === 'pending' && Date.parse(proposal.expiresAt) <= Date.parse(now);

const changeProposalGroupItemNote = (offending: Pick<ChangeProposal, 'id' | 'groupPosition'>): string =>
  `Not applied: item ${String(offending.groupPosition ?? 0)} (${offending.id}) of this group could not be applied, so nothing in the group was changed`;

type ApprovalOutcome = { status: 'expired'; at: string } | { status: 'stale'; note: string | null; at: string } | { status: 'runs' };

const applyLockedProposal = (proposal: ChangeProposal, afterProposalLock: string, lockTarget: () => ApprovalOutcome): ApprovalOutcome => {
  if (changeProposalExpired(proposal, afterProposalLock)) return { status: 'expired', at: afterProposalLock };
  const known = registeredChangeProposalOperation(proposal.operation);
  if (known === null) return { status: 'stale', note: unknownChangeProposalOperationNote(proposal.operation), at: afterProposalLock };
  return lockTarget();
};

const changeProposalKeyStateSchema = z.enum(['active', 'expired', 'revoked', 'purged']);

const changeProposalOwnerViewSchema = z.object({
  id: z.string(),
  groupId: z.string().nullable(),
  groupTitle: z.string().nullable(),
  groupPosition: z.number().int().nullable(),
  operation: changeProposalStoredOperationSchema,
  target: changeProposalTargetSchema,
  targetLabel: z.string().nullable(),
  targetPrice: z.object({
    kind: z.enum(['one_time', 'recurring']),
    interval: z.enum(['day', 'week', 'month', 'year']).nullable(),
    intervalCount: z.number().int().min(1),
    amountCents: z.number().int().min(0),
    currency: z.string(),
  }).strict().nullable(),
  input: changeProposalInputSchema,
  effect: changeProposalEffectSchema,
  status: changeProposalDisplayStatusSchema,
  proposedBy: z.object({
    keyId: z.string(),
    keyName: z.string(),
    keyState: changeProposalKeyStateSchema,
    issuerUserId: z.string(),
    issuerEmail: z.string().nullable(),
    issuerIsVerifiedOwner: z.boolean(),
    issuerIsFormerTeamMember: z.boolean(),
  }).strict(),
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
  proposedFiles: z.array(z.object({
    id: z.string(),
    available: z.boolean(),
    copiedFrom: z.object({ productId: z.string(), productTitle: z.string().nullable(), versionNumber: z.number().int() }).strict().nullable(),
  }).strict()).optional(),
  accessLabels: z.object({
    courses: z.array(z.object({ id: z.string(), title: z.string().nullable() }).strict()),
    modules: z.array(z.object({ id: z.string(), title: z.string().nullable() }).strict()),
    lessons: z.array(z.object({ id: z.string(), title: z.string().nullable() }).strict()),
    archivedCourses: z.array(z.string()).optional(),
  }).strict().optional(),
}).strict();

const changeProposalOwnerDetailSchema = changeProposalOwnerViewSchema.extend({
  events: z.array(z.object({
    sequence: z.number().int().min(1),
    kind: changeProposalEventKindSchema,
    actorUserId: z.string().nullable(),
    apiKeyId: z.string().nullable(),
    note: z.string().nullable(),
    at: z.string(),
  }).strict()),
}).strict();

const panelCanApprove = (proposal: Pick<ChangeProposal, 'operation'>): boolean => registeredChangeProposalOperation(proposal.operation) !== null;

type ChangeProposalRow = typeof changeProposals.$inferSelect;

const parseProposal = (row: ChangeProposalRow): ChangeProposal => changeProposalSchema.parse({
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

const TENANT = 't-change-proposal-sender-rollback';
const NOW = '2026-03-01T10:00:00.000Z';
const PROPOSER = 'key-sender-rollback';

const proposerKey: ShopManagementKey = {
  id: PROPOSER, tenantId: TENANT, name: 'Rollback shipping agent', keyHash: `hash-${PROPOSER}`,
  scopes: ['shop:catalog:read', 'shop:catalog:write', 'shop:settings:read', 'shop:settings:write', 'shop:integrations:write'],
  mode: 'propose', issuedByUserId: 'user-issuer', createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-04-20T00:00:00.000Z', revokedAt: null,
};

const identity = (userId: string): Identity => ({
  userId, email: `${userId}@example.test`, name: 'Owner', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: TENANT, tenantName: 'Rollback', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
});

const keyCtx: Ctx = {
  identity: identity('user-issuer'),
  capabilities: shopManagementKeyCapabilities(proposerKey),
  machineActor: { kind: 'shop_management_key', apiKeyId: PROPOSER, mode: 'propose' },
};

const ownerSession: Ctx = { identity: identity('user-owner') };

const sender = {
  name: 'Acme Studio', email: 'parcels@acme.example.test', phone: '600000000', street: 'Main', buildingNumber: '1', city: 'Warsaw', postCode: '00-001',
};

const secretCrypto = createSecretCrypto(Buffer.alloc(32, 7).toString('base64'));

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let ids = 0;

beforeAll(async () => {
  database = await createTestDatabase('together_change_proposal_sender_rollback', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values({ id: TENANT, slug: 'rollback', name: 'Rollback', createdAt: NOW });
  await database.db.insert(products).values({
    id: 'mug', tenantId: TENANT, slug: 'mug', title: 'Mug', type: 'physical', description: '', priceCents: 0, currency: 'EUR', createdAt: NOW,
  });
  await createShopManagementKeyRepository(database.db).create(TENANT, proposerKey, {
    id: 'key-event-created', tenantId: TENANT, apiKeyId: PROPOSER, kind: 'created', actorUserId: 'user-issuer',
    method: null, route: null, resourceId: null, at: proposerKey.createdAt,
  });
});

afterAll(async () => { await database?.close(); });

const deps = () => {
  const logger = { error: () => undefined };
  return {
    changeProposalTransaction: createChangeProposalTransaction(database.db, logger, (connection) =>
      createTenantSecretResolver(createTenantSecretRepository(connection), secretCrypto)),
    changeProposals: createChangeProposalRepository(database.db),
    changeProposalEvents: createChangeProposalEventRepository(database.db),
    changeProposalGroups: createChangeProposalGroupRepository(database.db),
    shopManagementKeys: createShopManagementKeyRepository(database.db),
    changeProposalTargetLabels: createChangeProposalTargetLabelReader(database.db),
    changeProposalPeople: createChangeProposalPeopleReader(database.db),
    changeProposalOwnerNotifier: createChangeProposalOwnerNotifier(database.db),
    realtimeBus: { publish: () => undefined },
    quarantinedImages: createQuarantinedImageRepository(database.db),
    keyDownloadFiles: createKeyDownloadFileRepository(database.db),
    storage: createObjectStorageFake().storage,
    secretResolver: createTenantSecretResolver(createTenantSecretRepository(database.db), secretCrypto),
    contentHash: createContentHash(),
    logger,
    ids: { nextId: () => `00000000-0000-4000-9000-${String(++ids).padStart(12, '0')}` },
    clock: { nowIso: () => NOW },
  };
};

const storedRow = async (id: string): Promise<ChangeProposalRow> => {
  const row = (await database.db.select().from(changeProposals)).find((candidate) => candidate.tenantId === TENANT && candidate.id === id);
  if (row === undefined) throw new Error(`No stored proposal ${id}`);
  return row;
};

const proposeSender = async (city = 'Warsaw'): Promise<string> => {
  const submitted = await submitChangeProposal(keyCtx, { operation: 'shipx.set-sender', input: { sender: { ...sender, city } } }, deps());
  if (!submitted.ok) throw new Error(submitted.error.message);
  return submitted.value.id;
};

const neverLocks = (): ApprovalOutcome => { throw new Error('release 883a763a locked a target of an operation it does not know'); };

describe('release 883a763a reading a propose-mode key that holds shop:integrations:write', () => {
  it('parses the stored key row and gives the scope no capability, while its own creation schema still refuses such a key', async () => {
    const row = (await database.db.select().from(shopManagementKeys)).find((candidate) => candidate.id === PROPOSER);
    const previous = shopManagementKeySchema.parse({ ...row });
    expect(previous).toMatchObject({ mode: 'propose', scopes: proposerKey.scopes });
    expect(proposeModeCapabilities(['shop:integrations:write'])).toEqual(['proposal:own:manage']);
    expect(proposeModeCapabilities(previous.scopes)).not.toEqual(expect.arrayContaining(['proposal:submit:integrations']));
    expect(proposeModeCapabilities(previous.scopes).filter((capability) => capability.startsWith('tenant:secret') || capability.startsWith('integration:'))).toEqual([]);
    const created = createShopManagementKeyInputSchema.safeParse({ name: 'Sender agent', scopes: ['shop:integrations:write'], expiresAt: '2026-04-20T00:00:00.000Z', mode: 'propose' });
    expect(created.success).toBe(false);
    expect(created.error?.issues.map((issue) => issue.message)).toEqual(['shop:integrations:write cannot be granted to a propose-mode key']);
  });
});

describe('release 883a763a reading what a sender proposal stores', () => {
  it('lists a stored sender proposal, shows it as an unknown operation that cannot be approved, and ends its approval stale before any target lock', async () => {
    const id = await proposeSender();
    const previous = parseProposal(await storedRow(id));
    expect(previous).toMatchObject({ id, operation: 'shipx.set-sender', status: 'pending', target: { kind: 'settings', id: null } });
    expect(registeredChangeProposalOperation(previous.operation)).toBeNull();
    expect(panelCanApprove(previous)).toBe(false);
    expect(applyLockedProposal(previous, NOW, neverLocks)).toEqual({ status: 'stale', note: unknownChangeProposalOperationNote('shipx.set-sender'), at: NOW });
    const view = await getChangeProposal(ownerSession, { id }, deps());
    if (!view.ok) throw new Error(view.error.message);
    expect(changeProposalOwnerDetailSchema.parse(view.value).operation).toBe('shipx.set-sender');
  });

  it('can reject a stored sender proposal and counts a pending one in the summary like any other', async () => {
    const before = await getChangeProposalSummary(ownerSession, deps());
    if (!before.ok) throw new Error(before.error.message);
    const id = await proposeSender('Gdansk');
    expect(await getChangeProposalSummary(ownerSession, deps())).toEqual({ ok: true, value: { ...before.value, pending: before.value.pending + 1, hasProposals: true } });
    expect(await rejectChangeProposal(ownerSession, { id, note: null }, deps())).toMatchObject({ ok: true, value: { status: 'rejected' } });
    expect(parseProposal(await storedRow(id)).status).toBe('rejected');
  });

  it('runs a mixed group in order and halts at the sender item, so no item of the group applies, while a proposal beside it stays usable', async () => {
    const group = await createChangeProposalGroup(keyCtx, { title: 'Shipping setup' }, deps());
    if (!group.ok) throw new Error(group.error.message);
    for (const [operation, input] of [
      ['settings.update', { name: 'Rollback shipping' }],
      ['shipx.set-sender', { sender: { ...sender, city: 'Poznan' } }],
      ['product.update', { id: 'mug', title: 'Shipping mug' }],
    ] as const) {
      const joined = await submitGroupedChangeProposal(keyCtx, { groupId: group.value.id, operation, input }, deps());
      if (!joined.ok) throw new Error(joined.error.message);
    }
    const view = await getChangeProposalGroup(ownerSession, { id: group.value.id }, deps());
    if (!view.ok) throw new Error(view.error.message);
    const items = await Promise.all(view.value.items.map(async (item) => parseProposal(await storedRow(item.id))));
    expect(items.map((item) => item.operation)).toEqual(['settings.update', 'shipx.set-sender', 'product.update']);
    expect(view.value.items.every((item) => changeProposalOwnerDetailSchema.safeParse(item).success)).toBe(true);
    expect(items.every(panelCanApprove)).toBe(false);

    const outcomes: ApprovalOutcome[] = [];
    for (const item of items) {
      const outcome = applyLockedProposal(item, NOW, () => ({ status: 'runs' }));
      outcomes.push(outcome);
      if (outcome.status !== 'runs') break;
    }
    expect(outcomes).toEqual([{ status: 'runs' }, { status: 'stale', note: unknownChangeProposalOperationNote('shipx.set-sender'), at: NOW }]);
    const offending = items[1];
    if (offending === undefined) throw new Error('No sender item');
    expect(changeProposalGroupItemNote(offending)).toBe(`Not applied: item 2 (${offending.id}) of this group could not be applied, so nothing in the group was changed`);

    const beside = await submitChangeProposal(keyCtx, { operation: 'product.update', input: { id: 'mug', title: 'Beside the group' } }, deps());
    if (!beside.ok) throw new Error(beside.error.message);
    const known = parseProposal(await storedRow(beside.value.id));
    expect(applyLockedProposal(known, NOW, () => ({ status: 'runs' }))).toEqual({ status: 'runs' });
    expect(await approveChangeProposal(ownerSession, { id: beside.value.id }, deps())).toMatchObject({ ok: true, value: { status: 'applied' } });
  });
});
