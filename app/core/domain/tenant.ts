import { z } from 'zod';
import { metaCapiSettingsShape } from './meta-capi-settings.js';

import { analyticsTagIdSchema, analyticsMetaPixelIdSchema, analyticsConsentCookieNameSchema, analyticsConsentCookieValueSchema } from './checkout-analytics.js';

import { checkoutAppearanceSchema } from './checkout-appearance.js';
import { checkoutReturnOriginsSchema } from './checkout-return.js';
import { crossBorderVatSettingsInputSchema, crossBorderVatSettingsSchema } from './cross-border-settings.js';

import {
  domainDnsRecordStatusSchema,
  type DomainDnsRecord,
  tenantDomainStatusSchema,
  type DnsRecord,
  type TenantDomainProvider,
} from './custom-domain.js';
import { staffGrantSourceSchema, staffRoleSchema } from './identity.js';
import { languageSchema } from './language.js';
import { settingsStartedFromSchema } from './settings-started-from.js';
import { inpostGeowidgetTokenSchema, shippingRatesSchema, storedShippingRatesSchema } from './shipping.js';
import { storageCorsStatusSchema } from './storage.js';
import { storefrontSettingInputSchema, storefrontSettingSchema } from './storefront-setting.js';

export const TENANT_NAME_MAX_LENGTH = 100;
const tenantStatusSchema = z.enum(['active', 'suspended']);
const tenantPlanSchema = z.enum(['self_hosted', 'hosted', 'hosted_pro']);

export const tenantSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string().trim().min(1).max(TENANT_NAME_MAX_LENGTH),
  status: tenantStatusSchema,
  plan: tenantPlanSchema,
  contentVersion: z.number().int().positive(),
});

export type Tenant = z.infer<typeof tenantSchema>;

const RESERVED_TENANT_SLUGS = [
  'admin',
  'api',
  'app',
  'assets',
  'auth',
  'billing',
  'blog',
  'cdn',
  'dashboard',
  'dev',
  'docs',
  'ftp',
  'help',
  'login',
  'mail',
  'panel',
  'prod',
  'smtp',
  'start',
  'staging',
  'static',
  'status',
  'support',
  'www',
] as const;

export const isReservedTenantSlug = (slug: string): boolean =>
  RESERVED_TENANT_SLUGS.some((reserved) => reserved === slug);

/** BYO pointer: an absolute URL or a root-relative path served by the app itself. */
const brandingAssetUrlSchema = z.union([z.string().url(), z.string().regex(/^\/\S+$/)]);

export const accentColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const tenantBrandingSchema = z.object({
  logoUrl: brandingAssetUrlSchema.nullable().default(null),
  logoDarkUrl: brandingAssetUrlSchema.nullable().default(null),
  accentColor: accentColorSchema.nullable().default(null),
  accentLight: accentColorSchema.nullable().default(null),
  faviconUrl: brandingAssetUrlSchema.nullable().default(null),
});

export type TenantBranding = z.output<typeof tenantBrandingSchema>;

export const EMPTY_TENANT_BRANDING: TenantBranding = {
  logoUrl: null,
  logoDarkUrl: null,
  accentColor: null,
  accentLight: null,
  faviconUrl: null,
};

export type LogoBackground = 'light' | 'dark';

/** A tenant that uploaded only one variant gets it on both backgrounds. */
export const resolveTenantLogo = (
  branding: { logoUrl: string | null; logoDarkUrl?: string | null | undefined },
  background: LogoBackground,
): string | null => {
  const dark = branding.logoDarkUrl ?? null;
  return background === 'dark' ? dark ?? branding.logoUrl : branding.logoUrl ?? dark;
};

/** Branding assets may be stored as app-relative paths; e-mail and OG consumers need absolute URLs. */
export const absoluteBrandingAssetUrl = (value: string | null, baseUrl: string): string | null =>
  value === null ? null : new URL(value, baseUrl).toString();

export const TENANT_OG_TITLE_MAX_LENGTH = 70;
export const TENANT_OG_DESCRIPTION_MAX_LENGTH = 200;
export const SOCIAL_LINKS_MAX_COUNT = 8;
export const SOCIAL_LINK_LABEL_MAX_LENGTH = 40;

