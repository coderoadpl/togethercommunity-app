// Literal copies without `export` and comments from build 61313d8d, the release before course description proposals: the course update
// input schema with the declarations it uses, namesCourseReach, changeProposalChangesCourseReach, changeProposalCourseReview,
// decideSingleProposal, runnableOperation and applyLockedProposal; they must never follow the live code. Two reductions: the registry
// holds only course.update, which 61313d8d registers for a course target as this branch does, and define keeps only its first parse,
// the step a description input fails there. The helpers imported below are this branch's and match 61313d8d for an ungrouped input.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  appError,
  changeProposalExpired,
  changeProposalsBusy,
  changeProposalNeedsGroup,
  changeProposalNotApplicableNote,
  changeProposalStoredRenameFits,
  checkChangeProposalReferences,
  checkUngroupedChangeProposalReferences,
  courseSchema,
  describesTheRequest,
  err,
  hasControlOrBidiCharacters,
  isCouponProposalOperation,
  ok,
  resolveChangeProposalReferences,
  shopCourseCatalogIdSchema,
  singleLine,
  storedChangeProposalSchema,
  strictInput,
  validation,
  visibleUntrustedText,
  type AppError,
  type ChangeProposal,
  type ChangeProposalInput,
  type ChangeProposalOwnerView,
  type Course,
  type Identity,
  type Result,
  type ShopManagementKey,
} from '#core/domain/index.js';
import { sameTarget, type ApprovalOutcome } from '#core/server/change-proposal-access.js';
import {
  CHANGE_PROPOSAL_RUN_STALE,
  changeProposalTouchedFieldsMoved,
  sameChangeProposalEffect,
  shopManagementKeyCapabilities,
  submitChangeProposal,
  type ChangeProposalDecision,
  type ChangeProposalProposer,
  type ChangeProposalRunDeps,
  type ChangeProposalTransactionScope,
  type ChangeProposalTransition,
  type Clock,
  type Ctx,
  type IdGenerator,
  type LessonPlacementIds,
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

const proposedCourseNameSchema = singleLine(z.string().trim().min(1));

const COURSE_SALES_URL_MAX_LENGTH = 2_000;

const COURSE_SALES_URL_PREFIX = 'https://';

const WHITESPACE = /\s/u;

const UNPAIRED_SURROGATE = /\p{Cs}/u;

const AUTHORITY_END = /[/?#]/u;

const parsedCourseSalesUrl = (text: string): URL | null => {
  try {
    return new URL(text);
  } catch {
    return null;
  }
};

const writtenAuthority = (text: string): string => {
  const rest = text.slice(COURSE_SALES_URL_PREFIX.length);
  const end = rest.search(AUTHORITY_END);
  return end === -1 ? rest : rest.slice(0, end);
};

const storedSalesUrlSchema = courseSchema.shape.salesUrl;

const courseSalesUrlPassesProposalRule = (text: string): boolean => {
  if (text.length > COURSE_SALES_URL_MAX_LENGTH || hasControlOrBidiCharacters(text) || WHITESPACE.test(text) || UNPAIRED_SURROGATE.test(text)) return false;
  if (!text.startsWith(COURSE_SALES_URL_PREFIX) || text.includes('\\')) return false;
  const authority = writtenAuthority(text);
  if (authority === '' || authority.includes('@') || authority.includes('%')) return false;
  const url = parsedCourseSalesUrl(text);
  if (url === null || url.protocol !== 'https:' || url.hostname === '' || url.username !== '' || url.password !== '') return false;
  const stored = storedSalesUrlSchema.safeParse(text);
  return stored.success && stored.data === text;
};

const COURSE_SALES_URL_RULE_MESSAGE = `must start with https://, be at most ${String(COURSE_SALES_URL_MAX_LENGTH)} characters long, and contain no spaces, control characters, backslash, user name, password or percent sign in its host`;

const proposedSalesUrlSchema = z.string().refine(courseSalesUrlPassesProposalRule, COURSE_SALES_URL_RULE_MESSAGE);

const COURSE_UPDATE_FIELDS = ['name', 'publiclyVisible', 'salesUrl'] as const;

const courseUpdateFields = z.object({
  name: proposedCourseNameSchema.optional(),
  publiclyVisible: z.boolean().optional(),
  salesUrl: proposedSalesUrlSchema.nullable().optional(),
}).strict();

const namesAField = (input: Partial<Record<(typeof COURSE_UPDATE_FIELDS)[number], unknown>>): boolean =>
  COURSE_UPDATE_FIELDS.some((field) => input[field] !== undefined);

const AT_LEAST_ONE_FIELD = { message: 'A course update names at least one of name, publiclyVisible and salesUrl' };

const courseUpdateProposalInputSchema = strictInput(
  courseUpdateFields.extend({ id: shopCourseCatalogIdSchema }).strict().refine(namesAField, AT_LEAST_ONE_FIELD),
);

const courseUpdateChangesReach = (input: ChangeProposalInput): boolean =>
  Object.hasOwn(input, 'publiclyVisible') || Object.hasOwn(input, 'salesUrl');

const changeProposalChangesCourseReach = (item: { operation: string; input: ChangeProposalInput }): boolean =>
  item.operation === 'course.archive' || item.operation === 'course.restore'
  || (item.operation === 'course.update' && courseUpdateChangesReach(item.input));

type ChangeProposalCourseReview =
  | { operation: 'course.create'; name: string }
  | { operation: 'course.update'; nameBefore: string; nameAfter: string; publiclyVisible: boolean | null };

const nameChangeSchema = z.object({ before: z.string(), after: z.string() });

const createdNameSchema = z.object({ before: z.null(), after: z.string() });

const changeProposalCourseReview = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'input' | 'effect' | 'targetCourse'>,
): ChangeProposalCourseReview | null => {
  if (proposal.operation === 'course.create') {
    const created = createdNameSchema.safeParse(proposal.effect['name']);
    return created.success ? { operation: 'course.create', name: visibleUntrustedText(created.data.after) } : null;
  }
  if (proposal.operation !== 'course.update') return null;
  if (courseUpdateChangesReach(proposal.input)) return null;
  const renamed = nameChangeSchema.safeParse(proposal.effect['name']);
  if (!renamed.success) return null;
  return {
    operation: 'course.update',
    nameBefore: visibleUntrustedText(renamed.data.before),
    nameAfter: visibleUntrustedText(renamed.data.after),
    publiclyVisible: proposal.targetCourse?.publiclyVisible ?? null,
  };
};

const notReached = (): never => { throw new Error('A description input returns before this helper'); };

const define = (definition: { schema: z.ZodTypeAny; invalidInputMessage: string }) => (rawInput: unknown): Result<PreparedChangeProposalOperation, AppError> => {
  const first = definition.schema.safeParse(rawInput);
  if (!first.success) return err(validation(definition.invalidInputMessage, first.error.flatten()));
  return notReached();
};

const prepareCourseRename = define({ schema: courseUpdateProposalInputSchema, invalidInputMessage: 'Invalid course rename' });

const REACH_FIELDS: readonly string[] = ['publiclyVisible', 'salesUrl'];

const namesCourseReach = (rawInput: unknown): boolean =>
  rawInput !== null && typeof rawInput === 'object' && !Array.isArray(rawInput)
  && Object.entries(rawInput).some(([field, value]) => REACH_FIELDS.includes(field) && value !== undefined);

const prepareCourseReachUpdate = define({ schema: courseUpdateProposalInputSchema, invalidInputMessage: 'Invalid course update' });

type RegisteredChangeProposalOperation = 'course.update';

const registeredChangeProposalOperation = (operation: string): RegisteredChangeProposalOperation | null =>
  operation === 'course.update' ? operation : null;

const CHANGE_PROPOSAL_OPERATIONS = {
  'course.update': {
    prepare: (rawInput: unknown) => (namesCourseReach(rawInput) ? prepareCourseReachUpdate : prepareCourseRename)(rawInput),
  },
};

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
  held: LessonPlacementIds;
}

