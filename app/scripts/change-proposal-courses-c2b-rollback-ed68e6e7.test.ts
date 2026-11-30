// Pinned source: build ed68e6e77 (the course shells), the rollback target. Literal copies without `export` and comments:
// strictInput with what it uses, hasControlOrBidiCharacters, singleLine, shopCourseCatalogIdSchema, isChangeProposalReference,
// all of course-proposal.ts, decideSingleProposal, and from change-proposal.ts the ranges changeProposalTargetKindSchema to
// changeProposalApplicable and JsonValue to storedChangeProposalSchema, changeProposalStatusSchema, CHANGE_PROPOSAL_LIMITS,
// changeProposalDisplayStatusSchema, ChangeProposalDisplayStatus, changeProposalExpired and changeProposalDisplayStatus. Left
// out of those ranges: knownChangeProposalTargetKind, five types, the family capabilities, effect size and target schema.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { changeProposalReference, ok, type Course, type CourseLesson, type CourseModule, type Identity, type ShopManagementKey } from '#core/domain/index.js';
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

type Effect = Record<string, { before: unknown; after: unknown } | { delta: number }>;

interface OwnerView {
  operation: string;
  input: Record<string, unknown>;
  effect: Effect;
  targetCourse?: { publiclyVisible: boolean; archived: boolean } | undefined;
}

const strictObject = (schema: z.AnyZodObject): z.AnyZodObject => {
  const shape = Object.fromEntries(
    Object.entries<z.ZodTypeAny>(schema.shape).map(([key, value]) => [key, strictTwin(value)]),
  );
  const rebuilt = new z.ZodObject({ ...schema._def, shape: () => shape });
  const tolerantByDesign = schema._def.unknownKeys === 'passthrough' || !(schema._def.catchall instanceof z.ZodNever);
  return tolerantByDesign ? rebuilt : rebuilt.strict();
};

const strictUnion = (schema: z.ZodUnion<z.ZodUnionOptions>): z.ZodTypeAny => {
  const [first, ...rest] = schema.options.map(strictTwin);
  return first === undefined ? schema : new z.ZodUnion({ ...schema._def, options: [first, ...rest] });
};

const strictDiscriminatedUnion = (
  schema: z.ZodDiscriminatedUnion<string, z.ZodDiscriminatedUnionOption<string>[]>,
): z.ZodTypeAny => new z.ZodDiscriminatedUnion({
  ...schema._def,
  options: schema.options.map(strictObject),
  optionsMap: new Map([...schema.optionsMap].map(([value, option]) => [value, strictObject(option)])),
});

