import { useState } from 'react';
import { z } from 'zod';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '#core/client/index.js';
import { createSubscriptionCancellationSchema, capabilitiesForPrincipal, type CancellationAttemptPublic, type CancellationPreview, type CancellationTiming, type CreateSubscriptionCancellation } from '#core/domain/index.js';
import { cancellationAttemptLines, cancellationHistoryLines, cancellationPreviewLines } from '#core/contract/index.js';
import { actions } from '../../../api.js';
import { useLanguage, useTranslations } from '../../../i18n/index.js';
import { usePanelContext } from '../panel-context.js';

const admissionFailure = (cause: unknown): 'in_progress' | 'state_changed' | 'rate_limited' | 'denied' | null => {
  if (!(cause instanceof ApiError)) return null;
  if (cause.appError.code === 'conflict') return z.object({ reason: z.literal('attempt_in_progress') }).safeParse(cause.appError.details).success ? 'in_progress' : 'state_changed';
  if (cause.appError.code === 'rate_limited') return 'rate_limited';
  return ['forbidden', 'unauthorized', 'validation', 'not_found'].includes(cause.appError.code) ? 'denied' : null;
};

const Attempt = ({ attempt }: { attempt: CancellationAttemptPublic }) => {
  const { language } = useLanguage();
  const { subscriptionCancellation: copy } = useTranslations();
  return <Stack useFlexGap spacing={0.5}>
    {cancellationAttemptLines(attempt, copy, language).map((line) => <Typography key={line} variant="caption" sx={{ overflowWrap: 'anywhere' }}>{line}</Typography>)}
  </Stack>;
};

