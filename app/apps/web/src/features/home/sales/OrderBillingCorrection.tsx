import { Alert, Button, TextField } from '@mui/material';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { billingDataSchema, type BillingData } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';

const fields = ['companyName', 'address', 'postalCode', 'city', 'country'] as const;

const BillingCorrectionDialog = ({ orderId, billing, close }: { orderId: string; billing: BillingData; close: () => void }) => {
  const t = useTranslations();
  const copy = t.billingCorrection;
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(billing);
  const parsed = billingDataSchema.safeParse(draft);
  const errors = parsed.success ? {} : parsed.error.flatten().fieldErrors;
  const save = useMutation({
    ...actions.correctInvoiceBilling,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.ordersInvalidates());
      close();
    },
  });

  return (
    <ConfirmDialog open title={copy.action} confirmLabel={copy.save} cancelLabel={t.common.cancel} confirmColor="primary"
      pending={save.isPending} confirmDisabled={!parsed.success} onClose={close}
      onConfirm={() => { if (parsed.success) save.mutate({ orderId, billing: parsed.data }); }}
      body={<>
        <TextField fullWidth label={copy.nip} value={billing.nip ?? ''} slotProps={{ input: { readOnly: true } }} />
        {fields.map((field) => (
          <TextField key={field} fullWidth required label={copy.fields[field]} value={draft[field]}
            disabled={save.isPending} error={errors[field] !== undefined}
            helperText={errors[field] === undefined ? undefined : field === 'country' ? copy.polishAddress : copy.invalid}
            onChange={(event) => setDraft({ ...draft, [field]: event.target.value })} />
        ))}
        {save.isError ? <Alert severity="error">{localizePanelError(save.error, t)}</Alert> : null}
      </>} />
  );
};

export const OrderBillingCorrection = ({ orderId, billing }: { orderId: string; billing: BillingData }) => {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outlined" onClick={() => setOpen(true)}>{t.billingCorrection.action}</Button>
      {open ? <BillingCorrectionDialog orderId={orderId} billing={billing} close={() => setOpen(false)} /> : null}
    </>
  );
};
