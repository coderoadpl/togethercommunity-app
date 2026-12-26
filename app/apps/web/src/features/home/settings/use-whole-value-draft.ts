import { useState } from 'react';

interface Draft<Entered, Stored> {
  entered: Entered;
  baseline: Stored;
  invalid: boolean;
  refused: boolean;
  viewed: boolean;
}

interface WholeValueDraftOptions<Entered, Stored> {
  stored: Stored;
  locked: boolean;
  answerUnread: boolean;
  toEntered(stored: Stored): Entered;
  matches(entered: Entered, stored: Stored): boolean;
  sameStored(left: NoInfer<Stored>, right: NoInfer<Stored>): boolean;
}

const startDraft = <Entered, Stored>(entered: Entered, baseline: Stored): Draft<Entered, Stored> =>
  ({ entered, baseline, invalid: false, refused: false, viewed: false });

const draftAgainstStored = <Entered, Stored>(
  draft: Draft<Entered, Stored> | null,
  { stored, matches, sameStored }: WholeValueDraftOptions<Entered, Stored>,
): Draft<Entered, Stored> | null => {
  if (draft === null) return null;
  const takenBack = matches(draft.entered, draft.baseline);
  const storedMoved = !sameStored(draft.baseline, stored);
  if (matches(draft.entered, stored)) {
    const untouched = takenBack && !storedMoved && !draft.invalid && !draft.refused && !draft.viewed;
    return untouched ? draft : startDraft(draft.entered, stored);
  }
  if (takenBack) return null;
  return draft.viewed && !storedMoved ? { ...draft, viewed: false } : draft;
};

export const useWholeValueDraft = <Entered, Stored>(value: WholeValueDraftOptions<Entered, Stored>) => {
  const { stored, answerUnread, toEntered, matches, sameStored } = value;
  const [previousDraft, setDraft] = useState<Draft<Entered, Stored> | null>(null);
  const draft = value.locked ? previousDraft : draftAgainstStored(previousDraft, value);
  if (draft !== previousDraft) setDraft(draft);
  const edited = draft !== null && !matches(draft.entered, draft.baseline);
  const changedElsewhere = !answerUnread && draft !== null && !sameStored(draft.baseline, stored) && !matches(draft.entered, stored);
  const showingStored = changedElsewhere && draft.viewed;
  const changeSubmitted = (change: (submitted: Draft<Entered, Stored>) => Draft<Entered, Stored> | null) => () =>
    setDraft((current) => edited && current !== null && current.entered === draft.entered ? change(current) : current);
  return {
    shown: draft === null || showingStored ? toEntered(stored) : draft.entered,
    edit: edited ? { entered: draft.entered, baseline: draft.baseline } : null,
    invalid: draft?.invalid ?? false,
    refused: draft?.refused ?? false,
    changedElsewhere,
    showingStored,
    enter: (entered: Entered) => {
      setDraft(draft === null ? startDraft(entered, stored) : { ...draft, invalid: false, entered });
    },
    markInvalid: () => setDraft(draft === null ? null : { ...draft, invalid: true }),
    showStored: (requested: boolean) => setDraft(draft !== null && changedElsewhere ? { ...draft, viewed: requested } : draft),
    useStored: () => setDraft(null),
    keepEdit: () => setDraft(draft === null ? null : startDraft(draft.entered, stored)),
    submission: {
      sent: changeSubmitted((submitted) => ({ ...submitted, invalid: false, refused: false })),
      stored: changeSubmitted(() => null),
      outdated: changeSubmitted((submitted) => ({ ...submitted, refused: true, viewed: false })),
    },
  };
};