export const SubscriptionCancellation = ({ subscriptionId }: { subscriptionId: string }) => {
  const { language } = useLanguage();
  const { subscriptionCancellation: copy } = useTranslations();
  const { tenant, emailVerified, impersonating } = usePanelContext();
  const canWrite = capabilitiesForPrincipal(tenant.staffRole ?? 'member').includes('order:refund') && emailVerified && !impersonating;
  const client = useQueryClient();
  const [before, setBefore] = useState<string>();
  const history = useQuery({ ...actions.subscriptionCancellationHistory(subscriptionId, before), refetchInterval: (query) => query.state.data?.attempts.some((attempt) => attempt.state === 'in_progress') ? 15_000 : false });
  const [open, setOpen] = useState(false);
  const [timing, setTiming] = useState<CancellationTiming>('now');
  const [kind, setKind] = useState<'cancel' | 'observe'>('cancel');
  const [preview, setPreview] = useState<CancellationPreview | null>(null);
  const [decision, setDecision] = useState<CreateSubscriptionCancellation | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [ambiguousPeriod, setAmbiguousPeriod] = useState(false);
  const [result, setResult] = useState<CancellationAttemptPublic | null>(null);
  const write = useMutation({ ...actions.createSubscriptionCancellation(), onSuccess: async (value) => {
    setResult(value.attempt); setPreview(value.preview); setDecision(null);
    await client.invalidateQueries(actions.subscriptionCancellationHistory(subscriptionId, before));
  }, onError: (cause) => {
    if (admissionFailure(cause) !== null) {
      setPreview(null); setDecision(null);
    }
  } });
  const check = async (choice: CancellationTiming | 'observe') => {
    const priorAttemptReference = result?.id ?? history.data?.attempts[0]?.id;
    if (choice === 'observe' && priorAttemptReference === undefined) return;
    const selection = choice === 'observe' ? { kind: 'observe' as const, priorAttemptReference: priorAttemptReference ?? '' } : { kind: 'cancel' as const, timing: choice };
    setKind(selection.kind); setOpen(true); setChecking(true); setCheckFailed(false); setAmbiguousPeriod(false); setPreview(null); setDecision(null); setResult(null); if (choice !== 'observe') setTiming(choice); write.reset();
    try {
      const current = await client.fetchQuery(actions.subscriptionCancelPreview(subscriptionId, selection));
      setPreview(current);
      const decision = createSubscriptionCancellationSchema.safeParse({ ...selection, requestKey: crypto.randomUUID(), expected: current.expected });
      setDecision(decision.success ? decision.data : null);
    } catch (cause) {
      setCheckFailed(true); setAmbiguousPeriod(cause instanceof ApiError && z.object({ diagnostic: z.literal('ambiguous_period') }).safeParse(cause.appError.details).success);
    }
    finally { setChecking(false); }
  };
  const submit = () => {
    if (decision !== null) write.mutate({ subscriptionId, decision });
  };
  const first = history.data?.attempts[0];
  const failure = admissionFailure(write.error);
  const writeError = failure === 'denied' ? copy.denied : failure === 'rate_limited' ? copy.rateLimited : failure === null ? copy.transportError : copy.states[failure];
  return <Stack useFlexGap spacing={1}>
    {canWrite ? <Button size="small" disabled={checking || write.isPending} onClick={() => void check('now')}>{copy.check}</Button> : null}
    {history.isError ? <Alert severity="error">{copy.error}</Alert> : null}
    {history.data === undefined ? null : cancellationHistoryLines(history.data, copy, language).map((line) => <Typography key={line} variant="caption">{line}</Typography>)}
    {first === undefined ? null : <Attempt attempt={first} />}
    {(history.data?.attempts.length ?? 0) > 1 || history.data?.nextCursor !== null && history.data?.nextCursor !== undefined || before !== undefined ? <details>
      <summary>{copy.history}</summary>
      <Stack useFlexGap spacing={1}>
        {history.data?.attempts.slice(1).map((attempt) => <Attempt key={attempt.id} attempt={attempt} />)}
        {history.data?.nextCursor ? <Button onClick={() => setBefore(history.data?.nextCursor ?? undefined)}>{copy.older}</Button> : null}
        {before === undefined ? null : <Button onClick={() => setBefore(undefined)}>{copy.newest}</Button>}
      </Stack>
    </details> : null}
    <Dialog open={open && canWrite} onClose={() => { if (!checking && !write.isPending) setOpen(false); }} fullWidth maxWidth="sm">
      <DialogTitle>{copy.title}</DialogTitle>
      <DialogContent>
        <Stack useFlexGap spacing={1.5}>
          <Stack direction="row" useFlexGap spacing={1}>
            <Button disabled={checking || write.isPending} variant={kind === 'cancel' && timing === 'now' ? 'contained' : 'outlined'} onClick={() => void check('now')}>{copy.now}</Button>
            <Button disabled={checking || write.isPending} variant={kind === 'cancel' && timing === 'period_end' ? 'contained' : 'outlined'} onClick={() => void check('period_end')}>{copy.period_end}</Button>
            {result !== null || history.data?.attempts[0] !== undefined ? <Button variant={kind === 'observe' ? 'contained' : 'outlined'} disabled={checking || write.isPending} onClick={() => void check('observe')}>{copy.observe}</Button> : null}
          </Stack>
          {checkFailed ? <Alert severity="error">{ambiguousPeriod ? copy.ambiguousPeriod : copy.error}</Alert> : null}
          {preview === null ? null : cancellationPreviewLines(preview, copy, language).map((line) => <Typography key={line} variant="body2">{line}</Typography>)}
          {result === null ? null : <Attempt attempt={result} />}
          {write.isError ? <Alert severity="warning">{writeError}</Alert> : null}
          {write.isError && decision !== null ? <Button disabled={write.isPending} onClick={submit}>{copy.redeliver}</Button> : null}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={checking || write.isPending} onClick={() => setOpen(false)}>{copy.close}</Button>
        {result !== null || checkFailed || write.isError && failure !== null ? <Button disabled={checking || write.isPending} onClick={() => void check(kind === 'observe' ? 'observe' : timing)}>{copy.retry}</Button> : null}
        {preview !== null && decision !== null && !write.isError ? <Button disabled={checking || write.isPending || !preview.eligible} onClick={submit}>{preview.kind === 'observe' ? copy.recordObservation : copy.confirm}</Button> : null}
      </DialogActions>
    </Dialog>
  </Stack>;
};
