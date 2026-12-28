import { Alert, Checkbox, FormControl, FormControlLabel, FormLabel, MenuItem, Select, Stack, Typography } from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { CROSS_BORDER_VAT_DISABLED, registrationImpliesDestinationChoice, warsawCalendarDate, type CrossBorderVatSettings, type CrossBorderVatSettingsInput } from '#core/domain/index.js';
import type { OssThresholdCounter } from '#core/domain/cross-border-vat.js';

import { actions } from '../../../api.js';
import type { CrossBorderMessages } from '../../../i18n/cross-border.en.js';
import { localizeError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatPrice } from '../../../lib/format.js';
import { useInvoiceSettingsSave } from './use-invoice-settings-save.js';

const todayIsoDate = (): string => warsawCalendarDate(new Date().toISOString());

const destinationTaxationNotice = (value: OssThresholdCounter, copy: CrossBorderMessages): { severity: 'info' | 'warning'; text: string } => {
  if (!value.ossRegistered && (value.exceeded || value.destinationTaxationChosen)) return { severity: 'warning', text: copy.registrationMissing };
  if (value.exceeded) return { severity: 'warning', text: copy.exceeded };
  if (registrationImpliesDestinationChoice(value, `${String(value.taxYear)}-01-01`)) return { severity: 'info', text: copy.chosenByRegistration };
  if (!value.ossRegistered && value.soldUnderOssRegistration) return { severity: 'warning', text: copy.registrationEnded };
  return { severity: 'info', text: copy.notExceeded };
};

const OssThresholdCounterView = ({ value }: { value: OssThresholdCounter }) => {
  const copy = useTranslations().crossBorder;
  const { language } = useLanguage();
  const notice = destinationTaxationNotice(value, copy);
  const pln = (cents: number) => formatPrice(cents, 'PLN', language);
  return (
    <Stack useFlexGap spacing="0.35rem" data-testid="oss-threshold-counter">
      <Typography variant="h3" component="h3">{copy.counterHeading}</Typography>
      <Typography variant="body2" color="text.secondary">{copy.counterIntro}</Typography>
      <Typography variant="body2">{copy.currentYear(value.taxYear)}: {pln(value.currentYearNetPlnCents)}</Typography>
      <Typography variant="body2">{copy.previousYear(value.taxYear - 1)}: {pln(value.previousYearNetPlnCents)}</Typography>
      <Typography variant="body2">{copy.threshold}: {pln(value.thresholdPlnCents)}</Typography>
      <Alert severity={notice.severity}>{notice.text}</Alert>
      {value.pendingOrders > 0 ? <Alert severity="warning">{copy.pending(value.pendingOrders)}</Alert> : null}
      {value.manualOrders > 0 ? <Alert severity="warning">{copy.manual(value.manualOrders)}</Alert> : null}
    </Stack>
  );
};

interface CrossBorderVatSettingsSectionProps {
  canEdit: boolean;
  stored: CrossBorderVatSettings | null | undefined;
  outdated?: boolean;
}

export const CrossBorderVatSettingsSection = ({ canEdit, stored, outdated = false }: CrossBorderVatSettingsSectionProps) => {
  const t = useTranslations();
  const copy = t.crossBorder;
  const current = stored ?? CROSS_BORDER_VAT_DISABLED;
  const counter = useQuery({ ...actions.ossThresholdCounter, enabled: current.enabled });
  const { save: update, saving } = useInvoiceSettingsSave();
  const disabled = !canEdit || saving || outdated;
  const queryClient = useQueryClient();
  const counterIsCurrent = !saving && !outdated && !counter.isError && counter.data !== undefined
    && queryClient.getQueryState(actions.ossThresholdCounter.queryKey)?.isInvalidated !== true;
  const bindingUnknown = current.enabled && current.destinationTaxationChosen && (!counterIsCurrent || counter.fetchStatus !== 'idle');
  const bindingEnds = counter.data?.destinationChoiceBindingEnds ?? null;
  const bound = current.destinationTaxationChosen && bindingEnds !== null && todayIsoDate() < bindingEnds;
  const save = (edit: CrossBorderVatSettingsInput) => update.mutate({ crossBorderVat: edit });
  return (
    <Stack useFlexGap spacing="0.5rem" data-testid="cross-border-vat-settings">
      <Typography variant="h3" component="h3">{copy.heading}</Typography>
      <Typography variant="body2" color="text.secondary">{copy.intro}</Typography>
      <FormControlLabel
        control={<Checkbox checked={current.enabled} disabled={disabled || (current.enabled && (bound || bindingUnknown))} onChange={(event) => save({ enabled: event.target.checked })} />}
        label={copy.enabled}
      />
      {current.enabled ? (
        <>
          <FormControlLabel
            control={<Checkbox checked={current.destinationTaxationChosen} disabled={disabled || bound || bindingUnknown} onChange={(event) => save({ destinationTaxationChosen: event.target.checked })} />}
            label={copy.destinationTaxationChosen}
          />
          {bound && bindingEnds !== null ? <Typography variant="body2" color="text.secondary">{copy.destinationChoiceBinding(bindingEnds)}</Typography> : null}
          <FormControlLabel
            control={<Checkbox checked={current.ossRegistered} disabled={disabled} onChange={(event) => save({ ossRegistered: event.target.checked })} />}
            label={copy.ossRegistered}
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
          {counter.isError ? <Alert severity="error">{copy.counterUnavailable}</Alert> : null}
          {counterIsCurrent && counter.data !== undefined ? <OssThresholdCounterView value={counter.data} /> : null}
        </>
      ) : null}
      {update.isError ? <Alert severity="error">{localizeError(update.error, t)}</Alert> : null}
    </Stack>
  );
};
