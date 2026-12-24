import { createAuthMiddleware } from 'better-auth/api';
import { z } from 'zod';

const callbackAddressesSchema = z.object({
  callbackURL: z.string(),
  newUserCallbackURL: z.string(),
  errorCallbackURL: z.string(),
}).partial();

const ASCII_CONTROL_CHARACTER = /(?![\u0080-\u009f])\p{Cc}/u;
const LONE_SURROGATE = /\p{Surrogate}/gu;
const UNSAFE_IN_LOCATION = /[^!-~]|"/gu;

const isRefusedAsRelativeAddress = (address: string): boolean =>
  address.startsWith('/') && ASCII_CONTROL_CHARACTER.test(address);

export const locationSafeAddress = (address: string): string =>
  isRefusedAsRelativeAddress(address)
    ? address
    : address.replace(LONE_SURROGATE, '\ufffd').replace(UNSAFE_IN_LOCATION, encodeURIComponent);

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
