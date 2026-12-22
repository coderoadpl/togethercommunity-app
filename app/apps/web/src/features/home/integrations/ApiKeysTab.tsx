import { Link } from '@mui/material';
import { usePanelContext } from '../panel-context.js';
import { SectionCard } from '../../../components/layout/index.js';
import { useTranslations } from '../../../i18n/index.js';
import { ImportApiKeys } from './ImportApiKeys.js';

export const ApiKeysTab = () => {
  const t = useTranslations();
  const { tenant } = usePanelContext();

  return (
    <SectionCard
      title={t.integrations.importKeysHeading}
      description={t.integrations.importKeysDescription}
    >
      {tenant.staffRole === 'owner' ? <Link href="/panel/proposals">{t.integrations.proposalsLink}</Link> : null}
      <ImportApiKeys />
    </SectionCard>
  );
};
