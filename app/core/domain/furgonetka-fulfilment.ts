import { z } from 'zod';
import { parsedUrl } from './web-address.js';
import { furgonetkaCompanyIdSchema, furgonetkaDefaultsSchema, furgonetkaSlotSchema, type FurgonetkaDefaults } from './furgonetka.js';
import type { OrderListItem } from './commerce.js';
import { validation, type AppError } from './errors.js';
import { err, ok, type Result } from './result.js';
import { normalizeShipxPhone } from './shipping.js';
import { storableText } from './storable-text.js';

export const shipmentProviderSchema = z.enum(['inpost_shipx', 'furgonetka']);
export type ShipmentProvider = z.infer<typeof shipmentProviderSchema>;

const furgonetkaLabelFormatSchema = z.enum(['pdf_a6', 'zpl', 'digital']);
export type FurgonetkaLabelFormat = z.infer<typeof furgonetkaLabelFormatSchema>;

export const furgonetkaGrossCentsSchema = z.number().int().safe().nonnegative();
const fingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const furgonetkaQuoteBindingSchema = z.object({
  tenantId: z.string().min(1), orderId: z.string().min(1), slot: furgonetkaSlotSchema,
  companyId: furgonetkaCompanyIdSchema, serviceId: furgonetkaCompanyIdSchema,
  fingerprint: fingerprintSchema, format: furgonetkaLabelFormatSchema, failedChargeUuid: z.string().uuid().optional(),
}).strict();
export type FurgonetkaQuoteBinding = z.infer<typeof furgonetkaQuoteBindingSchema>;

export const furgonetkaStageIntentSchema = z.object({
  reference: z.string().regex(/^[A-Za-z0-9_-]{22,25}$/),
  serviceId: furgonetkaCompanyIdSchema,
  fingerprint: fingerprintSchema, format: furgonetkaLabelFormatSchema,
}).strict();
export type FurgonetkaStageIntent = z.infer<typeof furgonetkaStageIntentSchema>;

export const furgonetkaChargeIntentSchema = z.object({
  uuid: z.string().uuid(), grossCents: furgonetkaGrossCentsSchema, failed: z.literal(true).optional(),
}).strict();
export type FurgonetkaChargeIntent = z.infer<typeof furgonetkaChargeIntentSchema>;
export const furgonetkaPackageIdSchema = z.string().regex(/^[1-9][0-9]{0,19}$/);

const packageHintSchema = z.union([furgonetkaPackageIdSchema, z.number().int().safe().positive().transform(String)]);
const notificationCode = z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/).optional().catch(undefined);
export const furgonetkaWebhookPayloadSchema = z.object({
  package_id: packageHintSchema.optional().catch(undefined), packageId: packageHintSchema.optional().catch(undefined),
  status: notificationCode, state: notificationCode, tracking_state: notificationCode, event: notificationCode,
  event_id: z.union([z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/), z.number().int().safe().transform(String)]).optional().catch(undefined), event_ts: z.string().datetime({ offset: true }).optional().catch(undefined),
});
export const furgonetkaWebhookCapabilitySchema = z.string().regex(/^[a-f0-9]{64}$/);

export const furgonetkaPackageStateSchema = z.enum(['waiting', 'queued', 'ordered', 'cancelled', 'tracking', 'storage', 'auction']);
export type FurgonetkaPackageState = z.infer<typeof furgonetkaPackageStateSchema>;

export const furgonetkaTrackingStateSchema = z.enum([
  'waiting', 'ordered', 'collect-problem', 'collected', 'transit', 'delivery', 'delivery-problem', 'delivered',
  'unexpected-situation', 'canceled', 'returned', 'ready-for-transport', 'waiting-for-receiver',
]);
const furgonetkaTrackingObservationSchema = z.object({
  trackingState: furgonetkaTrackingStateSchema, trackingObservedAt: z.string().datetime({ offset: true }),
});
export type FurgonetkaTrackingObservation = z.infer<typeof furgonetkaTrackingObservationSchema>;

