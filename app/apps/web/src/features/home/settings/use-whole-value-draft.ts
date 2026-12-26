import { useState } from 'react';

interface Draft<Entered, Stored> {
  entered: Entered;
  baseline: Stored;
}

interface WholeValueDraftOptions<Entered, Stored> {
  stored: Stored;
  toEntered(stored: Stored): Entered;
  matches(entered: Entered, stored: Stored): boolean;
  sameStored(left: NoInfer<Stored>, right: NoInfer<Stored>): boolean;
}

const draftAgainstStored = <Entered, Stored>(
  draft: Draft<Entered, Stored> | null,
  { stored, matches }: WholeValueDraftOptions<Entered, Stored>,
): Draft<Entered, Stored> | null => {
  if (draft === null) return null;
  const startedHere = matches(draft.entered, draft.baseline);
  if (matches(draft.entered, stored)) return startedHere ? draft : { ...draft, baseline: stored };
  return startedHere ? null : draft;
};

export const useWholeValueDraft = <Entered, Stored>(value: WholeValueDraftOptions<Entered, Stored>) => {
  const { stored, toEntered, matches, sameStored } = value;
  const [previousDraft, setDraft] = useState<Draft<Entered, Stored> | null>(null);
  const [storedRequested, setStoredRequested] = useState(false);
  const [refusedAsInvalid, setRefusedAsInvalid] = useState(false);
  const draft = draftAgainstStored(previousDraft, value);
  if (draft !== previousDraft) setDraft(draft);
  const changedElsewhere = draft !== null && !sameStored(draft.baseline, stored);
  const showingStored = changedElsewhere && storedRequested;
  const settle = (next: Draft<Entered, Stored> | null) => {
    setDraft(next);
    setStoredRequested(false);
    setRefusedAsInvalid(false);
  };
  return {
    shown: draft === null || showingStored ? toEntered(stored) : draft.entered,
    edit: draft !== null && !matches(draft.entered, draft.baseline) ? draft : null,
    invalid: draft !== null && refusedAsInvalid,
    changedElsewhere,
    showingStored,
    enter: (entered: Entered) => {
      setRefusedAsInvalid(false);
      setDraft({ entered, baseline: draft === null ? stored : draft.baseline });
    },
    markInvalid: () => setRefusedAsInvalid(true),
    showStored: setStoredRequested,
    useStored: () => settle(null),
    keepEdit: () => settle(draft === null ? null : { ...draft, baseline: stored }),
    clearSubmitted: () => setDraft((current) => current?.entered === draft?.entered ? null : current),
  };
};
