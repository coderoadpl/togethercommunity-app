import { z } from 'zod';

import {
  changeProposalChangesCourseStructure,
  changeProposalCreatedKind,
  changeProposalReference,
  couponArchiveReview,
  couponReviewCode,
  courseReachKeptFields,
  isChangeProposalReference,
  parseProposalImagePath,
  type ChangeProposalOwnerView,
  type ChangeProposalReferenceKind,
  type ProposalImageExtension,
  visibleUntrustedText,
} from '#core/domain/index.js';

type JsonValue = ChangeProposalOwnerView['input'][string];

type Side = 'before' | 'after';

export type DisplayValue =
  | { kind: 'empty' }
  | { kind: 'text'; text: string; long: boolean; breakAnywhere: boolean }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'number'; value: number }
  | { kind: 'money'; amountCents: number; currency: string | null }
  | { kind: 'enum'; field: string; value: string | number }
  | {
    kind: 'price';
    amountCents: number;
    currency: string;
    interval: PriceInterval | null;
    intervalCount: number;
    active: boolean | null;
  }
  | { kind: 'date'; iso: string }
  | { kind: 'image'; path: string; awaitingApproval: ImageAwaitingApproval | null }
  | { kind: 'unavailable-image'; path: string }
  | { kind: 'reference'; thing: ChangeProposalReferenceKind | 'item'; position: number; label: string | null; finalLabel: string | null }
  | { kind: 'file'; fileName: string; sizeBytes: number | null }
  | { kind: 'list'; items: DisplayValue[] }
  | { kind: 'record'; entries: DisplayEntry[] };

export interface ImageAwaitingApproval {
  proposalId: string;
  digest: string;
  extension: ProposalImageExtension;
}

interface DisplayEntry {
  field: string;
  value: DisplayValue;
}

type PriceInterval = 'day' | 'week' | 'month' | 'year';

export type DisplayRow =
  | { kind: 'change'; field: string; before: DisplayValue | null; after: DisplayValue | null }
  | { kind: 'delta'; field: string; delta: number };

export interface GroupItemReference {
  thing: ChangeProposalReferenceKind | 'item';
  position: number;
  label: string | null;
  finalLabel: string | null;
}

export interface RenamedCourse {
  name: string;
  position: number;
}

export interface GroupReferences {
  applied: boolean;
  items: ReadonlyMap<string, GroupItemReference>;
  renamedCourses: ReadonlyMap<string, RenamedCourse>;
}

const NO_REFERENCES: GroupReferences = { applied: false, items: new Map(), renamedCourses: new Map() };

const LONG_TEXT_LENGTH = 280;

const REFERENCE_PREFIX_LENGTH = '$proposal:'.length;

const HIDDEN_FIELDS = new Set(['exists', 'revision']);

const STRUCTURE_NAME_FIELDS = new Set(['title', 'prefix', 'name']);

const NAMED_COURSE_OPERATIONS: ReadonlySet<string> = new Set(['course.create', 'course.update']);

const MONEY_FIELDS = new Set(['priceCents', 'amountCents']);

const IMAGE_FIELDS = new Set(['coverUrl', 'logoUrl', 'logoDarkUrl', 'faviconUrl', 'ogImageUrl']);

const GALLERY_ENTRY_FIELDS: Readonly<Record<string, string>> = { url: 'galleryImage', alt: 'galleryImageAlt' };

const ENUM_FIELDS = new Set([
  'type', 'visibility', 'salesChannel', 'deliveryMethod', 'parcelTemplate', 'kind', 'interval', 'vatRate',
  'invoiceVatMode', 'invoiceVatRatePercent', 'invoiceExemptionBasisKind', 'invoicingProvider', 'ksefSubmissionMode',
  'autoIssueInvoiceScope', 'defaultLanguage',
]);

const FIELD_ORDER = [
  'title', 'name', 'heading', 'type', 'description', 'slug', 'priceCents', 'amountCents', 'currency', 'kind', 'interval',
  'activePrices', 'prices', 'published', 'active', 'listed', 'visibility', 'productIds', 'validFrom', 'validTo',
  'tracked', 'onHand', 'reserved', 'lowStockThreshold', 'coverUrl', 'images',
];

