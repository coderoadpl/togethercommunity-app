import { useLayoutEffect, useRef, useState } from 'react';
import { Box, Button, FormControl, FormLabel, OutlinedInput, Stack, Tab, Tabs } from '@mui/material';
import { RichTextContent } from '../../../components/ui/RichTextContent.js';
import { sanitizeRichText } from '../../../components/ui/rich-text-sanitizer.js';
import { useTranslations } from '../../../i18n/index.js';

export const LessonTextEditor = ({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) => {
  const t = useTranslations();
  const [mode, setMode] = useState<'edit' | 'source' | 'preview'>('edit');
  const editor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (editor.current !== null && document.activeElement !== editor.current) editor.current.innerHTML = sanitizeRichText(value);
  }, [value, mode]);
  const insert = (node: Node) => {
    const root = editor.current;
    if (root === null) return;
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (range !== null && root.contains(range.commonAncestorContainer)) {
      range.deleteContents(); range.insertNode(node); range.setStartAfter(node); range.collapse(true);
      selection?.removeAllRanges(); selection?.addRange(range);
    } else root.appendChild(node);
    onChange(root.innerHTML);
  };
  const format = (tag: 'strong' | 'em') => {
    const root = editor.current;
    if (root === null) return;
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const element = document.createElement(tag);
    if (range !== null && root.contains(range.commonAncestorContainer) && !range.collapsed) element.appendChild(range.extractContents());
    else element.textContent = tag === 'strong' ? t.htmlEditor.placeholderBold : t.htmlEditor.placeholderItalic;
    insert(element); root.focus();
  };
  return <Stack spacing={1}>
    <Tabs value={mode} onChange={(_, next: 'edit' | 'source' | 'preview') => setMode(next)} aria-label={t.htmlEditor.tabsAria}>
      <Tab value="edit" label={t.studioEditor.edit} /><Tab value="preview" label={t.studioEditor.preview} /><Tab value="source" label={t.studioEditor.source} />
    </Tabs>
    {mode === 'source' ? <FormControl><FormLabel htmlFor={id}>{t.lessons.htmlLabel}</FormLabel><OutlinedInput id={id} multiline minRows={6} value={value} onChange={(event) => onChange(event.target.value)} /></FormControl> : mode === 'preview' ? <Box data-testid="html-preview"><RichTextContent html={value} /></Box> : <>
      <Stack direction="row" spacing={1} data-testid="html-toolbar"><Button onMouseDown={(event) => event.preventDefault()} onClick={() => format('strong')}>{t.htmlEditor.toolbarBold}</Button><Button onMouseDown={(event) => event.preventDefault()} onClick={() => format('em')}>{t.htmlEditor.toolbarItalic}</Button></Stack>
      <FormLabel id={`${id}-label`}>{t.lessons.htmlLabel}</FormLabel>
      <Box id={id} ref={editor} role="textbox" aria-multiline="true" aria-labelledby={`${id}-label`} contentEditable suppressContentEditableWarning sx={{ minHeight: 160, p: 2 }} onInput={(event) => onChange(event.currentTarget.innerHTML)} onPaste={(event) => { event.preventDefault(); insert(document.createTextNode(event.clipboardData.getData('text/plain'))); }} />
    </>}
  </Stack>;
};
