import { useEffect, useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  FormControl,
  FormHelperText,
  FormLabel,
  OutlinedInput,
  Typography,
} from '@mui/material';

import { EMAIL_CHANGE_TOKEN_TTL_MS } from '#core/domain/index.js';

import { errorCodeOf, localizeError, reasonOf, useTranslations } from '../../i18n/index.js';
import type { Messages } from '../../i18n/index.js';
import { AccountDialog } from '../../components/ui/AccountDialog.js';

const LINK_MINUTES = EMAIL_CHANGE_TOKEN_TTL_MS / 60_000;
const NEW_EMAIL_ERROR_ID = 'change-email-new-error';
const PASSWORD_ERROR_ID = 'change-email-password-error';
const PASSWORD_HINT_ID = 'change-email-password-hint';

type FieldError = { field: 'newEmail' | 'password'; message: string };

const changeEmailFieldError = (error: unknown, t: Messages): FieldError | null => {
  if (errorCodeOf(error) === 'invalid_credentials') return { field: 'password', message: t.changeEmail.invalidPassword };
  if (errorCodeOf(error) !== 'validation') return null;
  const reason = reasonOf(error);
  if (reason === 'same_address') return { field: 'newEmail', message: t.changeEmail.sameAddress };
  if (reason === 'password_required') return { field: 'password', message: t.changeEmail.passwordRequiredNotice };
  return { field: 'newEmail', message: t.changeEmail.invalidEmail };
};

interface ChangeEmailFormProps {
  hasPassword: boolean;
  pending: boolean;
  sentTo: string | null;
  error: Error | null;
  onSubmit(input: { newEmail: string; password: string }): void;
}

export const ChangeEmailForm = ({ hasPassword, pending, sentTo, error, onSubmit }: ChangeEmailFormProps) => {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (sentTo !== null) {
      setOpen(false);
      setNewEmail('');
      setPassword('');
    }
  }, [sentTo]);

  const close = () => {
    setOpen(false);
    setNewEmail('');
    setPassword('');
    setSubmitted(false);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    onSubmit({ newEmail, password });
  };

  const shownError = submitted ? error : null;
  const fieldError = shownError === null ? null : changeEmailFieldError(shownError, t);
  const newEmailError = fieldError?.field === 'newEmail' ? fieldError.message : null;
  const passwordError = fieldError?.field === 'password' ? fieldError.message : null;
  const remoteError = shownError !== null && fieldError === null ? localizeError(shownError, t) : null;

  if (!hasPassword) {
    return <Typography variant="body2" data-testid="change-email-password-required">{t.changeEmail.passwordRequiredNotice}</Typography>;
  }

  return <>
    <Box>
      <Button variant="outlined" data-testid="change-email-open" onClick={() => { setSubmitted(false); setOpen(true); }}>
        {t.changeEmail.openButton}
      </Button>
    </Box>
    {sentTo === null ? null : (
      <Alert severity="info" role="status" data-testid="change-email-sent">
        <Typography component="h3" variant="subtitle2">{t.changeEmail.sentTitle}</Typography>
        <Typography variant="body2">{t.changeEmail.sentBody({ email: sentTo, minutes: LINK_MINUTES })}</Typography>
      </Alert>
    )}
    <AccountDialog open={open} title={t.changeEmail.heading} pending={pending} onClose={close}>
      <Box component="form" onSubmit={submit} sx={{ display: 'grid', gap: '0.8rem' }}>
        <Typography variant="body2">{t.changeEmail.intro}</Typography>
        <FormControl fullWidth error={newEmailError !== null}>
          <FormLabel htmlFor="change-email-new">{t.changeEmail.newEmailLabel}</FormLabel>
          <OutlinedInput
            id="change-email-new"
            type="email"
            autoFocus
            value={newEmail}
            onChange={(event) => { setNewEmail(event.target.value); setSubmitted(false); }}
            autoComplete="email"
            inputProps={{
              'data-testid': 'change-email-new',
              'aria-describedby': newEmailError === null ? undefined : NEW_EMAIL_ERROR_ID,
              'aria-invalid': newEmailError !== null,
            }}
            required
          />
          {newEmailError === null ? null : <FormHelperText id={NEW_EMAIL_ERROR_ID} role="alert">{newEmailError}</FormHelperText>}
        </FormControl>
        <FormControl fullWidth error={passwordError !== null}>
          <FormLabel htmlFor="change-email-password">{t.changeEmail.passwordLabel}</FormLabel>
          <OutlinedInput
            id="change-email-password"
            type="password"
            value={password}
            onChange={(event) => { setPassword(event.target.value); setSubmitted(false); }}
            autoComplete="current-password"
            inputProps={{
              'data-testid': 'change-email-password',
              'aria-describedby': passwordError === null ? PASSWORD_HINT_ID : `${PASSWORD_HINT_ID} ${PASSWORD_ERROR_ID}`,
              'aria-invalid': passwordError !== null,
            }}
            required
          />
          <FormHelperText id={PASSWORD_HINT_ID} error={false}>{t.changeEmail.passwordHint}</FormHelperText>
          {passwordError === null ? null : <FormHelperText id={PASSWORD_ERROR_ID} role="alert">{passwordError}</FormHelperText>}
        </FormControl>
        <Box>
          <Button type="submit" variant="contained" data-testid="change-email-submit" disabled={pending}>
            {pending ? t.changeEmail.submitPending : t.changeEmail.submitIdle}
          </Button>
        </Box>
        {remoteError === null ? null : <Alert severity="error" data-testid="change-email-remote-error">{remoteError}</Alert>}
      </Box>
    </AccountDialog>
  </>;
};
