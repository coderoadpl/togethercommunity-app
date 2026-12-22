import { useState } from 'react';
import { Alert, Button, Stack, Typography } from '@mui/material';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { Product } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';

export const DeleteProductDraftDialog = ({ product, open, onClose, onDeleted }: {
  product: Product;
  open: boolean;
  onClose: () => void;
  onDeleted?: (() => void) | undefined;
}) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const deleteDraft = useMutation({
    ...actions.deleteProductDraft,
    onSuccess: async () => {
      onClose();
      onDeleted?.();
      await queryClient.invalidateQueries(actions.productsInvalidates());
    },
  });

  return (
    <ConfirmDialog
      open={open}
      title={t.products.deleteDraft}
      body={(
        <Stack spacing={1}>
          <Typography>{t.products.deleteDraftBody}</Typography>
          {deleteDraft.isError ? <Alert severity="error">{localizePanelError(deleteDraft.error, t)}</Alert> : null}
        </Stack>
      )}
      cancelLabel={t.common.cancel}
      confirmLabel={t.products.deleteDraft}
      pending={deleteDraft.isPending}
      onClose={onClose}
      onConfirm={() => deleteDraft.mutate({ productId: product.id })}
    />
  );
};

export const DeleteProductDraftAction = ({ product, onDeleted }: {
  product: Product;
  onDeleted?: () => void;
}) => {
  const t = useTranslations();
  const [open, setOpen] = useState(false);

  if (product.published) return null;

  return (
    <>
      <Button size="small" color="error" onClick={() => setOpen(true)}>{t.products.deleteDraft}</Button>
      <DeleteProductDraftDialog product={product} open={open} onClose={() => setOpen(false)} onDeleted={onDeleted} />
    </>
  );
};
