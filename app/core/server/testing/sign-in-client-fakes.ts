import { err, isSignInClientHostExcluded, ok, type SignInClientDirectOwnerEventKind, type SignInClientEvent, type SignInClientPublic } from '#core/domain/index.js';

import type { SignInClientMutation, SignInClientRepository } from '../ports.js';

export const createInMemorySignInClientRepository = (options: { baseDomain?: string; verifiedHosts?: ReadonlySet<string> } = {}) => {
  const stored = new Map<string, { tenantId: string; publicClient: SignInClientPublic; secretHash: string | null }>();
  const reserved = new Set<string>();
  const events: SignInClientEvent[] = [];

  const find = (tenantId: string, id: string) => {
    const row = stored.get(id);
    return row?.tenantId === tenantId ? row : undefined;
  };

  const transitionAt = (client: SignInClientPublic, at: string) => {
    const requested = Date.parse(at);
    const effective = Math.max(requested, Date.parse(client.updatedAt));
    return { at: new Date(effective).toISOString(), shiftMs: effective - requested };
  };

  const record = (tenantId: string, client: SignInClientPublic, kind: SignInClientDirectOwnerEventKind, stamp: SignInClientMutation) => {
    events.push({
      id: stamp.eventId, tenantId, clientId: client.id, kind, actorKind: 'direct_owner',
      credentialVersion: client.credentialVersion, occurredAt: stamp.at,
    });
  };

  const repo: SignInClientRepository = {
    create: async (tenantId, input) => {
      if (reserved.has(input.redirectHost) || options.verifiedHosts?.has(input.redirectHost) === true
        || isSignInClientHostExcluded(input.redirectHost, options)) {
        return err('host_unavailable');
      }
      if (stored.has(input.id)) throw new Error('Duplicate sign-in client ID');
      const publicClient: SignInClientPublic = {
        id: input.id, state: 'pending_activation', name: input.name, redirectHost: input.redirectHost,
        redirectUris: [...input.redirectUris], credentialVersion: 1, secretExpiresAt: input.secretExpiresAt,
        createdAt: input.at, updatedAt: input.at, secretRotatedAt: null, retiredAt: null, hostVerifiedAt: null, activatedAt: null,
      };
      reserved.add(input.redirectHost);
      stored.set(input.id, { tenantId, publicClient, secretHash: input.secretHash });
      record(tenantId, publicClient, 'created', input);
      return ok(structuredClone(publicClient));
    },
    findById: async (tenantId, id) => structuredClone(find(tenantId, id)?.publicClient ?? null),
    list: async (tenantId, { cursor, limit }) => {
      const rows = [...stored.values()].filter((row) => row.tenantId === tenantId).map((row) => row.publicClient)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      const boundary = cursor === undefined ? 0 : rows.findIndex((row) => row.id === cursor) + 1;
      if (cursor !== undefined && boundary === 0) return { clients: [], nextCursor: null };
      const clients = rows.slice(boundary, boundary + limit);
      return { clients: structuredClone(clients), nextCursor: rows.length > boundary + limit ? clients.at(-1)?.id ?? null : null };
    },
    rotate: async (tenantId, id, input) => {
      const row = find(tenantId, id);
      if (row === undefined) return err('client_not_found');
      if (row.publicClient.state === 'retired') return err('client_retired');
      if (row.publicClient.credentialVersion !== input.expectedCredentialVersion) return err('credential_version_changed');
      const { at, shiftMs } = transitionAt(row.publicClient, input.at);
      const secretExpiresAt = new Date(Date.parse(input.secretExpiresAt) + shiftMs).toISOString();
      row.publicClient = {
        ...row.publicClient, secretExpiresAt, secretRotatedAt: at,
        updatedAt: at, credentialVersion: row.publicClient.credentialVersion + 1,
      };
      row.secretHash = input.secretHash;
      record(tenantId, row.publicClient, 'secret_rotated', { at, eventId: input.eventId });
      return ok(structuredClone(row.publicClient));
    },
    disable: async (tenantId, id, input) => {
      const row = find(tenantId, id);
      if (row === undefined) return err('client_not_found');
      if (row.publicClient.state === 'retired') return ok(structuredClone(row.publicClient));
      const { at } = transitionAt(row.publicClient, input.at);
      const { id: clientId, redirectHost, createdAt, secretRotatedAt, credentialVersion } = row.publicClient;
      row.publicClient = {
        id: clientId, redirectHost, createdAt, secretRotatedAt, state: 'retired', name: null, redirectUris: [], secretExpiresAt: null,
        retiredAt: at, hostVerifiedAt: null, activatedAt: null, updatedAt: at, credentialVersion: credentialVersion + 1,
      };
      row.secretHash = null;
      record(tenantId, row.publicClient, 'retired', { at, eventId: input.eventId });
      return ok(structuredClone(row.publicClient));
    },
  };
  return {
    repo,
    events: (): readonly SignInClientEvent[] => structuredClone(events),
    storedHash: (tenantId: string, id: string) => find(tenantId, id)?.secretHash ?? null,
  };
};
