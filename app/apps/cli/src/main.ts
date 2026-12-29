import { furgonetkaCliInput, furgonetkaCliOptions, furgonetkaCliSlot, furgonetkaConfigureOptions, furgonetkaServicesText, furgonetkaSettingsText, furgonetkaSlotText } from './furgonetka-settings.js';
import { changeProposalAccessChange, changeProposalAccessUnavailable, changeProposalApplicable, changeProposalCourseSummary, changeProposalCreatedProductAccess, changeProposalGroupCourseNameDrift, changeProposalGroupStepAccess, changeProposalSetsCourseDescription, changeProposalSetsLessonFlag, courseDescriptionReview, lessonContentReview, lessonFlagsSentences, visibleUntrustedText, changeProposalListStatusSchema, isCouponProposalOperation, changeProposalReference, courseGroupFollowUp, type CourseGroupFollowUp, isChangeProposalReference, changeProposalNotApplicableNote, registeredChangeProposalOperation, orderBillingFilterSchema, orderInvoiceFilterSchema, orderInvoiceRequestedFilterSchema, orderSortDirectionSchema, orderSortFieldSchema, deliveryMethodSchema, applicationKeyScopeSchema, fulfilmentStatusSchema, orderFulfilmentDisplay, productPersonalizationSchema, isKnownShopManagementScope, SHOP_COUPONS_READ_DISCLOSURE, SHOP_COUPONS_WRITE_DISCLOSURE, SHOP_COURSES_READ_DISCLOSURE, SHOP_COURSES_WRITE_DISCLOSURE, shopManagementKeyModeSchema, shopManagementScopeSchema, type ChangeProposalGroupOwnerView, type ChangeProposalOwnerView, parcelTemplateSchema, shipxEnvironmentSchema, shipxSenderSchema, type ShipxOrderView, productComplianceSchema, shippingCarrierSchema, shippingRatesSchema, stripeModeSchema, variantGroupSchema, variantLabelSchema, variantPositionSchema, stripeProbePermissionsInputSchema, type CheckoutShippingInput, type ShippingRate, type TenantSettings, shipxLockerSendingMethodSchema, workspacePaymentSourceInputSchema, workspaceEmailSourceInputSchema, workspaceInvoicingSourceInputSchema, workspaceShippingSourceInputSchema, workspaceFurgonetkaSourceInputSchema, workspaceStorageSourceInputSchema, STORAGE_CONFIG_GROUP } from '#core/domain/index.js';
import { crossBorderVatSettingsInputSchema, type CrossBorderVatSettingsInput } from '#core/domain/index.js';
import { vatDecisionText } from './vat-decision-text.js';
import { consumerSalesRequestSchema } from '#core/contract/index.js';
import { registerSalesLinkCommands } from './sales-link-commands.js';
import { registerSurveyCommands } from './survey-commands.js';
import { registerOperatorCommands } from './operator-commands.js';
import { subscriptionAdoptOptionsSchema, subscriptionListOptionsSchema } from './subscription-input.js';
import { registerMarketingCommands } from './marketing-commands.js';
import { saveProposedFile } from './proposal-file-download.js';
import { readFile, writeFile } from 'node:fs/promises';

import { Command, CommanderError } from 'commander';
import { z, type ZodTypeAny } from 'zod';

import { createCliAuthAdapter, type CliAuthAdapter } from '#adapters/auth/client-adapter.js';
import {
  changeProposalGroupItemsDigest,
  createApiClient,
  redactCredentials,
  REDACTED_OPERATOR_SECRET,
  REDACTED_SECRET_FINGERPRINT_READ_SECRET,
  type ApiClient,
} from '#core/client/index.js';
import {
  API_KEY_HEADER,
  apiKeysApplicationListQuerySchema,
  EXIT_CODE_BY_ERROR_CODE,
  TENANT_HEADER,
  type TenantRedirectCreateBody,
  type TenantRedirectUpdateBody,
} from '#core/contract/index.js';
import {
  accessItemSchema,
  appError,
  cartLinesSchema,
  supportedCurrencySchema,
  SUPPORTED_CURRENCIES,
  contactCampaignAudienceInputSchema,
  devGrantInputSchema,
  err,
  internal,
  isShippingLine,
  m2mEnrollInputSchema,
  memberExportFormatSchema,
  newCourseLessonSchema,
  newCourseModuleSchema,
  notFound,
  ok,
  orderLineLabel,
  orderLineQuantity,
  PASSWORD_MIN_LENGTH,
  priceMajorSchema,
  reactionEmojiSchema,
  slugify,
  spaceVisibilitySchema,
  storageProviderKindSchema,
  tenantSecretKeySchema,
  transactionalLanguageSchema,
  updateCourseInputSchema,
  updateCourseLessonInputSchema,
  updateCourseModuleInputSchema,
  updateLastViewedInputSchema,
  updateProductAccessItemsInputSchema,
  productSalesChannelSchema,
  productVisibilitySchema,
  validation,
  type AccessStatus,
  type AppError,
  type LessonReferences,
  type OrderLineType,
  type ProductSalesChannel,
  type Result,
} from '#core/domain/index.js';

import {
  apiOrigin,
  loadConfig,
  resolveCliConfig,
  saveConfig,
  updateOriginProfile,
  type CliConfig,
  type CliOriginSource,
  type CliProfile,
} from './config.js';
import { registerReportCommands } from './report-commands.js';
import { formatApplicationKeys, registerEntitlementCommands } from './entitlement-commands.js';
import { registerShopKeyCommands } from './shop-key-commands.js';
import { hasStorefrontOptions, storefrontOptionsSchema, storefrontSettingInput, storefrontSettingLine } from './storefront-setting.js';
import { furgonetkaBuyOptions, furgonetkaLabelLine, furgonetkaQuoteFlags, furgonetkaQuoteLine, furgonetkaQuoteOptions, furgonetkaRefreshFlags, furgonetkaRefreshOptions, furgonetkaShipFlag, furgonetkaShipmentLine, writeFurgonetkaLabel } from './furgonetka-orders.js';
import { shipmentTrackingHistoryLines, shipxCreateLine } from './shipx-output.js';
import { shipxSendingMethodOptions, shipxSendingMethodsPatch, shipxSettingsLines, shipxSlotPatch } from './shipx-settings.js';
import { registerBuyerNoteCommand, registerBuyerTimelineCommand } from './buyer-timeline-commands.js';
import { registerOrderChangeCommands } from './order-change-commands.js';
import { registerOrderRefundCommands } from './order-refund-commands.js';
import { registerSubscriptionCancellationCommands } from './subscription-cancellation-commands.js';
import { registerTeamCommands } from './team-commands.js';
import { registerOrganizationCommands } from './organization-commands.js';
import { emailSourceChangeText, withEmailSourceReason, workspaceEmailSourceText } from './email-source-output.js';
import { inheritedConfigurationNotice, withPaymentSourceReason, workspacePaymentSourcesText } from './payment-source-output.js';
import { invoicingSourceChangeText, withInvoicingSourceReason, workspaceInvoicingSourceText } from './invoicing-source-output.js';
import { configSourceChangeText, withFurgonetkaSourceReason, withShippingSourceReason } from './shipping-source-output.js';
import { storageSourceChangeText, withStorageSourceReason, workspaceStorageSourceText } from './storage-source-output.js';
import { formatProductStock, registerStockCommands } from './stock-commands.js';
import { registerSurfaceCommands } from './surface-commands.js';
import { emit, orderStatusLabel, paymentEventRejectionLine, terminalSafeText } from './output.js';
import { formatLessonPreviews, lessonPreviewOptionsSchema, planLessonPreviews } from './lesson-preview.js';
import { formatSchedulerRun, formatSchedulerRuns } from './scheduler-runs-output.js';
import { CLI_VERSION } from './version.js';
import {
  changeProposalAccessCourseTitle,
  changeProposalAppliedLine,
  changeProposalCourseReachLines,
  changeProposalCourseReviewLines,
  changeProposalCouponLines,
  changeProposalCouponTargetText,
  changeProposalCourseDescriptionLines,
  changeProposalCourseRenameLines,
  changeProposalCourseStructureLines,
  changeProposalCreatedProductCourseLines,
  changeProposalGroupCourseNames,
  type ChangeProposalGroupCourseLabels,
  changeProposalIdText,
  changeProposalLessonContentLines,
  changeProposalLessonFlagsLines,
  changeProposalLiteralEffectLines,
  changeProposalNoteText,
  changeProposalRenameTargetText,
  changeProposalSenderLines,
  changeProposalStaleReason,
  effectOutsideSenderReview,
  type ChangeProposalReview,
  type CourseReviewContext,
  type CourseStructureContext,
} from './change-proposal-output.js';
import { imageUploadInput, productImagesFileOption } from './image-files.js';

const wantsJson = process.argv.includes('--json');
const wantsVersion = process.argv.includes('--version') || process.argv.includes('-V');

const program = new Command('together')
  .description('Reference client for the together API - the agent feedback loop')
  .option('--json', 'machine-readable JSON output', false)
  .option('--api-url <url>', 'API base URL (overrides config)')
  .option('--tenant <slug>', 'tenant slug for this invocation (overrides config)')
  .version(CLI_VERSION, '-V, --version', 'print the CLI version');

program.exitOverride().configureOutput({
  writeErr: () => {},
  writeOut: (output) => {
    if (wantsJson && wantsVersion) {
      emit(ok({ name: 'together', version: CLI_VERSION }), true, () => '');
      return;
    }
    process.stdout.write(output);
  },
});

interface CliCtx {
  config: CliConfig;
  api: ApiClient;
  auth: CliAuthAdapter;
  apiUrl: string;
  origin: string;
  originSource: CliOriginSource;
  profile: CliProfile;
  tenant: string | null;
  json: boolean;
}

const globalOptionsSchema = z.object({
  json: z.boolean().default(false),
  apiUrl: z.string().url().optional(),
  tenant: z.string().min(1).optional(),
});
const cliEnvSchema = z.object({
  TOGETHER_CLI_API_URL: z.string().url().optional(),
  TOGETHER_CLI_TENANT: z.string().min(1).optional(),
});
const originUseSchema = z.tuple([z.string().url(), z.object({}).passthrough()]);

const centsSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)$/, 'Price must be a non-negative integer number of cents')
  .transform((value) => Number.parseInt(value, 10));

const emailOptionSchema = z.object({ email: z.string().email() });
const authPasswordOptionsSchema = emailOptionSchema.extend({ password: z.string().min(1) });
const loginOptionsSchema = authPasswordOptionsSchema.extend({
  totpCode: z.string().min(1).optional(),
  backupCode: z.string().min(1).optional(),
}).refine(
  ({ totpCode, backupCode }) => totpCode === undefined || backupCode === undefined,
  'Use either --totp-code or --backup-code, not both',
);
const magicLoginOptionsSchema = emailOptionSchema.extend({
  totpCode: z.string().min(1).optional(),
  backupCode: z.string().min(1).optional(),
}).refine(
  ({ totpCode, backupCode }) => totpCode === undefined || backupCode === undefined,
  'Use either --totp-code or --backup-code, not both',
);
const registerOptionsSchema = authPasswordOptionsSchema.extend({
  name: z.string().min(1),
  password: z.string().min(PASSWORD_MIN_LENGTH),
  language: z.string().min(1).optional(),
});
const passwordResetRequestOptionsSchema = emailOptionSchema.extend({ language: z.string().min(1).optional() });
const resetPasswordOptionsSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(PASSWORD_MIN_LENGTH),
});
const changePasswordOptionsSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(PASSWORD_MIN_LENGTH),
  signOutOtherSessions: z.boolean().default(false),
});
const changeEmailOptionsSchema = z.object({
  newEmail: z.string().min(1),
  currentPassword: z.string().min(1),
});
const confirmEmailChangeOptionsSchema = z.object({ token: z.string().min(1) });
const tenantCreateOptionsSchema = z.object({ slug: z.string().min(1).optional() });
const metaCapiCliSettingsSchema = z.object({
  analyticsMetaCapiEnabled: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  analyticsMetaCapiTestEventCode: z.string().transform((value) => value === '' ? null : value).optional(),
  analyticsMetaCapiConsentHeading: z.string().transform((value) => value === '' ? null : value).optional(),
  analyticsMetaCapiConsentBody: z.string().transform((value) => value === '' ? null : value).optional(),
  analyticsMetaCapiConsentAcceptLabel: z.string().transform((value) => value === '' ? null : value).optional(),
  analyticsMetaCapiConsentDeclineLabel: z.string().transform((value) => value === '' ? null : value).optional(),
});
const tenantSettingsOptionsSchema = z.object({
  ...metaCapiCliSettingsSchema.shape,
  analyticsTagId: z.string().optional(),
  analyticsMetaPixelId: z.string().optional(),
  analyticsConsentCookieName: z.string().optional(),
  analyticsConsentCookieValue: z.string().optional(),
  analyticsLoadWithoutConsent: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  ksefSubmissionMode: z.enum(['automatic', 'manual']).optional(),
  accentColor: z.string().optional(),
  accentLight: z.string().optional(),
  clearAccentColor: z.boolean().optional(),
  clearAccentLight: z.boolean().optional(),
  billingPortalUrl: z.string().url().optional(),
  clearBillingPortalUrl: z.boolean().optional(),
  videoAutoplayDefault: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  memberVideoAutoplayOverride: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  shippingRates: z.string().optional(),
  inpostGeowidgetToken: z.string().optional(),
  checkoutReturnOrigins: z.string().optional(),
  crossBorderVat: z.string().optional(),
}).merge(storefrontOptionsSchema);
const storageConfigurationOptionsSchema = z.object({
  provider: storageProviderKindSchema,
  endpoint: z.string().url(),
  region: z.string().min(1),
  bucket: z.string().min(1),
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
});
const productVatOptionSchema = z.enum(['5', '8', '23', 'exempt']).transform((value) => value === 'exempt' ? value : value === '5' ? 5 as const : value === '8' ? 8 as const : 23 as const);
const variantPositionOptionSchema = z.string().regex(/^(0|[1-9]\d*)$/, 'Variant position must be a non-negative integer').transform((value) => Number.parseInt(value, 10)).pipe(variantPositionSchema);
const productCreateOptionsSchema = z.object({
  vatRate: productVatOptionSchema.optional(),
  vatExemptionBasis: z.string().optional(),
  visibility: productVisibilitySchema.optional(),
  salesChannel: productSalesChannelSchema.optional(),
  deliveryMethod: deliveryMethodSchema.optional(),
  parcelTemplate: parcelTemplateSchema.optional(),
  type: z.enum(['course', 'digital_download', 'membership', 'physical']).optional(),
  slug: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(200),
  priceCents: centsSchema.optional(),
  price: priceMajorSchema.optional(),
  currency: supportedCurrencySchema.optional(),
  description: z.string().optional(),
  coverUrl: z.string().url().optional(),
  accessItems: z.string().optional(),
  compliance: z.string().optional(),
  personalizationFile: z.string().min(1).optional(),
  personalization: z.boolean().default(true),
  imagesFile: z.string().min(1).optional(),
  variantGroup: variantGroupSchema.optional(),
  variantLabel: variantLabelSchema.optional(),
  variantPosition: variantPositionOptionSchema.optional(),
});
const productUpdateOptionsSchema = z.object({
  vatRate: productVatOptionSchema.optional(),
  vatExemptionBasis: z.string().optional(),
  visibility: productVisibilitySchema.optional(),
  salesChannel: productSalesChannelSchema.optional(),
  deliveryMethod: deliveryMethodSchema.optional(),
  parcelTemplate: parcelTemplateSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().optional(),
  coverUrl: z.string().url().optional(),
  clearCover: z.boolean().default(false),
  compliance: z.string().optional(),
  personalizationFile: z.string().min(1).optional(),
  personalization: z.boolean().default(true),
  imagesFile: z.string().min(1).optional(),
  variantGroup: variantGroupSchema.optional(),
  variantLabel: variantLabelSchema.optional(),
  variantPosition: variantPositionOptionSchema.optional(),
  clearVariant: z.boolean().default(false),
});
const ordersPersonalizationOptionsSchema = z.object({ text: z.string() });
const ordersShipOptionsSchema = z.object({
  carrier: shippingCarrierSchema,
  tracking: z.string().min(1),
});
const ordersIssueOptionsSchema = z.object({
  count: z.string().regex(/^[1-9]\d*$/, 'Count must be a positive integer').transform((value) => Number.parseInt(value, 10)).optional(),
});
const ordersShipxCreateOptionsSchema = z.object({ parcelTemplate: parcelTemplateSchema.optional(), sendingMethod: shipxLockerSendingMethodSchema.optional(), markShipped: z.boolean().default(false) });
const ordersShipxLabelOptionsSchema = z.object({ out: z.string().min(1) });
const tenantShipxSetOptionsSchema = z.object({
  ...shipxSendingMethodOptions,
  slot: shipxEnvironmentSchema.optional(),
  organizationId: z.string().min(1).optional(),
  tokenEnv: z.string().min(1).optional(),
  tokenStdin: z.boolean().optional(),
  sender: z.string().optional(),
  clearCredentials: z.boolean().optional(),
});
const shipxOrderLines = (view: ShipxOrderView): string => [
  `available: ${String(view.available)}${view.reason === null ? '' : ` (${view.reason})`}`,
  `environment: ${view.environment}`,
  `service: ${view.service ?? '(none)'}`,
  `sending method: ${view.sendingMethod ?? '(none)'}`,
  `parcel template: ${view.parcelTemplate}`,
  `shipment: ${view.shipment === null ? '(none)' : `${view.shipment.shipxShipmentId ?? '(not confirmed by ShipX)'} ${view.shipment.status} ${view.shipment.environment} ${view.shipment.trackingNumber ?? ''}`.trim()}`,
].join('\n');
const ordersPackingListOptionsSchema = z.object({
  format: z.literal('csv'),
  fulfilment: fulfilmentStatusSchema.optional(),
  mode: stripeModeSchema.default('live'),
  out: z.string().min(1).optional(),
});
const productComplianceOption = async (raw: string | undefined): Promise<Result<z.output<typeof productComplianceSchema> | null | undefined, AppError>> => {
  if (raw === undefined) return ok(undefined);
  const payload = await readJsonPayload(raw, undefined);
  if (!payload.ok) return payload;
  return parsedInput(productComplianceSchema.nullable(), payload.value, 'Invalid product safety information');
};
const productPersonalizationOption = async (
  options: { personalizationFile?: string | undefined; personalization: boolean },
): Promise<Result<{ personalization?: z.output<typeof productPersonalizationSchema> | null }, AppError>> => {
  if (!options.personalization) {
    return options.personalizationFile === undefined
      ? ok({ personalization: null })
      : err(validation('Provide only one of --personalization-file and --no-personalization'));
  }
  if (options.personalizationFile === undefined) return ok({});
  const payload = await readJsonPayload(undefined, options.personalizationFile);
  if (!payload.ok) return payload;
  const parsed = parsedInput(productPersonalizationSchema, payload.value, 'Invalid personalisation');
  return parsed.ok ? ok({ personalization: parsed.value }) : parsed;
};
const checkoutPersonalizationOptionSchema = z.string()
  .regex(/^[^:\s]+:[\s\S]+$/u, 'Pass each --personalization as <productId>:<text>')
  .transform((value) => {
    const separator = value.indexOf(':');
    return { productId: value.slice(0, separator), text: value.slice(separator + 1) };
  });
const personalizationSelectionOptionsSchema = z.object({
  personalization: z.array(checkoutPersonalizationOptionSchema).default([]),
  acceptCondition: z.literal(true).optional(),
});
const personalizationSelection = (
  options: z.output<typeof personalizationSelectionOptionsSchema>,
): Result<{ personalizations?: { productId: string; text: string; conditionAccepted: boolean }[] }, AppError> => {
  if (options.personalization.length === 0) {
    return options.acceptCondition === undefined ? ok({}) : err(validation('Pass --accept-condition together with --personalization <productId>:<text>'));
  }
  return ok({ personalizations: options.personalization.map((entry) => ({ ...entry, conditionAccepted: options.acceptCondition === true })) });
};
const shippingSelectionOptionsSchema = z.object({
  shippingRate: z.string().min(1).optional(),
  shippingPhone: z.string().min(1).optional(),
  pickupPoint: z.string().min(1).optional(),
  pickupPointProvider: z.enum(['inpost', 'furgonetka']).optional(),
});
const simulatePurchaseOptionsSchema = shippingSelectionOptionsSchema.merge(personalizationSelectionOptionsSchema).extend({
  salesLink: z.string().min(1).optional(),
  email: z.string().email(),
  product: z.string().min(1),
  priceId: z.string().min(1).optional(),
  currency: supportedCurrencySchema.optional(),
  acceptTerms: z.literal(true).optional(),
});
const priceAddOptionsSchema = z.object({
  product: z.string().min(1),
  kind: z.enum(['one_time', 'recurring']),
  interval: z.enum(['month', 'year']).optional(),
  priceCents: centsSchema.optional(),
  price: priceMajorSchema.optional(),
  currency: supportedCurrencySchema.optional(),
});
const ordersListOptionsSchema = z.object({
  invoice: orderInvoiceFilterSchema.optional(),
  billing: orderBillingFilterSchema.optional(),
  invoiceRequested: orderInvoiceRequestedFilterSchema.optional(),
  sortBy: orderSortFieldSchema.optional(),
  sortDirection: orderSortDirectionSchema.optional(),
  mode: stripeModeSchema.optional(),
  sourceExact: z.boolean().optional(),
  source: z.string().min(1).max(200).optional(),
  status: z.enum(['paid', 'pending', 'failed', 'refunded', 'partially_refunded']).optional(),
  product: z.string().min(1).optional(),
  kind: z.enum(['one_time', 'recurring']).optional(),
  coupon: z.string().min(1).optional(),
  fulfilment: fulfilmentStatusSchema.optional(),
  search: z.string().min(1).optional(),
  page: z
    .string()
    .regex(/^[1-9]\d*$/, 'page must be a positive integer')
    .transform((value) => Number.parseInt(value, 10))
    .optional(),
  pageSize: z
    .string()
    .regex(/^[1-9]\d*$/, 'page-size must be a positive integer')
    .transform((value) => Number.parseInt(value, 10))
    .optional(),
});
const ordersExportOptionsSchema = z.object({
  invoice: orderInvoiceFilterSchema.optional(),
  billing: orderBillingFilterSchema.optional(),
  invoiceRequested: orderInvoiceRequestedFilterSchema.optional(),
  sortBy: orderSortFieldSchema.optional(),
  sortDirection: orderSortDirectionSchema.optional(),
  sourceExact: z.boolean().optional(),
  source: z.string().min(1).max(200).optional(),
  format: z.enum(['csv', 'json']),
  status: z.enum(['paid', 'pending', 'failed', 'refunded', 'partially_refunded']).optional(),
  product: z.string().min(1).optional(),
  kind: z.enum(['one_time', 'recurring']).optional(),
  coupon: z.string().min(1).optional(),
  fulfilment: fulfilmentStatusSchema.optional(),
  search: z.string().min(1).optional(),
  out: z.string().min(1).optional(),
});
const ordersReconciliationOptionsSchema = z.object({
  minAgeMinutes: z
    .string()
    .regex(/^\d+$/, 'min-age-minutes must be a non-negative integer')
    .transform((value) => Number.parseInt(value, 10))
    .optional(),
  limit: z
    .string()
    .regex(/^[1-9]\d*$/, 'limit must be a positive integer')
    .transform((value) => Number.parseInt(value, 10))
    .optional(),
});
const rejectedPaymentsOptionsSchema = z.object({
  limit: ordersReconciliationOptionsSchema.shape.limit,
});
const supportMessageOptionsSchema = z.object({
  subject: z.string().trim().min(1),
  body: z.string().trim().min(1),
});
const couponCreateOptionsSchema = z.object({
  code: z.string().trim().min(1),
  mode: z.enum(['whole_order', 'per_unit']).optional(),
  currency: z.enum(SUPPORTED_CURRENCIES).optional(),
  kind: z.enum(['percent', 'amount']),
  value: z.string().regex(/^\d+$/).transform((entry) => Number.parseInt(entry, 10)),
  products: z.array(z.string().min(1)).optional(),
  appliesTo: z.enum(['one_time', 'recurring', 'both']).optional(),
  recurringDuration: z.enum(['first_invoice', 'forever']).optional(),
  startsAt: z.string().datetime().optional(),
  endsAt: z.string().datetime().optional(),
  maxRedemptions: z.string().regex(/^[1-9]\d*$/).transform((entry) => Number.parseInt(entry, 10)).optional(),
  maxPerMember: z.string().regex(/^[1-9]\d*$/).transform((entry) => Number.parseInt(entry, 10)).optional(),
  partner: z.string().trim().min(1).optional(),
});
const couponExportOptionsSchema = z.object({
  format: z.enum(['csv', 'json']),
  partner: z.string().trim().min(1).optional(),
  out: z.string().min(1).optional(),
});
const checkoutLineOptionSchema = z.string()
  .regex(/^[^:\s]+:[1-9]\d*$/u, 'Pass each --line as <productId>:<quantity> with a positive whole quantity')
  .transform((value) => {
    const [productId = '', quantity = ''] = value.split(':');
    return { productId, quantity: Number.parseInt(quantity, 10) };
  });
const checkoutSessionOptionsSchema = shippingSelectionOptionsSchema.merge(personalizationSelectionOptionsSchema).extend({
  salesLink: z.string().min(1).optional(),
  product: z.string().min(1).optional(),
  line: z.array(checkoutLineOptionSchema).default([]),
  email: z.string().email().optional(),
  language: transactionalLanguageSchema.optional(),
  currency: supportedCurrencySchema.optional(),
  acceptTerms: z.literal(true).optional(),
  clientReference: z.string().optional(),
});
const memberExportOptionsSchema = z.object({
  format: memberExportFormatSchema,
  out: z.string().min(1).optional(),
});
const myDataExportOptionsSchema = z.object({
  out: z.string().min(1).optional(),
});
const erasureRequestCreateOptionsSchema = z.object({
  confirmEmail: z.string().email(),
  reason: z.string().trim().min(1).optional(),
});
const erasureRequestsListOptionsSchema = z.object({
  status: z.enum(['open', 'cancelled', 'completed', 'rejected']).optional(),
});
const erasureRejectOptionsSchema = z.object({
  note: z.string().trim().min(1),
});
const noOptionsSchema = z.object({});
const redirectListOptionsSchema = z.object({
  search: z.string().trim().min(1).optional(),
  limit: z.string().regex(/^[1-9]\d*$/).transform((value) => Number.parseInt(value, 10)).optional(),
  offset: z.string().regex(/^\d+$/).transform((value) => Number.parseInt(value, 10)).optional(),
});
const redirectCreateOptionsSchema = z.object({
  from: z.string().trim().min(1),
  course: z.string().min(1).optional(),
  lesson: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  anchor: z.string().regex(/^[a-z0-9-]{1,80}$/).optional(),
  temporary: z.boolean().optional(),
  locked: z.boolean().optional(),
});
const redirectUpdateOptionsSchema = redirectCreateOptionsSchema.omit({ from: true }).extend({
  permanent: z.boolean().optional(),
  unlocked: z.boolean().optional(),
})
  .refine((options) => options.permanent === true !== (options.temporary === true), {
    message: 'Pass exactly one of --permanent or --temporary',
  })
  .refine((options) => options.locked === true !== (options.unlocked === true), {
    message: 'Pass exactly one of --locked or --unlocked',
  });
