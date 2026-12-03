import { z } from 'zod';

import type { Capability } from './authorization.js';
import type { UpdateTenantSettingsInput } from './tenant.js';
import type { TenantSecretKey } from './tenant-secret.js';

export const shopManagementScopeSchema = z.enum([
  'shop:catalog:read',
  'shop:catalog:write',
  'shop:orders:read',
  'shop:fulfilment:write',
  'shop:settings:read',
  'shop:settings:write',
  'shop:integrations:read',
  'shop:integrations:write',
  'shop:courses:read',
  'shop:courses:write',
  'shop:coupons:read',
  'shop:coupons:write',
]);

export type ShopManagementScope = z.output<typeof shopManagementScopeSchema>;

export const isKnownShopManagementScope = (scope: string): scope is ShopManagementScope =>
  shopManagementScopeSchema.safeParse(scope).success;

// A later release may store a scope this one does not know; the key must still read, list and revoke.
const storedShopManagementScopeSchema = z.string().min(1);

export const shopManagementKeyModeSchema = z.enum(['direct', 'propose']);

export type ShopManagementKeyMode = z.output<typeof shopManagementKeyModeSchema>;

export const SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE = [
  'shop:fulfilment:write',
] as const satisfies readonly ShopManagementScope[];

// shop:integrations:read on a propose-mode key reads secret names and masked previews, which a key proposing integration data must not hold.
const SHOP_MANAGEMENT_SCOPE_PAIRS_REFUSED_IN_PROPOSE_MODE = [
  ['shop:integrations:read', 'shop:integrations:write'],
] as const satisfies ReadonlyArray<readonly [ShopManagementScope, ShopManagementScope]>;

export const SHOP_MANAGEMENT_SCOPES_REFUSED_IN_DIRECT_MODE = [
  'shop:courses:write',
  'shop:coupons:write',
] as const satisfies readonly ShopManagementScope[];

const scopeRefusedInProposeMode = (scope: ShopManagementScope): boolean =>
  SHOP_MANAGEMENT_SCOPES_REFUSED_IN_PROPOSE_MODE.some((refused) => refused === scope);

export const shopManagementScopeRefusedInDirectMode = (scope: string): boolean =>
  SHOP_MANAGEMENT_SCOPES_REFUSED_IN_DIRECT_MODE.some((refused) => refused === scope);

const readScopesRequiredInProposeMode: Partial<Record<ShopManagementScope, readonly ShopManagementScope[]>> = {
  'shop:catalog:write': ['shop:catalog:read'],
  'shop:settings:write': ['shop:settings:read'],
  'shop:courses:write': ['shop:courses:read'],
  'shop:coupons:write': ['shop:coupons:read', 'shop:catalog:read'],
};

export const SHOP_MANAGEMENT_KEY_MAX_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

export const shopManagementKeysSwitchSchema = z.enum(['enabled', 'disabled']);

export type ShopManagementKeysSwitch = z.output<typeof shopManagementKeysSwitchSchema>;

const shopManagementKeyObjectSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  name: z.string(),
  keyHash: z.string().min(1),
  scopes: z.array(storedShopManagementScopeSchema),
  purpose: z.literal('purchase-smoke').optional(),
  mode: shopManagementKeyModeSchema,
  issuedByUserId: z.string().min(1),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable(),
});

const purchaseSmokeScopeRule = (key: { purpose?: 'purchase-smoke' | undefined; scopes: readonly string[] }): boolean =>
  key.purpose === 'purchase-smoke' ? key.scopes.length === 0 : key.scopes.length > 0;

const purchaseSmokeScopeIssue = { path: ['scopes'], message: 'A purchase smoke key has no scopes; every other key has at least one' };

export const shopManagementKeySchema = shopManagementKeyObjectSchema.refine(purchaseSmokeScopeRule, purchaseSmokeScopeIssue);

export type ShopManagementKey = z.infer<typeof shopManagementKeySchema>;

export const issuableShopManagementKeySchema = shopManagementKeyObjectSchema.extend({
  scopes: z.array(shopManagementScopeSchema),
}).refine(purchaseSmokeScopeRule, purchaseSmokeScopeIssue);

export const shopManagementKeyPublicSchema = shopManagementKeyObjectSchema.omit({ keyHash: true });

export type ShopManagementKeyPublic = z.infer<typeof shopManagementKeyPublicSchema>;

