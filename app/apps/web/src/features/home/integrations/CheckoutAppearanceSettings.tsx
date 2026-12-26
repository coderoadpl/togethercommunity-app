import { useState, type FormEvent } from 'react';
import { Alert, Button, FormControl, FormLabel, MenuItem, OutlinedInput, Select, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { CHECKOUT_CORNERS, CHECKOUT_FONTS, checkoutAppearanceSchema, sameCheckoutAppearance, type CheckoutAppearance } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { SectionCard, StatusView } from '../../../components/layout/index.js';
import { errorCodeOf, localizePanelError, useTranslations } from '../../../i18n/index.js';
import { StoredValueChangedNotice } from '../settings/StoredValueChangedNotice.js';

const selectFields = ['fontFamily', 'borderStyle'] as const;
const textFields = ['displayName', 'logoUrl', 'iconUrl', 'backgroundColor', 'buttonColor'] as const;

type AppearanceDraft = { appearance: CheckoutAppearance; baseline: CheckoutAppearance };

const appearanceMatches = (entered: CheckoutAppearance, appearance: CheckoutAppearance): boolean => {
  const parsed = checkoutAppearanceSchema.safeParse(entered);
  return parsed.success && sameCheckoutAppearance(parsed.data, appearance);
};

const draftAgainstStored = (draft: AppearanceDraft | null, stored: CheckoutAppearance): AppearanceDraft | null => {
  if (draft === null) return null;
  if (appearanceMatches(draft.appearance, stored)) return appearanceMatches(draft.appearance, draft.baseline) ? draft : { ...draft, baseline: stored };
  return appearanceMatches(draft.appearance, draft.baseline) ? null : draft;
};

export const CheckoutAppearanceSettings = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const labels = t.integrations.checkoutAppearance;
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const [previousDraft, setDraft] = useState<AppearanceDraft | null>(null);
  const [storedRequested, setStoredRequested] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const stored = settings.data?.settings.checkoutAppearance ?? {};
  const draft = draftAgainstStored(previousDraft, stored);
  if (draft !== previousDraft) setDraft(draft);
  const changedElsewhere = draft !== null && !sameCheckoutAppearance(draft.baseline, stored);
  const showingStored = changedElsewhere && storedRequested;
  const value = draft === null || showingStored ? stored : draft.appearance;
  const save = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
      setDraft(null);
    },
    onError: async (error) => {
      if (errorCodeOf(error) === 'conflict') await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
    },
  });
  const unavailable = !canEdit || !settings.isSuccess || save.isPending;
  const settle = (next: AppearanceDraft | null) => {
    setDraft(next);
    setStoredRequested(false);
    setInvalid(false);
    save.reset();
  };
  const change = (key: keyof CheckoutAppearance, next: string) => {
    setDraft({ appearance: { ...value, [key]: next }, baseline: draft === null ? stored : draft.baseline });
    setInvalid(false);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (unavailable || changedElsewhere || draft === null || appearanceMatches(draft.appearance, draft.baseline)) return;
    const parsed = checkoutAppearanceSchema.safeParse(draft.appearance);
    setInvalid(!parsed.success);
    if (parsed.success) save.mutate({ checkoutAppearance: parsed.data, startedFrom: { checkoutAppearance: draft.baseline } });
  };

  return (
    <SectionCard title={labels.heading} onSubmit={submit} actions={canEdit ? (
      <Button type="submit" variant="contained" data-testid="checkout-appearance-save" disabled={unavailable || changedElsewhere}>
        {save.isPending ? t.billing.saving : t.billing.save}
      </Button>
    ) : undefined}>
      {settings.isPending ? <StatusView state={{ kind: 'loading', label: t.common.loading }} /> : null}
      {textFields.map((key) => (
        <FormControl fullWidth key={key}>
          <FormLabel htmlFor={`checkout-appearance-${key}`}>{labels[key]}</FormLabel>
          <OutlinedInput
            id={`checkout-appearance-${key}`}
            type={key === 'logoUrl' || key === 'iconUrl' ? 'url' : 'text'}
            value={value[key] ?? ''}
            disabled={unavailable || showingStored}
            onChange={(event) => change(key, event.target.value)}
            inputProps={{
              'data-testid': `checkout-appearance-${key}`,
              ...(key === 'backgroundColor' || key === 'buttonColor' ? { pattern: '#[0-9a-fA-F]{6}' } : {}),
              ...(key === 'logoUrl' || key === 'iconUrl' ? { pattern: 'https://.*' } : {}),
            }}
          />
        </FormControl>
      ))}
      {selectFields.map((key) => (
        <FormControl fullWidth key={key}>
          <FormLabel id={`checkout-appearance-${key}-label`}>{labels[key]}</FormLabel>
          <Select
            labelId={`checkout-appearance-${key}-label`}
            value={value[key] ?? (key === 'fontFamily' ? 'default' : '')}
            disabled={unavailable || showingStored}
            onChange={(event) => change(key, event.target.value)}
          >
            {key === 'borderStyle' ? <MenuItem value="">—</MenuItem> : null}
            {(key === 'fontFamily' ? CHECKOUT_FONTS : CHECKOUT_CORNERS).map((option) => (
              <MenuItem key={option} value={option}>{option.replaceAll('_', ' ')}</MenuItem>
            ))}
          </Select>
        </FormControl>
      ))}
      {invalid ? <Alert severity="error">{t.errors.validationForm}</Alert> : null}
      {settings.isError ? <Alert severity="error">{localizePanelError(settings.error, t)}</Alert> : null}
      {changedElsewhere ? (
        <StoredValueChangedNotice
          showingStored={showingStored}
          onShowStored={setStoredRequested}
          onUseStored={() => settle(null)}
          onKeepEdit={() => settle({ ...draft, baseline: stored })}
        />
      ) : null}
      {save.isError ? (
        <Alert severity="error">
          {errorCodeOf(save.error) === 'conflict' ? t.common.changedElsewhere.refused : localizePanelError(save.error, t)}
        </Alert>
      ) : null}
      {save.isSuccess ? <Typography data-testid="checkout-appearance-saved">{t.billing.saved}</Typography> : null}
    </SectionCard>
  );
};
