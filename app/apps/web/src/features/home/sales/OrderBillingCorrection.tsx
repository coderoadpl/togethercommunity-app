import { Alert, Button, TextField } from '@mui/material';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { billingCorrectionSchema, lookupNipSchema, type BillingData } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { BillingLookupButton } from '../../../components/ui/BillingLookupButton.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';
import { mergeBillingLookup, type BillingLookupField } from '../../../lib/merge-billing-lookup.js';

const fields = ['companyName', 'address', 'postalCode', 'city', 'country'] as const;

const BillingCorrectionDialog = ({ orderId, billing, title, close, onSaved }: { orderId: string; billing: BillingData; title: string; close: () => void; onSaved: () => void }) => {
  const t = useTranslations();
  const copy = t.billingCorrection;
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(billing);
  const pendingLookup = useRef<{ nip: string | null; edited: Set<BillingLookupField> } | null>(null);
  const parsed = billingCorrectionSchema.safeParse(draft);
  const errors = parsed.success ? {} : parsed.error.flatten().fieldErrors;
  const fieldHelp = { companyName: copy.invalid, address: copy.invalid, postalCode: copy.polishPostalCode, city: copy.invalid, country: copy.polishAddress };
  const { mutateAsync: lookup } = useMutation(actions.lookupOrderBilling);
  const save = useMutation({
    ...actions.correctInvoiceBilling,
    onSuccess: async () => {
      onSaved();
      await queryClient.invalidateQueries(actions.ordersInvalidates());
      close();
    },
  });

  return (
    <ConfirmDialog open title={title} confirmLabel={copy.save} cancelLabel={t.common.cancel} confirmColor="primary"
      pending={save.isPending} confirmDisabled={!parsed.success} onClose={close}
      onConfirm={() => { if (parsed.success) save.mutate({ orderId, billing: parsed.data }); }}
      body={<>
        <TextField fullWidth label={copy.nip} value={billing.nip ?? ''} slotProps={{ input: { readOnly: true } }} sx={{ mt: '0.5rem' }} />
        <BillingLookupButton disabled={save.isPending || !lookupNipSchema.safeParse(billing.nip).success}
          lookup={(signal) => {
            pendingLookup.current = { nip: draft.nip, edited: new Set() };
            return lookup({ orderId, signal });
          }}
          onFound={(found) => {
            const pending = pendingLookup.current;
            pendingLookup.current = null;
            if (pending !== null) setDraft((current) => mergeBillingLookup(current, pending, found));
          }} />
        {fields.map((field) => (
          <TextField key={field} fullWidth required label={copy.fields[field]} value={draft[field]}
            disabled={save.isPending} error={errors[field] !== undefined}
            helperText={errors[field] === undefined ? undefined : fieldHelp[field]}
            onChange={(event) => {
              const { value } = event.target;
              pendingLookup.current?.edited.add(field);
              setDraft((current) => ({ ...current, [field]: value }));
            }} />
        ))}
        {save.isError ? <Alert severity="error">{localizePanelError(save.error, t)}</Alert> : null}
      </>} />
  );
};

export const OrderBillingCorrection = ({ orderId, billing, editing, onSaved }: { orderId: string; billing: BillingData; editing: boolean; onSaved: () => void }) => {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const title = editing ? t.billingCorrection.edit : t.billingCorrection.action;
  return (
    <>
      <Button variant="outlined" onClick={() => setOpen(true)}>{title}</Button>
      {open ? <BillingCorrectionDialog key={`${orderId}:${billing.nip ?? ''}`} orderId={orderId} billing={billing} title={title} close={() => setOpen(false)} onSaved={onSaved} /> : null}
    </>
  );
};
