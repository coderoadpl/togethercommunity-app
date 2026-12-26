import { Alert, Button, Stack } from '@mui/material';

import { useTranslations } from '../../../i18n/index.js';
import type { useWholeValueDraft } from './use-whole-value-draft.js';
import type { useWholeValueSave } from './use-whole-value-save.js';

type DraftControls = Pick<ReturnType<typeof useWholeValueDraft>, 'refused' | 'changedElsewhere' | 'showingStored' | 'showStored' | 'useStored' | 'keepEdit'>;
type SaveControls = Pick<ReturnType<typeof useWholeValueSave>, 'saving' | 'locked' | 'savedUnread' | 'unreadHere' | 'refusedUnchecked' | 'readAgain' | 'forgetOutcome'>;

export const StoredValueChangedNotice = ({ draft, save, otherEditRefused = false, savedSubject, refusedSubject }: {
  draft: DraftControls;
  save: SaveControls;
  otherEditRefused?: boolean;
  savedSubject?: string;
  refusedSubject?: string;
}) => {
  const labels = useTranslations().common.changedElsewhere;
  const refusedHere = draft.refused || otherEditRefused;
  const uncheckedMessage = refusedHere ? labels.refusedUnchecked : labels.refusedUncheckedElsewhere;
  const settle = (action: () => void) => () => {
    action();
    save.forgetOutcome();
  };
  return (
    <>
      {draft.changedElsewhere && !save.refusedUnchecked ? (
        <Alert severity="warning" role="alert" data-testid="stored-value-changed">
          <Stack useFlexGap spacing="0.75rem">
            {draft.showingStored ? labels.showingStored : labels.notice}
            <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ flexWrap: 'wrap' }}>
              <Button type="button" size="small" variant="outlined" onClick={() => draft.showStored(!draft.showingStored)}>
                {draft.showingStored ? labels.backToEdit : labels.showStored}
              </Button>
              <Button type="button" size="small" variant="outlined" disabled={save.locked} onClick={settle(draft.useStored)}>{labels.useStored}</Button>
              <Button type="button" size="small" variant="outlined" disabled={save.locked} onClick={settle(draft.keepEdit)}>{labels.keepEdit}</Button>
            </Stack>
          </Stack>
        </Alert>
      ) : null}
      {(refusedHere || save.refusedUnchecked) && !save.saving ? (
        <Alert severity="error" role="alert">
          <Stack useFlexGap spacing="0.75rem" sx={{ alignItems: 'flex-start' }}>
            {refusedSubject === undefined ? null : <strong>{labels.refusedChange}: {refusedSubject}</strong>}
            <span>{save.refusedUnchecked ? uncheckedMessage : draft.refused && draft.changedElsewhere ? labels.refused : labels.refusedUnsaved}</span>
            {save.refusedUnchecked && draft.showingStored ? <Button type="button" size="small" variant="outlined" onClick={() => draft.showStored(false)}>{labels.backToEdit}</Button> : null}
            {save.refusedUnchecked ? <Button type="button" size="small" variant="outlined" onClick={save.readAgain}>{labels.readAgain}</Button> : null}
          </Stack>
        </Alert>
      ) : null}
      {save.savedUnread ? (
        <Alert severity="warning" role="alert" data-testid="stored-value-unread">
          <Stack useFlexGap spacing="0.75rem" sx={{ alignItems: 'flex-start' }}>
            {savedSubject === undefined ? null : <strong>{save.unreadHere ? labels.submittedChange : labels.savedSettings}: {savedSubject}</strong>}
            <span>{save.unreadHere ? labels.savedUnread : labels.savedUnreadElsewhere}</span>
            <Button type="button" size="small" variant="outlined" onClick={save.readAgain}>{labels.readAgain}</Button>
          </Stack>
        </Alert>
      ) : null}
    </>
  );
};
