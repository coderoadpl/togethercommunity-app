import CodeBlock from '@tiptap/extension-code-block';
import Image from '@tiptap/extension-image';
import Italic from '@tiptap/extension-italic';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import { Markdown } from '@tiptap/markdown';
import { EditorContent, isTextSelection, useEditor, useEditorState, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Tab,
  Tabs,
  TextField,
} from '@mui/material';
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';

import { useTranslations } from '../../i18n/index.js';
import { MarkdownEditorContent, MarkdownEditorToolbar, MarkdownSourceInput } from '../../theme.js';

export interface MarkdownEditorHandle {
  clear: () => void;
  focus: () => void;
}

export interface MarkdownEditorProps {
  value: string;
  onChange: (markdown: string) => void;
  format?: 'markdown' | 'plain';
  variant?: 'full' | 'compact';
  placeholder?: string;
  minRows?: number;
  maxLength?: number;
  autoFocus?: boolean;
  disabled?: boolean;
  testId?: string;
  inputTestId?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  ref?: Ref<MarkdownEditorHandle>;
  'aria-label': string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}

const linkWithProtocols = (value: string, protocols: readonly string[]): string | null => {
  try {
    const url = new URL(value.trim());
    if (!protocols.includes(url.protocol)) return null;
    if (url.protocol === 'mailto:') return url.pathname.includes('@') ? url.href : null;
    return url.hostname === '' ? null : url.href;
  } catch {
    return null;
  }
};

const authoredLink = (value: string): string | null => linkWithProtocols(value, ['https:', 'mailto:']);

const httpsImage = (value: unknown): string | null =>
  typeof value === 'string' ? linkWithProtocols(value, ['https:']) : null;

const SafeLink = Link.extend({
  parseMarkdown: (token, helpers) => {
    const content = helpers.parseInline(token.tokens ?? []);
    const href = authoredLink(typeof token.href === 'string' ? token.href : '');
    return href === null
      ? content
      : helpers.applyMark('link', content, { href, title: token.title ?? null });
  },
});

const SafeImage = Image.extend({
  parseHTML: () => [{ tag: 'img[src^="https://"]' }],
  parseMarkdown: (token, helpers) => {
    const src = httpsImage(token.href);
    return src === null
      ? helpers.createTextNode(typeof token.text === 'string' ? token.text : '')
      : helpers.createNode('image', {
        src,
        title: typeof token.title === 'string' ? token.title : null,
        alt: typeof token.text === 'string' ? token.text : null,
      });
  },
  addInputRules: () => [],
});

const UnderscoreItalic = Italic.extend({
  renderMarkdown: (node, helpers) => `_${helpers.renderChildren(node)}_`,
});

const codeSpans = /```[\s\S]*?(?:```|$)|`[^`\n]*`/gu;
const autolinks = /<[a-zA-Z][a-zA-Z0-9+.-]*:[^\s<>]*>|<[^\s<>@]+@[^\s<>@]+>/gu;
const tableDelimiterRow = /^ {0,3}\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*$/mu;
const taskListItem = /^ {0,7}[-*+] \[[ xX]\](?:\s|$)/mu;
const htmlTag = /<\/?[a-zA-Z][^>]*>/u;
const strikethrough = /~~(?=\S)(?:[^~]|~(?!~))*\S~~/u;
const linkOrImageDestination = /(!?)\[[^\]\n]*\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/gu;

interface IgnoredMarkdownRange {
  start: number;
  end: number;
}

const ignoredMarkdownRanges = (value: string): readonly IgnoredMarkdownRange[] =>
  [codeSpans, autolinks].flatMap((pattern) =>
    [...value.matchAll(pattern)].map((match) => {
      const start = match.index ?? 0;
      return { start, end: start + match[0].length };
    }),
  );

const isFullyIgnored = (
  start: number,
  end: number,
  ranges: readonly IgnoredMarkdownRange[],
): boolean => ranges.some((range) => start >= range.start && end <= range.end);

const hasMatchOutsideIgnoredRanges = (
  value: string,
  pattern: RegExp,
  ranges: readonly IgnoredMarkdownRange[],
): boolean => {
  const matcher = pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`);
  for (const match of value.matchAll(matcher)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (!isFullyIgnored(start, end, ranges)) return true;
  }
  return false;
};