const lockTarget: (...args: readonly unknown[]) => Promise<{ found: boolean; held: LessonPlacementIds | null }> = notReached;
const placementHeld: (...args: readonly unknown[]) => boolean = notReached;
const storedForm: (...args: readonly unknown[]) => ChangeProposalInput = notReached;
const recordCreated: (...args: readonly unknown[]) => void = notReached;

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

const TENANT = 'tenant-acme';
const NOW = '2026-03-01T10:00:00.000Z';
const CREATED_AT = '2026-01-01T00:00:00.000Z';
const KEY_ID = 'key-course-description-rollback';
const DESCRIPTION = 'Hand building for beginners';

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

const studioCourse: Course = {
  id: 'course-studio', tenantId: TENANT, name: 'Studio', description: DESCRIPTION, imageUrl: null, salesUrl: null, moduleOrder: [],
  publiclyVisible: true, archivedAt: null, legacyId: null, createdAt: CREATED_AT,
};

const thisBranch = async () => {
  const state = emptyCatalogState();
  state.courses.push(studioCourse);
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
  const rename = await stored({ operation: 'course.update', input: { id: 'course-studio', name: 'Studio pottery' } });
  const rows = [
    await stored({ operation: 'course.update', input: { id: 'course-studio', description: 'Wheel throwing\nfor beginners' } }),
    await stored({ operation: 'course.update', input: { id: 'course-studio', description: '' } }),
  ] as const;
  return { rename, rows, deps, state };
};

