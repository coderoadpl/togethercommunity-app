import type { SurfaceAssignmentStep } from '#core/client/index.js';
import { FURGONETKA_CALLBACK_PATH, type FurgonetkaSettingsView } from '#core/domain/furgonetka.js';
import type { TenantRouting } from '#core/domain/index.js';
import {
  surfaceClass,
  surfaceKeySchema,
  surfaceRoleSchema,
  type SurfaceAssignmentsView,
  type SurfaceKey,
  type SurfaceRole,
} from '#core/domain/surface-domain.js';

export type SurfaceDraft = Readonly<Record<SurfaceRole, string | null>>;
export type SurfaceOrigins = Readonly<Record<SurfaceKey, string>>;
type CustomDomain = TenantRouting['customDomains'][number];

export type SurfaceCatalog = {
  platformOrigin: string;
  domains: readonly CustomDomain[];
  origins: Readonly<Record<string, string>>;
  unreachableStudio: string | null;
};

export type SurfaceOption = {
  domain: string;
  status: CustomDomain['status'];
  verified: boolean;
  conflict: SurfaceKey | null;
};

type AccountSurface = Extract<SurfaceKey, 'studio' | 'member'>;

export type SurfaceConsequence =
  | { kind: 'sign-in-again'; moves: readonly { surface: AccountSurface; origin: string }[] }
  | { kind: 'passkeys' }
  | { kind: 'google' }
  | { kind: 'studio-moves'; origin: string }
  | { kind: 'furgonetka-redirect'; redirectUri: string }
  | { kind: 'furgonetka-map'; origin: string };

const ACCOUNT_SURFACES: readonly AccountSurface[] = ['studio', 'member'];

const hostOf = (origin: string): string => new URL(origin).host;
const hostNameOf = (origin: string): string => new URL(origin).hostname;

export const surfaceCatalog = (
  routing: Pick<TenantRouting, 'tenantHost' | 'storageCorsOrigins' | 'customDomains'>,
  unreachableStudioOrigin: string | null = null,
): SurfaceCatalog => {
  const listed = (matches: (origin: string) => boolean, fallback: string) =>
    routing.storageCorsOrigins.find(matches) ?? fallback;
  return {
    platformOrigin: listed((origin) => hostOf(origin) === routing.tenantHost, `https://${routing.tenantHost}`),
    domains: routing.customDomains,
    origins: Object.fromEntries(routing.customDomains.map(({ domain }) =>
      [domain, listed((origin) => hostNameOf(origin) === domain, `https://${domain}`)])),
    unreachableStudio: unreachableStudioOrigin === null ? null : hostNameOf(unreachableStudioOrigin),
  };
};

export const originOf = (catalog: SurfaceCatalog, domain: string): string =>
  catalog.origins[domain] ?? `https://${domain}`;

export const draftOf = (view: SurfaceAssignmentsView): SurfaceDraft => {
  const assigned = (role: SurfaceRole) => view.assignments.find((entry) => entry.role === role)?.domain ?? null;
  return {
    main: assigned('main'),
    studio: assigned('studio'),
    member: assigned('member'),
    storefront: assigned('storefront'),
    checkout: assigned('checkout'),
  };
};

const verifiedDomains = (catalog: SurfaceCatalog): Set<string> =>
  new Set(catalog.domains.filter((domain) => domain.verified).map((domain) => domain.domain));

const effectiveRoles = (draft: SurfaceDraft, catalog: SurfaceCatalog): Map<SurfaceRole, string> => {
  const verified = verifiedDomains(catalog);
  const roles = new Map<SurfaceRole, string>();
  for (const role of surfaceRoleSchema.options) {
    const domain = draft[role];
    if (domain !== null && verified.has(domain)) roles.set(role, domain);
  }
  return roles;
};

