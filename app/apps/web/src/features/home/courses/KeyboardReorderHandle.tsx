import { useState, type DragEvent } from 'react';
import { Button, Stack, Typography } from '@mui/material';
import { useTranslations } from '../../../i18n/index.js';

export const KeyboardReorderHandle = ({ name, index, count, pending, onCommit, testId, onDragStart, onDragEnd }: {
  name: string;
  index: number;
  count: number;
  pending: boolean;
  onCommit: (index: number) => void;
  testId: string;
  onDragStart?: ((event: DragEvent<HTMLButtonElement>) => void) | undefined;
  onDragEnd?: (() => void) | undefined;
}) => {
  const t = useTranslations();
  const [target, setTarget] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState('');
  return <Stack direction="row" sx={{ alignItems: 'center' }}>
    <Button size="small" variant="text" aria-label={`${name}. ${t.studioEditor.reorderHelp}`} aria-pressed={target !== null} aria-disabled={pending || undefined} draggable={!pending} onClick={(event) => { if (pending) event.preventDefault(); }} onDragStart={(event) => { if (pending) event.preventDefault(); else onDragStart?.(event); }} onDragEnd={onDragEnd} data-testid={testId} onKeyDown={(event) => {
      if (pending) { if ([' ', 'Enter', 'ArrowUp', 'ArrowDown', 'Escape'].includes(event.key)) event.preventDefault(); return; }
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        if (target === null) { setTarget(index); setAnnouncement(t.studioEditor.lifted); }
        else { if (target !== index) onCommit(target); setTarget(null); setAnnouncement(t.studioEditor.dropped); }
      } else if (target !== null && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault(); const next = Math.max(0, Math.min(count - 1, target + (event.key === 'ArrowUp' ? -1 : 1))); setTarget(next); setAnnouncement(`${name}: ${next + 1} / ${count}`);
      } else if (target !== null && event.key === 'Escape') { event.preventDefault(); setTarget(null); setAnnouncement(t.studioEditor.cancelled); }
    }} onBlur={() => { if (target !== null) { setTarget(null); setAnnouncement(t.studioEditor.cancelled); } }}>⠿</Button>
    <Typography variant="caption" role="status">{target === null ? announcement : `${announcement} (${target + 1}/${count})`}</Typography>
  </Stack>;
};