const emailDispatchOptionsSchema = z.object({ secret: z.string().min(1) });
const schedulerRunsListOptionsSchema = z.object({
  secret: z.string().min(1),
  kind: z.enum(['marketing_tick', 'marketing_maintenance', 'outbox_dispatch', 'consent_evidence_purge']).optional(),
  status: z.enum(['running', 'completed', 'failed']).optional(),
  since: z.string().datetime().optional(),
  cursor: z.string().min(1).optional(),
  limit: z.string().regex(/^[1-9]\d*$/).transform((value) => Number.parseInt(value, 10)).optional(),
});
const schedulerRunShowOptionsSchema = z.object({ secret: z.string().min(1) });
const consentDefinitionCreateOptionsSchema = z.object({
  key: z.string().min(1), label: z.string().min(1), footerLabel: z.string().trim().max(200).optional(), documentUrl: z.string().url(), singleOptIn: z.boolean().optional(),
});
const campaignAudienceJsonSchema = z.string().transform((value, ctx) => {
  try { return JSON.parse(value); } catch { ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Audience must be JSON' }); return z.NEVER; }
}).pipe(contactCampaignAudienceInputSchema);
const campaignCreateOptionsSchema = z.object({
  audience: campaignAudienceJsonSchema.optional(),
  name: z.string().min(1), subject: z.string().min(1), bodyHtml: z.string().min(1), bodyText: z.string().optional(), replyTo: z.string().email().optional(), consentDefinition: z.string().min(1),
});
const campaignScheduleOptionsSchema = z.object({ campaign: z.string().min(1), sendAt: z.string().datetime() });
const suppressionAddOptionsSchema = z.object({ email: z.string().email(), sourceRef: z.string().min(1).optional() });

const jsonSourceOptionsSchema = z.object({
  data: z.string().optional(),
  jsonFile: z.string().min(1).optional(),
});

const courseCreateOptionsSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().optional(),
  imageUrl: z.string().url().optional(),
  legacyId: z.string().min(1).optional(),
});
const courseUpdateOptionsSchema = z.object({
  salesUrl: z.union([z.literal('').transform(() => null), updateCourseInputSchema.shape.salesUrl]),
  name: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  imageUrl: z.string().url().optional(),
  publiclyVisible: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  moduleOrder: z
    .string()
    .transform((value) =>
      value
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    )
    .optional(),
});
const moduleAttachOptionsSchema = z.object({
  course: z.string().min(1),
  module: z.string().min(1),
});
const moduleDetachOptionsSchema = z.object({
  course: z.string().min(1),
  module: z.string().min(1),
});
const historyOptionsSchema = z.object({
  limit: z
    .string()
    .regex(/^[1-9]\d*$/, 'limit must be a positive integer')
    .transform((value) => Number.parseInt(value, 10))
    .optional(),
});
const productAccessItemsInlineSchema = z.array(accessItemSchema);
const lastViewedOptionsSchema = z.object({
  course: z.string().min(1),
  lesson: z.string().min(1).optional(),
  module: z.string().min(1).optional(),
  chapter: z.string().min(1).optional(),
});
const devGrantOptionsSchema = z.object({
  email: z.string().email(),
  product: z.string().min(1),
  startsAt: z.string().datetime().optional(),
  expiresAt: z.string().datetime().optional(),
});
const apiKeyCreateOptionsSchema = z.object({
  scope: z.array(z.enum(['enrollment', 'marketing', 'transactional', 'subscriptions:read', 'subscriptions:adopt', 'import:content', 'import:users', 'report:read'])).min(1).optional(),
  expiresAt: z.string().datetime().optional(),
});
const m2mEnrollOptionsSchema = z.object({
  apiKey: z.string().min(1),
  email: z.string().email(),
  product: z.string().min(1),
  expiresAt: z.string().datetime().optional(),
  language: transactionalLanguageSchema.optional(),
  skipEmail: z.boolean().optional(),
});
const stripeWebhookOptionsSchema = z.object({
  tenantId: z.string().min(1),
  webhookSecret: z.string().min(1),
  event: z.string().min(1),
});
const discussionPostOptionsSchema = z.object({
  lesson: z.string().min(1),
  body: z.string().min(1),
});
const discussionReplyOptionsSchema = discussionPostOptionsSchema.extend({
  parent: z.string().min(1),
});
const discussionListOptionsSchema = z.object({
  lesson: z.string().min(1),
  limit: z
    .string()
    .regex(/^[1-9]\d*$/, 'limit must be a positive integer')
    .transform((value) => Number.parseInt(value, 10))
    .optional(),
});
const discussionSearchOptionsSchema = z.object({
  query: z.string().min(1),
  lesson: z.string().min(1).optional(),
  limit: z
    .string()
    .regex(/^[1-9]\d*$/, 'limit must be a positive integer')
    .transform((value) => Number.parseInt(value, 10))
    .optional(),
});
const reactionOptionsSchema = z.object({
  post: z.string().min(1),
  emoji: reactionEmojiSchema,
});
const postReportOptionsSchema = z.object({
  post: z.string().min(1),
  reason: z.enum(['spam', 'harassment', 'off-topic', 'illegal', 'other']),
  note: z.string().max(1000).optional(),
});
const reportListOptionsSchema = z.object({
  status: z.enum(['open', 'dismissed', 'resolved']).optional(),
});
const reportResolveOptionsSchema = z.object({
  report: z.string().min(1),
  action: z.enum(['dismiss', 'delete-post']),
});
const spaceCreateOptionsSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1).optional(),
  visibility: spaceVisibilitySchema,
  products: z
    .string()
    .transform((value) =>
      value
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    )
    .optional(),
});
const spaceUpdateOptionsSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  visibility: spaceVisibilitySchema.optional(),
  products: z
    .string()
    .transform((value) =>
      value
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    )
    .optional(),
  position: z
    .string()
    .regex(/^\d+$/, 'position must be a non-negative integer')
    .transform((value) => Number.parseInt(value, 10))
    .optional(),
});
const spaceFeedOptionsSchema = z.object({
  space: z.string().min(1),
  limit: z
    .string()
    .regex(/^[1-9]\d*$/, 'limit must be a positive integer')
    .transform((value) => Number.parseInt(value, 10))
    .optional(),
  cursor: z.string().min(1).optional(),
});
const spacePostOptionsSchema = z.object({
  space: z.string().min(1),
  body: z.string().min(1),
});
const spaceReplyOptionsSchema = spacePostOptionsSchema.extend({
  parent: z.string().min(1),
});
const spaceIdOptionsSchema = z.object({
  space: z.string().min(1),
});
const spaceThreadOptionsSchema = z.object({
  space: z.string().min(1),
  post: z.string().min(1),
});
const positiveIntegerOptionSchema = z
  .string()
  .regex(/^[1-9]\d*$/, 'limit must be a positive integer')
  .transform((value) => Number.parseInt(value, 10))
  .optional();
const dmListOptionsSchema = z.object({
  limit: positiveIntegerOptionSchema,
});
const dmStartOptionsSchema = z.object({
  toMember: z.string().min(1).optional(),
  toPost: z.string().min(1).optional(),
});
const dmSendOptionsSchema = z.object({
  conversation: z.string().min(1).optional(),
  toMember: z.string().min(1).optional(),
  body: z.string().min(1),
});
const eventListOptionsSchema = z.object({
  space: z.string().min(1),
  scope: z.enum(['upcoming', 'past']).optional(),
  limit: positiveIntegerOptionSchema,
});
const eventCreateOptionsSchema = z.object({
  space: z.string().min(1),
  title: z.string().min(1),
  startsAt: z.string().min(1),
  endsAt: z.string().min(1),
  description: z.string().min(1).optional(),
  location: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
});
const eventRsvpOptionsSchema = z.object({
  status: z.enum(['going', 'not-going']),
});
const notificationsListOptionsSchema = z.object({
  limit: z
    .string()
    .regex(/^[1-9]\d*$/, 'limit must be a positive integer')
    .transform((value) => Number.parseInt(value, 10))
    .optional(),
  unread: z.boolean().optional(),
});
const notificationReadOptionsSchema = z.object({
  all: z.boolean().optional(),
});
const memberCreateOptionsSchema = z.object({
  email: z.string().min(1),
  name: z.string().optional(),
  product: z.array(z.string().min(1)).optional(),
});
const memberBanOptionsSchema = z.object({
  member: z.string().min(1),
  reason: z.string().max(500).optional(),
});
const memberUnbanOptionsSchema = z.object({
  member: z.string().min(1),
});
const memberEmailReassignmentOptionsSchema = z.object({
  member: z.string().min(1),
  email: z.string().min(1),
  reason: z.string().max(500).optional(),
});

const hmacSha256 = async (secret: string, value: string): Promise<string> => {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
};

const readJsonPayload = async (
  inline: string | undefined,
  file: string | undefined,
): Promise<Result<unknown, AppError>> => {
  const provided = [inline, file].filter((value) => value !== undefined).length;
  if (provided === 0) return err(validation('Provide the payload with --json <inline> or --json-file <path>'));
  if (provided > 1) return err(validation('Provide only one of --json or --json-file'));
  let raw: string;
  if (file !== undefined) {
    try {
      raw = await readFile(file, 'utf8');
    } catch (cause) {
      return err(validation(`Could not read JSON file "${file}": ${String(cause)}`));
    }
  } else {
    raw = inline ?? '';
  }
  try {
    return ok(JSON.parse(raw));
  } catch (cause) {
    return err(validation(`Invalid JSON payload: ${String(cause)}`));
  }
};

const accessGlyph = (status: AccessStatus): string =>
  status === 'fully-accessible' ? 'open' : status === 'partially-accessible' ? 'partial' : 'locked';

const rawGlobalOptions = (): unknown => program.opts();

const currentJsonFlag = (): boolean => {
  const parsed = z.object({ json: z.boolean().default(false) }).passthrough().safeParse(rawGlobalOptions());
  return parsed.success ? parsed.data.json : false;
};

const parsedInput = <S extends ZodTypeAny>(
  schema: S,
  input: unknown,
  message: string,
): Result<z.output<S>, AppError> => {
  const parsed = schema.safeParse(input);
  return parsed.success ? ok(parsed.data) : err(validation(message, parsed.error.flatten()));
};

const cliCtx = (): Result<CliCtx, AppError> => {
  const config = loadConfig();
  const globals = parsedInput(globalOptionsSchema, rawGlobalOptions(), 'Invalid global CLI options');
  if (!globals.ok) return globals;
  const env = parsedInput(cliEnvSchema, process.env, 'Invalid CLI environment');
  if (!env.ok) return env;
  const resolved = resolveCliConfig({
    config,
    cwd: process.cwd(),
    env: env.value,
    ...(globals.value.apiUrl === undefined ? {} : { apiUrl: globals.value.apiUrl }),
    ...(globals.value.tenant === undefined ? {} : { tenant: globals.value.tenant }),
  });
  const { apiUrl, origin, originSource, profile, tenant } = resolved;
  const api = createApiClient({
    baseUrl: apiUrl,
    headers: () => ({
      ...(profile.token ? { authorization: `Bearer ${profile.token}` } : {}),
      ...(tenant ? { [TENANT_HEADER]: tenant } : {}),
    }),
  });
  const auth = createCliAuthAdapter(apiUrl, (token) => {
    saveConfig(updateOriginProfile(config, origin, { token }, originSource !== 'repo'));
  }, () => profile.token);
  return ok({
    config,
    api,
    auth,
    apiUrl,
    origin,
    originSource,
    profile,
    tenant,
    json: globals.value.json,
  });
};

registerMarketingCommands(program, cliCtx);
registerSurveyCommands(program, cliCtx);
registerSalesLinkCommands(program, cliCtx);
registerReportCommands(program, cliCtx);
registerTeamCommands(program, cliCtx);
registerOrganizationCommands(program, cliCtx);
registerOperatorCommands(program, cliCtx, () => {
  const globals = parsedInput(globalOptionsSchema.omit({ tenant: true }), rawGlobalOptions(), 'Invalid global CLI options');
  if (!globals.ok) return globals;
  const env = parsedInput(cliEnvSchema.omit({ TOGETHER_CLI_TENANT: true }), process.env, 'Invalid CLI environment');
  if (!env.ok) return env;
  const { apiUrl } = resolveCliConfig({
    config: loadConfig(), cwd: process.cwd(), env: env.value,
    ...(globals.value.apiUrl === undefined ? {} : { apiUrl: globals.value.apiUrl }),
  });
  return ok({ api: createApiClient({ baseUrl: apiUrl }), apiUrl, json: globals.value.json });
});
(await import('./shop-manifest/commands.js')).registerShopManifestCommands(program, cliCtx);
registerShopKeyCommands(program, cliCtx);
registerEntitlementCommands(program, cliCtx);

const saveActiveProfile = (ctx: CliCtx, patch: Partial<CliProfile>): void => {
  saveConfig(
    updateOriginProfile(ctx.config, ctx.origin, patch, ctx.originSource !== 'repo'),
  );
};

const withCtx =
  (handler: (ctx: CliCtx) => Promise<void> | void) =>
  async (): Promise<void> => {
    const ctx = cliCtx();
    if (!ctx.ok) {
      emit(ctx, currentJsonFlag(), () => '');
      return;
    }
    await handler(ctx.value);
  };

const withInput =
  <S extends ZodTypeAny>(
    schema: S,
    handler: (ctx: CliCtx, input: z.output<S>) => Promise<void> | void,
  ) =>
  async (...raw: unknown[]): Promise<void> => {
    const ctx = cliCtx();
    if (!ctx.ok) {
      emit(ctx, currentJsonFlag(), () => '');
      return;
    }
    const commandInput = raw.at(-1) instanceof Command ? raw.slice(0, -1) : raw;
    const input = parsedInput(schema, commandInput, 'Invalid command arguments');
    if (!input.ok) {
      emit(input, ctx.value.json, () => '');
      return;
    }
    await handler(ctx.value, input.value);
  };

program.command('version').description('This CLI build identity').action(() => {
  emit(
    ok({ name: 'together', version: CLI_VERSION }),
    currentJsonFlag(),
    ({ version }) => version,
  );
});

program.command('health').description('API and database status').action(
  withCtx(async (ctx) => {
    emit(
      await ctx.api.health(),
      ctx.json,
      (h) => `status=${h.status} db=${h.database} v${h.version} sha=${h.sha}`,
    );
  }),
);

program
  .command('register')
  .description('Create an account (and sign in)')
  .requiredOption('--name <name>')
  .requiredOption('--email <email>')
  .requiredOption('--password <password>')
  .option('--language <language>', 'verification email language (pl or en)')
  .action(
    withInput(z.tuple([registerOptionsSchema]), async (ctx, [options]) => {
      const result = await ctx.auth.signUp({
        name: options.name,
        email: options.email,
        password: options.password,
        callbackURL: new URL('/login?verification=verified', ctx.apiUrl).toString(),
        ...(options.language === undefined ? {} : { language: options.language }),
      });
      if (result.ok && result.value.token) {
        saveActiveProfile(ctx, { token: result.value.token });
      }
      emit(result, ctx.json, () => `registered and signed in as ${options.email}`);
    }),
  );

program
  .command('login')
  .description('Sign in and store the session token')
  .requiredOption('--email <email>')
  .requiredOption('--password <password>')
  .option('--totp-code <code>', 'authenticator code when two-factor authentication is enabled')
  .option('--backup-code <code>', 'single-use backup code when two-factor authentication is enabled')
  .action(
    withInput(z.tuple([loginOptionsSchema]), async (ctx, [options]) => {
      const signedIn = await ctx.auth.signIn({ email: options.email, password: options.password });
      let result = signedIn;
      if (signedIn.ok && signedIn.value.twoFactorRedirect) {
        if (options.totpCode !== undefined) {
          result = await ctx.auth.verifyTotp(options.totpCode);
        } else if (options.backupCode !== undefined) {
          result = await ctx.auth.verifyBackupCode(options.backupCode);
        } else {
          emit(
            err(validation('Two-factor verification requires --totp-code or --backup-code')),
            ctx.json,
            () => '',
          );
          return;
        }
      }
      if (result.ok) {
        if (!result.value.token || result.value.twoFactorRedirect) {
          emit(err(internal('Server did not return a session token')), ctx.json, () => '');
          return;
        }
        saveActiveProfile(ctx, { token: result.value.token });
      }
      emit(result, ctx.json, () => `signed in as ${options.email}`);
    }),
  );

program.command('logout').description('Revoke and drop the stored session token').action(
  withCtx(async (ctx) => {
    const result = await ctx.auth.signOut();
    saveActiveProfile(ctx, { token: null });
    emit(result.ok ? ok({ loggedOut: true }) : result, ctx.json, () => 'signed out');
  }),
);

program.command('whoami').description('Current user and active tenant').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.me(), ctx.json, (me) =>
      me.tenant
        ? `${me.email} @ ${me.tenant.name} (${me.tenant.slug}, staff: ${me.tenant.staffRole ?? 'none'})`
        : `${me.email} (no tenant selected)`,
    );
  }),
);

const originCommand = program.command('origin').description('API-origin profiles');

originCommand.command('list').description('List configured API origins').action(
  withCtx((ctx) => {
    const origins = Object.entries(ctx.config.profiles)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([profileOrigin, profile]) => ({
        origin: profileOrigin,
        current: profileOrigin === ctx.config.currentOrigin,
        hasToken: profile.token !== null,
        tenant: profile.tenant,
      }));
    emit(ok({ origins }), ctx.json, (data) =>
      data.origins.length === 0
        ? 'no configured origins'
        : data.origins
            .map((entry) =>
              `${entry.current ? '*' : ' '} ${entry.origin}\ttoken=${entry.hasToken ? 'present' : 'absent'}\ttenant=${entry.tenant ?? '-'}`,
            )
            .join('\n'),
    );
  }),
);

originCommand
  .command('use <url>')
  .description('Select an API origin without making a network call')
  .action(
    withInput(originUseSchema, (ctx, [url]) => {
      const selectedOrigin = apiOrigin(url);
      saveConfig(updateOriginProfile(ctx.config, selectedOrigin, {}, true));
      emit(ok({ origin: selectedOrigin }), ctx.json, (data) => `active origin: ${data.origin}`);
    }),
  );

const publicStockLabel = (stock: { soldOut: boolean; available: number | null }): string => {
  if (stock.soldOut) return '  sold out';
  return stock.available === null ? '' : `  ${String(stock.available)} left`;
};

const publicCommand = program.command('public').description('Public read-only API');

publicCommand.command('offer').description('Show the public offer').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.publicOffer(), ctx.json, (data) =>
      data.products.length === 0
        ? `${data.tenant.name} (${data.tenant.slug}) has no published products`
        : data.products
            .map((product) => `- ${product.title}  ${product.priceCents} ${product.currency}  (${product.id})${publicStockLabel(product.stock)}`)
            .join('\n'),
    );
  }),
);

publicCommand.command('auth-config').description('Show public auth configuration').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.authConfig(), ctx.json, (data) =>
      `google=${data.googleEnabled ? 'enabled' : 'disabled'} passkeys=${data.passkeysEnabled ? 'enabled' : 'disabled'}`,
    );
  }),
);

publicCommand.command('payment-config').description('Show public payment configuration').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.publicPaymentConfig(), ctx.json, (data) =>
      `stripe=${data.stripeConfigured ? 'configured' : 'not-configured'} simulated=${data.simulatedPaymentsEnabled ? 'enabled' : 'disabled'}`,
    );
  }),
);

publicCommand.command('surfaces').description('Show the surfaces this host serves and the origin of each surface').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.publicSurfaces(), ctx.json, (data) => [
      `surfaces: ${data.surfaces.length === 0 ? 'none' : data.surfaces.join(', ')}`,
      ...Object.entries(data.origins).map(([surface, origin]) => `- ${surface}  ${origin}`),
    ].join('\n'));
  }),
);

const checkout = program.command('checkout').description('Public checkout');

checkout.command('session-status').description('Show checkout payment confirmation')
  .requiredOption('--session-id <id>')
  .action(withInput(z.tuple([z.object({ sessionId: z.string() })]), async (ctx, [input]) => {
    emit(await ctx.api.publicCheckoutSessionStatus(input.sessionId), ctx.json, (data) => data.status);
  }));

checkout
  .command('session')
  .description('Start a paid or free checkout of one product, a sales link or a cart')
  .option('--sales-link <id>', 'buy every product in a sales link; --product is its first product')
  .option('--product <id>', 'the product to buy; required unless --line is given')
  .option('--line <productId:quantity>', 'a cart line; repeat for each product, without --product or --sales-link', (value: string, previous: string[]) => [...previous, value], [])
  .option('--email <email>')
  .option('--language <language>', 'checkout language (pl or en)')
  .option('--currency <currency>', 'checkout currency: PLN, EUR or USD')
  .option('--shipping-rate <id>', 'delivery option id for products that are shipped')
  .option('--pickup-point <code>', 'pickup point code for a point delivery option')
  .option('--pickup-point-provider <provider>', 'inpost (default) or furgonetka')
  .option('--shipping-phone <phone>', 'delivery phone; required for every InPost rate')
  .option('--accept-terms', 'accept the workspace terms on behalf of the buyer')
  .option('--client-reference <reference>', 'your own reference for this checkout (1-200 printable ASCII characters), stored on the order')
  .option('--personalization <productId:text>', 'the personalisation text the buyer asks for on a product; repeat for each product, not with --line', (value: string, previous: string[]) => [...previous, value], [])
  .option('--accept-condition', 'accept the personalisation conditions on behalf of the buyer')
  .action(
    withInput(z.tuple([checkoutSessionOptionsSchema]), async (ctx, [options]) => {
      const emitHosted = (session: Result<{ url?: string | undefined }, AppError>) => {
        if (!session.ok) return emit(session, ctx.json, () => '');
        const { url } = session.value;
        if (url === undefined) return emit(err(internal()), ctx.json, () => '');
        return emit(session, ctx.json, () => url);
      };
      const shipping = shippingSelection(options);
      if (!shipping.ok) {
        emit(shipping, ctx.json, () => '');
        return;
      }
      const personalizations = personalizationSelection(options);
      if (!personalizations.ok) {
        emit(personalizations, ctx.json, () => '');
        return;
      }
      const common = {
        ...(options.email === undefined ? {} : { email: options.email }),
        ...(options.language === undefined ? {} : { language: options.language }),
        ...(options.currency === undefined ? {} : { currency: options.currency }),
        ...(options.acceptTerms === undefined ? {} : { termsAccepted: true }),
        ...(shipping.value === null ? {} : { shipping: shipping.value }),
        ...(options.clientReference === undefined ? {} : { clientReference: options.clientReference }),
      };
      if (options.line.length > 0) {
        const lines = cartLinesSchema.safeParse(options.line);
        if (options.product !== undefined || options.salesLink !== undefined) {
          emit(err(validation('Pass --line without --product or --sales-link')), ctx.json, () => '');
        } else if (personalizations.value.personalizations !== undefined) {
          emit(err(validation('A cart checkout cannot carry a personalisation; pass --personalization with --product or --sales-link')), ctx.json, () => '');
        } else if (!lines.success) {
          emit(err(validation('Invalid cart', lines.error.flatten())), ctx.json, () => '');
        } else {
          emitHosted(await ctx.api.createCartCheckoutSession({ lines: lines.data, ...common }));
        }
        return;
      }
      if (options.product === undefined) {
        emit(err(validation('Pass --product <id> or at least one --line <productId:quantity>')), ctx.json, () => '');
        return;
      }
      emitHosted(
        await ctx.api.createCheckoutSession({
          productId: options.product,
          ...(options.salesLink === undefined ? {} : { salesLinkId: options.salesLink }),
          ...common,
          ...personalizations.value,
        }),
      );
    }),
  );

const orderProductsLabel = (order: {
  productTitle: string;
  lines?: { name: string; productType: OrderLineType; quantity?: number | undefined }[] | undefined;
}): string => {
  const productLines = (order.lines ?? []).filter((line) => !isShippingLine(line));
  return productLines.some((line) => orderLineQuantity(line) > 1)
    ? productLines.map(orderLineLabel).join('; ')
    : order.productTitle;
};

const shippingSelection = (
  options: z.output<typeof shippingSelectionOptionsSchema>,
): Result<CheckoutShippingInput | null, AppError> => {
  if (options.pickupPointProvider !== undefined && options.pickupPoint === undefined) return err(validation('Pass --pickup-point <code> with --pickup-point-provider'));
  if (options.shippingRate === undefined) {
    return options.pickupPoint === undefined && options.shippingPhone === undefined ? ok(null) : err(validation('Pass --shipping-rate <id> together with --pickup-point or --shipping-phone'));
  }
  return ok({
    rateId: options.shippingRate,
    ...(options.shippingPhone === undefined ? {} : { phone: options.shippingPhone }),
    ...(options.pickupPoint === undefined ? {} : { pickupPoint: { provider: options.pickupPointProvider ?? 'inpost', code: options.pickupPoint } }),
  });
};

const tenant = program.command('tenant').description('Tenant staff access');
registerSurfaceCommands(tenant, cliCtx);

tenant.command('list').description('Tenants you administer').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.listTenants(), ctx.json, (data) =>
      data.tenants.length === 0
        ? 'no staff tenants'
        : data.tenants.map((m) => `${m.tenant.slug}\t${m.tenant.name}\t(${m.staffRole})`).join('\n'),
    );
  }),
);

tenant
  .command('create <name...>')
  .description('Create a tenant and become its owner')
  .option('--slug <slug>', 'tenant slug')
  .action(
    withInput(
      z.tuple([z.array(z.string().min(1)).min(1), tenantCreateOptionsSchema]),
      async (ctx, [nameWords, options]) => {
        const name = nameWords.join(' ');
        const slug = options.slug ?? slugify(name);
        emit(await ctx.api.createTenant({ slug, name }), ctx.json, (data) =>
          `created tenant: ${data.tenant.name} (${data.tenant.slug})`,
        );
      },
    ),
  );

tenant
  .command('switch <slug>')
  .description('Set the active tenant for subsequent commands')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [slug]) => {
      const tenants = await ctx.api.listTenants();
      if (!tenants.ok) {
        emit(tenants, ctx.json, () => '');
        return;
      }
      const membership = tenants.value.tenants.find((m) => m.tenant.slug === slug);
      if (!membership) {
        emit(err(notFound(`You do not administer any tenant with slug "${slug}"`)), ctx.json, () => '');
        return;
      }
      saveActiveProfile(ctx, { tenant: slug });
      emit(ok(membership), ctx.json, (m) => `active tenant: ${m.tenant.name} (${m.tenant.slug})`);
    }),
  );

tenant
  .command('organization')
  .description('Organization of the active tenant')
  .command('unlink')
  .description('Take the active tenant out of its organization, ending every organization-derived role in it (direct owners only)')
  .action(
    withCtx(async (ctx) => {
      emit(await ctx.api.unlinkTenantFromOrganization(), ctx.json, (data) =>
        `${data.changed ? 'unlinked' : 'not linked'}: ${data.workspace.name} (${data.workspace.slug})`,
      );
    }),
  );

const configSource = tenant.command('config-source').description('Where the active tenant takes its payment, invoicing, InPost ShipX and storage configuration from');
configSource
  .command('list')
  .description('Show the organization and the source of both payment modes (staff with secret access)')
  .action(
    withInput(z.tuple([noOptionsSchema]), async (ctx) => {
      emit(withPaymentSourceReason(await ctx.api.getWorkspacePaymentSources(), ctx.json), ctx.json, workspacePaymentSourcesText);
    }),
  );
configSource
  .command('set')
  .description('Switch a payment mode, InPost ShipX or Furgonetka back to the workspace configuration (direct owners only)')
  .requiredOption('--group <group>', 'payments_live, payments_test, shipping_carrier or shipping_furgonetka')
  .requiredOption('--source <source>', 'workspace')
  .action(
    withInput(z.tuple([z.union([workspacePaymentSourceInputSchema, workspaceShippingSourceInputSchema, workspaceFurgonetkaSourceInputSchema])]), async (ctx, [input]) => {
      const changed = input.group === 'shipping_furgonetka'
        ? withFurgonetkaSourceReason(await ctx.api.restoreWorkspaceFurgonetkaSource(input), ctx.json)
        : input.group === 'shipping_carrier'
          ? withShippingSourceReason(await ctx.api.restoreWorkspaceShippingSource(input), ctx.json)
          : withPaymentSourceReason(await ctx.api.restoreWorkspacePaymentSource(input), ctx.json);
      emit(changed, ctx.json, configSourceChangeText(input));
    }),
  );
configSource
  .command('invoicing')
  .description('Show where the active tenant takes its invoicing configuration and invoice numbering from (staff with secret access)')
  .action(
    withInput(z.tuple([noOptionsSchema]), async (ctx) => {
      emit(await ctx.api.getWorkspaceInvoicingSource(), ctx.json, workspaceInvoicingSourceText);
    }),
  );
configSource
  .command('invoicing-set')
  .description('Switch invoicing back to the workspace configuration; a reserved KSeF series stays in force (direct owners only)')
  .requiredOption('--source <source>', 'workspace')
  .action(
    withInput(z.tuple([workspaceInvoicingSourceInputSchema]), async (ctx, [input]) => {
      emit(withInvoicingSourceReason(await ctx.api.restoreWorkspaceInvoicingSource(input), ctx.json), ctx.json, invoicingSourceChangeText);
    }),
  );
configSource
  .command('storage')
  .description('Show where the active tenant takes its object storage from and the subfolder it uses (staff with secret access)')
  .action(
    withInput(z.tuple([noOptionsSchema]), async (ctx) => {
      emit(await ctx.api.getWorkspaceStorageSource(), ctx.json, workspaceStorageSourceText);
    }),
  );
configSource
  .command('storage-set')
  .description('Switch object storage back to the workspace configuration (direct owners only)')
  .requiredOption('--source <source>', 'workspace')
  .option('--objects-copied', 'Confirm that the stored objects were copied to the workspace storage')
  .action(
    withInput(z.tuple([workspaceStorageSourceInputSchema.omit({ group: true })]), async (ctx, [input]) => {
      emit(withStorageSourceReason(await ctx.api.restoreWorkspaceStorageSource({ group: STORAGE_CONFIG_GROUP, ...input }), ctx.json), ctx.json, storageSourceChangeText);
    }),
  );

const emailSource = tenant.command('email-source').description('Where the active tenant takes its e-mail transport from');
emailSource
  .command('show')
  .description('Show the organization and the e-mail transport in force (staff with secret access)')
  .action(
    withInput(z.tuple([noOptionsSchema]), async (ctx) => {
      emit(await ctx.api.getWorkspaceEmailSource(), ctx.json, workspaceEmailSourceText);
    }),
  );
emailSource
  .command('set')
  .description('Switch the e-mail transport back to the workspace configuration (direct owners only)')
  .requiredOption('--source <source>', 'workspace')
  .action(
    withInput(z.tuple([workspaceEmailSourceInputSchema]), async (ctx, [input]) => {
      emit(withEmailSourceReason(await ctx.api.restoreWorkspaceEmailSource(input), ctx.json), ctx.json, emailSourceChangeText);
    }),
  );

const metaCapi = program.command('meta-capi').description('Meta conversion delivery evidence');
metaCapi.command('events').description('List the latest 100 conversion outcomes in the selected workspace').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.metaCapiEvents(), ctx.json, (data) => data.events.map((event) =>
      `${event.transactionId} ${event.status} ${event.sentAt ?? event.recordedAt} ${event.error ?? ''}`).join('\n'));
  }),
);
const crossBorderVatLine = (settings: TenantSettings): string => {
  const value = settings.crossBorderVat;
  if (value == null || !value.enabled) return 'cross-border VAT: off';
  return `cross-border VAT: on (explicit destination choice ${String(value.destinationTaxationChosen)}, Union OSS registered ${String(value.ossRegistered)}, courses ${value.courseSupplyClassification}, VAT-UE registered ${String(value.vatUeRegistered)})`;
};
const shippingSettingsLines = (settings: TenantSettings): string[] => [
  `shipping rates: ${(settings.shippingRates ?? []).length === 0 ? '(none)' : (settings.shippingRates ?? [])
    .map((rate) => `${rate.id} ${rate.label} ${rate.amountCents} (${rate.active ? 'active' : 'inactive'})`).join('; ')}`,
  `InPost parcel locker map token: ${settings.inpostGeowidgetToken == null ? '(not set)' : '(set)'}`,
  `checkout return origins: ${(settings.checkoutReturnOrigins ?? []).length === 0 ? '(none)' : (settings.checkoutReturnOrigins ?? []).join(', ')}`,
  storefrontSettingLine(settings.storefront),
];

const splitCheckoutReturnOrigins = (value: string): string[] =>
  value.split(',').map((origin) => origin.trim()).filter((origin) => origin !== '');

