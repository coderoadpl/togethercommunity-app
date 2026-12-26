import { useState } from 'react';

interface Draft<Entered, Stored> {
  entered: Entered;
  baseline: Stored;
  refusal: 'invalid' | 'outdated' | null;
  difference: 'none' | 'noticed' | 'viewed';
}

interface WholeValueDraftOptions<Entered, Stored> {
  stored: Stored;
  toEntered(stored: Stored): Entered;
  matches(entered: Entered, stored: Stored): boolean;
  sameStored(left: NoInfer<Stored>, right: NoInfer<Stored>): boolean;
}

const startDraft = <Entered, Stored>(entered: Entered, baseline: Stored): Draft<Entered, Stored> =>
  ({ entered, baseline, refusal: null, difference: 'none' });

const withoutRefusal = <Entered, Stored>(draft: Draft<Entered, Stored>, ended: Draft<Entered, Stored>['refusal']): Draft<Entered, Stored> =>
  draft.refusal === ended ? { ...draft, refusal: null } : draft;

const draftAgainstStored = <Entered, Stored>(
  draft: Draft<Entered, Stored> | null,
  { stored, matches, sameStored }: WholeValueDraftOptions<Entered, Stored>,
): Draft<Entered, Stored> | null => {
  if (draft === null) return null;
  const takenBack = matches(draft.entered, draft.baseline);
  const storedMoved = !sameStored(draft.baseline, stored);
  if (matches(draft.entered, stored)) {
    const untouched = takenBack && !storedMoved && draft.refusal === null && draft.difference === 'none';
    return untouched ? draft : startDraft(draft.entered, stored);
  }
  if (takenBack) return null;
  if (storedMoved) return draft.difference === 'none' ? { ...draft, difference: 'noticed' } : draft;
  return draft.difference === 'none' ? draft : { ...withoutRefusal(draft, 'outdated'), difference: 'none' };
};

export const useWholeValueDraft = <Entered, Stored>(value: WholeValueDraftOptions<Entered, Stored>) => {
  const { stored, toEntered, matches } = value;
  const [previousDraft, setDraft] = useState<Draft<Entered, Stored> | null>(null);
  const draft = draftAgainstStored(previousDraft, value);
  if (draft !== previousDraft) setDraft(draft);
  const showingStored = draft?.difference === 'viewed';
  const changeSubmitted = (change: (submitted: Draft<Entered, Stored>) => Draft<Entered, Stored> | null) => () =>
    setDraft((current) => current !== null && current.entered === draft?.entered ? change(current) : current);
  return {
    shown: draft === null || showingStored ? toEntered(stored) : draft.entered,
    edit: draft === null || matches(draft.entered, draft.baseline) ? null : { entered: draft.entered, baseline: draft.baseline },
    invalid: draft?.refusal === 'invalid',
    refused: draft?.refusal === 'outdated',
    changedElsewhere: draft !== null && draft.difference !== 'none',
    showingStored,
    enter: (entered: Entered) => setDraft(draft === null ? startDraft(entered, stored) : { ...withoutRefusal(draft, 'invalid'), entered }),
    markInvalid: () => setDraft(draft === null ? null : { ...draft, refusal: 'invalid' }),
    showStored: (requested: boolean) =>
      setDraft(draft === null || draft.difference === 'none' ? draft : { ...draft, difference: requested ? 'viewed' : 'noticed' }),
    useStored: () => setDraft(null),
    keepEdit: () => setDraft(draft === null ? null : startDraft(draft.entered, stored)),
    submission: {
      sent: changeSubmitted((submitted) => ({ ...submitted, refusal: null })),
      stored: changeSubmitted(() => null),
      outdated: changeSubmitted((submitted) => ({ ...submitted, refusal: 'outdated' })),
    },
  };
};
