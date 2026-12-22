import { Editor } from '@tiptap/react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useImperativeHandle, useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { en } from '../../i18n/en.js';
import { LanguageProvider } from '../../i18n/index.js';
import { ErrorBoundary } from './ErrorBoundary.js';
import { MarkdownEditor, type MarkdownEditorHandle, type MarkdownEditorProps } from './MarkdownEditor.js';

const ControlledEditor = ({
  initialValue = '',
  variant = 'full',
  maxLength,
}: {
  initialValue?: string;
  variant?: 'full' | 'compact';
  maxLength?: number;
}) => {
  const [value, setValue] = useState(initialValue);
  return (
    <LanguageProvider>
      <MarkdownEditor
        value={value}
        onChange={setValue}
        placeholder="Write something"
        minRows={5}
        variant={variant}
        {...(maxLength === undefined ? {} : { maxLength })}
        testId="markdown-editor"
        aria-label="Article body"
      />
      <output data-testid="markdown-value">{value}</output>
    </LanguageProvider>
  );
};

const editorFromElement = (element: HTMLElement): Editor => {
  if (!('editor' in element) || !(element.editor instanceof Editor)) {
    throw new Error('Expected a Tiptap editor element');
  }
  return element.editor;
};

const selectDomText = (element: HTMLElement, from: number, to: number) => {
  const text = element.querySelector('p')?.firstChild;
  if (text === null || text === undefined) throw new Error('Expected editor text');
  const selection = window.getSelection();
  if (selection === null) throw new Error('Expected a DOM selection');
  selection.setBaseAndExtent(text, to, text, from);
};

beforeAll(() => {
  document.elementFromPoint = () => document.activeElement;
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
});

