import { Button, Typography } from '@mui/material';

import { FocusCard } from '../../components/layout/FocusCard.js';
import { hostServesPath, useHostSurfaces } from '../../host-surfaces.js';
import { useTranslations } from '../../i18n/index.js';
import { CardTitle } from '../../theme.js';

const START_PATHS = ['/', '/panel'];

export const RouteNotFound = () => {
  const t = useTranslations();
  const surfaces = useHostSurfaces();
  const start = START_PATHS.find((path) => hostServesPath(surfaces, path));
  return (
    <FocusCard eyebrow={t.errors.pageNotFoundEyebrow} data-testid="route-not-found">
      <CardTitle variant="h1">{t.errors.headingNotFound}</CardTitle>
      <Typography variant="body1" sx={{ mt: '1rem' }}>
        {t.errors.messageNotFound}
      </Typography>
      {start === undefined ? null : (
        <Button component="a" href={start} variant="contained" fullWidth sx={{ mt: '1.5rem' }} data-testid="route-not-found-start">
          {t.errors.backToStart}
        </Button>
      )}
    </FocusCard>
  );
};
