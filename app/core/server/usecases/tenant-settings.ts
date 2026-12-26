import type { FurgonetkaServiceCheck } from '../furgonetka-ports.js';
import {
  appError,
  destinationChoiceBindingEnds,
  err,
  forbidden,
  mergeCrossBorderVatSettings,
  mergeSignInNotice,
  ok,
  OUTDATED_COPY_REASON,
  resolveInvoiceVat,
  settingsChangedSince,
  tenantNotFound,
  updateTenantSettingsInputSchema,
  validation,
  warsawCalendarDate,
  type AppError,
  type Result,
  type ShopManagementKeySettingsGrant,
  type TenantSettings,
  type UpdateTenantSettingsInput,
} from '#core/domain/index.js';
import { SURFACE_ASSIGNMENT_REFUSALS } from '#core/domain/surface-domain.js';

import type { Ctx } from '../context.js';
import { authorizeTenant } from '../authorize.js';
import { checkStorefrontExternalOrigin, type StorefrontExternalOriginCheckDeps } from '../checkout-return-origins.js';
import type { Clock, CouponRepository, LockedWorkspaceReader, ProductRepository, TenantRepository, TenantSettingsPatch } from '../ports.js';
import { newFurgonetkaRateBindings, verifyFurgonetkaRateBindings } from './furgonetka-rate-activation.js';

export interface TenantSettingsProjection {
  settings: TenantSettings;
  personalisationMaxBytes: number | null;
}

export interface TenantSettingsDeps {
  tenants: TenantRepository;
  products: Pick<ProductRepository, 'bumpContentVersion'>;
  personalisationMaxBytes: number;
}

export interface TenantSettingsWriteDeps extends StorefrontExternalOriginCheckDeps {
  coupons?: Pick<CouponRepository, 'findById'> | undefined;
  furgonetkaCheckout?: FurgonetkaServiceCheck | undefined;
  verifiedFurgonetkaBindings?: FurgonetkaServiceCheck | undefined;
  tenants: Pick<TenantRepository, 'findSettings' | 'changeSettings'>;
  products: Pick<ProductRepository, 'bumpContentVersion'>;
  clock?: Clock | undefined;
}

const storefrontModeRefusal = async (
  tenantId: string,
  current: TenantSettings,
  patch: TenantSettingsPatch,
  locked: LockedWorkspaceReader,
): Promise<AppError | null> => {
  if (patch.storefront?.mode !== 'external' || current.storefront?.mode === 'external') return null;
  const assignments = await locked.listSurfaceAssignments(tenantId);
  return assignments.some((assignment) => assignment.role === 'storefront')
    ? validation(SURFACE_ASSIGNMENT_REFUSALS.assignedStorefront)
    : null;
};

const destinationTaxationInForce = (settings: TenantSettings): boolean =>
  settings.crossBorderVat?.enabled === true && settings.crossBorderVat.destinationTaxationChosen;

const crossBorderSettingsRefusal = async (
  tenantId: string,
  current: TenantSettings,
  merged: TenantSettings,
  patch: TenantSettingsPatch,
  locked: LockedWorkspaceReader,
  clock: Clock | undefined,
): Promise<AppError | null> => {
  const touched = patch.crossBorderVat !== undefined || patch.invoiceVatMode !== undefined;
  if (touched && merged.crossBorderVat?.enabled === true && merged.invoiceVatMode === 'exempt') {
    return validation('Cross-border VAT cannot be enabled for a VAT-exempt seller');
  }
  if (current.crossBorderVat?.destinationTaxationChosen !== true || destinationTaxationInForce(merged)) return null;
  if (patch.crossBorderVat === undefined && !destinationTaxationInForce(current)) return null;
  if (clock === undefined) {
    return appError('conflict', 'Taxation at destination cannot be withdrawn or switched off here because its binding period cannot be checked');
  }
  const firstSale = await locked.firstDestinationChoiceSaleDate(tenantId);
  if (firstSale === null) return null;
  const ends = destinationChoiceBindingEnds(firstSale);
  return warsawCalendarDate(clock.nowIso()) < ends
    ? appError('conflict', `Taxation at destination was chosen and binds until ${ends}; it cannot be withdrawn or switched off before then`)
    : null;
};

export const getTenantSettings = async (
  ctx: Ctx,
  deps: TenantSettingsDeps,
): Promise<Result<TenantSettingsProjection, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:settings:read');
  if (!tenant.ok) return tenant;
  if (ctx.identity.staffRole === null) return err(forbidden('Staff role is required'));
  const settings = await deps.tenants.findSettings(tenant.value);
  if (!settings) return err(tenantNotFound());
  const supportConfigured = settings.supportEmail !== null && settings.supportEmail !== undefined;
  return ok({
    settings: { ...settings, supportConfigured },
    personalisationMaxBytes: deps.personalisationMaxBytes,
  });
};

