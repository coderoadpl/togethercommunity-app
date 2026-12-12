import { useState } from 'react';
import { Button, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from '@tanstack/react-router';

import { OAUTH2_CONSENT_PATH, oauth2ConsentDecisionOutputSchema, oauth2ConsentRequestIdSchema, type OAuth2ConsentDecision } from '#core/contract/oauth2.js';

import { actions } from '../../api.js';
import { FocusCard } from '../../components/layout/FocusCard.js';
import { OAuthConsentView, OAuthErrorView } from './OAuthConsentView.js';
import { RecentAuthenticationDialog } from './RecentAuthenticationDialog.js';
import { requiresRecentAuthentication } from '../../lib/reauthentication-error.js';
import { errorCodeOf, errorDetailsOf, useTranslations } from '../../i18n/index.js';
import { loginPathWithReturnTo, safeReturnTo } from '../../lib/auth-return.js';
import { CardTitle } from '../../theme.js';

export const OAuthConsentPage = () => {
  const search = useLocation({ select: (location) => location.searchStr });
  const ids = new URLSearchParams(search).getAll('request');
  const id = oauth2ConsentRequestIdSchema.safeParse(ids.length === 1 ? ids[0] : null);
  return <><meta name="referrer" content="same-origin" />{id.success ? <ConsentRequest key={id.data} id={id.data} /> : <OAuthErrorView code="invalid_request" />}</>;
};

const denialRedirect = (error: unknown) => {
  if (errorCodeOf(error) !== 'forbidden') return null;
  const result = oauth2ConsentDecisionOutputSchema.safeParse(errorDetailsOf(error));
  return result.success ? result.data.redirectTo : null;
};

const ConsentRequest = ({ id }: { id: string }) => {
  const t = useTranslations();
  const cache = useQueryClient();
  const request = useQuery({ ...actions.signInClients.consent(id), retry: false, gcTime: 0, refetchOnWindowFocus: false });
  const [stepUp, setStepUp] = useState<OAuth2ConsentDecision | null>(null);
  const [restart, setRestart] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const decide = useMutation({ ...actions.signInClients.decide, gcTime: 0 });
  const signOut = useMutation(actions.signOut);
  const login = loginPathWithReturnTo(`${OAUTH2_CONSENT_PATH}?${new URLSearchParams({ request: id }).toString()}`);
  const restartTo = safeReturnTo(request.data?.restartTo ?? null);

  const submit = (decision: OAuth2ConsentDecision, retried = false) => {
    decide.mutate({ id, decision }, {
      onSuccess: ({ redirectTo }) => { setLeaving(true); window.location.assign(redirectTo); },
      onError: (error) => {
        if (requiresRecentAuthentication(error)) {
          if (retried) setRestart(true);
          else setStepUp(decision);
        } else if (['not_found', 'unauthorized'].includes(errorCodeOf(error) ?? '')) {
          setRestart(true);
        }
      },
    });
  };
  const switchAccount = () => {
    if (restartTo === null) return;
    signOut.mutate(undefined, {
      onSuccess: () => {
        setLeaving(true);
        cache.clear();
        window.location.assign(restartTo);
      },
    });
  };

  if (request.isPending) return <FocusCard eyebrow={t.oauth.eyebrow}><Typography role="status">{t.common.loading}</Typography></FocusCard>;
  if (request.isError) {
    if (errorCodeOf(request.error) === 'unauthorized') {
      return <FocusCard eyebrow={t.oauth.eyebrow}><Button href={login}>{t.oauth.signInAgain}</Button></FocusCard>;
    }
    return <OAuthErrorView code={errorCodeOf(request.error) === 'forbidden' ? 'access_denied' : 'invalid_request'} redirectTo={denialRedirect(request.error)} />;
  }
  const redirectTo = denialRedirect(decide.error);
  if (redirectTo !== null) return <OAuthErrorView code="access_denied" redirectTo={redirectTo} />;
  if (restart) {
    return (
      <FocusCard eyebrow={t.oauth.eyebrow} data-testid="oauth-restart">
        <Stack spacing={2}>
          <CardTitle variant="h1">{t.oauth.restartTitle}</CardTitle>
          <Typography>{t.oauth.restartDescription}</Typography>
          {restartTo === null ? null : <Button variant="contained" href={restartTo} rel="noreferrer">{t.oauth.restart}</Button>}
        </Stack>
      </FocusCard>
    );
  }
  return (
    <>
      <OAuthConsentView request={request.data} busy={decide.isPending || signOut.isPending || leaving || stepUp !== null}
        failed={decide.isError && !requiresRecentAuthentication(decide.error) || signOut.isError}
        onDecision={submit} onSwitch={switchAccount} />
      {stepUp === null ? null : <RecentAuthenticationDialog expectedEmail={request.data.email} onClose={() => setStepUp(null)}
        onSignInAgain={() => { setStepUp(null); switchAccount(); }}
        onVerified={(session) => {
          setStepUp(null);
          if (session === 'new-session') setRestart(true);
          else submit(stepUp, true);
        }} />}
    </>
  );
};