const strictTwin = (schema: z.ZodTypeAny): z.ZodTypeAny => {
  if (schema instanceof z.ZodObject) return strictObject(schema);
  if (schema instanceof z.ZodArray) return new z.ZodArray({ ...schema._def, type: strictTwin(schema.element) });
  if (schema instanceof z.ZodOptional) return new z.ZodOptional({ ...schema._def, innerType: strictTwin(schema.unwrap()) });
  if (schema instanceof z.ZodNullable) return new z.ZodNullable({ ...schema._def, innerType: strictTwin(schema.unwrap()) });
  if (schema instanceof z.ZodDefault) return new z.ZodDefault({ ...schema._def, innerType: strictTwin(schema.removeDefault()) });
  if (schema instanceof z.ZodReadonly) return new z.ZodReadonly({ ...schema._def, innerType: strictTwin(schema.unwrap()) });
  if (schema instanceof z.ZodBranded) return new z.ZodBranded({ ...schema._def, type: strictTwin(schema.unwrap()) });
  if (schema instanceof z.ZodEffects) return new z.ZodEffects({ ...schema._def, schema: strictTwin(schema.innerType()) });
  if (schema instanceof z.ZodLazy) return new z.ZodLazy({ ...schema._def, getter: () => strictTwin(schema.schema) });
  if (schema instanceof z.ZodPipeline) return new z.ZodPipeline({ ...schema._def, in: strictTwin(schema._def.in) });
  if (schema instanceof z.ZodUnion) return strictUnion(schema);
  if (schema instanceof z.ZodDiscriminatedUnion) return strictDiscriminatedUnion(schema);
  if (schema instanceof z.ZodIntersection) {
    return new z.ZodIntersection({ ...schema._def, left: strictTwin(schema._def.left), right: strictTwin(schema._def.right) });
  }
  if (schema instanceof z.ZodRecord) return new z.ZodRecord({ ...schema._def, valueType: strictTwin(schema.valueSchema) });
  return schema;
};
const strictInput = <T extends z.ZodTypeAny>(schema: T): z.ZodEffects<T> => {
  const twin = strictTwin(schema);
  return new z.ZodEffects<T>({
    schema,
    typeName: z.ZodFirstPartyTypeKind.ZodEffects,
    effect: {
      type: 'preprocess',
      transform: (raw, ctx) => {
        const strict = twin.safeParse(raw);
        if (strict.success) return raw;
        const otherwiseValid = schema.safeParse(raw).success;
        for (const issue of strict.error.issues) {
          if (otherwiseValid || issue.code === z.ZodIssueCode.unrecognized_keys) ctx.addIssue(issue);
        }
        return raw;
      },
    },
  });
};

const FORBIDDEN_NAME_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

const hasControlOrBidiCharacters = (text: string): boolean => FORBIDDEN_NAME_CHARACTERS.test(text);

const SINGLE_LINE_MESSAGE = 'must be a single line without control, bidirectional formatting or line separator characters';

const LINE_SEPARATORS = /[\u2028\u2029]/u;

const UNPAIRED_SURROGATE = /[\uD800-\uDFFF]/u;

const singleLineText = (text: string): boolean => !hasControlOrBidiCharacters(text) && !LINE_SEPARATORS.test(text);

const singleLine = (schema: z.ZodString) => z.string()
  .refine((text) => !UNPAIRED_SURROGATE.test(text), 'must be well-formed Unicode text')
  .refine(singleLineText, SINGLE_LINE_MESSAGE)
  .pipe(schema);

const SHOP_COURSE_CATALOG_LIMITS = {
  defaultPageSize: 50,
  maxPageSize: 100,
  pageBytes: 1_048_576,
  cursorMaxLength: 4096,
  idMaxLength: 200,
} as const;

const UNPAIRED_SURROGATE_PATTERN = /\p{Cs}/u;

const shopCourseCatalogIdSchema = z
  .string()
  .min(1)
  .max(SHOP_COURSE_CATALOG_LIMITS.idMaxLength)
  .refine((id) => !id.includes('\u0000'), 'An id holds no NUL character')
  .refine((id) => !UNPAIRED_SURROGATE_PATTERN.test(id), 'An id is well-formed Unicode');

const CHANGE_PROPOSAL_REFERENCE_PREFIX = '$proposal:';

const isChangeProposalReference = (value: string): boolean => value.startsWith(CHANGE_PROPOSAL_REFERENCE_PREFIX);

const changeProposalTargetKindSchema = z.enum(['product', 'price', 'sales-link', 'settings', 'course']);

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

const proposedCourseNameSchema = singleLine(z.string().trim().min(1));

const courseCreateProposalInputSchema = strictInput(z.object({ name: proposedCourseNameSchema }).strict());

const courseUpdateProposalInputSchema = strictInput(z.object({
  id: shopCourseCatalogIdSchema,
  name: proposedCourseNameSchema,
}).strict());

type ChangeProposalCourseReview =
  | { operation: 'course.create'; name: string }
  | { operation: 'course.update'; nameBefore: string; nameAfter: string; publiclyVisible: boolean | null };

const nameChangeSchema = z.object({ before: z.string(), after: z.string() });

