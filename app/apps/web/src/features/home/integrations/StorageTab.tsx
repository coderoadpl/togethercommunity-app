import { Alert, Stack, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';

import { actions } from '../../../api.js';
import { SectionCard, StatusView } from '../../../components/layout/index.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';
import { ProviderTest } from './ProviderTest.js';
import { StorageWizard } from './StorageWizard.js';
import { previewFor } from './secret-preview.js';

export const StorageTab = () => {
  const t = useTranslations();
  const secrets = useQuery(actions.tenantSecrets);
  const routing = useQuery(actions.tenantRouting);
  const source = useQuery(actions.workspaceStorageSource);
  const queries = [secrets, routing, source];

  const inherited = source.data?.source === 'organization';
  const workspaceStorageSaved =
    secrets.data?.secrets !== undefined &&
    previewFor(secrets.data.secrets, 's3.configuration') !== null;
  const storageReady = inherited ? source.data?.configured === true : workspaceStorageSaved;
  const failed = queries.find((query) => query.isError);

  return (
    <SectionCard title={t.integrations.s3Heading} description={t.integrations.s3Description}>
      {queries.some((query) => query.isPending) ? (
        <StatusView state={{ kind: 'loading', label: t.integrations.loading }} />
      ) : failed !== undefined ? (
        <StatusView state={{ kind: 'error', message: localizePanelError(failed.error, t), retry: { label: t.common.retry, onRetry: () => { for (const query of queries) void query.refetch(); } } }} />
      ) : source.data?.source === 'organization' ? (
        <Stack spacing={1} data-testid="storage-inherited-notice">
          <Alert severity="info">
            {t.integrations.storageInheritedNotice({ organization: source.data.organization?.name ?? '' })}
          </Alert>
          {source.data.subfolder === null ? null : (
            <Typography variant="body2">{t.integrations.storageInheritedFolder({ subfolder: source.data.subfolder })}</Typography>
          )}
          {source.data.configured ? null : <Alert severity="warning">{t.integrations.storageInheritedUnconfigured}</Alert>}
        </Stack>
      ) : (
        <StorageWizard
          configured={workspaceStorageSaved}
          origins={routing.data?.routing.storageCorsOrigins ?? []}
        />
      )}
      <ProviderTest
        provider="storage"
        ready={storageReady}
        hint={t.integrations.s3SaveFirst}
        showHint={!inherited && !secrets.isPending && !secrets.isError}
      />
    </SectionCard>
  );
};
