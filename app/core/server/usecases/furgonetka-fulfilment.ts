import { appError, err, integrationAuth, integrationNotConfigured, integrationUnavailable, notFound, ok, orderShipmentAllowed, validation, type AppError, type Result } from '#core/domain/index.js';
import type { FurgonetkaSlot } from '#core/domain/furgonetka.js';
import { buildFurgonetkaPackage, furgonetkaSendingAlias, furgonetkaGrossCentsSchema, furgonetkaConfirmationSchema, furgonetkaQuoteBindingSchema, furgonetkaQuoteInputSchema, type FurgonetkaPackagePayload, type FurgonetkaLabelFormat, type FurgonetkaQuoteBinding } from '#core/domain/furgonetka-fulfilment.js';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { FurgonetkaAccount, FurgonetkaFailure, FurgonetkaQuoteProvider, FurgonetkaQuoteSigner } from '../furgonetka-ports.js';
import type { FurgonetkaShipmentRepository } from '../furgonetka-shipment-ports.js';
import type { Clock, OrderDetailRepository } from '../ports.js';
import { withFurgonetkaReadAccount, type FurgonetkaSettingsDeps } from './furgonetka-settings.js';

const QUOTE_TTL_MS = 5 * 60_000;
const signatureMessage = (binding: FurgonetkaQuoteBinding, expiresAt: number, grossCents: number) =>
  JSON.stringify([binding.tenantId, binding.orderId, binding.slot, binding.companyId, binding.serviceId, binding.fingerprint, binding.format, expiresAt, grossCents, ...(binding.failedChargeUuid === undefined ? [] : [binding.failedChargeUuid])]);

const quoteHandle = (binding: FurgonetkaQuoteBinding, grossCents: number, now: number, signer: FurgonetkaQuoteSigner) => {
  const expiresAt = now + QUOTE_TTL_MS;
  return { grossCents, expiresAt: new Date(expiresAt).toISOString(), handle: `${expiresAt}.${grossCents}.${signer.sign(signatureMessage(binding, expiresAt, grossCents))}` };
};

export const confirmFurgonetkaQuote = (handle: string, binding: FurgonetkaQuoteBinding, currentGrossCents: number, now: number, signer: FurgonetkaQuoteSigner): Result<void, AppError> => {
  const reQuote = () => err(appError('conflict', 'The Furgonetka quote expired or changed. Request a fresh quote.'));
  if (!furgonetkaConfirmationSchema.safeParse(handle).success) return reQuote();
  const [expiry, price, signature] = handle.split('.');
  const expiresAt = Number(expiry);
  const grossCents = Number(price);
  if (signature === undefined || !Number.isFinite(now) || expiresAt <= now || expiresAt > now + QUOTE_TTL_MS
    || !furgonetkaGrossCentsSchema.safeParse(grossCents).success || grossCents !== currentGrossCents
    || !signer.verify(signatureMessage(binding, expiresAt, grossCents), signature)) return reQuote();
  return ok(undefined);
};

export const furgonetkaQuoteError = (failure: FurgonetkaFailure) => failure === 'denied' ? validation('Furgonetka rejected the shipment details; check the sender, receiver, parcel and label mode')
  : failure === 'unauthorized' ? integrationAuth('Reconnect Furgonetka in Studio.') : integrationUnavailable('Furgonetka did not confirm a quote.');

export type FurgonetkaQuoteDeps = { orderDetails: Pick<OrderDetailRepository, 'findById'>; settings: FurgonetkaSettingsDeps; shipments: Pick<FurgonetkaShipmentRepository, 'findByOrder'>; provider: FurgonetkaQuoteProvider; signer: FurgonetkaQuoteSigner; clock: Clock };

export const furgonetkaSlotFor = (order: { mode: string; provider: string }): FurgonetkaSlot =>
  order.mode === 'test' || order.provider === 'simulated' ? 'sandbox' : 'production';

export const priceFurgonetkaPackage = async (slot: FurgonetkaSlot, account: FurgonetkaAccount,
  { payload, format, carrierCode }: { payload: FurgonetkaPackagePayload; format: FurgonetkaLabelFormat; carrierCode: string },
  provider: FurgonetkaQuoteProvider) => {
  const sendingPoint = payload.pickup.point;
  if (sendingPoint !== undefined && !furgonetkaSendingAlias(sendingPoint)) {
    const supported = await provider.sendingPoint(slot, account, { carrierCode, code: sendingPoint, digital: format === 'digital' });
    if (!supported.ok) return supported;
    if (!supported.value) return ok(err(validation('The sending point does not support this carrier or label mode', { field: 'sendingPoint' })));
  }
  const validated = await provider.validatePackage(slot, account, payload);
  if (!validated.ok) return validated;
  const price = await provider.calculateGrossCents(slot, account, payload);
  if (!price.ok) return price;
  const parsed = furgonetkaGrossCentsSchema.safeParse(price.value);
  return ok(parsed.success ? ok(parsed.data) : err(integrationUnavailable('Furgonetka did not return an available price for this service.')));
};

export const quoteFurgonetkaShipment = async (ctx: Ctx, input: unknown, deps: FurgonetkaQuoteDeps) => {
  const tenant = authorizeTenant(ctx, 'order:write');
  if (!tenant.ok) return tenant;
  const parsed = furgonetkaQuoteInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid Furgonetka quote request'));
  const order = await deps.orderDetails.findById(tenant.value, parsed.data.orderId);
  if (order === null) return err(notFound('Order was not found'));
  const eligible = orderShipmentAllowed(order);
  if (!eligible.ok) return eligible;
  const service = order.shipping?.furgonetka;
  if (order.shipping?.carrier !== 'furgonetka' || service === undefined) return err(validation('This order does not use a Furgonetka delivery option', { field: 'shipping' }));
  const slot = furgonetkaSlotFor(order);
  const charge = (await deps.shipments.findByOrder(tenant.value, order.id))?.charge;
  return withFurgonetkaReadAccount(tenant.value, slot, service.companyId, deps.settings, async (account, defaults) => {
    if (defaults === null) return ok(err(integrationNotConfigured('Configure the Furgonetka sender and parcel defaults in Studio.')));
    const built = buildFurgonetkaPackage(order, defaults, parsed.data);
    if (!built.ok) return ok(built);
    const { payload, format } = built.value;
    const price = await priceFurgonetkaPackage(slot, account, built.value, deps.provider);
    if (!price.ok) return price;
    if (!price.value.ok) return ok(price.value);
    const binding = furgonetkaQuoteBindingSchema.parse({ tenantId: tenant.value, orderId: order.id, slot, companyId: service.companyId,
      serviceId: service.serviceId, fingerprint: deps.signer.fingerprint(JSON.stringify(payload)), format,
      ...(charge?.failed === true ? { failedChargeUuid: charge.uuid } : {}) });
    return ok(ok(quoteHandle(binding, price.value.value, Date.parse(deps.clock.nowIso()), deps.signer)));
  }, furgonetkaQuoteError);
};
