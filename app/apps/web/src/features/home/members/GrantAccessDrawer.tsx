import { useEffect, useRef, useState } from 'react';
import { Alert, Autocomplete, Button, Drawer, FormControl, FormLabel, LinearProgress, MenuItem, OutlinedInput, Select, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from '@tanstack/react-router';

import type { MemberWithProductIds } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { StatusView } from '../../../components/layout/index.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';

const searchParamsToRecord = (params: URLSearchParams): Record<string, string | number> =>
  Object.fromEntries(params.entries());

export const useGrantSearch = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const search = new URLSearchParams(location.searchStr);
  return {
    open: search.get('grant') === '1',
    setOpen: (open: boolean) => {
      const next = searchParamsToRecord(search);
      if (open) next['grant'] = 1;
      else delete next['grant'];
      void navigate({
        to: location.pathname,
        search: next,
        ...(location.hash ? { hash: location.hash } : {}),
        replace: !open,
      });
    },
  };
};

export const GrantAccessDrawer = ({ members, memberIds, bulk = false, onClose, onProcessed }: {
  members: MemberWithProductIds[];
  memberIds?: string[];
  bulk?: boolean;
  onClose: () => void;
  onProcessed?: (id: string) => void;
}) => {
  const t = useTranslations();
  const products = useQuery(actions.products);
  const cache = useQueryClient();
  const grant = useMutation(actions.grantProductToMember);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const activeMembers = members.filter((member) => member.deletedAt === null);
  const [picked, setPicked] = useState<MemberWithProductIds | null>(null);
  const [productId, setProductId] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [completed, setCompleted] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const targets = memberIds ?? (picked ? [picked.id] : []);
  const skipped = bulk
    ? targets.filter((id) => members.find((member) => member.id === id)?.activeProductIds.includes(productId))
    : [];
  const remaining = targets.filter((id) => !completed.includes(id) && !skipped.includes(id));
  const total = completed.length + remaining.length;
  const resetForAnother = () => {
    setPicked(null);
    setProductId('');
    setExpiresAt('');
    setCompleted([]);
    setFailure(null);
    setFinished(false);
  };
  const submit = async () => {
    if (!productId || remaining.length === 0 || running) return;
    setRunning(true);
    setFailure(null);
    setFinished(false);
    try {
      for (const memberId of remaining) {
        if (!mountedRef.current) return;
        await grant.mutateAsync({ memberId, productId, expiresAt: expiresAt === '' ? null : new Date(expiresAt).toISOString() });
        if (mountedRef.current) setCompleted((ids) => [...ids, memberId]);
        onProcessed?.(memberId);
        await Promise.all([
          cache.invalidateQueries(actions.memberGrantsInvalidates(memberId)),
          cache.invalidateQueries(actions.membersInvalidates()),
        ]);
      }
      if (!mountedRef.current) return;
      if (bulk || (memberIds !== undefined && memberIds.length > 1)) {
        onClose();
      } else {
        setFinished(true);
      }
    } catch (error) {
      if (mountedRef.current) setFailure(error);
    } finally {
      if (mountedRef.current) setRunning(false);
    }
  };
  return (
    <Drawer anchor="right" open onClose={() => { if (!running) onClose(); }}>
      <Stack component="form" spacing="1.5rem" sx={{ p: '1.5rem', width: { xs: '100vw', sm: '28rem' }, maxWidth: '100vw' }} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <Typography variant="h2" component="h2">{t.members.grantProduct}</Typography>
        {finished ? (
          <Stack spacing="1rem" role="status">
            <Alert severity="success">{t.members.grantComplete}</Alert>
            <Stack direction="row" spacing="0.75rem">
              <Button variant="contained" onClick={resetForAnother}>{t.members.grantAnother}</Button>
              <Button onClick={onClose}>{t.common.close}</Button>
            </Stack>
          </Stack>
        ) : (
          <>
            {memberIds === undefined ? (
              <Autocomplete
                options={activeMembers}
                value={picked}
                disabled={running || completed.length > 0}
                getOptionLabel={(option) => `${option.displayName ?? option.email} · ${option.email}`}
                isOptionEqualToValue={(option, value) => option.id === value.id}
                onChange={(_event, value) => setPicked(value)}
                renderInput={(params) => <TextField {...params} label={t.sales.member} />}
              />
            ) : <Typography>{targets.filter((id) => !skipped.includes(id)).map((id) => members.find((member) => member.id === id)?.email ?? id).join(', ')}</Typography>}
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
            {skipped.length > 0 ? <Alert severity="info">{t.members.bulkSkipped({ count: skipped.length })}</Alert> : null}
            {failure !== null ? <Alert severity="error">{t.members.bulkStopped} {localizePanelError(failure, t)}</Alert> : null}
            <Stack direction="row" spacing="0.75rem">
              <Button type="submit" variant="contained" disabled={running || !products.isSuccess || !productId || remaining.length === 0}>{running ? t.members.granting : failure !== null ? t.common.retry : t.members.grant}</Button>
              <Button disabled={running} onClick={onClose}>{t.common.cancel}</Button>
            </Stack>
          </>
        )}
      </Stack>
    </Drawer>
  );
};
