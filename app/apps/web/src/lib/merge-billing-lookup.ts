const fields = ['companyName', 'address', 'postalCode', 'city', 'country'] as const;

export type BillingLookupField = (typeof fields)[number];
type LookupFields = Record<BillingLookupField, string>;
type BillingDraft = LookupFields & { nip: string | null };

interface PendingBillingLookup {
  nip: string | null;
  edited: ReadonlySet<BillingLookupField>;
}

export const mergeBillingLookup = <T extends BillingDraft>(current: T, pending: PendingBillingLookup, found: LookupFields): T => {
  if (current.nip !== pending.nip) return current;
  const next = { ...current };
  for (const field of fields) {
    if (!pending.edited.has(field) && found[field] !== '') next[field] = found[field];
  }
  return next;
};

export const clearLookupFill = <T extends BillingDraft>(current: T, found: LookupFields, blank: LookupFields): T => {
  const next = { ...current };
  for (const field of fields) {
    if (found[field] !== '' && current[field] === found[field]) next[field] = blank[field];
  }
  return next;
};
