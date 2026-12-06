import { Alert, Button, Stack, TextField } from '@mui/material';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { ApiError, timelineReplacementRevision, type BuyerTimelineConfirmation, type BuyerTimelineScope } from '#core/client/index.js';

import { actions } from '../../../api.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';

type BuyerNoteComposerProps = {
  scope: BuyerTimelineScope;
  scopeId: string;
  confirmSubmission: () => BuyerTimelineConfirmation | undefined;
  onSaved: () => void;
  onRevisionChanged: (confirmation: BuyerTimelineConfirmation, revision: string) => void;
  onOwnerErased: (confirmation: BuyerTimelineConfirmation) => void;
};

const ownerErased = (error: unknown) => error instanceof ApiError && error.appError.code === 'buyer_owner_erased';

export const BuyerNoteComposer = ({ scope, scopeId, confirmSubmission, onSaved, onRevisionChanged, onOwnerErased }: BuyerNoteComposerProps) => {
  const t = useTranslations();
  const [body, setBody] = useState('');
  const note = useMutation({ ...actions.addBuyerNote(scope, scopeId), retry: false });
  const text = body.trim();
  return <Stack component="form" spacing={1} onSubmit={(event) => {
    event.preventDefault();
    if (text.length === 0 || note.isPending) return;
    const submitted = confirmSubmission();
    if (submitted === undefined) return;
    note.mutate({ ownerRevision: submitted.revision, body: text }, {
      onSuccess: () => { setBody(''); onSaved(); },
      onError: (error) => {
        if (ownerErased(error)) {
          onOwnerErased(submitted);
        } else {
          const replacement = timelineReplacementRevision(error);
          if (replacement !== null) onRevisionChanged(submitted, replacement);
        }
      },
    });
  }}>
    <TextField label={t.buyerTimeline.noteBody} helperText={t.buyerTimeline.noteInternal} multiline minRows={2}
      value={body} onChange={(event) => setBody(event.target.value)} disabled={note.isPending} slotProps={{ htmlInput: { maxLength: 10_000 } }} />
    {note.isError && !ownerErased(note.error) ? <Alert severity="error">{localizePanelError(note.error, t)}</Alert> : null}
    <Button type="submit" variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={text.length === 0 || note.isPending}>{t.buyerTimeline.addNote}</Button>
  </Stack>;
};