tenant.command('settings').description('Show tenant settings').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.getTenantSettings(), ctx.json, (data) =>
      [
        `dark accent: ${data.settings.accentColor ?? '(not set)'}`,
        `light accent: ${data.settings.accentLight ?? '(automatic)'}`,
        `billing portal url: ${data.settings.billingPortalUrl ?? '(not set)'}`,
        `KSeF submission mode: ${data.settings.ksefSubmissionMode ?? 'automatic'}`,
        `video autoplay default: ${String(data.settings.videoAutoplayDefault)}`,
        `member video autoplay override: ${String(data.settings.memberVideoAutoplayOverride)}`,
        `analytics tag ID: ${data.settings.analyticsTagId ?? '(not set)'}`,
        `analytics Meta Pixel ID: ${data.settings.analyticsMetaPixelId ?? '(not set)'}`,
        `analytics consent cookie name: ${data.settings.analyticsConsentCookieName ?? '(not set)'}`,
        `analytics consent cookie value: ${data.settings.analyticsConsentCookieValue ?? '(not set)'}`,
        `analytics load without consent: ${String(data.settings.analyticsLoadWithoutConsent ?? false)}`,
        `Meta CAPI enabled: ${String(data.settings.analyticsMetaCapiEnabled ?? false)}`,
        `Meta CAPI test event code: ${data.settings.analyticsMetaCapiTestEventCode ?? '(not set)'}`,
        crossBorderVatLine(data.settings),
        ...shippingSettingsLines(data.settings),
      ].join('\n'),
    );
  }),
);

tenant.command('furgonetka').description('Show the masked Furgonetka settings for both connections')
  .action(withCtx(async (ctx) => emit(await ctx.api.furgonetkaSettings(), ctx.json, furgonetkaSettingsText)));

tenant.command('furgonetka-services').description('List services available to the connection')
  .requiredOption('--slot <slot>', 'sandbox or production')
  .action(withInput(z.tuple([furgonetkaCliSlot]), async (ctx, [{ slot }]) =>
    emit(await ctx.api.furgonetkaServices({ slot }), ctx.json, furgonetkaServicesText)));

furgonetkaConfigureOptions(tenant.command('furgonetka-set').description('Set the Furgonetka app, sender defaults or a map key'))
  .action(withInput(z.tuple([furgonetkaCliOptions]), async (ctx, [options]) => {
    const input = await furgonetkaCliInput(options);
    emit(input.ok ? await ctx.api.furgonetkaConfigure(input.value) : input, ctx.json, furgonetkaSlotText);
  }));

tenant.command('shipx').description('Show the InPost ShipX sender, shared sending methods and masked credentials').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.shipxSettings(), ctx.json, shipxSettingsLines);
  }),
);

tenant
  .command('shipx-set')
  .description('Update the InPost ShipX sender, sending methods shared by both connections or credentials of one connection (owner)')
  .option('--locker-sending-method <parcel_locker|pop|dispatch_order>', 'how the sender hands over locker shipments')
  .option('--courier-sending-method <pop|dispatch_order>', 'how the sender hands over courier shipments')
  .option('--slot <slot>', 'connection the credential options change: production (paid orders) or sandbox (test-mode orders)')
  .option('--organization-id <id>', 'ShipX organization id from Manager Paczek')
  .option('--token-env <name>', 'environment variable holding the ShipX API token from Manager Paczek; stored encrypted')
  .option('--token-stdin', 'read the ShipX API token from stdin')
  .option('--sender <json>', 'optional sender block as JSON (name, company, email, phone, street, buildingNumber, city, postCode), or null to let InPost use the organization data')
  .option('--clear-credentials', 'remove the stored organization id and token of the --slot connection')
  .action(
    withInput(z.tuple([tenantShipxSetOptionsSchema]), async (ctx, [options]) => {
      const slot = await shipxSlotPatch(options);
      if (!slot.ok) {
        emit(slot, ctx.json, () => '');
        return;
      }
      let sender: z.output<typeof shipxSenderSchema> | null | undefined;
      if (options.sender !== undefined) {
        const payload = await readJsonPayload(options.sender, undefined);
        const parsed = payload.ok ? parsedInput(shipxSenderSchema.nullable(), payload.value, 'Invalid sender') : payload;
        if (!parsed.ok) {
          emit(parsed, ctx.json, () => '');
          return;
        }
        sender = parsed.value;
      }
      emit(
        await ctx.api.shipxConfigure({
          ...(sender === undefined ? {} : { sender }),
          ...shipxSendingMethodsPatch(options),
          ...slot.value,
        }),
        ctx.json,
        shipxSettingsLines,
      );
    }),
  );

tenant
  .command('settings-set')
  .description('Update tenant settings (owner)')
  .option('--analytics-tag-id <id>', 'GA4 measurement ID; empty string clears')
  .option('--analytics-meta-pixel-id <id>', 'Meta Pixel ID; empty string clears')
  .option('--analytics-meta-capi-enabled <value>', 'true or false; requires explicit buyer consent')
  .option('--analytics-meta-capi-test-event-code <code>', 'Meta test event code; empty string clears')
  .option('--analytics-meta-capi-consent-heading <text>', 'Consent heading; empty string restores the default')
  .option('--analytics-meta-capi-consent-body <text>', 'Consent body; empty string restores the default')
  .option('--analytics-meta-capi-consent-accept-label <text>', 'Consent accept label; empty string restores the default')
  .option('--analytics-meta-capi-consent-decline-label <text>', 'Consent decline label; empty string restores the default')
  .option('--analytics-consent-cookie-name <name>', 'consent cookie name (readable on the checkout host); empty string clears')
  .option('--analytics-consent-cookie-value <value>', 'required consent cookie substring; empty string clears')
  .option('--analytics-load-without-consent <value>', "'true' or 'false' — load without checking consent")
  .option('--ksef-submission-mode <mode>', 'automatic or manual')
  .option('--accent-color <hex>', 'dark-scheme accent (#RRGGBB)')
  .option('--accent-light <hex>', 'optional light-scheme accent (#RRGGBB)')
  .option('--clear-accent-color', 'use the platform accent')
  .option('--clear-accent-light', 'derive the light accent automatically')
  .option('--billing-portal-url <url>', 'billing portal URL shown to members')
  .option('--clear-billing-portal-url', 'remove the billing portal URL')
  .option('--video-autoplay-default <value>', "'true' or 'false' — default lesson video autoplay")
  .option('--member-video-autoplay-override <value>', "'true' or 'false' — let members override autoplay")
  .option('--shipping-rates <json>', 'inline JSON array of up to five shipping rates, e.g. [{"id":"locker","label":"Parcel locker","amountCents":1499,"carrier":"inpost","pickupPoint":"inpost_locker","active":true}]')
  .option('--inpost-geowidget-token <token>', 'public InPost parcel locker map token; empty string clears')
  .option('--checkout-return-origins <origins>', 'comma-separated https origins (at most five) an external shop may send buyers back to; empty string clears')
  .option('--cross-border-vat <json>', 'inline JSON, e.g. {"enabled":true,"destinationTaxationChosen":false,"ossRegistered":true,"courseSupplyClassification":"electronic_service","vatUeRegistered":true}; ossRegistered means the Union OSS scheme only, not non-Union OSS or IOSS, and from 1 January 2027 it also counts as the choice of taxation at destination; a field left out keeps its stored value, or its switched-off value when nothing is stored; empty string turns cross-border VAT off')
  .option('--storefront-mode <mode>', "'builtin' or 'external': whether the workspace's storefront is the built-in one or a separate site")
  .option('--storefront-external-origin <origin>', 'https origin of the external storefront, accepted as a checkout return origin; empty string clears')
  .action(
    withInput(z.tuple([tenantSettingsOptionsSchema]), async (ctx, [options]) => {
      let shippingRates: ShippingRate[] | undefined;
      if (options.shippingRates !== undefined) {
        const payload = await readJsonPayload(options.shippingRates, undefined);
        if (!payload.ok) {
          emit(payload, ctx.json, () => '');
          return;
        }
        const parsed = parsedInput(shippingRatesSchema, payload.value, 'Invalid shipping rates');
        if (!parsed.ok) {
          emit(parsed, ctx.json, () => '');
          return;
        }
        shippingRates = parsed.value;
      }
      let crossBorderVat: CrossBorderVatSettingsInput | null | undefined;
      if (options.crossBorderVat === '') crossBorderVat = null;
      else if (options.crossBorderVat !== undefined) {
        const payload = await readJsonPayload(options.crossBorderVat, undefined);
        if (!payload.ok) {
          emit(payload, ctx.json, () => '');
          return;
        }
        const parsed = parsedInput(crossBorderVatSettingsInputSchema, payload.value, 'Invalid cross-border VAT settings');
        if (!parsed.ok) {
          emit(parsed, ctx.json, () => '');
          return;
        }
        crossBorderVat = parsed.value;
      }
      const accentColor = options.clearAccentColor === true ? null : options.accentColor;
      const accentLight = options.clearAccentLight === true ? null : options.accentLight;
      const billingPortalUrl = options.clearBillingPortalUrl === true ? null : options.billingPortalUrl;
      const metaCapi = {
        analyticsMetaCapiEnabled: options.analyticsMetaCapiEnabled,
        analyticsMetaCapiTestEventCode: options.analyticsMetaCapiTestEventCode,
        analyticsMetaCapiConsentHeading: options.analyticsMetaCapiConsentHeading,
        analyticsMetaCapiConsentBody: options.analyticsMetaCapiConsentBody,
        analyticsMetaCapiConsentAcceptLabel: options.analyticsMetaCapiConsentAcceptLabel,
        analyticsMetaCapiConsentDeclineLabel: options.analyticsMetaCapiConsentDeclineLabel,
      };
      if (
        Object.values(metaCapi).every((value) => value === undefined) &&
        accentColor === undefined && accentLight === undefined &&
        billingPortalUrl === undefined &&
        options.videoAutoplayDefault === undefined &&
        options.memberVideoAutoplayOverride === undefined &&
        options.ksefSubmissionMode === undefined &&
        options.analyticsTagId === undefined &&
        options.analyticsMetaPixelId === undefined &&
        options.analyticsConsentCookieName === undefined &&
        options.analyticsConsentCookieValue === undefined &&
        options.analyticsLoadWithoutConsent === undefined &&
        shippingRates === undefined &&
        options.inpostGeowidgetToken === undefined &&
        options.checkoutReturnOrigins === undefined &&
        crossBorderVat === undefined &&
        !hasStorefrontOptions(options)
      ) {
        emit(
          err(validation('Pass at least one tenant setting option')),
          ctx.json,
          () => '',
        );
        return;
      }
      const storefront = await storefrontSettingInput(options, () => ctx.api.getTenantSettings());
      if (!storefront.ok) {
        emit(storefront, ctx.json, () => '');
        return;
      }
      emit(await ctx.api.updateTenantSettings({
        ...metaCapi,
        ...(options.analyticsTagId === undefined ? {} : { analyticsTagId: options.analyticsTagId }),
        ...(options.analyticsMetaPixelId === undefined ? {} : { analyticsMetaPixelId: options.analyticsMetaPixelId }),
        ...(options.analyticsConsentCookieName === undefined ? {} : { analyticsConsentCookieName: options.analyticsConsentCookieName }),
        ...(options.analyticsConsentCookieValue === undefined ? {} : { analyticsConsentCookieValue: options.analyticsConsentCookieValue }),
        ...(options.analyticsLoadWithoutConsent === undefined ? {} : { analyticsLoadWithoutConsent: options.analyticsLoadWithoutConsent }),
        ...(options.ksefSubmissionMode === undefined ? {} : { ksefSubmissionMode: options.ksefSubmissionMode }),
        ...(accentColor === undefined ? {} : { accentColor }),
        ...(accentLight === undefined ? {} : { accentLight }),
        ...(billingPortalUrl === undefined ? {} : { billingPortalUrl }),
        ...(options.videoAutoplayDefault === undefined
          ? {}
          : { videoAutoplayDefault: options.videoAutoplayDefault }),
        ...(options.memberVideoAutoplayOverride === undefined
          ? {}
          : { memberVideoAutoplayOverride: options.memberVideoAutoplayOverride }),
        ...(shippingRates === undefined ? {} : { shippingRates }),
        ...(options.inpostGeowidgetToken === undefined ? {} : { inpostGeowidgetToken: options.inpostGeowidgetToken }),
        ...(options.checkoutReturnOrigins === undefined ? {} : { checkoutReturnOrigins: splitCheckoutReturnOrigins(options.checkoutReturnOrigins) }),
        ...(crossBorderVat === undefined ? {} : { crossBorderVat }),
        ...(storefront.value === undefined ? {} : { storefront: storefront.value }),
      }), ctx.json, (data) =>
        [
          `dark accent: ${data.settings.accentColor ?? '(not set)'}`,
          `light accent: ${data.settings.accentLight ?? '(automatic)'}`,
          `billing portal url: ${data.settings.billingPortalUrl ?? '(not set)'}`,
          `KSeF submission mode: ${data.settings.ksefSubmissionMode ?? 'automatic'}`,
          `video autoplay default: ${String(data.settings.videoAutoplayDefault)}`,
          `member video autoplay override: ${String(data.settings.memberVideoAutoplayOverride)}`,
          `analytics tag ID: ${data.settings.analyticsTagId ?? '(not set)'}`,
          `analytics Meta Pixel ID: ${data.settings.analyticsMetaPixelId ?? '(not set)'}`,
          `analytics consent cookie name: ${data.settings.analyticsConsentCookieName ?? '(not set)'}`,
          `analytics consent cookie value: ${data.settings.analyticsConsentCookieValue ?? '(not set)'}`,
          `analytics load without consent: ${String(data.settings.analyticsLoadWithoutConsent ?? false)}`,
          `Meta CAPI enabled: ${String(data.settings.analyticsMetaCapiEnabled ?? false)}`,
          `Meta CAPI test event code: ${data.settings.analyticsMetaCapiTestEventCode ?? '(not set)'}`,
          crossBorderVatLine(data.settings),
          ...shippingSettingsLines(data.settings),
        ].join('\n'),
      );
    }),
  );

type RedirectCreateOptions = z.output<typeof redirectCreateOptionsSchema>;
type RedirectTargetOptions = Omit<RedirectCreateOptions, 'from'>;

const redirectTarget = (
  options: RedirectTargetOptions,
): Result<TenantRedirectCreateBody['target'], AppError> => {
  if (options.path !== undefined && (options.course !== undefined || options.lesson !== undefined)) {
    return err(validation('Pass --path <path> or --course <id>, never both'));
  }
  if (options.lesson !== undefined) {
    return options.course === undefined
      ? err(validation('Pass --course <id> together with --lesson <id>'))
      : ok({
          kind: 'lesson',
          courseId: options.course,
          lessonId: options.lesson,
          ...(options.anchor === undefined ? {} : { anchor: options.anchor }),
        });
  }
  if (options.anchor !== undefined) return err(validation('Pass --anchor only with --lesson'));
  if (options.course !== undefined) return ok({ kind: 'course', courseId: options.course });
  return options.path === undefined
    ? err(validation('Pass --course <id>, --course <id> --lesson <id>, or --path <path>'))
    : ok({ kind: 'path', path: options.path });
};

const domain = program.command('domain').description('Custom domains in the active tenant');

domain
  .command('show')
  .description('Show custom domains and DNS record statuses')
  .action(withInput(z.tuple([noOptionsSchema]), async (ctx) => {
    emit(await ctx.api.getTenantRouting(), ctx.json, ({ routing }) => [
      routing.tenantHost,
      ...routing.customDomains.flatMap((entry) => [
        `${entry.domain}\t${entry.status}`,
        ...(entry.heldUntil == null ? [] : [`Held until: ${entry.heldUntil}`]),
        ...entry.records.map((record) =>
          `${record.type}\t${record.name}\t${record.value}\t${record.status}`,
        ),
      ]),
      ...(routing.expiredCustomDomains ?? []).map((name) => `Expired: ${name} — ownership was not verified; add it again for a new check.`),
    ].join('\n'));
  }));

const redirect = program.command('redirect').description('Path redirects in the active tenant');

redirect
  .command('list')
  .description('List redirects ordered by source path')
  .option('--search <text>', 'match the source or target path')
  .option('--limit <n>')
  .option('--offset <n>')
  .action(
    withInput(z.tuple([redirectListOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.getTenantRedirects({
          ...(options.search === undefined ? {} : { search: options.search }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
          ...(options.offset === undefined ? {} : { offset: options.offset }),
        }),
        ctx.json,
        (data) =>
          data.redirects.length === 0
            ? 'no redirects'
            : [
                `${String(data.total)} redirect(s)`,
                ...data.redirects.map((entry) =>
                  `${entry.fromPath}\t${entry.targetPath}${entry.targetAnchor === null ? '' : `#${entry.targetAnchor}`}\t${entry.permanent ? '301' : '302'}\t${entry.origin}\t${String(entry.hitCount)} hit(s)\tlast hit ${entry.lastHitAt ?? 'never'}\t${entry.locked ? 'locked' : 'unlocked'}\t(${entry.id})`,
                ),
              ].join('\n'),
      );
    }),
  );

redirect
  .command('create')
  .description('Add a redirect answered on every tenant host')
  .requiredOption('--from <path>', 'source path the previous site served')
  .option('--course <id>', 'redirect to a course page')
  .option('--lesson <id>', 'redirect to a lesson, requires --course')
  .option('--anchor <anchor>', 'lesson section anchor, requires --lesson')
  .option('--path <path>', 'redirect to a path in this workspace')
  .option('--temporary', 'answer 302 instead of 301')
  .option('--locked', 'prevent deletion of the source path')
  .action(
    withInput(z.tuple([redirectCreateOptionsSchema]), async (ctx, [options]) => {
      const target = redirectTarget(options);
      if (!target.ok) {
        emit(target, ctx.json, () => '');
        return;
      }
      emit(
        await ctx.api.createTenantRedirect({
          fromPath: options.from,
          target: target.value,
          permanent: options.temporary !== true,
          locked: options.locked === true,
        }),
        ctx.json,
        (data) => `created redirect ${data.redirect.fromPath} -> ${data.redirect.targetPath} (${data.redirect.id})`,
      );
    }),
  );

redirect
  .command('update <id>')
  .description('Retarget a redirect without changing its source path')
  .option('--course <id>', 'redirect to a course page')
  .option('--lesson <id>', 'redirect to a lesson, requires --course')
  .option('--anchor <anchor>', 'lesson section anchor, requires --lesson')
  .option('--path <path>', 'redirect to a path in this workspace')
  .option('--permanent', 'answer 301; browsers may cache and bypass later retargeting and hit counting')
  .option('--temporary', 'answer 302 (retargetable links)')
  .option('--locked', 'prevent deletion of the source path')
  .option('--unlocked', 'allow deletion of the source path')
  .action(
    withInput(z.tuple([z.string().min(1), redirectUpdateOptionsSchema]), async (ctx, [id, options]) => {
      const target = redirectTarget(options);
      if (!target.ok) {
        emit(target, ctx.json, () => '');
        return;
      }
      const input: TenantRedirectUpdateBody = {
        id,
        target: target.value,
        permanent: options.permanent === true,
        locked: options.locked === true,
      };
      emit(
        await ctx.api.updateTenantRedirect(input),
        ctx.json,
        (data) => `updated redirect ${data.redirect.fromPath} -> ${data.redirect.targetPath} (${data.redirect.id})`,
      );
    }),
  );

redirect
  .command('delete <id>')
  .description('Remove a redirect')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      emit(
        await ctx.api.deleteTenantRedirect({ id }),
        ctx.json,
        (data) => `deleted redirect ${data.id}`,
      );
    }),
  );

const telemetryStore = program.command('telemetry-store').description('Customer-owned campaign statistics storage');
telemetryStore.command('status').action(withInput(z.tuple([noOptionsSchema]), async (ctx) => {
  emit(await ctx.api.telemetryStore(), ctx.json, (data) => JSON.stringify(data));
}));
telemetryStore.command('probe').action(withInput(z.tuple([noOptionsSchema]), async (ctx) => {
  emit(await ctx.api.probeTelemetry(), ctx.json, (data) => JSON.stringify(data));
}));
telemetryStore.command('disconnect').action(withInput(z.tuple([noOptionsSchema]), async (ctx) => {
  emit(await ctx.api.disconnectTelemetry(), ctx.json, (data) => JSON.stringify(data));
}));
telemetryStore.command('connect').requiredOption('--connection-string <uri>', 'MongoDB connection string').requiredOption('--region <label>', 'Database region label')
  .action(withInput(z.tuple([z.object({ connectionString: z.string().min(1), region: z.string().min(1) })]), async (ctx, [input]) => {
    emit(await ctx.api.connectTelemetry(input), ctx.json, (data) => JSON.stringify(data));
  }));

const onboarding = program.command('onboarding').description('Creator onboarding checklist');

const onboardingLines = (data: { onboarding: { steps: { id: string; done: boolean; target: string }[]; dismissed: boolean } }): string => {
  const done = data.onboarding.steps.filter((step) => step.done).length;
  return [
    `onboarding: ${done}/${data.onboarding.steps.length} done${data.onboarding.dismissed ? ' (dismissed)' : ''}`,
    ...data.onboarding.steps.map((step) => `[${step.done ? 'x' : ' '}] ${step.id}\t${step.target}`),
  ].join('\n');
};

onboarding.command('show').description('Show the checklist for the active tenant').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.getOnboarding(), ctx.json, onboardingLines);
  }),
);

onboarding.command('dismiss').description('Hide the checklist for the active tenant').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.dismissOnboarding(), ctx.json, onboardingLines);
  }),
);

const product = program.command('product').description('Products in the active tenant');

const salesChannelLabel = (product: { salesChannel?: ProductSalesChannel }): string =>
  product.salesChannel === 'sales_links_only' ? '  [sales links only]' : '';

product.command('list').description('List products').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.listProducts(), ctx.json, (data) =>
      data.products.length === 0
        ? 'no products'
        : data.products
            .map((p) => {
              const stock = data.stock.find((entry) => entry.productId === p.id);
              return `- ${p.title}  ${p.priceCents} ${p.currency}  [${p.published ? 'published' : 'draft'}]${salesChannelLabel(p)}${stock === undefined ? '' : `  {${formatProductStock(stock)}}`}  (${p.id.slice(0, 8)})`;
            })
            .join('\n'),
    );
  }),
);

registerStockCommands(product, cliCtx);

product
  .command('copies')
  .description('List issued copies for an order or member, or find a product copy')
  .option('--order-id <id>')
  .option('--member-id <id>')
  .option('--product-id <id>')
  .option('--copy-identifier <identifier>')
  .option('--cursor <cursor>')
  .action(withInput(z.tuple([z.object({
    orderId: z.string().optional(), memberId: z.string().optional(),
    productId: z.string().optional(), copyIdentifier: z.string().optional(), cursor: z.string().optional(),
  })]), async (ctx, [query]) => {
    emit(await ctx.api.listDownloadCopies(query), ctx.json, (data) => JSON.stringify(data.copies, null, 2));
  }));

product
  .command('create')
  .description('Create a product in the active tenant')
  .option('--visibility <visibility>', 'listed or unlisted')
  .option('--sales-channel <channel>', 'any or sales_links_only (sold only as part of a sales link)')
  .option('--delivery-method <method>', 'pickup or shipping (shipping requires --type physical)')
  .option('--parcel-template <size>', 'InPost parcel size: small, medium (default) or large')
  .requiredOption('--title <title>')
  .option('--type <type>', 'course, digital_download, membership or physical')
  .option('--slug <slug>', 'tenant-unique product slug')
  .option('--vat-rate <rate>', '5, 8, 23 or exempt')
  .option('--vat-exemption-basis <text>', 'legal basis for VAT exemption')
  .option('--price-cents <cents>', 'price in integer cents')
  .option('--price <amount>', 'price in currency units, e.g. 199 or 199.99')
  .option('--currency <currency>', '3-letter uppercase currency code')
  .option('--description <description>')
  .option('--cover-url <url>', 'absolute cover image URL')
  .option('--images-file <path>', 'JSON file with the ordered gallery, e.g. [{"url":"/api/public/assets/product-image/<file>","alt":"Front view"}], or - for stdin; [] removes every gallery image')
  .option('--access-items <json>', 'inline JSON access items, e.g. [{"level":"course","courseId":"c1"},{"level":"modules","courseId":"c1","moduleIds":["m1"]}]')
  .option('--compliance <json>', 'product safety information (GPSR) as a JSON object; with manufacturerOutsideEu true it needs responsiblePersonName, responsiblePersonAddress and responsiblePersonEmail')
  .option('--personalization-file <path>', 'JSON file with the buyer personalisation the product offers at checkout')
  .option('--no-personalization', 'offer no buyer personalisation')
  .option('--variant-group <slug>', 'products sharing a variant group are offered as variants of each other')
  .option('--variant-label <label>', 'label of this product in its variant group, e.g. "Black · ASA"')
  .option('--variant-position <number>', 'non-negative position within its variant group (0-9999)')
  .action(
    withInput(z.tuple([productCreateOptionsSchema]), async (ctx, [options]) => {
      if (options.price !== undefined && options.priceCents !== undefined) {
        emit(err(validation('Provide only one of --price and --price-cents')), ctx.json, () => '');
        return;
      }
      const priceCents = options.price ?? options.priceCents;
      if (priceCents === undefined) {
        emit(
          err(validation('Provide a price with --price (currency units) or --price-cents (integer cents)')),
          ctx.json,
          () => '',
        );
        return;
      }
      let accessItems: z.output<typeof productAccessItemsInlineSchema> | undefined;
      if (options.accessItems !== undefined) {
        const payload = await readJsonPayload(options.accessItems, undefined);
        if (!payload.ok) {
          emit(payload, ctx.json, () => '');
          return;
        }
        const parsed = parsedInput(productAccessItemsInlineSchema, payload.value, 'Invalid access items');
        if (!parsed.ok) {
          emit(parsed, ctx.json, () => '');
          return;
        }
        accessItems = parsed.value;
      }
      const compliance = await productComplianceOption(options.compliance);
      if (!compliance.ok) {
        emit(compliance, ctx.json, () => '');
        return;
      }
      const personalization = await productPersonalizationOption(options);
      if (!personalization.ok) {
        emit(personalization, ctx.json, () => '');
        return;
      }
      const images = await productImagesFileOption(options.imagesFile);
      if (!images.ok) {
        emit(images, ctx.json, () => '');
        return;
      }
      emit(
        await ctx.api.createProduct({
          ...(compliance.value === undefined ? {} : { compliance: compliance.value }),
          ...personalization.value,
          ...images.value,
          ...(options.variantGroup === undefined ? {} : { variantGroup: options.variantGroup }),
          ...(options.variantLabel === undefined ? {} : { variantLabel: options.variantLabel }),
          ...(options.variantPosition === undefined ? {} : { variantPosition: options.variantPosition }),
          ...(options.visibility === undefined ? {} : { visibility: options.visibility }),
          ...(options.salesChannel === undefined ? {} : { salesChannel: options.salesChannel }),
          ...(options.deliveryMethod === undefined ? {} : { deliveryMethod: options.deliveryMethod }),
          ...(options.parcelTemplate === undefined ? {} : { parcelTemplate: options.parcelTemplate }),
          ...(options.vatRate === undefined ? {} : { vatRate: options.vatRate }),
          ...(options.vatExemptionBasis === undefined ? {} : { vatExemptionBasis: options.vatExemptionBasis }),
          title: options.title,
          priceCents,
          ...(options.type === undefined ? {} : { type: options.type }),
          ...(options.slug === undefined ? {} : { slug: options.slug }),
          ...(options.currency === undefined ? {} : { currency: options.currency }),
          ...(options.description === undefined ? {} : { description: options.description }),
          ...(options.coverUrl === undefined ? {} : { coverUrl: options.coverUrl }),
          ...(accessItems === undefined ? {} : { accessItems }),
        }),
        ctx.json,
        (data) => `created: ${data.product.title}${salesChannelLabel(data.product)} (${data.product.id.slice(0, 8)})`,
      );
    }),
  );

product
  .command('delete <id>')
  .description('Permanently delete an eligible product draft')
  .option('--confirm', 'confirm permanent deletion')
  .action(
    withInput(z.tuple([z.string().min(1), z.object({ confirm: z.boolean().optional() })]), async (ctx, [productId, options]) => {
      if (options.confirm !== true) {
        emit(err(validation('Product deletion requires --confirm')), ctx.json, () => '');
        return;
      }
      emit(await ctx.api.deleteProductDraft({ productId }), ctx.json, () => 'deleted product draft');
    }),
  );

product
  .command('publish <id>')
  .description('Publish a product')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      emit(await ctx.api.publishProduct({ id }), ctx.json, (data) =>
        `published: ${data.product.title} (${data.product.id.slice(0, 8)})`,
      );
    }),
  );

product
  .command('unpublish <id>')
  .description('Return a published product to draft')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      emit(await ctx.api.unpublishProduct({ id }), ctx.json, (data) =>
        `unpublished: ${data.product.title} (${data.product.id.slice(0, 8)})`,
      );
    }),
  );