describe('MarkdownEditor', () => {
  it.each(['toolbar', 'shortcut'])('links the DOM selection when the internal selection lags via %s', async (entry) => {
    const user = userEvent.setup();
    render(<ControlledEditor initialValue="Text with a safe link" />);

    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    const editor = editorFromElement(visualEditor);
    act(() => {
      visualEditor.focus();
      editor.commands.setTextSelection({ from: 16, to: 22 });
    });
    selectDomText(visualEditor, 12, 21);
    expect(window.getSelection()?.toString()).toBe('safe link');
    expect(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to)).toBe('e link');

    if (entry === 'toolbar') {
      const link = screen.getByRole('button', { name: en.markdownEditor.link });
      fireEvent.mouseDown(link);
      fireEvent.click(link);
    } else {
      fireEvent.keyDown(visualEditor, { key: 'k', ctrlKey: true });
    }
    const input = screen.getByRole('textbox', { name: en.markdownEditor.linkUrlLabel });
    await user.clear(input);
    await user.type(input, 'https://example.com/community');
    await user.click(screen.getByRole('button', { name: en.markdownEditor.linkApply }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(visualEditor.querySelector('a')?.textContent).toBe('safe link');
    expect(screen.getByRole('link', { name: 'safe link' })).toHaveAttribute('href', 'https://example.com/community');
    expect(screen.getByTestId('markdown-value').textContent).toBe('Text with a [safe link](https://example.com/community)');
  });

  it('toggles bold on and off at the caret without leaving a mark', async () => {
    const user = userEvent.setup();
    render(<ControlledEditor initialValue="Text" />);
    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    const editor = editorFromElement(visualEditor);
    act(() => {
      visualEditor.focus();
      editor.commands.setTextSelection(5);
    });
    selectDomText(visualEditor, 4, 4);

    const bold = screen.getByRole('button', { name: en.markdownEditor.bold });
    await user.click(bold);
    expect(bold).toHaveAttribute('aria-pressed', 'true');
    await user.click(bold);
    expect(bold).toHaveAttribute('aria-pressed', 'false');
    await user.keyboard(' plain');

    await waitFor(() => expect(screen.getByTestId('markdown-value').textContent).toBe('Text plain'));
    expect(visualEditor.querySelector('strong')).toBeNull();
  });

  it('keeps bold and italic together when toggled before typing at the caret', async () => {
    const user = userEvent.setup();
    render(<ControlledEditor initialValue="Text" variant="compact" />);
    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    const editor = editorFromElement(visualEditor);
    act(() => {
      visualEditor.focus();
      editor.commands.setTextSelection(5);
    });
    selectDomText(visualEditor, 4, 4);

    const bold = screen.getByRole('button', { name: en.markdownEditor.bold });
    const italic = screen.getByRole('button', { name: en.markdownEditor.italic });
    await user.click(bold);
    await user.click(italic);
    expect(bold).toHaveAttribute('aria-pressed', 'true');
    expect(italic).toHaveAttribute('aria-pressed', 'true');
    await user.keyboard('both');

    await waitFor(() => expect(visualEditor.querySelector('strong em, em strong')).toHaveTextContent('both'));
  });

  it('dispatches no transaction on toolbar mousedown for equal selections', async () => {
    render(<ControlledEditor initialValue="Text" />);
    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    const editor = editorFromElement(visualEditor);
    act(() => {
      visualEditor.focus();
      editor.commands.setTextSelection({ from: 1, to: 5 });
    });
    selectDomText(visualEditor, 0, 4);
    const dispatch = vi.spyOn(editor.view, 'dispatch');

    fireEvent.mouseDown(screen.getByRole('button', { name: en.markdownEditor.bold }));

    expect(dispatch).not.toHaveBeenCalled();
    dispatch.mockRestore();
  });

  it('round-trips supported Markdown structures through the visual editor', async () => {
    const value = [
      '# Document title',
      '',
      '## Heading',
      '',
      'Text with **bold**, _italic_, `inline code`, and a [safe link](https://example.com/docs).',
      '',
      '- First bullet',
      '- Second bullet',
      '',
      '1. First step',
      '2. Second step',
      '',
      '> A useful quote',
      '',
      '```ts',
      'const answer = 42;',
      '```',
    ].join('\n');
    const user = userEvent.setup();
    render(<ControlledEditor initialValue={value} />);

    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    visualEditor.focus();
    await user.keyboard('x{Backspace}');
    await user.click(screen.getByRole('tab', { name: en.markdownEditor.markdownTab }));

    await waitFor(() => expect(screen.getByTestId('markdown-editor-markdown')).toHaveValue(value));
  });

  it('keeps rules, strike-through, and HTTPS images through the visual editor', async () => {
    const value = [
      'An ![illustration](https://example.com/picture.png).',
      '',
      '---',
      '',
      '~~Withdrawn clause~~',
    ].join('\n');
    const user = userEvent.setup();
    render(<ControlledEditor initialValue={value} />);

    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    expect(visualEditor.querySelector('img')).toHaveAttribute('src', 'https://example.com/picture.png');
    visualEditor.focus();
    await user.keyboard('x{Backspace}');

    await waitFor(() => expect(screen.getByTestId('markdown-value')).toHaveTextContent('Withdrawn clause'));
    expect(screen.getByTestId('markdown-value').textContent).toBe(value);
  });

  it('keeps strike syntax literal in the compact editor', async () => {
    const user = userEvent.setup();
    render(<ControlledEditor variant="compact" />);

    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    visualEditor.focus();
    await user.keyboard('~~x~~');

    const markdown = '\\~\\~x\\~\\~';
    await waitFor(() => expect(screen.getByTestId('markdown-value').textContent).toBe(markdown));
    expect(visualEditor.querySelector('del')).toBeNull();
    expect(visualEditor).toHaveFocus();
    await user.click(screen.getByRole('button', { name: en.markdownEditor.markdownTab }));
    expect(screen.getByTestId('markdown-editor-markdown')).toHaveValue(markdown);
  });

  it('ignores the strike shortcut in the compact editor', async () => {
    const user = userEvent.setup();
    render(<ControlledEditor variant="compact" initialValue="x" />);

    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    visualEditor.focus();
    await user.keyboard('{Control>}a{/Control}{Control>}{Shift>}s{/Shift}{/Control}');

    expect(visualEditor.querySelector('del')).toBeNull();
    expect(screen.getByTestId('markdown-value').textContent).toBe('x');
  });

  it('keeps image syntax literal in the compact editor', async () => {
    const value = '![illustration](https://example.com/picture.png)';
    const markdown = '!\\[illustration\\](https://example.com/picture.png)';
    const user = userEvent.setup();
    render(<ControlledEditor variant="compact" />);

    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    visualEditor.focus();
    await user.keyboard('![[illustration](https://example.com/picture.png)');
    expect(visualEditor.querySelector('img')).toBeNull();
    expect(visualEditor).toHaveTextContent(value);
    await waitFor(() => expect(screen.getByTestId('markdown-value').textContent).toBe(markdown));
    expect(visualEditor).toHaveFocus();
    await user.click(screen.getByRole('button', { name: en.markdownEditor.markdownTab }));
    expect(screen.getByTestId('markdown-editor-markdown')).toHaveValue(markdown);
  });

  it('preserves existing image and strike syntax in the compact source editor', async () => {
    const value = '![illustration](https://example.com/picture.png)\n\n~~Withdrawn clause~~';
    const user = userEvent.setup();
    render(<ControlledEditor variant="compact" initialValue={value} />);

    const source = await screen.findByTestId('markdown-editor-markdown');
    expect(screen.queryByTestId('markdown-editor-wysiwyg')).not.toBeInTheDocument();
    source.focus();
    await user.keyboard('{End}x{Backspace}');

    expect(screen.getByTestId('markdown-value').textContent).toBe(value);
    expect(source).toHaveValue(value);
  });

  it('keeps tables and raw HTML on the Markdown tab instead of dropping them', async () => {
    const value = [
      '| Plan | Price |',
      '| --- | --- |',
      '| Basic | 10 |',
      '',
      '<div class="callout">Legacy block</div>',
    ].join('\n');
    render(<ControlledEditor initialValue={value} />);

    expect(await screen.findByText(en.markdownEditor.sourceOnlyHint)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: en.markdownEditor.editorTab })).toBeDisabled();
    expect(screen.getByTestId('markdown-editor-markdown')).toHaveValue(value);
    expect(screen.queryByTestId('markdown-editor-wysiwyg')).not.toBeInTheDocument();
  });

  it('keeps task lists on the Markdown tab instead of dropping the checkboxes', () => {
    render(<ControlledEditor initialValue={'- [ ] todo item\n- [x] done item'} />);

    expect(screen.getByText(en.markdownEditor.sourceOnlyHint)).toBeInTheDocument();
    expect(screen.getByTestId('markdown-editor-markdown')).toHaveValue('- [ ] todo item\n- [x] done item');
    expect(screen.queryByTestId('markdown-editor-wysiwyg')).not.toBeInTheDocument();
  });

  it('keeps the visual editor available for autolinks', async () => {
    render(<ControlledEditor initialValue={'See <https://example.com> or write to <hello@example.com>.'} />);

    expect(await screen.findByTestId('markdown-editor-wysiwyg')).toBeInTheDocument();
    expect(screen.queryByText(en.markdownEditor.sourceOnlyHint)).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: en.markdownEditor.editorTab })).toBeEnabled();
  });

  it('ignores nested Markdown syntax inside fenced code', async () => {
    const value = ['```markdown', '`[Unsafe](javascript:alert(1))` <script>alert(1)</script>', '```'].join('\n');
    render(<ControlledEditor initialValue={value} />);

    expect(await screen.findByTestId('markdown-editor-wysiwyg')).toBeInTheDocument();
    expect(screen.queryByText(en.markdownEditor.sourceOnlyHint)).not.toBeInTheDocument();
  });

  it.each([
    '<https://example.com><script>alert(1)</script>',
    '<`code`script>',
    '<<hello@example.com>script>',
    '<scr<https://example.com/`code`>ipt>',
    '[`label`](http://example.com)',
  ])('keeps unsupported syntax around code and autolinks in source mode: %s', (value) => {
    render(<ControlledEditor initialValue={value} />);

    expect(screen.getByText(en.markdownEditor.sourceOnlyHint)).toBeInTheDocument();
    expect(screen.getByTestId('markdown-editor-markdown')).toHaveValue(value);
    expect(screen.getByRole('tab', { name: en.markdownEditor.editorTab })).toBeDisabled();
  });

  it('lets a read-only editor be inspected as raw Markdown', async () => {
    const user = userEvent.setup();
    render(
      <LanguageProvider>
        <MarkdownEditor
          value="## Sent message"
          onChange={() => undefined}
          disabled
          testId="locked-editor"
          aria-label="Sent content"
        />
      </LanguageProvider>,
    );

    await user.click(screen.getByRole('tab', { name: en.markdownEditor.markdownTab }));
    const source = screen.getByTestId('locked-editor-markdown');
    expect(source).toHaveValue('## Sent message');
    expect(source).toHaveAttribute('readonly');
    expect(source).toBeEnabled();
  });

  it('applies bold and italic keyboard shortcuts', async () => {
    const user = userEvent.setup();
    render(<ControlledEditor />);

    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    visualEditor.focus();
    await user.keyboard('{Control>}b{/Control}strong{Control>}b{/Control} and {Control>}i{/Control}slanted{Control>}i{/Control}');

    await waitFor(() => expect(screen.getByTestId('markdown-value').textContent).toBe('**strong** and _slanted_'));
  });

  it('turns a URL pasted onto a selection into a link', async () => {
    const user = userEvent.setup();
    render(<ControlledEditor initialValue="Read the guide" />);

    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    visualEditor.focus();
    await user.keyboard('{Control>}a{/Control}');
    fireEvent.paste(visualEditor, {
      clipboardData: {
        getData: (type: string) => type === 'text/plain' ? 'https://example.com/guide' : '',
        types: ['text/plain'],
      },
    });

    await waitFor(() => expect(screen.getByTestId('markdown-value').textContent).toBe('[Read the guide](https://example.com/guide)'));
  });

  it('keeps one Markdown value while switching between tabs', async () => {
    const user = userEvent.setup();
    render(<ControlledEditor />);

    await user.click(screen.getByRole('tab', { name: en.markdownEditor.markdownTab }));
    const source = '## Release notes\n\n- **Fast** editing\n- [Safe links](https://example.com)';
    fireEvent.change(screen.getByTestId('markdown-editor-markdown'), { target: { value: source } });
    await user.click(screen.getByRole('tab', { name: en.markdownEditor.editorTab }));

    expect(await screen.findByRole('heading', { level: 2, name: 'Release notes' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Safe links' })).toHaveAttribute('href', 'https://example.com/');

    await user.click(screen.getByRole('tab', { name: en.markdownEditor.markdownTab }));
    expect(screen.getByTestId('markdown-editor-markdown')).toHaveValue(source);
  });

  it('rejects visual edits past the character limit', async () => {
    const user = userEvent.setup();
    render(<ControlledEditor variant="compact" maxLength={5} />);

    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    visualEditor.focus();
    await user.keyboard('abcdefg');

    await waitFor(() => expect(screen.getByTestId('markdown-value').textContent).toBe('abcde'));
    expect(visualEditor).toHaveTextContent('abcde');
  });

  it('offers the Markdown source without an orphan tabpanel in the compact variant', async () => {
    const user = userEvent.setup();
    render(<ControlledEditor variant="compact" initialValue="Notes" />);

    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: en.markdownEditor.markdownTab }));

    expect(screen.getByTestId('markdown-editor-markdown')).toHaveValue('Notes');
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();
  });

  it('validates link protocols in the link dialog', async () => {
    const user = userEvent.setup();
    render(<ControlledEditor initialValue="Selected words" />);

    const visualEditor = await screen.findByTestId('markdown-editor-wysiwyg');
    fireEvent.keyDown(visualEditor, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('textbox', { name: en.markdownEditor.linkUrlLabel });
    await user.clear(input);
    await user.type(input, 'javascript:alert(1)');
    await user.click(screen.getByRole('button', { name: en.markdownEditor.linkApply }));
    expect(screen.getByText(en.markdownEditor.linkInvalid)).toBeInTheDocument();

    await user.clear(input);
    await user.type(input, 'https://example.com/guide');
    await user.click(screen.getByRole('button', { name: en.markdownEditor.linkApply }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps documents with unrepresentable link or image destinations on the Markdown tab instead of dropping them', () => {
    const value = '[Unsafe](javascript:alert(1)) [HTTP](http://example.com) [Safe](https://example.com) ![Unsafe image](http://example.com/image.png)';
    render(<ControlledEditor initialValue={value} />);

    expect(screen.getByText(en.markdownEditor.sourceOnlyHint)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: en.markdownEditor.editorTab })).toBeDisabled();
    expect(screen.getByTestId('markdown-editor-markdown')).toHaveValue(value);
    expect(screen.queryByTestId('markdown-editor-wysiwyg')).not.toBeInTheDocument();
  });

  it('keeps documents with root-relative or template-variable link destinations on the Markdown tab', () => {
    const value = '[Privacy](/privacy) and [Unsubscribe]({{unsubscribeUrl}})';
    render(<ControlledEditor initialValue={value} />);

    expect(screen.getByText(en.markdownEditor.sourceOnlyHint)).toBeInTheDocument();
    expect(screen.getByTestId('markdown-editor-markdown')).toHaveValue(value);
    expect(screen.queryByTestId('markdown-editor-wysiwyg')).not.toBeInTheDocument();
  });

  it('sanitizes unsafe HTML paste attributes in the visual editor', async () => {
    const onChange = vi.fn();
    render(
      <LanguageProvider>
        <MarkdownEditor
          value="[Safe](https://example.com)"
          onChange={onChange}
          testId="secure-editor"
          aria-label="Secure content"
        />
      </LanguageProvider>,
    );

    const visualEditor = await screen.findByTestId('secure-editor-wysiwyg');
    expect(screen.getByRole('link', { name: 'Safe' })).toHaveAttribute('href', 'https://example.com/');

    const previousCalls = onChange.mock.calls.length;
    visualEditor.focus();
    fireEvent.paste(visualEditor, {
      clipboardData: {
        getData: (type: string) => {
          if (type === 'text/html') return '<p><strong>Pasted</strong> <a href="javascript:alert(1)">unsafe</a><img src="http://example.com/unsafe.png" alt="unsafe image"></p><script>alert(1)</script>';
          if (type === 'text/plain') return 'Pasted unsafe';
          return '';
        },
        types: ['text/html', 'text/plain'],
      },
    });

    await waitFor(() => expect(onChange.mock.calls.length).toBeGreaterThan(previousCalls));
    const latest = onChange.mock.lastCall?.[0];
    expect(latest).toContain('**Pasted**');
    expect(latest).not.toContain('javascript:');
    expect(latest).not.toContain('http://example.com/unsafe.png');
    expect(latest).not.toContain('<script');
  });
});

