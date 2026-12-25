import { z } from 'zod';

import { productPersonalizationSchema } from './personalization.js';
import { productComplianceSchema, variantGroupSchema, variantLabelSchema, variantPositionSchema } from './product-compliance.js';
import { productVatFields } from './product-vat.js';
import { deliveryMethodSchema } from './shipping.js';
import { DEFAULT_PARCEL_TEMPLATE, parcelTemplateSchema } from './shipx.js';

import { slugify } from './slug.js';

export const currencySchema = z.string().regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter uppercase code');

export const SUPPORTED_CURRENCIES = ['PLN', 'EUR', 'USD'] as const;
export const supportedCurrencySchema = z.enum(SUPPORTED_CURRENCIES);
export const currencyParameterSchema = z.array(supportedCurrencySchema).max(1).transform((values) => values[0]);
export type SupportedCurrency = z.infer<typeof supportedCurrencySchema>;

export const PRODUCT_TYPES = ['course', 'digital_download', 'membership', 'physical'] as const;

export const productVisibilitySchema = z.enum(['listed', 'unlisted']);

export type ProductVisibility = z.infer<typeof productVisibilitySchema>;

export const productSalesChannelSchema = z.enum(['any', 'sales_links_only']);

export type ProductSalesChannel = z.infer<typeof productSalesChannelSchema>;

export const productTypeSchema = z.enum(PRODUCT_TYPES);

export type ProductType = z.infer<typeof productTypeSchema>;

export const productSlugSchema = z
  .string()
  .trim()
  .min(1, 'Slug must not be empty')
  .max(100, 'Slug too long')
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must contain lowercase letters, numbers and hyphens only');

const newProductDescriptionSchema = z.string().max(50_000, 'Description too long');

export const productCoverUrlSchema = z.union([
  z
    .string()
    .trim()
    .url('Cover must be a valid URL')
    .regex(/^https?:\/\//iu, 'Cover URL must use HTTP or HTTPS'),
  z.string().trim().regex(/^\/\S+$/),
]);

export const PRODUCT_IMAGES_MAX = 12;
export const PRODUCT_IMAGE_ALT_MAX_LENGTH = 250;

export const productImageSchema = z.object({
  url: productCoverUrlSchema,
  alt: z.string().trim().max(PRODUCT_IMAGE_ALT_MAX_LENGTH, 'Image alt text too long').default(''),
});

export type ProductImage = z.infer<typeof productImageSchema>;

export const productImagesSchema = z
  .array(productImageSchema)
  .max(PRODUCT_IMAGES_MAX, `A product holds at most ${String(PRODUCT_IMAGES_MAX)} images`)
  .superRefine((images, ctx) => {
    const seen = new Set<string>();
    images.forEach((image, index) => {
      if (seen.has(image.url)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'url'], message: 'Each product image URL may appear only once' });
      }
      seen.add(image.url);
    });
  });

export const productSlugFromTitle = (title: string): string => slugify(title, { maxLength: 100 });

const PRICE_MAJOR_PATTERN = /^\d+([.,]\d{1,2})?$/;

/**
 * Parses a price entered in major currency units (e.g. `199`, `199.99` or the
 * Polish `199,99`) into an integer number of minor units (cents/grosze),
 * rejecting more than two decimals. Integer arithmetic avoids the float drift
 * of `amount * 100`.
 */
export const priceMajorSchema = z
  .string()
  .trim()
  .regex(PRICE_MAJOR_PATTERN, 'Price must be a non-negative amount with at most two decimals')
  .transform((value) => {
    const [whole = '0', fraction = ''] = value.replace(',', '.').split('.');
    return Number.parseInt(whole, 10) * 100 + Number.parseInt(fraction.padEnd(2, '0'), 10);
  });

const courseAccessItemSchema = z
  .object({
    level: z.literal('course'),
    courseId: z.string().min(1),
    excludedModuleIds: z.array(z.string().min(1)).optional(),
  })
  .strict();