product
  .command('update <id>')
  .description('Update product title, description, cover, gallery, visibility, sales channel, delivery method, parcel size, safety information, personalisation or variant')
  .option('--visibility <visibility>', 'listed or unlisted')
  .option('--sales-channel <channel>', 'any or sales_links_only (sold only as part of a sales link)')
  .option('--delivery-method <method>', 'pickup or shipping (physical products only)')
  .option('--parcel-template <size>', 'InPost parcel size: small, medium or large')
  .option('--vat-rate <rate>', '5, 8, 23 or exempt')
  .option('--vat-exemption-basis <text>', 'legal basis for VAT exemption')
  .option('--title <title>')
  .option('--description <description>')
  .option('--cover-url <url>', 'absolute cover image URL')
  .option('--clear-cover', 'remove the current cover image')
  .option('--images-file <path>', 'JSON file with the ordered gallery, e.g. [{"url":"/api/public/assets/product-image/<file>","alt":"Front view"}], or - for stdin; [] removes every gallery image')
  .option('--compliance <json>', 'product safety information (GPSR) as a JSON object, or null to remove it; with manufacturerOutsideEu true it needs responsiblePersonName, responsiblePersonAddress and responsiblePersonEmail')
  .option('--personalization-file <path>', 'JSON file with the buyer personalisation the product offers at checkout')
  .option('--no-personalization', 'remove the buyer personalisation')
  .option('--variant-group <slug>', 'products sharing a variant group are offered as variants of each other')
  .option('--variant-label <label>', 'label of this product in its variant group')
  .option('--variant-position <number>', 'non-negative position within its variant group (0-9999)')
  .option('--clear-variant', 'remove the variant group, label and position')
  .action(
    withInput(z.tuple([z.string().min(1), productUpdateOptionsSchema]), async (ctx, [id, options]) => {
      if (options.coverUrl !== undefined && options.clearCover) {
        emit(err(validation('Provide only one of --cover-url and --clear-cover')), ctx.json, () => '');
        return;
      }
      if (options.clearVariant && (options.variantGroup !== undefined || options.variantLabel !== undefined || options.variantPosition !== undefined)) {
        emit(err(validation('Provide only one of --clear-variant and --variant-group/--variant-label/--variant-position')), ctx.json, () => '');
        return;
      }
      const compliance = await productComplianceOption(options.compliance);
      if (!compliance.ok) {
        emit(compliance, ctx.json, () => '');
        return;
      }
      const personalization = await productPersonalizationOption(options);
      if (!personalization.ok) {
        emit(personalization, ctx.json, () => '');
        return;
      }
      const images = await productImagesFileOption(options.imagesFile);
      if (!images.ok) {
        emit(images, ctx.json, () => '');
        return;
      }
      emit(
        await ctx.api.updateProduct({
          ...(compliance.value === undefined ? {} : { compliance: compliance.value }),
          ...personalization.value,
          ...images.value,
          ...(options.clearVariant ? { variantGroup: null, variantLabel: null, variantPosition: null } : {}),
          ...(options.variantGroup === undefined ? {} : { variantGroup: options.variantGroup }),
          ...(options.variantLabel === undefined ? {} : { variantLabel: options.variantLabel }),
          ...(options.variantPosition === undefined ? {} : { variantPosition: options.variantPosition }),
          ...(options.visibility === undefined ? {} : { visibility: options.visibility }),
          ...(options.salesChannel === undefined ? {} : { salesChannel: options.salesChannel }),
          ...(options.deliveryMethod === undefined ? {} : { deliveryMethod: options.deliveryMethod }),
          ...(options.parcelTemplate === undefined ? {} : { parcelTemplate: options.parcelTemplate }),
          id,
          ...(options.vatRate === undefined ? {} : { vatRate: options.vatRate }),
          ...(options.vatExemptionBasis === undefined ? {} : { vatExemptionBasis: options.vatExemptionBasis }),
          ...(options.title === undefined ? {} : { title: options.title }),
          ...(options.description === undefined ? {} : { description: options.description }),
          ...(options.coverUrl === undefined && !options.clearCover
            ? {}
            : { coverUrl: options.clearCover ? null : options.coverUrl }),
        }),
        ctx.json,
        (data) => `updated: ${data.product.title}${salesChannelLabel(data.product)} (${data.product.id.slice(0, 8)})`,
      );
    }),
  );

product
  .command('image-upload <file>')
  .description('Upload a product gallery image and print its URL for --images-file; the image joins a gallery only through product create or update')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [file]) => {
      const input = await imageUploadInput('product-image', file);
      emit(input.ok ? await ctx.api.uploadProductImage(input.value) : input, ctx.json, (data) => data.url);
    }),
  );

product
  .command('access-items <id>')
  .description('Replace a product access items (course/module/lesson grants)')
  .option('--data <json>', 'inline JSON access items union array (level: course|modules|lessons)')
  .option('--json-file <path>', 'path to a JSON file with the access items array')
  .action(
    withInput(z.tuple([z.string().min(1), jsonSourceOptionsSchema]), async (ctx, [id, options]) => {
      const payload = await readJsonPayload(options.data, options.jsonFile);
      if (!payload.ok) {
        emit(payload, ctx.json, () => '');
        return;
      }
      const input = parsedInput(
        updateProductAccessItemsInputSchema,
        { id, accessItems: payload.value },
        'Invalid access items payload',
      );
      if (!input.ok) {
        emit(input, ctx.json, () => '');
        return;
      }
      emit(await ctx.api.updateProductAccessItems(input.value), ctx.json, (data) =>
        `updated access items: ${data.product.title} (${data.product.accessItems.length} item(s))`,
      );
    }),
  );

product
  .command('access-issues')
  .description('List products whose access items point at missing courses, modules or lessons')
  .action(
    withCtx(async (ctx) => {
      emit(await ctx.api.listProductAccessIssues(), ctx.json, (data) =>
        data.issues.length === 0
          ? 'no access issues'
          : data.issues
              .map((issue) => {
                const parts: string[] = [];
                if (issue.missingCourseIds.length > 0) {
                  parts.push(`courses: ${issue.missingCourseIds.join(', ')}`);
                }
                if (issue.missingModuleIds.length > 0) {
                  parts.push(`modules: ${issue.missingModuleIds.join(', ')}`);
                }
                if (issue.missingLessonIds.length > 0) {
                  parts.push(`lessons: ${issue.missingLessonIds.join(', ')}`);
                }
                return `- ${issue.productTitle} (${issue.productId.slice(0, 8)})  missing ${parts.join('; ')}`;
              })
              .join('\n'),
      );
    }),
  );

const priceCommand = program.command('price').description('Product prices in the active tenant (staff only)');

const formatPrice = (price: {
  id: string;
  kind: string;
  interval: string | null;
  amountCents: number;
  currency: string;
  active: boolean;
}): string => {
  const cadence = price.kind === 'recurring' ? `recurring/${price.interval ?? '?'}` : 'one-time';
  return `- ${price.amountCents} ${price.currency}  ${cadence}  [${price.active ? 'active' : 'inactive'}]  (${price.id})`;
};

priceCommand
  .command('add')
  .description('Add a price to a product')
  .requiredOption('--product <id>')
  .requiredOption('--kind <kind>', 'one_time or recurring')
  .option('--interval <interval>', 'month or year (required for recurring)')
  .option('--price-cents <cents>', 'amount in integer cents')
  .option('--price <amount>', 'amount in currency units, e.g. 199 or 199.99')
  .option('--currency <currency>', '3-letter uppercase currency code')
  .action(
    withInput(z.tuple([priceAddOptionsSchema]), async (ctx, [options]) => {
      if (options.price !== undefined && options.priceCents !== undefined) {
        emit(err(validation('Provide only one of --price and --price-cents')), ctx.json, () => '');
        return;
      }
      const amountCents = options.price ?? options.priceCents;
      if (amountCents === undefined) {
        emit(
          err(validation('Provide an amount with --price (currency units) or --price-cents (integer cents)')),
          ctx.json,
          () => '',
        );
        return;
      }
      emit(
        await ctx.api.createProductPrice({
          productId: options.product,
          kind: options.kind,
          amountCents,
          ...(options.interval === undefined ? {} : { interval: options.interval }),
          ...(options.currency === undefined ? {} : { currency: options.currency }),
        }),
        ctx.json,
        (data) => `created price: ${formatPrice(data.price)}`,
      );
    }),
  );

priceCommand
  .command('list')
  .description('List the prices of a product')
  .requiredOption('--product <id>')
  .action(
    withInput(z.tuple([z.object({ product: z.string().min(1) })]), async (ctx, [options]) => {
      emit(await ctx.api.listProductPrices(options.product), ctx.json, (data) =>
        data.prices.length === 0 ? 'no prices' : data.prices.map(formatPrice).join('\n'),
      );
    }),
  );

priceCommand
  .command('deactivate <id>')
  .description('Deactivate a price (existing subscriptions keep renewing)')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      emit(await ctx.api.deactivateProductPrice({ id }), ctx.json, (data) =>
        `deactivated price: ${formatPrice(data.price)}`,
      );
    }),
  );

const ordersCommand = program.command('orders').alias('order').description('Sales ledger of the active tenant (staff only)');
registerOrderChangeCommands(ordersCommand, cliCtx);
registerBuyerTimelineCommand(ordersCommand, 'order', cliCtx);
registerBuyerNoteCommand(ordersCommand, 'order', cliCtx);
const contactCommand = program.command('contact').description('Buyer contacts (staff only)');
registerBuyerTimelineCommand(contactCommand, 'contact', cliCtx);
registerBuyerNoteCommand(contactCommand, 'contact', cliCtx);
registerOrderRefundCommands(ordersCommand, cliCtx);

ordersCommand.command('verify <reference>').description('Verify an order by QR token or order number').action(
  withInput(z.tuple([z.string().min(1), z.object({})]), async (ctx, [reference]) => {
    emit(await ctx.api.verifyOrder({ reference }), ctx.json, (data) => JSON.stringify(data.order, null, 2));
  }),
);
ordersCommand.command('issue <orderId> <productId>').description('Record collection of a physical order line')
  .option('--count <n>', 'units handed over now (default 1, at most the units not yet issued)')
  .action(
    withInput(z.tuple([z.string().min(1), z.string().min(1), ordersIssueOptionsSchema]), async (ctx, [orderId, productId, options]) => {
      emit(await ctx.api.issueOrderLine({ orderId, productId, ...(options.count === undefined ? {} : { count: options.count }) }), ctx.json, (data) => JSON.stringify(data.order, null, 2));
    }),
  );
ordersCommand.command('vat-decision <orderId>').description('Show the stored cross-border VAT decision of an order, or null when none was made').action(
  withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [orderId]) => {
    emit(await ctx.api.orderVatDecision(orderId), ctx.json, vatDecisionText);
  }),
);
ordersCommand.command('oss-threshold').description('Show the EU distance-sales (OSS) threshold counter of the current and previous tax year').action(
  withInput(z.tuple([noOptionsSchema]), async (ctx) => {
    emit(await ctx.api.ossThresholdCounter(), ctx.json, (counter) => JSON.stringify(counter, null, 2));
  }),
);
ordersCommand.command('tracking <orderId>').description('Show the complete carrier tracking history for an order').action(
  withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [orderId]) => {
    emit(await ctx.api.shipmentTrackingHistory({ orderId }), ctx.json, shipmentTrackingHistoryLines);
  }),
);
ordersCommand
  .command('ship <orderId>')
  .description('Mark a paid, refunded or partially refunded order that is to pack as shipped and, except for a test-mode order, e-mail the buyer the tracking number')
  .requiredOption('--carrier <carrier>', 'inpost, furgonetka or other')
  .requiredOption('--tracking <number>', 'parcel tracking number, 4-64 characters')
  .action(
    withInput(z.tuple([z.string().min(1), ordersShipOptionsSchema]), async (ctx, [orderId, options]) => {
      emit(
        await ctx.api.shipOrder({ orderId, carrier: options.carrier, trackingNumber: options.tracking }),
        ctx.json,
        (data) => `shipped: ${data.order.id} (${data.order.shipment?.carrier ?? ''} ${data.order.shipment?.trackingNumber ?? ''})`,
      );
    }),
  );
ordersCommand
  .command('personalization <orderId> <productId>')
  .description('Correct the personalisation text of an order line; the first original text is kept')
  .requiredOption('--text <text>', 'the corrected text')
  .action(
    withInput(z.tuple([z.string().min(1), z.string().min(1), ordersPersonalizationOptionsSchema]), async (ctx, [orderId, productId, options]) => {
      emit(
        await ctx.api.correctOrderPersonalization({ orderId, productId, text: options.text }),
        ctx.json,
        (data) => `corrected personalisation: ${data.order.id} (${productId})`,
      );
    }),
  );
ordersCommand.command('delivery <orderId>').description('Correct delivery details of an order waiting to be packed')
  .option('--phone <phone>', 'delivery phone')
  .option('--recipient-name <name>', 'recipient name')
  .option('--locker <code>', 'parcel locker code')
  .option('--line1 <line>', 'street and building number; requires --postal-code and --city')
  .option('--line2 <line>', 'apartment or second address line; omitted means unchanged, empty clears it; requires --line1, --postal-code and --city')
  .option('--postal-code <code>', 'postal code')
  .option('--city <city>', 'city')
  .action(withInput(z.tuple([z.string().min(1), z.object({
    phone: z.string().optional(), recipientName: z.string().optional(), locker: z.string().optional(),
    line1: z.string().optional(), line2: z.string().optional(), postalCode: z.string().optional(), city: z.string().optional(),
  })]), async (ctx, [orderId, options]) => {
    const addressChanged = options.line1 !== undefined || options.line2 !== undefined || options.postalCode !== undefined || options.city !== undefined;
    if (addressChanged && (options.line1 === undefined || options.postalCode === undefined || options.city === undefined)) {
      emit(err(validation('Pass --line1, --postal-code and --city together; --line2 is optional and otherwise unchanged')), ctx.json, () => '');
      return;
    }
    const current = await ctx.api.getOrder(orderId);
    if (!current.ok) { emit(current, ctx.json, () => ''); return; }
    const shipping = current.value.order.shipping;
    if (shipping == null) { emit(err(validation('Order has no delivery details')), ctx.json, () => ''); return; }
    emit(await ctx.api.correctOrderDelivery({
      orderId,
      expected: {
        ...(options.phone === undefined ? {} : { phone: shipping.phone }),
        ...(options.recipientName === undefined ? {} : { recipientName: shipping.address.name }),
        ...(options.locker === undefined ? {} : { pickupPoint: shipping.pickupPoint?.code ?? null }),
        ...(addressChanged ? { address: { line1: shipping.address.line1, line2: shipping.address.line2, postalCode: shipping.address.postalCode, city: shipping.address.city } } : {}),
      },
      ...(options.phone === undefined ? {} : { phone: options.phone }),
      ...(options.recipientName === undefined ? {} : { recipientName: options.recipientName }),
      ...(options.locker === undefined ? {} : { pickupPoint: { ...(shipping.pickupPoint?.provider === 'furgonetka' ? { provider: 'furgonetka' as const } : {}), code: options.locker } }),
      ...(addressChanged ? { address: { line1: options.line1 ?? '', line2: options.line2 ?? shipping.address.line2, postalCode: options.postalCode ?? '', city: options.city ?? '' } } : {}),
    }), ctx.json, (data) => JSON.stringify(data, null, 2));
  }));
const ordersShipx = ordersCommand.command('shipx').description('InPost ShipX shipments and labels');
ordersShipx.command('show <orderId>').description('Show whether the order can use InPost ShipX and its stored shipment').action(
  withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [orderId]) => {
    emit(await ctx.api.shipxShipment({ orderId }), ctx.json, shipxOrderLines);
  }),
);
ordersShipx.command('refresh <orderId>').description('Read the live ShipX status of a shipment not yet paid, store it and show the order').action(
  withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [orderId]) => {
    emit(await ctx.api.shipxRefresh({ orderId }), ctx.json, shipxOrderLines);
  }),
);
ordersShipx
  .command('create <orderId>')
  .description('Create and pay the InPost label; keep the order to pack by default')
  .option('--mark-shipped', 'also mark the order as shipped and, except for a test-mode order, email the buyer', false)
  .option('--parcel-template <size>', 'InPost parcel size for this shipment: small, medium or large (default: the largest product template)')
  .option('--sending-method <parcel_locker|pop|dispatch_order>', 'sending method for a new shipment: parcel_locker, pop or dispatch_order for lockers; pop or dispatch_order for couriers')
  .action(
    withInput(z.tuple([z.string().min(1), ordersShipxCreateOptionsSchema]), async (ctx, [orderId, options]) => {
      emit(
        await ctx.api.shipxCreate({ orderId, markShipped: options.markShipped, ...(options.parcelTemplate === undefined ? {} : { parcelTemplate: options.parcelTemplate }), ...(options.sendingMethod === undefined ? {} : { sendingMethod: options.sendingMethod }) }),
        ctx.json,
        shipxCreateLine,
      );
    }),
  );
ordersShipx.command('discard <orderId>').description('Discard an InPost attempt that ShipX did not confirm, after checking Manager Paczek').action(
  withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [orderId]) => {
    emit(await ctx.api.shipxDiscard({ orderId }), ctx.json, () => `discarded the unconfirmed InPost attempt of ${orderId}`);
  }),
);
ordersShipx
  .command('label <orderId>')
  .description('Download the A6 PDF label of the InPost shipment')
  .requiredOption('--out <file>', 'write the PDF label to this file')
  .action(
    withInput(z.tuple([z.string().min(1), ordersShipxLabelOptionsSchema]), async (ctx, [orderId, options]) => {
      const result = await ctx.api.shipxLabel({ orderId });
      if (result.ok) await writeFile(options.out, result.value.bytes);
      emit(
        result.ok ? ok({ filename: result.value.filename, contentType: result.value.contentType, bytes: result.value.bytes.byteLength, out: options.out }) : result,
        ctx.json,
        (file) => `wrote ${file.filename} (${String(file.bytes)} bytes) to ${file.out}`,
      );
    }),
  );
const furgonetkaOrders = ordersCommand.command('furgonetka').description('Furgonetka shipment quotes, purchases and labels');
for (const [name, method] of [['show', 'furgonetkaShipment'], ['discard', 'furgonetkaDiscard']] as const) {
  furgonetkaOrders.command(`${name} <orderId>`).action(withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [orderId]) => {
    emit(await ctx.api[method]({ orderId }), ctx.json, furgonetkaShipmentLine);
  }));
}
furgonetkaQuoteFlags(furgonetkaOrders.command('quote <orderId>').description('Quote a shipment using the workspace sender and parcel defaults'))
  .action(withInput(z.tuple([z.string().min(1), furgonetkaQuoteOptions]), async (ctx, [orderId, options]) => {
    emit(await ctx.api.furgonetkaQuote({ orderId, ...options }), ctx.json, furgonetkaQuoteLine);
  }));
furgonetkaShipFlag(furgonetkaQuoteFlags(furgonetkaOrders.command('buy <orderId>').alias('create').description('Buy a shipment at the explicitly confirmed price')))
  .requiredOption('--confirmation <handle>', 'confirmation from the quote command')
  .action(withInput(z.tuple([z.string().min(1), furgonetkaBuyOptions]), async (ctx, [orderId, options]) => {
    emit(await ctx.api.furgonetkaBuy({ orderId, ...options }), ctx.json, furgonetkaShipmentLine);
  }));
furgonetkaRefreshFlags(furgonetkaOrders.command('refresh <orderId>').description('Reconcile the existing attempt without charging again'))
  .action(withInput(z.tuple([z.string().min(1), furgonetkaRefreshOptions]), async (ctx, [orderId, options]) => {
    emit(await ctx.api.furgonetkaRefresh({ orderId, ...options }), ctx.json, furgonetkaShipmentLine);
  }));
furgonetkaOrders.command('label <orderId>').description('Download the purchased PDF A6 or ZPL label')
  .requiredOption('--out <file>', 'write the label to a new file')
  .action(withInput(z.tuple([z.string().min(1), ordersShipxLabelOptionsSchema]), async (ctx, [orderId, { out }]) => {
    emit(await writeFurgonetkaLabel(await ctx.api.furgonetkaLabel({ orderId }), out), ctx.json, furgonetkaLabelLine);
  }));
ordersCommand
  .command('packing-list')
  .description('Export the orders to pack as a CSV packing list')
  .requiredOption('--format <format>', 'csv')
  .option('--fulfilment <status>', 'to_pack (default) or shipped')
  .option('--mode <mode>', 'live (default) or test')
  .option('--out <file>', 'write the packing list to a file instead of stdout')
  .action(
    withInput(z.tuple([ordersPackingListOptionsSchema]), async (ctx, [options]) => {
      const result = await ctx.api.ordersPackingList({
        format: options.format,
        mode: options.mode,
        ...(options.fulfilment === undefined ? {} : { fulfilmentStatus: options.fulfilment }),
      });
      if (result.ok && options.out !== undefined) await writeFile(options.out, result.value.content);
      emit(result, ctx.json, (file) => options.out === undefined ? file.content : `wrote ${file.filename} to ${options.out}`);
    }),
  );


ordersCommand
  .command('list')
  .description('List orders with filters, search and paging')
  .option('--mode <mode>', 'live or test; omit to include both')
  .option('--status <status>', 'paid, pending, failed, refunded or partially_refunded')
  .option('--product <id>')
  .option('--kind <kind>', 'one_time or recurring')
  .option('--coupon <id>')
  .option('--fulfilment <status>', 'to_pack (orders that still need shipping) or shipped')
  .option('--source <utm_source|none>', 'filter by campaign source or no attribution')
  .option('--source-exact', 'treat --source literally, including the campaign source none')
  .option('--search <text>', 'search by member e-mail, member name or product title')
  .option('--invoice <state>', 'with or without an invoice record')
  .option('--billing <request>', 'requested, company, private or none (invoice data the buyer gave at checkout)')
  .option('--invoice-requested <answer>', 'yes, no or unknown (whether the buyer asked for an invoice at checkout)')
  .option('--sort-by <field>', 'createdAt (default) or amountCents')
  .option('--sort-direction <direction>', 'desc (default) or asc')
  .option('--page <n>')
  .option('--page-size <n>')
  .action(
    withInput(z.tuple([ordersListOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.listOrders({
          ...(options.mode === undefined ? {} : { mode: options.mode }),
          ...(options.status === undefined ? {} : { status: options.status }),
          ...(options.product === undefined ? {} : { productId: options.product }),
          ...(options.kind === undefined ? {} : { kind: options.kind }),
          ...(options.coupon === undefined ? {} : { couponId: options.coupon }),
          ...(options.fulfilment === undefined ? {} : { fulfilmentStatus: options.fulfilment }),
          ...(options.source === undefined ? {} : { source: options.source }),
          ...(options.sourceExact === true ? { sourceMatch: 'exact' as const } : {}),
          ...(options.search === undefined ? {} : { search: options.search }),
          ...(options.invoice === undefined ? {} : { invoice: options.invoice }),
          ...(options.billing === undefined ? {} : { billing: options.billing }),
          ...(options.invoiceRequested === undefined ? {} : { invoiceRequested: options.invoiceRequested }),
          ...(options.sortBy === undefined ? {} : { sortBy: options.sortBy }),
          ...(options.sortDirection === undefined ? {} : { sortDirection: options.sortDirection }),
          ...(options.page === undefined ? {} : { page: options.page }),
          ...(options.pageSize === undefined ? {} : { pageSize: options.pageSize }),
        }),
        ctx.json,
        (data) =>
          data.orders.length === 0
            ? `no orders (total ${data.total})`
            : [
                ...data.orders.map(
                  (order) =>
                    `${order.createdAt}\t${orderStatusLabel(order)}\t${orderFulfilmentDisplay(order) ?? '-'}\t${order.amountCents} ${order.currency}\t${order.kind}\t${orderProductsLabel(order)}\t${order.memberEmail}\t${order.clientReference == null ? '' : `ref ${order.clientReference}\t`}(${order.id.slice(0, 8)})`,
                ),
                `page ${data.page}/${Math.max(1, Math.ceil(data.total / data.pageSize))} — ${data.total} order(s)`,
              ].join('\n'),
      );
    }),
  );

ordersCommand
  .command('export')
  .description('Export orders as CSV or JSON, mirroring the web sales export')
  .requiredOption('--format <format>', 'csv or json')
  .option('--status <status>', 'paid, pending, failed, refunded or partially_refunded')
  .option('--product <id>')
  .option('--kind <kind>', 'one_time or recurring')
  .option('--coupon <id>')
  .option('--fulfilment <status>', 'to_pack (orders that still need shipping) or shipped')
  .option('--source <utm_source|none>', 'filter by campaign source or no attribution')
  .option('--source-exact', 'treat --source literally, including the campaign source none')
  .option('--search <text>', 'search by member e-mail, member name or product title')
  .option('--invoice <state>', 'with or without an invoice record')
  .option('--billing <request>', 'requested, company, private or none (invoice data the buyer gave at checkout)')
  .option('--invoice-requested <answer>', 'yes, no or unknown (whether the buyer asked for an invoice at checkout)')
  .option('--sort-by <field>', 'createdAt (default) or amountCents')
  .option('--sort-direction <direction>', 'desc (default) or asc')
  .option('--out <file>', 'write the export to a file instead of stdout')
  .action(
    withInput(z.tuple([ordersExportOptionsSchema]), async (ctx, [options]) => {
      const result = await ctx.api.exportOrders({
        format: options.format,
        ...(options.status === undefined ? {} : { status: options.status }),
        ...(options.product === undefined ? {} : { productId: options.product }),
        ...(options.kind === undefined ? {} : { kind: options.kind }),
        ...(options.coupon === undefined ? {} : { couponId: options.coupon }),
        ...(options.fulfilment === undefined ? {} : { fulfilmentStatus: options.fulfilment }),
        ...(options.source === undefined ? {} : { source: options.source }),
        ...(options.sourceExact === true ? { sourceMatch: 'exact' as const } : {}),
        ...(options.search === undefined ? {} : { search: options.search }),
        ...(options.invoice === undefined ? {} : { invoice: options.invoice }),
        ...(options.billing === undefined ? {} : { billing: options.billing }),
        ...(options.invoiceRequested === undefined ? {} : { invoiceRequested: options.invoiceRequested }),
        ...(options.sortBy === undefined ? {} : { sortBy: options.sortBy }),
        ...(options.sortDirection === undefined ? {} : { sortDirection: options.sortDirection }),
      });
      if (result.ok && options.out !== undefined) {
        await writeFile(options.out, result.value.content);
      }
      emit(result, ctx.json, (file) =>
        options.out !== undefined ? `wrote ${file.filename} to ${options.out}` : file.content,
      );
    }),
  );

const invoiceCommand = program.command('invoice').description('Issue and submit invoices');

invoiceCommand
  .command('send')
  .description('Send a held invoice to KSeF')
  .requiredOption('--order-id <id>', 'order identifier')
  .action(withInput(z.tuple([z.object({ orderId: z.string().min(1) })]), async (ctx, [options]) => {
    emit(await ctx.api.sendInvoice(options.orderId), ctx.json, (data) =>
      `${data.invoice.id}\t${data.invoice.status}\t${data.invoice.invoiceNumber ?? ''}`,
    );
  }));

ordersCommand
  .command('consumer-sales-summary')
  .description('Summarize uninvoiced consumer sales by VAT rate')
  .requiredOption('--from <date>', 'first calendar day, YYYY-MM-DD')
  .requiredOption('--to <date>', 'last calendar day, YYYY-MM-DD')
  .option('--format <format>', 'json or csv', 'json')
  .option('--out <file>', 'write the summary to a file instead of stdout')
  .action(withInput(z.tuple([z.object({ from: z.string(), to: z.string(), format: z.enum(['json', 'csv']).default('json'), out: z.string().optional() })]), async (ctx, [options]) => {
    const parsed = consumerSalesRequestSchema.safeParse({ from: options.from, to: options.to, format: options.format });
    if (!parsed.success) return emit(err(validation('Invalid consumer sales query', parsed.error.flatten())), ctx.json, () => '');
    const query = { from: parsed.data.from, to: parsed.data.to };
    if (options.format === 'csv') {
      const result = await ctx.api.exportConsumerSales(query);
      if (result.ok && options.out !== undefined) await writeFile(options.out, result.value.content);
      emit(result, ctx.json, (file) => options.out === undefined ? file.content : `wrote ${file.filename} to ${options.out}`);
    } else {
      const result = await ctx.api.consumerSalesSummary(query);
      if (result.ok && options.out !== undefined) await writeFile(options.out, JSON.stringify(result.value, null, 2));
      emit(result, ctx.json, (summary) => options.out === undefined ? JSON.stringify(summary, null, 2) : `wrote summary to ${options.out}`);
    }
  }));

ordersCommand
  .command('reconciliation')
  .description('List paid orders that have no matching product grant')
  .option('--min-age-minutes <n>')
  .option('--limit <n>')
  .action(
    withInput(z.tuple([ordersReconciliationOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.listOrderReconciliation({
          ...(options.minAgeMinutes === undefined
            ? {}
            : { minAgeMinutes: options.minAgeMinutes }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        }),
        ctx.json,
        (data) =>
          data.rows.length === 0
            ? 'no paid orders without a grant'
            : data.rows
                .map(
                  (row) =>
                    `${row.createdAt}\t${row.memberEmail}\t${row.productTitle}\t${row.amountCents} ${row.currency}\t(${row.orderId.slice(0, 8)})`,
                )
                .join('\n'),
      );
    }),
  );

ordersCommand
  .command('rejected-payments')
  .description('List rejected payment events, including deliveries to an inactive payment source')
  .option('--limit <n>')
  .action(
    withInput(z.tuple([rejectedPaymentsOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.listPaymentEventRejections(options.limit === undefined ? {} : { limit: options.limit }),
        ctx.json,
        (data) =>
          data.rejections.length === 0
            ? 'no rejected payment events'
            : data.rejections
                .map(paymentEventRejectionLine)
                .join('\n'),
      );
    }),
  );

ordersCommand.command('summary').description('Dashboard sales summary (last 30 days)').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.salesSummary(), ctx.json, (data) => {
      const revenue =
        data.summary.revenueLast30Days.length === 0
          ? '0'
          : data.summary.revenueLast30Days
              .map((entry) => `${entry.amountCents} ${entry.currency}`)
              .join(', ');
      return `revenue 30d: ${revenue}\norders 30d: ${data.summary.ordersLast30Days}\nactive subscriptions: ${data.summary.activeSubscriptions}`;
    });
  }),
);

program
  .command('support')
  .description('Contact the active tenant creator')
  .command('send')
  .requiredOption('--subject <subject>')
  .requiredOption('--body <body>')
  .action(
    withInput(z.tuple([supportMessageOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.sendSupportMessage(options),
        ctx.json,
        () => 'support message queued',
      );
    }),
  );

const couponsCommand = program.command('coupons').description('Coupons and attributed sales');

couponsCommand
  .command('list')
  .option('--partner <label>')
  .action(
    withInput(z.tuple([z.object({ partner: z.string().trim().min(1).optional() })]), async (ctx, [options]) => {
      emit(
        await ctx.api.listCouponStats(
          options.partner === undefined ? {} : { partnerLabel: options.partner },
        ),
        ctx.json,
        (data) =>
          data.items.length === 0
            ? 'no coupons'
            : data.items.map((item) =>
                `${item.coupon.code}\t${item.coupon.status}\t${item.redemptions} redemption(s)\t${item.coupon.partnerLabel ?? 'no partner'}\t(${item.coupon.id})${item.coupon.kind === 'amount' ? `\t${item.coupon.scope.mode ?? 'whole_order'}` : ''}`,
              ).join('\n'),
      );
    }),
  );

