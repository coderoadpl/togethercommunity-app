import { Alert, Button, Stack } from '@mui/material';

import { useTranslations } from '../../../i18n/index.js';

export const StoredValueChangedNotice = ({ showingStored, onShowStored, onUseStored, onKeepEdit }: {
  showingStored: boolean;
  onShowStored(show: boolean): void;
  onUseStored(): void;
  onKeepEdit(): void;
}) => {
  const labels = useTranslations().common.changedElsewhere;
  return (
    <Alert severity="warning" role="alert" data-testid="stored-value-changed">
      <Stack useFlexGap spacing="0.75rem">
        {showingStored ? labels.showingStored : labels.notice}
        <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ flexWrap: 'wrap' }}>
          <Button type="button" size="small" variant="outlined" onClick={() => onShowStored(!showingStored)}>
            {showingStored ? labels.backToEdit : labels.showStored}
          </Button>
          <Button type="button" size="small" variant="outlined" onClick={onUseStored}>{labels.useStored}</Button>
          <Button type="button" size="small" variant="outlined" onClick={onKeepEdit}>{labels.keepEdit}</Button>
        </Stack>
      </Stack>
    </Alert>
  );
};
