import { useState, type FormEvent } from 'react';
import { Alert, Box, Button, TextField, Typography } from '@mui/material';
import { useMutation, useQuery } from '@tanstack/react-query';

import { actions } from '../../api.js';
import { AccountDialog } from '../../components/ui/AccountDialog.js';
import { localizeError, useTranslations } from '../../i18n/index.js';

export const RecentAuthenticationDialog = ({ onVerified, onClose, onSignInAgain, expectedEmail }: {
  onVerified: (factor: 'same-session' | 'passkey') => void;
  onClose: () => void;
  onSignInAgain: () => void;
  expectedEmail?: string;
}) => {
  const t = useTranslations();
  const me = useQuery({ ...actions.me, staleTime: 0, refetchOnMount: 'always' });
  const [proof, setProof] = useState('');
  const password = useMutation({ ...actions.verifyPassword, gcTime: 0, onSuccess: () => onVerified('same-session') });
  const totp = useMutation({ ...actions.verifyTotp, gcTime: 0, onSuccess: () => onVerified('same-session') });
  const passkey = useMutation({ ...actions.signInWithPasskey, gcTime: 0, onSuccess: () => onVerified('passkey') });
  const pending = password.isPending || totp.isPending || passkey.isPending;
  const account = me.isSuccess && !me.isFetching && (expectedEmail === undefined || me.data.email === expectedEmail) ? me.data : undefined;
  const factor = account?.twoFactorEnabled === true ? 'totp' : account?.hasPassword === true ? 'password' : null;
  const error = password.error ?? totp.error ?? passkey.error;
  const canSubmit = factor === 'totp' ? /^[0-9]{6}$/u.test(proof) : factor === 'password' && proof.length > 0;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || pending) return;
    passkey.reset();
    if (factor === 'totp') totp.mutate({ code: proof });
    else password.mutate({ password: proof });
    setProof('');
  };

  return (
    <AccountDialog open title={t.oauth.reauthTitle} pending={pending} onClose={onClose}>
      <Typography>{t.oauth.reauthDescription}</Typography>
      {me.isPending ? <Typography role="status">{t.common.loading}</Typography> : null}
      {error === null ? null : <Alert severity="error">{localizeError(error, t)}</Alert>}
      {factor === null ? null : (
        <Box component="form" onSubmit={submit} sx={{ display: 'grid', gap: 2 }}>
          <TextField
            label={factor === 'totp' ? t.oauth.totp : t.oauth.password}
            value={proof}
            onChange={(event) => setProof(event.target.value)}
            disabled={pending}
            type={factor === 'password' ? 'password' : 'text'}
            autoComplete={factor === 'totp' ? 'one-time-code' : 'current-password'}
            slotProps={{ htmlInput: factor === 'totp' ? { inputMode: 'numeric', maxLength: 6 } : {} }}
          />
          <Button type="submit" variant="contained" disabled={!canSubmit || pending}>{t.oauth.verify}</Button>
        </Box>
      )}
      {account === undefined ? null : (
        <Button variant="outlined" disabled={pending} onClick={() => {
          password.reset(); totp.reset(); setProof(''); passkey.mutate(undefined);
        }}>{t.auth.passkeyLink}</Button>
      )}
      <Button disabled={pending} onClick={onSignInAgain}>{t.oauth.signInAgain}</Button>
    </AccountDialog>
  );
};
