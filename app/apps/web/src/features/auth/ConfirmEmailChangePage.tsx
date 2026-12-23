import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Stack } from '@mui/material';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';

import { EMAIL_CHANGE_TOKEN_TTL_MS, emailChangeTokenSchema } from '#core/domain/index.js';

import { actions } from '../../api.js';
import { errorCodeOf, localizeError, reasonOf, useTranslations, type Messages } from '../../i18n/index.js';
import { AuthAccentLink, AuthLead, AuthSecondaryAction, AuthTitle } from './auth-chrome.js';
import { AuthShell } from './AuthShell.js';

const LINK_MINUTES = EMAIL_CHANGE_TOKEN_TTL_MS / 60_000;

type Outcome = 'invalid' | 'expired' | 'taken' | 'changed';

const OUTCOME_TEST_IDS = {
  changed: 'email-change-success',
  expired: 'email-change-expired',
  taken: 'email-change-taken',
  invalid: 'email-change-invalid',
} as const satisfies Record<Outcome, string>;

const outcomeCopy = (outcome: Outcome, t: Messages): { title: string; body: string } => {
  const copy = t.confirmEmailChange;
  switch (outcome) {
    case 'changed': return { title: copy.successTitle, body: copy.successBody };
    case 'expired': return { title: copy.expiredTitle, body: copy.expiredBody({ minutes: LINK_MINUTES }) };
    case 'taken': return { title: copy.takenTitle, body: copy.takenBody };
    case 'invalid': return { title: copy.invalidTitle, body: copy.invalidBody };
  }
};

const takeTokenFromFragment = (): string | null => {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
  if (window.location.hash !== '') {
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
  }
  return emailChangeTokenSchema.safeParse(token).success ? token : null;
};

const outcomeOf = (error: unknown): Outcome | null => {
  const code = errorCodeOf(error);
  if (code === 'not_found') return reasonOf(error) === 'expired' ? 'expired' : 'invalid';
  if (code === 'conflict') return 'taken';
  return null;
};

export const ConfirmEmailChangePage = () => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [token] = useState(takeTokenFromFragment);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const confirm = useMutation({
    ...actions.confirmAccountEmailChange,
    onSuccess: () => {
      queryClient.clear();
    },
  });

  const outcome: Outcome | null = token === null
    ? 'invalid'
    : confirm.isSuccess ? 'changed' : outcomeOf(confirm.error);

  useEffect(() => {
    if (outcome !== null) titleRef.current?.focus();
  }, [outcome]);

  const footer = outcome === 'changed' ? null : (
    <AuthSecondaryAction component="p">
      <AuthAccentLink standalone component={Link} to="/account?tab=security">
        {t.confirmEmailChange.backToAccount}
      </AuthAccentLink>
    </AuthSecondaryAction>
  );

  const finished = (finishedOutcome: Outcome) => {
    const { title, body } = outcomeCopy(finishedOutcome, t);
    return (
      <Stack useFlexGap spacing="1rem" data-testid={OUTCOME_TEST_IDS[finishedOutcome]}>
        <Box>
          <AuthTitle variant="h1" ref={titleRef} tabIndex={-1}>{title}</AuthTitle>
          <AuthLead component="p">{body}</AuthLead>
        </Box>
        {finishedOutcome === 'changed' ? (
          <Button component={Link} to="/login" variant="contained" fullWidth>
            {t.confirmEmailChange.goToLogin}
          </Button>
        ) : null}
      </Stack>
    );
  };

  return (
    <AuthShell title={t.confirmEmailChange.title} footer={footer}>
      {outcome !== null ? finished(outcome) : (
        <Stack useFlexGap spacing="1rem">
          <Box>
            <AuthTitle variant="h1">{t.confirmEmailChange.title}</AuthTitle>
            <AuthLead component="p">{t.confirmEmailChange.intro}</AuthLead>
          </Box>
          <Button
            variant="contained"
            fullWidth
            data-testid="email-change-confirm"
            disabled={confirm.isPending}
            onClick={() => { if (token !== null) confirm.mutate({ token }); }}
          >
            {confirm.isPending ? t.confirmEmailChange.submitPending : t.confirmEmailChange.submitIdle}
          </Button>
          {confirm.isError ? <Alert severity="error">{localizeError(confirm.error, t)}</Alert> : null}
        </Stack>
      )}
    </AuthShell>
  );
};