couponsCommand
  .command('create')
  .requiredOption('--code <code>')
  .requiredOption('--kind <kind>', 'percent or amount')
  .requiredOption('--value <integer>')
  .option('--currency <code>', 'Required for fixed amounts')
  .option('--mode <mode>', 'whole_order (default) or per_unit; fixed amounts only')
  .option('--products <ids...>')
  .option('--applies-to <kind>', 'one_time, recurring or both')
  .option('--recurring-duration <duration>', 'first_invoice or forever')
  .option('--starts-at <iso>')
  .option('--ends-at <iso>')
  .option('--max-redemptions <n>')
  .option('--max-per-member <n>')
  .option('--partner <label>')
  .action(
    withInput(z.tuple([couponCreateOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.createCoupon({
          code: options.code,
          kind: options.kind,
          value: options.value,
          ...(options.currency === undefined ? {} : { currency: options.currency }),
          scope: options.products === undefined
            ? { kind: 'all', ...(options.mode === undefined ? {} : { mode: options.mode }) }
            : { kind: 'products', productIds: options.products, ...(options.mode === undefined ? {} : { mode: options.mode }) },
          appliesTo: options.appliesTo ?? (options.mode === 'per_unit' ? 'one_time' : 'both'),
          recurringDuration: options.recurringDuration ?? 'first_invoice',
          startsAt: options.startsAt ?? null,
          endsAt: options.endsAt ?? null,
          maxRedemptions: options.maxRedemptions ?? null,
          maxRedemptionsPerMember: options.maxPerMember ?? null,
          partnerLabel: options.partner ?? null,
        }),
        ctx.json,
        (data) => `created coupon ${data.coupon.code} (${data.coupon.id})`,
      );
    }),
  );

couponsCommand
  .command('archive <id>')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      emit(
        await ctx.api.archiveCoupon({ id }),
        ctx.json,
        (data) => `archived coupon ${data.coupon.code} (${data.coupon.id})`,
      );
    }),
  );

couponsCommand
  .command('export')
  .requiredOption('--format <format>', 'csv or json')
  .option('--partner <label>')
  .option('--out <file>')
  .action(
    withInput(z.tuple([couponExportOptionsSchema]), async (ctx, [options]) => {
      const result = await ctx.api.exportCouponStats({
        format: options.format,
        ...(options.partner === undefined ? {} : { partnerLabel: options.partner }),
      });
      if (result.ok && options.out !== undefined) await writeFile(options.out, result.value.content);
      emit(
        result,
        ctx.json,
        (file) => options.out === undefined ? file.content : `wrote ${file.filename} to ${options.out}`,
      );
    }),
  );

const subscriptions = program.command('subscriptions').description('Adopt, inspect and cancel individual Stripe subscriptions');
registerSubscriptionCancellationCommands(subscriptions, cliCtx);

subscriptions.command('adopt')
  .requiredOption('--subscription <id>')
  .requiredOption('--member <id-or-email>')
  .requiredOption('--product <id>')
  .option('--price <id>')
  .option('--allow-email-mismatch', 'Explicitly allow a different Stripe customer email')
  .option('--api-key <secret>', 'Use a subscriptions:adopt API key instead of the signed-in session')
  .action(withInput(z.tuple([subscriptionAdoptOptionsSchema]), async (ctx, [options]) => {
    if (!ctx.tenant) { emit(err(validation('Select a tenant with --tenant')), ctx.json, () => ''); return; }
    const tenant = ctx.tenant;
    const secret = options.apiKey;
    const result = secret === undefined
      ? await ctx.api.adoptStripeSubscription(options.input)
      : await createApiClient({ baseUrl: ctx.apiUrl, headers: () => ({ [TENANT_HEADER]: tenant, [API_KEY_HEADER]: secret }) }).m2mAdoptStripeSubscription(options.input);
    emit(result, ctx.json, (data) => `${data.subscriptionCreated ? 'adopted' : 'reused'}: ${data.subscription.providerSubscriptionId} for member ${data.subscription.memberId}; price ${data.priceCreated ? 'created' : 'reused'}: ${data.price.id}`);
  }));

subscriptions.command('list-stripe')
  .option('--status <status>', 'Filter by Stripe status (defaults to all)')
  .option('--unadopted', 'Show only subscriptions without a local record')
  .option('--starting-after <id>', 'Continue from the nextCursor returned by the previous page')
  .option('--api-key <secret>', 'Use a subscriptions:read API key instead of the signed-in session')
  .action(withInput(z.tuple([subscriptionListOptionsSchema]), async (ctx, [options]) => {
    if (!ctx.tenant) { emit(err(validation('Select a tenant with --tenant')), ctx.json, () => ''); return; }
    const tenant = ctx.tenant;
    const { apiKey: secret, ...input } = options;
    const result = secret === undefined
      ? await ctx.api.listStripeSubscriptions(input)
      : await createApiClient({ baseUrl: ctx.apiUrl, headers: () => ({ [TENANT_HEADER]: tenant, [API_KEY_HEADER]: secret }) }).m2mListStripeSubscriptions(input);
    emit(result, ctx.json, (data) => [
      ...data.subscriptions.map((item) => `${item.id} ${item.status} ${item.adopted ? 'adopted' : 'unadopted'} ${item.providerPriceId ?? ''}`),
      ...(data.nextCursor === null ? [] : [`next cursor: ${data.nextCursor}`]),
    ].join('\n'));
  }));

const subscriptionCommand = program
  .command('subscription')
  .description('Dev-only subscription lifecycle simulation');

const formatSubscription = (subscription: {
  id: string;
  status: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
}): string =>
  `subscription ${subscription.id.slice(0, 8)}: ${subscription.status}, period ends ${subscription.currentPeriodEnd}${subscription.cancelAtPeriodEnd ? ', cancels at period end' : ''}`;

subscriptionCommand
  .command('simulate-cycle <subscriptionId>')
  .description('Simulate the next paid invoice cycle (dev endpoint)')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [subscriptionId]) => {
      emit(await ctx.api.simulateSubscriptionCycle({ subscriptionId }), ctx.json, (data) =>
        formatSubscription(data.subscription),
      );
    }),
  );

subscriptionCommand
  .command('simulate-failure <subscriptionId>')
  .description('Simulate a failed invoice payment (dev endpoint)')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [subscriptionId]) => {
      emit(await ctx.api.simulateSubscriptionFailure({ subscriptionId }), ctx.json, (data) =>
        formatSubscription(data.subscription),
      );
    }),
  );

const course = program.command('course').description('Courses in the active tenant (staff only)');

course.command('list').description('List courses').option('--archived', 'list archived courses').action(
  withInput(z.tuple([z.object({ archived: z.boolean().optional() })]), async (ctx, [options]) => {
    emit(await ctx.api.listCourses(undefined, { archived: options.archived === true }), ctx.json, (data) =>
      data.courses.length === 0
        ? 'no courses'
        : data.courses.map((item) => `- ${item.name}  (${item.id.slice(0, 8)})`).join('\n'),
    );
  }),
);

course.command('archive <id>').description('Archive a course').action(
  withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [courseId]) => {
    emit(await ctx.api.archiveCourse({ courseId }), ctx.json, (data) => `archived course: ${data.course.name}`);
  }),
);

course.command('restore <id>').description('Restore an archived course').action(
  withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [courseId]) => {
    emit(await ctx.api.restoreCourse({ courseId }), ctx.json, (data) => `restored course: ${data.course.name}`);
  }),
);

course.command('show <id>').description('Show a course, including its sales page URL').action(
  withInput(z.tuple([z.string().min(1), z.object({})]), async (ctx, [id]) => {
    const result = await ctx.api.listCourses();
    if (!result.ok) { emit(result, ctx.json, () => ''); return; }
    const found = result.value.courses.find((entry) => entry.id === id);
    emit(found === undefined ? err(notFound('Course not found')) : ok({ course: found }), ctx.json,
      (data) => `${data.course.name} (${data.course.id})\n${data.course.description}\nSales URL: ${data.course.salesUrl ?? '—'}`);
  }),
);

course
  .command('create')
  .description('Create a course')
  .requiredOption('--name <name>')
  .option('--description <description>')
  .option('--image-url <url>')
  .option('--legacy-id <id>')
  .action(
    withInput(z.tuple([courseCreateOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.createCourse({
          name: options.name,
          ...(options.description === undefined ? {} : { description: options.description }),
          ...(options.imageUrl === undefined ? {} : { imageUrl: options.imageUrl }),
          ...(options.legacyId === undefined ? {} : { legacyId: options.legacyId }),
        }),
        ctx.json,
        (data) => `created course: ${data.course.name} (${data.course.id.slice(0, 8)})`,
      );
    }),
  );

course
  .command('update <id>')
  .description('Update a course')
  .option('--name <name>')
  .option('--description <description>')
  .option('--image-url <url>')
  .option('--sales-url <url>', 'HTTPS sales page URL; an empty value clears it')
  .option('--publicly-visible <value>', "'true' or 'false' — anonymous visitors see the course and its program")
  .option('--module-order <ids>', 'comma-separated module ids in display order')
  .action(
    withInput(z.tuple([z.string().min(1), courseUpdateOptionsSchema]), async (ctx, [id, options]) => {
      emit(
        await ctx.api.updateCourse({
          id,
          ...(options.name === undefined ? {} : { name: options.name }),
          ...(options.description === undefined ? {} : { description: options.description }),
          ...(options.imageUrl === undefined ? {} : { imageUrl: options.imageUrl }),
          ...(options.salesUrl === undefined ? {} : { salesUrl: options.salesUrl }),
          ...(options.publiclyVisible === undefined ? {} : { publiclyVisible: options.publiclyVisible }),
          ...(options.moduleOrder === undefined ? {} : { moduleOrder: options.moduleOrder }),
        }),
        ctx.json,
        (data) => `updated course: ${data.course.name} (${data.course.id.slice(0, 8)})`,
      );
    }),
  );

course
  .command('history <courseId>')
  .description('List course and module snapshot versions (staff only)')
  .option('--limit <n>', 'max versions to return (newest first)')
  .action(
    withInput(z.tuple([z.string().min(1), historyOptionsSchema]), async (ctx, [courseId, options]) => {
      emit(
        await ctx.api.listContentHistory({
          courseId,
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        }),
        ctx.json,
        (data) =>
          data.versions.length === 0
            ? 'no versions'
            : data.versions
                .map(
                  (v) =>
                    `- #${v.ordinal}  ${v.createdAt}  ${v.createdByDisplayName ?? 'unknown'}  ${v.subjectKind}:${v.subjectName}  (${v.id.slice(0, 8)}, schema v${v.schemaVersion})`,
                )
                .join('\n'),
      );
    }),
  );

course
  .command('version <versionId>')
  .description('Show a single snapshot upcast to the current schema (staff only)')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [versionId]) => {
      emit(
        await ctx.api.getContentVersion(versionId),
        ctx.json,
        ({ version, changedFields }) =>
          [
            `${version.entityKind} ${version.entityId.slice(0, 8)}  #${version.ordinal}  stored v${version.schemaVersion} -> current v${version.currentSchemaVersion}`,
            `changed vs current: ${changedFields.length === 0 ? 'nothing' : changedFields.join(', ')}`,
            JSON.stringify(version.payload, null, 2),
          ].join('\n'),
      );
    }),
  );

course
  .command('restore-version <versionId>')
  .description('Re-apply a stored snapshot as a new save (staff only)')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [versionId]) => {
      emit(
        await ctx.api.restoreContentVersion({ versionId }),
        ctx.json,
        ({ restored }) =>
          `restored ${restored.entityKind} ${restored.entityId.slice(0, 8)} from version #${restored.restoredFromOrdinal}`,
      );
    }),
  );

course.command('lesson-history <lessonId>').description('List stored lesson versions').action(
  withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [lessonId]) => {
    emit(await ctx.api.staffLessonHistory(lessonId), ctx.json, ({ versions }) =>
      versions.map((version) => `#${version.ordinal}  ${version.id}  ${version.createdAt}`).join('\n') || 'no versions');
  }),
);

course.command('mark-edition <lessonId> <number>').description('Mark current content or a stored version as a reader edition')
  .option('--version-id <id>', 'Stored version; omit to capture current content')
  .option('--note <text>', 'Optional edition note, up to 200 characters')
  .action(withInput(z.tuple([z.string().min(1), z.string().min(1), z.object({ versionId: z.string().optional(), note: z.string().max(200).optional() })]), async (ctx, [lessonId, number, options]) => {
    emit(await ctx.api.markLessonEdition({ lessonId, ...(options.versionId === undefined ? {} : { versionId: options.versionId }), edition: { number, ...(options.note === undefined ? {} : { note: options.note }) } }), ctx.json, ({ edition }) => `marked edition ${edition.number}`);
  }));

course.command('unmark-edition <lessonId> <number>').description('Hide an edition without deleting its stored version').action(
  withInput(z.tuple([z.string().min(1), z.string().min(1), noOptionsSchema]), async (ctx, [lessonId, number]) => {
    emit(await ctx.api.unmarkLessonEdition({ lessonId, number }), ctx.json, () => 'edition hidden');
  }),
);

const moduleCommand = program.command('module').description('Course modules (staff only)');

moduleCommand.command('list').description('List modules').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.listModules(), ctx.json, (data) =>
      data.modules.length === 0
        ? 'no modules'
        : data.modules.map((item) => `- ${item.name}  (${item.id.slice(0, 8)})`).join('\n'),
    );
  }),
);

moduleCommand
  .command('create')
  .description('Create a module (chapters via --data inline JSON or --json-file)')
  .option('--data <json>', 'inline JSON module payload')
  .option('--json-file <path>', 'path to a JSON file with the module payload')
  .action(
    withInput(z.tuple([jsonSourceOptionsSchema]), async (ctx, [options]) => {
      const payload = await readJsonPayload(options.data, options.jsonFile);
      if (!payload.ok) {
        emit(payload, ctx.json, () => '');
        return;
      }
      const input = parsedInput(newCourseModuleSchema, payload.value, 'Invalid module payload');
      if (!input.ok) {
        emit(input, ctx.json, () => '');
        return;
      }
      emit(await ctx.api.createModule(input.value), ctx.json, (data) =>
        `created module: ${data.module.name} (${data.module.id.slice(0, 8)})`,
      );
    }),
  );

moduleCommand
  .command('update')
  .description('Update a module (chapters via --data inline JSON or --json-file)')
  .option('--data <json>', 'inline JSON module payload (must include id)')
  .option('--json-file <path>', 'path to a JSON file with the module payload')
  .action(
    withInput(z.tuple([jsonSourceOptionsSchema]), async (ctx, [options]) => {
      const payload = await readJsonPayload(options.data, options.jsonFile);
      if (!payload.ok) {
        emit(payload, ctx.json, () => '');
        return;
      }
      const input = parsedInput(updateCourseModuleInputSchema, payload.value, 'Invalid module update payload');
      if (!input.ok) {
        emit(input, ctx.json, () => '');
        return;
      }
      emit(await ctx.api.updateModule(input.value), ctx.json, (data) =>
        `updated module: ${data.module.name} (${data.module.id.slice(0, 8)})`,
      );
    }),
  );

moduleCommand
  .command('attach')
  .description('Attach a module to a course')
  .requiredOption('--course <courseId>')
  .requiredOption('--module <moduleId>')
  .action(
    withInput(z.tuple([moduleAttachOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.attachModuleToCourse({ courseId: options.course, moduleId: options.module }),
        ctx.json,
        (data) => `attached module ${data.module.id.slice(0, 8)} to course ${options.course.slice(0, 8)}`,
      );
    }),
  );

moduleCommand
  .command('detach')
  .description('Detach a module from a course (keeps the module in the pool)')
  .requiredOption('--course <courseId>')
  .requiredOption('--module <moduleId>')
  .action(
    withInput(z.tuple([moduleDetachOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.detachModuleFromCourse({ courseId: options.course, moduleId: options.module }),
        ctx.json,
        (data) => `detached module ${data.module.id.slice(0, 8)} from course ${options.course.slice(0, 8)}`,
      );
    }),
  );

const lesson = program.command('lesson').description('Course lessons (staff only)');

lesson.command('list').description('List lessons').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.listLessons(), ctx.json, (data) =>
      data.lessons.length === 0
        ? 'no lessons'
        : data.lessons.map((item) => `- ${item.name}  (${item.id.slice(0, 8)})`).join('\n'),
    );
  }),
);

lesson
  .command('create')
  .description('Create a lesson (contents via --data inline JSON or --json-file)')
  .option('--data <json>', 'inline JSON lesson payload')
  .option('--json-file <path>', 'path to a JSON file with the lesson payload')
  .action(
    withInput(z.tuple([jsonSourceOptionsSchema]), async (ctx, [options]) => {
      const payload = await readJsonPayload(options.data, options.jsonFile);
      if (!payload.ok) {
        emit(payload, ctx.json, () => '');
        return;
      }
      const input = parsedInput(newCourseLessonSchema, payload.value, 'Invalid lesson payload');
      if (!input.ok) {
        emit(input, ctx.json, () => '');
        return;
      }
      emit(await ctx.api.createLesson(input.value), ctx.json, (data) =>
        `created lesson: ${data.lesson.name} (${data.lesson.id.slice(0, 8)})`,
      );
    }),
  );

lesson
  .command('update')
  .description('Update a lesson (contents via --data inline JSON or --json-file)')
  .option('--data <json>', 'inline JSON lesson payload (must include id)')
  .option('--json-file <path>', 'path to a JSON file with the lesson payload')
  .option('--preview', 'make the lesson a preview (overrides the payload)')
  .option('--no-preview', 'disable lesson preview (overrides the payload)')
  .action(
    withInput(z.tuple([jsonSourceOptionsSchema.extend({ preview: z.boolean().optional() })]), async (ctx, [options]) => {
      const payload = await readJsonPayload(options.data, options.jsonFile);
      if (!payload.ok) {
        emit(payload, ctx.json, () => '');
        return;
      }
      const input = parsedInput(updateCourseLessonInputSchema, payload.value, 'Invalid lesson update payload');
      if (!input.ok) {
        emit(input, ctx.json, () => '');
        return;
      }
      emit(await ctx.api.updateLesson({
        ...input.value,
        ...(options.preview === undefined ? {} : { isPreview: options.preview }),
      }), ctx.json, (data) =>
        `updated lesson: ${data.lesson.name} (${data.lesson.id.slice(0, 8)})`,
      );
    }),
  );

lesson.command('preview').description('Manage course lesson previews')
  .command('set')
  .description('Replace the preview selection for a course (shared lessons change everywhere)')
  .requiredOption('--course <courseId>')
  .option('--lessons <ids>', 'comma-separated lesson IDs to enable; disable all other course lessons')
  .option('--first-per-module', 'enable the first lesson across chapters of each nonempty module')
  .option('--all', 'enable every course lesson')
  .option('--none', 'disable every course lesson')
  .option('--dry-run', 'print the plan without updating lessons')
  .action(withInput(z.tuple([lessonPreviewOptionsSchema]), async (ctx, [options]) => {
    const courses = await ctx.api.listCourses();
    if (!courses.ok) return emit(courses, ctx.json, () => '');
    const selectedCourse = courses.value.courses.find((item) => item.id === options.course);
    if (selectedCourse === undefined) return emit(err(notFound('Course not found')), ctx.json, () => '');
    const modules = await ctx.api.listModules();
    if (!modules.ok) return emit(modules, ctx.json, () => '');
    const lessons = await ctx.api.listLessons();
    if (!lessons.ok) return emit(lessons, ctx.json, () => '');
    const plan = planLessonPreviews(selectedCourse, modules.value.modules, lessons.value.lessons, options);
    if (!plan.ok) return emit(plan, ctx.json, () => '');
    const changes = new Map(plan.value.filter((row) => row.currentIsPreview !== row.isPreview)
      .map((row) => [row.lessonId, row.isPreview]));
    if (!ctx.json) console.log(formatLessonPreviews(plan.value));
    const updatedLessonIds: string[] = [];
    if (!options.dryRun) {
      for (const [id, isPreview] of changes) {
        const result = await ctx.api.updateLesson({ id, isPreview });
        if (!result.ok) {
          emit(err({ ...result.error,
            message: `${result.error.message} (lesson ${id}; ${updatedLessonIds.length} updates applied)`,
            details: { cause: result.error.details, failedLessonId: id, updatedLessonIds },
          }), ctx.json, () => '');
          return;
        }
        updatedLessonIds.push(id);
      }
    }
    emit(ok({ courseId: options.course, dryRun: options.dryRun, lessons: plan.value,
      changedLessonCount: changes.size, updatedLessonIds }), ctx.json,
    () => options.dryRun ? `dry run: ${changes.size} lesson(s) would change` : `updated ${updatedLessonIds.length} lesson(s)`);
  }));

const describeLessonReferences = (references: LessonReferences): string => {
  const lines = [`lesson ${references.lessonName} (${references.lessonId.slice(0, 8)})`];
  lines.push(
    references.chapters.length === 0
      ? 'chapters: none'
      : `chapters: ${references.chapters.map((chapter) => `${chapter.moduleName} / ${chapter.chapterName}`).join(', ')}`,
  );
  lines.push(
    references.products.length === 0
      ? 'products: none'
      : `products: ${references.products.map((product) => product.productTitle).join(', ')}`,
  );
  lines.push(`progress records: ${references.progressCount}`);
  return lines.join('\n');
};

lesson
  .command('references <id>')
  .description('Show what references a lesson (chapters, products, progress)')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      emit(await ctx.api.lessonReferences(id), ctx.json, (data) => describeLessonReferences(data.references));
    }),
  );

lesson
  .command('delete <id>')
  .description('Delete a lesson and clean up its references (chapters, product access items)')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      emit(
        await ctx.api.deleteLesson(id),
        ctx.json,
        (data) =>
          `deleted lesson ${data.references.lessonName} (${data.references.lessonId.slice(0, 8)})\n${describeLessonReferences(data.references)}`,
      );
    }),
  );

const student = program.command('student').description('Your student view of the active tenant');

student.command('courses').description('Courses you can access').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.studentCourses(), ctx.json, (data) =>
      data.courses.length === 0
        ? 'no accessible courses'
        : data.courses.map((item) => `- ${item.name}  (${item.id.slice(0, 8)})`).join('\n'),
    );
  }),
);

student
  .command('structure <courseId>')
  .description('Course structure with 3-state access and completion')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [courseId]) => {
      emit(await ctx.api.studentCourseStructure(courseId), ctx.json, (data) => {
        const lines = [`${data.structure.name} [${accessGlyph(data.structure.accessStatus)}]`];
        for (const structModule of data.structure.modules) {
          lines.push(`  ${structModule.name} [${accessGlyph(structModule.accessStatus)}]`);
          for (const chapter of structModule.chapters) {
            for (const structLesson of chapter.lessons) {
              lines.push(`    - ${structLesson.name} [${accessGlyph(structLesson.accessStatus)}]`);
            }
          }
        }
        return lines.join('\n');
      });
    }),
  );

student
  .command('lesson <lessonId>')
  .description('Fetch a lesson with its contents (forbidden when locked)')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [lessonId]) => {
      emit(await ctx.api.studentLesson(lessonId), ctx.json, (data) =>
        `${data.lesson.name} (${data.lesson.contents.length} block(s))`,
      );
    }),
  );

student.command('editions <lessonId>').description('List marked lesson editions').action(
  withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [lessonId]) => {
    emit(await ctx.api.studentLessonEditions(lessonId), ctx.json, ({ editions }) =>
      editions.map((edition) => `${edition.number}${edition.matchesLive ? ' (current)' : ''}  ${edition.markedAt}  ${edition.note ?? ''}`).join('\n') || 'no editions');
  }),
);

student.command('edition <lessonId> <number>').description('Read a marked lesson edition').action(
  withInput(z.tuple([z.string().min(1), z.string().min(1), noOptionsSchema]), async (ctx, [lessonId, number]) => {
    emit(await ctx.api.studentLessonEdition(lessonId, number), ctx.json, ({ lesson }) => `${lesson.name} (${lesson.contents.length} block(s))`);
  }),
);

student
  .command('complete <lessonId>')
  .description('Mark a lesson completed')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [lessonId]) => {
      emit(await ctx.api.completeLesson({ lessonId }), ctx.json, (data) =>
        `completed ${data.progress.completedLessonIds.length} lesson(s) in course ${data.progress.courseId.slice(0, 8)}`,
      );
    }),
  );

student
  .command('uncomplete <lessonId>')
  .description('Un-mark a completed lesson (no-op when not completed)')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [lessonId]) => {
      emit(await ctx.api.uncompleteLesson({ lessonId }), ctx.json, (data) =>
        `completed ${data.progress.completedLessonIds.length} lesson(s) in course ${data.progress.courseId.slice(0, 8)}`,
      );
    }),
  );

student
  .command('next <lessonId>')
  .description('Next lesson after the given lesson')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [lessonId]) => {
      emit(await ctx.api.nextLesson(lessonId), ctx.json, (data) =>
        data.next ? `next: ${data.next.name} (${data.next.id.slice(0, 8)})` : 'no next lesson',
      );
    }),
  );

student
  .command('progress <courseId>')
  .description('Your progress in a course')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [courseId]) => {
      emit(await ctx.api.studentProgress(courseId), ctx.json, (data) =>
        `${data.progress.completedLessonIds.length} completed; last lesson ${data.progress.lastViewedLessonId ?? 'none'}; ${data.progress.resume?.isReview === true ? 'review' : 'resume'} ${data.progress.resume?.target?.name ?? 'none'}`,
      );
    }),
  );

student
  .command('last-viewed')
  .description('Record the last-viewed position in a course')
  .requiredOption('--course <courseId>')
  .option('--lesson <lessonId>')
  .option('--module <moduleId>')
  .option('--chapter <chapterId>')
  .action(
    withInput(z.tuple([lastViewedOptionsSchema]), async (ctx, [options]) => {
      const input = parsedInput(
        updateLastViewedInputSchema,
        {
          courseId: options.course,
          ...(options.lesson === undefined ? {} : { lessonId: options.lesson }),
          ...(options.module === undefined ? {} : { moduleId: options.module }),
          ...(options.chapter === undefined ? {} : { chapterId: options.chapter }),
        },
        'Invalid last-viewed payload',
      );
      if (!input.ok) {
        emit(input, ctx.json, () => '');
        return;
      }
      emit(await ctx.api.updateLastViewed(input.value), ctx.json, (data) =>
        `last viewed lesson ${data.progress.lastViewedLessonId ?? 'none'} in course ${data.progress.courseId.slice(0, 8)}`,
      );
    }),
  );

const discussion = program.command('discussion').description('Lesson discussions');

const post = program.command('post').description('Community posts');

post
  .command('purge')
  .description('Permanently delete a deleted post and its replies (staff only)')
  .requiredOption('--id <postId>')
  .action(withInput(z.tuple([z.object({ id: z.string().min(1) })]), async (ctx, [input]) => {
    emit(await ctx.api.purgePost(input), ctx.json, (data) => `purged post ${data.id}`);
  }));

post
  .command('report')
  .description('Report a post')
  .requiredOption('--post <postId>')
  .requiredOption('--reason <reason>')
  .option('--note <text>')
  .action(
    withInput(z.tuple([postReportOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.reportPost({
          postId: options.post,
          reason: options.reason,
          ...(options.note === undefined ? {} : { note: options.note }),
        }),
        ctx.json,
        (data) => `reported post ${data.report.postId.slice(0, 8)} (${data.report.id.slice(0, 8)})`,
      );
    }),
  );

const report = program.command('report').description('Post reports (staff only)');

report
  .command('list')
  .description('List reports')
  .option('--status <status>', 'open, dismissed, or resolved')
  .action(
    withInput(z.tuple([reportListOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.listReports(options.status === undefined ? {} : { status: options.status }),
        ctx.json,
        (data) => data.items.length === 0
          ? 'no reports'
          : data.items.map(({ report: item, post: reportedPost }) =>
              `- ${item.reason}\t${reportedPost.body.slice(0, 80)}\t(${item.id})`
            ).join('\n'),
      );
    }),
  );

report
  .command('resolve')
  .description('Resolve a report')
  .requiredOption('--report <id>')
  .requiredOption('--action <action>', 'dismiss or delete-post')
  .action(
    withInput(z.tuple([reportResolveOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.resolveReport({ reportId: options.report, action: options.action }),
        ctx.json,
        (data) => `resolved report ${data.report.id.slice(0, 8)} as ${data.report.status}`,
      );
    }),
  );

discussion
  .command('post')
  .description('Create a top-level discussion post under a lesson')
  .requiredOption('--lesson <lessonId>')
  .requiredOption('--body <text>')
  .action(
    withInput(z.tuple([discussionPostOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.createPost({ contextKind: 'lesson', contextId: options.lesson, body: options.body }),
        ctx.json,
        (data) => `posted ${data.post.id.slice(0, 8)} in lesson ${data.post.contextId.slice(0, 8)}`,
      );
    }),
  );

discussion
  .command('reply')
  .description('Reply to a discussion post')
  .requiredOption('--lesson <lessonId>')
  .requiredOption('--parent <postId>')
  .requiredOption('--body <text>')
  .action(
    withInput(z.tuple([discussionReplyOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.createPost({
          contextKind: 'lesson',
          contextId: options.lesson,
          parentPostId: options.parent,
          body: options.body,
        }),
        ctx.json,
        (data) => `replied ${data.post.id.slice(0, 8)} to thread ${data.post.rootPostId.slice(0, 8)}`,
      );
    }),
  );

discussion
  .command('list')
  .description('List a lesson discussion')
  .requiredOption('--lesson <lessonId>')
  .option('--limit <n>')
  .action(
    withInput(z.tuple([discussionListOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.discussion({
          contextKind: 'lesson',
          contextId: options.lesson,
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        }),
        ctx.json,
        (data) =>
          data.discussion.threads.length === 0
            ? 'no posts'
            : data.discussion.threads
                .map((post) => `- ${post.authorDisplay}: ${post.body} (${post.id.slice(0, 8)}, ${post.replyCount} replies)`)
                .join('\n'),
      );
    }),
  );