const modulesAccessItemSchema = z
  .object({
    level: z.literal('modules'),
    courseId: z.string().min(1),
    moduleIds: z.array(z.string().min(1)).min(1, 'Select at least one module'),
  })
  .strict();

const lessonsAccessItemSchema = z
  .object({
    level: z.literal('lessons'),
    courseId: z.string().min(1),
    lessonIds: z.array(z.string().min(1)).min(1, 'Select at least one lesson'),
  })
  .strict();

export const accessItemSchema = z.discriminatedUnion('level', [
  courseAccessItemSchema,
  modulesAccessItemSchema,
  lessonsAccessItemSchema,
]);

export type AccessItem = z.infer<typeof accessItemSchema>;

const sortedUnique = (values: readonly string[]): string[] => [...new Set(values)].sort();

const canonicalAccessItem = (item: AccessItem): string => {
  switch (item.level) {
    case 'course': {
      const excluded = sortedUnique(item.excludedModuleIds ?? []);
      return JSON.stringify(excluded.length === 0 ? [item.level, item.courseId] : [item.level, item.courseId, excluded]);
    }
    case 'modules':
      return JSON.stringify([item.level, item.courseId, sortedUnique(item.moduleIds)]);
    case 'lessons':
      return JSON.stringify([item.level, item.courseId, sortedUnique(item.lessonIds)]);
  }
};

const canonicalAccessItems = (items: readonly AccessItem[]): string[] => sortedUnique(items.map(canonicalAccessItem));

export const sameAccessItems = (left: readonly AccessItem[], right: readonly AccessItem[]): boolean =>
  JSON.stringify(canonicalAccessItems(left)) === JSON.stringify(canonicalAccessItems(right));

const storedAccessListSchema = z.array(accessItemSchema);

export const comparableAccessList = (value: unknown): unknown => {
  const parsed = storedAccessListSchema.safeParse(value);
  return parsed.success ? canonicalAccessItems(parsed.data) : value;
};

const accessItemIdList = (item: AccessItem): readonly string[] => {
  switch (item.level) {
    case 'course':
      return item.excludedModuleIds ?? [];
    case 'modules':
      return item.moduleIds;
    case 'lessons':
      return item.lessonIds;
  }
};

const accessItemIdField = (item: AccessItem): string =>
  item.level === 'course' ? 'excludedModuleIds' : item.level === 'modules' ? 'moduleIds' : 'lessonIds';

const refuseRepeatedAccess = (items: readonly AccessItem[], ctx: z.RefinementCtx): void => {
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    const ids = accessItemIdList(item);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index, accessItemIdField(item)], message: 'An access item must not repeat an id' });
    }
    const canonical = canonicalAccessItem(item);
    if (seen.has(canonical)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index], message: 'An access list must not repeat an item' });
    seen.add(canonical);
  }
};

export const productAccessIssuesSchema = z.object({
  productId: z.string(),
  productTitle: z.string(),
  missingCourseIds: z.array(z.string()),
  missingModuleIds: z.array(z.string()),
  missingLessonIds: z.array(z.string()),
  unreachableModuleIds: z.array(z.string()),
  unreachableLessonIds: z.array(z.string()),
});

export type ProductAccessIssues = z.infer<typeof productAccessIssuesSchema>;

export const productContentSchema = z.object({
  ...productVatFields,
  id: z.string(),
  tenantId: z.string(),
  type: productTypeSchema,
  slug: productSlugSchema,
  title: z.string().min(1).max(200),
  description: z.string(),
  coverUrl: productCoverUrlSchema.nullable(),
  images: productImagesSchema.optional(),
  priceCents: z.number().int().nonnegative(),
  currency: currencySchema,
  published: z.boolean(),
  visibility: productVisibilitySchema.default('listed'),
  salesChannel: productSalesChannelSchema.default('any'),
  deliveryMethod: deliveryMethodSchema.default('pickup'),
  parcelTemplate: parcelTemplateSchema.optional(),
  compliance: productComplianceSchema.nullable().optional(),
  variantGroup: variantGroupSchema.nullable().optional(),
  variantLabel: variantLabelSchema.nullable().optional(),
  variantPosition: variantPositionSchema.nullable().optional(),
  accessItems: z.array(accessItemSchema),
  checkoutConsentDefinitionIds: z.array(z.string().min(1)).optional(),
  legacyId: z.string().nullable(),
  createdAt: z.string().datetime(),
});

