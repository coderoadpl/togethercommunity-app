import { useId, useState } from 'react';
import {
  Alert, Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, FormGroup, FormLabel, Stack, TextField, Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { ApiError } from '#core/client/index.js';
import { MAX_MEMBER_CREATION_PRODUCTS } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';

export const AddMemberDialog = ({ onClose, onCreated }: {
  onClose: () => void;
  onCreated: (memberId: string) => void;
}) => {
  const t = useTranslations();
  const titleId = useId();
  const productsId = useId();
  const products = useQuery(actions.products);
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [productIds, setProductIds] = useState<string[]>([]);
  const createMember = useMutation({
    ...actions.createMember,
    onSuccess: async () => {
      const memberList = { ...actions.members, exact: true };
      await queryClient.cancelQueries(memberList);
      void queryClient.invalidateQueries({
        ...actions.membersInvalidates(),
        predicate: (query) => query.queryKey.length > memberList.queryKey.length,
      });
      await queryClient.invalidateQueries({ ...memberList, refetchType: 'none' });
      await queryClient.prefetchQuery(actions.members);
    },
  });

  const atProductLimit = productIds.length >= MAX_MEMBER_CREATION_PRODUCTS;
  const error = createMember.error;
  const errorMessage = error instanceof ApiError && error.appError.code === 'conflict'
    ? t.members.addErasedEmail
    : localizePanelError(error, t);

  return (
    <Dialog open fullWidth maxWidth="sm" aria-labelledby={titleId} onClose={createMember.isPending ? undefined : onClose}>
      <Box component="form" onSubmit={(event) => {
        event.preventDefault();
        if (createMember.isPending) return;
        createMember.mutate({
          email,
          ...(displayName.trim() === '' ? {} : { displayName: displayName.trim() }),
          ...(productIds.length === 0 ? {} : { productIds }),
        }, { onSuccess: ({ memberId }) => onCreated(memberId) });
      }}>
        <DialogTitle id={titleId}>{t.members.add}</DialogTitle>
        <DialogContent>
          <Stack spacing="1rem" sx={{ pt: '0.5rem' }}>
            <TextField
              autoFocus required type="email" label={t.members.colEmail} value={email}
              disabled={createMember.isPending} onChange={(event) => setEmail(event.target.value)}
            />
            <TextField
              label={t.members.addDisplayName} value={displayName} slotProps={{ htmlInput: { maxLength: 200 } }}
              disabled={createMember.isPending} onChange={(event) => setDisplayName(event.target.value)}
            />
            <Box sx={{ minWidth: 0 }}>
              <FormLabel component="div" id={productsId}>{t.members.addProducts}</FormLabel>
              {products.isPending ? <Typography>{t.common.loading}</Typography> : null}
              {products.isError ? (
                <Alert severity="warning" action={<Button onClick={() => void products.refetch()}>{t.common.retry}</Button>}>
                  {t.members.addProductsUnavailable}
                </Alert>
              ) : null}
              {products.isSuccess && products.data.products.length === 0 ? <Typography>{t.members.addNoProducts}</Typography> : null}
              <FormGroup role="group" aria-labelledby={productsId} sx={{ maxHeight: '15rem', overflowY: 'auto', flexWrap: 'nowrap', pl: '0.75rem' }}>
                {products.data?.products.map((product) => {
                  const selected = productIds.includes(product.id);
                  return (
                    <FormControlLabel key={product.id} label={product.title} control={(
                      <Checkbox
                        checked={selected} disabled={createMember.isPending || (atProductLimit && !selected)}
                        onChange={(_, checked) => setProductIds((ids) => checked ? [...ids, product.id] : ids.filter((id) => id !== product.id))}
                      />
                    )} />
                  );
                })}
              </FormGroup>
              {atProductLimit ? <Typography variant="body2">{t.members.addProductLimit({ count: MAX_MEMBER_CREATION_PRODUCTS })}</Typography> : null}
            </Box>
            {createMember.isError ? <Alert severity="error">{errorMessage}</Alert> : null}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={createMember.isPending}>{t.common.cancel}</Button>
          <Button type="submit" variant="contained" disabled={createMember.isPending || email.trim() === ''}>
            {createMember.isPending ? t.members.adding : t.members.add}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
};