discussion
  .command('search')
  .description('Search accessible discussion posts')
  .requiredOption('--query <text>')
  .option('--lesson <lessonId>')
  .option('--limit <n>')
  .action(
    withInput(z.tuple([discussionSearchOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.searchPosts({
          query: options.query,
          ...(options.lesson === undefined ? {} : { lessonIds: [options.lesson] }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        }),
        ctx.json,
        (data) =>
          data.hits.length === 0
            ? 'no matches'
            : data.hits
                .map((hit) => `- ${hit.post.contextKind} ${hit.lessonId.slice(0, 8)} ${hit.post.id.slice(0, 8)}: ${hit.snippet}`)
                .join('\n'),
      );
    }),
  );

discussion
  .command('react')
  .description('React to a post with an emoji (👍 ❤️ 🎉 💡 😂); idempotent')
  .requiredOption('--post <postId>')
  .requiredOption('--emoji <emoji>')
  .action(
    withInput(z.tuple([reactionOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.reactToPost({ postId: options.post, emoji: options.emoji }),
        ctx.json,
        (data) =>
          `reactions on ${data.postId.slice(0, 8)}: ${
            data.reactions.map((reaction) => `${reaction.emoji} ${reaction.count}`).join(' ') || 'none'
          }`,
      );
    }),
  );

discussion
  .command('unreact')
  .description('Remove your emoji reaction from a post; idempotent')
  .requiredOption('--post <postId>')
  .requiredOption('--emoji <emoji>')
  .action(
    withInput(z.tuple([reactionOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.unreactToPost({ postId: options.post, emoji: options.emoji }),
        ctx.json,
        (data) =>
          `reactions on ${data.postId.slice(0, 8)}: ${
            data.reactions.map((reaction) => `${reaction.emoji} ${reaction.count}`).join(' ') || 'none'
          }`,
      );
    }),
  );

const space = program.command('space').description('Community spaces');

space
  .command('list')
  .description('List spaces you can see')
  .action(
    withCtx(async (ctx) => {
      emit(await ctx.api.listSpaces(), ctx.json, (data) =>
        data.spaces.length === 0
          ? 'no spaces'
          : data.spaces
              .map(
                (item) =>
                  `- ${item.name} [${item.slug}] ${item.visibility}${item.isFollowing ? ' (following)' : ''} (${item.id.slice(0, 8)})`,
              )
              .join('\n'),
      );
    }),
  );

space
  .command('create')
  .description('Create a space (staff)')
  .requiredOption('--slug <slug>')
  .requiredOption('--name <name>')
  .requiredOption('--visibility <visibility>', "'members' or 'product'")
  .option('--description <text>')
  .option('--products <ids>', 'comma-separated product ids for product-gated spaces')
  .action(
    withInput(z.tuple([spaceCreateOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.createSpace({
          slug: options.slug,
          name: options.name,
          visibility: options.visibility,
          ...(options.description === undefined ? {} : { description: options.description }),
          ...(options.products === undefined ? {} : { productIds: options.products }),
        }),
        ctx.json,
        (data) => `created space ${data.space.name} (${data.space.id.slice(0, 8)})`,
      );
    }),
  );

space
  .command('update')
  .description('Update a space (staff)')
  .requiredOption('--id <spaceId>')
  .option('--name <name>')
  .option('--description <text>')
  .option('--visibility <visibility>', "'members' or 'product'")
  .option('--products <ids>', 'comma-separated product ids')
  .option('--position <n>')
  .action(
    withInput(z.tuple([spaceUpdateOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.updateSpace({
          id: options.id,
          ...(options.name === undefined ? {} : { name: options.name }),
          ...(options.description === undefined ? {} : { description: options.description }),
          ...(options.visibility === undefined ? {} : { visibility: options.visibility }),
          ...(options.products === undefined ? {} : { productIds: options.products }),
          ...(options.position === undefined ? {} : { position: options.position }),
        }),
        ctx.json,
        (data) => `updated space ${data.space.name} (${data.space.id.slice(0, 8)})`,
      );
    }),
  );

space
  .command('delete')
  .description('Delete a space (staff)')
  .requiredOption('--space <spaceId>')
  .action(
    withInput(z.tuple([spaceIdOptionsSchema]), async (ctx, [options]) => {
      emit(await ctx.api.deleteSpace({ id: options.space }), ctx.json, (data) =>
        `deleted space ${data.spaceId.slice(0, 8)}`,
      );
    }),
  );

space
  .command('archive')
  .description('Archive a space — hidden from members, content kept (staff)')
  .requiredOption('--space <spaceId>')
  .action(
    withInput(z.tuple([spaceIdOptionsSchema]), async (ctx, [options]) => {
      emit(await ctx.api.archiveSpace({ id: options.space, archived: true }), ctx.json, (data) =>
        `archived space ${data.space.name} (${data.space.id.slice(0, 8)})`,
      );
    }),
  );

space
  .command('restore')
  .description('Restore an archived space (staff)')
  .requiredOption('--space <spaceId>')
  .action(
    withInput(z.tuple([spaceIdOptionsSchema]), async (ctx, [options]) => {
      emit(await ctx.api.archiveSpace({ id: options.space, archived: false }), ctx.json, (data) =>
        `restored space ${data.space.name} (${data.space.id.slice(0, 8)})`,
      );
    }),
  );

space
  .command('stats')
  .description('List spaces with post and follower counts (staff)')
  .action(
    withCtx(async (ctx) => {
      emit(await ctx.api.listStaffSpaces(), ctx.json, (data) =>
        data.spaces.length === 0
          ? 'no spaces'
          : data.spaces
              .map(
                (item) =>
                  `${item.id.slice(0, 8)} ${item.name}${item.archivedAt === null ? '' : ' (archived)'} — ${item.stats.posts} posts, ${item.stats.followers} followers`,
              )
              .join('\n'),
      );
    }),
  );

space
  .command('feed')
  .description('Show a space feed (newest first)')
  .requiredOption('--space <spaceId>')
  .option('--limit <n>')
  .option('--cursor <cursor>')
  .action(
    withInput(z.tuple([spaceFeedOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.spaceFeed({
          spaceId: options.space,
          ...(options.limit === undefined ? {} : { limit: options.limit }),
          ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
        }),
        ctx.json,
        (data) =>
          data.feed.items.length === 0
            ? 'no posts'
            : data.feed.items
                .map((item) => {
                  const reactions = item.reactions
                    .map((reaction) => `${reaction.emoji} ${reaction.count}`)
                    .join(' ');
                  return `- ${item.authorDisplay}: ${item.body} (${item.id.slice(0, 8)}, ${item.replyCount} replies${reactions.length > 0 ? `, ${reactions}` : ''})`;
                })
                .join('\n'),
      );
    }),
  );

space
  .command('thread')
  .description('Show one space thread with its replies')
  .requiredOption('--space <spaceId>')
  .requiredOption('--post <rootPostId>')
  .action(
    withInput(z.tuple([spaceThreadOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.discussionThread({ contextKind: 'space', contextId: options.space, postId: options.post }),
        ctx.json,
        (data) =>
          data.discussion.threads
            .map((post) => `- ${post.authorDisplay}: ${post.body} (${post.id.slice(0, 8)}, ${post.replyCount} replies)`)
            .join('\n'),
      );
    }),
  );

space
  .command('post')
  .description('Post to a space feed')
  .requiredOption('--space <spaceId>')
  .requiredOption('--body <text>')
  .action(
    withInput(z.tuple([spacePostOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.createPost({ contextKind: 'space', contextId: options.space, body: options.body }),
        ctx.json,
        (data) => `posted ${data.post.id.slice(0, 8)} in space ${data.post.contextId.slice(0, 8)}`,
      );
    }),
  );

space
  .command('reply')
  .description('Reply to a post in a space feed')
  .requiredOption('--space <spaceId>')
  .requiredOption('--parent <postId>')
  .requiredOption('--body <text>')
  .action(
    withInput(z.tuple([spaceReplyOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.createPost({
          contextKind: 'space',
          contextId: options.space,
          parentPostId: options.parent,
          body: options.body,
        }),
        ctx.json,
        (data) => `replied ${data.post.id.slice(0, 8)} to thread ${data.post.rootPostId.slice(0, 8)}`,
      );
    }),
  );

space
  .command('follow')
  .description('Follow a space to get notified about new posts')
  .requiredOption('--space <spaceId>')
  .action(
    withInput(z.tuple([spaceIdOptionsSchema]), async (ctx, [options]) => {
      emit(await ctx.api.followSpace({ spaceId: options.space }), ctx.json, (data) =>
        `following space ${data.spaceId.slice(0, 8)}`,
      );
    }),
  );

space
  .command('unfollow')
  .description('Stop following a space')
  .requiredOption('--space <spaceId>')
  .action(
    withInput(z.tuple([spaceIdOptionsSchema]), async (ctx, [options]) => {
      emit(await ctx.api.unfollowSpace({ spaceId: options.space }), ctx.json, (data) =>
        `unfollowed space ${data.spaceId.slice(0, 8)}`,
      );
    }),
  );

const dm = program.command('dm').description('Direct messages');

dm
  .command('list')
  .description('List your conversations')
  .option('--limit <n>')
  .action(
    withInput(z.tuple([dmListOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.listConversations(options.limit === undefined ? {} : { limit: options.limit }),
        ctx.json,
        (data) =>
          data.conversations.length === 0
            ? 'no conversations'
            : data.conversations
                .map(
                  (item) =>
                    `- ${item.unread ? 'unread' : 'read'} ${item.otherParticipant.display}: ${item.lastMessageSnippet} (${item.id.slice(0, 8)})`,
                )
                .join('\n'),
      );
    }),
  );

dm
  .command('start')
  .description('Start or reopen a conversation with a member or the author of a post')
  .option('--to-member <memberId>')
  .option('--to-post <postId>')
  .action(
    withInput(z.tuple([dmStartOptionsSchema]), async (ctx, [options]) => {
      if (options.toMember === undefined && options.toPost === undefined) {
        emit(err(validation('Pass --to-member or --to-post')), ctx.json, () => '');
        return;
      }
      const recipient =
        options.toMember === undefined
          ? ({ kind: 'post-author', postId: options.toPost ?? '' } as const)
          : ({ kind: 'member', memberId: options.toMember } as const);
      emit(await ctx.api.startConversation({ recipient }), ctx.json, (data) =>
        `conversation with ${data.conversation.otherParticipant.display} (${data.conversation.id.slice(0, 8)})`,
      );
    }),
  );

dm
  .command('send')
  .description('Send a message; --to-member starts the conversation when it does not exist yet')
  .option('--conversation <conversationId>')
  .option('--to-member <memberId>')
  .requiredOption('--body <text>')
  .action(
    withInput(z.tuple([dmSendOptionsSchema]), async (ctx, [options]) => {
      let conversationId = options.conversation;
      if (conversationId === undefined) {
        if (options.toMember === undefined) {
          emit(err(validation('Pass --conversation or --to-member')), ctx.json, () => '');
          return;
        }
        const started = await ctx.api.startConversation({
          recipient: { kind: 'member', memberId: options.toMember },
        });
        if (!started.ok) {
          emit(started, ctx.json, () => '');
          return;
        }
        conversationId = started.value.conversation.id;
      }
      emit(await ctx.api.sendMessage({ conversationId, body: options.body }), ctx.json, (data) =>
        `sent ${data.message.id.slice(0, 8)}`,
      );
    }),
  );

dm
  .command('thread <conversationId>')
  .description('Read a conversation, newest first')
  .option('--limit <n>')
  .action(
    withInput(z.tuple([z.string().min(1), dmListOptionsSchema]), async (ctx, [conversationId, options]) => {
      emit(
        await ctx.api.getConversation({
          conversationId,
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        }),
        ctx.json,
        (data) =>
          data.messages.length === 0
            ? `no messages with ${data.conversation.otherParticipant.display}`
            : data.messages
                .map(
                  (item) =>
                    `- ${item.isOwn ? 'you' : data.conversation.otherParticipant.display}: ${item.body} (${item.id.slice(0, 8)})`,
                )
                .join('\n'),
      );
    }),
  );

dm
  .command('read <conversationId>')
  .description('Mark a conversation as read')
  .action(
    withInput(z.tuple([z.string().min(1), z.object({})]), async (ctx, [conversationId]) => {
      emit(await ctx.api.markConversationRead({ conversationId }), ctx.json, (data) =>
        `read ${data.conversationId.slice(0, 8)} at ${data.lastReadAt}`,
      );
    }),
  );

dm
  .command('unread')
  .description('Count conversations with unread messages')
  .action(
    withCtx(async (ctx) => {
      emit(await ctx.api.unreadMessageCount(), ctx.json, (data) => `${String(data.unread)} unread`);
    }),
  );

const event = program.command('event').description('Space events');

event
  .command('list')
  .description('List the events of a space')
  .requiredOption('--space <spaceId>')
  .option('--scope <scope>', 'upcoming (default) or past')
  .option('--limit <n>')
  .action(
    withInput(z.tuple([eventListOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.listSpaceEvents({
          spaceId: options.space,
          ...(options.scope === undefined ? {} : { scope: options.scope }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        }),
        ctx.json,
        (data) =>
          data.events.length === 0
            ? 'no events'
            : data.events
                .map(
                  (item) =>
                    `- ${item.startsAt} ${item.title} (${item.id.slice(0, 8)}, ${String(item.goingCount)} going${item.liveNow ? ', live' : ''})`,
                )
                .join('\n'),
      );
    }),
  );

event
  .command('upcoming')
  .description('List upcoming events across the spaces you can see')
  .option('--limit <n>')
  .action(
    withInput(z.tuple([dmListOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.listUpcomingEvents(options.limit === undefined ? {} : { limit: options.limit }),
        ctx.json,
        (data) =>
          data.events.length === 0
            ? 'no upcoming events'
            : data.events
                .map((item) => `- ${item.startsAt} ${item.title} (${item.id.slice(0, 8)})`)
                .join('\n'),
      );
    }),
  );

event
  .command('create')
  .description('Schedule an event in a space')
  .requiredOption('--space <spaceId>')
  .requiredOption('--title <text>')
  .requiredOption('--starts-at <iso>')
  .requiredOption('--ends-at <iso>')
  .option('--description <text>')
  .option('--location <text>')
  .option('--url <url>')
  .action(
    withInput(z.tuple([eventCreateOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.createEvent({
          spaceId: options.space,
          title: options.title,
          startsAt: options.startsAt,
          endsAt: options.endsAt,
          ...(options.description === undefined ? {} : { description: options.description }),
          ...(options.location === undefined ? {} : { location: options.location }),
          ...(options.url === undefined ? {} : { url: options.url }),
        }),
        ctx.json,
        (data) => `created event ${data.event.id.slice(0, 8)} in space ${data.event.spaceId.slice(0, 8)}`,
      );
    }),
  );

event
  .command('rsvp <eventId>')
  .description('Answer an event invitation')
  .requiredOption('--status <status>', 'going or not-going')
  .action(
    withInput(z.tuple([z.string().min(1), eventRsvpOptionsSchema]), async (ctx, [eventId, options]) => {
      emit(await ctx.api.rsvpEvent({ eventId, status: options.status }), ctx.json, (data) =>
        `${data.event.viewerRsvp ?? 'no answer'} (${String(data.event.goingCount)} going)`,
      );
    }),
  );

event
  .command('ics <eventId>')
  .description('Print the calendar entry of an event')
  .action(
    withInput(z.tuple([z.string().min(1), z.object({})]), async (ctx, [eventId]) => {
      emit(await ctx.api.getEventIcs({ eventId }), ctx.json, (data) => data.icsContent);
    }),
  );

const notifications = program.command('notifications').description('Your notifications');

notifications
  .command('list')
  .description('List notifications')
  .option('--limit <n>')
  .option('--unread')
  .action(
    withInput(z.tuple([notificationsListOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.listNotifications({
          ...(options.limit === undefined ? {} : { limit: options.limit }),
          ...(options.unread === undefined ? {} : { unread: options.unread }),
        }),
        ctx.json,
        (data) =>
          data.notifications.length === 0
            ? 'no notifications'
            : data.notifications
                .map((item) => {
                  const status = item.readAt === null ? 'unread' : 'read';
                  return `- ${status} ${item.kind} ${item.payload.snippet} (${item.id.slice(0, 8)})`;
                })
                .join('\n'),
      );
    }),
  );

notifications
  .command('read [id]')
  .description('Mark one notification, or all notifications with --all, as read')
  .option('--all')
  .action(
    withInput(z.tuple([z.string().min(1).optional(), notificationReadOptionsSchema]), async (ctx, [id, options]) => {
      if (options.all === true) {
        emit(await ctx.api.markAllNotificationsRead(), ctx.json, (data) => `marked ${data.read} notification(s) read`);
        return;
      }
      if (id === undefined) {
        emit(err(validation('Pass a notification id or --all')), ctx.json, () => '');
        return;
      }
      emit(await ctx.api.markNotificationRead({ id }), ctx.json, (data) =>
        `marked ${data.notification.id.slice(0, 8)} read`,
      );
    }),
  );

program
  .command('simulate-purchase')
  .description('Simulate a purchase (dev endpoint): grant a product to a buyer email')
  .option('--sales-link <id>', 'buy every product in a sales link; --product is its first product')
  .requiredOption('--email <email>')
  .requiredOption('--product <id>')
  .option('--price-id <id>', 'buy a specific price; a recurring price starts a simulated subscription')
  .option('--currency <currency>', 'checkout currency: PLN, EUR or USD')
  .option('--shipping-rate <id>', 'delivery option id for products that are shipped')
  .option('--pickup-point <code>', 'pickup point code for a point delivery option')
  .option('--pickup-point-provider <provider>', 'inpost (default) or furgonetka')
  .option('--shipping-phone <phone>', 'delivery phone; required for every InPost rate')
  .option('--accept-terms', 'accept the workspace terms on behalf of the buyer')
  .option('--personalization <productId:text>', 'the personalisation text the buyer asks for on a product; repeat for each product', (value: string, previous: string[]) => [...previous, value], [])
  .option('--accept-condition', 'accept the personalisation conditions on behalf of the buyer')
  .action(
    withInput(z.tuple([simulatePurchaseOptionsSchema]), async (ctx, [options]) => {
      if (!ctx.tenant) {
        emit(err(validation('Select a tenant with --tenant to simulate a purchase')), ctx.json, () => '');
        return;
      }
      const shipping = shippingSelection(options);
      if (!shipping.ok) {
        emit(shipping, ctx.json, () => '');
        return;
      }
      const personalizations = personalizationSelection(options);
      if (!personalizations.ok) {
        emit(personalizations, ctx.json, () => '');
        return;
      }
      emit(
        await ctx.api.simulatePurchase({
          ...(options.salesLink === undefined ? {} : { salesLinkId: options.salesLink }),
          email: options.email,
          productId: options.product,
          ...(options.priceId === undefined ? {} : { priceId: options.priceId }),
          ...(options.currency === undefined ? {} : { currency: options.currency }),
          ...(options.acceptTerms === undefined ? {} : { termsAccepted: true }),
          ...(shipping.value === null ? {} : { shipping: shipping.value }),
          ...personalizations.value,
        }),
        ctx.json,
        (data) => {
          const status = data.alreadyOwned ? 'already owned' : 'granted';
          const subscription = data.subscriptionId ? `\nsubscription: ${data.subscriptionId}` : '';
          const link = data.magicLink ? `\nmagic link: ${data.magicLink.url}` : '';
          return `${status}: product ${data.productId} for member ${data.memberId}${subscription}${link}`;
        },
      );
    }),
  );

const emailCommand = program.command('email').description('Transactional email operations');

emailCommand
  .command('dispatch')
  .description('Dispatch one queued email batch')
  .requiredOption('--secret <secret>', 'shared internal dispatch secret')
  .action(
    withInput(z.tuple([emailDispatchOptionsSchema]), async (ctx, [options]) => {
      emit(await ctx.api.dispatchEmail(options.secret), ctx.json, (data) =>
        `attempted ${String(data.attemptsMade)}, sent ${String(data.sentCount)}, failed ${String(data.failedCount)}`,
      );
    }),
  );

const schedulerRuns = program.command('scheduler-runs').description('Global scheduler run activity');

schedulerRuns
  .command('list')
  .requiredOption('--secret <secret>', 'scheduler operator secret')
  .option('--kind <kind>', 'marketing_tick, marketing_maintenance, outbox_dispatch, or consent_evidence_purge')
  .option('--status <status>', 'running, completed, or failed')
  .option('--since <iso>', 'only runs started at or after this ISO datetime')
  .option('--cursor <cursor>', 'keyset pagination cursor')
  .option('--limit <n>', 'page size')
  .action(withInput(z.tuple([schedulerRunsListOptionsSchema]), async (ctx, [options]) => {
    emit(await ctx.api.listGlobalSchedulerRuns({
      ...(options.kind === undefined ? {} : { kind: options.kind }),
      ...(options.status === undefined ? {} : { status: options.status }),
      ...(options.since === undefined ? {} : { since: options.since }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, options.secret), ctx.json, (data) => formatSchedulerRuns(data.runs));
  }));

schedulerRuns
  .command('show <id>')
  .requiredOption('--secret <secret>', 'scheduler operator secret')
  .action(withInput(z.tuple([z.string().min(1), schedulerRunShowOptionsSchema]), async (ctx, [id, options]) => {
    emit(await ctx.api.getGlobalSchedulerRun(id, options.secret), ctx.json, formatSchedulerRun);
  }));

const dev = program.command('dev').description('Dev-only endpoints');

dev
  .command('magic-link')
  .description('Show the latest dev magic link for an email')
  .requiredOption('--email <email>')
  .action(
    withInput(z.tuple([emailOptionSchema]), async (ctx, [options]) => {
      emit(await ctx.api.devMagicLink(options.email), ctx.json, (data) =>
        data.magicLink ? data.magicLink.url : 'no magic link stored for this email',
      );
    }),
  );

dev
  .command('email')
  .description('Show the latest dev-stored email for a recipient')
  .requiredOption('--to <email>')
  .action(
    withInput(z.tuple([z.object({ to: z.string().email() })]), async (ctx, [options]) => {
      emit(await ctx.api.devEmail(options.to), ctx.json, (data) =>
        data.email ? data.email.text : 'no email stored for this recipient',
      );
    }),
  );

dev
  .command('grant')
  .description('Grant a product to a member with an optional time box (dev endpoint)')
  .requiredOption('--email <email>')
  .requiredOption('--product <id>')
  .option('--starts-at <iso>', 'ISO datetime when the grant becomes active')
  .option('--expires-at <iso>', 'ISO datetime when the grant expires')
  .action(
    withInput(z.tuple([devGrantOptionsSchema]), async (ctx, [options]) => {
      if (!ctx.tenant) {
        emit(err(validation('Select a tenant with --tenant to grant a product')), ctx.json, () => '');
        return;
      }
      const input = parsedInput(
        devGrantInputSchema,
        {
          email: options.email,
          productId: options.product,
          ...(options.startsAt === undefined ? {} : { startsAt: options.startsAt }),
          ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
        },
        'Invalid grant payload',
      );
      if (!input.ok) {
        emit(input, ctx.json, () => '');
        return;
      }
      emit(await ctx.api.devGrant(input.value), ctx.json, (data) => {
        const status = data.granted ? 'granted' : 'already granted';
        const box = data.expiresAt ? ` (expires ${data.expiresAt})` : '';
        return `${status}: product ${data.productId} for member ${data.memberId}${box}`;
      });
    }),
  );

program
  .command('change-password')
  .description('Change the current account password')
  .requiredOption('--current-password <password>')
  .requiredOption('--new-password <password>')
  .option('--sign-out-other-sessions', 'revoke every other session', false)
  .action(
    withInput(z.tuple([changePasswordOptionsSchema]), async (ctx, [options]) => {
      const revokedOtherSessions = options.signOutOtherSessions;
      const result = await ctx.auth.changePassword({
        currentPassword: options.currentPassword,
        newPassword: options.newPassword,
        revokeOtherSessions: revokedOtherSessions,
      });
      emit(
        result.ok ? ok({ changed: true, revokedOtherSessions }) : result,
        ctx.json,
        () => revokedOtherSessions
          ? 'password changed and other sessions signed out'
          : 'password changed',
      );
    }),
  );

program
  .command('change-email')
  .description('Request an address change; the link goes to the new address')
  .requiredOption('--new-email <email>')
  .requiredOption('--current-password <password>')
  .action(
    withInput(z.tuple([changeEmailOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.requestAccountEmailChange({ newEmail: options.newEmail, password: options.currentPassword }),
        ctx.json,
        () => 'if the address can be used, a confirmation link was sent to it',
      );
    }),
  );

program
  .command('confirm-email-change')
  .description('Confirm an address change with the token from the link')
  .requiredOption('--token <token>')
  .action(
    withInput(z.tuple([confirmEmailChangeOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.confirmAccountEmailChange({ token: options.token }),
        ctx.json,
        () => 'address changed; sign in again with the new address',
      );
    }),
  );

program
  .command('resend-verification-email')
  .description('Resend the account verification email')
  .requiredOption('--email <email>')
  .option('--language <language>', 'email language (pl or en)')
  .action(
    withInput(z.tuple([passwordResetRequestOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.auth.sendVerificationEmail({
          email: options.email,
          callbackURL: new URL('/login?verification=verified', ctx.apiUrl).toString(),
          ...(options.language === undefined ? {} : { language: options.language }),
        }),
        ctx.json,
        () => `verification email requested for ${options.email}`,
      );
    }),
  );

program
  .command('request-password-reset')
  .description('Send a password-reset email (to the requesting tenant host)')
  .requiredOption('--email <email>')
  .option('--language <language>', 'email language (pl or en)')
  .action(
    withInput(z.tuple([passwordResetRequestOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.auth.requestPasswordReset({
          email: options.email,
          redirectTo: new URL('/reset-password', ctx.apiUrl).toString(),
          ...(options.language === undefined ? {} : { language: options.language }),
        }),
        ctx.json,
        () => `password-reset email requested for ${options.email}`,
      );
    }),
  );

program
  .command('reset-password')
  .description('Consume a reset token and set a new password')
  .requiredOption('--token <token>')
  .requiredOption('--password <password>')
  .action(
    withInput(z.tuple([resetPasswordOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.auth.resetPassword({ token: options.token, newPassword: options.password }),
        ctx.json,
        () => 'password reset',
      );
    }),
  );

program
  .command('login-magic')
  .description('Sign in via magic link through the dev endpoints')
  .requiredOption('--email <email>')
  .option('--totp-code <code>', 'authenticator code when two-factor authentication is enabled')
  .option('--backup-code <code>', 'single-use backup code when two-factor authentication is enabled')
  .action(
    withInput(z.tuple([magicLoginOptionsSchema]), async (ctx, [options]) => {
      const requested = await ctx.auth.requestMagicLink({ email: options.email, callbackURL: ctx.apiUrl });
      if (!requested.ok) {
        emit(requested, ctx.json, () => '');
        return;
      }
      const link = await ctx.api.devMagicLink(options.email);
      if (!link.ok || !link.value.magicLink) {
        emit(
          err(
            validation(
              'Dev magic-link endpoint returned no link; enable SIMULATED_PAYMENTS and AUTH_DEV_EXPOSE_MAGIC_LINKS',
            ),
          ),
          ctx.json,
          () => '',
        );
        return;
      }
      const verifiedLink = await ctx.auth.verifyMagicLinkToken(link.value.magicLink.token);
      let verified = verifiedLink;
      if (verifiedLink.ok && verifiedLink.value.twoFactorRedirect) {
        if (options.totpCode !== undefined) {
          verified = await ctx.auth.verifyTotp(options.totpCode);
        } else if (options.backupCode !== undefined) {
          verified = await ctx.auth.verifyBackupCode(options.backupCode);
        } else {
          emit(
            err(validation('Two-factor verification requires --totp-code or --backup-code')),
            ctx.json,
            () => '',
          );
          return;
        }
      }
      if (verified.ok && (!verified.value.token || verified.value.twoFactorRedirect)) {
        emit(err(internal('Magic-link verification returned no session token')), ctx.json, () => '');
        return;
      }
      if (verified.ok && verified.value.token) {
        saveActiveProfile(ctx, { token: verified.value.token });
      }
      emit(verified, ctx.json, () => `signed in as ${options.email} via magic link`);
    }),
  );

const member = program.command('member').description('Members of the active tenant (staff only)');

member
  .command('add')
  .description('Add a member and optionally grant products')
  .requiredOption('--email <email>')
  .option('--name <name>')
  .option('--product <id...>')
  .action(
    withInput(z.tuple([memberCreateOptionsSchema]), async (ctx, [options]) => {
      emit(await ctx.api.createMember({
        email: options.email,
        ...(options.name === undefined ? {} : { displayName: options.name }),
        ...(options.product === undefined ? {} : { productIds: options.product }),
      }), ctx.json, (data) => `added member ${data.memberId}`);
    }),
  );

member
  .command('ban')
  .description('Ban a member from community writes')
  .requiredOption('--member <id>')
  .option('--reason <text>')
  .action(
    withInput(z.tuple([memberBanOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.setMemberBanned({
          memberId: options.member,
          banned: true,
          ...(options.reason === undefined ? {} : { reason: options.reason }),
        }),
        ctx.json,
        (data) => `banned member ${data.member.id}`,
      );
    }),
  );

member
  .command('unban')
  .description('Lift a member ban')
  .requiredOption('--member <id>')
  .action(
    withInput(z.tuple([memberUnbanOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.setMemberBanned({ memberId: options.member, banned: false }),
        ctx.json,
        (data) => `unbanned member ${data.member.id}`,
      );
    }),
  );

member
  .command('change-email')
  .description('Point a member of this workspace to another email address')
  .requiredOption('--member <id>')
  .requiredOption('--email <email>')
  .option('--reason <text>')
  .action(
    withInput(z.tuple([memberEmailReassignmentOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.changeMemberEmail({
          memberId: options.member,
          email: options.email,
          ...(options.reason === undefined ? {} : { reason: options.reason }),
        }),
        ctx.json,
        (data) => `changed the email of member ${data.memberId}`,
      );
    }),
  );

member
  .command('transfer-access')
  .description('Move every current access of a member to another email address')
  .requiredOption('--member <id>')
  .requiredOption('--email <email>')
  .option('--reason <text>')
  .action(
    withInput(z.tuple([memberEmailReassignmentOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.transferMemberAccess({
          memberId: options.member,
          email: options.email,
          ...(options.reason === undefined ? {} : { reason: options.reason }),
        }),
        ctx.json,
        (data) => `moved ${data.movedGrants} access grant(s) from member ${data.fromMemberId} to member ${data.toMemberId}`,
      );
    }),
  );

member.command('list').description('List members and their granted product ids').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.listMembers(), ctx.json, (data) =>
      data.members.length === 0
        ? 'no members'
        : data.members
            .map((m) => `${m.email}\t${m.displayName ?? ''}\t${m.productIds.length} product(s)\t(${m.id})`)
            .join('\n'),
    );
  }),
);