const PUBLIC_ASSET_PATH = /^\/api\/public\/assets(\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/;

const CONTENT_ADDRESSED_ASSET_PATH = /^\/api\/public\/assets\/[^/]+\/[0-9a-f]{64}\.[^/.]+$/;

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export const isSameOriginPublicAssetPath = (value: string): boolean => PUBLIC_ASSET_PATH.test(value);

const IMAGE_FINGERPRINT_LENGTH = 12;

const DIGEST_TAIL_LENGTH = 4;

export const imageFingerprint = (digest: string): string => digest.slice(0, IMAGE_FINGERPRINT_LENGTH);

export const shortProposedImagePath = (path: string): string | null => {
  const proposed = parseProposalImagePath(path);
  if (proposed === null) return null;
  const digest = `${imageFingerprint(proposed.digest)}…${proposed.digest.slice(-DIGEST_TAIL_LENGTH)}`;
  return `/api/public/assets/${proposed.kind}/${digest}.${proposed.extension}`;
};

const stringField = (record: { [key: string]: JsonValue }, field: string): string | null => {
  const value = record[field];
  return typeof value === 'string' && value.length > 0 ? value : null;
};

const numberField = (record: { [key: string]: JsonValue }, field: string): number | null => {
  const value = record[field];
  return typeof value === 'number' ? value : null;
};

const intervalOf = (value: JsonValue | undefined): PriceInterval | null =>
  value === 'day' || value === 'week' || value === 'month' || value === 'year' ? value : null;

interface ValueContext {
  references: GroupReferences;
  currency: string | null;
  pendingProposalId: string | null;
}

export type PriceDisplay = Extract<DisplayValue, { kind: 'price' }>;

export const priceOf = (record: { [key: string]: JsonValue }): PriceDisplay | null => {
  const amountCents = numberField(record, 'amountCents');
  const currency = stringField(record, 'currency');
  if (amountCents === null || currency === null) return null;
  const active = record['active'];
  return {
    kind: 'price',
    amountCents,
    currency,
    interval: record['kind'] === 'recurring' ? intervalOf(record['interval']) : null,
    intervalCount: numberField(record, 'intervalCount') ?? 1,
    active: typeof active === 'boolean' ? active : null,
  };
};

const fileOf = (record: { [key: string]: JsonValue }): DisplayValue | null => {
  const fileName = stringField(record, 'fileName');
  return fileName === null ? null : { kind: 'file', fileName, sizeBytes: numberField(record, 'sizeBytes') };
};

export const referencedItem = (value: string, references: GroupReferences): GroupItemReference | null =>
  isChangeProposalReference(value) ? references.items.get(value.slice(REFERENCE_PREFIX_LENGTH)) ?? null : null;

export const renamedLiveCourse = (id: string, references: GroupReferences): RenamedCourse | null =>
  isChangeProposalReference(id) ? null : references.renamedCourses.get(id) ?? null;

const referenceOf = (value: string, references: GroupReferences): DisplayValue | null => {
  const item = referencedItem(value, references);
  return item === null ? null : { kind: 'reference', ...item };
};

const textValue = (value: string): DisplayValue => value.length === 0
  ? { kind: 'empty' }
  : { kind: 'text', text: value, long: value.length > LONG_TEXT_LENGTH || value.includes('\n'), breakAnywhere: !/\s/.test(value) };

const stringValue = (field: string, value: string, context: ValueContext, image: boolean): DisplayValue => {
  if (value.length === 0) return { kind: 'empty' };
  const reference = referenceOf(value, context.references);
  if (reference !== null) return reference;
  if (CONTENT_ADDRESSED_ASSET_PATH.test(value) && parseProposalImagePath(value) === null) return { kind: 'unavailable-image', path: value };
  if (image) {
    const proposed = context.pendingProposalId === null ? null : parseProposalImagePath(value);
    if (proposed !== null && context.pendingProposalId !== null) {
      return { kind: 'image', path: value, awaitingApproval: { proposalId: context.pendingProposalId, digest: proposed.digest, extension: proposed.extension } };
    }
    if (isSameOriginPublicAssetPath(value)) return { kind: 'image', path: value, awaitingApproval: null };
  }
  if (ENUM_FIELDS.has(field)) return { kind: 'enum', field, value };
  if (ISO_DATE_TIME.test(value) && !Number.isNaN(Date.parse(value))) return { kind: 'date', iso: value };
  return textValue(value);
};

const displayValue = (
  field: string,
  value: JsonValue | undefined,
  context: ValueContext,
  image = IMAGE_FIELDS.has(field),
): DisplayValue => {
  if (value === undefined || value === null) return { kind: 'empty' };
  if (typeof value === 'string') return stringValue(field, value, context, image);
  if (typeof value === 'number') {
    if (MONEY_FIELDS.has(field)) return { kind: 'money', amountCents: value, currency: context.currency };
    return ENUM_FIELDS.has(field) ? { kind: 'enum', field, value } : { kind: 'number', value };
  }
  if (typeof value === 'boolean') return { kind: 'boolean', value };
  if (Array.isArray(value)) {
    return value.length === 0 ? { kind: 'empty' } : { kind: 'list', items: value.map((entry) => displayValue(field, entry, context)) };
  }
  const special = priceOf(value) ?? fileOf(value);
  if (special !== null) return special;
  const keys = Object.keys(value);
  const shown = keys.length > 1 ? keys.filter((key) => key !== 'id') : keys;
  if (shown.length === 0) return { kind: 'empty' };
  const gallery = field === 'images';
  return {
    kind: 'record',
    entries: shown.map((key) => ({
      field: gallery ? GALLERY_ENTRY_FIELDS[key] ?? key : key,
      value: displayValue(
        key,
        value[key],
        { ...context, currency: stringField(value, 'currency') ?? context.currency },
        IMAGE_FIELDS.has(key) || (gallery && key === 'url'),
      ),
    })),
  };
};

const fieldRank = (field: string): number => {
  const rank = FIELD_ORDER.indexOf(field);
  return rank === -1 ? FIELD_ORDER.length : rank;
};

const currencyOn = (proposal: Pick<ChangeProposalOwnerView, 'effect' | 'input'>, side: Side): string | null => {
  const change = proposal.effect['currency'];
  if (change !== undefined && 'before' in change && typeof change[side] === 'string') return change[side];
  const input = proposal.input['currency'];
  return typeof input === 'string' ? input : null;
};

const existenceChange = (proposal: Pick<ChangeProposalOwnerView, 'effect'>): 'created' | 'removed' | null => {
  const change = proposal.effect['exists'];
  if (change === undefined || !('before' in change)) return null;
  if (change.before === false && change.after === true) return 'created';
  if (change.before === true && change.after === false) return 'removed';
  return null;
};

export const proposalRemovesRecord = (proposal: Pick<ChangeProposalOwnerView, 'effect'>): boolean =>
  existenceChange(proposal) === 'removed';

export const proposalCreatesRecord = (proposal: Pick<ChangeProposalOwnerView, 'effect'>): boolean =>
  existenceChange(proposal) === 'created';

export const proposalRows = (
  proposal: Pick<ChangeProposalOwnerView, 'effect' | 'input'> & Partial<Pick<ChangeProposalOwnerView, 'operation'>>,
  references: GroupReferences = NO_REFERENCES,
  pendingProposalId: string | null = null,
): DisplayRow[] => {
  const existence = existenceChange(proposal);
  const kept = proposal.operation === undefined ? [] : courseReachKeptFields({ operation: proposal.operation, input: proposal.input, effect: proposal.effect });
  const { operation } = proposal;
  const literalNames = operation !== undefined && (changeProposalChangesCourseStructure({ operation }) || NAMED_COURSE_OPERATIONS.has(operation));
  const valueOn = (side: Side, field: string, value: JsonValue | undefined): DisplayValue => literalNames && STRUCTURE_NAME_FIELDS.has(field) && typeof value === 'string'
    ? textValue(visibleUntrustedText(value))
    : displayValue(field, value, {
      references,
      currency: currencyOn(proposal, side),
      pendingProposalId: side === 'after' && !proposal.operation?.startsWith('sales-link.') ? pendingProposalId : null,
    });
  return Object.entries(proposal.effect)
    .filter(([field]) => !HIDDEN_FIELDS.has(field) && !kept.includes(field))
    .sort(([left], [right]) => fieldRank(left) - fieldRank(right))
    .map(([field, change]): DisplayRow => 'delta' in change
      ? { kind: 'delta', field, delta: change.delta }
      : {
          kind: 'change',
          field,
          before: existence === 'created' ? null : valueOn('before', field, change.before),
          after: existence === 'removed' ? null : valueOn('after', field, change.after),
        });
};

export const stockAdjustmentReason = (proposal: Pick<ChangeProposalOwnerView, 'input'>): string | null =>
  stringField(proposal.input, 'reason');

type LabelFacts = Pick<ChangeProposalOwnerView, 'input' | 'targetLabel'> & Partial<Pick<ChangeProposalOwnerView, 'operation'>>;

const itemLabel = (item: LabelFacts): string | null =>
  stringField(item.input, 'title') ?? stringField(item.input, 'heading')
  ?? (item.operation === 'course.create' ? stringField(item.input, 'name') : null) ?? item.targetLabel;

const lastCourseName = (items: readonly Pick<ChangeProposalOwnerView, 'operation' | 'input'>[], created: string): string | null => {
  const last = items.findLast((item) => item.operation === 'course.update' && stringField(item.input, 'id') === changeProposalReference(created)
    && stringField(item.input, 'name') !== null);
  return last === undefined ? null : stringField(last.input, 'name');
};

type GroupItemFacts = Pick<ChangeProposalOwnerView, 'id' | 'operation' | 'input' | 'targetLabel' | 'groupPosition'>;

const liveCourseRenames = (items: readonly GroupItemFacts[]): [string, RenamedCourse][] => items.flatMap((item, index): [string, RenamedCourse][] => {
  const id = item.operation === 'course.update' ? stringField(item.input, 'id') : null;
  const name = stringField(item.input, 'name');
  return id === null || name === null || isChangeProposalReference(id) ? [] : [[id, { name, position: item.groupPosition ?? index + 1 }]];
}).toSorted(([, left], [, right]) => left.position - right.position);

export const groupReferences = (
  items: readonly GroupItemFacts[],
  { courseNameDrift, applied = false }: { courseNameDrift?: ReadonlyMap<string, string>; applied?: boolean } = {},
): GroupReferences => ({
  applied,
  items: new Map(items.map((item, index) => {
    const label = itemLabel(item);
    const renamed = item.operation === 'course.create' ? lastCourseName(items, item.id) : null;
    return [item.id, {
      thing: changeProposalCreatedKind(item.operation) ?? 'item',
      position: item.groupPosition ?? index + 1,
      label,
      finalLabel: renamed ?? label,
    }];
  })),
  renamedCourses: new Map(liveCourseRenames(items).filter(([id]) => !courseNameDrift?.has(id))),
});

export type TargetDisplay =
  | { kind: 'reference'; reference: GroupItemReference }
  | { kind: 'unresolved-reference' }
  | { kind: 'label'; label: string }
  | { kind: 'pending'; label: string | null }
  | { kind: 'created'; label: string | null }
  | { kind: 'gone' };

export const targetName = (target: TargetDisplay): string | null => {
  switch (target.kind) {
    case 'label':
      return target.label;
    case 'pending':
    case 'created':
      return target.label;
    case 'reference':
      return target.reference.label;
    case 'gone':
    case 'unresolved-reference':
      return null;
  }
};

export type TargetFacts = Pick<ChangeProposalOwnerView, 'target' | 'targetLabel' | 'input' | 'appliedResourceId'> & Partial<Pick<ChangeProposalOwnerView, 'operation' | 'effect'>>;

export const proposalTarget = (proposal: TargetFacts, references: GroupReferences = NO_REFERENCES): TargetDisplay => {
  const { id } = proposal.target;
  const reference = id !== null && isChangeProposalReference(id);
  if (reference) {
    const item = references.items.get(id.slice(REFERENCE_PREFIX_LENGTH));
    return item === undefined ? { kind: 'unresolved-reference' } : { kind: 'reference', reference: item };
  }
  if (proposal.targetLabel !== null) return { kind: 'label', label: proposal.targetLabel };
  const created = id === null && proposal.appliedResourceId !== null;
  if (created && proposal.operation !== undefined && changeProposalChangesCourseStructure({ operation: proposal.operation })) {
    return { kind: 'created', label: stringField(proposal.input, 'title') ?? stringField(proposal.input, 'name') };
  }
  if (created && proposal.operation === 'coupon.create') {
    return { kind: 'created', label: proposal.effect === undefined ? null : couponReviewCode({ operation: proposal.operation, effect: proposal.effect }) };
  }
  if (proposal.operation === 'coupon.archive' && id !== null) {
    const archive = proposal.effect === undefined ? null : couponArchiveReview({ operation: proposal.operation, effect: proposal.effect });
    return { kind: 'label', label: archive === null ? visibleUntrustedText(id) : archive.code };
  }
  if (id !== null || created) return { kind: 'gone' };
  return { kind: 'pending', label: itemLabel({ ...proposal, targetLabel: null }) };
};

const isStockAdjustment = (proposal: Pick<ChangeProposalOwnerView, 'operation'>): boolean =>
  proposal.operation === 'stock.adjust';

export const stockAdjustmentProductId = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'input'>): string | null => {
  if (!isStockAdjustment(proposal)) return null;
  const productId = stringField(proposal.input, 'productId');
  return productId === null || isChangeProposalReference(productId) ? null : productId;
};

