import { Alert, Button, Stack, TextField } from '@mui/material';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { timelineReplacementRevision, type BuyerTimelineScope } from '#core/client/index.js';

import { actions } from '../../../api.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';

type BuyerNoteComposerProps = {
  scope: BuyerTimelineScope;
  scopeId: string;
  revision: string;
  canSubmit: () => boolean;
  onSaved: () => void;
  onRevisionChanged: (revision: string) => void;
};

export const BuyerNoteComposer = ({ scope, scopeId, revision, canSubmit, onSaved, onRevisionChanged }: BuyerNoteComposerProps) => {
  const t = useTranslations();
  const [body, setBody] = useState('');
  const note = useMutation({
    ...actions.addBuyerNote(scope, scopeId),
    onSuccess: () => { setBody(''); onSaved(); },
    onError: (error) => {
      const replacement = timelineReplacementRevision(error);
      if (replacement !== null) onRevisionChanged(replacement);
    },
  });
  const text = body.trim();
  return <Stack component="form" spacing={1} onSubmit={(event) => {
    event.preventDefault();
    if (text.length > 0 && !note.isPending && canSubmit()) note.mutate({ ownerRevision: revision, body: text });
  }}>
    <TextField label={t.buyerTimeline.noteBody} helperText={t.buyerTimeline.noteInternal} multiline minRows={2}
      value={body} onChange={(event) => setBody(event.target.value)} disabled={note.isPending} slotProps={{ htmlInput: { maxLength: 10_000 } }} />
    {note.isError ? <Alert severity="error">{localizePanelError(note.error, t)}</Alert> : null}
    <Button type="submit" variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={text.length === 0 || note.isPending}>{t.buyerTimeline.addNote}</Button>
  </Stack>;
};
