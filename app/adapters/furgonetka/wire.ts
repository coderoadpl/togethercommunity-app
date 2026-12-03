import { furgonetkaTrackingStateSchema } from '#core/domain/furgonetka-fulfilment.js';
import { z } from 'zod';
import { furgonetkaPackageIdSchema, furgonetkaPackageStateSchema, furgonetkaRegulationSchema, furgonetkaSendingCodeSchema } from '#core/domain/furgonetka-fulfilment.js';
import { trackingNumberSchema } from '#core/domain/index.js';
import { furgonetkaCarrierCodeSchema, furgonetkaCompanyIdSchema, furgonetkaServiceSchema, furgonetkaTokensSchema } from '#core/domain/furgonetka.js';

export const oauthGrantSchema = z.object({
  access_token: furgonetkaTokensSchema.shape.accessToken,
  refresh_token: furgonetkaTokensSchema.shape.refreshToken,
  token_type: z.string().regex(/^bearer$/i),
  expires_in: z.number().int().positive().max(31_536_000),
}).transform(({ access_token: accessToken, refresh_token: refreshToken, expires_in: expiresIn }) => ({ accessToken, refreshToken, expiresIn }));
export const companiesSchema = z.object({ companies: z.array(z.object({ company_id: furgonetkaCompanyIdSchema, actual: z.boolean() })).max(500) });
export const servicesSchema = z.object({ services: z.array(z.object({
  id: furgonetkaServiceSchema.shape.serviceId,
  service: furgonetkaCarrierCodeSchema,
  name: furgonetkaServiceSchema.shape.carrierLabel,
  owner: furgonetkaServiceSchema.shape.owner,
  configuration: furgonetkaServiceSchema.shape.configuration.optional(),
})).max(1000) });
export const mapClientSchema = z.object({
  uuid: z.string().uuid(), apiKey: z.string().max(4096).regex(/^[\x21-\x7e]+$/),
});
export const mapClientsSchema = z.object({ clients: z.array(z.object({
  uuid: z.string().uuid(), urls: z.array(z.string().max(2048)).max(50), status: z.enum(['active', 'pending_revoke', 'blocked']),
})).max(100) });

const pointText = z.string().nullish();
export const pointsSchema = z.object({ points: z.array(z.object({
  point_id: pointText, code: pointText, name: pointText, service: pointText, service_type: pointText,
  active: z.boolean().nullish(), is_delivery_point: z.boolean().nullish(),
  is_send_point: z.boolean().nullish(), digital_label: z.boolean().nullish(),
  address: z.object({ street: pointText, postcode: pointText, city: pointText, country_code: pointText }).nullish(),
})).max(30) });

export const quotePricesSchema = z.object({ services_prices: z.array(z.object({
  service_id: furgonetkaCompanyIdSchema.nullish(), available: z.boolean().optional(),
  calculation_pending_in_background: z.unknown(),
  pricing: z.object({ price_gross: z.number().finite().nullish() }).nullish(),
})).max(100) });


const packageId = z.union([furgonetkaPackageIdSchema, z.number().int().safe().positive().transform(String)]);
export const orderCommandIdSchema = z.object({ uuid: z.string().uuid() });
export const orderResultSchema = orderCommandIdSchema.extend({
  status: z.enum(['queueing', 'running', 'successful', 'partial_success', 'error']),
  successfully_ordered_packages: z.array(packageId).max(100).nullish(),
});
const nullableText = z.string().trim().max(300).nullish();
const draftPartySchema = z.object({
  name: nullableText, company: nullableText, street: nullableText, postcode: nullableText, city: nullableText,
  country_code: nullableText, email: nullableText, phone: nullableText, point: nullableText,
  county: nullableText, building_number: nullableText, flat_number: nullableText,
  point_data: z.object({ code: nullableText }).nullish(),
  phone_number_data: z.object({ prefix: nullableText, phone_number: nullableText, country_code: nullableText }).nullish(),
});
export const draftParcelSchema = z.object({
  type: z.literal('package'), height: z.number().positive().int(), width: z.number().positive().int(),
  depth: z.number().positive().int(), weight: z.number().positive().finite(), quantity: z.literal(1).nullish(), description: nullableText,
});
export const packageDetailsSchema = z.object({
  package_id: packageId, service_id: furgonetkaCompanyIdSchema.nullish(),
  user_reference_number: z.string().max(256).nullish(), datetime_add: z.string().nullish(),
  state: furgonetkaPackageStateSchema.nullish().catch(null),
  pickup: draftPartySchema.nullish().catch(null), receiver: draftPartySchema.nullish().catch(null),
  additional_services: z.unknown(),
  pricing: z.object({ price_gross: z.number().finite().nullish() }).nullish(),
  parcels: z.array(z.object({ package_no: trackingNumberSchema.regex(/^[A-Za-z0-9 _-]+$/).nullish().catch(null) }).passthrough()).max(100).nullish(),
  digital_label: z.array(z.object({ type: z.string(), value: z.string().max(4096).nullish() })).max(100).nullish(),
}).transform((row) => {
  const codes = row.digital_label?.filter(({ type }) => type === 'code') ?? [];
  const code = furgonetkaSendingCodeSchema.safeParse({ code: codes.length === 1 ? codes[0]?.value : null });
  return { ...row, sendingCode: code.success ? code.data.code : null };
});
export const packagesSchema = z.object({ packages: z.array(packageDetailsSchema).max(50) });
export const packageRegulationsSchema = z.object({ servicesRegulation: z.array(furgonetkaRegulationSchema.shape.service).max(30) });
export const regulationsSchema = z.object({ regulations: z.array(z.object({
  service: furgonetkaRegulationSchema.shape.service, version: furgonetkaRegulationSchema.shape.version,
  accepted: z.boolean().nullish(), marketing: z.boolean().optional(),
  name: z.unknown(), content: z.unknown(), documents: z.unknown(), datetime: z.unknown(),
})).max(300) });
export const regulationDocumentsSchema = z.array(z.object({
  name: furgonetkaRegulationSchema.shape.documents.element.shape.name,
  url: furgonetkaRegulationSchema.shape.documents.element.shape.url,
  additional_content: furgonetkaRegulationSchema.shape.documents.element.shape.additionalContent.nullish(),
})).max(30).transform((documents) => documents.map(({ name, url, additional_content }) => ({ name, url, additionalContent: additional_content ?? null })));

export const packageTrackingSchema = z.object({ parcels: z.record(z.string().max(100), z.object({
  tracking: z.array(z.object({
    state: furgonetkaTrackingStateSchema, datetime: z.string().datetime({ offset: true }),
  }).nullable().catch(null)).max(1000),
})).refine((parcels) => Object.keys(parcels).length <= 100) });