export const tenantSocialLinkSchema = z.object({
  label: z.string().trim().min(1).max(SOCIAL_LINK_LABEL_MAX_LENGTH),
  url: z.string().url().regex(/^https?:\/\//iu),
});

export type TenantSocialLink = z.output<typeof tenantSocialLinkSchema>;

const tenantSocialSchema = z.object({
  ogTitle: z.string().max(TENANT_OG_TITLE_MAX_LENGTH).nullable().default(null),
  ogDescription: z.string().max(TENANT_OG_DESCRIPTION_MAX_LENGTH).nullable().default(null),
  ogImageUrl: brandingAssetUrlSchema.nullable().default(null),
});

const invoiceVatModeSchema = z.enum(['rate', 'exempt']);
const exemptionBasisKindSchema = z.enum([
  'art_113_1',
  'art_113_9',
  'art_43_1',
  'other_statute',
  'other',
]);
const EXEMPTION_BASIS_MAX_LENGTH = 256;

export type ExemptionBasisKind = z.infer<typeof exemptionBasisKindSchema>;
export const invoiceVatTreatmentSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('rate'),
    percent: z.union([z.literal(5), z.literal(8), z.literal(23)]),
  }),
  z.object({
    kind: z.literal('exempt'),
    basisKind: exemptionBasisKindSchema,
    basis: z.string(),
  }),
]);
export type InvoiceVatTreatment = z.infer<typeof invoiceVatTreatmentSchema>;
export type InvoiceVatResolution =
  | { ok: true; treatment: InvoiceVatTreatment }
  | { ok: false; reason: 'unset' | 'exempt_basis_missing' };

export const signInNoticeSchema = z.object({
  enabled: z.boolean(),
  text: z.string().trim().max(600),
});
export type SignInNotice = z.infer<typeof signInNoticeSchema>;

const INVALID_SIGN_IN_NOTICE_EDIT = { message: `Send at least one valid field of: ${Object.keys(signInNoticeSchema.shape).join(', ')}` };

export const signInNoticeInputSchema = z.union([
  signInNoticeSchema,
  signInNoticeSchema.partial().strict()
    .refine((edit) => Object.values(edit).some((value) => value !== undefined), INVALID_SIGN_IN_NOTICE_EDIT),
], { errorMap: () => INVALID_SIGN_IN_NOTICE_EDIT });
export type SignInNoticeInput = z.infer<typeof signInNoticeInputSchema>;

export const mergeSignInNotice = (stored: SignInNotice, edit: SignInNoticeInput): SignInNotice => ({
  enabled: edit.enabled ?? stored.enabled,
  text: edit.text ?? stored.text,
});

export const tenantSettingsSchema = z.object({
  analyticsTagId: analyticsTagIdSchema.nullable().optional(),
  analyticsMetaPixelId: analyticsMetaPixelIdSchema.nullable().optional(),
  analyticsConsentCookieName: analyticsConsentCookieNameSchema.nullable().optional(),
  analyticsConsentCookieValue: analyticsConsentCookieValueSchema.nullable().optional(),
  analyticsLoadWithoutConsent: z.boolean().optional(),
  ...metaCapiSettingsShape,
  checkoutAppearance: checkoutAppearanceSchema.nullable().optional(),
  signInNotice: signInNoticeSchema.default({ enabled: false, text: '' }),
  name: tenantSchema.shape.name,
  defaultLanguage: languageSchema.optional(),
  socialLinks: z.array(tenantSocialLinkSchema).max(SOCIAL_LINKS_MAX_COUNT).default([]),
  billingPortalUrl: z.string().url().nullable(),
  bunnyStreamLibraryId: z.string().nullable(),
  bunnyStreamCdnHostname: z.string().nullable().default(null),
  logoUrl: brandingAssetUrlSchema.nullable().default(null),
  logoDarkUrl: brandingAssetUrlSchema.nullable().default(null),
  accentColor: accentColorSchema.nullable().default(null),
  accentLight: accentColorSchema.nullable().default(null),
  faviconUrl: brandingAssetUrlSchema.nullable().default(null),
  supportEmail: z.string().email().nullable().default(null),
  supportConfigured: z.boolean().optional(),
  supportUrl: z.string().url().nullable().default(null),
  termsUrl: z.string().url().nullable().default(null),
  privacyUrl: z.string().url().nullable().default(null),
  defaultHomeSpaceId: z.string().min(1).nullable().default(null),
  directMessagesEnabled: z.boolean().optional(),
  videoAutoplayDefault: z.boolean().optional(),
  memberVideoAutoplayOverride: z.boolean().optional(),
  autoIssueInvoices: z.boolean().optional(),
  ksefSubmissionMode: z.enum(['automatic', 'manual']).optional(),
  autoIssueInvoiceScope: z.enum(['b2b_only', 'all']).optional(),
  invoiceVatRatePercent: z.union([z.literal(5), z.literal(8), z.literal(23)]).nullable().optional(),
  invoiceVatMode: invoiceVatModeSchema.nullable().optional(),
  invoiceExemptionBasisKind: exemptionBasisKindSchema.nullable().optional(),
  invoiceExemptionBasis: z.string().trim().min(1).max(EXEMPTION_BASIS_MAX_LENGTH).nullable().optional(),
  invoicingProvider: z.enum(['ifirma', 'ksef']).nullable().optional(),
  invoiceSellerName: z.string().nullable().optional(),
  invoiceSellerAddress: z.string().nullable().optional(),
  crossBorderVat: crossBorderVatSettingsSchema.nullable().optional(),
  shippingRates: storedShippingRatesSchema.optional(),
  inpostGeowidgetToken: inpostGeowidgetTokenSchema.nullable().optional(),
  checkoutReturnOrigins: checkoutReturnOriginsSchema.optional(),
  storefront: storefrontSettingSchema.optional(),
}).extend(tenantSocialSchema.shape);