export const furgonetkaQuoteInputSchema = z.object({
  orderId: z.string().min(1),
  parcel: furgonetkaDefaultsSchema.shape.parcel.partial().strict().optional(),
  format: furgonetkaLabelFormatSchema.optional(),
  receiverCompany: z.string().trim().min(2).max(150).refine(storableText).optional(),
}).strict();

export const furgonetkaOrderInputSchema = furgonetkaQuoteInputSchema.pick({ orderId: true });
export const furgonetkaConfirmationSchema = z.string().regex(/^\d{13}\.\d{1,16}\.[a-f0-9]{64}$/);
export const furgonetkaBuyInputSchema = furgonetkaQuoteInputSchema.extend({
  confirmation: furgonetkaConfirmationSchema, markShipped: z.boolean().optional(),
});
export const furgonetkaRefreshInputSchema = furgonetkaOrderInputSchema.extend({
  markShipped: z.boolean().optional(), reconcilePackageId: furgonetkaPackageIdSchema.optional(),
}).refine(({ markShipped, reconcilePackageId }) => !markShipped || reconcilePackageId === undefined);
export const furgonetkaConsentInputSchema = furgonetkaOrderInputSchema.extend({ consent: fingerprintSchema });
export const furgonetkaQuoteSchema = z.object({ grossCents: furgonetkaGrossCentsSchema, expiresAt: z.string().datetime(), handle: furgonetkaConfirmationSchema });
export const furgonetkaRegulationSchema = z.object({
  service: z.string().regex(/^[a-z0-9_]{1,80}$/), version: z.number().int().safe().nonnegative(),
  datetime: z.string().datetime({ offset: true }).nullable(), name: z.string().min(1).max(300),
  content: z.string().max(50_000).nullable(), documents: z.array(z.object({
    name: z.string().min(1).max(300), url: z.string().url().max(2048).refine((value) => {
      const url = parsedUrl(value);
      if (url === null) return false;
      return url.protocol === 'https:' && url.username === '' && url.password === '';
    }), additionalContent: z.string().max(10_000).nullable(),
  })).max(30),
});
export type FurgonetkaRegulation = z.infer<typeof furgonetkaRegulationSchema>;
const regulationVersionSchema = furgonetkaRegulationSchema.pick({ service: true, version: true });
export type FurgonetkaRegulationVersion = z.infer<typeof regulationVersionSchema>;
export const furgonetkaConsentIntentSchema = z.object({
  actorUserId: z.string().min(1), generation: z.string().min(1), token: z.string().min(1),
  requestedAt: z.string().datetime({ offset: true }), terms: z.array(regulationVersionSchema).min(1).max(30),
}).strict();
export type FurgonetkaConsentIntent = z.infer<typeof furgonetkaConsentIntentSchema>;

export const furgonetkaPackageWithinStageWindow = (addedAt: string | null, attemptedAt: string): boolean => {
  const attempted = Date.parse(attemptedAt);
  const added = Date.parse(addedAt ?? '');
  return added >= attempted - 60_000 && added <= attempted + 5 * 60_000;
};
export const furgonetkaShipmentViewSchema = z.object({
  state: z.enum(['none', 'staging', 'reconciliation_required', 'staged', 'regulations_required', 'charge_pending', 'charge_failed', 'bought']),
  packageId: furgonetkaPackageIdSchema.nullable(), format: furgonetkaLabelFormatSchema.nullable(),
  trackingNumber: z.string().nullable(), ...furgonetkaTrackingObservationSchema.partial().shape, regulations: z.array(furgonetkaRegulationSchema).optional(), consent: fingerprintSchema.optional(),
});
export type FurgonetkaShipmentView = z.infer<typeof furgonetkaShipmentViewSchema>;
export const furgonetkaSendingCodeSchema = z.object({ code: z.string().min(1).max(80).regex(/^[A-Za-z0-9 _-]+$/).nullable() });

