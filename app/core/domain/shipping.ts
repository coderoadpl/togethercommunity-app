import { z } from 'zod';
import { storableText } from './storable-text.js';

import { appError, validation, type AppError } from './errors.js';
import { furgonetkaCarrierCodeSchema, furgonetkaCompanyIdSchema, type FurgonetkaSlot } from './furgonetka.js';
import type { ProductPersonalization } from './personalization.js';
import type { ProductCompliance } from './product-compliance.js';
import { err, ok, type Result } from './result.js';

const SHIPX_PHONE_PATTERN = /^[1-9]\d{8}$/;

export const normalizeShipxPhone = (raw: string): string | null => {
  const value = raw.trim();
  if (!/^\+?[\d\s-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, '');
  if (value.startsWith('+') && !(digits.startsWith('48') && digits.length === 11)) return null;
  if (digits.startsWith('00') && !(digits.startsWith('0048') && digits.length === 13)) return null;
  const local = digits.length === 11 && digits.startsWith('48')
    ? digits.slice(2)
    : digits.length === 13 && digits.startsWith('0048') ? digits.slice(4) : digits;
  return SHIPX_PHONE_PATTERN.test(local) ? local : null;
};

export const normalizeLockerPhone = (raw: string): string | null => {
  const national = normalizeShipxPhone(raw);
  return national === null ? null : `+48${national}`;
};

export const normalizeInternationalPhone = (raw: string): string | null => {
  const value = raw.trim();
  if (!/^(\+|00)[\d\s-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, '');
  const international = value.startsWith('+') ? digits : digits.slice(2);
  return international.length >= 6 && international.length <= 15 ? `+${international}` : null;
};

export const normalizeManualOrderPhone = (raw: string, country: string): string | null =>
  (country === 'PL' ? normalizeLockerPhone(raw) : null) ?? normalizeInternationalPhone(raw);

export const SHIPPING_ALLOWED_COUNTRIES = ['PL'] as const;

export const SUPPORTED_SHIPPING_COUNTRIES = [
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AT', 'AU', 'AW', 'AX', 'AZ',
  'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS', 'BT', 'BV', 'BW', 'BY', 'BZ',
  'CA', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN', 'CO', 'CR', 'CV', 'CW', 'CY', 'CZ',
  'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ', 'EC', 'EE', 'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK', 'FO', 'FR',
  'GA', 'GB', 'GD', 'GE', 'GF', 'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW', 'GY',
  'HK', 'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IS', 'IT', 'JE', 'JM', 'JO', 'JP',
  'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KR', 'KW', 'KY', 'KZ', 'LA', 'LB', 'LC', 'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY',
  'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MK', 'ML', 'MM', 'MN', 'MO', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ',
  'NA', 'NC', 'NE', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PY',
  'QA', 'RE', 'RO', 'RS', 'RU', 'RW', 'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS', 'ST', 'SV', 'SX', 'SZ',
  'TC', 'TD', 'TF', 'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO', 'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG', 'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VN', 'VU', 'WF', 'WS', 'YE', 'YT', 'ZA', 'ZM', 'ZW',
] as const;

export const SHIPPING_EU_COUNTRIES = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'] as const;

export const SHIPPING_RATES_MAX = 5;

export const FREE_ORDER_DELIVERY_UNAVAILABLE = 'Delivery is not available for free orders';

export const DELIVERY_METHODS = ['pickup', 'shipping'] as const;

export const deliveryMethodSchema = z.enum(DELIVERY_METHODS);

export type DeliveryMethod = z.infer<typeof deliveryMethodSchema>;

export const deliveryMethodAllowed = (type: string, deliveryMethod: DeliveryMethod): boolean =>
  deliveryMethod === 'pickup' || type === 'physical';

const needsShipping = (product: { deliveryMethod?: DeliveryMethod | undefined }): boolean =>
  product.deliveryMethod === 'shipping';

export const requiresWorkspaceCheckout = (product: {
  checkoutConsentDefinitionIds?: string[] | undefined;
  deliveryMethod?: DeliveryMethod | undefined;
  compliance?: ProductCompliance | null | undefined;
  personalization?: ProductPersonalization | null | undefined;
}): boolean => (product.checkoutConsentDefinitionIds?.length ?? 0) > 0 || needsShipping(product) || product.compliance != null ||
  product.personalization != null;

const shippingVatRateSchema = z.union([z.literal(5), z.literal(8), z.literal(23)]);

export const storedShippingCarrierSchema = z.enum(['inpost', 'other', 'furgonetka', 'dpd']);
export const shippingCarrierSchema = storedShippingCarrierSchema.exclude(['dpd']);

export type ShippingCarrier = z.infer<typeof shippingCarrierSchema>;
type StoredShippingCarrier = z.infer<typeof storedShippingCarrierSchema>;

export const rateNeedsPolishMobile = (rate: { carrier: StoredShippingCarrier }): boolean => rate.carrier === 'inpost' || rate.carrier === 'furgonetka';

const storedPickupPointKindSchema = z.enum(['none', 'inpost_locker', 'furgonetka_point', 'dpd_pickup']);
const pickupPointKindSchema = storedPickupPointKindSchema.exclude(['dpd_pickup']);
export const furgonetkaPointTypeSchema = z.enum(['any', 'parcel_machine', 'service_point']);
export type FurgonetkaPointType = z.infer<typeof furgonetkaPointTypeSchema>;

const furgonetkaPublicFields = {
  carrierCode: furgonetkaCarrierCodeSchema,
  carrierLabel: z.string().trim().min(1).max(128),
  pointType: furgonetkaPointTypeSchema.optional(),
};
const furgonetkaServiceBindingSchema = z.object({ serviceId: z.number().int().safe().positive(), companyId: furgonetkaCompanyIdSchema }).strict();
const furgonetkaRateSchema = z.object({
  ...furgonetkaPublicFields,
  services: z.object({ production: furgonetkaServiceBindingSchema.optional(), sandbox: furgonetkaServiceBindingSchema.optional() }).strict(),
}).strict();
const furgonetkaSnapshotSchema = furgonetkaServiceBindingSchema.extend(furgonetkaPublicFields);
export type FurgonetkaShippingSnapshot = z.infer<typeof furgonetkaSnapshotSchema>;

const deliveryEstimateDaysSchema = z
  .object({ min: z.number().int().positive(), max: z.number().int().positive() })
  .refine((estimate) => estimate.min <= estimate.max, {
    message: 'The minimum delivery estimate must not exceed the maximum',
    path: ['max'],
  });

const freeFromCentsSchema = z.number().int().positive().optional();

const shippingRateIdSchema = z
  .string()
  .regex(/^[a-z0-9-]{1,40}$/, 'Rate id must be 1–40 lowercase letters, digits or hyphens');

const shippingCountriesSchema = z.array(z.enum(SUPPORTED_SHIPPING_COUNTRIES)).min(1)
  .refine((countries) => new Set(countries).size === countries.length, 'Shipping countries must be unique');
const shipsToSchema = z.union([z.literal('all'), shippingCountriesSchema]);

const storedShippingRateFieldsSchema = z.object({
  id: shippingRateIdSchema,
  label: z.string().trim().min(1).max(100),
  amountCents: z.number().int().safe().nonnegative(),
  freeFromCents: freeFromCentsSchema,
  vatRatePercent: shippingVatRateSchema.default(23),
  carrier: storedShippingCarrierSchema,
  pickupPoint: storedPickupPointKindSchema,
  active: z.boolean(),
  furgonetka: furgonetkaRateSchema.optional(),
  deliveryEstimateDays: deliveryEstimateDaysSchema.optional(),
  unlockedByCouponIds: z.array(z.string().min(1).refine(storableText)).min(1).max(20)
    .refine((ids) => new Set(ids).size === ids.length, 'Unlocking coupon ids must be unique').optional(),
  shipsTo: shipsToSchema.optional(),
});

const validShippingDestination = (rate: z.output<typeof storedShippingRateFieldsSchema>): boolean =>
  rate.shipsTo === undefined || (rate.carrier === 'other' && rate.pickupPoint === 'none');
const shippingDestinationError = 'Only manual delivery options without pickup points can ship outside Poland';

export const shippingRateFieldsSchema = storedShippingRateFieldsSchema.extend({
  carrier: shippingCarrierSchema,
  pickupPoint: pickupPointKindSchema,
});

const validFurgonetkaRate = (rate: z.output<typeof storedShippingRateFieldsSchema>): boolean => {
  const config = rate.furgonetka;
  if (rate.carrier !== 'furgonetka') return config === undefined && rate.pickupPoint !== 'furgonetka_point';
  if (config === undefined || (rate.pickupPoint !== 'none' && rate.pickupPoint !== 'furgonetka_point')) return false;
  return (rate.pickupPoint === 'furgonetka_point') === (config.pointType !== undefined) && (
    !rate.active || config.services.production !== undefined || config.services.sandbox !== undefined
  );
};

const furgonetkaRateError = 'A Furgonetka delivery option requires a matching delivery kind and an active option needs a service';
const validShippingRate = (rate: z.output<typeof storedShippingRateFieldsSchema>): boolean => validFurgonetkaRate(rate) && validShippingDestination(rate);
const shippingRateError = `${furgonetkaRateError}. ${shippingDestinationError}`;
const storedShippingRateSchema = storedShippingRateFieldsSchema.refine(validShippingRate, shippingRateError);
export const shippingRateSchema = shippingRateFieldsSchema.refine(validShippingRate, shippingRateError);

export type StoredShippingRate = z.output<typeof storedShippingRateSchema>;
export type ShippingRate = z.output<typeof shippingRateSchema>;

export const shippingRateDeliveryCountries = (rate: Pick<StoredShippingRate, 'carrier' | 'pickupPoint' | 'shipsTo'>): readonly (typeof SUPPORTED_SHIPPING_COUNTRIES)[number][] => {
  if (rate.carrier !== 'other' || rate.pickupPoint !== 'none') return SHIPPING_ALLOWED_COUNTRIES;
  if (rate.shipsTo === 'all') return SUPPORTED_SHIPPING_COUNTRIES;
  return rate.shipsTo ?? SHIPPING_ALLOWED_COUNTRIES;
};

export const effectiveShippingCents = (
  rate: Pick<ShippingRate, 'amountCents' | 'freeFromCents'>,
  productsTotalCents: number,
  productsPayableCents = productsTotalCents,
): number => productsPayableCents > 0 && rate.freeFromCents !== undefined && productsTotalCents >= rate.freeFromCents ? 0 : rate.amountCents;

const shippingRateList = <Rate extends z.ZodType<{ id: string }, z.ZodTypeDef, unknown>>(rate: Rate) => z
  .array(rate)
  .max(SHIPPING_RATES_MAX, `At most ${SHIPPING_RATES_MAX} shipping rates are supported`)
  .refine((rates) => new Set(rates.map((item) => item.id)).size === rates.length, 'Shipping rate ids must be unique');

export const storedShippingRatesSchema = shippingRateList(storedShippingRateSchema);
export const shippingRatesSchema = shippingRateList(shippingRateSchema);

export const inpostGeowidgetTokenSchema = z.string().trim().min(1).max(4000);

export const publicShippingRateSchema = z.object({
  id: z.string(),
  label: z.string(),
  amountCents: z.number().int().nonnegative(),
  freeFromCents: freeFromCentsSchema,
  carrier: shippingCarrierSchema,
  pickupPoint: pickupPointKindSchema,
  furgonetka: z.object(furgonetkaPublicFields).optional(),
  deliveryEstimateDays: z.object({ min: z.number().int().positive(), max: z.number().int().positive() }).optional(),
  deliveryCountries: z.array(z.enum(SUPPORTED_SHIPPING_COUNTRIES)).min(1).optional(),
});

export type PublicShippingRate = z.infer<typeof publicShippingRateSchema>;

const isCheckoutRate = (rate: StoredShippingRate): rate is ShippingRate =>
  rate.carrier !== 'dpd' && rate.pickupPoint !== 'dpd_pickup';

export type ShippingRateTerms = Pick<StoredShippingRate, 'label' | 'amountCents' | 'freeFromCents' | 'vatRatePercent' | 'carrier' | 'pickupPoint' | 'active' | 'furgonetka' | 'deliveryEstimateDays' | 'unlockedByCouponIds' | 'shipsTo'>;

export const shippingRateAvailable = (rate: Pick<StoredShippingRate, 'unlockedByCouponIds'>, validatedCouponId?: string): boolean =>
  rate.unlockedByCouponIds === undefined || (validatedCouponId !== undefined && rate.unlockedByCouponIds.includes(validatedCouponId));

export const shippingRateTermsFrom = (rate: StoredShippingRate): ShippingRateTerms => ({
  label: rate.label,
  amountCents: rate.amountCents,
  ...(rate.freeFromCents === undefined ? {} : { freeFromCents: rate.freeFromCents }),
  vatRatePercent: rate.vatRatePercent,
  carrier: rate.carrier,
  pickupPoint: rate.pickupPoint,
  active: rate.active,
  ...(rate.furgonetka === undefined ? {} : { furgonetka: structuredClone(rate.furgonetka) }),
  ...(rate.deliveryEstimateDays === undefined ? {} : { deliveryEstimateDays: { ...rate.deliveryEstimateDays } }),
  ...(rate.unlockedByCouponIds === undefined ? {} : { unlockedByCouponIds: [...rate.unlockedByCouponIds] }),
  ...(rate.shipsTo === undefined ? {} : { shipsTo: rate.shipsTo === 'all' ? 'all' : [...rate.shipsTo] }),
});

export const shippingRateTermsMatch = (rate: StoredShippingRate, terms: ShippingRateTerms): boolean =>
  JSON.stringify(shippingRateTermsFrom(rate)) === JSON.stringify(terms);

export const publicShippingRates = (rates: StoredShippingRate[] | null | undefined, connected?: { slot: FurgonetkaSlot; companyId: number }, validatedCouponId?: string): PublicShippingRate[] =>
  (rates ?? []).filter(isCheckoutRate).filter((rate) => rate.active && shippingRateAvailable(rate, validatedCouponId) && (rate.carrier !== 'furgonetka' ||
    (connected !== undefined && rate.furgonetka?.services[connected.slot]?.companyId === connected.companyId))).map((rate) => ({
    id: rate.id,
    label: rate.label,
    amountCents: rate.amountCents,
    ...(rate.freeFromCents === undefined ? {} : { freeFromCents: rate.freeFromCents }),
    carrier: rate.carrier,
    pickupPoint: rate.pickupPoint,
    ...(rate.furgonetka === undefined ? {} : { furgonetka: { carrierCode: rate.furgonetka.carrierCode, carrierLabel: rate.furgonetka.carrierLabel, pointType: rate.furgonetka.pointType } }),
    ...(rate.deliveryEstimateDays === undefined ? {} : { deliveryEstimateDays: rate.deliveryEstimateDays }),
    ...(shippingRateDeliveryCountries(rate).every((country) => country === 'PL') ? {} : { deliveryCountries: [...shippingRateDeliveryCountries(rate)] }),
  }));

const PICKUP_POINT_CODE_PATTERN = /^[A-Z0-9]{4,12}$/;

export const normalizePickupPointCode = (code: string): string => code.trim().toUpperCase();

export const pickupPointCodeValid = (code: string): boolean =>
  PICKUP_POINT_CODE_PATTERN.test(normalizePickupPointCode(code));

export const pickupPointCodeSchema = z
  .string()
  .transform(normalizePickupPointCode)
  .pipe(z.string().regex(PICKUP_POINT_CODE_PATTERN, 'Parcel locker code must be 4–12 letters or digits'));

export const inpostGeowidgetPointSchema = z.object({
  name: z.string().trim().min(1),
  location_description: z.string().trim().nullish(),
  address: z.object({ line1: z.string().nullish(), line2: z.string().nullish() }).nullish(),
});

const storableOrDropped = (value: string): string | undefined => (storableText(value) ? value : undefined);

export const furgonetkaPointCodeSchema = z.string().refine((value) => storableText(value) && !/[\p{Cc}\p{Cf}]/u.test(value))
  .pipe(z.string().trim().min(1).max(100));

const inpostCheckoutPickupPointSchema = z.object({
  provider: z.literal('inpost'),
  code: pickupPointCodeSchema,
  name: z.string().trim().min(1).max(200).transform(storableOrDropped).optional(),
  address: z.string().trim().min(1).max(300).transform(storableOrDropped).optional(),
});

export const checkoutShippingInputSchema = z.object({
  rateId: z.string().trim().min(1).max(40),
  pickupPoint: z.discriminatedUnion('provider', [inpostCheckoutPickupPointSchema, z.object({
    provider: z.literal('furgonetka'), code: furgonetkaPointCodeSchema, pointId: furgonetkaPointCodeSchema.optional(),
  }).strict()]).optional(),
  phone: z.string().trim().max(40).optional(),
});

export type CheckoutShippingInput = z.input<typeof checkoutShippingInputSchema>;

const inpostStoredPointSchema = z.object({
  provider: z.literal('inpost'),
  code: z.string().min(1),
  name: z.string().nullable(),
  address: z.string().nullable(),
  verified: z.literal(false).optional(),
});

const furgonetkaStoredPointSchema = inpostStoredPointSchema.extend({
  provider: z.literal('furgonetka'), carrierCode: furgonetkaCarrierCodeSchema, code: furgonetkaPointCodeSchema,
  name: z.string().max(200).refine(storableText).nullable(), address: z.string().max(300).refine(storableText).nullable(),
});
const dpdStoredPointSchema = inpostStoredPointSchema.extend({ provider: z.literal('dpd') });
const storedPickupPointSchema = z.discriminatedUnion('provider', [inpostStoredPointSchema, furgonetkaStoredPointSchema, dpdStoredPointSchema]);
const checkoutStoredPickupPointSchema = z.discriminatedUnion('provider', [inpostStoredPointSchema, furgonetkaStoredPointSchema]);

const shippingSelectionFields = {
  rateId: z.string().min(1),
  label: z.string().min(1),
  amountCents: z.number().int().nonnegative(),
  vatRatePercent: shippingVatRateSchema,
  carrier: storedShippingCarrierSchema,
  pickupPoint: storedPickupPointSchema.nullable(),
  furgonetka: furgonetkaSnapshotSchema.optional(),
};

const validFurgonetkaSnapshot = (shipping: z.output<z.ZodObject<typeof shippingSelectionFields>>): boolean => {
  const point = shipping.pickupPoint;
  if (shipping.carrier !== 'furgonetka') return shipping.furgonetka === undefined && point?.provider !== 'furgonetka';
  const service = shipping.furgonetka;
  if (service === undefined) return false;
  return service.pointType === undefined ? point === null : point?.provider === 'furgonetka' && point.carrierCode === service.carrierCode
    && (point.verified !== false || (point.name === null && point.address === null));
};

export const checkoutShippingSnapshotFieldsSchema = z.object({
  ...shippingSelectionFields,
  allowedCountries: z.array(z.string().length(2)).min(1),
  phone: z.string().refine((phone) => normalizeLockerPhone(phone) === phone, 'Phone must be a canonical Polish number').optional(),
});

const validCheckoutSnapshot = (shipping: z.output<typeof checkoutShippingSnapshotFieldsSchema>): boolean =>
  validFurgonetkaSnapshot(shipping) && (shipping.carrier !== 'furgonetka' || shipping.phone !== undefined);

export const checkoutShippingSnapshotSchema = checkoutShippingSnapshotFieldsSchema.refine(validCheckoutSnapshot, 'Invalid shipping service snapshot');
export const newCheckoutShippingSnapshotSchema = checkoutShippingSnapshotFieldsSchema.extend({
  carrier: shippingCarrierSchema,
  pickupPoint: checkoutStoredPickupPointSchema.nullable(),
}).refine(validCheckoutSnapshot, 'Invalid shipping service snapshot');

export type CheckoutShippingSnapshot = z.infer<typeof checkoutShippingSnapshotSchema>;
export type NewCheckoutShippingSnapshot = z.infer<typeof newCheckoutShippingSnapshotSchema>;

export type CheckoutShippingSelection = NewCheckoutShippingSnapshot & {
  baseAmountCents?: number;
  deliveryEstimateDays?: { min: number; max: number };
};

export const SHIPPING_FIELD_MAX_LENGTH = { name: 200, line1: 300, line2: 300, postalCode: 30, city: 120, phone: 40 } as const;

const shippingAddressSchema = z.object({
  name: z.string().max(SHIPPING_FIELD_MAX_LENGTH.name),
  line1: z.string().max(SHIPPING_FIELD_MAX_LENGTH.line1),
  line2: z.string().max(SHIPPING_FIELD_MAX_LENGTH.line2).nullable(),
  postalCode: z.string().max(SHIPPING_FIELD_MAX_LENGTH.postalCode),
  city: z.string().max(SHIPPING_FIELD_MAX_LENGTH.city),
  country: z.string().length(2),
});

export const orderShippingFieldsSchema = z.object({
  ...shippingSelectionFields,
  address: shippingAddressSchema,
  phone: z.string().max(SHIPPING_FIELD_MAX_LENGTH.phone).nullable(),
  corrections: z.array(z.object({
    field: z.enum(['phone', 'recipient_name', 'address', 'pickup_point']),
    from: z.string().nullable(),
    to: z.string(),
    at: z.string().datetime(),
    byUserId: z.string().min(1),
    byEmail: z.string().nullable(),
  })).max(50).optional(),
});

export const orderShippingSchema = orderShippingFieldsSchema.refine(validFurgonetkaSnapshot, 'Invalid order shipping service');

export type OrderShipping = z.infer<typeof orderShippingSchema>;

export const isDpdShipping = (shipping: Pick<OrderShipping, 'carrier' | 'pickupPoint'> | null | undefined): boolean =>
  shipping?.carrier === 'dpd' || shipping?.pickupPoint?.provider === 'dpd';

export const fulfilmentStatusSchema = z.enum(['to_pack', 'shipped']);

export type FulfilmentStatus = z.infer<typeof fulfilmentStatusSchema>;

export interface CollectedShipping {
  name: string | null;
  phone: string | null;
  address: {
    line1: string | null;
    line2: string | null;
    postalCode: string | null;
    city: string | null;
    country: string | null;
    state: string | null;
  };
}

export const SIMULATED_SHIPPING_DETAILS: CollectedShipping = {
  name: 'Simulated Buyer',
  phone: '+48500000000',
  address: { line1: 'Example Street 1', line2: null, postalCode: '00-001', city: 'Warsaw', country: 'PL', state: null },
};

const SIMULATED_FOREIGN_SHIPPING_DETAILS = {
  name: 'Simulated Buyer',
  phone: '+442079460000',
  address: { line1: 'Sample Road 1', line2: null, postalCode: '10000', city: 'Sample City', state: null },
};

export const simulatedShippingDetails = (allowedCountries: readonly string[]): CollectedShipping => {
  if (allowedCountries.includes('PL')) return { ...SIMULATED_SHIPPING_DETAILS, address: { ...SIMULATED_SHIPPING_DETAILS.address } };
  return {
    ...SIMULATED_FOREIGN_SHIPPING_DETAILS,
    address: { ...SIMULATED_FOREIGN_SHIPPING_DETAILS.address, country: allowedCountries[0] ?? null },
  };
};

export const resolveCheckoutShipping = (
  products: Array<{ deliveryMethod?: DeliveryMethod | undefined }>,
  rates: StoredShippingRate[] | null | undefined,
  input: z.output<typeof checkoutShippingInputSchema> | undefined,
  productsTotalCents: number,
  slot?: FurgonetkaSlot,
  validatedCouponId?: string,
): Result<CheckoutShippingSelection | null, AppError> => {
  const required = products.some(needsShipping);
  if (!required) {
    return input === undefined ? ok(null) : err(validation('Shipping is not available for the selected products'));
  }
  if (input === undefined) return err(appError('shipping_required', 'Choose a delivery option before checkout'));
  const rate = (rates ?? []).filter(isCheckoutRate).find((candidate) => candidate.id === input.rateId && candidate.active && shippingRateAvailable(candidate, validatedCouponId));
  if (rate === undefined) return err(validation('The selected delivery option is not available'));
  if (rate.pickupPoint === 'none' && input.pickupPoint !== undefined) {
    return err(validation('The selected delivery option does not use a pickup point'));
  }
  if (rate.pickupPoint !== 'none' && input.pickupPoint === undefined) {
    return err(validation(rate.pickupPoint === 'inpost_locker'
      ? 'Choose a parcel locker for the selected delivery option'
      : 'Choose a pickup point for the selected delivery option'));
  }
  const point = input.pickupPoint;
  if (point !== undefined && point.provider !== (rate.carrier === 'furgonetka' ? 'furgonetka' : 'inpost')) {
    return err(validation('The pickup point does not match the selected delivery option'));
  }
  const config = rate.furgonetka;
  const binding = slot === undefined ? undefined : config?.services[slot];
  const furgonetka = config === undefined || binding === undefined ? undefined : {
    ...binding, carrierCode: config.carrierCode, carrierLabel: config.carrierLabel,
    ...(config.pointType === undefined ? {} : { pointType: config.pointType }),
  };
  if (rate.carrier === 'furgonetka' && furgonetka === undefined) return err(validation('The selected delivery option is not available in this mode'));
  const needsPhone = rateNeedsPolishMobile(rate);
  const phone = needsPhone ? normalizeLockerPhone(input.phone ?? '') : null;
  if (needsPhone && phone === null) {
    return err(appError('locker_phone_invalid', rate.carrier === 'inpost' ? 'InPost deliveries need a Polish mobile number (9 digits, optional +48)'
      : 'Furgonetka deliveries need a Polish phone number (9 digits, optional +48)'));
  }
  const amountCents = effectiveShippingCents(rate, productsTotalCents);
  return ok({
    ...(phone === null ? {} : { phone }),
    rateId: rate.id,
    label: rate.label,
    amountCents,
    ...(amountCents === rate.amountCents ? {} : { baseAmountCents: rate.amountCents }),
    vatRatePercent: rate.vatRatePercent,
    carrier: rate.carrier,
    ...(furgonetka === undefined ? {} : { furgonetka }),
    pickupPoint: point === undefined ? null : point.provider === 'inpost' ? {
      provider: 'inpost', code: point.code, name: point.name ?? null, address: point.address ?? null,
    } : furgonetka === undefined ? null : {
      provider: 'furgonetka', carrierCode: furgonetka.carrierCode, code: point.code, name: null, address: null, verified: false,
    },
    allowedCountries: [...shippingRateDeliveryCountries(rate)],
    ...(rate.deliveryEstimateDays === undefined ? {} : { deliveryEstimateDays: rate.deliveryEstimateDays }),
  });
};

const truncate = (value: string, maxLength: number): string => {
  if (value.length <= maxLength) return value;
  const cut = value.slice(0, maxLength);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
};

export const PICKUP_POINT_REJECTION_REASONS = ['not_found', 'not_usable', 'not_operating'] as const;

const pickupPointRejectionReasonSchema = z.enum(PICKUP_POINT_REJECTION_REASONS);

export type PickupPointRejectionReason = z.infer<typeof pickupPointRejectionReasonSchema>;

export const PICKUP_POINT_REJECTION_MESSAGES: Readonly<Record<PickupPointRejectionReason, string>> = {
  not_found: 'No InPost parcel locker has this code',
  not_usable: 'This InPost point cannot hold parcels for collection',
  not_operating: 'This InPost parcel locker is not operating',
};

const pickupPointRejected = (reason: PickupPointRejectionReason): AppError =>
  validation(PICKUP_POINT_REJECTION_MESSAGES[reason], { pickupPointReason: reason });

const pickupPointRejectionDetailsSchema = z.object({ pickupPointReason: pickupPointRejectionReasonSchema });

export const pickupPointRejectionReason = (details: unknown): PickupPointRejectionReason | null => {
  const parsed = pickupPointRejectionDetailsSchema.safeParse(details);
  return parsed.success ? parsed.data.pickupPointReason : null;
};

export interface InpostPoint {
  name: string;
  status: string;
  types: readonly string[];
  functions: readonly string[];
  locationDescription: string | null;
  address: { line1: string | null; line2: string | null } | null;
}

export type PickupPointLookup =
  | { kind: 'found'; point: InpostPoint }
  | { kind: 'not_found' }
  | { kind: 'unavailable' };

const INPOST_OPERATING_STATUS = 'Operating';
const INPOST_REFUSED_STATUSES: ReadonlySet<string> = new Set(['NonOperating', 'Disabled', 'Removed']);
const INPOST_COLLECT_FUNCTION = 'parcel_collect';
const INPOST_LOCKER_TYPE = 'parcel_locker';

export const inpostPointRejection = (
  point: Pick<InpostPoint, 'status' | 'types' | 'functions'>,
): Exclude<PickupPointRejectionReason, 'not_found'> | null => {
  if (point.status !== INPOST_OPERATING_STATUS) return 'not_operating';
  return point.types.includes(INPOST_LOCKER_TYPE) && point.functions.includes(INPOST_COLLECT_FUNCTION) ? null : 'not_usable';
};

const withKnownPointStatus = (lookup: PickupPointLookup): PickupPointLookup =>
  lookup.kind === 'found' && lookup.point.status !== INPOST_OPERATING_STATUS && !INPOST_REFUSED_STATUSES.has(lookup.point.status)
    ? { kind: 'unavailable' }
    : lookup;

const PICKUP_POINT_NAME_MAX_LENGTH = 200;
const PICKUP_POINT_ADDRESS_MAX_LENGTH = 300;

const presentText = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
};

export interface PickupPointDetails {
  code: string;
  name: string | null;
  address: string | null;
}

export const pickupPointDetails = (point: Pick<InpostPoint, 'name' | 'locationDescription' | 'address'>): PickupPointDetails => {
  const name = presentText(point.locationDescription);
  const address = [point.address?.line1, point.address?.line2]
    .map(presentText)
    .filter((line): line is string => line !== null)
    .join(', ');
  return {
    code: normalizePickupPointCode(point.name),
    name: name === null ? null : truncate(name, PICKUP_POINT_NAME_MAX_LENGTH),
    address: address === '' ? null : truncate(address, PICKUP_POINT_ADDRESS_MAX_LENGTH),
  };
};

export const applyPickupPointLookup = (
  selection: CheckoutShippingSelection,
  lookup: PickupPointLookup,
): Result<CheckoutShippingSelection, AppError> => {
  const requested = selection.pickupPoint;
  if (requested?.provider !== 'inpost') return ok(selection);
  const known = withKnownPointStatus(lookup);
  switch (known.kind) {
    case 'not_found':
      return err(pickupPointRejected('not_found'));
    case 'unavailable':
      return ok({ ...selection, pickupPoint: { ...requested, verified: false } });
    case 'found': {
      const rejection = inpostPointRejection(known.point);
      if (rejection !== null) return err(pickupPointRejected(rejection));
      return ok({ ...selection, pickupPoint: { provider: 'inpost', ...pickupPointDetails(known.point) } });
    }
  }
};

export const parcelLockerLookupSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('found'),
    code: z.string(),
    name: z.string().nullable(),
    address: z.string().nullable(),
    usable: z.boolean(),
    reason: pickupPointRejectionReasonSchema.exclude(['not_found']).nullable(),
  }),
  z.object({ status: z.literal('not_found') }),
  z.object({ status: z.literal('unavailable') }),
]);

