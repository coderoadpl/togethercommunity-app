import {
  accessItemIds,
  changeProposalAccessChange,
  changeProposalCreatedProductAccess,
  changeProposalRenamesCourseStructure,
  changeProposalSetsLessonFlag,
  changeProposalUpdatesLessonContent,
  changeProposalKeyState,
  changeProposalStagedFileId,
  couponReviewScopeProductIds,
  courseReachFacts,
  isChangeProposalReference,
  knownChangeProposalTargetKind,
  lessonPreviewPlacingCourseIds,
  type ChangeProposal,
  type ChangeProposalAccessLabels,
  type ChangeProposalOwnerFacts,
  type ChangeProposalProposedFile,
  type ChangeProposalTargetCourse,
  type ChangeProposalTargetPrice,
  type LessonHtmlTextEntry,
} from '#core/domain/index.js';

import { keyNamed } from './change-proposal-access.js';
import type { KeyDownloadFileRepository } from './key-download-ports.js';
import { proposalLessonHtmlTexts } from './lesson-html-text.js';
import type {
  ChangeProposalGroupRepository,
  ChangeProposalPeopleReader,
  ChangeProposalTargetLabelReader,
  ChangeProposalTargetLabelRequest,
  ShopManagementKeyRepository,
} from './ports.js';

export interface ChangeProposalOwnerViewDeps {
  shopManagementKeys: Pick<ShopManagementKeyRepository, 'listByTenant'>;
  changeProposalGroups: Pick<ChangeProposalGroupRepository, 'listByIds'>;
  changeProposalTargetLabels: ChangeProposalTargetLabelReader;
  changeProposalPeople: ChangeProposalPeopleReader;
  keyDownloadFiles: Pick<KeyDownloadFileRepository, 'listProposed'>;
}

export interface ChangeProposalPersonFacts {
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
    const named = changeProposalRenamesCourseStructure(proposal) || changeProposalUpdatesLessonContent(proposal) || changeProposalSetsLessonFlag(proposal);
    return named && id !== null && !isChangeProposalReference(id) ? { kind, id } : null;
  }
  const applied = proposal.status === 'applied' ? proposal.appliedResourceId : null;
  if (proposal.operation === 'price.create' && applied !== null) return { kind: 'price', id: applied };
  if (id !== null && !isChangeProposalReference(id)) return { kind, id };
  if (proposal.operation === 'price.create' || applied === null || changeProposalStagedFileId(proposal.operation, proposal.input) !== null) return null;
  return { kind, id: applied };
};

type ProposedFileSubject = Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'proposedByKeyId'>;

/** Display facts read at view time; `available` says whether the proposal still holds its staged file, not whether the storage has it. */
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
  const previewCourseIds = lessonPreviewPlacingCourseIds(proposal);
  if (previewCourseIds !== null) return { courseIds: previewCourseIds, moduleIds: [], lessonIds: [] };
  const change = changeProposalAccessChange(proposal);
  const items = change === null ? changeProposalCreatedProductAccess(proposal) : [...change.before, ...change.after];
  return items === null ? null : accessItemIds(items);
};

/** Read at view time for display only; the titles never take part in a decision. */
const readAccessLabels = async (
  tenantId: string,
  proposals: readonly AccessSubject[],
  deps: Pick<ChangeProposalOwnerViewDeps, 'changeProposalTargetLabels'>,
): Promise<(proposal: AccessSubject) => ChangeProposalAccessLabels | null> => {
  const wanted = proposals.map(accessIdsOf).filter((ids) => ids !== null);
  const lookup = (kind: 'courseIds' | 'moduleIds' | 'lessonIds') =>
    distinct(wanted.flatMap((ids) => ids[kind]).filter((id) => !isChangeProposalReference(id)));
  const requested = { courseIds: lookup('courseIds'), moduleIds: lookup('moduleIds'), lessonIds: lookup('lessonIds') };
  const titles = Object.values(requested).some((ids) => ids.length > 0) ? await deps.changeProposalTargetLabels.accessTitles(tenantId, requested) : null;
  const titleById = (found: ReadonlyArray<{ id: string; title: string }>) => new Map(found.map((entry) => [entry.id, entry.title]));
  const courseTitles = titleById(titles?.courses ?? []);
  const moduleTitles = titleById(titles?.modules ?? []);
  const lessonTitles = titleById(titles?.lessons ?? []);
  const archived = new Set((titles?.courses ?? []).filter((course) => course.archived).map((course) => course.id));
  const labelled = (ids: readonly string[], found: ReadonlyMap<string, string>) => ids.map((id) => ({ id, title: found.get(id) ?? null }));
  return (proposal) => {
    const ids = accessIdsOf(proposal);
    if (ids === null) return null;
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

export const changeProposalOwnerFacts = async (
  tenantId: string,
  proposals: readonly FactsSubject[],
  deps: ChangeProposalOwnerViewDeps,
  now: string,
  otherPeople: ReadonlyArray<string | null> = [],
  lessonHtmlTexts: (proposal: FactsSubject) => LessonHtmlTextEntry[] | null = proposalLessonHtmlTexts,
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
    const texts = lessonHtmlTexts(proposal);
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
      ...(texts === null ? {} : { lessonHtmlTexts: texts }),
    };
  };
  return { factsOf, person };
};
