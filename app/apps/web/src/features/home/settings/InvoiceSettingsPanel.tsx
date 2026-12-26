import { lazy } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  FormControl,
  FormControlLabel,
  FormLabel,
  Link as MuiLink,
  MenuItem,
  OutlinedInput,
  Select,
  Stack,
  Typography,
} from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type {
  ExemptionBasisKind,
  TenantSettings,
  UpdateTenantSettingsInput,
} from '#core/domain/index.js';
import { actions } from '../../../api.js';
import { SectionCard, StatusView } from '../../../components/layout/index.js';
import { LazySection } from '../../../components/ui/LazySection.js';
import { useToastOutcome } from '../../../components/ui/Toast.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';
import { useInvoiceSettingsSave } from './use-invoice-settings-save.js';
import { sameTrimmedText, useSettingDraft } from './use-setting-draft.js';

const CrossBorderVatSettingsSection = lazy(() => import('./CrossBorderVatSettings.js').then((module) => ({ default: module.CrossBorderVatSettingsSection })));

const isExemptionBasisKind = (value: unknown): value is ExemptionBasisKind =>
  value === 'art_113_1' ||
  value === 'art_113_9' ||
  value === 'art_43_1' ||
  value === 'other_statute' ||
  value === 'other';

interface VatChoice {
  treatment: 'exempt' | 5 | 8 | 23 | '';
  basisKind: ExemptionBasisKind | '';
  basis: string;
}

const isVatRate = (value: unknown): value is 5 | 8 | 23 => value === 5 || value === 8 || value === 23;

const storedVatChoice = (settings: TenantSettings | undefined): VatChoice => {
  const rate = settings?.invoiceVatRatePercent;
  return {
    treatment: settings?.invoiceVatMode === 'exempt' ? 'exempt' : isVatRate(rate) ? rate : '',
    basisKind: settings?.invoiceExemptionBasisKind ?? '',
    basis: settings?.invoiceExemptionBasis ?? '',
  };
};

const vatFields = ({ treatment, basisKind, basis }: VatChoice) => ({
  invoiceVatMode: treatment === 'exempt' ? 'exempt' : 'rate',
  invoiceVatRatePercent: isVatRate(treatment) ? treatment : null,
  invoiceExemptionBasisKind: treatment === 'exempt' && basisKind !== '' ? basisKind : null,
  invoiceExemptionBasis: treatment === 'exempt' ? basis.trim() || null : null,
} satisfies UpdateTenantSettingsInput);

const sameVatFields = (left: VatChoice, right: VatChoice): boolean =>
  JSON.stringify(vatFields(left)) === JSON.stringify(vatFields(right));

const presetBasis = (kind: ExemptionBasisKind): string => {
  if (kind === 'art_113_1') return 'art. 113 ust. 1 ustawy o podatku od towarów i usług';
  if (kind === 'art_113_9') return 'art. 113 ust. 9 ustawy o podatku od towarów i usług';
  if (kind === 'art_43_1') return 'art. 43 ust. 1 pkt ';
  return '';
};

const KsefCredentialsPointer = () => {
  const t = useTranslations();
  return (
    <Stack useFlexGap spacing="0.5rem">
      <Typography variant="h3" component="h3">{t.integrations.ksefHeading}</Typography>
      <Typography variant="body2">{t.billing.ksefConfiguredInIntegrations}</Typography>
      <Box>
        <MuiLink
          component={Link}
          to="/panel/integrations"
          hash="invoicing"
          data-testid="ksef-integrations-link"
        >
          {t.billing.ksefOpenIntegrations}
        </MuiLink>
      </Box>
    </Stack>
  );
};

