import { useState } from 'react';
import { Alert, Box, Button, Chip, Divider, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { SignInClientPublic } from '#core/domain/index.js';

import { signInClientActions } from '../../../api.sign-in-clients.js';
import { SectionCard } from '../../../components/layout/index.js';
import { localizeError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { useOAuthTranslations } from '../../../i18n/oauth.js';
import { activationErrorReason } from '../../../lib/reauthentication-error.js';

type Challenge = { txtName: string; txtValue: string; expiresAt: string };

export const SignInClientActivationView = ({ client, challenge, busy = false, onRequest, onCheck }: {
  client: SignInClientPublic;
  challenge: Challenge | null;
  busy?: boolean;
  onRequest: () => void;
  onCheck: () => void;
}) => {
  const oauth = useOAuthTranslations();
  const { language } = useLanguage();
  const needsProof = client.state === 'pending_activation' && client.hostVerifiedAt === null;
  const canReplaceProof = client.state === 'pending_activation' && client.hostProofMethod === 'dns_txt';
  const status = client.state === 'pending_activation' && !needsProof ? 'awaitingApproval' : client.state;
  return (
    <Stack spacing={1.5} data-testid="sign-in-client-activation" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <Typography variant="h3">{client.name ?? client.redirectHost}</Typography>
        <Chip size="small" variant="outlined" color={client.state === 'active' ? 'success' : 'default'} label={oauth.activationStatus[status]} />
      </Stack>
      <Typography variant="body2" dir="ltr">{client.redirectHost}</Typography>
      {client.state !== 'pending_activation' ? null : <Typography variant="body2">{oauth.clientId}: <code>{client.id}</code></Typography>}
      {needsProof && challenge !== null ? (
        <Alert severity="info">
          <Typography>{oauth.txtInstruction}</Typography>
          <Box component="dl" sx={{ mb: 0, '& dd': { m: 0, mb: 0.5 } }}>
            <dt>{oauth.txtName}</dt><dd><code>{challenge.txtName}</code></dd>
            <dt>{oauth.txtValue}</dt><dd><code>{challenge.txtValue}</code></dd>
            <dt>{oauth.txtExpiry}</dt><dd><time dateTime={challenge.expiresAt}>{new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(challenge.expiresAt))}</time></dd>
          </Box>
        </Alert>
      ) : null}
      {needsProof || canReplaceProof ? (
        <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap' }}>
          <Button disabled={busy} variant="outlined" onClick={onRequest}>{challenge === null && !canReplaceProof ? oauth.requestActivation : oauth.replaceChallenge}</Button>
          {needsProof ? <Button disabled={busy} variant="outlined" onClick={onCheck}>{oauth.checkDns}</Button> : null}
        </Stack>
      ) : null}
    </Stack>
  );
};

const ActivationItem = ({ client, tenantId }: { client: SignInClientPublic; tenantId: string }) => {
  const t = useTranslations();
  const oauth = useOAuthTranslations();
  const cache = useQueryClient();
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const request = useMutation({ ...signInClientActions.requestActivation, gcTime: 0 });
  const check = useMutation({ ...signInClientActions.checkActivation, gcTime: 0 });
  const error = request.error ?? check.error;
  const reason = activationErrorReason(error);
  const message = reason === 'host_control_lost' ? oauth.dnsNotFound
    : reason === 'challenge_expired' ? oauth.challengeExpired
      : reason === 'provider_disabled' ? oauth.providerDisabled : localizeError(error, t);
  return (
    <Stack spacing={1}>
      <SignInClientActivationView client={client} challenge={challenge} busy={request.isPending || check.isPending}
        onRequest={() => {
          check.reset();
          request.mutate(client.id, { onSuccess: (value) => {
            setChallenge(value);
            request.reset();
            void cache.invalidateQueries(signInClientActions.workspaceInvalidates(tenantId));
          } });
        }}
        onCheck={() => {
          request.reset();
          check.mutate(client.id, { onSuccess: () => {
            setChallenge(null);
            void cache.invalidateQueries(signInClientActions.workspaceInvalidates(tenantId));
          } });
        }} />
      {error === null ? null : <Alert severity="error">{message}</Alert>}
    </Stack>
  );
};

const ActivationList = ({ tenantId }: { tenantId: string }) => {
  const t = useTranslations();
  const oauth = useOAuthTranslations();
  const [cursors, setCursors] = useState<string[]>([]);
  const listing = useQuery(signInClientActions.workspace(tenantId, cursors.at(-1)));
  if (listing.isPending) return <Typography role="status">{t.common.loading}</Typography>;
  if (listing.isError) return <Alert severity="error">{localizeError(listing.error, t)}</Alert>;
  const { clients, nextCursor } = listing.data;
  return (
    <Stack spacing={2} divider={<Divider />}>
      {clients.length === 0 ? <Typography>{oauth.noClients}</Typography> : clients.map((client) => (
        <ActivationItem key={client.id} client={client} tenantId={tenantId} />
      ))}
      {cursors.length === 0 && nextCursor === null ? null : <Stack direction="row" spacing={1}>
        <Button disabled={cursors.length === 0} onClick={() => setCursors((pages) => pages.slice(0, -1))}>{oauth.previous}</Button>
        <Button disabled={nextCursor === null} onClick={() => { if (nextCursor !== null) setCursors((pages) => [...pages, nextCursor]); }}>{oauth.next}</Button>
      </Stack>}
    </Stack>
  );
};

export const SignInClientsPanel = ({ tenantId }: { tenantId: string }) => {
  const oauth = useOAuthTranslations();
  const [open, setOpen] = useState(false);
  return (
    <SectionCard title={oauth.workspaceClients}>
      {open ? <ActivationList tenantId={tenantId} /> : <Button onClick={() => setOpen(true)}>{oauth.manageClients}</Button>}
    </SectionCard>
  );
};
