import { useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  FormControl,
  FormLabel,
  OutlinedInput,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { StripeMode } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { SectionCard, StatusView } from '../../../components/layout/index.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { CopyField } from '../../../components/ui/CopyField.js';
import { localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDateTime } from '../../../lib/format.js';
import { usePanelContext } from '../panel-context.js';
import { useInvoiceSettingsSave } from '../settings/use-invoice-settings-save.js';
import { sameTrimmedText, useSettingDraft } from '../settings/use-setting-draft.js';
import { CheckoutAppearanceSettings } from './CheckoutAppearanceSettings.js';
import { ProviderTest } from './ProviderTest.js';
import { previewFor } from './secret-preview.js';

const StripeConfiguration = ({
  slot = 'live',
  elementsEnabled,
  maskedPreview,
  webhookConfigured,
  mode,
}: {
  slot?: StripeMode;
  elementsEnabled: boolean;
  maskedPreview: string | null;
  webhookConfigured: boolean;
  mode: StripeMode | null;
}) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [restrictedKey, setRestrictedKey] = useState('');
  const [publishableKey, setPublishableKey] = useState('');
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const configure = useMutation({
    ...actions.configureStripe,
    onSuccess: async () => {
      setRestrictedKey('');
      setPublishableKey('');
      await queryClient.invalidateQueries(actions.tenantSecretsInvalidates());
      await queryClient.invalidateQueries(actions.publicPaymentConfig);
    },
  });
  const removalCallbacks = {
    onSuccess: () => setConfirmingRemove(false),
    onSettled: async () => {
      await queryClient.invalidateQueries(actions.tenantSecretsInvalidates());
      await queryClient.invalidateQueries(actions.publicPaymentConfig);
    },
  };
  const probe = useMutation(actions.probeStripePermissions);
  const removeLive = useMutation({ ...actions.deleteStripeSecrets, ...removalCallbacks });
  const removeTest = useMutation({ ...actions.removeStripeTestMode, ...removalCallbacks });
  const remove = slot === 'test' ? removeTest : removeLive;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    configure.mutate({ restrictedKey, mode: slot, ...(!elementsEnabled || publishableKey.trim() === '' ? {} : { publishableKey }) });
  };

  return (
    <Box component="form" onSubmit={submit} sx={{ display: 'grid', gap: '0.6rem' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
        <FormLabel htmlFor={`stripe-${slot}-restricted-key`}>{t.integrations.restrictedKeyLabel}</FormLabel>
        <Chip
          size="small"
          variant="outlined"
          data-testid={`stripe-${slot === 'test' ? 'test-' : ''}key-status`}
          label={maskedPreview === null
            ? t.integrations.notConfigured
            : `${t.integrations.configured} · ${maskedPreview}`}
        />
        {mode === null ? null : (
          <Chip
            size="small"
            color={mode === 'live' ? 'success' : 'info'}
            data-testid={`stripe-${slot === 'test' ? 'test-' : ''}mode-badge`}
            label={mode === 'live' ? t.integrations.stripeLiveMode : t.integrations.stripeTestMode}
          />
        )}
      </Box>
      <OutlinedInput
        id={`stripe-${slot}-restricted-key`}
        type="password"
        value={restrictedKey}
        placeholder={t.integrations.valuePlaceholder}
        onChange={(event) => setRestrictedKey(event.target.value)}
        inputProps={{ 'data-testid': `stripe-${slot === 'test' ? 'test-' : ''}restricted-key` }}
        autoComplete="off"
      />
      <Typography variant="caption" component="p">
        {t.integrations.stripeRestrictedPermissions}
      </Typography>
      {elementsEnabled ? <>
        <FormLabel htmlFor={`stripe-${slot}-publishable-key`}>{t.integrations.publishableKeyLabel}</FormLabel>
        <OutlinedInput
          id={`stripe-${slot}-publishable-key`}
          type="password"
          value={publishableKey}
          placeholder={t.integrations.publishableKeyPlaceholder}
          onChange={(event) => setPublishableKey(event.target.value)}
          inputProps={{ 'data-testid': `stripe-${slot === 'test' ? 'test-' : ''}publishable-key` }}
          autoComplete="off"
        />
        <Typography variant="caption" component="p">{t.integrations.stripePairProbeNote}</Typography>
      </> : null}
      <Box>
        <Button
          type="submit"
          variant="contained"
          data-testid={`stripe-${slot === 'test' ? 'test-' : ''}configure`}
          disabled={configure.isPending || restrictedKey.trim() === ''}
        >
          {configure.isPending ? t.integrations.stripeConfiguring : t.integrations.stripeConfigure}
        </Button>
        {maskedPreview === null && !webhookConfigured ? null : (
          <Button
            type="button"
            color="error"
            data-testid={`stripe-${slot === 'test' ? 'test-' : ''}remove`}
            disabled={remove.isPending}
            onClick={() => setConfirmingRemove(true)}
          >
            {remove.isPending ? t.integrations.removing : t.integrations.remove}
          </Button>
        )}
      </Box>
      <Button
        type="button"
        variant="outlined"
        data-testid={`stripe-${slot}-probe-permissions`}
        disabled={maskedPreview === null || mode !== slot || probe.isPending}
        onClick={() => probe.mutate({ mode: slot })}
      >
        {t.integrations.stripeProbePermissions}
      </Button>
      <Typography variant="caption" component="p">{t.integrations.stripeProbeNote}</Typography>
      {probe.isError ? <Alert severity="error">{localizePanelError(probe.error, t)}</Alert> : null}
      {probe.data?.checks.map((check) => (
        <Box key={check.resource} sx={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography>{t.integrations.stripeProbeResources[check.resource]} · {check.permission === 'read' ? t.integrations.stripeProbeRead : t.integrations.stripeProbeWrite}</Typography>
          <Chip size="small" color={check.status === 'ok' ? 'success' : check.status === 'missing' ? 'warning' : 'error'}
            label={t.integrations.stripeProbeStatuses[check.status]} />
          {check.reason === undefined ? null : <Typography variant="caption">{t.integrations.stripeProbeReasons[check.reason]}</Typography>}
          {check.detail === undefined ? null : <Typography variant="caption">{check.detail}</Typography>}
        </Box>
      ))}
      {configure.isSuccess ? (
        <Typography variant="caption" component="p" data-testid={`stripe-${slot === 'test' ? 'test-' : ''}configured`}>
          {t.integrations.stripeConfigured}
        </Typography>
      ) : null}
      {configure.isError ? <Alert severity="error">{localizePanelError(configure.error, t)}</Alert> : null}
      {remove.isError ? <Alert severity="error">{localizePanelError(remove.error, t)}</Alert> : null}
      <ConfirmDialog
        open={confirmingRemove}
        title={t.integrations.stripeDisconnectConfirmTitle}
        body={(
          <>
            <Typography>{t.integrations.stripeDisconnectConfirmBody}</Typography>
            {remove.isError ? <Alert severity="error">{localizePanelError(remove.error, t)}</Alert> : null}
          </>
        )}
        confirmLabel={remove.isPending ? t.integrations.removing : t.integrations.remove}
        cancelLabel={t.common.cancel}
        pending={remove.isPending}
        onClose={() => setConfirmingRemove(false)}
        onConfirm={() => remove.mutate(undefined)}
        confirmTestId={`stripe-${slot === 'test' ? 'test-' : ''}remove-confirm`}
      />
    </Box>
  );
};

const BillingPortalField = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const settings = useQuery(actions.tenantSettings);
  const url = useSettingDraft(settings.data?.settings.billingPortalUrl ?? '', sameTrimmedText);
  const { save: updateSettings, saving } = useInvoiceSettingsSave();
  const cannotSave = !canEdit || saving || !settings.isSuccess || !url.edited;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (cannotSave) return;
    updateSettings.mutate({ billingPortalUrl: url.value.trim() || null }, { onSuccess: url.discard });
  };

  return (
    <SectionCard
      title={t.billing.heading}
      description={t.billing.intro}
      onSubmit={submit}
      actions={canEdit ? (
        <Button
          type="submit"
          variant="contained"
          data-testid="billing-portal-save"
          disabled={cannotSave}
        >
          {updateSettings.isPending ? t.billing.saving : t.billing.save}
        </Button>
      ) : undefined}
    >
      <FormControl fullWidth>
        <FormLabel htmlFor="billing-portal-url">{t.billing.urlLabel}</FormLabel>
        {settings.isPending ? (
          <StatusView
            state={{ kind: 'loading', label: t.common.loading }}
            data-testid="billing-portal-url-loading"
          />
        ) : (
          <OutlinedInput
            id="billing-portal-url"
            type="url"
            value={url.value}
            disabled={!canEdit || !settings.isSuccess || saving}
            onChange={(event) => url.edit(event.target.value)}
            placeholder={t.billing.placeholder}
            inputProps={{ 'data-testid': 'billing-portal-url' }}
          />
        )}
      </FormControl>
      {settings.isError ? (
        <StatusView state={{ kind: 'error', message: localizePanelError(settings.error, t), retry: { label: t.common.retry, onRetry: () => void settings.refetch() } }} />
      ) : null}
      {updateSettings.isSuccess ? (
        <Typography variant="caption" component="p" data-testid="billing-portal-saved">
          {t.billing.saved}
        </Typography>
      ) : null}
      {updateSettings.isError ? <Alert severity="error">{localizePanelError(updateSettings.error, t)}</Alert> : null}
    </SectionCard>
  );
};