export const getMemberSettings = async (
  ctx: Ctx,
  deps: Pick<TenantSettingsDeps, 'tenants'>,
) => {
  const tenant = authorizeTenant(ctx, 'member:settings:read');
  if (!tenant.ok) return tenant;
  const settings = await deps.tenants.findSettings(tenant.value);
  if (!settings) return err(tenantNotFound());
  return ok({
    settings: {
      billingPortalUrl: settings.billingPortalUrl,
      supportConfigured: settings.supportEmail !== null && settings.supportEmail !== undefined,
      supportUrl: settings.supportUrl,
      videoAutoplayDefault: settings.videoAutoplayDefault ?? false,
      memberVideoAutoplayOverride: settings.memberVideoAutoplayOverride ?? false,
    },
  });
};

interface UpdateTenantSettingsOptions {
  shopManagementKeyGrant?: ShopManagementKeySettingsGrant;
}

const keyGrantCoversPatch = (
  grant: ShopManagementKeySettingsGrant | undefined,
  patch: Readonly<Record<string, unknown>>,
): boolean =>
  grant?.operation === 'shop-settings:update'
  && Object.entries(patch).every(([field, value]) => value === undefined || grant.fields.includes(field));

interface CouponReadAccess {
  machineActor?: unknown;
  capabilities?: readonly string[];
}

type CouponGatedRates = readonly { id: string; unlockedByCouponIds?: readonly string[] | undefined }[];

const lacksCouponRead = (access: CouponReadAccess): boolean =>
  access.machineActor !== undefined && !(access.capabilities ?? []).includes('coupon:catalog:read');

const introducesUnlockingCoupon = (requested: CouponGatedRates, stored: CouponGatedRates | undefined): boolean => {
  const storedRates = new Map((stored ?? []).map((rate) => [rate.id, new Set(rate.unlockedByCouponIds ?? [])]));
  return requested.some((rate) => {
    const storedCouponIds = storedRates.get(rate.id);
    return (rate.unlockedByCouponIds ?? []).some((id) => !storedCouponIds?.has(id));
  });
};

const couponReadRequired = (): AppError => forbidden('Reading coupon catalog is required to introduce an unlocking coupon');

export const checkSettingsCouponRead = async (
  access: CouponReadAccess,
  tenantId: string,
  input: unknown,
  tenants: Pick<TenantRepository, 'findSettings'>,
): Promise<Result<null, AppError>> => {
  const parsed = updateTenantSettingsInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid tenant settings', parsed.error.flatten()));
  if (!lacksCouponRead(access) || parsed.data.shippingRates === undefined) return ok(null);
  const current = await tenants.findSettings(tenantId);
  if (current === null) return err(tenantNotFound());
  return introducesUnlockingCoupon(parsed.data.shippingRates, current.shippingRates) ? err(couponReadRequired()) : ok(null);
};

const outdatedCopyRefusal = (startedFrom: Parameters<typeof settingsChangedSince>[0], current: TenantSettings): AppError | null => {
  const changed = settingsChangedSince(startedFrom, current);
  return changed.length === 0 ? null : appError('conflict', `Settings changed since they were read: ${changed.join(', ')}`, { reason: OUTDATED_COPY_REASON });
};

