import { Alert, Button } from '@mui/material';
import { Link } from '@tanstack/react-router';

import { useTranslations } from '../../i18n/index.js';

export const StudioRecoveryBanner = ({ unreachableOrigin, canChangeAddress }: {
  unreachableOrigin: string;
  canChangeAddress: boolean;
}) => {
  const s = useTranslations().studioRecovery;
  return (
    <Alert
      severity="warning"
      role="region"
      aria-label={s.regionLabel}
      data-testid="studio-recovery-banner"
      sx={{
        mb: '1rem',
        flexWrap: { xs: 'wrap', sm: 'nowrap' },
        '& .MuiAlert-message': { flex: '1 1 0', minWidth: 0, overflowWrap: 'anywhere' },
        '& .MuiAlert-action': { flexBasis: { xs: '100%', sm: 'auto' }, flexShrink: 0, m: 0, pl: { xs: '2.125rem', sm: '1rem' } },
      }}
      action={canChangeAddress ? (
        <Button component={Link} to="/panel/settings" hash="surfaces" color="inherit" size="small" data-testid="studio-recovery-settings">
          {s.changeAddress}
        </Button>
      ) : undefined}
    >
      {s.explanation({ origin: unreachableOrigin })}
    </Alert>
  );
};
