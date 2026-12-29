import { Alert, Button, FormControl, FormHelperText, FormLabel, OutlinedInput } from '@mui/material';

import { checkoutReturnOriginsSchema, normalizeCheckoutReturnOrigin, sameCheckoutReturnOrigins } from '#core/domain/index.js';

import { SectionCard } from '../../../components/layout/index.js';
import { useToastOutcome } from '../../../components/ui/Toast.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';
import { StoredValueChangedNotice } from './StoredValueChangedNotice.js';
import { useWholeValueDraft } from './use-whole-value-draft.js';
import { useWholeValueSave } from './use-whole-value-save.js';
import { useWholeValueSettings } from './whole-value-answers.js';

const originLines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter((line) => line !== '');

const textMatches = (text: string, origins: string[]): boolean =>
  sameCheckoutReturnOrigins(originLines(text).map((line) => normalizeCheckoutReturnOrigin(line) ?? line), origins);

const savedFields = ['checkoutReturnOrigins'] as const;

export const CheckoutReturnSettingsCard = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const settings = useWholeValueSettings(savedFields);
  const draft = useWholeValueDraft({
    stored: settings.data?.settings.checkoutReturnOrigins ?? [],
    locked: settings.locked,
    answerUnread: settings.answerUnread,
    toEntered: (origins: string[]) => origins.join('\n'),
    matches: textMatches,
    sameStored: sameCheckoutReturnOrigins,
  });
  const save = useWholeValueSave({ submission: draft.submission, fields: savedFields });
  const unavailable = !settings.isSuccess || save.locked;
  useToastOutcome(save.saved, t.common.saved, save.error === null ? null : localizePanelError(save.error, t));

  return (
    <SectionCard
      title={t.shipping.returnOriginsHeading}
      description={t.shipping.returnOriginsIntro}
      data-testid="checkout-return-settings"
      actions={canEdit ? <Button type="submit" variant="contained" disabled={unavailable || draft.changedElsewhere}>{save.saving ? t.common.saving : t.shipping.returnOriginsSave}</Button> : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canEdit || unavailable || draft.changedElsewhere || draft.edit === null) return;
        const origins = checkoutReturnOriginsSchema.safeParse(originLines(draft.edit.entered));
        if (!origins.success) {
          draft.markInvalid();
          return;
        }
        save.submit({ checkoutReturnOrigins: origins.data, startedFrom: { checkoutReturnOrigins: draft.edit.baseline } });
      }}
    >
      <FormControl fullWidth>
        <FormLabel htmlFor="checkout-return-origins">{t.shipping.returnOriginsLabel}</FormLabel>
        <OutlinedInput
          id="checkout-return-origins"
          multiline
          minRows={2}
          value={draft.shown}
          disabled={!canEdit || unavailable || draft.showingStored}
          inputProps={{ 'aria-describedby': 'checkout-return-origins-hint', spellCheck: false }}
          onChange={(event) => draft.enter(event.target.value)}
        />
        <FormHelperText id="checkout-return-origins-hint">{t.shipping.returnOriginsHint}</FormHelperText>
      </FormControl>
      <StoredValueChangedNotice draft={draft} save={save} />
      {draft.invalid ? <Alert severity="error" role="alert">{t.shipping.returnOriginsInvalid}</Alert> : null}
    </SectionCard>
  );
};