const createdNameSchema = z.object({ before: z.null(), after: z.string() });

const changeProposalCourseReview = (
  proposal: Pick<OwnerView, 'operation' | 'effect' | 'targetCourse'>,
): ChangeProposalCourseReview | null => {
  if (proposal.operation === 'course.create') {
    const created = createdNameSchema.safeParse(proposal.effect['name']);
    return created.success ? { operation: 'course.create', name: created.data.after } : null;
  }
  if (proposal.operation !== 'course.update') return null;
  const renamed = nameChangeSchema.safeParse(proposal.effect['name']);
  if (!renamed.success) return null;
  return {
    operation: 'course.update',
    nameBefore: renamed.data.before,
    nameAfter: renamed.data.after,
    publiclyVisible: proposal.targetCourse?.publiclyVisible ?? null,
  };
};

const createdAs = <T extends z.ZodTypeAny>(after: T) => z.object({ before: z.null(), after }).strict();

const privateEmptyCourseEffectShape = {
  exists: z.object({ before: z.literal(false), after: z.literal(true) }).strict(),
  name: createdAs(z.string()),
  publiclyVisible: createdAs(z.literal(false)),
  moduleOrder: createdAs(z.tuple([])),
  description: createdAs(z.union([z.literal(''), z.null()])).optional(),
  archived: createdAs(z.literal(false)).optional(),
  imageUrl: createdAs(z.null()).optional(),
  salesUrl: createdAs(z.null()).optional(),
};

const privateEmptyCourseEffectSchema = z.object(privateEmptyCourseEffectShape);

type ChangeProposalCoursePublicPage = 'shown' | 'unknown' | 'none' | 'changed';

type ChangeProposalCourseSummary =
  | { operation: 'course.create'; name: string; privateAndEmpty: boolean; reviewedFields: string[] }
  | { operation: 'course.update'; nameBefore: string; nameAfter: string; publicPage: ChangeProposalCoursePublicPage; reviewedFields: string[] };

const unchangedFlagSchema = z.object({ before: z.boolean(), after: z.boolean() }).strict().refine((flag) => flag.before === flag.after);

const REACH_FIELDS = ['publiclyVisible', 'archived'] as const;

interface CourseReach {
  publiclyVisible: boolean;
  archived: boolean;
}

const recordedReach = (effect: Effect): CourseReach | null => {
  const publiclyVisible = unchangedFlagSchema.safeParse(effect['publiclyVisible']);
  const archived = unchangedFlagSchema.safeParse(effect['archived']);
  return publiclyVisible.success && archived.success
    ? { publiclyVisible: publiclyVisible.data.before, archived: archived.data.before }
    : null;
};

const sameReach = (left: CourseReach, right: CourseReach): boolean =>
  left.publiclyVisible === right.publiclyVisible && left.archived === right.archived;

const publicPageOf = (recorded: CourseReach | null, live: CourseReach | null, id: unknown): ChangeProposalCoursePublicPage => {
  if (recorded !== null && live !== null && !sameReach(recorded, live)) return 'changed';
  const reach = recorded ?? live;
  if (reach !== null) return reach.publiclyVisible && !reach.archived ? 'shown' : 'none';
  return typeof id === 'string' && isChangeProposalReference(id) ? 'none' : 'unknown';
};

const privateEmptyFields = (effect: Effect): string[] | null =>
  privateEmptyCourseEffectSchema.safeParse(effect).success ? Object.keys(effect).filter((field) => Object.hasOwn(privateEmptyCourseEffectShape, field)) : null;