export const updateTenantSettings = async (
  ctx: Ctx,
  input: UpdateTenantSettingsInput,
  deps: TenantSettingsWriteDeps,
  options: UpdateTenantSettingsOptions = {},
): Promise<Result<TenantSettings, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:settings:write', options);
  if (!tenant.ok) return tenant;
  const parsed = updateTenantSettingsInputSchema.safeParse(input);
  if (!parsed.success) {
    const exemptionError = input.invoiceVatMode === 'exempt' &&
      parsed.error.issues.some((issue) => issue.path[0] === 'invoiceExemptionBasis');
    return err(exemptionError
      ? appError('invoice_exemption_basis_missing', 'VAT exemption is selected but the legal basis is missing.')
      : validation('Invalid tenant settings', parsed.error.flatten()));
  }
  if (ctx.machineActor !== undefined && !keyGrantCoversPatch(options.shopManagementKeyGrant, parsed.data)) {
    return err(forbidden('tenant:settings:write is not permitted for a shop management key on a field its operation does not name'));
  }
  const { startedFrom, ...requestedChanges } = parsed.data;
  if (startedFrom !== undefined) {
    const current = await deps.tenants.findSettings(tenant.value);
    if (current === null) return err(tenantNotFound());
    const outdated = outdatedCopyRefusal(startedFrom, current);
    if (outdated !== null) return err(outdated);
  }
  const storefront = await checkStorefrontExternalOrigin(tenant.value, parsed.data.storefront?.externalOrigin ?? null, deps);
  if (!storefront.ok) return storefront;
  const shippingRates = parsed.data.shippingRates;
  const couponRead = await checkSettingsCouponRead(ctx, tenant.value, parsed.data, deps.tenants);
  if (!couponRead.ok) return couponRead;
  const couponIds = new Set(shippingRates?.flatMap((rate) => rate.unlockedByCouponIds ?? []));
  for (const id of couponIds) {
    const coupon = await deps.coupons?.findById(tenant.value, id);
    if (coupon == null || coupon.tenantId !== tenant.value) return err(validation('Every unlocking coupon must belong to this workspace'));
  }
  let verifiedBindings = deps.verifiedFurgonetkaBindings;
  if (verifiedBindings === undefined && shippingRates !== undefined && newFurgonetkaRateBindings(shippingRates).length > 0) {
    const current = await deps.tenants.findSettings(tenant.value);
    if (current === null) return err(tenantNotFound());
    const requested = newFurgonetkaRateBindings(shippingRates, current.shippingRates);
    const bindings = await verifyFurgonetkaRateBindings(tenant.value, requested, deps.furgonetkaCheckout);
    if (!bindings.ok) return bindings;
    verifiedBindings = bindings.value;
  }
  const changed = await deps.tenants.changeSettings(tenant.value, async (current, locked) => {
    const outdated = startedFrom === undefined ? null : outdatedCopyRefusal(startedFrom, current);
    if (outdated !== null) return err(outdated);
    if (shippingRates !== undefined) {
      if (lacksCouponRead(ctx) && introducesUnlockingCoupon(shippingRates, current.shippingRates)) return err(couponReadRequired());
      const requested = newFurgonetkaRateBindings(shippingRates, current.shippingRates);
      const bindings = await verifyFurgonetkaRateBindings(tenant.value, requested, verifiedBindings);
      if (!bindings.ok) return bindings;
    }
    const homeSpaceId = parsed.data.defaultHomeSpaceId;
    if (homeSpaceId !== undefined && homeSpaceId !== null) {
      const space = await locked.findSpace(tenant.value, homeSpaceId);
      if (!space || space.archivedAt !== null || !space.publicReadOnly) {
        return err(validation('The tenant home space must be an active publicly readable space'));
      }
    }
    const patch: TenantSettingsPatch = {};
    for (const [key, value] of Object.entries(requestedChanges)) {
      if (value !== undefined) Object.assign(patch, { [key]: value });
    }
    const crossBorderVat = parsed.data.crossBorderVat;
    if (crossBorderVat != null) patch.crossBorderVat = mergeCrossBorderVatSettings(current.crossBorderVat, crossBorderVat);
    const signInNotice = parsed.data.signInNotice;
    if (signInNotice !== undefined) patch.signInNotice = mergeSignInNotice(current.signInNotice, signInNotice);
    const storefrontRefusal = await storefrontModeRefusal(tenant.value, current, patch, locked);
    if (storefrontRefusal !== null) return err(storefrontRefusal);
    const merged: TenantSettings = { ...current, ...patch };
    if (merged.invoiceVatMode === null) {
      return err(validation('Select a supported VAT treatment before updating settings'));
    }
    const cleared: TenantSettingsPatch = merged.invoiceVatMode === 'exempt'
      ? (merged.invoiceVatRatePercent === null ? {} : { invoiceVatRatePercent: null })
      : {
          ...(merged.invoiceExemptionBasisKind === null ? {} : { invoiceExemptionBasisKind: null }),
          ...(merged.invoiceExemptionBasis === null ? {} : { invoiceExemptionBasis: null }),
        };
    const vatResolution = resolveInvoiceVat({ ...merged, ...cleared });
    if (merged.invoiceVatMode === 'exempt' && !vatResolution.ok) {
      return err(appError(
        'invoice_exemption_basis_missing',
        'VAT exemption is selected but the legal basis is missing.',
      ));
    }
    const crossBorderRefusal = await crossBorderSettingsRefusal(tenant.value, current, merged, patch, locked, deps.clock);
    if (crossBorderRefusal !== null) return err(crossBorderRefusal);
    return ok({ ...patch, ...cleared });
  });
  if (changed === null) return err(tenantNotFound());
  if (!changed.ok) return changed;
  await deps.products.bumpContentVersion(tenant.value);
  return changed;
};