const courseOf = (state: ReturnType<typeof emptyCatalogState>) => state.courses.map(({ id, name, description, publiclyVisible, archivedAt }) => ({ id, name, description, publiclyVisible, archivedAt }));

const UNCHANGED = [{ id: 'course-studio', name: 'Studio', description: DESCRIPTION, publiclyVisible: true, archivedAt: null }];

const terminal = (status: 'rejected' | 'withdrawn', actor: { actorUserId: string | null; apiKeyId: string | null }) => (at: string): ChangeProposalTransition => ({
  status, decidedByUserId: actor.actorUserId, decidedAt: at, decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
  event: { id: 'event', ...actor, note: null, at },
});

describe('build 61313d8d beside pending course description proposals', () => {
  it('stores each description change as a pending course update beside a rename, an operation the copied registry knows, so no note names it', async () => {
    const { rename, rows } = await thisBranch();
    expect([rename, ...rows].map(({ operation, input, target, groupId, status }) => ({ operation, input, target, groupId, status }))).toEqual([
      { operation: 'course.update', input: { id: 'course-studio', name: 'Studio pottery' }, target: { kind: 'course', id: 'course-studio' }, groupId: null, status: 'pending' },
      { operation: 'course.update', input: { id: 'course-studio', description: 'Wheel throwing\nfor beginners' }, target: { kind: 'course', id: 'course-studio' }, groupId: null, status: 'pending' },
      { operation: 'course.update', input: { id: 'course-studio', description: '' }, target: { kind: 'course', id: 'course-studio' }, groupId: null, status: 'pending' },
    ]);
    for (const proposal of [rename, ...rows]) {
      expect(registeredChangeProposalOperation(proposal.operation)).toBe('course.update');
      expect(changeProposalNotApplicableNote(proposal)).toBeNull();
    }
  });

  it('accepts the stored rename with the copied strict schema and refuses each stored description input with that schema and the copied rename dispatch', async () => {
    const { rename, rows } = await thisBranch();
    expect(courseUpdateProposalInputSchema.safeParse(rename.input).success).toBe(true);
    for (const row of rows) {
      expect(namesCourseReach(row.input)).toBe(false);
      expect(courseUpdateProposalInputSchema.safeParse(row.input).success).toBe(false);
      const prepared = CHANGE_PROPOSAL_OPERATIONS['course.update'].prepare(row.input);
      expect(prepared.ok).toBe(false);
      if (!prepared.ok) expect(prepared.error).toMatchObject({ code: 'validation', message: 'Invalid course rename' });
    }
  });

  it('closes each approval as stale without a note through the copied apply, reaching nothing of the transaction scope, the course untouched', async () => {
    const { rows, deps, state } = await thisBranch();
    for (const row of rows) {
      const reached: string[] = [];
      const recording = <T extends object>(target: T): T =>
        new Proxy(target, { get: (object, property, receiver) => { reached.push(String(property)); return Reflect.get(object, property, receiver); } });
      const outcome = await deps.changeProposalTransaction.run(TENANT, async (scope) => ok(await applyLockedProposal(row, { identity }, recording(scope), deps)));

      expect(outcome).toEqual({ ok: true, value: { status: 'stale', note: null, at: NOW } });
      expect(reached).toEqual([]);
    }
    expect(courseOf(state)).toEqual(UNCHANGED);
  });

  it('moves each with the copied single decision, rejected by the owner or withdrawn by its key, the course untouched', async () => {
    const { rows, state } = await thisBranch();
    const deps = { ids: { nextId: () => 'event-id' }, clock: { nowIso: () => NOW } };
    for (const row of rows) {
      for (const [status, actor] of [['rejected', { actorUserId: 'user-owner', apiKeyId: null }], ['withdrawn', { actorUserId: null, apiKeyId: KEY_ID }]] as const) {
        expect(decideSingleProposal(row, deps, actor, terminal(status, actor))).toEqual({ kind: 'move', at: NOW, transition: terminal(status, actor)(NOW) });
      }
    }
    expect(courseOf(state)).toEqual(UNCHANGED);
  });

  it('gives neither a reach mark nor the rename review of the copied owner list to a description change, which the rename gets', async () => {
    const { rename, rows } = await thisBranch();
    expect(changeProposalChangesCourseReach(rename)).toBe(false);
    expect(changeProposalCourseReview(rename)).toEqual({ operation: 'course.update', nameBefore: 'Studio', nameAfter: 'Studio pottery', publiclyVisible: null });
    for (const row of rows) {
      expect(changeProposalChangesCourseReach(row)).toBe(false);
      expect(changeProposalCourseReview(row)).toBeNull();
    }
  });
});
