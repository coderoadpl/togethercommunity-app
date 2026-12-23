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
  originOf: (domain: string) => string;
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
): SurfaceCatalog => {
  const listed = (matches: (origin: string) => boolean, fallback: string) =>
    routing.storageCorsOrigins.find(matches) ?? fallback;
  return {
    platformOrigin: listed((origin) => hostOf(origin) === routing.tenantHost, `https://${routing.tenantHost}`),
    domains: routing.customDomains,
    originOf: (domain) => listed((origin) => hostNameOf(origin) === domain, `https://${domain}`),
  };
};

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
    return domain === undefined ? catalog.platformOrigin : catalog.originOf(domain);
  };
  return {
    studio: originFor('studio'),
    member: originFor('member'),
    storefront: originFor('storefront'),
    checkout: originFor('checkout'),
  };
};

export const servedSurfaces = (draft: SurfaceDraft, catalog: SurfaceCatalog, hostName: string): SurfaceKey[] => {
  const roles = effectiveRoles(draft, catalog);
  const platformHost = hostNameOf(catalog.platformOrigin);
  if (hostName !== platformHost && !verifiedDomains(catalog).has(hostName)) return [];
  const overrides = surfaceKeySchema.options.filter((surface) => roles.get(surface) === hostName);
  const inherits = hostName === platformHost || hostName === roles.get('main') || overrides.length === 0;
  return inherits
    ? surfaceKeySchema.options.filter((surface) => !roles.has(surface) || roles.get(surface) === hostName)
    : overrides;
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

export const savePlan = (saved: SurfaceDraft, draft: SurfaceDraft): SurfaceAssignmentStep[] => {
  const changed = changedRoles(saved, draft);
  const steps: SurfaceAssignmentStep[] = changed
    .filter((role) => draft[role] === null)
    .map((role) => ({ role, domain: null }));
  let state: SurfaceDraft = { ...saved, ...Object.fromEntries(steps.map((step) => [step.role, null])) };
  let pending = changed.filter((role) => draft[role] !== null);
  while (pending.length > 0) {
    const next = pending.find((role) => !mixesClasses({ ...state, [role]: draft[role] }));
    if (next !== undefined) {
      steps.push({ role: next, domain: draft[next] });
      state = { ...state, [next]: draft[next] };
      pending = pending.filter((role) => role !== next);
      continue;
    }
    const blocking = pending.find((role) => state[role] !== null);
    if (blocking === undefined) break;
    steps.push({ role: blocking, domain: null });
    state = { ...state, [blocking]: null };
  }
  return steps;
};

export const studioDestination = (
  saved: SurfaceDraft,
  draft: SurfaceDraft,
  catalog: SurfaceCatalog,
  currentHostName: string,
): string | null =>
  servedSurfaces(saved, catalog, currentHostName).includes('studio')
  && !servedSurfaces(draft, catalog, currentHostName).includes('studio')
    ? resolvedOrigins(draft, catalog).studio
    : null;

const furgonetkaConnected = (furgonetka: FurgonetkaSettingsView): boolean =>
  Object.values(furgonetka.slots).some((slot) => slot.status === 'connected' || slot.status === 'reconnect_required');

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
  const destination = studioDestination(saved, draft, catalog, input.currentHostName);
  const consequences: SurfaceConsequence[] = [];
  if (destination !== null) consequences.push({ kind: 'studio-moves', origin: destination });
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