const hasUnrepresentableLinkOrImage = (
  value: string,
  variant: 'full' | 'compact',
  ranges: readonly IgnoredMarkdownRange[],
): boolean => {
  for (const match of value.matchAll(linkOrImageDestination)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (isFullyIgnored(start, end, ranges)) continue;
    const isImage = match[1] === '!';
    const destination = match[2] ?? '';
    if (isImage && variant === 'compact') return true;
    const accepted = isImage ? httpsImage(destination) : authoredLink(destination);
    if (accepted === null) return true;
  }
  return false;
};

const needsSourceOnlyEditing = (value: string, variant: 'full' | 'compact'): boolean => {
  const ranges = ignoredMarkdownRanges(value);
  return (
    hasMatchOutsideIgnoredRanges(value, tableDelimiterRow, ranges) ||
    hasMatchOutsideIgnoredRanges(value, taskListItem, ranges) ||
    hasMatchOutsideIgnoredRanges(value, htmlTag, ranges) ||
    (variant === 'compact' && hasMatchOutsideIgnoredRanges(value, strikethrough, ranges)) ||
    hasUnrepresentableLinkOrImage(value, variant, ranges)
  );
};

const editorExtensions = (placeholder: string, variant: 'full' | 'compact') => [
  StarterKit.configure({
    codeBlock: false,
    heading: { levels: [1, 2, 3] },
    italic: false,
    link: false,
    strike: variant === 'compact' ? false : {},
    trailingNode: false,
    underline: false,
  }),
  CodeBlock,
  ...(variant === 'full' ? [SafeImage.configure({ inline: true })] : []),
  UnderscoreItalic,
  SafeLink.configure({
    autolink: true,
    defaultProtocol: 'https',
    enableClickSelection: true,
    isAllowedUri: (url) => authoredLink(url) !== null,
    linkOnPaste: true,
    markdownLinks: true,
    openOnClick: false,
    protocols: ['mailto'],
    shouldAutoLink: (url) => authoredLink(url) !== null,
  }),
  Placeholder.configure({ placeholder }),
  Markdown.configure({ markedOptions: { gfm: true } }),
];

const syncSelectionFromDom = (editor: Editor | null): void => {
  if (editor === null || !isTextSelection(editor.state.selection)) return;
  const selection = window.getSelection();
  if (
    selection === null
    || selection.rangeCount === 0
    || selection.anchorNode === null
    || selection.focusNode === null
    || !editor.view.dom.contains(selection.anchorNode)
    || !editor.view.dom.contains(selection.focusNode)
  ) return;

  let anchor: number;
  let head: number;
  try {
    anchor = editor.view.posAtDOM(selection.anchorNode, selection.anchorOffset);
    head = editor.view.posAtDOM(selection.focusNode, selection.focusOffset);
  } catch {
    return;
  }
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  if (from === editor.state.selection.from && to === editor.state.selection.to) return;
  const storedMarks = editor.state.storedMarks;
  editor.chain().setTextSelection({ from, to }).command(({ tr }) => {
    tr.setStoredMarks(storedMarks);
    return true;
  }).run();
};

const FormatButton = ({
  editor,
  active,
  disabled,
  label,
  shortLabel,
  onClick,
}: {
  editor: Editor | null;
  active: boolean;
  disabled: boolean;
  label: string;
  shortLabel: ReactNode;
  onClick: () => void;
}) => (
  <Button
    type="button"
    size="small"
    variant={active ? 'contained' : 'outlined'}
    aria-label={label}
    aria-pressed={active}
    title={label}
    disabled={disabled}
    onMouseDown={(event) => {
      syncSelectionFromDom(editor);
      event.preventDefault();
    }}
    onClick={onClick}
    sx={{ minWidth: '2.35rem', px: '0.6rem' }}
  >
    {shortLabel}
  </Button>
);

