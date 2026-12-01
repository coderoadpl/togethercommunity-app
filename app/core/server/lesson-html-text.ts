import {
  LESSON_CONTENT_PROPOSAL_LIMITS,
  lessonHtmlAddressNumber,
  lessonHtmlTextSchema,
  newLessonHtmlBlocks,
  type ChangeProposal,
  type LessonHtmlText,
  type LessonHtmlTextEntry,
  type LessonHtmlTextLine,
  type LessonHtmlTextPart,
} from '#core/domain/index.js';

import { readLessonHtml, type LessonHtmlElement, type LessonHtmlNode } from './lesson-content-check.js';

const WHITE_SPACE_RUN = /[\t\n\f\r ]+/gu;
const LIST_INDENT = '  ';
const QUOTE_PREFIX = '> ';

interface Prefix {
  first: string;
  rest: string;
  used: boolean;
}

const repeated = (text: string): Prefix => ({ first: text, rest: text, used: false });

const textView = (nodes: readonly LessonHtmlNode[]): { lines: LessonHtmlTextLine[]; addresses: string[] } => {
  const lines: LessonHtmlTextLine[] = [];
  const addresses: string[] = [];
  const prefixes: Prefix[] = [];
  let line: LessonHtmlTextPart[] | null = null;
  let space = false;

  const started = (): LessonHtmlTextPart[] => {
    if (line !== null) return line;
    let prefix = '';
    for (const entry of prefixes) {
      prefix += entry.used ? entry.rest : entry.first;
      entry.used = true;
    }
    const opened: LessonHtmlTextPart[] = prefix === '' ? [] : [{ kind: 'text', text: prefix }];
    line = opened;
    return opened;
  };

  const append = (part: LessonHtmlTextPart): void => {
    const parts = started();
    const last = parts.at(-1);
    if (part.kind === 'text' && last?.kind === 'text') parts[parts.length - 1] = { kind: 'text', text: `${last.text}${part.text}` };
    else parts.push(part);
  };

  const end = (force: boolean): void => {
    if (line === null && !force) return;
    lines.push(started());
    line = null;
    space = false;
  };

  const inlineText = (text: string): void => {
    for (const [index, word] of text.replace(WHITE_SPACE_RUN, ' ').split(' ').entries()) {
      if (index > 0 && line !== null) space = true;
      if (word === '') continue;
      append({ kind: 'text', text: space ? ` ${word}` : word });
      space = false;
    }
  };

  const preformattedText = (text: string): void => {
    for (const [index, segment] of text.split('\n').entries()) {
      if (index > 0) end(true);
      if (segment !== '') append({ kind: 'text', text: segment });
    }
  };

  const block = (
    children: readonly LessonHtmlNode[],
    pre: boolean,
    prefix: Prefix | null = null,
    list: LessonHtmlElement | null = null,
  ): void => {
    end(false);
    if (prefix !== null) prefixes.push(prefix);
    walk(children, pre, list);
    end(false);
    if (prefix !== null) prefixes.pop();
  };

  const listItem = (children: readonly LessonHtmlNode[], pre: boolean, marker: string): void => {
    const prefix = { first: marker, rest: LIST_INDENT, used: false };
    block(children, pre, prefix);
    if (prefix.used) return;
    prefixes.push(prefix);
    end(true);
    prefixes.pop();
  };

  const link = (href: string, children: readonly LessonHtmlNode[], pre: boolean): void => {
    addresses.push(href);
    const number = lessonHtmlAddressNumber(addresses.length - 1);
    walk(children, pre, null);
    if (space) append({ kind: 'text', text: ' ' });
    space = false;
    append({ kind: 'address', number });
  };

  const visit = (node: LessonHtmlNode, pre: boolean, list: LessonHtmlElement | null, item: number): void => {
    if (node.kind === 'text') {
      if (pre) preformattedText(node.text);
      else inlineText(node.text);
      return;
    }
    const { name, children } = node;
    switch (name) {
      case 'br':
        end(true);
        return;
      case 'hr':
        end(false);
        append({ kind: 'marker', marker: 'horizontal-rule' });
        end(false);
        return;
      case 'a':
        if (node.href === null) walk(children, pre, null);
        else link(node.href, children, pre);
        return;
      case 'ul':
      case 'ol':
        block(children, pre, repeated(list === 'ul' || list === 'ol' ? LIST_INDENT : ''), name);
        return;
      case 'li':
        listItem(children, pre, list === 'ol' ? `${String(item)}. ` : '- ');
        return;
      case 'blockquote':
        block(children, pre, repeated(QUOTE_PREFIX));
        return;
      case 'pre':
        block(children, true);
        return;
      case 'p':
      case 'h2':
      case 'h3':
      case 'h4':
        block(children, pre);
        return;
      case 'strong':
      case 'em':
      case 'b':
      case 'i':
      case 'u':
      case 's':
      case 'code':
        walk(children, pre, null);
    }
  };

  const walk = (nodes: readonly LessonHtmlNode[], pre: boolean, list: LessonHtmlElement | null): void => {
    let item = 0;
    for (const node of nodes) {
      if (node.kind === 'element' && node.name === 'li') item += 1;
      visit(node, pre, list, item);
    }
  };

  walk(nodes, false, null);
  end(false);
  return { lines, addresses };
};

const NOT_AVAILABLE: LessonHtmlText = { available: false };

export const lessonHtmlText = (html: string): LessonHtmlText => {
  if (html.length === 0 || html.length > LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxLength) return NOT_AVAILABLE;
  const reading = readLessonHtml(html);
  if (!reading.accepted) return NOT_AVAILABLE;
  const view = lessonHtmlTextSchema.safeParse({ available: true, ...textView(reading.nodes) });
  return view.success ? view.data : NOT_AVAILABLE;
};

export const lessonHtmlTextsOf = (
  proposal: Pick<ChangeProposal, 'operation' | 'input' | 'effect'>,
): LessonHtmlTextEntry[] | null =>
  newLessonHtmlBlocks(proposal)?.map(({ entry, html }) => ({ entry, text: lessonHtmlText(html) })) ?? null;
