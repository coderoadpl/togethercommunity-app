import { Alert, Checkbox, FormControl, FormControlLabel, FormLabel, MenuItem, Select, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { CROSS_BORDER_VAT_DISABLED, type CrossBorderVatSettings } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatPrice } from '../../../lib/format.js';

const OssThresholdCounterView = () => {
  const t = useTranslations();
  const copy = t.crossBorder;
  const { language } = useLanguage();
  const counter = useQuery(actions.ossThresholdCounter);
  if (counter.isPending) return null;
  if (counter.isError) return <Alert severity="error">{copy.counterUnavailable}</Alert>;
  const value = counter.data;
  const pln = (cents: number) => formatPrice(cents, 'PLN', language);
  return (
    <Stack useFlexGap spacing="0.35rem" data-testid="oss-threshold-counter">
      <Typography variant="h3" component="h3">{copy.counterHeading}</Typography>
      <Typography variant="body2" color="text.secondary">{copy.counterIntro}</Typography>
      <Typography variant="body2">{copy.currentYear(value.taxYear)}: {pln(value.currentYearNetPlnCents)}</Typography>
      <Typography variant="body2">{copy.previousYear(value.taxYear - 1)}: {pln(value.previousYearNetPlnCents)}</Typography>
      <Typography variant="body2">{copy.threshold}: {pln(value.thresholdPlnCents)}</Typography>
      <Alert severity={value.exceeded ? 'warning' : 'info'}>{value.exceeded ? copy.exceeded : copy.notExceeded}</Alert>
      {value.unconvertedOrders > 0 ? <Alert severity="warning">{copy.unconverted(value.unconvertedOrders)}</Alert> : null}
    </Stack>
  );
};

export const CrossBorderVatSettingsSection = ({ canEdit, stored }: { canEdit: boolean; stored: CrossBorderVatSettings | null | undefined }) => {
  const t = useTranslations();
  const copy = t.crossBorder;
  const queryClient = useQueryClient();
  const update = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
    },
  });
  const current = stored ?? CROSS_BORDER_VAT_DISABLED;
  const disabled = !canEdit || update.isPending;
  const save = (patch: Partial<CrossBorderVatSettings>) => update.mutate({ crossBorderVat: { ...current, ...patch } });
  return (
    <Stack useFlexGap spacing="0.5rem" data-testid="cross-border-vat-settings">
      <Typography variant="h3" component="h3">{copy.heading}</Typography>
      <Typography variant="body2" color="text.secondary">{copy.intro}</Typography>
      <FormControlLabel
        control={<Checkbox checked={current.enabled} disabled={disabled} onChange={(event) => save({ enabled: event.target.checked })} />}
        label={copy.enabled}
      />
      {current.enabled ? (
        <>
          <FormControlLabel
            control={<Checkbox checked={current.ossOptIn} disabled={disabled} onChange={(event) => save({ ossOptIn: event.target.checked })} />}
            label={copy.ossOptIn}
          />
          <FormControlLabel
            control={<Checkbox checked={current.vatUeRegistered} disabled={disabled} onChange={(event) => save({ vatUeRegistered: event.target.checked })} />}
            label={copy.vatUeRegistered}
          />
          <FormControl fullWidth>
            <FormLabel id="cross-border-course-supply-label">{copy.courseSupply}</FormLabel>
            <Select
              labelId="cross-border-course-supply-label"
              value={current.courseSupplyClassification}
              disabled={disabled}
              onChange={(event) => save({ courseSupplyClassification: event.target.value === 'virtual_education' ? 'virtual_education' : 'electronic_service' })}
            >
              <MenuItem value="electronic_service">{copy.courseSupplyOptions.electronic_service}</MenuItem>
              <MenuItem value="virtual_education">{copy.courseSupplyOptions.virtual_education}</MenuItem>
            </Select>
          </FormControl>
          <OssThresholdCounterView />
        </>
      ) : null}
    </Stack>
  );
};