member
  .command('export')
  .description('Export members as CSV or JSON')
  .requiredOption('--format <format>', 'csv or json')
  .option('--out <file>', 'write the export to a file instead of stdout')
  .action(
    withInput(z.tuple([memberExportOptionsSchema]), async (ctx, [options]) => {
      const result = await ctx.api.exportMembers(options.format);
      if (result.ok && options.out !== undefined) {
        await writeFile(options.out, result.value.content);
      }
      emit(result, ctx.json, (file) =>
        options.out !== undefined ? `wrote ${file.filename} to ${options.out}` : file.content,
      );
    }),
  );

member
  .command('erasure-requests')
  .option('--status <status>', 'open, cancelled, completed, or rejected')
  .action(
    withInput(z.tuple([erasureRequestsListOptionsSchema]), async (ctx, [options]) => {
      emit(await ctx.api.listErasureRequests(options), ctx.json, (data) =>
        data.requests.length === 0
          ? 'no erasure requests'
          : data.requests
              .map(
                (request) =>
                  `${request.id}\t${request.member.email}\t${request.status}\t${request.dueAt}`,
              )
              .join('\n'),
      );
    }),
  );

member
  .command('erasure-reject <requestId>')
  .requiredOption('--note <text>', 'rejection note')
  .action(
    withInput(
      z.tuple([z.string().min(1), erasureRejectOptionsSchema]),
      async (ctx, [requestId, options]) => {
        emit(
          await ctx.api.rejectErasureRequest(requestId, options.note),
          ctx.json,
          (data) => `rejected ${data.request.id}`,
        );
      },
    ),
  );

member
  .command('learning <memberId>')
  .description('Learning summary: last activity plus per-course progress and latest completed lesson')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [memberId]) => {
      emit(await ctx.api.memberLearningSummary(memberId), ctx.json, (data) => {
        const header = `last activity: ${data.summary.lastActivityAt ?? 'none'}`;
        const rows = data.summary.courses.map(
          (c) =>
            `${c.courseName}\t${c.completedLessonCount}/${c.accessibleLessonCount} lessons\tlatest: ${c.latestCompletedLesson?.name ?? 'none'}\tactive: ${c.lastActivityAt ?? 'never'}`,
        );
        return [header, ...rows].join('\n');
      });
    }),
  );

member
  .command('timeline <memberId>')
  .description('Merged member event timeline: purchases, access, subscriptions, learning and e-mail')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [memberId]) => {
      emit(await ctx.api.memberTimeline(memberId), ctx.json, (data) =>
        data.events.length === 0
          ? 'no events'
          : data.events
              .map((event) => `${event.occurredAt}\t${event.type}\t${JSON.stringify(event.payload)}`)
              .join('\n'),
      );
    }),
  );

member
  .command('reset-progress <memberId>')
  .description('Clear a member completed lessons and resume position in one course (staff only)')
  .requiredOption('--course <courseId>')
  .action(
    withInput(
      z.tuple([z.string().min(1), z.object({ course: z.string().min(1) })]),
      async (ctx, [memberId, options]) => {
        emit(
          await ctx.api.resetMemberProgress({ memberId, courseId: options.course }),
          ctx.json,
          (data) =>
            `reset progress for member ${data.reset.memberId.slice(0, 8)} in course ${data.reset.courseId.slice(0, 8)}: cleared ${data.reset.clearedLessonCount} lesson(s)`,
        );
      },
    ),
  );

member
  .command('remove <memberId>')
  .description('Remove a member and tenant-scoped grants without deleting the account')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [memberId]) => {
      emit(await ctx.api.removeMember({ memberId }), ctx.json, (data) => `removed member: ${data.memberId}`);
    }),
  );

const grant = program.command('grant').description('Product grants for members (staff only)');

const grantCreateOptionsSchema = z.object({
  member: z.string().min(1),
  product: z.string().min(1),
  expiresAt: z.string().datetime().optional(),
});

grant
  .command('list <memberId>')
  .description('List a member grants with product name, window, source and active flag')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [memberId]) => {
      emit(await ctx.api.listMemberGrants(memberId), ctx.json, (data) =>
        data.grants.length === 0
          ? 'no grants'
          : data.grants
              .map(
                (g) =>
                  `${g.active ? 'active ' : 'expired'}\t${g.productName}\t${g.startsAt} → ${g.expiresAt ?? 'perpetual'}\t${g.source}\t(${g.id})`,
              )
              .join('\n'),
      );
    }),
  );

grant
  .command('create')
  .description('Grant a product to a member (create-or-renew) with an optional expiry')
  .requiredOption('--member <memberId>')
  .requiredOption('--product <productId>')
  .option('--expires-at <iso>', 'ISO datetime when the grant expires')
  .action(
    withInput(z.tuple([grantCreateOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.grantProductToMember({
          memberId: options.member,
          productId: options.product,
          ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
        }),
        ctx.json,
        (data) =>
          `${data.renewed ? 'renewed' : 'granted'}: grant ${data.grantId} for member ${data.memberId}`,
      );
    }),
  );

grant
  .command('revoke <grantId>')
  .description('Revoke a grant by setting its expiry to now')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [grantId]) => {
      emit(await ctx.api.revokeGrant({ grantId }), ctx.json, (data) =>
        `revoked grant ${data.grantId} (expires ${data.expiresAt})`,
      );
    }),
  );

const apiKey = program.command('api-key').alias('api-keys').description('Tenant API keys (owner only)');

apiKey.command('list').description('List API keys (no secrets)').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.listApiKeys(), ctx.json, (data) =>
      data.apiKeys.length === 0
        ? 'no API keys'
        : data.apiKeys
            .map((k) => `${k.name}\t${k.revokedAt ? 'revoked' : 'active'}\t(${k.id})`)
            .join('\n'),
    );
  }),
);

apiKey
  .command('create <name...>')
  .description('Create an API key; the secret is shown once')
  .option('--scope <scope...>', 'Key scopes: enrollment, marketing, transactional, subscriptions:read, subscriptions:adopt, import:content, import:users, report:read')
  .option('--expires-at <iso>', 'ISO datetime when the key expires')
  .action(
    withInput(z.tuple([z.array(z.string().min(1)).min(1), apiKeyCreateOptionsSchema]), async (ctx, [nameWords, options]) => {
      emit(
        await ctx.api.createApiKey({
          name: nameWords.join(' '),
          ...(options.scope === undefined ? {} : { scopes: options.scope }),
          ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
        }),
        ctx.json,
        (data) =>
          `created API key ${data.apiKey.name} (${data.apiKey.id})\nsecret (shown once): ${data.secret}`,
      );
    }),
  );

apiKey
  .command('revoke <id>')
  .description('Revoke an API key')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      emit(await ctx.api.revokeApiKey({ id }), ctx.json, (data) =>
        `revoked API key ${data.apiKey.name} (${data.apiKey.id})`,
      );
    }),
  );

const applicationKey = apiKey
  .command('application')
  .description('Application keys for another application of the workspace owner, for example to check who has access (verified owner session only)');

const applicationKeyCreateOptionsSchema = z.object({
  scope: z.array(applicationKeyScopeSchema).min(1).default(['entitlements:check']),
  expiresAt: z.string().datetime(),
  product: z.array(z.string().min(1)).min(1).optional(),
});

applicationKey
  .command('create <name...>')
  .description('Create an application key; the secret is shown once')
  .option('--scope <scope...>', 'entitlements:check (default) and optionally entitlements:members:read, which adds member ids, member id lookups and lapsed subscriptions')
  .option('--expires-at <iso>', 'ISO datetime when the key expires (required), at most 90 days ahead')
  .option('--product <id...>', 'Products the key may check; without it the key covers every product of the workspace')
  .action(
    withInput(z.tuple([z.array(z.string().min(1)).min(1), applicationKeyCreateOptionsSchema]), async (ctx, [nameWords, options]) => {
      emit(
        await ctx.api.createApplicationKey({
          name: nameWords.join(' '),
          scopes: options.scope,
          expiresAt: options.expiresAt,
          ...(options.product === undefined ? {} : { productIds: options.product }),
        }),
        ctx.json,
        (data) => `created application key ${data.apiKey.name} (${data.apiKey.id})\nsecret (shown once): ${data.secret}`,
      );
    }),
  );

applicationKey.command('list')
  .description('List one page of application keys (no secrets)')
  .option('--limit <n>', 'Keys per page (1–100, default 50)')
  .option('--cursor <cursor>', 'Continue from the previous page')
  .action(withInput(z.tuple([apiKeysApplicationListQuerySchema]), async (ctx, [options]) => {
    const { limit, cursor } = options;
    emit(await ctx.api.listApplicationKeys(undefined, {
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === undefined ? {} : { cursor }),
    }), ctx.json, (data) => [
      formatApplicationKeys(data.apiKeys, Date.now()),
      ...(data.nextCursor === null ? [] : [`next: --cursor ${terminalSafeText(data.nextCursor)}`]),
    ].join('\n'));
  }));

applicationKey
  .command('revoke <id>')
  .description('Revoke an application key')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      emit(await ctx.api.revokeApplicationKey({ id }), ctx.json, (data) =>
        `revoked application key ${data.apiKey.name} (${data.apiKey.id})`,
      );
    }),
  );

const signInClients = program.command('sign-in-clients')
  .description('Manage dormant sign-in clients (verified direct owner session only)');

signInClients
  .command('create <name>')
  .description('Create a pending sign-in client; the secret is shown once')
  .requiredOption('--redirect-uri <uri>', 'Exact HTTPS return address; repeat for each address',
    (value: string, previous: string[]) => [...previous, value], [])
  .action(withInput(z.tuple([z.string().min(1), z.object({ redirectUri: z.array(z.string()).min(1).max(5) })]),
    async (ctx, [name, options]) => {
      emit(await ctx.api.createSignInClient({ name, redirectUris: options.redirectUri }), ctx.json, (data) =>
        `created sign-in client ${data.client.name} (${data.client.id})\nsecret (shown once): ${data.secret}`);
    }));

signInClients
  .command('list')
  .description('List a page of sign-in clients (no secrets)')
  .option('--cursor <id>', 'Start after this client ID')
  .option('--limit <number>', 'Page size (1 to 100)')
  .action(withInput(z.tuple([z.object({ cursor: z.string().min(1).optional(), limit: positiveIntegerOptionSchema })]),
    async (ctx, [options]) => {
      emit(await ctx.api.listSignInClients(options), ctx.json, (data) => [
        ...(data.clients.length === 0 ? ['no sign-in clients'] : data.clients.map((client) =>
          `${client.id}  ${client.state}  v${String(client.credentialVersion)}  ${client.redirectHost}`)),
        ...(data.nextCursor === null ? [] : [`next cursor: ${data.nextCursor}`]),
      ].join('\n'));
    }));

signInClients
  .command('rotate-secret <id>')
  .description('Replace the secret without overlap; the new secret is shown once')
  .requiredOption('--if-version <number>', 'Current credential version')
  .action(withInput(z.tuple([z.string().min(1), z.object({
    ifVersion: z.string().regex(/^[1-9][0-9]{0,9}$/u).transform(Number).pipe(z.number().max(2_147_483_647)),
  })]), async (ctx, [id, options]) => {
    emit(await ctx.api.rotateSignInClientSecret({ id, expectedCredentialVersion: options.ifVersion }), ctx.json, (data) =>
      `rotated sign-in client ${data.client.id} to v${String(data.client.credentialVersion)}\nsecret (shown once): ${data.secret}`);
  }));

signInClients
  .command('disable <id>')
  .description('Permanently retire a sign-in client; its host stays reserved')
  .action(withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
    emit(await ctx.api.disableSignInClient({ id }), ctx.json, (data) => `disabled sign-in client ${data.client.id}`);
  }));

const shopManagementKey = apiKey
  .command('shop-management')
  .description('Shop management keys (verified owner session only)');

const scopeNotes = (scopes: readonly string[]): string[] => [
  ...(scopes.includes('shop:courses:read') ? [`note: ${SHOP_COURSES_READ_DISCLOSURE}`] : []),
  ...(scopes.includes('shop:courses:write') ? [`note: ${SHOP_COURSES_WRITE_DISCLOSURE}`] : []),
  ...(scopes.includes('shop:coupons:read') ? [`note: ${SHOP_COUPONS_READ_DISCLOSURE}`] : []),
  ...(scopes.includes('shop:coupons:write') ? [`note: ${SHOP_COUPONS_WRITE_DISCLOSURE}`] : []),
];

const shopManagementKeyCreateOptionsSchema = z.union([
  z.object({
    scope: z.array(shopManagementScopeSchema).min(1),
    expiresAt: z.string().datetime(),
    mode: shopManagementKeyModeSchema.optional(),
  }).strict(),
  z.object({
    purpose: z.literal('purchase-smoke'),
    expiresAt: z.string().datetime(),
  }).strict(),
]);

shopManagementKey
  .command('create <name...>')
  .description('Create a shop management key; the secret is shown once')
  .option('--scope <scope...>', `Shop scopes (required unless --purpose purchase-smoke is set): shop:catalog:read, shop:catalog:write, shop:orders:read, shop:fulfilment:write, shop:settings:read, shop:settings:write, shop:integrations:read, shop:integrations:write, shop:courses:read, shop:courses:write, shop:coupons:read, shop:coupons:write. ${SHOP_COURSES_READ_DISCLOSURE} ${SHOP_COURSES_WRITE_DISCLOSURE} ${SHOP_COUPONS_READ_DISCLOSURE} ${SHOP_COUPONS_WRITE_DISCLOSURE}`)
  .option('--expires-at <iso>', 'ISO datetime when the key expires (required), at most 30 days ahead (7 days is the suggested lifetime)')
  .option('--mode <mode>', 'direct (default): writes change live state; propose: writes become change proposals the owner decides on')
  .option('--purpose <purpose>', 'purchase-smoke: a key for the purchase smoke of the synthetic workspace only; takes no --scope or --mode')
  .action(
    withInput(z.tuple([z.array(z.string().min(1)).min(1), shopManagementKeyCreateOptionsSchema]), async (ctx, [nameWords, options]) => {
      const created = await ctx.api.createShopManagementKey('purpose' in options
        ? { name: nameWords.join(' '), scopes: [], purpose: options.purpose, expiresAt: options.expiresAt }
        : {
          name: nameWords.join(' '),
          scopes: options.scope,
          expiresAt: options.expiresAt,
          ...(options.mode === undefined ? {} : { mode: options.mode }),
        });
      emit(
        created,
        ctx.json,
        (data) =>
          [
            `created ${data.apiKey.mode === 'propose' ? 'propose-mode ' : ''}shop management key ${data.apiKey.name} (${data.apiKey.id})`,
            `secret (shown once): ${data.secret}`,
            ...scopeNotes(data.apiKey.scopes),
          ].join('\n'),
      );
      if (ctx.json && created.ok) for (const note of scopeNotes(created.value.apiKey.scopes)) console.error(note);
    }),
  );

const shopScopeText = (scope: string): string =>
  isKnownShopManagementScope(scope) ? scope : `${terminalSafeText(scope)} (unknown to this version, grants nothing)`;

shopManagementKey.command('list').description('List shop management keys (no secrets)').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.listShopManagementKeys(), ctx.json, (data) =>
      data.apiKeys.length === 0
        ? 'no shop management keys'
        : data.apiKeys
            .map((k) => `${k.name}\t${k.revokedAt ? 'revoked' : 'active'}\texpires ${k.expiresAt}\t${k.scopes.map(shopScopeText).join(',')}\t(${k.id})\t${k.mode}`)
            .join('\n'),
    );
  }),
);

shopManagementKey
  .command('revoke <id>')
  .description('Revoke a shop management key')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      emit(await ctx.api.revokeShopManagementKey({ id }), ctx.json, (data) =>
        `revoked shop management key ${data.apiKey.name} (${data.apiKey.id})`,
      );
    }),
  );

shopManagementKey
  .command('purge')
  .description('Delete every shop management key and every application key of the workspace, revoked or not')
  .option('--yes', 'confirm the permanent deletion')
  .action(
    withInput(z.tuple([z.object({ yes: z.boolean().optional() })]), async (ctx, [options]) => {
      if (options.yes !== true) {
        emit(err(validation('Purging shop management keys and application keys requires --yes')), ctx.json, () => '');
        return;
      }
      emit(await ctx.api.purgeShopManagementKeys(), ctx.json, (data) =>
        `purged ${String(data.purged)} shop management keys and application keys`,
      );
    }),
  );

const shopManagementKeyEventsOptionsSchema = z.object({
  key: z.string().min(1).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

shopManagementKey
  .command('events')
  .description('List the shop management key history of the workspace, newest first')
  .option('--key <id>', 'only events of this key id')
  .option('--cursor <id>', 'continue after this event id')
  .option('--limit <n>', 'events per page (1-100, default 50)')
  .action(
    withInput(z.tuple([shopManagementKeyEventsOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.listShopManagementKeyEvents({
          ...(options.key === undefined ? {} : { keyId: options.key }),
          ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        }),
        ctx.json,
        (data) => [
          ...(data.events.length === 0 ? ['no shop management key events'] : data.events.map((event) => [
            event.at,
            event.kind,
            event.apiKeyId,
            event.actorUserId,
            event.method === null ? '-' : `${event.method} ${event.route ?? ''}`,
            event.resourceId ?? '-',
          ].join('\t'))),
          ...(data.nextCursor === null ? [] : [`next: --cursor ${data.nextCursor}`]),
        ].join('\n'),
      );
    }),
  );

const changeProposals = program
  .command('proposals')
  .description('Change proposals made by propose-mode shop management keys (verified owner session only)');

const changeProposalListOptionsSchema = z.object({
  status: changeProposalListStatusSchema.optional(),
  group: z.string().min(1).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

type ReviewedProposal = Pick<ChangeProposalOwnerView, 'id' | 'operation' | 'target' | 'status' | 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'targetCourse' | 'targetLabel' | 'groupId' | 'accessLabels' | 'scopeProducts'>>;

const changeProposalReview = (
  proposal: ReviewedProposal,
  context: CourseReviewContext = null,
  structure: CourseStructureContext = null,
  liveNameChangedTo?: string | null,
  conditional = false,
): ChangeProposalReview | null => {
  const sender = changeProposalSenderLines(proposal);
  if (sender !== null) return { lines: sender, rest: effectOutsideSenderReview(proposal.effect) };
  return changeProposalCouponLines(proposal) ?? changeProposalLessonContentLines(proposal, structure) ?? changeProposalLessonFlagsLines(proposal, structure) ?? changeProposalCourseDescriptionLines(proposal, structure) ?? changeProposalCourseRenameLines(proposal, structure) ?? changeProposalCourseStructureLines(proposal, structure) ?? changeProposalCourseReachLines(proposal) ?? changeProposalCourseReviewLines(proposal, context, liveNameChangedTo, conditional);
};

const changeProposalChangeLines = (proposal: ReviewedProposal & Pick<ChangeProposalOwnerView, 'groupId'>): string[] => {
  const alone = proposal.groupId === null ? null : { shownAloneFromGroup: proposal.groupId };
  const review = changeProposalReview(proposal, alone, alone);
  if (review === null) return ['effect:', ...changeProposalLiteralEffectLines(proposal.effect, proposal)];
  const rest = changeProposalLiteralEffectLines(review.rest, proposal);
  return [...review.lines, ...(rest.length === 0 ? [] : ['effect:', ...rest])];
};

const changeProposalItemChangeLines = (item: ReviewedProposal, followUp: CourseGroupFollowUp, structure: CourseStructureContext, liveNameChangedTo: string | null, conditional: boolean): string[] => {
  const review = changeProposalReview(item, followUp, structure, liveNameChangedTo, conditional);
  return review === null
    ? changeProposalLiteralEffectLines(item.effect, item)
    : [...review.lines.map((line) => `  ${line}`), ...changeProposalLiteralEffectLines(review.rest, item)];
};

const changeProposalGroupLabel = (proposal: Pick<ChangeProposalOwnerView, 'groupId' | 'groupTitle' | 'groupPosition'>): string =>
  proposal.groupId === null ? '-' : `group ${terminalSafeText(proposal.groupTitle ?? proposal.groupId)} #${String(proposal.groupPosition ?? 0)} (${proposal.groupId})`;

const notApplicableLabel = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target'>): string => {
  if (changeProposalApplicable(proposal)) return '';
  return registeredChangeProposalOperation(proposal.operation) === null
    ? ' (unknown to this version, cannot be applied)'
    : ' (cannot be applied by this version)';
};

const operationText = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target'>): string =>
  `${terminalSafeText(proposal.operation)}${notApplicableLabel(proposal)}`;

const unreadableByThisVersion = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target' | 'input' | 'effect'>): boolean => {
  if (!changeProposalApplicable(proposal)) return false;
  if (proposal.operation === 'lesson.update-content') return lessonContentReview(proposal) === null;
  if (changeProposalSetsCourseDescription(proposal)) return courseDescriptionReview(proposal) === null;
  return changeProposalSetsLessonFlag(proposal) && lessonFlagsSentences(proposal) === null;
};

const listedOperationText = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target' | 'input' | 'effect'>): string =>
  unreadableByThisVersion(proposal) ? `${operationText(proposal)} (cannot be read by this version)` : operationText(proposal);

const changeProposalSummary = (proposal: ChangeProposalOwnerView): string =>
  `${proposal.createdAt}\t${proposal.status}\t${listedOperationText(proposal)}\t${terminalSafeText(proposal.target.kind)}:${proposal.target.id === null ? '(new)' : changeProposalIdText(proposal.operation, proposal.target.id)}\t${terminalSafeText(proposal.proposedBy.keyName)}\t${changeProposalGroupLabel(proposal)}\t(${proposal.id})`;

const changeProposalFileState = (pending: boolean, available: boolean): string => {
  if (!pending) return '';
  return available ? ': held by this proposal' : ': no longer available; approving changes nothing';
};

const changeProposalFileLines = (proposal: Pick<ChangeProposalOwnerView, 'id' | 'status' | 'proposedFiles'>): string[] => (proposal.proposedFiles ?? []).flatMap((file) => [
  `  ${file.id}${changeProposalFileState(proposal.status === 'pending', file.available)}${file.copiedFrom === null
    ? ''
    : `; copy of version ${String(file.copiedFrom.versionNumber)} of ${file.copiedFrom.productTitle ?? 'a deleted product'} (${file.copiedFrom.productId})`}`,
  ...(file.available && proposal.status === 'pending' ? [`    download it with: together proposals file ${proposal.id} ${file.id} --out <path>`] : []),
]);

const missingTitle = (id: string, grouped: boolean): string =>
  grouped && isChangeProposalReference(id) ? 'a reference to an item of its group' : 'no longer exists';

const changeProposalAccessLabelLines = (
  proposal: Pick<ChangeProposalOwnerView, 'accessLabels' | 'groupId' | 'operation' | 'effect'>,
  groupCourses?: ChangeProposalGroupCourseLabels,
  labels = proposal.accessLabels,
): string[] => {
  if (labels === undefined) return changeProposalCreatedProductCourseLines(proposal, groupCourses);
  const grouped = proposal.groupId !== null;
  const lines = (kind: string, entries: ReadonlyArray<{ id: string; title: string | null }>) =>
    entries.map((entry) => `  ${kind} ${terminalSafeText(entry.id)}: ${entry.title === null ? missingTitle(entry.id, grouped) : terminalSafeText(visibleUntrustedText(entry.title))}`);
  const courses = labels.courses.map((entry) =>
    `  course ${terminalSafeText(entry.id)}: ${changeProposalAccessCourseTitle(entry, grouped, groupCourses, labels.archivedCourses?.includes(entry.id))}`);
  return ['names:', ...courses, ...lines('module', labels.modules), ...lines('lesson', labels.lessons)];
};

const refusedCreationGrant = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'effect' | 'status' | 'accessLabels'>, archivedCourses?: readonly string[]): boolean => {
  if (proposal.status !== 'pending') return false;
  const grants = changeProposalCreatedProductAccess(proposal);
  return grants !== null && changeProposalAccessUnavailable(grants, proposal.accessLabels, archivedCourses);
};

const changeProposalAccessWarnings = (proposal: ChangeProposalOwnerView, conditional = false, archivedCourses?: readonly string[]): string[] => {
  if (proposal.status !== 'pending') return [];
  if (refusedCreationGrant(proposal, archivedCourses)) return ['warning: the initial access grant does not pass the shop’s check; as things stand, approving would apply no changes'];
  const change = changeProposalAccessChange(proposal);
  if (change === null) return [];
  const proposed = conditional ? ['the access list is proposed only; it applies only if the whole group succeeds'] : [];
  return changeProposalAccessUnavailable(change.after, proposal.accessLabels, archivedCourses)
    ? ['warning: the requested access grant does not pass the shop’s check; as things stand, approving would apply no changes', ...proposed]
    : proposed;
};

const changeProposalTargetText = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'input' | 'target' | 'targetLabel' | 'effect'>): string =>
  changeProposalRenameTargetText(proposal)
  ?? changeProposalCouponTargetText(proposal)
  ?? `${terminalSafeText(proposal.target.kind)}${proposal.target.id === null ? ' (new)' : ` ${terminalSafeText(proposal.target.id)}`}`;

const changeProposalDetail = (proposal: ChangeProposalOwnerView): string[] => [
  `proposal ${proposal.id}: ${terminalSafeText(proposal.operation)} [${proposal.status}]${notApplicableLabel(proposal)}`,
  ...(proposal.groupId === null ? [] : [`in ${changeProposalGroupLabel(proposal)}; decide it with the whole group`]),
  `target: ${changeProposalTargetText(proposal)}`,
  `proposed by key: ${terminalSafeText(proposal.proposedBy.keyName)} (${proposal.proposedBy.keyId}, ${proposal.proposedBy.keyState}), issued by ${proposal.proposedBy.issuerUserId}`,
  `created: ${proposal.createdAt}`,
  `expires: ${proposal.expiresAt}`,
  ...changeProposalChangeLines(proposal),
  ...changeProposalAccessWarnings(proposal),
  ...changeProposalAccessLabelLines(proposal),
  ...(proposal.proposedFiles === undefined ? [] : ['files:', ...changeProposalFileLines(proposal)]),
  ...(proposal.decidedAt === null ? [] : [`decided: ${proposal.decidedAt} by ${proposal.decidedByUserId ?? 'the key'}`]),
  ...(proposal.decisionNote === null ? [] : [`decision note: ${terminalSafeText(proposal.decisionNote)}`]),
];

changeProposals
  .command('list')
  .description('List the change proposals of the workspace, newest first')
  .option('--status <status>', 'pending, applied, rejected, stale, withdrawn, failed, expired, or decided (every proposal no longer waiting)')
  .option('--group <id>', 'only the items of this group')
  .option('--cursor <id>', 'continue after this proposal id')
  .option('--limit <n>', 'proposals per page (1-100, default 50)')
  .action(
    withInput(z.tuple([changeProposalListOptionsSchema]), async (ctx, [options]) => {
      emit(
        await ctx.api.listChangeProposals({
          ...(options.status === undefined ? {} : { status: options.status }),
          ...(options.group === undefined ? {} : { groupId: options.group }),
          ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        }),
        ctx.json,
        (data) => [
          ...(data.proposals.length === 0 ? ['no change proposals'] : data.proposals.map(changeProposalSummary)),
          ...(data.nextCursor === null ? [] : [`next: --cursor ${data.nextCursor}`]),
        ].join('\n'),
      );
    }),
  );

changeProposals
  .command('show <id>')
  .description('Show a change proposal with its review and its history; --json prints the full stored effect')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      emit(await ctx.api.getChangeProposal({ id }), ctx.json, (data) => [
        ...changeProposalDetail(data.proposal),
        'history:',
        ...data.proposal.events.map((event) => `  ${event.at}\t${event.kind}\t${event.actorUserId ?? event.apiKeyId ?? '-'}${event.note === null ? '' : `\t${terminalSafeText(changeProposalNoteText(event.note))}`}`),
      ].join('\n'));
    }),
  );

changeProposals
  .command('file <id> <fileId>')
  .description('Download a file a pending proposal attaches, to check it before deciding: a 60-second signed link from the server, streamed straight from the storage to disk and never opened')
  .requiredOption('--out <path>', 'file to write')
  .option('--force', 'overwrite the file at --out if it exists')
  .action(
    withInput(z.tuple([z.string().min(1), z.string().min(1), z.object({ out: z.string().min(1), force: z.boolean().optional() })]), async (ctx, [id, fileId, options]) => {
      const link = await ctx.api.getChangeProposalFileLink({ id, fileId });
      const saved = link.ok ? await saveProposedFile(link.value.download, options.out, options.force === true) : link;
      emit(saved, ctx.json, (data) => `wrote ${data.fileName} (${String(data.sizeBytes)} bytes) to ${data.out}`);
    }),
  );

changeProposals
  .command('reject <id>')
  .description('Reject a pending change proposal; nothing is applied')
  .option('--note <text>', 'reason shown to the proposing key (at most 500 characters)')
  .action(
    withInput(z.tuple([z.string().min(1), z.object({ note: z.string().max(500).optional() })]), async (ctx, [id, options]) => {
      emit(
        await ctx.api.rejectChangeProposal({ id, ...(options.note === undefined ? {} : { note: options.note }) }),
        ctx.json,
        (data) => `rejected:\n${changeProposalDetail(data.proposal).join('\n')}`,
      );
    }),
  );