export type TenantSettings = z.output<typeof tenantSettingsSchema>;

const clearableBrandingAssetUrl = z
  .union([brandingAssetUrlSchema, z.literal('')])
  .nullable()
  .transform((value) => (value === '' || value === null ? null : value))
  .optional();

const clearableUrl = z
  .union([z.string().url(), z.literal('')])
  .nullable()
  .transform((value) => (value === '' || value === null ? null : value))
  .optional();

const clearableEmail = z
  .union([z.string().email(), z.literal('')])
  .nullable()
  .transform((value) => (value === '' || value === null ? null : value))
  .optional();

const clearableText = (max: number) => z
  .union([z.string().trim().max(max), z.literal('')])
  .nullable()
  .transform((value) => (value === '' || value === null ? null : value))
  .optional();

/** Partial update: omitted fields keep their stored value; '' and null clear a field. */
export const updateTenantSettingsInputSchema = z.object({
  analyticsTagId: analyticsTagIdSchema.or(z.literal('')).nullable().transform((value) => value === '' ? null : value).optional(),
  analyticsMetaPixelId: analyticsMetaPixelIdSchema.or(z.literal('')).nullable().transform((value) => value === '' ? null : value).optional(),
  analyticsConsentCookieName: analyticsConsentCookieNameSchema.or(z.literal('')).nullable().transform((value) => value === '' ? null : value).optional(),
  analyticsConsentCookieValue: analyticsConsentCookieValueSchema.nullable().transform((value) => value === '' ? null : value).optional(),
  analyticsLoadWithoutConsent: z.boolean().optional(),
  ...metaCapiSettingsShape,
  checkoutAppearance: checkoutAppearanceSchema.nullable().optional(),
  signInNotice: signInNoticeInputSchema.optional(),
  name: tenantSchema.shape.name.optional(),
  defaultLanguage: languageSchema.optional(),
  socialLinks: z.array(tenantSocialLinkSchema).max(SOCIAL_LINKS_MAX_COUNT).optional(),
  billingPortalUrl: clearableUrl,
  bunnyStreamLibraryId: z
    .string()
    .trim()
    .nullable()
    .transform((value) => (value === '' || value === null ? null : value))
    .optional(),
  bunnyStreamCdnHostname: z
    .string()
    .trim()
    .regex(
      /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i,
      'Must be a bare hostname like vz-xxxx.b-cdn.net',
    )
    .nullable()
    .or(z.literal(''))
    .transform((value) => (value === '' || value === null ? null : value))
    .optional(),
  logoUrl: clearableBrandingAssetUrl,
  logoDarkUrl: clearableBrandingAssetUrl,
  accentColor: z
    .union([accentColorSchema, z.literal('')])
    .nullable()
    .transform((value) => (value === '' || value === null ? null : value))
    .optional(),
  accentLight: z
    .union([accentColorSchema, z.literal('')])
    .nullable()
    .transform((value) => (value === '' || value === null ? null : value))
    .optional(),
  faviconUrl: clearableBrandingAssetUrl,
  ogTitle: clearableText(TENANT_OG_TITLE_MAX_LENGTH),
  ogDescription: clearableText(TENANT_OG_DESCRIPTION_MAX_LENGTH),
  ogImageUrl: clearableBrandingAssetUrl,
  supportEmail: clearableEmail,
  supportUrl: clearableUrl,
  termsUrl: clearableUrl,
  privacyUrl: clearableUrl,
  defaultHomeSpaceId: z
    .union([z.string().trim().min(1), z.literal('')])
    .nullable()
    .transform((value) => (value === '' || value === null ? null : value))
    .optional(),
  directMessagesEnabled: z.boolean().optional(),
  videoAutoplayDefault: z.boolean().optional(),
  memberVideoAutoplayOverride: z.boolean().optional(),
  autoIssueInvoices: z.boolean().optional(),
  ksefSubmissionMode: z.enum(['automatic', 'manual']).optional(),
  autoIssueInvoiceScope: z.enum(['b2b_only', 'all']).optional(),
  invoiceVatRatePercent: z.union([z.literal(5), z.literal(8), z.literal(23)]).nullable().optional(),
  invoiceVatMode: invoiceVatModeSchema.optional(),
  invoiceExemptionBasisKind: exemptionBasisKindSchema.nullable().optional(),
  invoiceExemptionBasis: clearableText(EXEMPTION_BASIS_MAX_LENGTH),
  invoicingProvider: z.enum(['ifirma', 'ksef']).optional(),
  invoiceSellerName: z.string().trim().min(1).nullable().optional(),
  invoiceSellerAddress: z.string().trim().min(1).nullable().optional(),
  crossBorderVat: crossBorderVatSettingsInputSchema.nullable().optional(),
  shippingRates: shippingRatesSchema.optional(),
  inpostGeowidgetToken: inpostGeowidgetTokenSchema.or(z.literal('')).nullable().transform((value) => value === '' ? null : value).optional(),
  checkoutReturnOrigins: checkoutReturnOriginsSchema.optional(),
  storefront: storefrontSettingInputSchema.optional(),
  startedFrom: settingsStartedFromSchema.optional(),
});