export const toShopManagementKeyPublic = (key: ShopManagementKey): ShopManagementKeyPublic => ({
  id: key.id,
  tenantId: key.tenantId,
  name: key.name,
  scopes: key.scopes,
  mode: key.mode,
  ...(key.purpose === undefined ? {} : { purpose: key.purpose }),
  issuedByUserId: key.issuedByUserId,
  createdAt: key.createdAt,
  expiresAt: key.expiresAt,
  revokedAt: key.revokedAt,
});

export const createShopManagementKeyInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(shopManagementScopeSchema),
  purpose: z.literal('purchase-smoke').optional(),
  expiresAt: z.string().datetime(),
  mode: shopManagementKeyModeSchema.default('direct'),
}).strict().superRefine((input, context) => {
  if (input.purpose === 'purchase-smoke') {
    if (input.scopes.length !== 0 || input.mode !== 'direct') {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Purchase smoke purpose requires direct mode and no scopes' });
    }
    return;
  }
  if (input.scopes.length === 0) context.addIssue({ code: z.ZodIssueCode.custom, path: ['scopes'], message: 'Choose at least one scope' });
  if (input.mode === 'direct') {
    input.scopes.forEach((scope, index) => {
      if (shopManagementScopeRefusedInDirectMode(scope)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['scopes', index],
          message: `${scope} cannot be granted to a direct-mode key`,
        });
      }
    });
    return;
  }
  input.scopes.forEach((scope, index) => {
    if (scopeRefusedInProposeMode(scope)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scopes', index],
        message: `${scope} cannot be granted to a propose-mode key`,
      });
    }
    for (const readScope of readScopesRequiredInProposeMode[scope] ?? []) {
      if (!input.scopes.includes(readScope)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['scopes', index],
          message: `${scope} on a propose-mode key needs ${readScope} as well`,
        });
      }
    }
  });
  for (const [first, second] of SHOP_MANAGEMENT_SCOPE_PAIRS_REFUSED_IN_PROPOSE_MODE) {
    if (input.scopes.includes(first) && input.scopes.includes(second)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scopes', input.scopes.indexOf(second)],
        message: `${first} and ${second} cannot be granted together to a propose-mode key: ${second} reads the sender through its own narrow read, and ${first} would add secret names and masked previews`,
      });
    }
  }
});

export type CreateShopManagementKeyInput = z.input<typeof createShopManagementKeyInputSchema>;

const capabilitiesByShopManagementScope: Record<ShopManagementScope, readonly Capability[]> = {
  'shop:catalog:read': ['product:read', 'product:price:read'],
  'shop:catalog:write': ['product:write', 'product:price:write', 'product:publish'],
  'shop:orders:read': ['order:read', 'order:export'],
  'shop:fulfilment:write': ['order:write'],
  'shop:settings:read': ['tenant:settings:read'],
  'shop:settings:write': ['tenant:settings:write'],
  'shop:integrations:read': ['tenant:secret:read'],
  'shop:integrations:write': ['tenant:secret:write'],
  'shop:courses:read': ['course:catalog:read'],
  'shop:courses:write': [],
  'shop:coupons:read': ['coupon:catalog:read'],
  'shop:coupons:write': [],
};

const proposeModeCapabilitiesByShopManagementScope: Record<ShopManagementScope, readonly Capability[]> = {
  'shop:catalog:read': ['product:read', 'product:price:read'],
  'shop:catalog:write': ['proposal:submit:catalog', 'proposal:asset:upload'],
  'shop:orders:read': ['order:read', 'order:export'],
  'shop:fulfilment:write': [],
  'shop:settings:read': ['tenant:settings:read'],
  'shop:settings:write': ['proposal:submit:settings', 'proposal:asset:upload'],
  'shop:integrations:read': ['tenant:secret:read'],
  'shop:integrations:write': ['proposal:submit:integrations', 'integration:settings:read'],
  'shop:courses:read': ['course:catalog:read'],
  'shop:courses:write': ['proposal:submit:courses'],
  'shop:coupons:read': ['coupon:catalog:read'],
  'shop:coupons:write': ['proposal:submit:coupons'],
};

export const SHOP_COURSES_READ_DISCLOSURE = 'shop:courses:read shows the names and structure of every course, module and lesson of this workspace, including unpublished, unattached and archived ones and those of paid courses, which block types each lesson holds and how many ready attachments it has; names and titles are shown exactly as written, and the scope has no field for lesson content, course descriptions or addresses and none about members or buyers.';

