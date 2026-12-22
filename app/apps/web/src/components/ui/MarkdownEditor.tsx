import { Alert, Button, Skeleton } from '@mui/material';
import { lazy, Suspense, useState, type ComponentType } from 'react';

import { useTranslations } from '../../i18n/index.js';
import { markdownEditorMinHeight } from '../../theme.js';
import { ErrorBoundary } from './ErrorBoundary.js';
import type { MarkdownEditorProps } from './MarkdownEditorCore.js';

export type { MarkdownEditorHandle, MarkdownEditorProps } from './MarkdownEditorCore.js';

type EditorComponent = ComponentType<MarkdownEditorProps>;

const DEFAULT_MIN_ROWS = 6;

class MarkdownEditorLoadError extends Error {
  constructor(cause: unknown) {
    super('The Markdown editor module could not be loaded', { cause });
    this.name = 'MarkdownEditorLoadError';
  }
}

let loadedEditor: EditorComponent | undefined;

const loadEditor = async (): Promise<EditorComponent> => {
  try {
    const { MarkdownEditor: Editor } = await import('./MarkdownEditorCore.js');
    loadedEditor = Editor;
    return Editor;
  } catch (cause) {
    throw new MarkdownEditorLoadError(cause);
  }
};

export const preloadMarkdownEditor = async (): Promise<void> => {
  await loadEditor();
};

const createLazyEditor = (): EditorComponent => lazy(async () => ({ default: await loadEditor() }));

const loadedOrLazyEditor = (): EditorComponent => loadedEditor ?? createLazyEditor();

const MarkdownEditorSkeleton = ({ rows }: { rows: number }) => {
  const t = useTranslations();
  return (
    <Skeleton
      variant="rounded"
      animation={false}
      role="status"
      aria-label={t.common.loading}
      data-testid="markdown-editor-loading"
      sx={{ height: 'auto', minHeight: markdownEditorMinHeight(rows), width: '100%' }}
    />
  );
};

const MarkdownEditorLoadFailed = ({ onRetry }: { onRetry: () => void }) => {
  const t = useTranslations();
  return (
    <Alert
      severity="error"
      data-testid="markdown-editor-load-error"
      action={<Button type="button" color="inherit" size="small" onClick={onRetry}>{t.common.retry}</Button>}
    >
      {t.markdownEditor.loadFailed}
    </Alert>
  );
};

export const MarkdownEditor = (props: MarkdownEditorProps) => {
  const [Editor, setEditor] = useState<EditorComponent>(loadedOrLazyEditor);

  const renderLoadFailure = (error: unknown, reset: () => void) => {
    if (!(error instanceof MarkdownEditorLoadError)) throw error;
    return (
      <MarkdownEditorLoadFailed
        onRetry={() => {
          setEditor(loadedOrLazyEditor);
          reset();
        }}
      />
    );
  };

  return (
    <ErrorBoundary fallback={renderLoadFailure}>
      <Suspense fallback={<MarkdownEditorSkeleton rows={props.minRows ?? DEFAULT_MIN_ROWS} />}>
        <Editor {...props} />
      </Suspense>
    </ErrorBoundary>
  );
};
