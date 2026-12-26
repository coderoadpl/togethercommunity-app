import { Alert, Button, Stack } from '@mui/material';

import { useTranslations } from '../../../i18n/index.js';
import type { useWholeValueDraft } from './use-whole-value-draft.js';
import type { useWholeValueSave } from './use-whole-value-save.js';

type DraftControls = Pick<ReturnType<typeof useWholeValueDraft>, 'changedElsewhere' | 'showingStored' | 'showStored' | 'useStored' | 'keepEdit'>;
type SaveControls = Pick<ReturnType<typeof useWholeValueSave>, 'saving' | 'refused' | 'forgetOutcome'>;

export const StoredValueChangedNotice = ({ draft, save }: { draft: DraftControls; save: SaveControls }) => {
  const labels = useTranslations().common.changedElsewhere;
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
              <Button type="button" size="small" variant="outlined" disabled={save.saving} onClick={settle(draft.useStored)}>{labels.useStored}</Button>
              <Button type="button" size="small" variant="outlined" disabled={save.saving} onClick={settle(draft.keepEdit)}>{labels.keepEdit}</Button>
            </Stack>
          </Stack>
        </Alert>
      ) : null}
      {save.refused ? <Alert severity="error" role="alert">{labels.refused}</Alert> : null}
    </>
  );
};
