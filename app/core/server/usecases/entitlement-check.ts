import {
  ENTITLEMENT_CHECK_VERSION,
  entitlementCheckInputSchema,
  entitlementSourceOf,
  err,
  forbidden,
  memberTombstone,
  ok,
  validation,
  type AppError,
  type EntitlementCheckOutput,
  type EntitlementCheckResult,
  type EntitlementIdentity,
  type EntitlementSubject,
  type Member,
  type MemberSubscription,
  type ProductEntitlement,
  type ProductGrant,
  type Result,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { Clock, EntitlementSubjectReader, EntitlementSubjectReads } from '../ports.js';
import { activeMemberGrants } from './entitlements.js';

export interface EntitlementCheckDeps {
  entitlementSubjects: EntitlementSubjectReader;
  clock: Clock;
}

export interface ApplicationKeyProductScope {
  productIds: readonly string[] | null;
}

// A subject that matches nobody still runs every lookup, with placeholder ids whose results are discarded, so the query sequence does not reveal whether the person exists.
const NO_USER_ID = 'entitlement-check:no-user';
const NO_MEMBER_ID = 'entitlement-check:no-member';

interface SubjectLookup {
  member: Member | null;
  grants: ProductGrant[];
  subscriptions: MemberSubscription[];
}

const isErased = (member: Member): boolean => member.userId === memberTombstone(member.id).userId;

const usableMember = (member: Member | null): Member | null =>
  member !== null && member.deletedAt === null && member.bannedAt === null && !isErased(member) ? member : null;

type SubjectAccount = Awaited<ReturnType<EntitlementSubjectReads['findAccountByEmail']>>;

const verifiedAccount = (account: SubjectAccount): SubjectAccount => (account !== null && account.emailVerified ? account : null);

const belongsToAccount = (member: Member | null, account: SubjectAccount): Member | null =>
  member !== null && account !== null && member.userId === account.userId ? member : null;

const findCandidateById = async (tenantId: string, memberId: string, reader: EntitlementSubjectReads): Promise<Member | null> => {
  const member = usableMember(await reader.findMemberById(tenantId, memberId));
  const account = verifiedAccount(await reader.findAccountById(member?.userId ?? NO_USER_ID));
  return belongsToAccount(member, account);
};

const findCandidateByEmail = async (tenantId: string, email: string, reader: EntitlementSubjectReads): Promise<Member | null> => {
  const account = verifiedAccount(await reader.findAccountByEmail(email));
  const member = usableMember(await reader.findMemberByUser(tenantId, account?.userId ?? NO_USER_ID));
  return belongsToAccount(member, account);
};

const findCandidate = (tenantId: string, subject: EntitlementSubject, reader: EntitlementSubjectReads): Promise<Member | null> =>
  'memberId' in subject ? findCandidateById(tenantId, subject.memberId, reader) : findCandidateByEmail(tenantId, subject.email, reader);

// An import sets the account's verified flag without the person, so a match also needs a sign-in recorded for the member in this workspace.
const findSubjectMember = async (tenantId: string, subject: EntitlementSubject, reader: EntitlementSubjectReads): Promise<Member | null> => {
  const candidate = await findCandidate(tenantId, subject, reader);
  const signedIn = await reader.hasSignedIn(tenantId, candidate?.id ?? NO_MEMBER_ID, candidate?.userId ?? NO_USER_ID);
  return signedIn ? candidate : null;
};

const lookupSubject = async (
  tenantId: string,
  subject: EntitlementSubject,
  now: string,
  reader: EntitlementSubjectReads,
): Promise<SubjectLookup> => {
  const member = await findSubjectMember(tenantId, subject, reader);
  const scope = { tenantId, memberId: member?.id ?? NO_MEMBER_ID };
  const grants = await activeMemberGrants(scope, now, { grants: { listActiveForMember: reader.listActiveGrants } });
  const subscriptions = await reader.listSubscriptions(tenantId, scope.memberId);
  return member === null
    ? { member: null, grants: [], subscriptions: [] }
    : { member, grants, subscriptions: subscriptions.filter((subscription) => subscription.mode === 'live') };
};

const identityOf = (lookup: SubjectLookup): EntitlementIdentity | null => (lookup.member === null ? null : 'verified');

const newestSubscriptionFor = (productId: string, subscriptions: readonly MemberSubscription[]): MemberSubscription | null =>
  subscriptions
    .filter((subscription) => subscription.productId === productId)
    .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ?? null;

const subscriptionIsCurrent = (subscription: MemberSubscription, checkedAt: string): boolean =>
  subscription.status === 'active'
  || subscription.status === 'past_due'
  || Date.parse(subscription.currentPeriodEnd) >= Date.parse(checkedAt);

const productEntitlement = (
  productId: string,
  lookup: SubjectLookup,
  readsMembers: boolean,
  checkedAt: string,
): ProductEntitlement => {
  const grant = lookup.grants.find((candidate) => candidate.productId === productId);
  const subscription = newestSubscriptionFor(productId, lookup.subscriptions);
  // A subscription keeps its grant window moving, so an open-ended grant next to an old subscription is a one-time purchase.
  const backedBySubscription = subscription !== null && grant !== undefined && grant.expiresAt !== null
    && subscriptionIsCurrent(subscription, checkedAt);
  const reportsSubscription = subscription !== null && (backedBySubscription || readsMembers);
  return {
    productId,
    access: grant !== undefined,
    source: grant === undefined ? null : entitlementSourceOf(grant.source, backedBySubscription),
    subscription: reportsSubscription
      ? { status: subscription.status, currentPeriodEnd: subscription.currentPeriodEnd, cancelAtPeriodEnd: subscription.cancelAtPeriodEnd }
      : null,
    checkedAt,
  };
};

const answeredProductIds = (requested: readonly string[] | null, lookup: SubjectLookup): readonly string[] =>
  requested ?? [...new Set(lookup.grants.map((grant) => grant.productId))].toSorted();

const requestedProducts = (
  input: readonly string[] | undefined,
  scope: ApplicationKeyProductScope,
): Result<readonly string[] | null, AppError> => {
  if (input === undefined) return ok(scope.productIds);
  const allowed = scope.productIds;
  if (allowed !== null && input.some((productId) => !allowed.includes(productId))) {
    return err(forbidden('This key cannot check one of the requested products'));
  }
  return ok([...new Set(input)]);
};

interface ValidationIssueOutline {
  path: (string | number)[];
  code: string;
}

const issuesWithoutText = (issues: readonly ValidationIssueOutline[]): ValidationIssueOutline[] =>
  issues.map((issue) => ({ path: issue.path, code: issue.code }));

const isApplicationKey = (ctx: Ctx): boolean => ctx.machineActor?.kind === 'application_key';

const keyReadsMembers = (ctx: Ctx): boolean => authorizeTenant(ctx, 'entitlement:member:read').ok;

export const checkEntitlements = async (
  ctx: Ctx,
  input: unknown,
  scope: ApplicationKeyProductScope,
  deps: EntitlementCheckDeps,
): Promise<Result<EntitlementCheckOutput, AppError>> => {
  const tenant = authorizeTenant(ctx, 'entitlement:check');
  if (!tenant.ok) return tenant;
  if (!isApplicationKey(ctx)) return err(forbidden('Entitlements are checked only with an application key'));
  const parsed = entitlementCheckInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid entitlement check', issuesWithoutText(parsed.error.issues)));
  const products = requestedProducts(parsed.data.productIds, scope);
  if (!products.ok) return products;
  const readsMembers = keyReadsMembers(ctx);
  if (!readsMembers && parsed.data.subjects.some((subject) => 'memberId' in subject)) {
    return err(forbidden('A member id lookup needs a key with entitlements:members:read'));
  }
  const checkedAt = deps.clock.nowIso();
  return deps.entitlementSubjects.readInSnapshot(async (reader) => {
    const results: EntitlementCheckResult[] = [];
    for (const subject of parsed.data.subjects) {
      const lookup = await lookupSubject(tenant.value, subject, checkedAt, reader);
      const entries = answeredProductIds(products.value, lookup).map((productId) => productEntitlement(productId, lookup, readsMembers, checkedAt));
      const revealsMatch = readsMembers || entries.some((entry) => entry.access);
      results.push({
        subject,
        identity: revealsMatch ? identityOf(lookup) : null,
        products: entries,
        member: readsMembers && lookup.member !== null ? { id: lookup.member.id } : null,
      });
    }
    return ok({ version: ENTITLEMENT_CHECK_VERSION, results });
  });
};