export type ParcelLockerLookup = z.infer<typeof parcelLockerLookupSchema>;

export const parcelLockerLookupView = (lookup: PickupPointLookup): ParcelLockerLookup => {
  const known = withKnownPointStatus(lookup);
  if (known.kind !== 'found') return { status: known.kind };
  const reason = inpostPointRejection(known.point);
  return { status: 'found', ...pickupPointDetails(known.point), usable: reason === null, reason };
};

export const hasActiveParcelLockerRate = (rates: StoredShippingRate[] | null | undefined): boolean =>
  (rates ?? []).some((rate) => isCheckoutRate(rate) && rate.active && rate.pickupPoint === 'inpost_locker' && shippingRateAvailable(rate));

const cityWithRegion = (city: string, state: string | null | undefined): string => {
  const base = city.trim();
  const region = state?.trim() ?? '';
  if (region === '') return city;
  if (base === '') return region;
  const normalizedBase = base.toLowerCase();
  const normalizedRegion = region.toLowerCase();
  if (normalizedBase === normalizedRegion || normalizedBase.endsWith(`, ${normalizedRegion}`)) return city;
  return `${base}, ${region}`;
};

export const orderShippingFrom = (
  snapshot: CheckoutShippingSnapshot,
  collected: CollectedShipping | null | undefined,
): Result<OrderShipping, AppError> => {
  if (isDpdShipping(snapshot)) return err(validation('DPD delivery is read-only'));
  const country = collected?.address.country?.toUpperCase() ?? null;
  if (collected == null || country === null || !snapshot.allowedCountries.includes(country) || ((snapshot.carrier !== 'other' || snapshot.pickupPoint !== null) && country !== 'PL')) {
    return err(validation('Checkout shipping address is missing or outside the allowed countries'));
  }
  return ok({
    rateId: snapshot.rateId,
    label: snapshot.label,
    amountCents: snapshot.amountCents,
    vatRatePercent: snapshot.vatRatePercent,
    carrier: snapshot.carrier,
    pickupPoint: snapshot.pickupPoint,
    ...(snapshot.furgonetka === undefined ? {} : { furgonetka: snapshot.furgonetka }),
    address: {
      name: truncate(collected.name ?? '', SHIPPING_FIELD_MAX_LENGTH.name),
      line1: truncate(collected.address.line1 ?? '', SHIPPING_FIELD_MAX_LENGTH.line1),
      line2: collected.address.line2 === null || collected.address.line2 === '' ? null : truncate(collected.address.line2, SHIPPING_FIELD_MAX_LENGTH.line2),
      postalCode: truncate(collected.address.postalCode ?? '', SHIPPING_FIELD_MAX_LENGTH.postalCode),
      city: truncate(cityWithRegion(collected.address.city ?? '', country === 'PL' ? null : collected.address.state), SHIPPING_FIELD_MAX_LENGTH.city),
      country,
    },
    phone: snapshot.phone ?? (collected.phone === null ? null : truncate(collected.phone, SHIPPING_FIELD_MAX_LENGTH.phone)),
  });
};
