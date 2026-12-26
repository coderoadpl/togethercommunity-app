import { useState } from 'react';
import { Alert, Button, FormControl, FormHelperText, FormLabel, OutlinedInput } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { checkoutReturnOriginsSchema, normalizeCheckoutReturnOrigin, sameCheckoutReturnOrigins } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { SectionCard } from '../../../components/layout/index.js';
import { useToastOutcome } from '../../../components/ui/Toast.js';
import { errorCodeOf, localizePanelError, useTranslations } from '../../../i18n/index.js';
import { StoredValueChangedNotice } from './StoredValueChangedNotice.js';

const originLines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter((line) => line !== '');

const textMatches = (text: string, origins: string[]): boolean =>
  originLines(text).map((line) => normalizeCheckoutReturnOrigin(line) ?? line).join('\n') === origins.join('\n');

type OriginsDraft = { text: string; baseline: string[] };

const draftAgainstStored = (draft: OriginsDraft | null, stored: string[]): OriginsDraft | null => {
  if (draft === null) return null;
  if (textMatches(draft.text, stored)) return textMatches(draft.text, draft.baseline) ? draft : { ...draft, baseline: stored };
  return textMatches(draft.text, draft.baseline) ? null : draft;
};

export const CheckoutReturnSettingsCard = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const [previousDraft, setDraft] = useState<OriginsDraft | null>(null);
  const [storedRequested, setStoredRequested] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const stored = settings.data?.settings.checkoutReturnOrigins ?? [];
  const draft = draftAgainstStored(previousDraft, stored);
  if (draft !== previousDraft) setDraft(draft);
  const changedElsewhere = draft !== null && !sameCheckoutReturnOrigins(draft.baseline, stored);
  const showingStored = changedElsewhere && storedRequested;
  const value = draft === null || showingStored ? stored.join('\n') : draft.text;
  const settle = (next: OriginsDraft | null) => {
    setDraft(next);
    setStoredRequested(false);
    setInvalid(false);
  };
  const update = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
      setDraft(null);
    },
    onError: async (error) => {
      if (errorCodeOf(error) === 'conflict') await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
    },
  });
  const unavailable = !settings.isSuccess || update.isPending;
  useToastOutcome(update.isSuccess, t.common.saved, update.error === null ? null
    : errorCodeOf(update.error) === 'conflict' ? t.common.changedElsewhere.refused : localizePanelError(update.error, t));

  return (
    <SectionCard
      title={t.shipping.returnOriginsHeading}
      description={t.shipping.returnOriginsIntro}
      data-testid="checkout-return-settings"
      actions={canEdit ? <Button type="submit" variant="contained" disabled={unavailable || changedElsewhere}>{t.shipping.returnOriginsSave}</Button> : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canEdit || unavailable || changedElsewhere || draft === null || textMatches(draft.text, draft.baseline)) return;
        const origins = checkoutReturnOriginsSchema.safeParse(originLines(draft.text));
        if (!origins.success) {
          setInvalid(true);
          return;
        }
        update.mutate({ checkoutReturnOrigins: origins.data, startedFrom: { checkoutReturnOrigins: draft.baseline } });
      }}
    >
      <FormControl fullWidth>
        <FormLabel htmlFor="checkout-return-origins">{t.shipping.returnOriginsLabel}</FormLabel>
        <OutlinedInput
          id="checkout-return-origins"
          multiline
          minRows={2}
          value={value}
          disabled={!canEdit || unavailable || showingStored}
          inputProps={{ 'aria-describedby': 'checkout-return-origins-hint', spellCheck: false }}
          onChange={(event) => {
            setInvalid(false);
            setDraft({ text: event.target.value, baseline: draft === null ? stored : draft.baseline });
          }}
        />
        <FormHelperText id="checkout-return-origins-hint">{t.shipping.returnOriginsHint}</FormHelperText>
      </FormControl>
      {changedElsewhere ? (
        <StoredValueChangedNotice
          showingStored={showingStored}
          onShowStored={setStoredRequested}
          onUseStored={() => settle(null)}
          onKeepEdit={() => settle({ ...draft, baseline: stored })}
        />
      ) : null}
      {invalid ? <Alert severity="error" role="alert">{t.shipping.returnOriginsInvalid}</Alert> : null}
    </SectionCard>
  );
};
