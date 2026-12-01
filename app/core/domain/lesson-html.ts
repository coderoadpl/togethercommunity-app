import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';

import {
  LESSON_CONTENT_PROPOSAL_LIMITS,
  proposedAddressProblem,
  proposedCharacterProblem,
  refusedHtmlAttribute,
  refusedHtmlElement,
  type LessonContentProblem,
} from './lesson-content-proposal.js';

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const ALLOWED_ELEMENTS = [
  'p', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'u', 's', 'code', 'pre', 'blockquote', 'br', 'hr', 'a',
] as const;

export type LessonHtmlElement = (typeof ALLOWED_ELEMENTS)[number];

export type LessonHtmlNode =
  | { kind: 'text'; text: string }
  | { kind: 'element'; name: LessonHtmlElement; href: string | null; children: LessonHtmlNode[] };

export type LessonHtmlReading = { accepted: true; nodes: LessonHtmlNode[] } | { accepted: false; problem: LessonContentProblem };

export const LESSON_HTML_CHECK_MESSAGES = {
  element: 'the HTML holds an element that is not allowed',
  attribute: 'the HTML holds an attribute that is not allowed',
  depth: `the HTML may nest elements at most ${String(LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxDepth)} deep`,
} as const;

type ChildNode = DefaultTreeAdapterTypes.ChildNode;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;

const isAllowedElement = (name: string): name is LessonHtmlElement => ALLOWED_ELEMENTS.some((allowed) => allowed === name);

const textProblem = (text: string | null): LessonContentProblem | null => text === null ? null : { message: text };

const nodeProblem = (node: ChildNode, hrefs: string[], read: LessonHtmlNode[]): LessonContentProblem | null => {
  if (node.nodeName === '#comment') return { message: 'HTML comments are not allowed' };
  if ('value' in node) {
    read.push({ kind: 'text', text: node.value });
    return textProblem(proposedCharacterProblem(node.value, 'the HTML text', true));
  }
  if (!('tagName' in node)) return null;
  const name = node.tagName;
  if (node.namespaceURI !== HTML_NAMESPACE || !isAllowedElement(name)) {
    return { message: LESSON_HTML_CHECK_MESSAGES.element, details: refusedHtmlElement(name) };
  }
  let href: string | null = null;
  for (const attribute of node.attrs) {
    if (name !== 'a' || attribute.name !== 'href') {
      return { message: LESSON_HTML_CHECK_MESSAGES.attribute, details: refusedHtmlAttribute(name, attribute.name) };
    }
    hrefs.push(attribute.value);
    href = attribute.value;
  }
  const children: LessonHtmlNode[] = [];
  read.push({ kind: 'element', name, href, children });
  return childrenProblem(node.childNodes, hrefs, children);
};

const childrenProblem = (nodes: ChildNode[], hrefs: string[], read: LessonHtmlNode[]): LessonContentProblem | null => {
  for (const node of nodes) {
    const problem = nodeProblem(node, hrefs, read);
    if (problem !== null) return problem;
  }
  return null;
};

const nestsTooDeep = (root: ParentNode): boolean => {
  const pending: { node: ParentNode; depth: number }[] = [{ node: root, depth: 0 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const child of next.node.childNodes) {
      if (!('childNodes' in child)) continue;
      const depth = next.depth + 1;
      if (depth > LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxDepth) return true;
      pending.push({ node: child, depth });
    }
  }
  return false;
};

const hrefProblem = (hrefs: readonly string[]): string | null => {
  for (const [index, href] of hrefs.entries()) {
    const problem = proposedAddressProblem(href, `the address of link ${String(index + 1)} in the HTML`);
    if (problem !== null) return problem;
  }
  return null;
};

const refused = (problem: LessonContentProblem): LessonHtmlReading => ({ accepted: false, problem });

export const readLessonHtml = (html: string): LessonHtmlReading => {
  const raw = proposedCharacterProblem(html, 'the HTML', true);
  if (raw !== null) return refused({ message: raw });
  const fragment = parseFragment(html);
  if (nestsTooDeep(fragment)) return refused({ message: LESSON_HTML_CHECK_MESSAGES.depth });
  const hrefs: string[] = [];
  const nodes: LessonHtmlNode[] = [];
  const tree = childrenProblem(fragment.childNodes, hrefs, nodes);
  if (tree !== null) return refused(tree);
  if (serialize(fragment) !== html) return refused({ message: 'write the HTML in its canonical form' });
  const address = hrefProblem(hrefs);
  return address === null ? { accepted: true, nodes } : refused({ message: address });
};

export const htmlBlockProblem = (html: string): LessonContentProblem | null => {
  const reading = readLessonHtml(html);
  return reading.accepted ? null : reading.problem;
};
