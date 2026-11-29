import {
  applyPickupPointLookup,
  err,
  hasActiveParcelLockerRate,
  notFound,
  ok,
  parcelLockerLookupView,
  pickupPointCodeSchema,
  validation,
  type AppError,
  type CheckoutShippingSelection,
  type ParcelLockerLookup,
  type PickupPointLookup,
  type Result,
} from '#core/domain/index.js';

import type { FurgonetkaCheckoutDirectory } from '../furgonetka-ports.js';
import type { FurgonetkaSlot } from '#core/domain/furgonetka.js';
import type { PickupPointDirectory } from '../pickup-point-ports.js';
import type { TenantRepository } from '../ports.js';
import { claimRateLimitWindow, type PublicRateLimitDeps, type RateLimitWindow } from './public-rate-limit.js';

const UNAVAILABLE: PickupPointLookup = { kind: 'unavailable' };

export const PICKUP_POINT_LOOKUP_BUDGET_SCOPE = 'parcel-locker:global';
export const PUBLIC_PICKUP_POINT_LOOKUP_SCOPE = 'parcel-locker:public';

type PlatformBudget = PublicRateLimitDeps & { window: RateLimitWindow };

export const withPickupPointLookupBudget = (
  directory: PickupPointDirectory,
  budget: PlatformBudget,
): PickupPointDirectory => ({
  lookup: async (code) => {
    const claimed = await claimRateLimitWindow({ scope: PICKUP_POINT_LOOKUP_BUDGET_SCOPE, key: 'platform', window: budget.window }, budget);
    return claimed.ok ? directory.lookup(code) : UNAVAILABLE;
  },
});

const lookUp = async (code: string, directory: PickupPointDirectory | undefined): Promise<PickupPointLookup> =>
  directory === undefined ? UNAVAILABLE : directory.lookup(code);

export const verifyCheckoutPickupPoint = async (
  shipping: CheckoutShippingSelection,
  directory: PickupPointDirectory | undefined,
): Promise<Result<CheckoutShippingSelection, AppError>> => {
  if (shipping.pickupPoint?.provider !== 'inpost') return ok(shipping);
  return applyPickupPointLookup(shipping, await lookUp(shipping.pickupPoint.code, directory));
};

export const verifyFurgonetkaPickupPoint = async (
  tenantId: string, slot: FurgonetkaSlot, shipping: CheckoutShippingSelection, pointId: string | undefined,
  directory: FurgonetkaCheckoutDirectory | undefined,
): Promise<Result<CheckoutShippingSelection, AppError>> => {
  const service = shipping.furgonetka;
  if (service === undefined) return ok(shipping);
  if (directory === undefined || await directory.company(tenantId, slot) !== service.companyId) {
    return err(validation('The selected Furgonetka delivery option is not available in this mode'));
  }
  const point = shipping.pickupPoint;
  if (point?.provider !== 'furgonetka' || service.pointType === undefined) return ok(shipping);
  const lookup = await directory.lookup(tenantId, slot, service.companyId, {
    carrierCode: service.carrierCode, pointType: service.pointType, code: point.code, pointId,
  });
  if (lookup.kind === 'not_found') return err(validation('No active Furgonetka delivery point matches the selected option', { furgonetkaPointInvalid: true }));
  return ok(lookup.kind === 'found' ? { ...shipping, pickupPoint: { provider: point.provider, carrierCode: point.carrierCode, ...lookup.point } } : shipping);
};

export const lookupParcelLocker = async (
  tenantId: string,
  input: { code: string },
  deps: { tenants: Pick<TenantRepository, 'findSettings'>; pickupPoints?: PickupPointDirectory | undefined; publicShare: PlatformBudget },
): Promise<Result<ParcelLockerLookup, AppError>> => {
  const code = pickupPointCodeSchema.safeParse(input.code);
  if (!code.success) return err(validation('Invalid parcel locker code', code.error.flatten()));
  const settings = await deps.tenants.findSettings(tenantId);
  if (!hasActiveParcelLockerRate(settings?.shippingRates)) return err(notFound('Parcel locker lookup is not available in this workspace'));
  if (deps.pickupPoints === undefined) return ok(parcelLockerLookupView(UNAVAILABLE));
  const claimed = await claimRateLimitWindow({ scope: PUBLIC_PICKUP_POINT_LOOKUP_SCOPE, key: 'platform', window: deps.publicShare.window }, deps.publicShare);
  return ok(parcelLockerLookupView(claimed.ok ? await deps.pickupPoints.lookup(code.data) : UNAVAILABLE));
};
