import type { FunctionComponent } from 'react';
import { Paper, Stack } from '@mui/material';

import { useTranslations } from '../../i18n/index.js';
import { OnboardingChecklist } from './OnboardingChecklist.js';
import { TenantSetupChecklist } from './TenantSetupChecklist.js';

export const StudioChecklistPanel = ({ scope }: { scope: string }) => {
  const t = useTranslations();
  return (
    <Stack key={scope} spacing="1.5rem" role="region" aria-label={t.studioSetup.panelTitle} data-testid="studio-checklist-panel">
      <Paper elevation={1} sx={{ p: '1.25rem' }}><TenantSetupChecklist /></Paper>
      <Paper elevation={1} sx={{ p: '1.25rem', '&:empty': { display: 'none' } }}><OnboardingChecklist /></Paper>
    </Stack>
  );
};

export const StudioChecklistDock: FunctionComponent<{ scope: string }> = () => null;