export const StripeTab = () => {
  const t = useTranslations();
  const { language } = useLanguage();
  const { tenant } = usePanelContext();
  const secrets = useQuery(actions.tenantSecrets);

  const storedSecrets = secrets.isSuccess ? secrets.data.secrets : undefined;
  const stripeMode = secrets.isSuccess ? secrets.data.stripeMode : null;
  const stripeReady =
    storedSecrets !== undefined &&
    previewFor(storedSecrets, 'stripe.restrictedKey') !== null &&
    previewFor(storedSecrets, 'stripe.webhookSecret') !== null;

  return (
    <>
      <SectionCard title={t.integrations.stripeHeading} description={t.integrations.stripeDescription}>
        {secrets.isPending ? (
          <StatusView state={{ kind: 'loading', label: t.integrations.loading }} />
        ) : secrets.isError ? (
          <StatusView state={{ kind: 'error', message: localizePanelError(secrets.error, t), retry: { label: t.common.retry, onRetry: () => void secrets.refetch() } }} />
        ) : (
          <>
            <StripeConfiguration
              elementsEnabled={secrets.data.stripeElementsEnabled === true}
              maskedPreview={previewFor(secrets.data.secrets, 'stripe.restrictedKey')}
              webhookConfigured={previewFor(secrets.data.secrets, 'stripe.webhookSecret') !== null}
              mode={stripeMode}
            />
            {stripeMode === 'test' ? (
              <Alert severity="warning" data-testid="stripe-live-slot-test-key">
                {t.integrations.stripeLiveSlotTestKey}
              </Alert>
            ) : null}
          </>
        )}

        <CopyField
          label={t.integrations.webhookUrlLabel}
          hint={stripeReady ? t.integrations.webhookActiveHint : t.integrations.webhookUrlHint}
          value={secrets.data?.stripeWebhookUrl ?? ''}
          testId="stripe-webhook-url"
        />

        <ProviderTest
          key={JSON.stringify([stripeMode, storedSecrets
            ?.filter((secret) => secret.key === 'stripe.restrictedKey' || secret.key === 'stripe.webhookSecret')
            .map((secret) => [secret.key, secret.updatedAt])])}
          provider="payment"
          ready={stripeReady}
          hint={t.integrations.saveKeysFirst}
          showHint={!secrets.isPending && !secrets.isError}
        />
      </SectionCard>

      <SectionCard title={t.integrations.stripeTestMode} description={t.integrations.stripeTestDescription}>
        {secrets.isSuccess ? <>
          <StripeConfiguration slot="test"
            elementsEnabled={secrets.data.stripeElementsEnabled === true}
            maskedPreview={previewFor(secrets.data.secrets, 'stripe.testRestrictedKey')}
            webhookConfigured={previewFor(secrets.data.secrets, 'stripe.testWebhookSecret') !== null}
            mode={previewFor(secrets.data.secrets, 'stripe.testRestrictedKey') === null ? null : 'test'}
          />
          <Typography>{previewFor(secrets.data.secrets, 'stripe.testWebhookSecret') !== null
            ? t.integrations.stripeTestEndpointRegistered : t.integrations.notConfigured}</Typography>
          <Typography>{t.integrations.stripeTestLastEvent({
            value: secrets.data.stripeTestLastEventAt === null
              ? t.integrations.stripeTestNoEvents
              : formatDateTime(secrets.data.stripeTestLastEventAt, language),
          })}</Typography>
          <CopyField label={t.integrations.webhookUrlLabel} value={`${secrets.data.stripeWebhookUrl}?mode=test`} testId="stripe-test-webhook-url" />
        </> : null}
      </SectionCard>

      <CheckoutAppearanceSettings canEdit={tenant.staffRole === 'owner'} />
      <BillingPortalField canEdit={tenant.staffRole === 'owner'} />
    </>
  );
};