export type UpdateTenantSettingsInput = z.input<typeof updateTenantSettingsInputSchema>;

/** Tenants created before the switch existed keep direct messages on. */
export const directMessagesEnabled = (settings: TenantSettings): boolean =>
  settings.directMessagesEnabled !== false;

export const resolveVideoAutoplay = (
  settings: Pick<TenantSettings, 'videoAutoplayDefault' | 'memberVideoAutoplayOverride'>,
  memberVideoAutoplay: boolean | null,
): boolean => {
  if (settings.memberVideoAutoplayOverride && memberVideoAutoplay !== null) {
    return memberVideoAutoplay;
  }
  return settings.videoAutoplayDefault ?? false;
};

export const resolveInvoiceVat = (settings: Pick<TenantSettings,
  'invoiceVatMode' | 'invoiceVatRatePercent' | 'invoiceExemptionBasisKind' | 'invoiceExemptionBasis'
>): InvoiceVatResolution => {
  if (settings.invoiceVatMode === null) return { ok: false, reason: 'unset' };
  if (settings.invoiceVatMode === undefined || settings.invoiceVatMode === 'rate') {
    return settings.invoiceVatRatePercent === 5 ||
      settings.invoiceVatRatePercent === 8 ||
      settings.invoiceVatRatePercent === 23
      ? { ok: true, treatment: { kind: 'rate', percent: settings.invoiceVatRatePercent } }
      : { ok: false, reason: 'unset' };
  }
  const basis = settings.invoiceExemptionBasis?.trim();
  if (settings.invoiceExemptionBasisKind == null || basis == null || basis.length === 0 ||
      (settings.invoiceExemptionBasisKind === 'art_43_1' && !/\bpkt\s*\d/iu.test(basis))) {
    return { ok: false, reason: 'exempt_basis_missing' };
  }
  return {
    ok: true,
    treatment: {
      kind: 'exempt',
      basisKind: settings.invoiceExemptionBasisKind,
      basis,
    },
  };
};

export const invoiceVatTreatmentsEqual = (
  stored: unknown,
  current: InvoiceVatTreatment,
): boolean => {
  const parsed = invoiceVatTreatmentSchema.safeParse(stored);
  if (!parsed.success) return false;
  if (parsed.data.kind === 'rate') {
    return current.kind === 'rate' && parsed.data.percent === current.percent;
  }
  return current.kind === 'exempt' &&
    parsed.data.basisKind === current.basisKind &&
    parsed.data.basis === current.basis;
};

export const resolveTenantSocial = (
  tenant: Tenant,
  settings: TenantSettings | null,
  baseUrl: string,
): { title: string; description: string | null; imageUrl: string | null } => ({
  title: settings?.ogTitle ?? tenant.name,
  description: settings?.ogDescription ?? null,
  imageUrl: settings === null
    ? null
    : absoluteBrandingAssetUrl(settings.ogImageUrl ?? resolveTenantLogo(settings, 'light'), baseUrl),
});