export const resolvedOrigins = (draft: SurfaceDraft, catalog: SurfaceCatalog): SurfaceOrigins => {
  const roles = effectiveRoles(draft, catalog);
  const originFor = (surface: SurfaceKey) => {
    const domain = roles.get(surface) ?? roles.get('main');
    return domain === undefined ? catalog.platformOrigin : originOf(catalog, domain);
  };
  return {
    studio: originFor('studio'),
    member: originFor('member'),
    storefront: originFor('storefront'),
    checkout: originFor('checkout'),
  };
};

const knownHost = (catalog: SurfaceCatalog, hostName: string): boolean =>
  hostName === hostNameOf(catalog.platformOrigin) || verifiedDomains(catalog).has(hostName);

export const servedSurfaces = (draft: SurfaceDraft, catalog: SurfaceCatalog, hostName: string): SurfaceKey[] => {
  const roles = effectiveRoles(draft, catalog);
  const platformHost = hostNameOf(catalog.platformOrigin);
  if (!knownHost(catalog, hostName)) return [];
  const overrides = surfaceKeySchema.options.filter((surface) => roles.get(surface) === hostName);
  const inherits = hostName === platformHost || hostName === roles.get('main') || overrides.length === 0;
  if (!inherits) return overrides;
  const recovered = hostName === platformHost && catalog.unreachableStudio !== null && roles.get('studio') === catalog.unreachableStudio;
  return surfaceKeySchema.options.filter((surface) =>
    !roles.has(surface) || roles.get(surface) === hostName || (recovered && surface === 'studio'));
};

const conflictFor = (draft: SurfaceDraft, role: SurfaceRole, domain: string): SurfaceKey | null => {
  if (role === 'main') return null;
  return surfaceKeySchema.options.find((other) =>
    other !== role && draft[other] === domain && surfaceClass(other) !== surfaceClass(role)) ?? null;
};

export const roleOptions = (role: SurfaceRole, draft: SurfaceDraft, catalog: SurfaceCatalog): SurfaceOption[] =>
  catalog.domains.map((domain) => ({
    domain: domain.domain,
    status: domain.status,
    verified: domain.verified,
    conflict: conflictFor(draft, role, domain.domain),
  }));

export const changedRoles = (saved: SurfaceDraft, draft: SurfaceDraft): SurfaceRole[] =>
  surfaceRoleSchema.options.filter((role) => saved[role] !== draft[role]);

const mixesClasses = (state: SurfaceDraft): boolean =>
  surfaceKeySchema.options.some((surface) => conflictFor(state, surface, state[surface] ?? '') !== null);

export type SavePlan =
  | { kind: 'ready'; steps: SurfaceAssignmentStep[] }
  | { kind: 'strands-host'; alternative: string | null };

const servesAccount = (state: SurfaceDraft, catalog: SurfaceCatalog, hostName: string): boolean =>
  servedSurfaces(state, catalog, hostName).some((surface) => surfaceClass(surface) === 'account');

const draftKey = (state: SurfaceDraft): string => surfaceRoleSchema.options.map((role) => state[role] ?? '').join(' ');

const candidateSteps = (state: SurfaceDraft, draft: SurfaceDraft): SurfaceAssignmentStep[] => {
  const pending = changedRoles(state, draft);
  return [
    ...pending.filter((role) => draft[role] === null).map((role) => ({ role, domain: null })),
    ...pending.filter((role) => draft[role] !== null).map((role) => ({ role, domain: draft[role] })),
    ...pending.filter((role) => draft[role] !== null && state[role] !== null).map((role) => ({ role, domain: null })),
  ];
};

const stepsFrom = (
  saved: SurfaceDraft,
  draft: SurfaceDraft,
  catalog: SurfaceCatalog,
  hostName: string,
): SurfaceAssignmentStep[] | null => {
  const guarded = servesAccount(saved, catalog, hostName);
  const queue: { state: SurfaceDraft; steps: SurfaceAssignmentStep[] }[] = [{ state: saved, steps: [] }];
  const seen = new Set([draftKey(saved)]);
  for (const { state, steps } of queue) {
    if (changedRoles(state, draft).length === 0) return steps;
    if (guarded && !servesAccount(state, catalog, hostName)) continue;
    for (const step of candidateSteps(state, draft)) {
      const next = { ...state, [step.role]: step.domain };
      if (mixesClasses(next) || seen.has(draftKey(next))) continue;
      seen.add(draftKey(next));
      queue.push({ state: next, steps: [...steps, step] });
    }
  }
  return null;
};

