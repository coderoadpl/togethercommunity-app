import { useEffect, useRef, type Ref } from 'react';
import { Alert, Box, Button, Divider, Stack, Typography } from '@mui/material';
import type { OAuth2ConsentDecision, OAuth2ConsentRequest } from '#core/contract/oauth2.js';
import type { OAuth2Error } from '#core/domain/oauth2.js';

import { FocusCard } from '../../components/layout/FocusCard.js';
import { useOAuthTranslations } from '../../i18n/oauth.js';
import { CardTitle } from '../../theme.js';

type ConsentDisplay = Pick<OAuth2ConsentRequest, 'clientName' | 'redirectHost' | 'workspaceName' | 'email' | 'scopes'>;

export const OAuthConsentView = ({ request, busy = false, failed = false, confirmed = false, titleRef, onDecision, onSwitch }: {
  request: ConsentDisplay;
  busy?: boolean;
  failed?: boolean;
  confirmed?: boolean;
  titleRef?: Ref<HTMLHeadingElement>;
  onDecision: (decision: OAuth2ConsentDecision) => void;
  onSwitch: () => void;
}) => {
  const oauth = useOAuthTranslations();
  const confirmation = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (confirmed) confirmation.current?.focus();
  }, [confirmed]);
  return (
    <FocusCard eyebrow={oauth.eyebrow} data-testid="oauth-consent">
      <Stack spacing={2}>
        <CardTitle ref={titleRef} tabIndex={-1} variant="h1" sx={{ overflowWrap: 'anywhere' }}>{oauth.requestTitle({ name: request.clientName })}</CardTitle>
        <Box component="dl" sx={{ m: 0, overflowWrap: 'anywhere', '& dd': { m: 0, mb: 1 } }}>
          <Typography component="dt" variant="caption" color="text.secondary">{oauth.redirectHost}</Typography>
          <Typography component="dd" dir="ltr">{request.redirectHost}</Typography>
          <Typography component="dt" variant="caption" color="text.secondary">{oauth.workspace}</Typography>
          <Typography component="dd">{request.workspaceName}</Typography>
        </Box>
        <Divider />
        <Box>
          <Typography variant="subtitle1" component="h2">{oauth.disclosureTitle}</Typography>
          <Box component="ul" sx={{ mt: 1, mb: 0, pl: 3 }}>
            <li>{oauth.disclosureId}</li>
            {request.scopes.includes('profile') ? <li>{oauth.disclosureProfile}</li> : null}
            {request.scopes.includes('email') ? <li>{oauth.disclosureEmail}</li> : null}
          </Box>
        </Box>
        <Divider />
        <Box sx={{ overflowWrap: 'anywhere' }}>
          <Typography variant="caption" color="text.secondary">{oauth.signedInAs}</Typography>
          <Typography>{request.email}</Typography>
          <Button disabled={busy} onClick={onSwitch} sx={{ mt: 0.5 }}>{oauth.switchAccount}</Button>
        </Box>
        {failed ? <Alert severity="error">{oauth.actionFailed}</Alert> : null}
        {confirmed ? <Alert ref={confirmation} tabIndex={-1} severity="info">{oauth.identityConfirmed}</Alert> : null}
        <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
          <Button disabled={busy} variant="outlined" onClick={() => onDecision('deny')}>{oauth.deny}</Button>
          <Button disabled={busy} variant="contained" onClick={() => onDecision('allow')}>{oauth.allow}</Button>
        </Stack>
      </Stack>
    </FocusCard>
  );
};

export const OAuthErrorView = ({ code, redirectTo = null, returnAction }: {
  code: OAuth2Error;
  redirectTo?: string | null;
  returnAction?: { onClick: () => void; disabled?: boolean; failed?: boolean };
}) => {
  const oauth = useOAuthTranslations();
  return (
    <FocusCard eyebrow={oauth.eyebrow} data-testid="oauth-error">
      <CardTitle variant="h1">{oauth.errorTitle}</CardTitle>
      <Typography component="p" role="alert" sx={{ mt: 2, overflowWrap: 'anywhere' }}><code>{code}</code></Typography>
      {code !== 'access_denied' || (redirectTo === null && returnAction === undefined) ? null : (
        <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
          <Typography>{oauth.consentDeniedDescription}</Typography>
          {returnAction?.failed ? <Alert severity="error">{oauth.actionFailed}</Alert> : null}
          {redirectTo === null
            ? <Button variant="contained" disabled={returnAction?.disabled} onClick={returnAction?.onClick}>{oauth.continueToClient}</Button>
            : <Button variant="contained" href={redirectTo} rel="noreferrer">{oauth.continueToClient}</Button>}
        </Stack>
      )}
    </FocusCard>
  );
};
