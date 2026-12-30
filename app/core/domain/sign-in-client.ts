import { z } from 'zod';
import { parsedUrl } from './web-address.js';

import { stripTrailingDots } from './custom-domain.js';

const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const localSuffixes = ['localhost', 'local', 'internal', 'home.arpa'];

export const SIGN_IN_CLIENT_HOST_CHALLENGE_PREFIX = '_together-sign-in.';
const DNS_NAME_MAX_LENGTH = 253;
export const SIGN_IN_CLIENT_DNS_ACTIVATION_HOST_MAX_LENGTH = DNS_NAME_MAX_LENGTH - SIGN_IN_CLIENT_HOST_CHALLENGE_PREFIX.length;
export const signInClientHostChallengeName = (host: string): string => `${SIGN_IN_CLIENT_HOST_CHALLENGE_PREFIX}${host}`;
export const canCompleteSignInClientDnsActivation = (host: string): boolean =>
  signInClientHostChallengeName(host).length <= DNS_NAME_MAX_LENGTH;

export const signInClientHostSchema = z.string().max(DNS_NAME_MAX_LENGTH).refine((host) => {
  const labels = host.split('.');
  return labels.length >= 2
    && !/\.[0-9]+$/u.test(host)
    && labels.every((label) => dnsLabel.test(label) && !label.startsWith('xn--'))
    && !localSuffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
    && parsedUrl(`https://${host}/`)?.hostname === host;
}, 'Expected a canonical DNS hostname');

export const isSignInClientPlatformHost = (host: string, baseDomain: string): boolean => {
  const apex = baseDomain.toLowerCase().replace(/\.$/u, '');
  return host === apex || host.endsWith(`.${apex}`);
};

export interface SignInClientHostExclusions {
  baseDomain?: string;
  additionalPlatformHosts?: readonly (string | undefined)[];
}

export const isSignInClientHostExcluded = (host: string, exclusions: SignInClientHostExclusions): boolean =>
  (exclusions.baseDomain !== undefined && isSignInClientPlatformHost(host, exclusions.baseDomain))
  || exclusions.additionalPlatformHosts?.some((platformHost) => platformHost !== undefined && stripTrailingDots(platformHost.toLowerCase()) === host) === true;

const canonicalPathEscapes = (path: string): boolean => {
  if (/%(?![0-9A-F]{2})/u.test(path)) return false;
  for (const [escape] of path.matchAll(/%[0-9A-F]{2}/gu)) {
    const byte = Number.parseInt(escape.slice(1), 16);
    if (byte <= 32 || byte === 127 || /[A-Za-z0-9._~*\\-]/u.test(String.fromCharCode(byte))) return false;
  }
  return true;
};