const studioHosts = (state: SurfaceDraft, catalog: SurfaceCatalog): { hostName: string; origin: string }[] =>
  [
    { hostName: hostNameOf(catalog.platformOrigin), origin: catalog.platformOrigin },
    ...[...verifiedDomains(catalog)].map((domain) => ({ hostName: domain, origin: originOf(catalog, domain) })),
  ].filter(({ hostName }) => servedSurfaces(state, catalog, hostName).includes('studio'));

export const savePlan = (
  saved: SurfaceDraft,
  draft: SurfaceDraft,
  catalog: SurfaceCatalog,
  currentHostName: string,
): SavePlan => {
  const steps = stepsFrom(saved, draft, catalog, currentHostName);
  if (steps !== null) return { kind: 'ready', steps };
  const alternative = studioHosts(saved, catalog).find(({ hostName }) =>
    hostName !== currentHostName && stepsFrom(saved, draft, catalog, hostName) !== null);
  return { kind: 'strands-host', alternative: alternative?.origin ?? null };
};

export const studioDestination = (state: SurfaceDraft, catalog: SurfaceCatalog, currentHostName: string): string | null =>
  knownHost(catalog, currentHostName) && !servedSurfaces(state, catalog, currentHostName).includes('studio')
    ? resolvedOrigins(state, catalog).studio
    : null;

const furgonetkaConnected = (furgonetka: FurgonetkaSettingsView): boolean =>
  furgonetka.source === 'workspace' && Object.values(furgonetka.slots).some((slot) => slot.status === 'connected' || slot.status === 'reconnect_required');

const furgonetkaMapped = (furgonetka: FurgonetkaSettingsView): boolean =>
  Object.values(furgonetka.slots).some((slot) => slot.map !== null);

export const needsFurgonetka = (saved: SurfaceDraft, draft: SurfaceDraft, catalog: SurfaceCatalog): boolean => {
  const before = resolvedOrigins(saved, catalog);
  const after = resolvedOrigins(draft, catalog);
  return before.studio !== after.studio || before.checkout !== after.checkout;
};

export const surfaceConsequences = (input: {
  saved: SurfaceDraft;
  draft: SurfaceDraft;
  catalog: SurfaceCatalog;
  currentHostName: string;
  furgonetka: FurgonetkaSettingsView | undefined;
}): SurfaceConsequence[] => {
  const { saved, draft, catalog, furgonetka } = input;
  const before = resolvedOrigins(saved, catalog);
  const after = resolvedOrigins(draft, catalog);
  const moves = ACCOUNT_SURFACES
    .filter((surface) => before[surface] !== after[surface])
    .map((surface) => ({ surface, origin: after[surface] }));
  const destination = studioDestination(draft, catalog, input.currentHostName);
  const studioStillHere = studioDestination(saved, catalog, input.currentHostName) === null;
  const consequences: SurfaceConsequence[] = [];
  if (destination !== null && studioStillHere) consequences.push({ kind: 'studio-moves', origin: destination });
  if (moves.length > 0) consequences.push({ kind: 'sign-in-again', moves }, { kind: 'passkeys' });
  if (moves.some((move) => move.origin !== catalog.platformOrigin)) consequences.push({ kind: 'google' });
  if (furgonetka !== undefined && before.studio !== after.studio && furgonetkaConnected(furgonetka)) {
    consequences.push({ kind: 'furgonetka-redirect', redirectUri: `${after.studio}${FURGONETKA_CALLBACK_PATH}` });
  }
  if (furgonetka !== undefined && before.checkout !== after.checkout && furgonetkaMapped(furgonetka)) {
    consequences.push({ kind: 'furgonetka-map', origin: after.checkout });
  }
  return consequences;
};
