import { z } from 'zod';

import { normalizeCheckoutReturnOrigin } from './checkout-return.js';

export const storefrontModeSchema = z.enum(['builtin', 'external']);
export type StorefrontMode = z.infer<typeof storefrontModeSchema>;

export const storefrontSettingSchema = z.object({
  mode: storefrontModeSchema,
  externalOrigin: z.string().url().nullable(),
});
export type StorefrontSetting = z.infer<typeof storefrontSettingSchema>;

export const STOREFRONT_EXTERNAL_ORIGIN_MESSAGE =
  'The external storefront address must be a public https origin such as https://shop.example.com, with no path, query, fragment, credentials, port, wildcard, IP address or local host name';

const LOCAL_SUFFIXES = ['localhost', 'local', 'localdomain', 'internal', 'lan', 'home.arpa'];

const isLocalHostname = (hostname: string): boolean =>
  LOCAL_SUFFIXES.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`));

const lastLabelOf = (hostname: string): string => hostname.slice(hostname.lastIndexOf('.') + 1);

const isHostReadAsIpAddress = (hostname: string): boolean =>
  hostname.startsWith('[') || /^\d+$/u.test(lastLabelOf(hostname));

const writtenAuthorityOf = (value: string): string =>
  /^[a-z][a-z\d+.-]*:[/\\]{2}([^/\\?#]*)/iu.exec(value.trim())?.[1] ?? '';

const writesPort = (value: string): boolean => {
  const authority = writtenAuthorityOf(value);
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  return host.slice(host.lastIndexOf(']') + 1).includes(':');
};

export const normalizeStorefrontExternalOrigin = (value: string): string | null => {
  if (writesPort(value)) return null;
  const origin = normalizeCheckoutReturnOrigin(value);
  if (origin === null) return null;
  const url = new URL(origin);
  if (url.port !== '' || isHostReadAsIpAddress(url.hostname) || isLocalHostname(url.hostname)) return null;
  return url.hostname.includes('.') ? origin : null;
};

const storefrontExternalOriginInputSchema = z.string().trim().nullable().transform((value, context) => {
  if (value === null || value === '') return null;
  const origin = normalizeStorefrontExternalOrigin(value);
  if (origin === null) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: STOREFRONT_EXTERNAL_ORIGIN_MESSAGE });
    return z.NEVER;
  }
  return origin;
});

export const storefrontSettingInputSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('builtin'), externalOrigin: z.null().optional() }).strict(),
  z.object({ mode: z.literal('external'), externalOrigin: storefrontExternalOriginInputSchema.optional() }).strict(),
]).transform((value): { mode: 'builtin'; externalOrigin: null } | { mode: 'external'; externalOrigin: string | null } =>
  value.mode === 'external' ? { mode: 'external', externalOrigin: value.externalOrigin ?? null } : { mode: 'builtin', externalOrigin: null });

export const storefrontExternalOrigin = (setting: StorefrontSetting | undefined): string | null =>
  setting?.mode === 'external' ? setting.externalOrigin : null;
