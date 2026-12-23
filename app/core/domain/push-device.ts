import { z } from 'zod';

import { languageOrDefault, type Language } from './language.js';
import { pushNotificationCopy as englishCopy } from './push-notification-copy.en.js';
import { pushNotificationCopy as polishCopy } from './push-notification-copy.pl.js';

export const PUSH_DEVICES_PER_USER_TENANT_MAX = 20;

export const pushDeviceTokenSchema = z.string().regex(/^[0-9a-fA-F]{64,200}$/).transform((token) => token.toLowerCase());

export const pushDevicePlatformSchema = z.enum(['ios']);

export const pushDeviceEnvironmentSchema = z.enum(['sandbox', 'production']);

export const pushDeviceBundleIdSchema = z.string().max(155).regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/);

export const registerPushDeviceInputSchema = z.object({
  token: pushDeviceTokenSchema,
  platform: pushDevicePlatformSchema,
  environment: pushDeviceEnvironmentSchema,
  bundleId: pushDeviceBundleIdSchema,
  tenantId: z.string().min(1).optional(),
}).strict();

export const removePushDeviceInputSchema = z.object({ token: pushDeviceTokenSchema }).strict();

export type RegisterPushDeviceInput = z.output<typeof registerPushDeviceInputSchema>;

export type PushDeviceEnvironment = z.output<typeof pushDeviceEnvironmentSchema>;

export interface PushDevice {
  token: string;
  userId: string;
  tenantId: string;
  platform: z.output<typeof pushDevicePlatformSchema>;
  environment: PushDeviceEnvironment;
  bundleId: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface OrderPaidPushPayload {
  aps: {
    alert: { title: string; body: string };
    sound: 'default';
  };
  together: {
    kind: 'order_paid';
    tenantId: string;
    orderId: string;
  };
}

const copyByLanguage: Readonly<Record<Language, typeof englishCopy>> = { en: englishCopy, pl: polishCopy };

export const orderPaidPushPayload = (input: {
  tenantId: string;
  orderId: string;
  buyer: string;
  amountCents: number;
  currency: string;
  language: string;
}): OrderPaidPushPayload => {
  const language = languageOrDefault(input.language);
  const amount = new Intl.NumberFormat(language === 'pl' ? 'pl-PL' : 'en-GB', { style: 'currency', currency: input.currency })
    .format(input.amountCents / 100);
  return {
    aps: {
      alert: { title: copyByLanguage[language].orderPaidTitle, body: `${input.buyer} · ${amount}` },
      sound: 'default',
    },
    together: { kind: 'order_paid', tenantId: input.tenantId, orderId: input.orderId },
  };
};
