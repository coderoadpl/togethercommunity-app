import { z } from 'zod';

export const SALES_LINK_VARIANT_PARAM = 'variant';
export const salesLinkVariantSelectionSchema = z.object({
  productId: z.string().min(1),
  variantProductId: z.string().min(1),
}).strict();
export type SalesLinkVariantSelection = z.infer<typeof salesLinkVariantSelectionSchema>;

export const distinctProductChoiceExists = (choices: readonly (readonly string[])[]): boolean => {
  const lineHolding = new Map<string, number>();
  const assignProduct = (line: number, tried: Set<string>): boolean =>
    (choices[line] ?? []).some((productId) => {
      if (tried.has(productId)) return false;
      tried.add(productId);
      const holder = lineHolding.get(productId);
      if (holder !== undefined && !assignProduct(holder, tried)) return false;
      lineHolding.set(productId, line);
      return true;
    });
  return choices.every((_, line) => assignProduct(line, new Set()));
};

export const formatSalesLinkVariantParam = (selection: SalesLinkVariantSelection): string =>
  `${selection.productId}.${selection.variantProductId}`;

export const parseSalesLinkVariantParams = (values: readonly string[]): SalesLinkVariantSelection[] =>
  values.slice(0, 50).flatMap((value) => {
    const separator = value.indexOf('.');
    return value.length > 200 || separator < 1 || separator === value.length - 1
      ? [] : [{ productId: value.slice(0, separator), variantProductId: value.slice(separator + 1) }];
  });