const proposalFileSchema = z.object({
  id: z.string(),
  lineageId: z.string(),
  versionNumber: z.number().int(),
  latest: z.boolean(),
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: z.number(),
  fingerprint: z.string().nullable(),
  versionNote: z.string().nullable(),
});

export type ProposalFile = z.output<typeof proposalFileSchema>;

const proposalFileListSchema = z.array(proposalFileSchema).nullable().transform((files) => files ?? []);

export type FileChange =
  | { kind: 'added'; file: ProposalFile }
  | { kind: 'replaced'; file: ProposalFile; previous: ProposalFile }
  | { kind: 'removed'; file: ProposalFile; current: ProposalFile | null };

export interface FileChanges {
  changes: FileChange[];
  complete: boolean;
  leavesNoFile: boolean;
}

const FILES_FIELD = 'files';

const latestOf = (files: readonly ProposalFile[], lineageId: string): ProposalFile | null => {
  const lineage = files.filter((file) => file.lineageId === lineageId);
  return lineage.find((file) => file.latest) ?? lineage.toSorted((left, right) => right.versionNumber - left.versionNumber)[0] ?? null;
};

const differsOnlyInLatest = (left: ProposalFile, right: ProposalFile): boolean => {
  const { latest: leftLatest, ...leftRest } = left;
  const { latest: rightLatest, ...rightRest } = right;
  return leftLatest !== rightLatest && JSON.stringify(leftRest) === JSON.stringify(rightRest);
};

