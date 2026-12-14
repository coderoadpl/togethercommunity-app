import { useState } from 'react';
import { Alert, Button, Drawer, FormControl, FormLabel, LinearProgress, MenuItem, OutlinedInput, Select, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from '@tanstack/react-router';

import type { MemberWithProductIds } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { StatusView } from '../../../components/layout/index.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';

export const useGrantSearch = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const search = new URLSearchParams(location.searchStr);
  return {
    open: search.get('grant') === '1',
    setOpen: (open: boolean) => {
      if (open) search.set('grant', '1');
      else search.delete('grant');
      void navigate({ to: `${location.pathname}${search.size === 0 ? '' : `?${search.toString()}`}${location.hash ? `#${location.hash}` : ''}`, replace: !open });
    },
  };
};

export const GrantAccessDrawer = ({ members, memberIds, onClose, onProcessed }: {
  members: MemberWithProductIds[];
  memberIds?: string[];
  onClose: () => void;
  onProcessed?: (id: string) => void;
}) => {
  const t = useTranslations();
  const products = useQuery(actions.products);
  const cache = useQueryClient();
  const grant = useMutation(actions.grantProductToMember);
  const [picked, setPicked] = useState('');
  const [productId, setProductId] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [completed, setCompleted] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const targets = memberIds ?? (picked ? [picked] : []);
  const remaining = targets.filter((id) => !completed.includes(id));
  const total = completed.length + remaining.length;
  const submit = async () => {
    if (!productId || remaining.length === 0 || running) return;
    setRunning(true);
    setFailure(null);
    try {
      for (const memberId of remaining) {
        await grant.mutateAsync({ memberId, productId, expiresAt: expiresAt === '' ? null : new Date(expiresAt).toISOString() });
        setCompleted((ids) => [...ids, memberId]);
        onProcessed?.(memberId);
        await Promise.all([
          cache.invalidateQueries(actions.memberGrantsInvalidates(memberId)),
          cache.invalidateQueries(actions.membersInvalidates()),
        ]);
      }
      onClose();
    } catch (error) {
      setFailure(error);
    } finally {
      setRunning(false);
    }
  };
  return (
    <Drawer anchor="right" open onClose={() => { if (!running) onClose(); }}>
      <Stack component="form" spacing="1.5rem" sx={{ p: '1.5rem', width: { xs: '100vw', sm: '28rem' }, maxWidth: '100vw' }} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <Typography variant="h2" component="h2">{t.members.grantProduct}</Typography>
        {memberIds === undefined ? <FormControl>
          <FormLabel id="grant-member-label">{t.members.heading}</FormLabel>
          <Select labelId="grant-member-label" value={picked} disabled={running || completed.length > 0} onChange={(event) => setPicked(event.target.value)}>
            {members.filter((member) => member.deletedAt === null).map((member) => <MenuItem key={member.id} value={member.id}>{member.displayName ?? member.email} · {member.email}</MenuItem>)}
          </Select>
        </FormControl> : <Typography>{targets.map((id) => members.find((member) => member.id === id)?.email ?? id).join(', ')}</Typography>}
        {products.isPending ? <StatusView surface={false} state={{ kind: 'loading', label: t.common.loading }} /> : products.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(products.error, t), retry: { label: t.common.retry, onRetry: () => void products.refetch() } }} /> : <>
          <FormControl>
            <FormLabel id="grant-product-label">{t.members.productLabel}</FormLabel>
            <Select labelId="grant-product-label" value={productId} disabled={running || completed.length > 0} onChange={(event) => setProductId(event.target.value)}>
              {products.data.products.map((product) => <MenuItem key={product.id} value={product.id}>{product.title}</MenuItem>)}
            </Select>
          </FormControl>
          <FormControl>
            <FormLabel htmlFor="grant-expiry">{t.members.expiresOptional}</FormLabel>
            <OutlinedInput id="grant-expiry" type="datetime-local" value={expiresAt} disabled={running || completed.length > 0} onChange={(event) => setExpiresAt(event.target.value)} />
          </FormControl>
        </>}
        {running || completed.length > 0 ? <Stack spacing="0.5rem" role="status"><Typography>{t.members.bulkProgress({ done: completed.length, total })}</Typography><LinearProgress variant="determinate" value={total === 0 ? 0 : completed.length / total * 100} /></Stack> : null}
        {failure !== null ? <Alert severity="error">{t.members.bulkStopped} {localizePanelError(failure, t)}</Alert> : null}
        <Stack direction="row" spacing="0.75rem">
          <Button type="submit" variant="contained" disabled={running || !products.isSuccess || !productId || remaining.length === 0}>{running ? t.members.granting : failure !== null ? t.common.retry : t.members.grant}</Button>
          <Button disabled={running} onClick={onClose}>{t.common.cancel}</Button>
        </Stack>
      </Stack>
    </Drawer>
  );
};
