import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5';

export interface HtmlElement {
  tag: string;
  attributes: Record<string, string>;
  text: string;
}

const elementsWithin = (parent: DefaultTreeAdapterTypes.ParentNode): HtmlElement[] =>
  parent.childNodes.filter((node) => defaultTreeAdapter.isElementNode(node)).flatMap((element) => [
    {
      tag: element.tagName,
      attributes: Object.fromEntries(element.attrs.map(({ name, value }) => [name, value])),
      text: element.childNodes.filter((node) => defaultTreeAdapter.isTextNode(node)).map(({ value }) => value).join(''),
    },
    ...elementsWithin(element),
  ]);

export const htmlElements = (html: string): HtmlElement[] => elementsWithin(parse(html));

export const htmlOutline = (html: string) => htmlElements(html).map(({ tag, attributes }) => ({ tag, attributes: Object.keys(attributes) }));

export const htmlScripts = (html: string): HtmlElement[] => htmlElements(html).filter(({ tag }) => tag === 'script');

export const htmlStructuredData = (html: string): unknown =>
  JSON.parse(htmlScripts(html).find(({ attributes }) => attributes['type'] === 'application/ld+json')?.text ?? 'null');
