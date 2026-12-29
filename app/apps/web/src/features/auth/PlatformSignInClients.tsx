import { useState, type FormEvent } from 'react';
import { Alert, Box, Button, Chip, Divider, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { signInClientHostAttestationReasonSchema, signInClientIdSchema } from '#core/domain/index.js';

import { actions } from '../../api.js';
import { FocusCard } from '../../components/layout/FocusCard.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.js';
import { errorCodeOf, localizeError, useTranslations } from '../../i18n/index.js';
import { useOAuthTranslations } from '../../i18n/oauth.js';
import { loginPathWithReturnTo, PLATFORM_SIGN_IN_CLIENTS_PATH } from '../../lib/auth-return.js';
import { CardTitle } from '../../theme.js';
import { RecentAuthenticationDialog } from './RecentAuthenticationDialog.js';
import { activationErrorReason, requiresRecentAuthentication } from '../../lib/reauthentication-error.js';

type PendingClient = Awaited<ReturnType<typeof actions.signInClients.pending.queryFn>>['clients'][number];
type Decision = { kind: 'approve' | 'reject'; client: PendingClient };
type Operation = Decision | { kind: 'attest'; id: string; reason: string };

export const PendingSignInClientsList = ({ clients, onDecision }: { clients: PendingClient[]; onDecision: (decision: Decision) => void }) => {
  const oauth = useOAuthTranslations();
  return (
    <Stack data-testid="platform-sign-in-clients" spacing={2} divider={<Divider />}>
      {clients.length === 0 ? <Typography>{oauth.emptyPending}</Typography> : clients.map((client) => (
        <Stack key={client.id} spacing={1} component="article" sx={{ overflowWrap: 'anywhere' }}>
          <Typography variant="h2">{client.name}</Typography>
          <Typography variant="body2">{oauth.workspace}: {client.workspaceSlug}</Typography>
          <Typography variant="body2">{oauth.redirectHost}: <bdi>{client.redirectHost}</bdi></Typography>
          <Box><Chip size="small" variant="outlined" label={client.hostProofMethod === 'dns_txt' ? oauth.dnsProof : oauth.operatorProof} /></Box>
          <Box component="ul" sx={{ pl: 3, my: 0 }}>
            {client.redirectUris.map((uri) => <li key={uri}><Typography variant="body2" component="span" dir="ltr">{uri}</Typography></li>)}
          </Box>
          <Stack direction="row" useFlexGap spacing={1} sx={{ justifyContent: 'flex-end' }}>
            <Button variant="outlined" onClick={() => onDecision({ kind: 'reject', client })}>{oauth.reject}</Button>
            <Button variant="contained" onClick={() => onDecision({ kind: 'approve', client })}>{oauth.approve}</Button>
          </Stack>
        </Stack>
      ))}
    </Stack>
  );
};

export const PlatformSignInClients = () => {
  const t = useTranslations();
  const oauth = useOAuthTranslations();
  const tenants = useQuery({ ...actions.tenants, retry: false });
  const issuerOrigin = tenants.data?.oidcIssuerOrigin;
  const providerEnabled = tenants.data?.oidcProviderEnabled === true;
  if (providerEnabled && issuerOrigin === window.location.origin) return <PlatformActivationControls />;
  return (
    <FocusCard width="wide" eyebrow={oauth.operatorEyebrow}>
      <Stack spacing={2}>
        <CardTitle variant="h1">{t.tenant.signInClientApprovals}</CardTitle>
        {tenants.isPending ? <Typography role="status">{t.common.loading}</Typography> : tenants.isError
          ? errorCodeOf(tenants.error) === 'unauthorized'
            ? <Button href={loginPathWithReturnTo(PLATFORM_SIGN_IN_CLIENTS_PATH)}>{oauth.signInAgain}</Button>
            : <Alert severity="error">{localizeError(tenants.error, t)}</Alert>
          : <Alert severity="info">{providerEnabled ? oauth.approvalsAtIssuer : oauth.providerDisabled}</Alert>}
        {providerEnabled && issuerOrigin !== undefined
          ? <Button href={new URL(PLATFORM_SIGN_IN_CLIENTS_PATH, issuerOrigin).toString()}>{t.tenant.signInClientApprovals}</Button> : null}
        <Button href="/">{oauth.backToWorkspaces}</Button>
      </Stack>
    </FocusCard>
  );
};

const PlatformActivationControls = () => {
  const t = useTranslations();
  const oauth = useOAuthTranslations();
  const cache = useQueryClient();
  const [decision, setDecision] = useState<Decision | null>(null);
  const [challenge, setChallenge] = useState<{ returnTo: Decision | null } | null>(null);
  const [attestationOpen, setAttestationOpen] = useState(false);
  const [id, setId] = useState('');
  const [reason, setReason] = useState('');
  const pending = useQuery({ ...actions.signInClients.pending, retry: false, gcTime: 0, refetchOnMount: 'always' });
  const approve = useMutation(actions.signInClients.approve);
  const reject = useMutation(actions.signInClients.reject);
  const attest = useMutation(actions.signInClients.attest);
  const busy = approve.isPending || reject.isPending || attest.isPending;
  const error = approve.error ?? reject.error ?? attest.error;
  const refusal = activationErrorReason(error ?? pending.error);
  const message = refusal === 'provider_disabled' ? oauth.providerDisabled
    : refusal === 'self_approval_forbidden' ? oauth.selfApprovalForbidden
      : refusal === 'attestation_disabled' ? oauth.attestationDisabled
        : refusal === 'attestation_session_reused' ? oauth.attestationSessionReused
          : refusal === 'host_control_lost' ? oauth.dnsNotFound
            : refusal === 'challenge_expired' ? oauth.challengeExpired : localizeError(error ?? pending.error, t);
  const login = loginPathWithReturnTo(PLATFORM_SIGN_IN_CLIENTS_PATH);
  const parsedId = signInClientIdSchema.safeParse(id.trim());
  const parsedReason = signInClientHostAttestationReasonSchema.safeParse(reason);
  const reset = () => { approve.reset(); reject.reset(); attest.reset(); };
  const reload = () => cache.invalidateQueries(actions.signInClients.pendingInvalidates());
  const run = (operation: Operation) => {
    reset();
    const callbacks = {
      onSuccess: async () => {
        setDecision(null);
        if (operation.kind === 'attest') { setAttestationOpen(false); setId(''); setReason(''); }
        await reload();
      },
    };
    if (operation.kind === 'attest') attest.mutate({ id: operation.id, reason: operation.reason }, callbacks);
    else (operation.kind === 'approve' ? approve : reject).mutate(operation.client.id, callbacks);
  };
  const submitAttestation = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && parsedId.success && parsedReason.success) run({ kind: 'attest', id: parsedId.data, reason: parsedReason.data });
  };
  const requestProof = (returnTo: Decision | null) => { setDecision(null); setChallenge({ returnTo }); };

  return (
    <FocusCard width="wide" eyebrow={oauth.operatorEyebrow}>
      <Stack spacing={2}>
        <CardTitle variant="h1">{t.tenant.signInClientApprovals}</CardTitle>
        {pending.isPending ? <Typography role="status">{t.common.loading}</Typography> : null}
        {pending.isError ? requiresRecentAuthentication(pending.error)
          ? <Button onClick={() => requestProof(null)}>{oauth.reauthTitle}</Button>
          : errorCodeOf(pending.error) === 'unauthorized' ? <Button href={login}>{oauth.signInAgain}</Button>
            : <Alert severity="error">{message}</Alert> : null}
        {pending.isSuccess ? (
          <>
            <PendingSignInClientsList clients={pending.data.clients} onDecision={(next) => { reset(); setDecision(next); }} />
            {attestationOpen ? (
              <Stack component="form" spacing={2} onSubmit={submitAttestation}>
                <Typography>{oauth.attestDescription}</Typography>
                <TextField label={oauth.clientId} value={id} disabled={busy} onChange={(event) => setId(event.target.value)} required />
                <TextField label={oauth.attestReason} value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} multiline required slotProps={{ htmlInput: { minLength: 10, maxLength: 500 } }} />
                {attest.isError ? <Alert severity="error">{message}</Alert> : null}
                <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap' }}>
                  <Button type="submit" variant="contained" disabled={busy || !parsedId.success || !parsedReason.success}>{oauth.attest}</Button>
                  {requiresRecentAuthentication(attest.error) ? <Button onClick={() => requestProof(null)}>{oauth.reauthTitle}</Button> : null}
                  <Button disabled={busy} onClick={() => { setAttestationOpen(false); setId(''); setReason(''); attest.reset(); }}>{t.common.cancel}</Button>
                </Stack>
              </Stack>
            ) : <Button onClick={() => setAttestationOpen(true)}>{oauth.attest}</Button>}
          </>
        ) : null}
        <Button href="/">{oauth.backToWorkspaces}</Button>
      </Stack>
      {decision === null ? null : <ConfirmDialog open
        title={decision.kind === 'approve' ? oauth.approve : oauth.reject}
        body={<Stack spacing={1}>
          <Typography sx={{ overflowWrap: 'anywhere' }}>{decision.client.name} · {decision.client.redirectHost}</Typography>
          <Typography>{decision.kind === 'approve' ? oauth.approveDescription : oauth.rejectDescription}</Typography>
          {error === null ? null : <Alert severity="error">{message}</Alert>}
          {requiresRecentAuthentication(error) ? <Button onClick={() => requestProof(decision)}>{oauth.reauthTitle}</Button> : null}
        </Stack>}
        confirmLabel={decision.kind === 'approve' ? oauth.approve : oauth.reject} cancelLabel={t.common.cancel}
        pending={busy} confirmColor={decision.kind === 'approve' ? 'primary' : 'error'} confirmDisabled={requiresRecentAuthentication(error)}
        onConfirm={() => run(decision)} onClose={() => { reset(); setDecision(null); }} />}
      {challenge === null ? null : <RecentAuthenticationDialog onClose={() => setChallenge(null)}
        onSignInAgain={() => window.location.assign(login)}
        onVerified={(session) => {
          setChallenge(null);
          reset();
          if (challenge.returnTo !== null && session === 'same-session') setDecision(challenge.returnTo);
          else void reload();
        }} />}
    </FocusCard>
  );
};
