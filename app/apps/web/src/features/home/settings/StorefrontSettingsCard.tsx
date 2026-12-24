import { useState } from 'react';
import { Alert, Button, FormControl, FormControlLabel, FormHelperText, FormLabel, OutlinedInput, Radio, RadioGroup } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { normalizeStorefrontExternalOrigin, storefrontModeSchema, type StorefrontMode } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { SectionCard } from '../../../components/layout/index.js';
import { useToastOutcome } from '../../../components/ui/Toast.js';
import { localizeStorefrontError } from '../../../i18n/errors.js';
import { useTranslations } from '../../../i18n/index.js';

export const StorefrontSettingsCard = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const stored = settings.data?.settings.storefront;
  const [modeDraft, setModeDraft] = useState<StorefrontMode | null>(null);
  const [addressDraft, setAddressDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const mode = modeDraft ?? stored?.mode ?? 'builtin';
  const address = addressDraft ?? stored?.externalOrigin ?? '';
  const update = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
      setModeDraft(null);
      setAddressDraft(null);
    },
  });
  const unavailable = !settings.isSuccess || update.isPending;
  const disabled = !canEdit || unavailable;
  useToastOutcome(update.isSuccess, t.common.saved, update.error === null ? null : localizeStorefrontError(update.error, t));

  const save = () => {
    if (mode === 'builtin') {
      update.mutate({ storefront: { mode: 'builtin', externalOrigin: null } });
      return;
    }
    const trimmed = address.trim();
    const externalOrigin = trimmed === '' ? null : normalizeStorefrontExternalOrigin(trimmed);
    if (trimmed !== '' && externalOrigin === null) {
      setInvalid(true);
      return;
    }
    update.mutate({ storefront: { mode: 'external', externalOrigin } });
  };

  return (
    <SectionCard
      title={t.storefrontSetting.heading}
      description={t.storefrontSetting.intro}
      data-testid="storefront-settings"
      actions={canEdit ? <Button type="submit" variant="contained" disabled={unavailable}>{t.storefrontSetting.save}</Button> : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <FormControl disabled={disabled}>
        <FormLabel id="storefront-mode-label">{t.storefrontSetting.heading}</FormLabel>
        <RadioGroup
          aria-labelledby="storefront-mode-label"
          value={mode}
          onChange={(event) => {
            const next = storefrontModeSchema.safeParse(event.target.value);
            if (next.success) setModeDraft(next.data);
            setInvalid(false);
          }}
        >
          <FormControlLabel value="builtin" control={<Radio />} label={t.storefrontSetting.builtin} />
          <FormControlLabel value="external" control={<Radio />} label={t.storefrontSetting.external} />
        </RadioGroup>
      </FormControl>
      {mode === 'external' ? (
        <FormControl fullWidth>
          <FormLabel htmlFor="storefront-external-origin">{t.storefrontSetting.addressLabel}</FormLabel>
          <OutlinedInput
            id="storefront-external-origin"
            value={address}
            disabled={disabled}
            placeholder="https://shop.example.com"
            inputProps={{ 'aria-describedby': 'storefront-external-origin-hint', spellCheck: false, inputMode: 'url' }}
            onChange={(event) => {
              setInvalid(false);
              setAddressDraft(event.target.value);
            }}
          />
          <FormHelperText id="storefront-external-origin-hint">{t.storefrontSetting.addressHint}</FormHelperText>
        </FormControl>
      ) : null}
      {invalid ? <Alert severity="error" role="alert">{t.storefrontSetting.invalid}</Alert> : null}
    </SectionCard>
  );
};
