import { err, ok, shippingRatesSchema, validation, type AppError, type Result, type ShippingRate, type StoredShippingRate } from '#core/domain/index.js';
import type { FurgonetkaSlot } from '#core/domain/furgonetka.js';
import type { FurgonetkaServiceCheck } from '../furgonetka-ports.js';

const bindingsOf = (rates: readonly StoredShippingRate[]) => rates.flatMap((rate) => {
  const config = rate.furgonetka;
  if (!rate.active || config === undefined) return [];
  return (['sandbox', 'production'] as const).flatMap((slot) => {
    const binding = config.services[slot];
    return binding === undefined ? [] : [{ rateId: rate.id, slot, binding: { ...binding, carrierCode: config.carrierCode, carrierLabel: config.carrierLabel } }];
  });
});
const keyOf = (slot: FurgonetkaSlot, binding: Parameters<FurgonetkaServiceCheck['service']>[2][number]) =>
  JSON.stringify([slot, binding.serviceId, binding.companyId, binding.carrierCode]);

const rateBindingKey = (entry: ReturnType<typeof bindingsOf>[number]) => JSON.stringify([entry.rateId, keyOf(entry.slot, entry.binding)]);

export const newFurgonetkaRateBindings = (rates: readonly ShippingRate[], current: readonly StoredShippingRate[] = []) => {
  const existing = new Set(bindingsOf(current).map(rateBindingKey));
  return bindingsOf(rates).filter((entry) => !existing.has(rateBindingKey(entry)));
};

export const verifyFurgonetkaRateBindings = async (
  tenantId: string, requested: ReturnType<typeof bindingsOf>, directory: FurgonetkaServiceCheck | undefined,
): Promise<Result<FurgonetkaServiceCheck, AppError>> => {
  const verified = new Set<string>();
  for (const slot of ['sandbox', 'production'] as const) {
    const bindings = requested.filter((entry) => entry.slot === slot).map((entry) => entry.binding);
    if (bindings.length === 0) continue;
    if (directory === undefined) return err(validation('Furgonetka delivery is not configured'));
    const available = await directory.service(tenantId, slot, bindings);
    if (!available.ok) return available;
    for (const binding of bindings) verified.add(keyOf(slot, binding));
  }
  return ok({ service: async (id, slot, bindings) => id === tenantId && bindings.every((binding) => verified.has(keyOf(slot, binding)))
    ? ok(undefined) : err(validation('The Furgonetka delivery option changed since it was checked')) });
};

export const preflightFurgonetkaProposals = async (
  tenantId: string, proposals: ReadonlyArray<{ operation: string; input: Readonly<Record<string, unknown>> }>, directory: FurgonetkaServiceCheck | undefined,
): Promise<Result<FurgonetkaServiceCheck, AppError>> => {
  const rates: ShippingRate[] = [];
  for (const proposal of proposals) {
    if (proposal.operation !== 'settings.update' || proposal.input.shippingRates === undefined) continue;
    const parsed = shippingRatesSchema.safeParse(proposal.input.shippingRates);
    if (!parsed.success) return err(validation('Invalid proposed delivery options'));
    rates.push(...parsed.data);
  }
  return verifyFurgonetkaRateBindings(tenantId, bindingsOf(rates), directory);
};