export const InvoiceSettingsPanel = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const settings = useQuery(actions.tenantSettings);
  const { save: updateSettings, saving } = useInvoiceSettingsSave();
  const rereading = settings.fetchStatus !== 'idle' && queryClient.getQueryState(actions.tenantSettings.queryKey)?.isInvalidated === true;
  const settingsAreCurrent = settings.isSuccess && !rereading;
  const disabled = !canEdit || !settingsAreCurrent || saving;
  const enabled = settings.data?.settings.autoIssueInvoices ?? false;
  const scope = settings.data?.settings.autoIssueInvoiceScope ?? 'b2b_only';
  const vat = useSettingDraft(storedVatChoice(settings.data?.settings), sameVatFields);
  const { treatment, basisKind, basis } = vat.value;
  const basisInvalid = treatment === 'exempt' && (
    basisKind === '' ||
    basis.trim() === '' ||
    (basisKind === 'art_43_1' && !/\bpkt\s*\d/iu.test(basis))
  );
  const provider = settings.data?.settings.invoicingProvider ?? '';
  const sellerName = useSettingDraft(settings.data?.settings.invoiceSellerName ?? '', sameTrimmedText);
  const sellerAddress = useSettingDraft(settings.data?.settings.invoiceSellerAddress ?? '', sameTrimmedText);
  const sellerEdited = vat.edited || sellerName.edited || sellerAddress.edited;
  const saveSeller = () => updateSettings.mutate({
    ...(vat.edited ? vatFields(vat.value) : {}),
    ...(sellerName.edited ? { invoiceSellerName: sellerName.value } : {}),
    ...(sellerAddress.edited ? { invoiceSellerAddress: sellerAddress.value } : {}),
  }, {
    onSuccess: () => {
      vat.discard();
      sellerName.discard();
      sellerAddress.discard();
    },
  });
  useToastOutcome(
    updateSettings.isSuccess,
    t.common.saved,
    updateSettings.error === null ? null : localizePanelError(updateSettings.error, t),
  );

  return (
    <SectionCard
      title={t.billing.invoiceHeading}
      description={t.billing.invoiceIntro}
      actions={(
        <Button
          variant="contained"
          disabled={disabled || basisInvalid || !sellerEdited}
          onClick={saveSeller}
        >
          {t.billing.saveSeller}
        </Button>
      )}
    >
      <Typography variant="body2" color="text.secondary">{t.integrations.sellerIdentityInvoice}</Typography>
      {settings.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(settings.error, t), retry: { label: t.common.retry, onRetry: () => void settings.refetch() } }} /> : null}
      {settings.isPaused && !settingsAreCurrent ? <Alert severity="info">{t.billing.settingsReadWaitsForConnection}</Alert> : null}
      {updateSettings.isSuccess ? <Typography role="status" variant="body2" color="success.main">{t.common.saved}</Typography> : null}
      <FormControlLabel
        control={(
          <Checkbox
            checked={enabled}
            disabled={disabled}
            onChange={(event) => updateSettings.mutate({ autoIssueInvoices: event.target.checked })}
          />
        )}
        label={t.billing.autoIssue}
      />
      <FormControl fullWidth>
        <FormLabel id="invoice-provider-label">{t.billing.invoicingProvider}</FormLabel>
        <Select
          labelId="invoice-provider-label"
          displayEmpty
          value={provider}
          disabled={disabled}
          onChange={(event) =>
            updateSettings.mutate({
              invoicingProvider: event.target.value === 'ksef' ? 'ksef' : 'ifirma',
            })}
        >
          <MenuItem value="" disabled>{t.billing.providerUnset}</MenuItem>
          <MenuItem value="ifirma">{t.billing.providerIfirma}</MenuItem>
          <MenuItem value="ksef">{t.billing.providerKsef}</MenuItem>
        </Select>
      </FormControl>
      {provider === 'ksef' ? (
        <FormControl fullWidth>
          <FormLabel id="ksef-submission-mode-label">{t.billing.ksefSubmissionMode}</FormLabel>
          <Select
            labelId="ksef-submission-mode-label"
            value={settings.data?.settings.ksefSubmissionMode ?? 'automatic'}
            disabled={disabled}
            onChange={(event) => updateSettings.mutate({
              ksefSubmissionMode: event.target.value === 'manual' ? 'manual' : 'automatic',
            })}
          >
            <MenuItem value="automatic">{t.billing.ksefSubmissionAutomatic}</MenuItem>
            <MenuItem value="manual">{t.billing.ksefSubmissionManual}</MenuItem>
          </Select>
        </FormControl>
      ) : null}
      <FormControl fullWidth>
        <FormLabel id="invoice-auto-scope-label">{t.billing.autoIssueScope}</FormLabel>
        <Select
          labelId="invoice-auto-scope-label"
          value={scope}
          disabled={disabled}
          onChange={(event) =>
            updateSettings.mutate({
              autoIssueInvoiceScope: event.target.value === 'all' ? 'all' : 'b2b_only',
            })}
        >
          <MenuItem value="b2b_only">{t.billing.b2bOnly}</MenuItem>
          <MenuItem value="all">{t.billing.allBuyers}</MenuItem>
        </Select>
      </FormControl>
      <FormControl fullWidth>
        <FormLabel id="invoice-vat-rate-label">{t.billing.vatTreatment}</FormLabel>
        <Select
          data-testid="invoice-vat-treatment"
          labelId="invoice-vat-rate-label"
          value={treatment}
          disabled={disabled}
          onChange={(event) => {
            const choice = event.target.value;
            vat.edit(choice === 'exempt'
              ? { ...vat.value, treatment: 'exempt' }
              : { treatment: isVatRate(choice) ? choice : '', basisKind: '', basis: '' });
          }}
        >
          <MenuItem value="">{t.billing.vatRateUnset}</MenuItem>
          <MenuItem value={5}>{t.billing.vatTreatmentRate} 5%</MenuItem>
          <MenuItem value={8}>{t.billing.vatTreatmentRate} 8%</MenuItem>
          <MenuItem value={23}>{t.billing.vatTreatmentRate} 23%</MenuItem>
          <MenuItem value="exempt">{t.billing.vatTreatmentExempt}</MenuItem>
        </Select>
        <Typography variant="caption" component="p">{t.billing.vatTreatmentHelp}</Typography>
        <Typography variant="caption" component="p">{t.billing.vatRateHint}</Typography>
      </FormControl>
      {treatment === 'exempt' ? (
        <>
          <FormControl fullWidth error={basisInvalid}>
            <FormLabel id="invoice-exemption-kind-label">{t.billing.exemptionBasisKind}</FormLabel>
            <Select
              data-testid="invoice-exemption-kind"
              labelId="invoice-exemption-kind-label"
              value={basisKind}
              disabled={disabled}
              onChange={(event) => {
                const kind = event.target.value;
                if (!isExemptionBasisKind(kind)) return;
                vat.edit({ ...vat.value, basisKind: kind, basis: presetBasis(kind) });
              }}
            >
              <MenuItem value="art_113_1">{t.billing.exemptionBasisKindArt113_1}</MenuItem>
              <MenuItem value="art_113_9">{t.billing.exemptionBasisKindArt113_9}</MenuItem>
              <MenuItem value="art_43_1">{t.billing.exemptionBasisKindArt43_1}</MenuItem>
              <MenuItem value="other_statute">{t.billing.exemptionBasisKindOtherStatute}</MenuItem>
              <MenuItem value="other">{t.billing.exemptionBasisKindOther}</MenuItem>
            </Select>
          </FormControl>
          <FormControl fullWidth error={basisInvalid}>
            <FormLabel htmlFor="invoice-exemption-basis">{t.billing.exemptionBasis}</FormLabel>
            <OutlinedInput
              id="invoice-exemption-basis"
              inputProps={{ 'data-testid': 'invoice-exemption-basis', maxLength: 256 }}
              value={basis}
              disabled={disabled}
              readOnly={basisKind === 'art_113_1' || basisKind === 'art_113_9'}
              onChange={(event) => vat.edit({ ...vat.value, basis: event.target.value })}
            />
            <Typography variant="caption" color={basisInvalid ? 'error' : 'text.secondary'}>
              {basisInvalid
                ? t.billing.exemptionBasisRequired
                : basisKind === 'art_43_1'
                  ? t.billing.exemptionBasisArt43Help
                  : t.billing.exemptionBasisHelp}
            </Typography>
          </FormControl>
          <Typography variant="caption">{t.billing.exemptNote}</Typography>
        </>
      ) : null}
      <FormControl fullWidth>
        <FormLabel htmlFor="invoice-seller-name">{t.billing.sellerName}</FormLabel>
        <OutlinedInput
          id="invoice-seller-name"
          value={sellerName.value}
          disabled={disabled}
          onChange={(event) => sellerName.edit(event.target.value)}
        />
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="invoice-seller-address">{t.billing.sellerAddress}</FormLabel>
        <OutlinedInput
          id="invoice-seller-address"
          value={sellerAddress.value}
          disabled={disabled}
          onChange={(event) => sellerAddress.edit(event.target.value)}
        />
      </FormControl>
      {provider === 'ksef' ? <KsefCredentialsPointer /> : null}
      {provider === 'ksef' && settings.data !== undefined ? <LazySection><CrossBorderVatSettingsSection canEdit={canEdit} stored={settings.data.settings.crossBorderVat} outdated={!settingsAreCurrent} /></LazySection> : null}
    </SectionCard>
  );
};
