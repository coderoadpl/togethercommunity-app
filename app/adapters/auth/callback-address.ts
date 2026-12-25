import { createAuthMiddleware } from 'better-auth/api';
import { z } from 'zod';

const addressSchema = z.string().optional().catch(undefined);
const callbackAddressesSchema = z.object({
  callbackURL: addressSchema,
  newUserCallbackURL: addressSchema,
  errorCallbackURL: addressSchema,
});

const CONTROL_CHARACTER = /\p{Cc}/u;
const IGNORED_BY_URL_PARSER = /^[\0- ]+|(?<![\0- ])[\0- ]+$|[\t\n\r]/gu;
const LONE_SURROGATE = /\p{Surrogate}/gu;
const UNSAFE_IN_LOCATION = /[^!-~]|"/gu;

const isHttpAddress = (address: string): boolean =>
  URL.canParse(address) && /^https?:$/u.test(new URL(address).protocol);

const isRefusedByOriginCheck = (address: string): boolean =>
  !isHttpAddress(address) && (!address.startsWith('/') || CONTROL_CHARACTER.test(address));

export const encodedForLocation = (address: string): string =>
  address.replace(LONE_SURROGATE, '\ufffd').replace(UNSAFE_IN_LOCATION, encodeURIComponent);

export const locationSafeAddress = (address: string): string =>
  isRefusedByOriginCheck(address)
    ? address
    : encodedForLocation(address.replace(IGNORED_BY_URL_PARSER, ''));

const reencodedAddresses = (input: unknown): Record<string, string> | null => {
  const parsed = callbackAddressesSchema.safeParse(input);
  if (!parsed.success) return null;
  const changed = Object.entries(parsed.data).flatMap(([name, address]) => {
    const safe = address === undefined ? address : locationSafeAddress(address);
    return safe === undefined || safe === address ? [] : [[name, safe] as const];
  });
  return changed.length === 0 ? null : Object.fromEntries(changed);
};

export const callbackAddressEncoding = () => ({
  id: 'callback-address-encoding',
  hooks: {
    before: [{
      matcher: (context: { query?: unknown; body?: unknown }) =>
        reencodedAddresses(context.query) !== null || reencodedAddresses(context.body) !== null,
      handler: createAuthMiddleware(async (ctx) => {
        const query = reencodedAddresses(ctx.query);
        const body = reencodedAddresses(ctx.body);
        return { context: { ...(query === null ? {} : { query }), ...(body === null ? {} : { body }) } };
      }),
    }],
  },
});