interface FurgonetkaParty {
  name?: string;
  company?: string;
  email: string;
  phone: string;
  country_code: 'PL';
  point?: string;
  street?: string;
  postcode?: string;
  city?: string;
}

export interface FurgonetkaPackagePayload {
  service_id: number;
  pickup: FurgonetkaParty;
  receiver: FurgonetkaParty;
  parcels: [{ type: 'package'; quantity: 1; height: number; width: number; depth: number; weight: number; description?: string }];
  additional_services?: { digital_label: true };
}

type QuoteInput = z.infer<typeof furgonetkaQuoteInputSchema>;
type QuoteOrder = Pick<OrderListItem, 'memberEmail' | 'shipping'>;
const sendingAliases = new Set(['inpost', 'dpd', 'dhl', 'fedex', 'ups']);
const requiredContents = new Set(['dhl', 'fedex', 'poczta', 'allegro']);
const pointAddressOptional = new Set(['inpost', 'orlen']);
const contactLimit = (carrier: string, sender: boolean) => {
  if (carrier === 'ups') return 30;
  return (carrier === 'poczta' || carrier === 'dhl' || (!sender && carrier === 'ambro')) ? 60 : 90;
};
const companyLimit = (carrier: string) => {
  if (carrier === 'fedex') return 150;
  if (carrier === 'poczta' || carrier === 'orlen' || carrier === 'ups') return 30;
  return carrier === 'dhl' || carrier === 'ambro' ? 60 : 80;
};
const text = (max: number, min = 1) => z.string().trim().min(min).max(max).refine((value) => storableText(value) && !/[\p{Cc}\p{Cf}]/u.test(value));
const addressSchema = z.object({ street: text(240), postcode: z.string().trim().regex(/^\d{2}-\d{3}$/), city: text(128) });
const emailSchema = z.string().trim().email().max(254);
const name = (value: string, carrier: string, sender: boolean) => text(contactLimit(carrier, sender), 6).refine((value) => value.split(/\s+/).filter((word) => word.length >= 2).length >= 2).safeParse(value);
const validDimension = (value: number) => Number.isSafeInteger(value) && value > 0;
const inputError = (field: string, reason: string) => err(validation(reason, { field }));
export const furgonetkaSendingAlias = (value: string) => value === 'any_apm' || value === 'any_parcel_shop';