const changeProposalCourseSummary = (
  proposal: Pick<OwnerView, 'operation' | 'input' | 'effect' | 'targetCourse'>,
): ChangeProposalCourseSummary | null => {
  const review = changeProposalCourseReview(proposal);
  if (review === null) return null;
  if (review.operation === 'course.update') {
    const recorded = recordedReach(proposal.effect);
    return {
      operation: review.operation,
      nameBefore: review.nameBefore,
      nameAfter: review.nameAfter,
      publicPage: publicPageOf(recorded, proposal.targetCourse ?? null, proposal.input['id']),
      reviewedFields: recorded === null ? ['name'] : ['name', ...REACH_FIELDS],
    };
  }
  const fields = privateEmptyFields(proposal.effect);
  return { ...review, privateAndEmpty: fields !== null, reviewedFields: fields ?? ['exists', 'name'] };
};


type Row = Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'>;

const listedByBuild = (store: readonly unknown[], tenantId: string, status: string | undefined, now: string) => {
  const wanted = status === undefined ? undefined : changeProposalDisplayStatusSchema.parse(status);
  return store.map((stored) => storedChangeProposalSchema.parse(stored))
    .filter((proposal) => proposal.tenantId === tenantId && (wanted === undefined || changeProposalDisplayStatus(proposal, now) === wanted))
    .map((proposal) => ({ id: proposal.id, operation: proposal.operation, status: changeProposalDisplayStatus(proposal, now) }));
};

const rejectedInBuild = (store: unknown[], id: string, owner: string, now: string): ChangeProposalDecision['kind'] | 'missing' => {
  const index = store.findIndex((stored) => storedChangeProposalSchema.parse(stored).id === id);
  const locked = index === -1 ? null : storedChangeProposalSchema.parse(store[index]);
  if (locked === null) return 'missing';
  const actor = { actorUserId: owner, apiKeyId: null };
  const decision = decideSingleProposal(locked, { ids: { nextId: () => `event-${id}` }, clock: { nowIso: () => now } }, actor, (at) => ({
    status: 'rejected',
    decidedByUserId: owner,
    decidedAt: at,
    decisionNote: null,
    appliedResourceId: null,
    failureCode: null,
    failureMessage: null,
    event: { id: `event-${id}`, ...actor, note: null, at },
  }));
  if (decision.kind === 'move') {
    const { transition } = decision;
    store[index] = storedChangeProposalSchema.parse({
      ...locked,
      status: transition.status,
      decidedByUserId: transition.decidedByUserId,
      decidedAt: transition.decidedAt,
      decisionNote: transition.decisionNote,
      appliedResourceId: transition.appliedResourceId,
      failureCode: transition.failureCode,
      failureMessage: transition.failureMessage,
    });
  }
  return decision.kind;
};

const buildPrepares = (operation: RegisteredChangeProposalOperation, input: unknown): boolean => {
  if (operation === 'course.update') return courseUpdateProposalInputSchema.safeParse(input).success;
  if (operation === 'course.create') return courseCreateProposalInputSchema.safeParse(input).success;
  return true;
};

type BuildApproval = { status: 'stale'; note: string | null } | { status: 'runs' };

const approvalUntilTheTargetLock = (row: Row): BuildApproval => {
  const notApplicable = changeProposalNotApplicableNote(row);
  const known = registeredChangeProposalOperation(row.operation);
  if (notApplicable !== null || known === null) return { status: 'stale', note: notApplicable };
  return buildPrepares(known, row.input) ? { status: 'runs' } : { status: 'stale', note: null };
};

const coursesLockedBy = (row: Row): string[] => {
  const known = registeredChangeProposalOperation(row.operation);
  if (known !== 'course.update' || !changeProposalApplicable(row) || !buildPrepares(known, row.input)) return [];
  const id = row.input['id'];
  return typeof id === 'string' && !isChangeProposalReference(id) ? [id] : [];
};

interface CommittedState {
  courses: Array<{ id: string; name: string; publiclyVisible: boolean }>;
  history: number;
  contentVersion: number;
}

