import { MetaCapiSettingsFields, type MetaCapiDraft } from './MetaCapiSettingsFields.js';
import { useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Typography,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  OutlinedInput,
  Switch,
} from '@mui/material';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { updateTenantSettingsInputSchema } from '#core/domain/index.js';
import { parsedUrl } from '#core/domain/web-address.js';

import { actions } from '../../../api.js';
import { SectionCard, StatusView } from '../../../components/layout/index.js';
import { useToastOutcome } from '../../../components/ui/Toast.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';

type AnalyticsDraft = MetaCapiDraft & {
  privacyUrl: string;
  analyticsTagId: string;
  analyticsMetaPixelId: string;
  analyticsConsentCookieName: string;
  analyticsConsentCookieValue: string;
  analyticsLoadWithoutConsent: boolean;
};

export const AnalyticsSettingsPanel = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const secrets = useQuery({ ...actions.tenantSecrets, enabled: canEdit });
  const [token, setToken] = useState('');
  const [removeToken, setRemoveToken] = useState(false);
  const saveKey = [...actions.updateTenantSettings.mutationKey, 'analytics'];
  const saving = useIsMutating({ mutationKey: saveKey }) > 0;
  const savedToken = secrets.data?.secrets.some((secret) => secret.key === 'analyticsMetaCapiAccessToken') === true;
  const saveToken = useMutation(actions.setTenantSecret);
  const deleteToken = useMutation(actions.deleteTenantSecret);
  const [draft, setDraft] = useState<AnalyticsDraft | null>(null);
  const value = draft ?? {
    analyticsMetaCapiEnabled: settings.data?.settings.analyticsMetaCapiEnabled ?? false,
    analyticsMetaCapiTestEventCode: settings.data?.settings.analyticsMetaCapiTestEventCode ?? '',
    analyticsMetaCapiConsentHeading: settings.data?.settings.analyticsMetaCapiConsentHeading ?? '',
    analyticsMetaCapiConsentBody: settings.data?.settings.analyticsMetaCapiConsentBody ?? '',
    analyticsMetaCapiConsentAcceptLabel: settings.data?.settings.analyticsMetaCapiConsentAcceptLabel ?? '',
    analyticsMetaCapiConsentDeclineLabel: settings.data?.settings.analyticsMetaCapiConsentDeclineLabel ?? '',

    privacyUrl: settings.data?.settings.privacyUrl ?? '',
    analyticsTagId: settings.data?.settings.analyticsTagId ?? '',
    analyticsMetaPixelId: settings.data?.settings.analyticsMetaPixelId ?? '',
    analyticsConsentCookieName: settings.data?.settings.analyticsConsentCookieName ?? '',
    analyticsConsentCookieValue: settings.data?.settings.analyticsConsentCookieValue ?? '',
    analyticsLoadWithoutConsent: settings.data?.settings.analyticsLoadWithoutConsent ?? false,
  };
  const update = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
      await queryClient.invalidateQueries(actions.publicPaymentConfig);
      setDraft(null);
    },
  });
  const payload = updateTenantSettingsInputSchema.safeParse({
    privacyUrl: value.privacyUrl.trim() || null,
    analyticsMetaCapiEnabled: value.analyticsMetaCapiEnabled,
    analyticsMetaCapiTestEventCode: value.analyticsMetaCapiTestEventCode.trim() || null,
    analyticsMetaCapiConsentHeading: value.analyticsMetaCapiConsentHeading.trim() || null,
    analyticsMetaCapiConsentBody: value.analyticsMetaCapiConsentBody.trim() || null,
    analyticsMetaCapiConsentAcceptLabel: value.analyticsMetaCapiConsentAcceptLabel.trim() || null,
    analyticsMetaCapiConsentDeclineLabel: value.analyticsMetaCapiConsentDeclineLabel.trim() || null,
    analyticsTagId: value.analyticsTagId.trim() || null,
    analyticsMetaPixelId: value.analyticsMetaPixelId.trim() || null,
    analyticsConsentCookieName: value.analyticsConsentCookieName.trim() || null,
    analyticsConsentCookieValue: value.analyticsConsentCookieValue || null,
    analyticsLoadWithoutConsent: value.analyticsLoadWithoutConsent,
  });
  const privacy = parsedUrl(value.privacyUrl.trim());
  const requirementsMet = /^\d{8,20}$/.test(value.analyticsMetaPixelId.trim())
    && (privacy?.protocol === 'https:' || privacy?.protocol === 'http:')
    && !removeToken && (savedToken || token.trim() !== '');
  const save = useMutation({
    ...actions.updateTenantSettings,
    mutationKey: saveKey,
    mutationFn: async (input) => {
      saveToken.reset();
      deleteToken.reset();
      if (token.trim() !== '' && !removeToken) {
        await saveToken.mutateAsync({ key: 'analyticsMetaCapiAccessToken', value: token.trim() });
        setToken('');
        await queryClient.invalidateQueries(actions.tenantSecretsInvalidates());
      }
      const result = await update.mutateAsync(input);
      if (removeToken) {
        await deleteToken.mutateAsync({ key: 'analyticsMetaCapiAccessToken' });
        setRemoveToken(false);
        await queryClient.invalidateQueries(actions.tenantSecretsInvalidates());
      }
      return result;
    },
  });
  const unavailable = saving || !settings.isSuccess || (canEdit && !secrets.isSuccess)
    || update.isPending || saveToken.isPending || deleteToken.isPending;
  const missingRequirements = value.analyticsMetaCapiEnabled && !requirementsMet;
  const invalid = !payload.success || missingRequirements;
  const invalidField = payload.success ? undefined : payload.error.issues[0]?.path[0];
  const fieldLabels: Record<string, string> = {
    privacyUrl: t.legal.privacyLabel,
    analyticsTagId: t.analyticsSettings.tagId,
    analyticsMetaPixelId: t.analyticsSettings.metaPixelId,
    analyticsConsentCookieName: t.analyticsSettings.consentCookieName,
    analyticsConsentCookieValue: t.analyticsSettings.consentCookieValue,
    analyticsLoadWithoutConsent: t.analyticsSettings.loadWithoutConsent,
    analyticsMetaCapiEnabled: t.metaCapi.enabled,
    analyticsMetaCapiTestEventCode: t.metaCapi.testCode,
    analyticsMetaCapiConsentHeading: t.metaCapi.copyHeading,
    analyticsMetaCapiConsentBody: t.metaCapi.copyBody,
    analyticsMetaCapiConsentAcceptLabel: t.metaCapi.copyAccept,
    analyticsMetaCapiConsentDeclineLabel: t.metaCapi.copyDecline,
  };
  const invalidLabel = typeof invalidField === 'string' ? fieldLabels[invalidField] : undefined;
  const secretError = saveToken.error ?? deleteToken.error;
  useToastOutcome(update.isSuccess && (!removeToken || deleteToken.isSuccess), t.common.saved, update.error === null ? null : localizePanelError(update.error, t));

  return (
    <SectionCard
      data-testid="analytics-settings"
      title={t.analyticsSettings.heading}
      description={t.analyticsSettings.intro}
      actions={canEdit ? <Button type="submit" variant="contained" disabled={unavailable || invalid}>{t.common.save}</Button> : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canEdit || unavailable || invalid || !payload.success) return;
        if (queryClient.isMutating({ mutationKey: saveKey }) > 0) return;
        save.mutate(payload.data);
      }}
    >
      <Typography variant="body2" color="text.secondary">{t.analyticsSettings.dependentHint}</Typography>
      {canEdit && !payload.success ? <Alert severity="warning">{invalidLabel === undefined ? t.errors.validationForm : t.errors.validationField({ field: invalidLabel })}</Alert>
        : canEdit && missingRequirements ? <Alert severity="warning">{t.analyticsSettings.missingRequirements}</Alert> : null}
      {secretError !== null ? <Alert severity="error">{localizePanelError(secretError, t)}</Alert> : null}
      {update.isError && saveToken.isSuccess ? <Alert severity="warning">{t.analyticsSettings.tokenSavedSettingsFailed}</Alert> : null}
      {secrets.isError ? <StatusView state={{ kind: 'error', message: localizePanelError(secrets.error, t), retry: { label: t.common.retry, onRetry: () => void secrets.refetch() } }} /> : null}
      <FormControl fullWidth>
        <FormLabel htmlFor="analytics-privacy-url">{t.legal.privacyLabel}</FormLabel>
        <OutlinedInput id="analytics-privacy-url" error={invalidField === 'privacyUrl'} type="url" value={value.privacyUrl} disabled={!canEdit || unavailable} onChange={(event) => setDraft({ ...value, privacyUrl: event.target.value })} />
      </FormControl>
      {canEdit ? <>
        <FormControl fullWidth>
          <FormLabel htmlFor="analytics-capi-token">{t.metaCapi.token}</FormLabel>
          <OutlinedInput id="analytics-capi-token" type="password" autoComplete="new-password" value={token} disabled={unavailable || removeToken} placeholder={savedToken ? t.integrations.configured : t.integrations.notConfigured} onChange={(event) => setToken(event.target.value)} />
          <FormHelperText>{t.metaCapi.tokenHelp}</FormHelperText>
        </FormControl>
        {savedToken ? <FormControlLabel label={t.integrations.remove} control={<Checkbox checked={removeToken} disabled={unavailable} onChange={(_, checked) => { setRemoveToken(checked); setToken(''); }} />} /> : null}
      </> : null}
      <FormControl fullWidth>
        <FormLabel htmlFor="analytics-tag-id">{t.analyticsSettings.tagId}</FormLabel>
        <OutlinedInput
          id="analytics-tag-id"
          error={invalidField === 'analyticsTagId'}
          value={value.analyticsTagId}
          disabled={!canEdit || unavailable}
          inputProps={{ maxLength: 16, 'aria-describedby': 'analytics-tag-id-hint' }}
          onChange={(event) => setDraft({ ...value, analyticsTagId: event.target.value })}
        />
        <FormHelperText id="analytics-tag-id-hint">{t.analyticsSettings.tagIdHint}</FormHelperText>
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="analytics-meta-pixel-id">{t.analyticsSettings.metaPixelId}</FormLabel>
        <OutlinedInput
          id="analytics-meta-pixel-id"
          error={invalidField === 'analyticsMetaPixelId'}
          value={value.analyticsMetaPixelId}
          disabled={!canEdit || unavailable}
          inputProps={{ maxLength: 20, inputMode: 'numeric', 'aria-describedby': 'analytics-meta-pixel-id-hint' }}
          onChange={(event) => setDraft({ ...value, analyticsMetaPixelId: event.target.value })}
        />
        <FormHelperText id="analytics-meta-pixel-id-hint">{t.analyticsSettings.metaPixelIdHint}</FormHelperText>
      </FormControl>
      <MetaCapiSettingsFields value={value} disabled={!canEdit || unavailable} onChange={(capi) => setDraft({ ...value, ...capi })} />
      <FormControl fullWidth>
        <FormLabel htmlFor="analytics-consent-cookie-name">{t.analyticsSettings.consentCookieName}</FormLabel>
        <OutlinedInput
          id="analytics-consent-cookie-name"
          error={invalidField === 'analyticsConsentCookieName'}
          value={value.analyticsConsentCookieName}
          disabled={!canEdit || unavailable}
          inputProps={{ maxLength: 64, 'aria-describedby': 'analytics-consent-cookie-name-hint' }}
          onChange={(event) => setDraft({ ...value, analyticsConsentCookieName: event.target.value })}
        />
        <FormHelperText id="analytics-consent-cookie-name-hint">{t.analyticsSettings.consentCookieNameHint}</FormHelperText>
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="analytics-consent-cookie-value">{t.analyticsSettings.consentCookieValue}</FormLabel>
        <OutlinedInput
          id="analytics-consent-cookie-value"
          error={invalidField === 'analyticsConsentCookieValue'}
          value={value.analyticsConsentCookieValue}
          disabled={!canEdit || unavailable}
          inputProps={{ maxLength: 128, 'aria-describedby': 'analytics-consent-cookie-value-hint' }}
          onChange={(event) => setDraft({ ...value, analyticsConsentCookieValue: event.target.value })}
        />
        <FormHelperText id="analytics-consent-cookie-value-hint">{t.analyticsSettings.consentCookieValueHint}</FormHelperText>
      </FormControl>
      <FormControl>
        <FormControlLabel
          label={t.analyticsSettings.loadWithoutConsent}
          control={(
            <Switch
              checked={value.analyticsLoadWithoutConsent}
              disabled={!canEdit || unavailable}
              slotProps={{ input: { 'aria-describedby': 'analytics-load-without-consent-hint' } }}
              onChange={(_, checked) => setDraft({ ...value, analyticsLoadWithoutConsent: checked })}
            />
          )}
        />
        <FormHelperText id="analytics-load-without-consent-hint">{t.analyticsSettings.loadWithoutConsentHint}</FormHelperText>
      </FormControl>
      {settings.isError ? (
        <StatusView state={{ kind: 'error', message: localizePanelError(settings.error, t), retry: { label: t.common.retry, onRetry: () => void settings.refetch() } }} />
      ) : null}
    </SectionCard>
  );
};