export const SHOP_COURSES_WRITE_DISCLOSURE = 'shop:courses:write lets a propose-mode key that also holds shop:courses:read propose a new course by its name and a new name for an existing course of this workspace, archived ones included. A new course is created private, not archived and without modules or lessons, and is not on the public course list; staff see it in the panel at once, and a signed-in member of this workspace who has its id can read its name. The key can also propose making a course public or private, a new sales address for a course or its removal, and archiving or restoring a course. It can also propose new lessons, by name and without content, and, in a group, new modules that place lessons proposed earlier in the same group in a course proposed earlier in the same group, and a new name for a lesson or a new title or prefix for a module, or the removal of its prefix; keys issued with this scope before this release can propose all of these too. The receipt of such a rename carries the key\'s own input, the status, a generic failure code and the note the owner writes when rejecting it. From its outcomes the key learns that the lesson or module id exists in this workspace, whether a proposed value equals the stored one and, through the size refusal, that the stored effect of the rename is over the size cap; that effect records the earlier and the new values and, for a module, also the title or prefix the rename keeps. A key that also proposes product changes can learn from the refusal of a group that a product access list names the lesson or module. When a rename follows a product item, that list is the one recorded in the earlier item, the list it proposes or the one it replaces or deletes, and can differ from the product\'s current list when staff changed it since. When a product item follows a rename, that list is the one the item would set, or the one it would replace or delete as read when it is submitted, and nothing of the refused item is stored. The key\'s shop:catalog:read scope returns the current list. It can also propose the whole content of a lesson: new text, link and embedded video blocks it writes, and blocks of the current content it keeps by their position; keys issued with this scope before this release can propose this too. It cannot read lesson content, and its refusals tell it whether the current content of a lesson is larger than 512 KiB. It can also propose a lesson\'s duration, up to 1,440 minutes, or its removal, and whether a lesson is a free preview lesson; keys issued with this scope before this release can propose these too. A preview proposal is refused when no publicly visible course contains the lesson, which the course reads already tell the key. It can also propose a course\'s description as plain text of at most 5,000 characters, or its removal; keys issued with this scope before this release can propose this too. It cannot read course descriptions, and a description proposal equal to the stored description is refused, so the refusal tells the key whether the stored description is the one it proposed. Nothing changes until the owner approves, and the scope cannot be granted to a direct-mode key.';

export const SHOP_COUPONS_READ_DISCLOSURE = 'shop:coupons:read shows every coupon of this workspace, archived ones included: its id, code, discount, products, subscription rule, validity window, limits, status and creation time. Anyone who learns an active code can enter it at checkout and get its discount within the coupon\'s rules, so treat this key as able to hand out discounts. The scope returns no partner labels, no payment-provider identifiers, no redemption records or counts and nothing about members or buyers; whether a code applies to a basket at a given moment is answered to anyone by the public checkout coupon check, which needs no key.';

export const SHOP_COUPONS_WRITE_DISCLOSURE = 'shop:coupons:write lets a propose-mode key that also holds shop:coupons:read and shop:catalog:read propose a new coupon of this workspace, for every product or for products it names by id. A proposal is refused when its code is already used by a coupon of this workspace, archived ones included, so the answer tells the key whether such a code exists; it is also refused when a product it names does not exist in this workspace, or when the key already has 50 pending coupon proposals. It also counts against the limits every proposal shares, among them the workspace limit of 1,000 pending proposals, whose refusal tells the key only that the workspace queue is full, not whose proposals fill it. A coupon proposal cannot be part of a group. The receipt carries the key\'s own input, the status, a generic failure code, the decision note and, once approved, the id of the coupon it created or archived. The key can also propose archiving an active coupon of this workspace by its id; keys issued with this scope before this release can propose this too. An archive proposal is refused when no coupon of this workspace has that id or the coupon is no longer active, which the coupon list already tells the key, and it counts toward the same 50 pending coupon proposals. Nothing changes until the owner approves, and the scope cannot be granted to a direct-mode key.';

const capabilitiesByShopManagementKeyMode: Record<ShopManagementKeyMode, Record<ShopManagementScope, readonly Capability[]>> = {
  direct: capabilitiesByShopManagementScope,
  propose: proposeModeCapabilitiesByShopManagementScope,
};