const buildWrites = (row: Row, state: CommittedState, created: Map<string, string>): void => {
  if (row.operation === 'course.create') {
    const id = `created-${row.id}`;
    created.set(changeProposalReference(row.id), id);
    state.courses.push({ id, name: String(row.input['name']), publiclyVisible: false });
    return;
  }
  const rawId = String(row.input['id']);
  const target = state.courses.find((entry) => entry.id === (created.get(rawId) ?? rawId));
  if (target === undefined) return;
  target.name = String(row.input['name']);
  state.history += 1;
  if (target.publiclyVisible) state.contentVersion += 1;
};

const groupApprovalOver = (items: readonly Row[], committed: CommittedState): { halted: string | null; lockedCourses: string[]; committed: CommittedState } => {
  const inapplicable = items.find((item) => !changeProposalApplicable(item));
  if (inapplicable !== undefined) return { halted: inapplicable.id, lockedCourses: [], committed };
  const lockedCourses = [...new Set(items.flatMap(coursesLockedBy))].sort();
  const savepoint: CommittedState = structuredClone(committed);
  const created = new Map<string, string>();
  for (const item of items) {
    if (approvalUntilTheTargetLock(item).status !== 'runs') return { halted: item.id, lockedCourses, committed };
    buildWrites(item, savepoint, created);
  }
  return { halted: null, lockedCourses, committed: savepoint };
};

const TENANT = 'tenant-acme';
const NOW = '2026-03-01T10:00:00.000Z';
const KEY_ID = 'key-c2b-rollback';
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

const course = (id: string, overrides: Partial<Course> = {}): Course => ({
  id, tenantId: TENANT, name: `Course ${id}`, description: '', imageUrl: null, salesUrl: null, moduleOrder: [], publiclyVisible: false,
  archivedAt: null, legacyId: null, createdAt: CREATED_AT, ...overrides,
});

const module: CourseModule = {
  id: 'module-intro', tenantId: TENANT, courseIds: ['course-intro'], title: 'Basics', prefix: null, name: 'Basics', legacyId: null, createdAt: CREATED_AT,
  chapters: [{ id: 'chapter-1', name: 'Start', contents: [{ id: 'content-1', name: 'Taste', lessonId: 'lesson-taste' }] }],
};

const lesson: CourseLesson = { id: 'lesson-taste', tenantId: TENANT, name: 'Taste', isPreview: true, contents: [], legacyId: null, createdAt: CREATED_AT };

const thisRelease = () => {
  const state = emptyCatalogState();
  state.courses.push(course('course-intro'), course('course-public', { publiclyVisible: true }), course('course-old', { archivedAt: CREATED_AT }));
  state.modules.push(module);
  state.lessons.push(lesson);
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
  const propose = async (operation: 'course.create' | 'course.update' | 'course.archive' | 'course.restore', input: unknown): Promise<Row> => {
    const submitted = await submitChangeProposal(keyCtx, { operation, input }, deps);
    if (!submitted.ok) throw new Error(`${operation}: ${submitted.error.message}`);
    const row = store.proposals.find((proposal) => proposal.id === submitted.value.id);
    if (row === undefined) throw new Error(`No stored row for ${operation}`);
    return row;
  };
  const group = async (items: ReadonlyArray<readonly ['course.create' | 'course.update' | 'course.archive', (created: string) => unknown]>): Promise<Row[]> => {
    const created = await createChangeProposalGroup(keyCtx, { title: 'Rollback group' }, deps);
    if (!created.ok) throw new Error(created.error.message);
    let reference = '';
    for (const [operation, input] of items) {
      const joined = await submitGroupedChangeProposal(keyCtx, { groupId: created.value.id, operation, input: input(reference) }, deps);
      if (!joined.ok) throw new Error(`${operation}: ${joined.error.message}`);
      if (operation === 'course.create') reference = changeProposalReference(joined.value.items.at(-1)?.id ?? '');
    }
    const shown = await getChangeProposalGroup({ identity: { ...identity, userId: 'user-issuer' } }, { id: created.value.id }, deps);
    if (!shown.ok) throw new Error(shown.error.message);
    return shown.value.items;
  };
  return { propose, group };
};