const ActionButton = ({
  editor,
  disabled,
  label,
  shortLabel,
  onClick,
}: {
  editor: Editor | null;
  disabled: boolean;
  label: string;
  shortLabel: ReactNode;
  onClick: () => void;
}) => (
  <Button
    type="button"
    size="small"
    variant="outlined"
    aria-label={label}
    title={label}
    disabled={disabled}
    onMouseDown={(event) => {
      syncSelectionFromDom(editor);
      event.preventDefault();
    }}
    onClick={onClick}
    sx={{ minWidth: '2.35rem', px: '0.6rem' }}
  >
    {shortLabel}
  </Button>
);

const linkHref = (value: unknown): string => {
  if (typeof value !== 'object' || value === null || !('href' in value)) return '';
  return typeof value.href === 'string' ? value.href : '';
};

export const MarkdownEditor = ({
  value,
  onChange,
  format = 'markdown',
  variant = 'full',
  placeholder = '',
  minRows = 6,
  maxLength,
  autoFocus = false,
  disabled = false,
  testId,
  inputTestId,
  onKeyDown,
  ref,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
}: MarkdownEditorProps) => {
  const t = useTranslations();
  const tabsId = useId();
  const [mode, setMode] = useState<'editor' | 'markdown'>('editor');
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState('');
  const [linkAttempted, setLinkAttempted] = useState(false);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const acceptedValueRef = useRef(value);
  const sourceOnly = format === 'plain' || needsSourceOnlyEditing(value, variant);
  const editor = useEditor({
    autofocus: autoFocus && format === 'markdown' ? 'end' : false,
    content: format === 'markdown' ? value : '',
    contentType: 'markdown',
    editable: format === 'markdown' && !disabled,
    extensions: editorExtensions(placeholder, variant),
    editorProps: {
      attributes: {
        'aria-label': ariaLabel,
        'aria-multiline': 'true',
        id: testId === undefined ? `${tabsId}-editor` : `${testId}-wysiwyg`,
        role: 'textbox',
        ...(ariaLabelledBy === undefined ? {} : { 'aria-labelledby': ariaLabelledBy }),
        ...(ariaDescribedBy === undefined ? {} : { 'aria-describedby': ariaDescribedBy }),
        ...(disabled ? { 'aria-disabled': 'true' } : {}),
        ...((inputTestId ?? testId) === undefined
          ? {}
          : { 'data-testid': inputTestId ?? `${testId}-wysiwyg` }),
      },
    },
    onUpdate: ({ editor: current, transaction }) => {
      const markdown = current.getMarkdown();
      if (
        maxLength !== undefined
        && markdown.length > maxLength
        && markdown.length >= acceptedValueRef.current.length
      ) {
        const caret = transaction.mapping.invert().map(current.state.selection.from);
        current.commands.setContent(acceptedValueRef.current, { contentType: 'markdown', emitUpdate: false });
        current.commands.setTextSelection(caret);
        return;
      }
      acceptedValueRef.current = markdown;
      onChange(markdown);
    },
  }, [ariaDescribedBy, ariaLabel, ariaLabelledBy, autoFocus, disabled, format, inputTestId, maxLength, placeholder, tabsId, testId, variant]);

  // While the surface has focus its own keystrokes arrive back as a prop one render later; replaying them would rewind the caret.
  useEffect(() => {
    if (editor === null || format === 'plain' || sourceOnly || editor.isFocused || editor.getMarkdown() === value) return;
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
    acceptedValueRef.current = value;
  }, [editor, format, mode, sourceOnly, value]);

  useLayoutEffect(() => {
    if (autoFocus && format === 'markdown' && editor !== null && !disabled) editor.view.dom.focus();
  }, [autoFocus, disabled, editor, format]);

  const toolbar = useEditorState({
    editor,
    selector: ({ editor: current }) => current === null ? null : ({
      blockquote: current.isActive('blockquote'),
      bold: current.isActive('bold'),
      bulletList: current.isActive('bulletList'),
      canRedo: current.can().redo(),
      canUndo: current.can().undo(),
      code: current.isActive('code'),
      codeBlock: current.isActive('codeBlock'),
      heading2: current.isActive('heading', { level: 2 }),
      heading3: current.isActive('heading', { level: 3 }),
      italic: current.isActive('italic'),
      link: current.isActive('link'),
      orderedList: current.isActive('orderedList'),
    }),
  });

  const openLinkDialog = () => {
    if (editor === null || disabled) return;
    syncSelectionFromDom(editor);
    const currentHref = linkHref(editor.getAttributes('link'));
    setLinkValue(currentHref === '' ? 'https://' : currentHref);
    setLinkAttempted(false);
    setLinkOpen(true);
  };

  const closeLinkDialog = () => {
    setLinkOpen(false);
    setLinkAttempted(false);
    requestAnimationFrame(() => editor?.commands.focus());
  };

  const applyLink = () => {
    const href = authoredLink(linkValue);
    setLinkAttempted(true);
    if (editor === null || href === null) return;
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    closeLinkDialog();
  };

  const removeLink = () => {
    editor?.chain().focus().extendMarkRange('link').unsetLink().run();
    closeLinkDialog();
  };

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (!disabled && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openLinkDialog();
    }
  };

  const editorPanelId = `${tabsId}-editor-panel`;
  const markdownPanelId = `${tabsId}-markdown-panel`;
  const linkTitleId = `${tabsId}-link-title`;
  const activeMode = sourceOnly ? 'markdown' : mode;
  const editorDisabled = disabled || editor === null || activeMode === 'markdown';

  useImperativeHandle(ref, () => ({
    clear: () => {
      acceptedValueRef.current = '';
      editor?.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
    },
    focus: () => {
      if (activeMode === 'markdown' || editorDisabled) sourceRef.current?.focus();
      else editor?.commands.focus();
    },
  }), [activeMode, editor, editorDisabled]);

  const compactToggle = (
    <ActionButton
      editor={editor}
      disabled={disabled || sourceOnly}
      label={activeMode === 'editor' ? t.markdownEditor.markdownTab : t.markdownEditor.editorTab}
      shortLabel={(
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none">
          <path d="M2.5 4.5h13M2.5 9h8M2.5 13.5h13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="m12.5 7 2 2-2 2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
      onClick={() => setMode(activeMode === 'editor' ? 'markdown' : 'editor')}
    />
  );

  const compactToolbar = (
    <MarkdownEditorToolbar
      direction="row"
      useFlexGap
      spacing="0.25rem"
      role="toolbar"
      aria-label={t.markdownEditor.toolbarAria}
      sx={{ flexWrap: 'nowrap', overflow: 'hidden', p: '0.4rem' }}
    >
      <FormatButton editor={editor} active={toolbar?.bold ?? false} disabled={editorDisabled} label={t.markdownEditor.bold} shortLabel={<strong>{t.markdownEditor.boldShort}</strong>} onClick={() => editor?.chain().focus().toggleBold().run()} />
      <FormatButton editor={editor} active={toolbar?.italic ?? false} disabled={editorDisabled} label={t.markdownEditor.italic} shortLabel={<em>{t.markdownEditor.italicShort}</em>} onClick={() => editor?.chain().focus().toggleItalic().run()} />
      <FormatButton editor={editor} active={toolbar?.link ?? false} disabled={editorDisabled} label={t.markdownEditor.link} shortLabel="↗" onClick={openLinkDialog} />
      <FormatButton editor={editor} active={toolbar?.bulletList ?? false} disabled={editorDisabled} label={t.markdownEditor.bulletList} shortLabel="•" onClick={() => editor?.chain().focus().toggleBulletList().run()} />
      <FormatButton editor={editor} active={toolbar?.code ?? false} disabled={editorDisabled} label={t.markdownEditor.inlineCode} shortLabel="&lt;/&gt;" onClick={() => editor?.chain().focus().toggleCode().run()} />
      <Box sx={{ ml: 'auto' }}>{compactToggle}</Box>
    </MarkdownEditorToolbar>
  );

  const visualContent = (
    <MarkdownEditorContent onKeyDownCapture={keyDown} rows={minRows} data-disabled={disabled}>
      <EditorContent editor={editor} />
    </MarkdownEditorContent>
  );

  const sourceContent = (
    <MarkdownSourceInput
      fullWidth
      multiline
      minRows={minRows}
      data-format={format}
      value={value}
      readOnly={disabled}
      placeholder={placeholder}
      inputRef={sourceRef}
      onChange={(event) => {
        const nextValue = event.target.value;
        if (
          maxLength === undefined
          || nextValue.length <= maxLength
          || nextValue.length < acceptedValueRef.current.length
        ) {
          acceptedValueRef.current = nextValue;
          onChange(nextValue);
        }
      }}
      onKeyDown={onKeyDown}
      inputProps={{
        'aria-label': ariaLabel,
        ...(ariaLabelledBy === undefined ? {} : { 'aria-labelledby': ariaLabelledBy }),
        ...(ariaDescribedBy === undefined ? {} : { 'aria-describedby': ariaDescribedBy }),
        'data-testid': inputTestId ?? (testId === undefined ? undefined : `${testId}-markdown`),
        ...(maxLength === undefined ? {} : { maxLength }),
      }}
    />
  );

  return (
    <Box data-testid={testId} sx={{ minWidth: 0 }}>
      {format === 'markdown' && sourceOnly ? <Alert severity="info" sx={{ mb: '0.55rem' }}>{t.markdownEditor.sourceOnlyHint}</Alert> : null}
      {format === 'markdown' && variant === 'full' ? <Tabs
        value={activeMode}
        onChange={(_event, next: 'editor' | 'markdown') => setMode(next)}
        aria-label={t.markdownEditor.tabsAria}
        variant="fullWidth"
        sx={{ minHeight: '2.75rem' }}
      >
        <Tab id={`${tabsId}-editor-tab`} aria-controls={editorPanelId} value="editor" label={t.markdownEditor.editorTab} disabled={sourceOnly} sx={{ minHeight: '2.75rem' }} />
        <Tab id={`${tabsId}-markdown-tab`} aria-controls={markdownPanelId} value="markdown" label={t.markdownEditor.markdownTab} sx={{ minHeight: '2.75rem' }} />
      </Tabs> : null}
      {format === 'plain' ? sourceContent : variant === 'compact' ? (
        <Paper variant="outlined" sx={{ minWidth: 0, overflow: 'hidden' }}>
          {compactToolbar}
          {activeMode === 'editor' ? visualContent : (
            <Box sx={{ p: '0.4rem' }}>{sourceContent}</Box>
          )}
        </Paper>
      ) : activeMode === 'editor' ? (
        <Paper
          id={editorPanelId}
          role="tabpanel"
          aria-labelledby={`${tabsId}-editor-tab`}
          variant="outlined"
          sx={{ overflow: 'hidden' }}
        >
          <MarkdownEditorToolbar
            direction="row"
            useFlexGap
            spacing="0.35rem"
            role="toolbar"
            aria-label={t.markdownEditor.toolbarAria}
            sx={{ flexWrap: 'wrap', p: '0.55rem' }}
          >
            <FormatButton editor={editor} active={toolbar?.bold ?? false} disabled={editorDisabled} label={t.markdownEditor.bold} shortLabel={<strong>{t.markdownEditor.boldShort}</strong>} onClick={() => editor?.chain().focus().toggleBold().run()} />
            <FormatButton editor={editor} active={toolbar?.italic ?? false} disabled={editorDisabled} label={t.markdownEditor.italic} shortLabel={<em>{t.markdownEditor.italicShort}</em>} onClick={() => editor?.chain().focus().toggleItalic().run()} />
            <FormatButton editor={editor} active={toolbar?.heading2 ?? false} disabled={editorDisabled} label={t.markdownEditor.heading2} shortLabel="H2" onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()} />
            <FormatButton editor={editor} active={toolbar?.heading3 ?? false} disabled={editorDisabled} label={t.markdownEditor.heading3} shortLabel="H3" onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()} />
            <FormatButton editor={editor} active={toolbar?.bulletList ?? false} disabled={editorDisabled} label={t.markdownEditor.bulletList} shortLabel="•" onClick={() => editor?.chain().focus().toggleBulletList().run()} />
            <FormatButton editor={editor} active={toolbar?.orderedList ?? false} disabled={editorDisabled} label={t.markdownEditor.orderedList} shortLabel="1." onClick={() => editor?.chain().focus().toggleOrderedList().run()} />
            <FormatButton editor={editor} active={toolbar?.blockquote ?? false} disabled={editorDisabled} label={t.markdownEditor.blockquote} shortLabel="❝" onClick={() => editor?.chain().focus().toggleBlockquote().run()} />
            <FormatButton editor={editor} active={toolbar?.code ?? false} disabled={editorDisabled} label={t.markdownEditor.inlineCode} shortLabel="&lt;/&gt;" onClick={() => editor?.chain().focus().toggleCode().run()} />
            <FormatButton editor={editor} active={toolbar?.codeBlock ?? false} disabled={editorDisabled} label={t.markdownEditor.codeBlock} shortLabel="{ }" onClick={() => editor?.chain().focus().toggleCodeBlock().run()} />
            <FormatButton editor={editor} active={toolbar?.link ?? false} disabled={editorDisabled} label={t.markdownEditor.link} shortLabel="↗" onClick={openLinkDialog} />
            <ActionButton editor={editor} disabled={editorDisabled || !(toolbar?.canUndo ?? false)} label={t.markdownEditor.undo} shortLabel="↶" onClick={() => editor?.chain().focus().undo().run()} />
            <ActionButton editor={editor} disabled={editorDisabled || !(toolbar?.canRedo ?? false)} label={t.markdownEditor.redo} shortLabel="↷" onClick={() => editor?.chain().focus().redo().run()} />
          </MarkdownEditorToolbar>
          {visualContent}
        </Paper>
      ) : (
        <Box id={markdownPanelId} role="tabpanel" aria-labelledby={`${tabsId}-markdown-tab`} sx={{ pt: '0.55rem' }}>
          {sourceContent}
        </Box>
      )}
      {format === 'markdown' ? <Dialog open={linkOpen} onClose={closeLinkDialog} fullWidth maxWidth="xs" aria-labelledby={linkTitleId}>
        <DialogTitle id={linkTitleId}>{t.markdownEditor.linkDialogTitle}</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            margin="dense"
            label={t.markdownEditor.linkUrlLabel}
            value={linkValue}
            error={linkAttempted && authoredLink(linkValue) === null}
            helperText={linkAttempted && authoredLink(linkValue) === null ? t.markdownEditor.linkInvalid : ' '}
            onChange={(event) => setLinkValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              applyLink();
            }}
          />
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap' }}>
          {toolbar?.link ? <Button type="button" color="error" onClick={removeLink}>{t.markdownEditor.linkRemove}</Button> : null}
          <Button type="button" onClick={closeLinkDialog}>{t.common.cancel}</Button>
          <Button type="button" variant="contained" onClick={applyLink}>{t.markdownEditor.linkApply}</Button>
        </DialogActions>
      </Dialog> : null}
    </Box>
  );
};