export const tenantSupportPublicSchema = z.object({
  url: z.string().url().nullable(),
});

export type TenantSupportPublic = z.infer<typeof tenantSupportPublicSchema>;

export const membershipSchema = z.object({
  tenant: tenantSchema,
  staffRole: staffRoleSchema,
  source: staffGrantSourceSchema.default('direct'),
});

export type Membership = z.infer<typeof membershipSchema>;

export const memberSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  userId: z.string(),
  email: z.string(),
  displayName: z.string().nullable(),
  avatarUrl: z.string().nullable().optional(),
  avatarCleared: z.boolean().optional(),
  language: languageSchema.nullable().optional(),
  videoAutoplay: z.boolean().nullable().optional(),
  tags: z.array(z.string()),
  marketingConsents: z.record(z.boolean()),
  externalCustomerIds: z.record(z.string()),
  createdAt: z.string(),
  deletedAt: z.string().nullable(),
  bannedAt: z.string().datetime().nullable().default(null),
  bannedReason: z.string().nullable().default(null),
  bannedByUserId: z.string().nullable().default(null),
  dmOptOutAt: z.string().datetime().nullable().default(null),
});

export type Member = z.infer<typeof memberSchema>;

export const DELETED_MEMBER_DISPLAY = '[deleted-member]';

/**
 * A ban is a reversible moderation state: the person keeps their account, their
 * grants, their history and read access, and staff can lift it. Erasure
 * (memberTombstone) is irreversible pseudonymization of an identity. Never
 * implement one in terms of the other.
 */
export const MAX_MEMBER_BAN_REASON_LENGTH = 500;

/**
 * The member row is retained for order-history integrity required by the Polish
 * Accounting Act. Only personal data is erased: e-mail and userId become markers
 * derived from the opaque member id, so the row cannot be traced back or matched
 * by a future sign-in or purchase.
 */
export const memberTombstone = (memberId: string): { email: string; userId: string } => ({
  email: `deleted-${memberId}@anonymized.invalid`,
  userId: `deleted:${memberId}`,
});

export const isMemberTombstone = (member: { memberId: string; memberEmail: string }): boolean =>
  member.memberEmail === memberTombstone(member.memberId).email;

export const memberWithProductIdsSchema = z.object({
  id: z.string(),
  email: z.string().email(),
  displayName: z.string().nullable(),
  tags: z.array(z.string()),
  marketingConsents: z.record(z.boolean()),
  externalCustomerIds: z.record(z.string()),
  createdAt: z.string(),
  deletedAt: z.string().nullable(),
  bannedAt: z.string().datetime().nullable().default(null),
  bannedReason: z.string().nullable().default(null),
  productIds: z.array(z.string()),
  activeProductIds: z.array(z.string()),
});

export type MemberWithProductIds = z.infer<typeof memberWithProductIdsSchema>;

export const memberExportFormatSchema = z.enum(['csv', 'json']);

export type MemberExportFormat = z.infer<typeof memberExportFormatSchema>;

export const memberExportFileSchema = z.object({
  filename: z.string(),
  mimeType: z.string(),
  content: z.string(),
});

export type MemberExportFile = z.infer<typeof memberExportFileSchema>;

export type TenantDomain = {
  id: string;
  tenantId: string;
  domain: string;
  kind: 'subdomain' | 'custom';
  verified: boolean;
  provider: TenantDomainProvider;
  providerVerified: boolean;
  verification: DnsRecord[];
  records: DomainDnsRecord[];
  ownershipToken: string | null;
  ownershipVerifiedAt: string | null;
  routingVerifiedAt: string | null;
  createdAt: string;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
};

export const tenantRoutingSchema = z.object({
  tenantHost: z.string(),
  storageCorsOrigins: z.array(z.string().url()),
  canonicalOrigin: z.string().url(),
  customDomains: z.array(z.object({
    domain: z.string(),
    verified: z.boolean(),
    status: tenantDomainStatusSchema,
    records: z.array(domainDnsRecordStatusSchema),
    lastCheckedAt: z.string().datetime().nullable(),
    lastError: z.string().nullable(),
    storageCorsStatus: storageCorsStatusSchema,
    heldUntil: z.string().datetime().nullable().optional(),
  })),
  expiredCustomDomains: z.array(z.string()).optional(),
  /** Value a creator points the custom domain at with a CNAME record. */
  customDomainTarget: z.string(),
  apexDomainsSupported: z.boolean(),
  canAddCustomDomain: z.boolean(),
});

export type TenantRouting = z.infer<typeof tenantRoutingSchema>;