export const buildFurgonetkaPackage = (order: QuoteOrder, defaults: FurgonetkaDefaults, input: QuoteInput): Result<{ payload: FurgonetkaPackagePayload; format: FurgonetkaLabelFormat; carrierCode: string }, AppError> => {
  const shipping = order.shipping;
  const binding = shipping?.furgonetka;
  if (shipping?.carrier !== 'furgonetka' || binding === undefined) return inputError('shipping', 'This order does not use a Furgonetka delivery option');
  const { carrierCode, serviceId } = binding;
  const point = shipping.pickupPoint;
  if (point !== null && (point.provider !== 'furgonetka' || point.carrierCode !== carrierCode || point.verified === false)) {
    return inputError('pickupPoint', 'Verify the receiver point before requesting a quote');
  }
  const format = input.format ?? (defaults.labelMode === 'digital' ? 'digital' : defaults.printFormat);
  const sendingPoint = defaults.sendingPoints[carrierCode] ?? null;
  if (sendingPoint !== null && furgonetkaSendingAlias(sendingPoint) && !sendingAliases.has(carrierCode)) return inputError('sendingPoint', 'Choose a literal sending point for this carrier');
  const { sender } = defaults;
  const senderName = name(sender.name, carrierCode, true);
  const senderCompany = sender.company === undefined ? null : text(companyLimit(carrierCode), 2).safeParse(sender.company);
  const senderAddress = addressSchema.safeParse(sender);
  const senderEmail = emailSchema.safeParse(sender.email);
  const senderPhone = normalizeShipxPhone(sender.phone);
  if (!senderName.success || senderCompany?.success === false || !senderAddress.success || !senderEmail.success || senderPhone === null) {
    return inputError('sender', 'Check the sender name, company, contact information and address in Studio');
  }
  const receiverName = name(shipping.address.name, carrierCode, false);
  const receiverCompany = input.receiverCompany === undefined ? null : text(companyLimit(carrierCode), 2).safeParse(input.receiverCompany);
  const receiverEmail = emailSchema.safeParse(order.memberEmail);
  const receiverPhone = normalizeShipxPhone(shipping.phone ?? '');
  if (receiverCompany?.success === false || (carrierCode === 'dpd' && point !== null && receiverCompany === null)) return inputError('receiverCompany', 'Enter a valid recipient company for this service');
  if (!receiverName.success && receiverCompany === null) return inputError('receiverName', 'Enter the recipient’s full name or company');
  if (!receiverEmail.success) return inputError('receiverEmail', 'The recipient email address is invalid');
  if (receiverPhone === null) return inputError('receiverPhone', 'Enter a valid Polish recipient phone number');
  if (shipping.address.country !== 'PL') return inputError('receiverAddress', 'The delivery country must be Poland');
  const receiverAddress = addressSchema.safeParse({
    street: [shipping.address.line1.trim(), shipping.address.line2?.trim()].filter(Boolean).join(' '),
    city: shipping.address.city, postcode: shipping.address.postalCode,
  });
  const requiresAddress = point === null || !pointAddressOptional.has(carrierCode);
  if (requiresAddress && (!receiverAddress.success || shipping.address.line1.trim() === '')) return inputError('receiverAddress', 'Enter the recipient street, city and Polish postcode');
  const parcel = {
    lengthCm: input.parcel?.lengthCm ?? defaults.parcel.lengthCm,
    widthCm: input.parcel?.widthCm ?? defaults.parcel.widthCm,
    heightCm: input.parcel?.heightCm ?? defaults.parcel.heightCm,
    weightKg: input.parcel?.weightKg ?? defaults.parcel.weightKg,
    contents: input.parcel?.contents ?? defaults.parcel.contents,
  };
  if (![parcel.lengthCm, parcel.widthCm, parcel.heightCm].every(validDimension)) return inputError('parcel', 'Enter positive whole centimetres for the parcel dimensions');
  const description = parcel.contents;
  const contentsLimit = carrierCode === 'dhl' ? 30 : carrierCode === 'ups' || carrierCode === 'allegro' ? 50 : 100;
  const contents = description === undefined ? null : text(contentsLimit, 2).safeParse(description);
  if (contents?.success === false || (contents === null && requiredContents.has(carrierCode))) return inputError('contents', 'Enter valid parcel contents for this carrier');
  const pickup: FurgonetkaParty = {
    name: senderName.data, ...(senderCompany?.success === true ? { company: senderCompany.data } : {}),
    email: senderEmail.data, phone: senderPhone, country_code: 'PL', ...senderAddress.data,
    ...(sendingPoint === null ? {} : { point: sendingPoint }),
  };
  const receiver: FurgonetkaParty = {
    ...(receiverName.success ? { name: receiverName.data } : {}), ...(receiverCompany?.success === true ? { company: receiverCompany.data } : {}),
    email: receiverEmail.data, phone: receiverPhone, country_code: 'PL',
    ...(point === null ? {} : { point: point.code }), ...(requiresAddress && receiverAddress.success ? receiverAddress.data : {}),
  };
  return ok({ format, carrierCode, payload: {
    service_id: serviceId, pickup, receiver,
    parcels: [{ type: 'package', quantity: 1, width: parcel.widthCm, depth: parcel.lengthCm, height: parcel.heightCm, weight: parcel.weightKg,
      ...(contents?.success === true ? { description: contents.data } : {}) }],
    ...(format === 'digital' ? { additional_services: { digital_label: true } } : {}),
  } });
};
