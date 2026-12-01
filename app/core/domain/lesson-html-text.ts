import { LESSON_CONTENT_PROPOSAL_LIMITS } from './lesson-content-proposal.js';
import { readLessonHtml, type LessonHtmlElement, type LessonHtmlNode } from './lesson-html.js';

export type LessonHtmlTextMarker = 'horizontal-rule';

export type LessonHtmlTextMarkerWords = Readonly<Record<LessonHtmlTextMarker, string>>;

export type LessonHtmlTextPart =
  | { kind: 'text'; text: string }
  | { kind: 'address'; number: number }
  | { kind: 'marker'; marker: LessonHtmlTextMarker };

export type LessonHtmlTextLine = readonly LessonHtmlTextPart[];

export type LessonHtmlText =
  | { available: true; lines: LessonHtmlTextLine[]; addresses: string[] }
  | { available: false };

export const lessonHtmlAddressNumber = (index: number): number => index + 1;

export const lessonHtmlAddressMark = (number: number): string => `[${String(number)}]`;

export const lessonHtmlTextLine = (line: LessonHtmlTextLine, markers: LessonHtmlTextMarkerWords): string =>
  line.map((part) => {
    if (part.kind === 'text') return part.text;
    return part.kind === 'address' ? lessonHtmlAddressMark(part.number) : `[${markers[part.marker]}]`;
  }).join('');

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

export const lessonHtmlText = (html: string): LessonHtmlText => {
  if (html.length === 0 || html.length > LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxLength) return { available: false };
  const reading = readLessonHtml(html);
  return reading.accepted ? { available: true, ...textView(reading.nodes) } : { available: false };
};