const changeProposalApprovalLine = (proposal: ChangeProposalOwnerView, gone: string | null): string => {
  const notApplicable = changeProposalNotApplicableNote(proposal);
  switch (proposal.status) {
    case 'applied':
      return changeProposalAppliedLine(proposal.operation, proposal.appliedResourceId);
    case 'stale':
      if (notApplicable !== null) return `stale: ${terminalSafeText(notApplicable)}. This version cannot apply this proposal, so the change needs a new proposal.`;
      return gone === null
        ? 'stale: the live state changed since this change was proposed; nothing was applied. The key can propose the change again from the current state.'
        : `stale: ${gone}`;
    case 'failed':
      return `failed: ${proposal.failureCode ?? 'error'}: ${proposal.failureMessage ?? ''}; nothing was applied`;
    case 'pending':
    case 'rejected':
    case 'withdrawn':
    case 'expired':
      return proposal.status;
  }
};

changeProposals
  .command('approve <id>')
  .description('Approve a pending change proposal: apply it only if the live state still gives exactly the effect shown, otherwise mark it stale or failed')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      const result = await ctx.api.approveChangeProposal({ id });
      const shown = result.ok && result.value.proposal.status === 'stale' && !ctx.json ? await ctx.api.getChangeProposal({ id }) : null;
      const gone = shown?.ok === true ? changeProposalStaleReason(shown.value.proposal.events) : null;
      emit(result, ctx.json, (data) => [changeProposalApprovalLine(data.proposal, gone), ...changeProposalDetail(data.proposal)].join('\n'));
      if (result.ok && result.value.proposal.status !== 'applied') process.exitCode = EXIT_CODE_BY_ERROR_CODE.conflict;
    }),
  );

const changeProposalGroupHeader = (group: ChangeProposalGroupOwnerView): string[] => [
  `group ${group.id}: ${terminalSafeText(group.title)} [${group.status}]`,
  `proposed by key: ${group.proposedBy.keyName === null ? '(unknown)' : terminalSafeText(group.proposedBy.keyName)} (${group.proposedBy.keyId}, ${group.proposedBy.keyState}), issued by ${group.proposedBy.issuerUserId ?? '(unknown)'}`,
  `created: ${group.createdAt}`,
  `expires: ${group.expiresAt}`,
  `items: ${String(group.items.length)}`,
];

const coursesCreatedBefore = (items: ChangeProposalGroupOwnerView['items'], index: number): ReadonlySet<string> =>
  new Set(items.slice(0, index).filter((item) => item.operation === 'course.create').map((item) => changeProposalReference(item.id)));

const changeProposalGroupItemLines = (group: ChangeProposalGroupOwnerView): string[] => {
  const items = group.items.toSorted((left, right) => (left.groupPosition ?? 0) - (right.groupPosition ?? 0));
  const drift = group.status === 'open' ? changeProposalGroupCourseNameDrift(items) : new Map<string, string>();
  const courseChanged = group.status === 'open' && (drift.size > 0 || items.some((item) => {
    const summary = changeProposalCourseSummary(item, null);
    return item.target.id !== null && !isChangeProposalReference(item.target.id) && summary?.operation === 'course.update' && summary.publicPage === 'changed';
  }));
  const access = items.map((item, index) => changeProposalGroupStepAccess(item.accessLabels, group.status === 'open' ? items.slice(0, index) : []));
  const conditional = group.status === 'open' && (courseChanged || items.some((item, index) => refusedCreationGrant(item, access[index]?.archivedCourses)));
  const finalNames = changeProposalGroupCourseNames(items, drift);
  return [
    ...(courseChanged ? ['warning: the current course details differ from what the group recorded; as things stand, approving would apply none of its changes'] : []),
    ...(conditional ? ['these consequences apply only if the whole group is applied successfully'] : []),
    ...items.flatMap((item, index) => [
      `item ${String(item.groupPosition ?? 0)}: ${operationText(item)} [${item.status}] ${changeProposalTargetText(item)} (${item.id})`,
      ...changeProposalItemChangeLines(item, courseGroupFollowUp(items, index), { items, index }, drift.get(item.target.id ?? '') ?? null, conditional),
      ...changeProposalAccessWarnings(item, conditional, access[index]?.archivedCourses).map((line) => `  ${line}`),
      ...changeProposalAccessLabelLines(item, { createdBefore: coursesCreatedBefore(items, index), finalNames, applied: group.status === 'applied' }, access[index]?.labels).map((line) => `  ${line}`),
      ...(item.proposedFiles === undefined ? [] : ['  files:', ...changeProposalFileLines(item).map((line) => `  ${line}`)]),
      ...(item.status === 'applied' ? [`  ${changeProposalAppliedLine(item.operation, item.appliedResourceId)}`] : []),
      ...(item.status === 'failed' ? [`  failed: ${item.failureCode ?? 'error'}: ${item.failureMessage ?? ''}`] : []),
      ...item.events.filter((event) => event.note !== null).map((event) => `  ${event.kind}: ${terminalSafeText(changeProposalNoteText(event.note ?? ''))}`),
    ]),
  ];
};

const changeProposalGroupOutcomeLine = (group: ChangeProposalGroupOwnerView): string => {
  switch (group.status) {
    case 'applied':
      return `applied: all ${String(group.items.length)} items of the group`;
    case 'stale': {
      const notApplicable = group.items.find((item) => !changeProposalApplicable(item));
      if (notApplicable !== undefined) {
        return `stale: item ${String(notApplicable.groupPosition ?? 0)}: ${terminalSafeText(changeProposalNotApplicableNote(notApplicable) ?? '')}; nothing in the group was applied`;
      }
      const coupon = group.items.flatMap((item) => {
        const note = isCouponProposalOperation(item.operation) ? [...item.events].reverse().find((event) => event.kind === 'stale')?.note ?? null : null;
        return note === null ? [] : [`item ${String(item.groupPosition ?? 0)}: ${terminalSafeText(changeProposalNoteText(note))}`];
      })[0];
      if (coupon !== undefined) return `stale: ${coupon}; nothing in the group was applied`;
      const gone = group.items.flatMap((item) => {
        const reason = changeProposalStaleReason(item.events);
        return reason === null ? [] : [`item ${String(item.groupPosition ?? 0)}: ${reason}`];
      })[0];
      return gone === undefined
        ? 'stale: an item no longer applies to the live state; nothing in the group was applied. The key can propose the group again from the current state.'
        : `stale: ${gone}; nothing in the group was applied`;
    }
    case 'failed':
      return 'failed: an item was refused by the live rules; nothing in the group was applied';
    case 'open':
    case 'expired':
    case 'rejected':
    case 'withdrawn':
      return group.status;
  }
};

const changeProposalGroups = changeProposals
  .command('group')
  .description('Groups of change proposals: approved or rejected as one unit, applied completely or not at all');

type ReviewedChangeProposalGroup =
  | { group: ChangeProposalGroupOwnerView; itemsDigest: string; approveCommand: string }
  | { group: ChangeProposalGroupOwnerView; itemsDigest: string; notApplicableItem: string; rejectCommand: string }
  | { group: ChangeProposalGroupOwnerView; itemsDigest: string; notApplicableItem: string };

const reviewedChangeProposalGroup = (ctx: CliCtx, group: ChangeProposalGroupOwnerView): ReviewedChangeProposalGroup => {
  const itemsDigest = changeProposalGroupItemsDigest(group.items.map((item) => item.id));
  const command = `together${ctx.tenant === null ? '' : ` --tenant ${ctx.tenant}`} proposals group`;
  const notApplicable = group.items.find((item) => !changeProposalApplicable(item));
  if (notApplicable === undefined) return { group, itemsDigest, approveCommand: `${command} approve ${group.id} --items-digest ${itemsDigest}` };
  return group.status === 'open'
    ? { group, itemsDigest, notApplicableItem: notApplicable.id, rejectCommand: `${command} reject ${group.id}` }
    : { group, itemsDigest, notApplicableItem: notApplicable.id };
};

const groupNotApprovableLine = (reviewed: Extract<ReviewedChangeProposalGroup, { notApplicableItem: string }>): string =>
  `this version cannot approve this group: item ${String(reviewed.group.items.find((item) => item.id === reviewed.notApplicableItem)?.groupPosition ?? 0)} (${reviewed.notApplicableItem}) cannot be applied by it; ${'rejectCommand' in reviewed
    ? `reject the group with: ${reviewed.rejectCommand}`
    : `the group is ${reviewed.group.status} and needs no decision`}`;

const reviewedChangeProposalGroupLines = (reviewed: ReviewedChangeProposalGroup): string[] => [
  ...changeProposalGroupHeader(reviewed.group),
  ...changeProposalGroupItemLines(reviewed.group),
  `items digest: ${reviewed.itemsDigest}`,
  'approveCommand' in reviewed ? `approve exactly these items with: ${reviewed.approveCommand}` : groupNotApprovableLine(reviewed),
];

changeProposalGroups
  .command('show <id>')
  .description('Show a group with its items in order, each with its review (--json prints the full stored effects), and the digest of those items; the command that approves exactly them when this version can apply every item, otherwise the command that rejects the group while it is open')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
      const shown = await ctx.api.getChangeProposalGroup({ id });
      emit(shown.ok ? ok(reviewedChangeProposalGroup(ctx, shown.value.group)) : shown, ctx.json, (data) =>
        reviewedChangeProposalGroupLines(data).join('\n'));
    }),
  );

const itemsDigestSchema = z.string().regex(/^[0-9a-f]{16}$/, 'Pass the 16-character items digest that "proposals group show" printed');

changeProposalGroups
  .command('approve <id>')
  .description('Approve exactly the items "proposals group show" showed, as one unit: all are applied, or none when one no longer gives the effect shown. When the items changed since, nothing is sent and the current items are printed')
  .requiredOption('--items-digest <digest>', 'the items digest "proposals group show" printed for the items you reviewed')
  .action(
    withInput(z.tuple([z.string().min(1), z.object({ itemsDigest: itemsDigestSchema })]), async (ctx, [id, options]) => {
      const current = await ctx.api.getChangeProposalGroup({ id });
      if (!current.ok) {
        emit(current, ctx.json, () => '');
        return;
      }
      const reviewed = reviewedChangeProposalGroup(ctx, current.value.group);
      if (!('approveCommand' in reviewed)) {
        if (!ctx.json) console.log(['the group holds:', ...reviewedChangeProposalGroupLines(reviewed)].join('\n'));
        emit(err('rejectCommand' in reviewed
          ? appError('conflict', 'This group holds an item this version cannot apply, so it cannot approve the group; nothing was sent. Reject the group instead', {
            changeProposalGroupItem: reviewed.notApplicableItem,
            rejectCommand: reviewed.rejectCommand,
          })
          : appError('conflict', `This group holds an item this version cannot apply, so it cannot approve the group; nothing was sent. The group is ${reviewed.group.status} and needs no decision`, {
            changeProposalGroupItem: reviewed.notApplicableItem,
            changeProposalGroupStatus: reviewed.group.status,
          })), ctx.json, () => '');
        return;
      }
      if (reviewed.itemsDigest !== options.itemsDigest) {
        if (!ctx.json) console.log(['the group now holds:', ...reviewedChangeProposalGroupLines(reviewed)].join('\n'));
        emit(err(appError('conflict', 'The items of this group differ from the ones you reviewed; nothing was sent. Review the current items and approve them with their digest', {
          changeProposalGroupItemIds: reviewed.group.items.map((item) => item.id),
          itemsDigest: reviewed.itemsDigest,
          approveCommand: reviewed.approveCommand,
          group: reviewed.group,
        })), ctx.json, () => '');
        return;
      }
      if (!ctx.json) console.log(['approving:', ...changeProposalGroupHeader(reviewed.group), ...changeProposalGroupItemLines(reviewed.group)].join('\n'));
      const result = await ctx.api.approveChangeProposalGroup({ id, itemIds: reviewed.group.items.map((item) => item.id) });
      emit(result, ctx.json, (data) => [changeProposalGroupOutcomeLine(data.group), ...changeProposalGroupItemLines(data.group)].join('\n'));
      if (result.ok && result.value.group.status !== 'applied') process.exitCode = EXIT_CODE_BY_ERROR_CODE.conflict;
    }),
  );

changeProposalGroups
  .command('reject <id>')
  .description('Reject every item of an open group; nothing is applied')
  .option('--note <text>', 'reason shown to the proposing key (at most 500 characters)')
  .action(
    withInput(z.tuple([z.string().min(1), z.object({ note: z.string().max(500).optional() })]), async (ctx, [id, options]) => {
      emit(
        await ctx.api.rejectChangeProposalGroup({ id, ...(options.note === undefined ? {} : { note: options.note }) }),
        ctx.json,
        (data) => `rejected:\n${[...changeProposalGroupHeader(data.group), ...changeProposalGroupItemLines(data.group)].join('\n')}`,
      );
    }),
  );

const tenantSecret = program
  .command('tenant-secret')
  .description('Encrypted BYO integration secrets (owner only)');

tenantSecret.command('list').description('List configured secrets (masked)').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.listTenantSecrets(), ctx.json, (data) =>
      data.secrets.length === 0
        ? 'no secrets'
        : data.secrets.map((s) => `${s.key}\t${s.maskedPreview}\t(updated ${s.updatedAt})`).join('\n'),
    );
  }),
);

tenantSecret
  .command('set <key> <value>')
  .description('Store or replace a secret; encrypted at rest, returned masked')
  .action(
    withInput(
      z.tuple([tenantSecretKeySchema, z.string().min(1), noOptionsSchema]),
      async (ctx, [key, value]) => {
        emit(await ctx.api.setTenantSecret({ key, value }), ctx.json, (data) =>
          `saved ${data.secret.key} (${data.secret.maskedPreview})`,
        );
      },
    ),
  );

tenantSecret
  .command('delete <key>')
  .description('Delete a secret')
  .action(
    withInput(z.tuple([tenantSecretKeySchema, noOptionsSchema]), async (ctx, [key]) => {
      emit(await ctx.api.deleteTenantSecret({ key }), ctx.json, (data) => `deleted ${data.key}`);
    }),
  );

const storage = program.command('storage').description('S3-compatible storage integration (owner only)');

storage
  .command('probe')
  .description('Run a write, read and delete probe without saving the configuration')
  .requiredOption('--provider <provider>')
  .requiredOption('--endpoint <url>')
  .requiredOption('--region <region>')
  .requiredOption('--bucket <bucket>')
  .requiredOption('--access-key-id <id>')
  .requiredOption('--secret-access-key <secret>')
  .action(
    withInput(z.tuple([storageConfigurationOptionsSchema]), async (ctx, [options]) => {
      emit(await ctx.api.probeStorage(options), ctx.json, (data) => data.diagnostic.message);
    }),
  );

storage
  .command('configure')
  .description('Re-run the live probe and save the encrypted configuration')
  .requiredOption('--provider <provider>')
  .requiredOption('--endpoint <url>')
  .requiredOption('--region <region>')
  .requiredOption('--bucket <bucket>')
  .requiredOption('--access-key-id <id>')
  .requiredOption('--secret-access-key <secret>')
  .action(
    withInput(z.tuple([storageConfigurationOptionsSchema]), async (ctx, [options]) => {
      emit(await ctx.api.configureStorage(options), ctx.json, (data) => data.diagnostic.message);
    }),
  );

const stripe = program.command('stripe').description('Stripe payment integration (owner only)');

stripe
  .command('configure <restrictedKey>')
  .description('Store a restricted key and register the tenant webhook')
  .action(
    withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [restrictedKey]) => {
      const configured = await ctx.api.configureStripe({ restrictedKey });
      const notice = configured.ok && !ctx.json ? await inheritedConfigurationNotice(ctx.api, configured.value.mode) : null;
      emit(configured, ctx.json, (data) =>
        `configured Stripe in ${data.mode} mode\nwebhook ${data.webhookUrl}${notice === null ? '' : `\n${notice}`}`,
      );
    }),
  );

stripe
  .command('probe-permissions')
  .description('Check the stored restricted key permissions and clean up probe objects')
  .requiredOption('--mode <mode>', 'live or test')
  .action(withInput(z.tuple([stripeProbePermissionsInputSchema]), async (ctx, [input]) => {
    emit(await ctx.api.probeStripePermissions(input), ctx.json, (data) =>
      data.checks.map((check) => `${check.resource} (${check.permission}): ${check.status}${check.detail === undefined ? '' : ` — ${check.detail}`}`).join('\n'),
    );
  }));

const stripeTestMode = stripe.command('test-mode').description('Manage the isolated staff Stripe sandbox');
stripeTestMode.command('status').action(withInput(z.tuple([noOptionsSchema]), async (ctx) => {
  emit(await ctx.api.listTenantSecrets(), ctx.json, (data) => {
    const configured = ['stripe.testRestrictedKey', 'stripe.testWebhookSecret'].every((key) => data.secrets.some((secret) => secret.key === key));
    return `test mode ${configured ? 'configured' : 'not configured'}\nlast test event ${data.stripeTestLastEventAt ?? 'none'}`;
  });
}));
stripeTestMode.command('configure <restrictedKey>').action(
  withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [restrictedKey]) => {
    const configured = await ctx.api.configureStripe({ restrictedKey, mode: 'test' });
    const notice = configured.ok && !ctx.json ? await inheritedConfigurationNotice(ctx.api, 'test') : null;
    emit(configured, ctx.json, (data) => `configured Stripe test mode\nwebhook ${data.webhookUrl}${notice === null ? '' : `\n${notice}`}`);
  }),
);
stripeTestMode.command('remove').action(withInput(z.tuple([noOptionsSchema]), async (ctx) => {
  emit(await ctx.api.removeStripeTestMode(), ctx.json, () => 'removed Stripe test mode');
}));

stripe
  .command('test-connection')
  .description('Create and immediately expire a test checkout session via the port')
  .action(
    withCtx(async (ctx) => {
      emit(
        await ctx.api.testIntegration({ provider: 'payment' }),
        ctx.json,
        (data) => data.diagnostic.message,
      );
    }),
  );

stripe
  .command('deliver-webhook')
  .description('Sign and deliver a Stripe event payload')
  .requiredOption('--tenant-id <id>')
  .requiredOption('--webhook-secret <secret>')
  .requiredOption('--event <json>')
  .action(
    withInput(z.tuple([stripeWebhookOptionsSchema]), async (ctx, [options]) => {
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const signature = await hmacSha256(options.webhookSecret, `${timestamp}.${options.event}`);
      emit(
        await ctx.api.deliverStripeWebhook(options.tenantId, options.event, `t=${timestamp},v1=${signature}`),
        ctx.json,
        (data) => `received=${data.received} processed=${data.processed}`,
      );
    }),
  );

const consentDefinition = program.command('consent-definition').description('Marketing consent definitions');

consentDefinition.command('list').action(withCtx(async (ctx) => {
  emit(await ctx.api.listMarketingConsentDefinitions(), ctx.json, (data) => data.definitions.length === 0
    ? 'no consent definitions'
    : data.definitions.map((item) => `${item.key}\t${item.status}\t${item.doubleOptIn ? 'double opt-in' : 'single opt-in'}\t(${item.id})`).join('\n'));
}));

consentDefinition.command('create')
  .requiredOption('--key <key>')
  .requiredOption('--label <label>')
  .option('--footer-label <label>')
  .requiredOption('--document-url <url>')
  .option('--single-opt-in')
  .action(withInput(z.tuple([consentDefinitionCreateOptionsSchema]), async (ctx, [options]) => {
    emit(await ctx.api.createMarketingConsentDefinition({
      key: options.key, label: options.label, documentRef: { mode: 'url', url: options.documentUrl },
      doubleOptIn: options.singleOptIn !== true,
      footerLabel: options.footerLabel ?? null,
    }), ctx.json, (data) => `created consent definition ${data.definition?.key ?? options.key} (${data.definition?.id ?? 'unknown'})`);
  }));

const campaign = program.command('campaign').description('Marketing campaigns');

campaign.command('create')
  .option('--audience <json>', 'Version 2 contact list audience')
  .requiredOption('--name <name>')
  .requiredOption('--subject <subject>')
  .requiredOption('--body-html <html>')
  .option('--body-text <text>', 'Plaintext template; defaults to HTML conversion')
  .option('--reply-to <email>', 'Override the tenant Reply-To address')
  .requiredOption('--consent-definition <id>')
  .action(withInput(z.tuple([campaignCreateOptionsSchema]), async (ctx, [options]) => {
    emit(await ctx.api.createMarketingCampaign({
      name: options.name, subject: options.subject, bodyHtml: options.bodyHtml,
      ...(options.bodyText === undefined ? {} : { bodyText: options.bodyText }),
      ...(options.replyTo === undefined ? {} : { replyTo: options.replyTo }),
      ...(options.audience === undefined ? {} : { audience: options.audience }),
      consentDefinitionId: options.consentDefinition,
    }), ctx.json, (data) => `created campaign ${data.campaign.name} (${data.campaign.id})`);
  }));

const campaignAudience = campaign.command('audience').description('Set and preview contact list audiences');
campaignAudience.command('set').requiredOption('--campaign <id>').requiredOption('--audience <json>')
  .action(withInput(z.tuple([z.object({ campaign: z.string().min(1), audience: campaignAudienceJsonSchema })]), async (ctx, [options]) => {
    emit(await ctx.api.setMarketingCampaignAudience({ campaignId: options.campaign, audience: options.audience }), ctx.json, (data) => `updated audience for ${data.campaign.id}`);
  }));
campaignAudience.command('preview').requiredOption('--campaign <id>')
  .action(withInput(z.tuple([z.object({ campaign: z.string().min(1) })]), async (ctx, [options]) => {
    const saved = await ctx.api.getMarketingCampaign(options.campaign);
    if (!saved.ok) { emit(saved, ctx.json, () => ''); return; }
    const value = saved.value.campaign;
    emit(await ctx.api.previewMarketingAudience({ consentDefinitionId: value.consentDefinitionId, productIds: value.audienceFilter?.productIds ?? [], ...(value.audience === null ? {} : { audience: value.audience }) }), ctx.json, (data) => `${data.count} estimated recipients${'sample' in data ? '\n' + data.sample.map((contact) => contact.email).join('\n') : ''}`);
  }));
campaign.command('draft <id>').action(withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
  emit(await ctx.api.actOnMarketingCampaign({ campaignId: id, action: 'draft' }), ctx.json, () => `returned ${id} to draft`);
}));

campaign.command('schedule')
  .requiredOption('--campaign <id>')
  .requiredOption('--send-at <iso>')
  .action(withInput(z.tuple([campaignScheduleOptionsSchema]), async (ctx, [options]) => {
    emit(await ctx.api.scheduleMarketingCampaign({ campaignId: options.campaign, sendAt: options.sendAt }), ctx.json,
      (data) => `scheduled campaign ${data.campaign.id} for ${data.campaign.sendAt ?? options.sendAt}`);
  }));

campaign.command('sends').option('--contact <id>', 'Use contact history (masked rows use a placeholder recipient)').option('--campaign <id>', 'Filter by campaign')
  .action(withInput(z.tuple([z.object({ contact: z.string().optional(), campaign: z.string().optional() })]), async (ctx, [options]) => {
    emit(await ctx.api.listEmailSends({ kind: 'marketing', ...(options.contact === undefined ? {} : { contactId: options.contact }), ...(options.campaign === undefined ? {} : { campaignId: options.campaign }) }), ctx.json, (data) => data.sends.map((send) => `${send.id}\t${send.recipient}\t${send.status}\t${send.skipReason ?? ''}`).join('\n'));
  }));

campaign.command('status <id>').action(withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
  emit(await ctx.api.getMarketingCampaign(id), ctx.json,
    (data) => 'statisticsUnavailable' in data.campaign ? data.campaign.status : `${data.campaign.status}\t${data.campaign.sent}/${data.campaign.toSend} sent\t${data.campaign.failed} failed`);
}));

campaign.command('dispatch')
  .requiredOption('--secret <secret>', 'Internal marketing worker secret')
  .action(withInput(z.tuple([emailDispatchOptionsSchema]), async (ctx, [options]) => {
    emit(await ctx.api.runMarketingWorker(options.secret), ctx.json, (data) => `${String(data.campaignsDispatched)} campaigns processed`);
  }));
const snsInboxCommand = program.command('sns-inbox').description('Durable SES feedback receipts');
snsInboxCommand.command('list').action(withCtx(async (ctx) => {
  emit(await ctx.api.listMarketingSnsInbox(), ctx.json, (data) => data.receipts.map((row) => `${row.id}\t${row.status}\t${row.lastError ?? ''}`).join('\n'));
}));
snsInboxCommand.command('retry <id>').action(withInput(z.tuple([z.string().min(1), noOptionsSchema]), async (ctx, [id]) => {
  emit(await ctx.api.retryMarketingSnsInbox(id), ctx.json, () => `queued SNS receipt ${id} for retry`);
}));

const suppression = program.command('suppression').description('Marketing suppressions');

suppression.command('list').action(withCtx(async (ctx) => {
  emit(await ctx.api.listMarketingSuppressions(), ctx.json, (data) => data.suppressions.length === 0
    ? 'no suppressions'
    : data.suppressions.map((item) => `${item.email ?? item.emailHmac}\t${item.reason}\t${item.createdAt}`).join('\n'));
}));

suppression.command('add')
  .requiredOption('--email <email>')
  .option('--source-ref <reference>')
  .action(withInput(z.tuple([suppressionAddOptionsSchema]), async (ctx, [options]) => {
    emit(await ctx.api.addMarketingSuppression({ email: options.email, sourceRef: options.sourceRef ?? null }), ctx.json,
      (data) => `suppressed ${data.suppression.email ?? options.email} (${data.suppression.id})`);
  }));

const m2m = program.command('m2m').description('Machine-to-machine enrollment (API-key auth)');

m2m
  .command('enroll')
  .description('Enroll a member into a product via a tenant API key')
  .requiredOption('--api-key <secret>')
  .requiredOption('--email <email>')
  .requiredOption('--product <id>')
  .option('--expires-at <iso>', 'ISO datetime when the grant expires')
  .option('--language <language>', 'email language (pl or en)')
  .option('--skip-email', 'do not send the enrollment email')
  .action(
    withInput(z.tuple([m2mEnrollOptionsSchema]), async (ctx, [options]) => {
      if (!ctx.tenant) {
        emit(err(validation('Select a tenant with --tenant to enroll a member')), ctx.json, () => '');
        return;
      }
      const input = parsedInput(
        m2mEnrollInputSchema,
        {
          email: options.email,
          productId: options.product,
          ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
          ...(options.language === undefined ? {} : { language: options.language }),
          ...(options.skipEmail === true ? { doNotSendEmail: true } : {}),
        },
        'Invalid enrollment payload',
      );
      if (!input.ok) {
        emit(input, ctx.json, () => '');
        return;
      }
      const tenant = ctx.tenant;
      const api = createApiClient({
        baseUrl: ctx.apiUrl,
        headers: () => ({ [TENANT_HEADER]: tenant, [API_KEY_HEADER]: options.apiKey }),
      });
      emit(await api.m2mEnroll(input.value), ctx.json, (data) => {
        const status = data.renewed ? 'renewed' : 'enrolled';
        const link = data.magicLink ? `\nmagic link: ${data.magicLink.url}` : '';
        return `${status}: grant ${data.grantId} for member ${data.memberId}${link}`;
      });
    }),
  );

const my = program.command('my').description('Your member view of the active tenant');

my.command('products').description('Products you have been granted').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.myProducts(), ctx.json, (data) =>
      data.products.length === 0
        ? 'no products'
        : data.products
            .map((p) => `- ${p.title}  ${p.priceCents} ${p.currency}  (${p.id.slice(0, 8)})`)
            .join('\n'),
    );
  }),
);

my.command('data-export')
  .description('Export your personal data as JSON')
  .option('--out <file>', 'write the export to a file instead of stdout')
  .action(
    withInput(z.tuple([myDataExportOptionsSchema]), async (ctx, [options]) => {
      const result = await ctx.api.exportMyData();
      if (result.ok && options.out !== undefined) {
        await writeFile(options.out, result.value.content);
      }
      emit(result, ctx.json, (file) =>
        options.out !== undefined ? `wrote ${file.filename} to ${options.out}` : file.content,
      );
    }),
  );

const myErasureRequest = my
  .command('erasure-request')
  .description('View or manage your erasure request')
  .action(
    withCtx(async (ctx) => {
      emit(await ctx.api.getMyErasureRequest(), ctx.json, (data) =>
        data.request === null
          ? 'no erasure request'
          : `${data.request.status}\tdue ${data.request.dueAt}`,
      );
    }),
  );

myErasureRequest
  .command('create')
  .requiredOption('--confirm-email <email>', 'retype your account e-mail')
  .option('--reason <text>', 'optional reason')
  .action(
    withInput(z.tuple([erasureRequestCreateOptionsSchema]), async (ctx, [options]) => {
      emit(await ctx.api.requestMyErasure(options), ctx.json, (data) =>
        `created ${data.request.id}`,
      );
    }),
  );

myErasureRequest.command('cancel').action(
  withCtx(async (ctx) => {
    emit(await ctx.api.cancelMyErasureRequest(), ctx.json, (data) =>
      `cancelled ${data.request.id}`,
    );
  }),
);

const withoutEnvironmentCredentials = (message: string): string => redactCredentials(message, [
  { value: process.env['OPERATOR_SECRET'] ?? '', redaction: REDACTED_OPERATOR_SECRET },
  { value: process.env['SECRET_FINGERPRINT_READ_SECRET'] ?? '', redaction: REDACTED_SECRET_FINGERPRINT_READ_SECRET },
]);

try {
  await program.parseAsync(process.argv);
} catch (error) {
  if (error instanceof CommanderError) {
    if (error.exitCode !== 0) {
      const message = error.code === 'commander.unknownOption' ? 'Unknown option' : withoutEnvironmentCredentials(error.message).replace(/^error:\s*/i, '');
      emit(err(validation(message)), wantsJson, () => '', 'line');
    }
  } else if (error instanceof Error && error.message.startsWith('together:')) {
    emit(err(internal(error.message)), wantsJson, () => '', 'line');
  } else {
    throw error;
  }
}