export const productSchema = productContentSchema.extend({
  personalization: productPersonalizationSchema.nullable().optional(),
});

export type Product = z.infer<typeof productSchema>;

export const SALES_LINKS_ONLY_MEMBERSHIP_MESSAGE = 'Sales links cannot sell memberships, so a membership cannot be limited to sales links';

export const salesChannelAllowed = (type: ProductType, salesChannel: ProductSalesChannel): boolean =>
  salesChannel === 'any' || type !== 'membership';

export const isCatalogueListed = (product: Pick<Product, 'visibility' | 'salesChannel'>): boolean =>
  product.visibility === 'listed' && product.salesChannel === 'any';

export const isStandalonePurchasable = (product: Pick<Product, 'published' | 'salesChannel'>): boolean =>
  product.published && product.salesChannel === 'any';

export const newProductSchema = z.object({
  ...productVatFields,
  type: productTypeSchema.default('course'),
  visibility: productVisibilitySchema.default('listed'),
  salesChannel: productSalesChannelSchema.default('any'),
  deliveryMethod: deliveryMethodSchema.default('pickup'),
  parcelTemplate: parcelTemplateSchema.default(DEFAULT_PARCEL_TEMPLATE),
  compliance: productComplianceSchema.nullable().optional(),
  personalization: productPersonalizationSchema.nullable().default(null),
  variantGroup: variantGroupSchema.nullable().optional(),
  variantLabel: variantLabelSchema.nullable().optional(),
  variantPosition: variantPositionSchema.nullable().optional(),
  slug: productSlugSchema.optional(),
  title: z.string().trim().min(1, 'Title must not be empty').max(200, 'Title too long'),
  description: newProductDescriptionSchema.default(''),
  coverUrl: productCoverUrlSchema.nullable().default(null),
  images: productImagesSchema.optional(),
  priceCents: z.number().int('Price must be a whole number of cents').nonnegative('Price must not be negative'),
  currency: supportedCurrencySchema.default('PLN'),
  accessItems: z.array(accessItemSchema).default([]),
});

export type NewProductInput = z.input<typeof newProductSchema>;

export const updateProductInputSchema = z.object({
  ...productVatFields,
  visibility: productVisibilitySchema.optional(),
  salesChannel: productSalesChannelSchema.optional(),
  deliveryMethod: deliveryMethodSchema.optional(),
  parcelTemplate: parcelTemplateSchema.optional(),
  compliance: productComplianceSchema.nullable().optional(),
  personalization: productPersonalizationSchema.nullable().optional(),
  variantGroup: variantGroupSchema.nullable().optional(),
  variantLabel: variantLabelSchema.nullable().optional(),
  variantPosition: variantPositionSchema.nullable().optional(),
  id: z.string().min(1),
  title: z.string().trim().min(1, 'Title must not be empty').max(200, 'Title too long').optional(),
  description: newProductDescriptionSchema.optional(),
  coverUrl: productCoverUrlSchema.nullable().optional(),
  images: productImagesSchema.optional(),
});

export type UpdateProductInput = z.input<typeof updateProductInputSchema>;
export type ProductUpdate = z.output<typeof updateProductInputSchema>;

export const updateProductAccessItemsInputSchema = z.object({
  id: z.string().min(1),
  accessItems: z.array(accessItemSchema),
  checkoutConsentDefinitionIds: z.array(z.string().min(1)).optional(),
});

export type UpdateProductAccessItemsInput = z.input<typeof updateProductAccessItemsInputSchema>;

export const uniqueAccessItemsSchema = z.array(accessItemSchema).superRefine(refuseRepeatedAccess);

export const setProductAccessInputSchema = z.object({
  id: z.string().min(1),
  accessItems: uniqueAccessItemsSchema,
});