const genericFields = (row: Row, reviewed: readonly string[]): string[] => Object.keys(row.effect).filter((field) => !reviewed.includes(field)).sort();

describe('build ed68e6e77 beside reach proposals', () => {
  it('reads every reach row with its stored operation shape, refuses each reach input of course.update with its strict schema and knows neither archive nor restore', async () => {
    const release = thisRelease();
    const rows = [
      await release.propose('course.update', { id: 'course-intro', name: 'Intro, renamed', salesUrl: 'https://acme.example.test/intro' }),
      await release.propose('course.update', { id: 'course-intro', publiclyVisible: true }),
      await release.propose('course.update', { id: 'course-public', salesUrl: null, name: 'Public, renamed' }),
    ];
    for (const row of rows) {
      expect(changeProposalStoredOperationSchema.safeParse(row.operation).success).toBe(true);
      expect(courseUpdateProposalInputSchema.safeParse(row.input).success, JSON.stringify(row.input)).toBe(false);
      expect(approvalUntilTheTargetLock(row)).toEqual({ status: 'stale', note: null });
      expect(coursesLockedBy(row)).toEqual([]);
    }
    for (const row of [await release.propose('course.archive', { courseId: 'course-public' }), await release.propose('course.restore', { courseId: 'course-old' })]) {
      expect(changeProposalStoredOperationSchema.safeParse(row.operation).success).toBe(true);
      expect(registeredChangeProposalOperation(row.operation)).toBeNull();
      expect(changeProposalTargetKindSchema.safeParse(row.target.kind)).toEqual({ success: true, data: 'course' });
      expect(approvalUntilTheTargetLock(row)).toEqual({
        status: 'stale',
        note: `This release does not know the operation "${row.operation}", so the proposal cannot be applied; nothing was changed`,
      });
    }
  });

  it('reviews a name with a sales address by the name and the recorded reach, leaving the sales address and the preview list to the generic rows', async () => {
    const release = thisRelease();
    const row = await release.propose('course.update', { id: 'course-intro', name: 'Intro, renamed', salesUrl: 'https://acme.example.test/intro' });
    const summary = changeProposalCourseSummary(row);
    expect(summary).toEqual({
      operation: 'course.update', nameBefore: 'Course course-intro', nameAfter: 'Intro, renamed', publicPage: 'none', reviewedFields: ['name', 'publiclyVisible', 'archived'],
    });
    expect(genericFields(row, summary?.reviewedFields ?? [])).toEqual(['previewLessonIds', 'salesUrl']);
  });

  it('has no course review for a visibility change, an archive or a restore, so every entry, kept ones included, reaches the generic rows', async () => {
    const release = thisRelease();
    const visibility = await release.propose('course.update', { id: 'course-intro', publiclyVisible: true });
    expect(changeProposalCourseSummary(visibility)).toBeNull();
    expect(genericFields(visibility, [])).toEqual(['archived', 'placedModuleIds', 'previewLessonIds', 'previewsOpenElsewhere', 'publiclyVisible', 'salesUrl']);
    expect(changeProposalCourseSummary(await release.propose('course.archive', { courseId: 'course-public' }))).toBeNull();
  });

  it('applies a name-only update of this release exactly as the build stores and reviews it', async () => {
    const release = thisRelease();
    const row = await release.propose('course.update', { id: 'course-public', name: 'Public, renamed' });
    expect(courseUpdateProposalInputSchema.safeParse(row.input)).toEqual({ success: true, data: { id: 'course-public', name: 'Public, renamed' } });
    expect(row.effect).toEqual({
      name: { before: 'Course course-public', after: 'Public, renamed' },
      publiclyVisible: { before: true, after: true },
      archived: { before: false, after: false },
    });
    expect(changeProposalCourseSummary(row)).toMatchObject({ publicPage: 'shown', reviewedFields: ['name', 'publiclyVisible', 'archived'] });
    expect(approvalUntilTheTargetLock(row)).toEqual({ status: 'runs' });
    expect(coursesLockedBy(row)).toEqual(['course-public']);
  });

  it('writes nothing for a mixed group: the build stops at the reach item and rolls back what an earlier item wrote', async () => {
    const release = thisRelease();
    const live = (): CommittedState => ({
      courses: [{ id: 'course-intro', name: 'Course course-intro', publiclyVisible: false }, { id: 'course-public', name: 'Course course-public', publiclyVisible: true }],
      history: 0,
      contentVersion: 3,
    });
    const created = await release.group([
      ['course.create', () => ({ name: 'Field course' })],
      ['course.update', (reference) => ({ id: reference, publiclyVisible: true })],
    ]);
    expect(groupApprovalOver(created, live())).toEqual({ halted: created[1]?.id, lockedCourses: [], committed: live() });
    const renamed = await release.group([
      ['course.update', () => ({ id: 'course-public', name: 'Public, renamed' })],
      ['course.update', () => ({ id: 'course-intro', publiclyVisible: true })],
    ]);
    expect(groupApprovalOver(renamed, live())).toEqual({ halted: renamed[1]?.id, lockedCourses: ['course-public'], committed: live() });
    const archived = await release.group([
      ['course.update', () => ({ id: 'course-public', name: 'Public, renamed' })],
      ['course.archive', () => ({ courseId: 'course-intro' })],
    ]);
    expect(groupApprovalOver(archived, live())).toEqual({ halted: archived[1]?.id, lockedCourses: [], committed: live() });
    const nameOnly = await release.group([
      ['course.create', () => ({ name: 'Field course' })],
      ['course.update', () => ({ id: 'course-public', name: 'Public, renamed' })],
    ]);
    const applied = groupApprovalOver(nameOnly, live());
    expect(applied.halted).toBeNull();
    expect(applied.committed).toEqual({
      courses: [...live().courses.map((entry) => (entry.id === 'course-public' ? { ...entry, name: 'Public, renamed' } : entry)),
        { id: `created-${nameOnly[0]?.id ?? ''}`, name: 'Field course', publiclyVisible: false }],
      history: 1,
      contentVersion: 4,
    });
  });

  it('lists every stored reach row as pending with its listing filter and lets the owner reject it with its decision', async () => {
    const release = thisRelease();
    const rows = [
      await release.propose('course.update', { id: 'course-intro', publiclyVisible: true }),
      await release.propose('course.update', { id: 'course-public', salesUrl: 'https://acme.example.test/public' }),
      await release.propose('course.archive', { courseId: 'course-public' }),
      await release.propose('course.restore', { courseId: 'course-old' }),
    ];
    const store: unknown[] = rows.map((row): unknown => JSON.parse(JSON.stringify(row)));
    const pending = rows.map((row) => ({ id: row.id, operation: row.operation, status: 'pending' }));
    expect(listedByBuild(store, TENANT, 'pending', NOW)).toEqual(pending);
    expect(listedByBuild(store, TENANT, undefined, NOW)).toEqual(pending);

    for (const row of rows) expect(rejectedInBuild(store, row.id, 'user-owner', NOW), row.operation).toBe('move');

    expect(listedByBuild(store, TENANT, 'pending', NOW)).toEqual([]);
    expect(listedByBuild(store, TENANT, 'rejected', NOW)).toEqual(rows.map((row) => ({ id: row.id, operation: row.operation, status: 'rejected' })));
    expect(store.map((stored) => storedChangeProposalSchema.parse(stored))).toEqual(rows.map((row) => ({
      ...row, status: 'rejected', decidedByUserId: 'user-owner', decidedAt: NOW, decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
    })));
    expect(rejectedInBuild(store, rows[0]?.id ?? '', 'user-owner', NOW)).toBe('refuse');
  });
});
