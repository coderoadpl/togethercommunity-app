import { useState } from 'react';
import { Button, Paper, Stack, Typography } from '@mui/material';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { useTranslations } from '../../../i18n/index.js';

export const EditorSaveBar = ({ dirty, pending, disabled = false, message, onSave, onDiscard }: {
  dirty: boolean;
  pending: boolean;
  disabled?: boolean;
  message?: string | undefined;
  onSave: () => void;
  onDiscard: () => void;
}) => {
  const t = useTranslations();
  const [discardOpen, setDiscardOpen] = useState(false);
  if (!dirty) return null;
  return <Paper elevation={4} sx={{ position: 'sticky', bottom: 0, p: 2, zIndex: 5 }} data-testid="editor-save-bar">
    <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
      <Typography role="status" sx={{ flex: 1 }}>{message ?? t.common.unsavedChanges}</Typography>
      <Button disabled={pending} onClick={() => setDiscardOpen(true)}>{t.studioEditor.discard}</Button>
      <Button variant="contained" disabled={pending || disabled} onClick={onSave}>{pending ? t.common.loading : t.studioEditor.save}</Button>
    </Stack>
    <ConfirmDialog open={discardOpen} title={t.studioEditor.discard} body={t.common.unsavedChangesConfirm} cancelLabel={t.common.cancel} confirmLabel={t.studioEditor.discard} onClose={() => setDiscardOpen(false)} onConfirm={() => { onDiscard(); setDiscardOpen(false); }} />
  </Paper>;
};
