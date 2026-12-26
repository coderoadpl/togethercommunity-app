import { useState } from 'react';
import {
  Alert,
  Autocomplete,
  Button,
  FormControl,
  FormHelperText,
  FormLabel,
  MenuItem,
  OutlinedInput,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { FurgonetkaService } from '#core/domain/furgonetka.js';
import { furgonetkaPointTypeSchema, priceMajorSchema, sameShippingRates, SHIPPING_RATES_MAX, SHIPPING_EU_COUNTRIES, SUPPORTED_SHIPPING_COUNTRIES, shippingCarrierSchema, shippingRatesSchema, type StoredShippingRate } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { ResponsiveTable, SectionCard, StatusView } from '../../../components/layout/index.js';
import { useToastOutcome } from '../../../components/ui/Toast.js';
import { errorCodeOf, localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { StoredValueChangedNotice } from './StoredValueChangedNotice.js';

type RateDraft = {
  id: string;
  label: string;
  price: string;
  freeFrom: string;
  vatRatePercent: '5' | '8' | '23';
  carrier: StoredShippingRate['carrier'];
  pickupPoint: StoredShippingRate['pickupPoint'];
  furgonetka?: StoredShippingRate['furgonetka'];
  estimateMin: string;
  estimateMax: string;
  active: boolean;
  unlockedByCouponIds: string[];
  shipsTo?: StoredShippingRate['shipsTo'];
};

type RatesDraft = { rates: RateDraft[]; baseline: StoredShippingRate[] };

const toDraft = (rate: StoredShippingRate): RateDraft => ({
  id: rate.id,
  label: rate.label,
  price: (rate.amountCents / 100).toFixed(2),
  freeFrom: rate.freeFromCents === undefined ? '' : (rate.freeFromCents / 100).toFixed(2),
  vatRatePercent: rate.vatRatePercent === 5 ? '5' : rate.vatRatePercent === 8 ? '8' : '23',
  carrier: rate.carrier,
  pickupPoint: rate.pickupPoint,
  furgonetka: rate.furgonetka,
  estimateMin: rate.deliveryEstimateDays === undefined ? '' : String(rate.deliveryEstimateDays.min),
  estimateMax: rate.deliveryEstimateDays === undefined ? '' : String(rate.deliveryEstimateDays.max),
  active: rate.active,
  unlockedByCouponIds: rate.unlockedByCouponIds ?? [],
  shipsTo: rate.shipsTo,
});

const emptyRate = (index: number): RateDraft => ({
  id: `rate-${index + 1}`, label: '', price: '0.00', freeFrom: '', vatRatePercent: '23', carrier: 'inpost', pickupPoint: 'inpost_locker',
  estimateMin: '', estimateMax: '', active: true, unlockedByCouponIds: [],
});

const parseRates = (rates: RateDraft[]) => shippingRatesSchema.safeParse(rates.map((rate) => {
  const price = priceMajorSchema.safeParse(rate.price);
  const freeFrom = priceMajorSchema.safeParse(rate.freeFrom);
  return {
    id: rate.id.trim(),
    label: rate.label,
    amountCents: price.success ? price.data : -1,
    ...(rate.freeFrom.trim() === '' ? {} : { freeFromCents: freeFrom.success ? freeFrom.data : -1 }),
    vatRatePercent: Number(rate.vatRatePercent),
    carrier: rate.carrier,
    pickupPoint: rate.pickupPoint,
    active: rate.active,
    ...(rate.unlockedByCouponIds.length === 0 ? {} : { unlockedByCouponIds: rate.unlockedByCouponIds }),
    ...(rate.carrier === 'other' && rate.pickupPoint === 'none' && rate.shipsTo !== undefined ? { shipsTo: rate.shipsTo } : {}),
    ...(rate.carrier === 'furgonetka' ? { furgonetka: rate.furgonetka } : {}),
    ...(rate.estimateMin === '' && rate.estimateMax === '' ? {} : {
      deliveryEstimateDays: { min: Number(rate.estimateMin), max: Number(rate.estimateMax) },
    }),
  };
}));

const ratesMatch = (entered: RateDraft[], rates: StoredShippingRate[]): boolean => {
  if (JSON.stringify(entered) === JSON.stringify(rates.map(toDraft))) return true;
  const parsed = parseRates(entered);
  return parsed.success && sameShippingRates(parsed.data, rates);
};

const draftAgainstStored = (draft: RatesDraft | null, stored: StoredShippingRate[]): RatesDraft | null => {
  if (draft === null) return null;
  if (ratesMatch(draft.rates, stored)) return ratesMatch(draft.rates, draft.baseline) ? draft : { ...draft, baseline: stored };
  return ratesMatch(draft.rates, draft.baseline) ? null : draft;
};

const supportedCountry = (country: string): country is typeof SUPPORTED_SHIPPING_COUNTRIES[number] => SUPPORTED_SHIPPING_COUNTRIES.some((supported) => supported === country);

const ShippingDestinationFields = ({ rate, disabled, showError, setRate }: { rate: RateDraft; disabled: boolean; showError: boolean; setRate(patch: Partial<RateDraft>): void }) => {
  const { language, t } = useLanguage();
  const countries = new Intl.DisplayNames([language], { type: 'region' });
  const value = rate.shipsTo;
  const eu = Array.isArray(value) && value.length === SHIPPING_EU_COUNTRIES.length && SHIPPING_EU_COUNTRIES.every((country) => value.includes(country));
  const choice = value === undefined ? 'pl' : value === 'all' ? 'all' : eu ? 'eu' : 'chosen';
  const emptyChosen = choice === 'chosen' && (!Array.isArray(value) || value.length === 0);
  return <Stack useFlexGap spacing="0.5rem" sx={{ mt: '0.5rem', minWidth: '15rem' }}>
    <TextField select size="small" label={t.shipping.shipsTo} value={choice} disabled={disabled}
      onChange={(event) => setRate({ shipsTo: event.target.value === 'pl' ? undefined : event.target.value === 'all' ? 'all'
        : event.target.value === 'eu' ? [...SHIPPING_EU_COUNTRIES] : [] })}>
      <MenuItem value="pl">{t.shipping.polandOnly}</MenuItem>
      <MenuItem value="eu">{t.shipping.europeanUnion}</MenuItem>
      <MenuItem value="chosen">{t.shipping.chosenCountries}</MenuItem>
      <MenuItem value="all">{t.shipping.allCountries}</MenuItem>
    </TextField>
    {choice === 'chosen' ? <Autocomplete multiple size="small" disabled={disabled} options={[...SUPPORTED_SHIPPING_COUNTRIES]}
      value={Array.isArray(value) ? value : []} getOptionLabel={(country) => countries.of(country) ?? country}
      openText={t.common.open} closeText={t.common.close} clearText={t.common.clear} noOptionsText={t.common.noOptions}
      onChange={(_event, selected) => setRate({ shipsTo: selected.filter(supportedCountry) })}
      renderInput={(params) => <TextField {...params} label={t.shipping.chosenCountries}
        error={emptyChosen && showError} helperText={emptyChosen && showError ? t.shipping.chosenCountriesRequired : undefined} />} /> : null}
    <FormHelperText>{t.shipping.destinationsHint}</FormHelperText>
  </Stack>;
};

const serviceSlots = ['production', 'sandbox'] as const;
const otherSlot = (slot: typeof serviceSlots[number]) => slot === 'production' ? 'sandbox' : 'production';
const serviceKey = (service: { serviceId: number; companyId: number }) => `${service.companyId}:${service.serviceId}`;

const FurgonetkaRateFields = ({ rate, disabled, setRate }: { rate: RateDraft; disabled: boolean; setRate(patch: Partial<RateDraft>): void }) => {
  const t = useTranslations().furgonetka;
  const production = useQuery({ ...actions.furgonetka.services('production'), retry: false });
  const sandbox = useQuery({ ...actions.furgonetka.services('sandbox'), retry: false });
  const config = rate.furgonetka;
  const services = config?.services ?? {};
  const changeService = (slot: 'production' | 'sandbox', service: FurgonetkaService | undefined) => {
    const otherService = services[otherSlot(slot)];
    const carrier = service ?? config;
    if (carrier === undefined || (service === undefined && otherService === undefined)) {
      setRate({ furgonetka: undefined, active: false });
      return;
    }
    setRate({ furgonetka: {
      carrierCode: carrier.carrierCode, carrierLabel: carrier.carrierLabel,
      services: { ...services, [slot]: service === undefined ? undefined : { serviceId: service.serviceId, companyId: service.companyId } },
      ...(rate.pickupPoint === 'furgonetka_point' ? { pointType: config?.pointType ?? 'any' } : {}),
    } });
  };
  return <Stack useFlexGap spacing="0.5rem" sx={{ mt: '0.5rem', minWidth: '11rem' }}>
    {serviceSlots.map((slot) => {
      const query = slot === 'production' ? production : sandbox;
      const chosen = services[slot];
      const key = chosen === undefined ? '' : serviceKey(chosen);
      const otherService = services[otherSlot(slot)];
      const options = (query.data ?? []).filter((service) => otherService === undefined || service.carrierCode === config?.carrierCode);
      return <TextField key={slot} select size="small" label={t[slot]} value={key} disabled={disabled}
        helperText={query.isError ? t.serviceUnavailable : undefined}
        onChange={(event) => changeService(slot, options.find((candidate) => serviceKey(candidate) === event.target.value))}>
        <MenuItem value="">{t.noService}</MenuItem>
        {key !== '' && !options.some((candidate) => serviceKey(candidate) === key) ? <MenuItem disabled value={key}>{config?.carrierLabel}</MenuItem> : null}
        {options.map((service) => <MenuItem key={serviceKey(service)} value={serviceKey(service)}>
          {service.carrierLabel} — {t.contract[service.owner]} (#{service.serviceId})
        </MenuItem>)}
      </TextField>;
    })}
    {config !== undefined && rate.pickupPoint === 'furgonetka_point' ? <TextField select size="small" label={t.pointType} value={config.pointType ?? 'any'} disabled={disabled}
      onChange={(event) => setRate({ furgonetka: { ...config, pointType: furgonetkaPointTypeSchema.parse(event.target.value) } })}>
      {furgonetkaPointTypeSchema.options.map((type) => <MenuItem key={type} value={type}>{t.pointTypes[type]}</MenuItem>)}
    </TextField> : null}
  </Stack>;
};

export const ShippingSettingsPanel = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const [previousRatesDraft, setRatesDraft] = useState<RatesDraft | null>(null);
  const [tokenDraft, setTokenDraft] = useState<string | null>(null);
  const [storedRequested, setStoredRequested] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const storedRates = settings.data?.settings.shippingRates ?? [];
  const ratesDraft = draftAgainstStored(previousRatesDraft, storedRates);
  if (ratesDraft !== previousRatesDraft) setRatesDraft(ratesDraft);
  const changedElsewhere = ratesDraft !== null && !sameShippingRates(ratesDraft.baseline, storedRates);
  const showingStored = changedElsewhere && storedRequested;
  const savedToken = settings.data?.settings.inpostGeowidgetToken ?? '';
  const value = {
    rates: ratesDraft === null || showingStored ? storedRates.map(toDraft) : ratesDraft.rates,
    token: tokenDraft ?? savedToken,
  };
  const coupons = useQuery({ ...actions.couponOptions, enabled: value.rates.length > 0 });
  const setRates = (rates: RateDraft[]) => {
    setInvalid(false);
    setRatesDraft({ rates, baseline: ratesDraft === null ? storedRates : ratesDraft.baseline });
  };
  const settleRates = (next: RatesDraft | null) => {
    setRatesDraft(next);
    setStoredRequested(false);
    setInvalid(false);
  };
  const update = useMutation({
    ...actions.updateTenantSettings,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
      await queryClient.invalidateQueries(actions.publicPaymentConfig);
      setRatesDraft(null);
      setTokenDraft(null);
    },
    onError: async (error) => {
      if (errorCodeOf(error) === 'conflict') await queryClient.invalidateQueries(actions.tenantSettingsInvalidates());
    },
  });
  const unavailable = !settings.isSuccess || update.isPending;
  const disabled = !canEdit || unavailable;
  const ratesDisabled = disabled || showingStored;
  useToastOutcome(update.isSuccess, t.common.saved, update.error === null ? null
    : errorCodeOf(update.error) === 'conflict' ? t.common.changedElsewhere.refused : localizePanelError(update.error, t));
  const setRate = (index: number, patch: Partial<RateDraft>) => {
    setRates(value.rates.map((rate, position) => position === index ? { ...rate, ...patch,
      ...(patch.carrier !== undefined || patch.pickupPoint !== undefined ? { shipsTo: undefined } : {}),
    } : rate));
  };

  return (
    <SectionCard
      title={t.shipping.settingsHeading}
      description={t.shipping.settingsIntro}
      data-testid="shipping-settings"
      actions={canEdit ? <Button type="submit" variant="contained" disabled={unavailable || changedElsewhere}>{t.common.save}</Button> : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || changedElsewhere) return;
        const token = tokenDraft?.trim();
        const tokenPatch = token === undefined || token === savedToken.trim() ? {} : { inpostGeowidgetToken: token === '' ? null : token };
        if (ratesDraft === null || ratesMatch(ratesDraft.rates, ratesDraft.baseline)) {
          if ('inpostGeowidgetToken' in tokenPatch) update.mutate(tokenPatch);
          return;
        }
        const rates = parseRates(ratesDraft.rates);
        if (!rates.success) {
          setInvalid(true);
          return;
        }
        update.mutate({ ...tokenPatch, shippingRates: rates.data, startedFrom: { shippingRates: ratesDraft.baseline } });
      }}
    >
      {value.rates.length === 0 ? <Typography color="text.secondary">{t.shipping.noRates}</Typography> : (
        <ResponsiveTable data-testid="shipping-rates">
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>{t.shipping.rateId}</TableCell>
                <TableCell>{t.shipping.rateLabel}</TableCell>
                <TableCell>{t.shipping.ratePrice}</TableCell>
                <TableCell>{t.shipping.rateFreeFrom}</TableCell>
                <TableCell>{t.shipping.rateVat}</TableCell>
                <TableCell>{t.shipping.rateCarrier}</TableCell>
                <TableCell>{t.shipping.ratePickupPoint}</TableCell>
                <TableCell>{t.shipping.rateEstimateMin}</TableCell>
                <TableCell>{t.shipping.rateEstimateMax}</TableCell>
                <TableCell>{t.shipping.rateActive}</TableCell>
                <TableCell>{t.shipping.couponOnly}</TableCell>
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {value.rates.map((rate, index) => (
                <TableRow key={index}>
                  <TableCell>
                    <TextField size="small" value={rate.id} disabled={ratesDisabled} slotProps={{ htmlInput: { 'aria-label': `${t.shipping.rateId} ${index + 1}`, maxLength: 40 } }}
                      onChange={(event) => setRate(index, { id: event.target.value.toLowerCase() })} />
                  </TableCell>
                  <TableCell>
                    <TextField size="small" value={rate.label} disabled={ratesDisabled} slotProps={{ htmlInput: { 'aria-label': `${t.shipping.rateLabel} ${index + 1}`, maxLength: 100 } }}
                      onChange={(event) => setRate(index, { label: event.target.value })} />
                  </TableCell>
                  <TableCell>
                    <TextField size="small" value={rate.price} disabled={ratesDisabled} slotProps={{ htmlInput: { 'aria-label': `${t.shipping.ratePrice} ${index + 1}`, inputMode: 'decimal' } }}
                      onChange={(event) => setRate(index, { price: event.target.value })} />
                  </TableCell>
                  <TableCell>
                    <TextField size="small" value={rate.freeFrom} disabled={ratesDisabled} slotProps={{ htmlInput: { 'aria-label': `${t.shipping.rateFreeFrom} ${index + 1}`, 'aria-describedby': 'shipping-free-from-hint', inputMode: 'decimal' } }}
                      onChange={(event) => setRate(index, { freeFrom: event.target.value })} />
                  </TableCell>
                  <TableCell>
                    <TextField select size="small" value={rate.vatRatePercent} disabled={ratesDisabled} slotProps={{ htmlInput: { 'aria-label': `${t.shipping.rateVat} ${index + 1}` } }}
                      onChange={(event) => setRate(index, { vatRatePercent: event.target.value === '5' ? '5' : event.target.value === '8' ? '8' : '23' })}>
                      {['5', '8', '23'].map((rateValue) => <MenuItem key={rateValue} value={rateValue}>{rateValue}%</MenuItem>)}
                    </TextField>
                  </TableCell>
                  <TableCell>
                    <TextField select size="small" value={rate.carrier} disabled={ratesDisabled} slotProps={{ htmlInput: { 'aria-label': `${t.shipping.rateCarrier} ${index + 1}` } }}
                      onChange={(event) => {
                        const carrier = shippingCarrierSchema.safeParse(event.target.value);
                        if (!carrier.success) return;
                        if (carrier.data === 'furgonetka') setRate(index, { carrier: carrier.data, pickupPoint: 'none', active: false });
                        else setRate(index, {
                          carrier: carrier.data,
                          pickupPoint: rate.pickupPoint === 'furgonetka_point' || rate.pickupPoint === 'dpd_pickup' ? 'none' : rate.pickupPoint,
                          furgonetka: undefined,
                        });
                      }}>
                      <MenuItem value="inpost">{t.shipping.carriers.inpost}</MenuItem>
                      <MenuItem value="other">{t.shipping.carriers.other}</MenuItem>
                      <MenuItem value="furgonetka">{t.furgonetka.name}</MenuItem>
                      {rate.carrier === 'dpd' ? <MenuItem value="dpd" disabled>{t.shipping.carriers.dpd}</MenuItem> : null}
                    </TextField>
                    {rate.carrier === 'furgonetka' ? <FurgonetkaRateFields rate={rate} disabled={ratesDisabled} setRate={(patch) => setRate(index, patch)} /> : null}
                  </TableCell>
                  <TableCell>
                    <TextField select size="small" value={rate.pickupPoint} disabled={ratesDisabled} slotProps={{ htmlInput: { 'aria-label': `${t.shipping.ratePickupPoint} ${index + 1}` } }}
                      onChange={(event) => {
                        const pickupPoint = event.target.value === 'furgonetka_point' ? 'furgonetka_point' : event.target.value === 'inpost_locker' ? 'inpost_locker' : 'none';
                        const furgonetka = rate.furgonetka === undefined ? undefined : { ...rate.furgonetka, pointType: pickupPoint === 'furgonetka_point' ? rate.furgonetka.pointType ?? 'any' : undefined };
                        setRate(index, { pickupPoint, furgonetka });
                      }}>
                      <MenuItem value="none">{t.shipping.pickupPoints.none}</MenuItem>
                      {rate.carrier === 'furgonetka' ? <MenuItem value="furgonetka_point">{t.furgonetka.deliveryPoint}</MenuItem>
                        : <MenuItem value="inpost_locker">{t.shipping.pickupPoints.inpost_locker}</MenuItem>}
                      {rate.pickupPoint === 'dpd_pickup' ? <MenuItem value="dpd_pickup" disabled>{t.shipping.orderDpdPickupPoint}</MenuItem> : null}
                    </TextField>
                    {rate.carrier === 'other' && rate.pickupPoint === 'none' ? <ShippingDestinationFields rate={rate} disabled={ratesDisabled} showError={invalid} setRate={(patch) => setRate(index, patch)} /> : null}
                  </TableCell>
                  <TableCell>
                    <TextField size="small" value={rate.estimateMin} disabled={ratesDisabled} slotProps={{ htmlInput: { 'aria-label': `${t.shipping.rateEstimateMin} ${index + 1}`, inputMode: 'numeric' } }}
                      onChange={(event) => setRate(index, { estimateMin: event.target.value })} />
                  </TableCell>
                  <TableCell>
                    <TextField size="small" value={rate.estimateMax} disabled={ratesDisabled} slotProps={{ htmlInput: { 'aria-label': `${t.shipping.rateEstimateMax} ${index + 1}`, inputMode: 'numeric' } }}
                      onChange={(event) => setRate(index, { estimateMax: event.target.value })} />
                  </TableCell>
                  <TableCell>
                    <Switch checked={rate.active} disabled={ratesDisabled} slotProps={{ input: { 'aria-label': `${t.shipping.rateActive} ${index + 1}` } }}
                      onChange={(_event, checked) => setRate(index, { active: checked })} />
                  </TableCell>
                  <TableCell>
                    <Autocomplete
                      multiple
                      size="small"
                      sx={{ minWidth: '14rem' }}
                      disabled={ratesDisabled || !coupons.isSuccess}
                      options={[...new Set([...(coupons.data?.coupons ?? []).filter((coupon) => coupon.status !== 'archived').map((coupon) => coupon.id), ...rate.unlockedByCouponIds])]}
                      value={rate.unlockedByCouponIds}
                      openText={t.common.open}
                      closeText={t.common.close}
                      clearText={t.common.clear}
                      noOptionsText={t.common.noOptions}
                      getOptionDisabled={(id) => rate.unlockedByCouponIds.length >= 20 && !rate.unlockedByCouponIds.includes(id)}
                      getOptionLabel={(id) => {
                        const coupon = coupons.data?.coupons.find((option) => option.id === id);
                        return `${coupon?.code ?? id}${coupon === undefined || coupon.status === 'archived' ? ` (${t.shipping.couponArchived})` : ''}`;
                      }}
                      onChange={(_event, ids) => setRate(index, { unlockedByCouponIds: ids })}
                      renderInput={(params) => <TextField {...params} label={`${t.shipping.couponOnly} ${index + 1}`} helperText={coupons.isError ? t.shipping.couponsUnavailable : t.shipping.couponOnlyHint} />}
                    />
                    {coupons.isSuccess && rate.unlockedByCouponIds.length > 0 && rate.unlockedByCouponIds.every((id) => !coupons.data.coupons.some((coupon) => coupon.id === id && coupon.status !== 'archived'))
                      ? <FormHelperText error>{t.shipping.couponsAllArchived}</FormHelperText> : null}
                  </TableCell>
                  <TableCell>
                    <Button size="small" color="error" disabled={ratesDisabled} aria-label={`${t.shipping.removeRate} ${index + 1}`}
                      onClick={() => setRates(value.rates.filter((_rate, position) => position !== index))}>
                      {t.common.remove}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ResponsiveTable>
      )}
      {value.rates.length === 0 ? null : <FormHelperText id="shipping-free-from-hint">{t.shipping.rateFreeFromHint}</FormHelperText>}
      {canEdit ? (
        <Stack direction="row" useFlexGap spacing="0.75rem" sx={{ alignItems: 'center' }}>
          <Button variant="outlined" disabled={ratesDisabled || value.rates.length >= SHIPPING_RATES_MAX}
            onClick={() => setRates([...value.rates, emptyRate(value.rates.length)])}>
            {t.shipping.addRate}
          </Button>
          {value.rates.length >= SHIPPING_RATES_MAX ? <FormHelperText>{t.shipping.maxRates}</FormHelperText> : null}
        </Stack>
      ) : null}
      {changedElsewhere ? (
        <StoredValueChangedNotice
          showingStored={showingStored}
          onShowStored={setStoredRequested}
          onUseStored={() => settleRates(null)}
          onKeepEdit={() => settleRates({ ...ratesDraft, baseline: storedRates })}
        />
      ) : null}
      {invalid ? <Alert severity="error" role="alert">{t.errors.messageValidation}</Alert> : null}
      <FormControl fullWidth>
        <FormLabel htmlFor="shipping-geowidget-token">{t.shipping.geowidgetToken}</FormLabel>
        <OutlinedInput
          id="shipping-geowidget-token"
          value={value.token}
          disabled={disabled}
          inputProps={{ 'aria-describedby': 'shipping-geowidget-token-hint' }}
          onChange={(event) => setTokenDraft(event.target.value)}
        />
        <FormHelperText id="shipping-geowidget-token-hint">{t.shipping.geowidgetTokenHint}</FormHelperText>
      </FormControl>
      {settings.isError ? (
        <StatusView state={{ kind: 'error', message: localizePanelError(settings.error, t), retry: { label: t.common.retry, onRetry: () => void settings.refetch() } }} />
      ) : null}
    </SectionCard>
  );
};