const scopeIndependentCapabilitiesByMode: Record<ShopManagementKeyMode, readonly Capability[]> = {
  direct: [],
  propose: ['proposal:own:manage'],
};

export const shopManagementCapabilities = (
  scopes: readonly string[],
  mode: ShopManagementKeyMode,
): readonly Capability[] =>
  [...new Set([
    ...scopes.filter(isKnownShopManagementScope).flatMap((scope) => capabilitiesByShopManagementKeyMode[mode][scope]),
    ...scopeIndependentCapabilitiesByMode[mode],
  ])];

export const SHOP_MANAGEMENT_KEY_SECRET_KEYS = [
  'ifirma.invoiceApiKey',
  'ifirma.username',
  'ksef.token',
  'ksef.contextNip',
  'ksef.test.token',
  'ksef.test.contextNip',
] as const satisfies readonly TenantSecretKey[];

export const SHOP_MANAGEMENT_KEY_INTEGRATION_OPERATIONS = [
  'stripe:configure',
  'stripe:probe',
  'shipx:configure',
  'furgonetka:configure',
  'storage:configure',
] as const;

type ShopManagementKeyIntegrationOperation = (typeof SHOP_MANAGEMENT_KEY_INTEGRATION_OPERATIONS)[number];

type ShopManagementKeyIntegrationGrant =
  | { operation: ShopManagementKeyIntegrationOperation }
  | { secretKey: string };

export const SHOP_MANAGEMENT_KEY_SETTINGS_FIELDS = {
  name: true,
  defaultLanguage: true,
  logoUrl: true,
  logoDarkUrl: true,
  faviconUrl: true,
  accentColor: true,
  accentLight: true,
  ogTitle: true,
  ogDescription: true,
  ogImageUrl: true,
  socialLinks: true,
  checkoutAppearance: true,
  supportEmail: true,
  supportUrl: true,
  termsUrl: true,
  privacyUrl: true,
  invoiceSellerName: true,
  invoiceSellerAddress: true,
  invoiceVatMode: true,
  invoiceVatRatePercent: true,
  invoiceExemptionBasisKind: true,
  invoiceExemptionBasis: true,
  invoicingProvider: true,
  autoIssueInvoices: true,
  autoIssueInvoiceScope: true,
  ksefSubmissionMode: true,
  shippingRates: true,
  inpostGeowidgetToken: true,
} as const satisfies Partial<Record<keyof UpdateTenantSettingsInput, true>>;

export const SHOP_MANAGEMENT_KEY_SETTINGS_OPERATIONS = ['shop-settings:update', 'shop-settings:branding-asset-upload'] as const;

export interface ShopManagementKeySettingsGrant {
  operation: (typeof SHOP_MANAGEMENT_KEY_SETTINGS_OPERATIONS)[number];
  fields: readonly string[];
}

export type ShopManagementKeyGrant = ShopManagementKeyIntegrationGrant | ShopManagementKeySettingsGrant;

const capabilitiesNeedingGrant: readonly Capability[] = ['tenant:secret:write', 'tenant:settings:write', 'integration:test'];

export const shopManagementKeyMayWriteSecret = (key: string): boolean =>
  SHOP_MANAGEMENT_KEY_SECRET_KEYS.some((allowed) => allowed === key);

export const shopManagementKeyMayWriteSetting = (field: string): boolean =>
  Object.keys(SHOP_MANAGEMENT_KEY_SETTINGS_FIELDS).includes(field);

const integrationGrantCovers = (grant: ShopManagementKeyIntegrationGrant): boolean =>
  'operation' in grant
    ? SHOP_MANAGEMENT_KEY_INTEGRATION_OPERATIONS.includes(grant.operation)
    : shopManagementKeyMayWriteSecret(grant.secretKey);

export const shopManagementKeyGrantCovers = (
  capability: Capability,
  grant: ShopManagementKeyGrant | undefined,
): boolean => {
  if (!capabilitiesNeedingGrant.includes(capability)) return true;
  if (grant === undefined) return false;
  if ('fields' in grant) {
    return capability === 'tenant:settings:write'
      && SHOP_MANAGEMENT_KEY_SETTINGS_OPERATIONS.includes(grant.operation)
      && grant.fields.every(shopManagementKeyMayWriteSetting);
  }
  return capability === 'tenant:secret:write' && integrationGrantCovers(grant);
};