export const signInClientRedirectUriSchema = z.string().max(2048).refine((uri) => {
  if (/[\s\p{Cc}\\*?#]/u.test(uri) || new TextEncoder().encode(uri).length > 2048) return false;
  const [, host, path] = /^https:\/\/([^/]+)(\/.*)$/u.exec(uri) ?? [];
  return host !== undefined && path !== undefined
    && signInClientHostSchema.safeParse(host).success
    && canonicalPathEscapes(path)
    && parsedUrl(uri)?.href === uri;
}, 'Expected a canonical HTTPS return address');

export const signInClientRedirectUrisSchema = z.array(signInClientRedirectUriSchema).min(1).max(5).refine((uris) => {
  const host = parsedUrl(uris[0] ?? '')?.hostname;
  return new Set(uris).size === uris.length && uris.every((uri) => parsedUrl(uri)?.hostname === host);
}, 'Expected distinct return addresses on one host');

export const signInClientIdSchema = z.string().regex(/^sc_[A-Za-z0-9_-]{22}$/u);
export const signInClientSecretSchema = z.string().regex(/^tc_sc_[A-Za-z0-9_-]{43}$/u);

export const signInClientNameSchema = z.string().trim().min(1).max(120).refine((name) => !/\p{Cc}/u.test(name));
export const signInClientHostProofMethodSchema = z.enum(['dns_txt', 'operator_attested']);
export const signInClientHostAttestationReasonSchema = z.string().max(500).trim().min(10);

const credentialVersionSchema = z.number().int().min(1).max(2_147_483_647);
const instant = z.string().datetime();

export const createSignInClientInputSchema = z.object({ name: signInClientNameSchema, redirectUris: signInClientRedirectUrisSchema }).strict();
export const rotateSignInClientSecretInputSchema = z.object({ expectedCredentialVersion: credentialVersionSchema }).strict();
export const listSignInClientsInputSchema = z.object({
  cursor: signInClientIdSchema.optional(),
  limit: z.number().int().min(1).max(100).default(50),
}).strict();

const publicClient = z.object({
  id: signInClientIdSchema,
  redirectHost: signInClientHostSchema,
  credentialVersion: credentialVersionSchema,
  createdAt: instant,
  updatedAt: instant,
  secretRotatedAt: instant.nullable(),
}).strict();

const registeredClient = publicClient.extend({
  name: signInClientNameSchema,
  redirectUris: signInClientRedirectUrisSchema,
  secretExpiresAt: instant,
  retiredAt: z.null(),
});

export const signInClientPublicSchema = z.discriminatedUnion('state', [
  registeredClient.extend({
    state: z.literal('pending_activation'),
    hostVerifiedAt: instant.nullable(),
    hostProofMethod: signInClientHostProofMethodSchema.optional(),
    activatedAt: z.null(),
  }),
  registeredClient.extend({
    state: z.literal('active'),
    hostVerifiedAt: instant,
    hostProofMethod: signInClientHostProofMethodSchema,
    activatedAt: instant,
  }),
  publicClient.extend({
    state: z.literal('retired'),
    name: z.null(),
    redirectUris: z.tuple([]),
    secretExpiresAt: z.null(),
    retiredAt: instant,
    hostVerifiedAt: z.null(),
    activatedAt: z.null(),
  }),
]).refine((client) => client.redirectUris.every((uri) => parsedUrl(uri)?.hostname === client.redirectHost))
  .refine((client) => client.state !== 'pending_activation'
    || (client.hostVerifiedAt === null) === (client.hostProofMethod === undefined));

export const signInClientCredentialSchema = z.object({
  client: signInClientPublicSchema,
  secret: signInClientSecretSchema,
}).strict().refine(({ client }) => client.state !== 'retired');

export const signInClientPageSchema = z.object({
  clients: z.array(signInClientPublicSchema).max(100),
  nextCursor: signInClientIdSchema.nullable(),
}).strict();

const signInClientEventFields = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  clientId: signInClientIdSchema,
  credentialVersion: credentialVersionSchema,
  occurredAt: instant,
}).strict();

export const signInClientDirectOwnerEventKindSchema = z.enum([
  'created', 'secret_rotated', 'retired', 'activation_requested', 'host_verified',
]);

const platformOwnerEvent = signInClientEventFields.extend({
  actorKind: z.literal('platform_owner'),
  actorUserId: z.string().min(1).nullable(),
});

export const signInClientEventSchema = z.discriminatedUnion('kind', [
  signInClientEventFields.extend({
    kind: signInClientDirectOwnerEventKindSchema,
    actorKind: z.literal('direct_owner'),
    actorUserId: z.string().min(1).nullable().optional(),
    detail: z.null().optional(),
  }),
  platformOwnerEvent.extend({
    kind: z.enum(['activation_rejected', 'activated']),
    detail: z.null().optional(),
  }),
  platformOwnerEvent.extend({
    kind: z.literal('host_attested'),
    detail: signInClientHostAttestationReasonSchema,
  }),
]);

const preapprovedPairSchema = z.tuple([
  z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u),
  signInClientHostSchema,
]);

export const signInClientHostsSchema = z.string().default('').transform((raw, ctx) => {
  const allowed = new Map<string, Set<string>>();
  if (raw === '') return allowed;
  for (const entry of raw.split(',')) {
    const pair = preapprovedPairSchema.safeParse(entry.split('='));
    if (!pair.success || allowed.get(pair.data[0])?.has(pair.data[1]) === true) {
      ctx.addIssue({ code: 'custom', message: 'Expected distinct workspace=hostname pairs' });
      return z.NEVER;
    }
    const [tenantId, host] = pair.data;
    const hosts = allowed.get(tenantId) ?? new Set<string>();
    hosts.add(host);
    allowed.set(tenantId, hosts);
  }
  return allowed;
});

export type SignInClientHosts = ReadonlyMap<string, ReadonlySet<string>>;
export type CreateSignInClientInput = z.input<typeof createSignInClientInputSchema>;
export type RotateSignInClientSecretInput = z.infer<typeof rotateSignInClientSecretInputSchema>;
export type ListSignInClientsInput = z.input<typeof listSignInClientsInputSchema>;
export type SignInClientHostProofMethod = z.infer<typeof signInClientHostProofMethodSchema>;
export type SignInClientDirectOwnerEventKind = z.infer<typeof signInClientDirectOwnerEventKindSchema>;
export type SignInClientPublic = z.infer<typeof signInClientPublicSchema>;
export type SignInClientCredential = z.infer<typeof signInClientCredentialSchema>;
export type SignInClientPage = z.infer<typeof signInClientPageSchema>;
export type SignInClientEvent = z.infer<typeof signInClientEventSchema>;
