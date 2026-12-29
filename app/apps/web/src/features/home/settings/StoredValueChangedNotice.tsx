import { Alert, Button, Stack } from '@mui/material';

import { useTranslations } from '../../../i18n/index.js';
import type { useWholeValueDraft } from './use-whole-value-draft.js';
import type { useWholeValueSave } from './use-whole-value-save.js';

type DraftControls = Pick<ReturnType<typeof useWholeValueDraft>, 'edit' | 'refused' | 'changedElsewhere' | 'showingStored' | 'showStored' | 'useStored' | 'keepEdit'>;
type SaveControls = Pick<ReturnType<typeof useWholeValueSave>, 'locked' | 'savedUnread' | 'refusedUnchecked' | 'readAgain' | 'forgetOutcome'>;

export const StoredValueChangedNotice = ({ draft, save, otherDraft, refusedSubject }: {
  draft: DraftControls;
  save: SaveControls;
  otherDraft?: Pick<DraftControls, 'edit' | 'refused'>;
  refusedSubject?: string;
}) => {
  const labels = useTranslations().common.changedElsewhere;
  const drafts = otherDraft === undefined ? [draft] : [draft, otherDraft];
  const settle = (action: () => void) => () => {
    action();
    save.forgetOutcome();
  };
  return (
    <>
      {draft.changedElsewhere ? (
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
      {drafts.some(({ refused }) => refused) && !save.locked ? (
        <Alert severity="error" role="alert">
          <Stack useFlexGap spacing="0.75rem" sx={{ alignItems: 'flex-start' }}>
            {refusedSubject === undefined ? null : <strong>{labels.refusedChange}: {refusedSubject}</strong>}
            <span>{draft.refused && draft.changedElsewhere ? labels.refused : labels.refusedUnsaved}</span>
          </Stack>
        </Alert>
      ) : null}
      {save.savedUnread || save.refusedUnchecked ? (
        <Alert severity="warning" role="alert" data-testid="stored-value-unread">
          <Stack useFlexGap spacing="0.75rem" sx={{ alignItems: 'flex-start' }}>
            <span>{save.savedUnread ? labels.savedUnread : labels.refusedUnchecked}</span>
            {drafts.some(({ edit }) => edit !== null) ? <span>{labels.editKept}</span> : null}
            <Button type="button" size="small" variant="outlined" onClick={save.readAgain}>{labels.readAgain}</Button>
          </Stack>
        </Alert>
      ) : null}
    </>
  );
};
