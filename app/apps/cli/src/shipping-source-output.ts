import { z } from 'zod';

import {
  err,
  FURGONETKA_CONFIG_GROUP,
  furgonetkaSourceErrorDetailsSchema,
  SHIPPING_CONFIG_GROUP,
  shippingSourceErrorDetailsSchema,
  type AppError,
  type FurgonetkaSourceChange,
  type Result,
  type ShippingSourceChange,
} from '#core/domain/index.js';

import { paymentSourceChangeText } from './payment-source-output.js';

const shippingGroupSchema = z.object({ group: z.literal(SHIPPING_CONFIG_GROUP) }).passthrough();
const furgonetkaGroupSchema = z.object({ group: z.literal(FURGONETKA_CONFIG_GROUP) }).passthrough();

const namesShippingGroup = (raw: unknown): boolean => shippingGroupSchema.safeParse(raw).success;
const namesFurgonetkaGroup = (raw: unknown): boolean => furgonetkaGroupSchema.safeParse(raw).success;

export const withShippingSourceReason = <T>(result: Result<T, AppError>, json: boolean): Result<T, AppError> => {
  if (json || result.ok) return result;
  const parsed = shippingSourceErrorDetailsSchema.safeParse(result.error.details);
  return parsed.success ? err({ ...result.error, message: `${result.error.message} (${parsed.data.reason})` }) : result;
};

export const withFurgonetkaSourceReason = <T>(result: Result<T, AppError>, json: boolean): Result<T, AppError> => {
  if (json || result.ok) return result;
  const parsed = furgonetkaSourceErrorDetailsSchema.safeParse(result.error.details);
  return parsed.success ? err({ ...result.error, message: `${result.error.message} (${parsed.data.reason})` }) : result;
};

const shippingSourceChangeText = (value: ShippingSourceChange): string =>
  value.changed ? 'shipping source switched' : 'shipping source already in force';

const furgonetkaSourceChangeText = (value: FurgonetkaSourceChange): string =>
  value.changed ? 'Furgonetka source switched' : 'Furgonetka source already in force';

export const configSourceChangeText = (raw: unknown) =>
  namesFurgonetkaGroup(raw)
    ? furgonetkaSourceChangeText
    : namesShippingGroup(raw)
      ? shippingSourceChangeText
      : paymentSourceChangeText;
