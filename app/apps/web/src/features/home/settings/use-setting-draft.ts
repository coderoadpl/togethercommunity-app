import { useState } from 'react';

interface Draft<Value> {
  value: Value;
  baseline: Value;
}

type Same<Value> = (left: Value, right: Value) => boolean;

const draftAgainstStored = <Value>(draft: Draft<Value> | null, stored: Value, same: Same<Value>): Draft<Value> | null => {
  if (draft === null) return null;
  if (same(draft.value, stored)) return same(draft.baseline, stored) ? draft : { value: draft.value, baseline: stored };
  const takenBack = same(draft.value, draft.baseline);
  return takenBack ? null : draft;
};

export const useSettingDraft = <Value>(stored: Value, same: Same<Value>) => {
  const [previousDraft, setDraft] = useState<Draft<Value> | null>(null);
  const draft = draftAgainstStored(previousDraft, stored, same);
  if (draft !== previousDraft) setDraft(draft);
  return {
    value: draft === null ? stored : draft.value,
    edited: draft !== null && !same(draft.value, draft.baseline),
    edit: (value: Value) => setDraft({ value, baseline: draft === null ? stored : draft.baseline }),
    discard: () => setDraft(null),
  };
};

export const sameTrimmedText = (left: string, right: string): boolean => left.trim() === right.trim();