export const proposalFileChanges = (proposal: Pick<ChangeProposalOwnerView, 'effect'>): FileChanges | null => {
  const change = proposal.effect[FILES_FIELD];
  if (change === undefined || !('before' in change)) return null;
  const before = proposalFileListSchema.safeParse(change.before);
  const after = proposalFileListSchema.safeParse(change.after);
  if (!before.success || !after.success) return null;
  const beforeIds = new Map(before.data.map((file) => [file.id, file]));
  const afterIds = new Map(after.data.map((file) => [file.id, file]));
  const attached = after.data.filter((file) => !beforeIds.has(file.id)).map((file): FileChange => {
    const previous = latestOf(before.data, file.lineageId);
    return previous === null ? { kind: 'added', file } : { kind: 'replaced', file, previous };
  });
  const removed = before.data.filter((file) => !afterIds.has(file.id))
    .map((file): FileChange => ({ kind: 'removed', file, current: latestOf(after.data, file.lineageId) }));
  const changes = [...attached, ...removed];
  if (changes.length === 0) return null;
  const touched = new Set(changes.map((entry) => entry.file.lineageId));
  const complete = before.data.every((file) => {
    const kept = afterIds.get(file.id);
    return kept === undefined || JSON.stringify(kept) === JSON.stringify(file) || (touched.has(file.lineageId) && differsOnlyInLatest(file, kept));
  });
  return { changes, complete, leavesNoFile: after.data.length === 0 };
};

const proposalFileList = (proposal: Pick<ChangeProposalOwnerView, 'effect'>, side: 'before' | 'after'): ProposalFile[] | null => {
  const change = proposal.effect[FILES_FIELD];
  if (change === undefined || !('after' in change)) return null;
  const list = proposalFileListSchema.safeParse(change[side]);
  return list.success ? list.data : null;
};

export const proposalFilesBefore = (proposal: Pick<ChangeProposalOwnerView, 'effect'>): ProposalFile[] | null => proposalFileList(proposal, 'before');

export const proposalFilesAfter = (proposal: Pick<ChangeProposalOwnerView, 'effect'>): ProposalFile[] | null => proposalFileList(proposal, 'after');

export const proposedImagePaths = (proposals: readonly (Pick<ChangeProposalOwnerView, 'id' | 'effect' | 'input'> & Partial<Pick<ChangeProposalOwnerView, 'operation'>>)[]): string[] => {
  const paths = proposals.flatMap((proposal) => proposalRows(proposal, NO_REFERENCES, proposal.id).flatMap((row) =>
    row.kind === 'change' && row.after?.kind === 'image' && row.after.awaitingApproval !== null ? [row.after.path] : []));
  return [...new Set(paths)];
};
