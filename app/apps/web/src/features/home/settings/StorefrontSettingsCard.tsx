import { useState } from 'react';
import { Alert, Button, FormControl, FormControlLabel, FormHelperText, FormLabel, OutlinedInput, Radio, RadioGroup } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { normalizeStorefrontExternalOrigin, storefrontModeSchema, type StorefrontMode, type StorefrontSetting } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { SectionCard } from '../../../components/layout/index.js';
import { useToastOutcome } from '../../../components/ui/Toast.js';
import { localizeStorefrontError } from '../../../i18n/errors.js';
import { useTranslations } from '../../../i18n/index.js';
import { hasFields, useEditedFields } from './use-edited-fields.js';

const BUILTIN = { mode: 'builtin', externalOrigin: null } as const;

const storefrontUpdate = ({ mode, address }: { mode: StorefrontMode; address: string }) => ({
  mode,
  address: normalizeStorefrontExternalOrigin(address.trim()) ?? address.trim(),
});

export const StorefrontSettingsCard = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const stored: StorefrontSetting = settings.data?.settings.storefront ?? BUILTIN;
  const [invalid, setInvalid] = useState(false);
  const update = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: () => queryClient.invalidateQueries(actions.tenantSettingsInvalidates()),
  });
  const { value: { mode, address }, edited, edit, clearSubmitted } = useEditedFields({
    mode: stored.mode,
    address: stored.externalOrigin ?? '',
  }, storefrontUpdate, update.isPending);
  const unavailable = !settings.isSuccess || update.isPending;
  const disabled = !canEdit || unavailable;
  useToastOutcome(update.isSuccess, t.common.saved, update.error === null ? null : localizeStorefrontError(update.error, t));

  const saveIfEdited = (storefront: typeof BUILTIN | { mode: 'external'; externalOrigin: string | null }) => {
    const differsFromStored = storefront.mode !== stored.mode || storefront.externalOrigin !== stored.externalOrigin;
    if (hasFields(edited) && differsFromStored) update.mutate({ storefront }, { onSuccess: clearSubmitted });
  };

  const save = () => {
    if (mode === 'builtin') {
      saveIfEdited(BUILTIN);
      return;
    }
    const trimmed = address.trim();
    const externalOrigin = trimmed === '' ? null : normalizeStorefrontExternalOrigin(trimmed);
    if (trimmed !== '' && externalOrigin === null) {
      setInvalid(true);
      return;
    }
    saveIfEdited({ mode: 'external', externalOrigin });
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
            if (next.success) edit({ mode: next.data });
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
              edit({ address: event.target.value });
            }}
          />
          <FormHelperText id="storefront-external-origin-hint">{t.storefrontSetting.addressHint}</FormHelperText>
        </FormControl>
      ) : null}
      {invalid ? <Alert severity="error" role="alert">{t.storefrontSetting.invalid}</Alert> : null}
    </SectionCard>
  );
};
