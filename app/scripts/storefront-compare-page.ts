import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { z } from 'zod';

const MAX_TEXT_LENGTH = 500;
const MAX_AMOUNT_LENGTH = 20;
const MAX_STRUCTURED_DATA_DEPTH = 5;

export const cleanText = (raw: string): string =>
  raw.replace(/\s+/gu, ' ').replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, '').normalize('NFC').trim().slice(0, MAX_TEXT_LENGTH);

const factSchema = z.object({
  value: z.string().transform(cleanText),
  source: z.enum(['structured data', 'head tags']),
});

export const pageFactsSchema = z.object({
  product: factSchema.nullable(),
  price: factSchema.nullable(),
  note: z.string().transform(cleanText).nullable(),
});

export type PageFact = z.infer<typeof factSchema>;
export type PageFacts = z.infer<typeof pageFactsSchema>;

export const factsNotRead = (note: string): PageFacts => ({ product: null, price: null, note });

const recordSchema = z.record(z.string(), z.unknown());
type JsonRecord = z.infer<typeof recordSchema>;

const asRecord = (value: unknown): JsonRecord | null => {
  const parsed = recordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const asList = (value: unknown): readonly unknown[] => {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
};

const isProduct = (record: JsonRecord): boolean =>
  asList(record['@type']).some((type) => typeof type === 'string' && /^(?:https?:\/\/schema\.org\/)?Product$/u.test(type));

const productRecords = (value: unknown, depth = 0): JsonRecord[] => {
  if (depth > MAX_STRUCTURED_DATA_DEPTH) return [];
  if (Array.isArray(value)) return value.flatMap((item) => productRecords(item, depth + 1));
  const record = asRecord(value);
  if (record === null) return [];
  if (isProduct(record)) return [record];
  return [record['@graph'], record['mainEntity']].flatMap((nested) => productRecords(nested, depth + 1));
};

interface Price {
  amount: string;
  currency: string;
}

const canonicalAmount = (raw: unknown): string | null => {
  const text = typeof raw === 'number' ? String(raw) : raw;
  if (typeof text !== 'string' || text.length > MAX_AMOUNT_LENGTH) return null;
  const match = /^0*(\d+)(?:\.(\d+?)0*)?$/u.exec(text.trim());
  return match === null ? null : `${match[1] ?? '0'}.${(match[2] ?? '').padEnd(2, '0')}`;
};

const priceOf = (amount: unknown, currency: unknown): Price | null => {
  const canonical = canonicalAmount(amount);
  if (canonical === null || typeof currency !== 'string' || !/^[a-z]{3}$/iu.test(currency.trim())) return null;
  return { amount: canonical, currency: currency.trim().toUpperCase() };
};

const offerPrices = (offer: JsonRecord): Price[] => {
  const stated = priceOf(offer['price'] ?? offer['lowPrice'], offer['priceCurrency']);
  if (stated !== null) return [stated];
  return asList(offer['priceSpecification'])
    .map(asRecord)
    .filter((specification) => specification !== null)
    .map((specification) => priceOf(specification['price'], specification['priceCurrency'] ?? offer['priceCurrency']))
    .filter((price) => price !== null);
};

const lowestPrice = (prices: readonly Price[]): string | null => {
  const [first, ...rest] = prices;
  if (first === undefined || rest.some((price) => price.currency !== first.currency)) return null;
  const lowest = rest.reduce((low, price) => (Number(price.amount) < Number(low.amount) ? price : low), first);
  return `${lowest.amount} ${lowest.currency}`;
};

const productPrice = (product: JsonRecord): string | null =>
  lowestPrice(asList(product['offers']).map(asRecord).filter((offer) => offer !== null).flatMap(offerPrices));

const onlyValue = (values: readonly (string | null)[]): string | null => {
  const distinct = new Set(values.filter((value) => value !== null && value !== ''));
  const [only] = distinct;
  return distinct.size === 1 && only !== undefined ? only : null;
};

interface HeadData {
  meta: ReadonlyMap<string, string>;
  structuredData: readonly string[];
}

const attribute = (element: DefaultTreeAdapterTypes.Element, name: string): string | undefined =>
  element.attrs.find((candidate) => candidate.name === name)?.value;

const elementText = (element: DefaultTreeAdapterTypes.Element): string =>
  element.childNodes.map((node) => ('value' in node ? node.value : '')).join('');

const readHeadData = (html: string): HeadData => {
  const meta = new Map<string, string>();
  const structuredData: string[] = [];
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(html)];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if ('tagName' in node && node.tagName === 'meta') {
      const name = (attribute(node, 'property') ?? attribute(node, 'name') ?? '').toLowerCase();
      if (!meta.has(name)) meta.set(name, cleanText(attribute(node, 'content') ?? ''));
    }
    if ('tagName' in node && node.tagName === 'script' && attribute(node, 'type')?.trim().toLowerCase() === 'application/ld+json') {
      structuredData.push(elementText(node));
    }
    if ('childNodes' in node) {
      for (const child of node.childNodes.toReversed()) pending.push(child);
    }
  }
  return { meta, structuredData };
};

const parseJson = (source: string): { ok: true; value: unknown } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(source) };
  } catch {
    return { ok: false };
  }
};

const withoutSiteName = (title: string, siteName: string): string => {
  if (siteName === '' || !title.endsWith(siteName)) return title;
  const start = title.slice(0, -siteName.length);
  const separator = /\s[·|–—:-]\s$/u.exec(start);
  return separator === null ? title : start.slice(0, separator.index);
};

const headPrice = (meta: ReadonlyMap<string, string>): string | null => {
  const prices = ['product:price', 'og:price']
    .map((prefix) => priceOf(meta.get(`${prefix}:amount`), meta.get(`${prefix}:currency`)))
    .filter((price) => price !== null);
  return lowestPrice(prices.slice(0, 1));
};

const fact = (fromStructuredData: string | null, fromHeadTags: string | null): PageFact | null => {
  if (fromStructuredData !== null) return { value: fromStructuredData, source: 'structured data' };
  return fromHeadTags === null || fromHeadTags === '' ? null : { value: fromHeadTags, source: 'head tags' };
};

export const readPageFacts = (html: string): PageFacts => {
  const { meta, structuredData } = readHeadData(html);
  const documents = structuredData.map(parseJson);
  const products = documents.flatMap((document) => (document.ok ? productRecords(document.value) : []));
  const names = products.map((product) => (typeof product['name'] === 'string' ? cleanText(product['name']) : null));
  const name = onlyValue(names);
  const severalProducts = new Set(names.filter((candidate) => candidate !== null)).size > 1;
  const title = withoutSiteName(meta.get('og:title') ?? '', meta.get('og:site_name') ?? '');
  const notes = [
    ...(documents.some((document) => !document.ok) ? ['malformed structured data'] : []),
    ...(severalProducts ? ['structured data names several products'] : []),
  ];
  return {
    product: fact(name, title),
    price: fact(severalProducts ? null : onlyValue(products.map(productPrice)), headPrice(meta)),
    note: notes.length === 0 ? null : notes.join('; '),
  };
};
