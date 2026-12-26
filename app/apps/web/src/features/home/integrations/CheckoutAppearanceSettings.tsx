import type { FormEvent } from 'react';
import { Alert, Button, FormControl, FormLabel, MenuItem, OutlinedInput, Select, Typography } from '@mui/material';

import { CHECKOUT_CORNERS, CHECKOUT_FONTS, checkoutAppearanceSchema, sameCheckoutAppearance, type CheckoutAppearance } from '#core/domain/index.js';

import { SectionCard, StatusView } from '../../../components/layout/index.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';
import { StoredValueChangedNotice } from '../settings/StoredValueChangedNotice.js';
import { useWholeValueDraft } from '../settings/use-whole-value-draft.js';
import { useWholeValueSave } from '../settings/use-whole-value-save.js';
import { useWholeValueSettings } from '../settings/whole-value-answers.js';

const selectFields = ['fontFamily', 'borderStyle'] as const;
const textFields = ['displayName', 'logoUrl', 'iconUrl', 'backgroundColor', 'buttonColor'] as const;

const appearanceMatches = (entered: CheckoutAppearance, appearance: CheckoutAppearance): boolean => {
  const parsed = checkoutAppearanceSchema.safeParse(entered);
  return parsed.success && sameCheckoutAppearance(parsed.data, appearance);
};

const savedFields = ['checkoutAppearance'] as const;

export const CheckoutAppearanceSettings = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const labels = t.integrations.checkoutAppearance;
  const settings = useWholeValueSettings(savedFields);
  const draft = useWholeValueDraft({
    stored: settings.data?.settings.checkoutAppearance ?? {},
    locked: settings.locked,
    answerUnread: settings.answerUnread,
    toEntered: (appearance: CheckoutAppearance) => appearance,
    matches: appearanceMatches,
    sameStored: sameCheckoutAppearance,
  });
  const save = useWholeValueSave({ submission: draft.submission, fields: savedFields });
  const unavailable = !canEdit || !settings.isSuccess || save.locked;
  const change = (key: keyof CheckoutAppearance, next: string) => draft.enter({ ...draft.shown, [key]: next });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (unavailable || draft.changedElsewhere || draft.edit === null) return;
    const parsed = checkoutAppearanceSchema.safeParse(draft.edit.entered);
    if (!parsed.success) {
      draft.markInvalid();
      return;
    }
    save.submit({ checkoutAppearance: parsed.data, startedFrom: { checkoutAppearance: draft.edit.baseline } });
  };

  return (
    <SectionCard title={labels.heading} onSubmit={submit} actions={canEdit ? (
      <Button type="submit" variant="contained" data-testid="checkout-appearance-save" disabled={unavailable || draft.changedElsewhere}>
        {save.saving ? t.billing.saving : t.billing.save}
      </Button>
    ) : undefined}>
      {settings.isPending ? <StatusView state={{ kind: 'loading', label: t.common.loading }} /> : null}
      {textFields.map((key) => (
        <FormControl fullWidth key={key}>
          <FormLabel htmlFor={`checkout-appearance-${key}`}>{labels[key]}</FormLabel>
          <OutlinedInput
            id={`checkout-appearance-${key}`}
            type={key === 'logoUrl' || key === 'iconUrl' ? 'url' : 'text'}
            value={draft.shown[key] ?? ''}
            disabled={unavailable || draft.showingStored}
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
            value={draft.shown[key] ?? (key === 'fontFamily' ? 'default' : '')}
            disabled={unavailable || draft.showingStored}
            onChange={(event) => change(key, event.target.value)}
          >
            {key === 'borderStyle' ? <MenuItem value="">—</MenuItem> : null}
            {(key === 'fontFamily' ? CHECKOUT_FONTS : CHECKOUT_CORNERS).map((option) => (
              <MenuItem key={option} value={option}>{option.replaceAll('_', ' ')}</MenuItem>
            ))}
          </Select>
        </FormControl>
      ))}
      {draft.invalid ? <Alert severity="error">{t.errors.validationForm}</Alert> : null}
      {settings.isError ? <Alert severity="error">{localizePanelError(settings.error, t)}</Alert> : null}
      <StoredValueChangedNotice draft={draft} save={save} />
      {save.error === null ? null : <Alert severity="error">{localizePanelError(save.error, t)}</Alert>}
      {save.saved && !save.locked ? <Typography data-testid="checkout-appearance-saved">{t.billing.saved}</Typography> : null}
    </SectionCard>
  );
};
