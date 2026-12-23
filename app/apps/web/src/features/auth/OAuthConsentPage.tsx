import { useEffect, useRef, useState } from 'react';
import { Button, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from '@tanstack/react-router';

import { oauth2ConsentDecisionOutputSchema, oauth2ConsentRequestIdSchema, type OAuth2ConsentDecision } from '#core/contract/oauth2.js';

import { actions } from '../../api.js';
import { FocusCard } from '../../components/layout/FocusCard.js';
import { OAuthConsentView, OAuthErrorView } from './OAuthConsentView.js';
import { RecentAuthenticationDialog } from './RecentAuthenticationDialog.js';
import { requiresRecentAuthentication } from '../../lib/reauthentication-error.js';
import { errorCodeOf, errorDetailsOf, useTranslations } from '../../i18n/index.js';
import { useOAuthTranslations } from '../../i18n/oauth.js';
import { loginPathWithReturnTo, OAUTH2_CONSENT_PATH, safeReturnTo } from '../../lib/auth-return.js';
import { CardTitle } from '../../theme.js';

const navigateTo = (url: string) => window.location.assign(url);

export const OAuthConsentPage = ({ navigate = navigateTo }: { navigate?: (url: string) => void } = {}) => {
  const search = useLocation({ select: (location) => location.searchStr });
  const ids = new URLSearchParams(search).getAll('request');
  const id = oauth2ConsentRequestIdSchema.safeParse(ids.length === 1 ? ids[0] : null);
  return <><meta name="referrer" content="same-origin" />{id.success ? <ConsentRequest key={id.data} id={id.data} navigate={navigate} /> : <OAuthErrorView code="invalid_request" />}</>;
};

const denialRedirect = (error: unknown) => {
  if (errorCodeOf(error) !== 'forbidden') return null;
  const result = oauth2ConsentDecisionOutputSchema.safeParse(errorDetailsOf(error));
  return result.success ? result.data.redirectTo : null;
};

const ConsentRequest = ({ id, navigate }: { id: string; navigate: (url: string) => void }) => {
  const t = useTranslations();
  const oauth = useOAuthTranslations();
  const cache = useQueryClient();
  const request = useQuery({ ...actions.signInClients.consent(id), retry: false, gcTime: 0, refetchOnWindowFocus: false });
  const [stepUp, setStepUp] = useState(false);
  const [verified, setVerified] = useState(false);
  const [restart, setRestart] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [dismissals, setDismissals] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const decide = useMutation({ ...actions.signInClients.decide, gcTime: 0 });
  const signOut = useMutation(actions.signOut);
  const login = loginPathWithReturnTo(`${OAUTH2_CONSENT_PATH}?${new URLSearchParams({ request: id }).toString()}`);
  const restartTo = safeReturnTo(request.data?.restartTo ?? null);
  useEffect(() => {
    if (dismissals > 0) title.current?.focus();
  }, [dismissals]);

  const leave = (redirectTo: string) => {
    setLeaving(true);
    navigate(redirectTo);
  };
  const submit = (decision: OAuth2ConsentDecision, { retried = false, returnToClient = false } = {}) => {
    decide.mutate({ id, decision }, {
      onSuccess: ({ redirectTo }) => leave(redirectTo),
      onError: (error) => {
        const redirectTo = denialRedirect(error);
        if (returnToClient && redirectTo !== null) leave(redirectTo);
        else if (requiresRecentAuthentication(error)) {
          if (retried || returnToClient) setRestart(true);
          else setStepUp(true);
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
        cache.clear();
        leave(restartTo);
      },
    });
  };

  if (request.isPending) return <FocusCard eyebrow={oauth.eyebrow}><Typography role="status">{t.common.loading}</Typography></FocusCard>;
  if (restart) {
    return (
      <FocusCard eyebrow={oauth.eyebrow} data-testid="oauth-restart">
        <Stack spacing={2}>
          <CardTitle variant="h1">{oauth.restartTitle}</CardTitle>
          <Typography>{oauth.restartDescription}</Typography>
          {restartTo === null ? null : <Button variant="contained" href={restartTo} rel="noreferrer">{oauth.restart}</Button>}
        </Stack>
      </FocusCard>
    );
  }
  if (request.isError) {
    if (errorCodeOf(request.error) === 'unauthorized') {
      return <FocusCard eyebrow={oauth.eyebrow}><Button href={login}>{oauth.signInAgain}</Button></FocusCard>;
    }
    if (errorCodeOf(request.error) === 'forbidden') {
      const redirectTo = denialRedirect(request.error);
      if (redirectTo !== null) return <OAuthErrorView code="access_denied" redirectTo={redirectTo} />;
      return <OAuthErrorView code="access_denied" returnAction={{
        onClick: () => submit('deny', { returnToClient: true }),
        disabled: decide.isPending || leaving, failed: decide.isError && !leaving,
      }} />;
    }
    return <OAuthErrorView code="invalid_request" />;
  }
  const redirectTo = denialRedirect(decide.error);
  if (redirectTo !== null) return <OAuthErrorView code="access_denied" redirectTo={redirectTo} />;
  return (
    <>
      <OAuthConsentView request={request.data} busy={decide.isPending || signOut.isPending || leaving || stepUp}
        failed={decide.isError && !requiresRecentAuthentication(decide.error) || signOut.isError}
        confirmed={verified && decide.isIdle} titleRef={title}
        onDecision={(decision) => submit(decision, { retried: verified })} onSwitch={switchAccount} />
      {stepUp ? <RecentAuthenticationDialog expectedEmail={request.data.email}
        onClose={() => { setStepUp(false); setDismissals((count) => count + 1); }}
        onSignInAgain={() => { setStepUp(false); switchAccount(); }}
        onVerified={(session) => {
          setStepUp(false);
          if (session === 'new-session') setRestart(true);
          else {
            decide.reset();
            setVerified(true);
          }
        }} /> : null}
    </>
  );
};
