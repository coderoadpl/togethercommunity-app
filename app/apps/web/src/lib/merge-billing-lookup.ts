const fields = ['companyName', 'address', 'postalCode', 'city', 'country'] as const;

type LookupFields = Record<(typeof fields)[number], string>;
type BillingDraft = LookupFields & { nip: string | null };

export const mergeBillingLookup = <T extends BillingDraft>(current: T, beforeLookup: T, found: LookupFields): T => {
  if (current.nip !== beforeLookup.nip) return current;
  const next = { ...current };
  for (const field of fields) {
    if (current[field] === beforeLookup[field] && found[field] !== '') next[field] = found[field];
  }
  return next;
};
