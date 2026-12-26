import { useState } from 'react';

interface Draft<Value> {
  value: Value;
  storedWhenEdited: Value;
}

export const useSettingDraft = <Value>(stored: Value, same: (left: Value, right: Value) => boolean) => {
  const [draft, setDraft] = useState<Draft<Value> | null>(null);
  const changedByPerson = draft !== null && !same(draft.value, draft.storedWhenEdited);
  const storedIsNewer = draft !== null && !same(draft.storedWhenEdited, stored);
  return {
    value: draft === null || (!changedByPerson && storedIsNewer) ? stored : draft.value,
    edited: changedByPerson && !same(draft.value, stored),
    edit: (value: Value) => setDraft({ value, storedWhenEdited: stored }),
    discard: () => setDraft(null),
  };
};

export const sameTrimmedText = (left: string, right: string): boolean => left.trim() === right.trim();