describe('MarkdownEditor ref', () => {
  it('forwards the editor handle through the lazy boundary', () => {
    const ref = createRef<MarkdownEditorHandle>();
    render(
      <LanguageProvider>
        <MarkdownEditor
          ref={ref}
          value={'| Plan | Price |\n| --- | --- |\n| Studio | 49 |'}
          onChange={vi.fn()}
          testId="markdown-editor"
          aria-label="Article body"
        />
      </LanguageProvider>,
    );

    act(() => ref.current?.focus());

    expect(screen.getByTestId('markdown-editor-markdown')).toHaveFocus();
  });
});

describe('MarkdownEditor loading', () => {
  const CORE_MODULE = './MarkdownEditorCore.js';
  const focusEditor = vi.fn();

  const StubEditor = ({ ref, value }: MarkdownEditorProps) => {
    useImperativeHandle(ref, () => ({ clear: () => undefined, focus: focusEditor }), []);
    return <div data-testid="stub-editor">{value}</div>;
  };

  const importFreshEditor = async () => {
    vi.resetModules();
    const [{ MarkdownEditor: FreshEditor, preloadMarkdownEditor }, { LanguageProvider: FreshLanguageProvider }] = await Promise.all([
      import('./MarkdownEditor.js'),
      import('../../i18n/index.js'),
    ]);
    const editor = (ref?: MarkdownEditorProps['ref']) => (
      <FreshLanguageProvider>
        <FreshEditor value="Draft" onChange={vi.fn()} minRows={4} aria-label="Article body" {...(ref === undefined ? {} : { ref })} />
      </FreshLanguageProvider>
    );
    return { preloadMarkdownEditor, editor };
  };

  afterEach(() => {
    vi.doUnmock(CORE_MODULE);
    vi.resetModules();
    vi.restoreAllMocks();
    focusEditor.mockClear();
  });

  it('renders without a loading state once the editor is preloaded', () => {
    render(<ControlledEditor initialValue="Ready" />);

    expect(screen.getByTestId('markdown-editor')).toBeInTheDocument();
    expect(screen.queryByTestId('markdown-editor-loading')).not.toBeInTheDocument();
  });

  it('shows a placeholder until the editor chunk arrives, then the editor with its handle', async () => {
    let deliverChunk: (module: { MarkdownEditor: typeof StubEditor }) => void = () => undefined;
    const chunk = new Promise<{ MarkdownEditor: typeof StubEditor }>((resolve) => {
      deliverChunk = resolve;
    });
    vi.doMock(CORE_MODULE, () => chunk);
    const { editor } = await importFreshEditor();
    const ref = createRef<MarkdownEditorHandle>();

    render(editor(ref));

    expect(screen.getByRole('status', { name: en.common.loading })).toHaveAttribute('data-testid', 'markdown-editor-loading');
    expect(screen.queryByTestId('stub-editor')).not.toBeInTheDocument();

    deliverChunk({ MarkdownEditor: StubEditor });

    expect(await screen.findByTestId('stub-editor')).toHaveTextContent('Draft');
    expect(screen.queryByTestId('markdown-editor-loading')).not.toBeInTheDocument();
    ref.current?.focus();
    expect(focusEditor).toHaveBeenCalledTimes(1);
  });

  it('renders at once after an explicit preload', async () => {
    vi.doMock(CORE_MODULE, () => ({ MarkdownEditor: StubEditor }));
    const { preloadMarkdownEditor, editor } = await importFreshEditor();

    await preloadMarkdownEditor();
    render(editor());

    expect(screen.getByTestId('stub-editor')).toBeInTheDocument();
  });

  it('offers a retry when the editor chunk fails to load and recovers on the next attempt', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const user = userEvent.setup();
    vi.doMock(CORE_MODULE, () => Promise.reject(new Error('Failed to fetch dynamically imported module')));
    const { editor } = await importFreshEditor();

    render(editor());

    const failure = await screen.findByTestId('markdown-editor-load-error');
    expect(failure).toHaveTextContent(en.markdownEditor.loadFailed);

    vi.doMock(CORE_MODULE, () => ({ MarkdownEditor: StubEditor }));
    await user.click(screen.getByRole('button', { name: en.common.retry }));

    expect(await screen.findByTestId('stub-editor')).toBeInTheDocument();
    expect(screen.queryByTestId('markdown-editor-load-error')).not.toBeInTheDocument();
  });

  it('leaves a failure inside the loaded editor to the surrounding error boundary', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const BrokenEditor = (): never => {
      throw new Error('Editor crashed');
    };
    vi.doMock(CORE_MODULE, () => ({ MarkdownEditor: BrokenEditor }));
    const { preloadMarkdownEditor, editor } = await importFreshEditor();
    await preloadMarkdownEditor();

    render(
      <ErrorBoundary fallback={(error) => <p role="alert">{error instanceof Error ? error.message : ''}</p>}>
        {editor()}
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Editor crashed');
    expect(screen.queryByTestId('markdown-editor-load-error')).not.toBeInTheDocument();
  });
});
