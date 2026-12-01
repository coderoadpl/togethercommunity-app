import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';

import {
  proposedAddressProblem,
  proposedCharacterProblem,
  lessonContentRefusal,
  proposedEntryProblem,
  type LessonContentRefusal,
  type ProposedLessonContentEntry,
} from '#core/domain/index.js';

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const ALLOWED_ELEMENTS = new Set([
  'p', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'u', 's', 'code', 'pre', 'blockquote', 'br', 'hr', 'a',
]);

type ChildNode = DefaultTreeAdapterTypes.ChildNode;

const nodeProblem = (node: ChildNode, hrefs: string[]): string | null => {
  if (node.nodeName === '#comment') return 'HTML comments are not allowed';
  if ('value' in node) return proposedCharacterProblem(node.value, 'the HTML text', true);
  if (!('tagName' in node)) return null;
  if (node.namespaceURI !== HTML_NAMESPACE || !ALLOWED_ELEMENTS.has(node.tagName)) return `<${node.tagName}> is not allowed`;
  for (const attribute of node.attrs) {
    if (node.tagName !== 'a' || attribute.name !== 'href') return `attribute ${attribute.name} is not allowed on <${node.tagName}>`;
    hrefs.push(attribute.value);
  }
  return childrenProblem(node.childNodes, hrefs);
};

const childrenProblem = (nodes: ChildNode[], hrefs: string[]): string | null => {
  for (const node of nodes) {
    const problem = nodeProblem(node, hrefs);
    if (problem !== null) return problem;
  }
  return null;
};

const hrefProblem = (hrefs: readonly string[]): string | null => {
  for (const [index, href] of hrefs.entries()) {
    const problem = proposedAddressProblem(href, `the address of link ${String(index + 1)} in the HTML`);
    if (problem !== null) return problem;
  }
  return null;
};

export const htmlBlockProblem = (html: string): string | null => {
  const raw = proposedCharacterProblem(html, 'the HTML', true);
  if (raw !== null) return raw;
  const fragment = parseFragment(html);
  const hrefs: string[] = [];
  const tree = childrenProblem(fragment.childNodes, hrefs);
  if (tree !== null) return tree;
  if (serialize(fragment) !== html) return 'write the HTML in its canonical form';
  return hrefProblem(hrefs);
};

export const proposedLessonContentRefusal = (
  contents: readonly ProposedLessonContentEntry[],
): LessonContentRefusal | null => {
  for (const [index, entry] of contents.entries()) {
    const problem = 'kept' in entry || entry.type !== 'html' ? proposedEntryProblem(entry) : htmlBlockProblem(entry.html);
    if (problem !== null) return lessonContentRefusal(index + 1, problem);
  }
  return null;
};
