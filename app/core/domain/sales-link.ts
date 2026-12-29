import { z } from 'zod';
import { currencySchema, productCoverUrlSchema, productImageSchema, productSlugSchema, productTypeSchema } from './product.js';
import { publicProductPersonalizationSchema } from './personalization.js';
import { publicProductComplianceSchema, publicProductVariantSchema, variantGroupSchema, variantLabelSchema } from './product-compliance.js';
import { productVatRateSchema } from './product-vat.js';
import { deliveryMethodSchema } from './shipping.js';

export const SALES_LINK_TIME_ZONE = 'Europe/Warsaw';

const httpsUrlSchema = z.string().url().regex(/^https:\/\//iu).max(2000);
const cancelReturnUrlSchema = z.string().trim().pipe(httpsUrlSchema.or(z.literal(''))).nullable()
  .transform((value) => value === '' ? null : value).optional();

const credentialFreeReturnOrigin = (requested: string): string | null => {
  const url = new URL(requested);
  return url.username === '' && url.password === '' ? url.origin : null;
};

export const resolveCancelReturnUrl = (
  configured: string | null | undefined,
  requested?: string,
  workspaceOrigins: readonly string[] = [],
): string | undefined => {
  const fallback = configured ?? undefined;
  const parsed = httpsUrlSchema.safeParse(requested);
  if (!parsed.success) return fallback;
  const accepted = configured == null ? workspaceOrigins : [...workspaceOrigins, new URL(configured).origin];
  const origin = credentialFreeReturnOrigin(parsed.data);
  return origin !== null && accepted.includes(origin) ? parsed.data : fallback;
};

export const salesLinkPresentationFieldsSchema = z.object({
  variantGroup: variantGroupSchema.nullable().default(null),
  variantLabel: variantLabelSchema.nullable().default(null),
  coverUrl: productCoverUrlSchema.nullable().default(null),
});
type SalesLinkVariantFields = Pick<z.input<typeof salesLinkPresentationFieldsSchema>, 'variantGroup' | 'variantLabel'>;
const pairedVariant = ({ variantGroup, variantLabel }: SalesLinkVariantFields) =>
  (variantGroup == null) === (variantLabel == null);
const optionalPresentationFields = salesLinkPresentationFieldsSchema.partial().shape;
const pairedVariantMessage = 'Set both the variant group and label or leave both empty';
export const salesLinkPresentationSchema = salesLinkPresentationFieldsSchema.refine(pairedVariant, pairedVariantMessage);

const fields = {
  slug: productSlugSchema,
  title: z.string().trim().min(1).max(200),
  heading: z.string().trim().min(1).max(200),
  description: z.string().max(50000).default(''),
  productIds: z.array(z.string().min(1)).min(1).max(50).refine((ids) => new Set(ids).size === ids.length, 'Each product may appear only once'),
  active: z.boolean().default(false),
  listed: z.boolean().default(false),
  validFrom: z.string().datetime().nullable().default(null),
  validTo: z.string().datetime().nullable().default(null),
  cancelReturnUrl: cancelReturnUrlSchema,
};
const validWindow = (value: { validFrom: string | null; validTo: string | null }) => value.validFrom === null || value.validTo === null || Date.parse(value.validFrom) < Date.parse(value.validTo);
export const salesLinkInputSchema = z.object({ ...fields, ...optionalPresentationFields }).strict()
  .refine(validWindow, 'Validity end must follow its start').refine(pairedVariant, pairedVariantMessage);
export const salesLinkUpdateSchema = z.object({ ...fields, ...optionalPresentationFields, id: z.string().min(1), expectedRevision: z.number().int().positive() }).strict()
  .superRefine((value, ctx) => {
    if (!validWindow(value)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Validity end must follow its start' });
    if (value.variantGroup !== undefined && value.variantLabel !== undefined && !pairedVariant(value)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: pairedVariantMessage });
    }
  });
export const salesLinkDeleteInputSchema = z.object({ id: z.string().min(1), expectedRevision: z.number().int().positive().optional() }).strict();
export const salesLinkSchema = z.object({ ...fields, ...salesLinkPresentationFieldsSchema.shape, id: z.string(), tenantId: z.string(), revision: z.number().int().positive(), createdAt: z.string().datetime(), updatedAt: z.string().datetime() })
  .refine(validWindow, 'Validity end must follow its start').refine(pairedVariant, pairedVariantMessage);
const salesLinkLineSchema = z.object({
  baseProductId: z.string().optional(), variants: z.array(publicProductVariantSchema).default([]),
  productId: z.string(), name: z.string(), coverUrl: z.string().nullable().default(null), images: z.array(productImageSchema).default([]), type: productTypeSchema, deliveryMethod: deliveryMethodSchema.default('pickup'), compliance: publicProductComplianceSchema.nullable().default(null), personalization: publicProductPersonalizationSchema.nullable().default(null), grossCents: z.number().int().nonnegative(), netCents: z.number().int().nonnegative(), vatCents: z.number().int().nonnegative(), vatRate: productVatRateSchema, vatExemptionBasis: z.string().nullable(),
  maxQuantity: z.number().int().min(0).default(1),
});
export const salesLinkOfferSchema = z.object({
  salesLink: z.object({ ...salesLinkPresentationFieldsSchema.shape, slug: fields.slug, heading: fields.heading, description: fields.description, validFrom: fields.validFrom, validTo: fields.validTo }),
  descriptionHtml: z.string(),
  lines: z.array(salesLinkLineSchema).min(1),
  currency: currencySchema,
  currencies: z.array(currencySchema).optional(),
  prices: z.array(z.object({ currency: currencySchema, totalCents: z.number().int().nonnegative() })).optional(),
  totalCents: z.number().int().nonnegative(),
  soldOut: z.boolean().default(false),
  available: z.number().int().min(0).nullable().default(null),
});
export type SalesLink = z.output<typeof salesLinkSchema>;
export const salesLinkAvailable = (link: SalesLink, now: string): boolean => link.active
  && (link.validFrom === null || Date.parse(now) >= Date.parse(link.validFrom))
  && (link.validTo === null || Date.parse(now) < Date.parse(link.validTo));
