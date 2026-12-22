import { Alert, Button } from '@mui/material';
import { Link } from '@tanstack/react-router';

import { useTranslations } from '../../../i18n/index.js';

export const LegalScopeNotice = () => {
  const t = useTranslations();
  return <Alert severity="info" action={<Button component={Link} to="/panel/settings" hash="legal" color="inherit">{t.directory.legalSettingsLink}</Button>}>{t.directory.legalScopeHint}</Alert>;
};
