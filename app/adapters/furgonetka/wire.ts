import { z } from 'zod';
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
