import { and, asc, eq, gt, isNotNull, not, or, sql } from 'drizzle-orm';

import {
  err,
  ok,
  signInClientEventSchema,
  signInClientHostSchema,
  signInClientPublicSchema,
  type Result,
  type SignInClientDirectOwnerEventKind,
  type SignInClientEvent,
  type SignInClientHosts,
} from '#core/domain/index.js';
import type { Clock, SignInClientMutation, SignInClientRepository } from '#core/server/index.js';
import { isRecentSessionAuthentication } from '#core/server/session-authentication.js';
import {
  hostChallengeExpiresAt,
  type SignInClientActivationRefusal,
  type SignInClientActivationRepository,
  type SignInClientDnsChallenge,
} from '#core/server/sign-in-client-activation-ports.js';

import type { Db } from './client.js';
import { retireOAuth2Client } from './oauth2.js';
import { createTenantAccessReader } from './repositories.js';
import { platformAuditEvents, signInClientEvents, signInClientHostReservations, signInClients, tenants } from './schema.js';
import { signInClientHostExclusion } from './sign-in-client-host-exclusion.js';
import { withoutBoundValues } from './without-bound-values.js';

const publicColumns = {
  id: signInClients.clientId,
  redirectHost: signInClients.redirectHost,
  name: signInClients.name,
  redirectUris: signInClients.redirectUris,
  state: signInClients.state,
  credentialVersion: signInClients.credentialVersion,
  secretExpiresAt: signInClients.secretExpiresAt,
  createdAt: signInClients.createdAt,
  updatedAt: signInClients.updatedAt,
  secretRotatedAt: signInClients.secretRotatedAt,
  hostVerifiedAt: signInClients.hostVerifiedAt,
  pendingHostVerifiedAt: signInClients.pendingHostVerifiedAt,
  hostProofMethod: signInClients.hostProofMethod,
  activatedAt: signInClients.activatedAt,
  retiredAt: signInClients.retiredAt,
};

type PublicRow = Pick<typeof signInClients.$inferSelect, Exclude<keyof typeof publicColumns, 'id'>> & { id: string };

const iso = (value: string): string => new Date(value).toISOString();
const nullableIso = (value: string | null): string | null => value === null ? null : iso(value);
const transitionTime = (requestedAt: number, updatedAt: string): number => Math.max(requestedAt, Date.parse(updatedAt));
const parsePublic = ({ hostProofMethod, pendingHostVerifiedAt, ...row }: PublicRow) => signInClientPublicSchema.parse({
  ...row,
  ...(row.state !== 'retired' && hostProofMethod !== null ? { hostProofMethod } : {}),
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
  secretExpiresAt: nullableIso(row.secretExpiresAt),
  secretRotatedAt: nullableIso(row.secretRotatedAt),
  hostVerifiedAt: row.state === 'retired' ? null : nullableIso(pendingHostVerifiedAt ?? row.hostVerifiedAt),
  activatedAt: row.state === 'retired' ? null : nullableIso(row.activatedAt),
  retiredAt: nullableIso(row.retiredAt),
});

const scopedClient = (tenantId: string, id: string) => and(eq(signInClients.tenantId, tenantId), eq(signInClients.clientId, id));

const appendEvent = async (
  db: Db,
  tenantId: string,
  clientId: string,
  kind: SignInClientDirectOwnerEventKind,
  credentialVersion: number,
  stamp: SignInClientMutation,
): Promise<void> => {
  await db.insert(signInClientEvents).values(signInClientEventSchema.parse({
    id: stamp.eventId, tenantId, clientId, kind, actorKind: 'direct_owner', credentialVersion, occurredAt: stamp.at,
  }));
};

const registryQuery = <T>(query: () => Promise<T>): Promise<T> =>
  withoutBoundValues('Sign-in client registry database operation failed', query);

export const createSignInClientRepository = (
  db: Db,
  baseDomain: string,
  additionalPlatformHosts: readonly (string | undefined)[] = [],
): SignInClientRepository & SignInClientActivationRepository => ({
  ...createActivationRepository(db, baseDomain, additionalPlatformHosts),
  create: async (tenantId, input) => {
    const excluded = signInClientHostExclusion(db, input.redirectHost, { baseDomain, additionalPlatformHosts });
    if (excluded === true) return err('host_unavailable');
    return registryQuery(() => db.transaction(async (tx) => {
      const [workspace] = await tx.select({ id: tenants.id, status: tenants.status })
        .from(tenants).where(eq(tenants.id, tenantId)).for('share');
      if (workspace?.status !== 'active') return err('workspace_unavailable');

      const reservation = tx.select({
        hostname: sql<string>`${input.redirectHost}`.as('hostname'),
        clientId: sql<string>`${input.id}`.as('client_id'),
        reservedAt: sql<string>`${input.at}::timestamptz`.as('reserved_at'),
      }).from(tenants).where(and(eq(tenants.id, tenantId), not(excluded)));
      const [reserved] = await tx.insert(signInClientHostReservations).select(reservation)
        .onConflictDoNothing({ target: signInClientHostReservations.hostname })
        .returning({ hostname: signInClientHostReservations.hostname });
      if (reserved === undefined) return err('host_unavailable');

      const [row] = await tx.insert(signInClients).values({
        clientId: input.id, tenantId, name: input.name, redirectUris: input.redirectUris, redirectHost: input.redirectHost,
        state: 'pending_activation', credentialVersion: 1, secretHash: input.secretHash, secretExpiresAt: input.secretExpiresAt,
        createdAt: input.at, updatedAt: input.at,
      }).returning(publicColumns);
      if (row === undefined) throw new Error('Sign-in client insert returned no row');
      await appendEvent(tx, tenantId, row.id, 'created', row.credentialVersion, input);
      return ok(parsePublic(row));
    }, { isolationLevel: 'read committed' }));
  },
  findById: async (tenantId, id) => registryQuery(async () => {
    const [row] = await db.select(publicColumns).from(signInClients).where(scopedClient(tenantId, id));
    return row === undefined ? null : parsePublic(row);
  }),
  list: async (tenantId, { cursor, limit }) => registryQuery(async () => {
    const [boundary] = cursor === undefined ? [] : await db.select({ createdAt: signInClients.createdAt, id: signInClients.clientId })
      .from(signInClients).where(scopedClient(tenantId, cursor));
    if (cursor !== undefined && boundary === undefined) return { clients: [], nextCursor: null };
    const after = boundary === undefined ? undefined : or(
      gt(signInClients.createdAt, boundary.createdAt),
      and(eq(signInClients.createdAt, boundary.createdAt), gt(signInClients.clientId, boundary.id)),
    );
    const rows = await db.select(publicColumns).from(signInClients)
      .where(and(eq(signInClients.tenantId, tenantId), after))
      .orderBy(asc(signInClients.createdAt), asc(signInClients.clientId)).limit(limit + 1);
    const clients = rows.slice(0, limit).map(parsePublic);
    return { clients, nextCursor: rows.length > limit ? clients.at(-1)?.id ?? null : null };
  }),
  rotate: async (tenantId, id, input) => registryQuery(() => db.transaction(async (tx) => {
    const scope = scopedClient(tenantId, id);
    const [locked] = await tx.select({ state: signInClients.state, version: signInClients.credentialVersion, updatedAt: signInClients.updatedAt })
      .from(signInClients).where(scope).for('update');
    if (locked === undefined) return err('client_not_found');
    if (locked.state === 'retired') return err('client_retired');
    if (locked.version !== input.expectedCredentialVersion) return err('credential_version_changed');

    const requestedAt = Date.parse(input.at);
    const effectiveAt = transitionTime(requestedAt, locked.updatedAt);
    const at = new Date(effectiveAt).toISOString();
    const secretExpiresAt = effectiveAt === requestedAt ? input.secretExpiresAt
      : new Date(Date.parse(input.secretExpiresAt) + (effectiveAt - requestedAt)).toISOString();
    const [row] = await tx.update(signInClients).set({
      secretHash: input.secretHash, secretExpiresAt, credentialVersion: locked.version + 1,
      secretRotatedAt: at, updatedAt: at,
    }).where(scope).returning(publicColumns);
    if (row === undefined) throw new Error('Locked sign-in client could not be rotated');
    await appendEvent(tx, tenantId, id, 'secret_rotated', row.credentialVersion, { at, eventId: input.eventId });
    return ok(parsePublic(row));
  }, { isolationLevel: 'read committed' })),
  disable: async (tenantId, id, input) => registryQuery(() => db.transaction(async (tx) => {
    const scope = scopedClient(tenantId, id);
    const [locked] = await tx.select(publicColumns).from(signInClients).where(scope).for('update');
    if (locked === undefined) return err('client_not_found');
    if (locked.state === 'retired') return ok(parsePublic(locked));

    const at = new Date(transitionTime(Date.parse(input.at), locked.updatedAt)).toISOString();
    const [row] = await tx.update(signInClients).set({
      state: 'retired', name: null, redirectUris: [], secretHash: null, secretExpiresAt: null,
      credentialVersion: locked.credentialVersion + 1, retiredAt: at, updatedAt: at,
      ...clearedHostProof, activatedAt: null, activatedByUserId: null,
    }).where(scope).returning(publicColumns);
    if (row === undefined) throw new Error('Locked sign-in client could not be retired');
    await retireOAuth2Client(tx, tenantId, id, at);
    await appendEvent(tx, tenantId, id, 'retired', row.credentialVersion, { at, eventId: input.eventId });
    return ok(parsePublic(row));
  }, { isolationLevel: 'read committed' })),
});

const clearedHostProof = {
  hostChallengeHash: null, hostChallengeExpiresAt: null, pendingHostVerifiedAt: null, hostVerifiedAt: null, hostProofMethod: null,
};

const pendingClientColumns = {
  ...publicColumns,
  hostChallengeHash: signInClients.hostChallengeHash,
  hostChallengeExpiresAt: signInClients.hostChallengeExpiresAt,
};

type PendingClient = PublicRow & Pick<typeof signInClients.$inferSelect, 'hostChallengeHash' | 'hostChallengeExpiresAt'>;
type ActivationStamp = SignInClientMutation & { actorUserId: string };
type PlatformStamp = ActivationStamp & { actorEmail: string; auditId: string; environment: string };
type Workspace = { id: string; status: 'active' | 'suspended' };

const transactionOptions = { isolationLevel: 'read committed' } as const;

type Locked<T> = (tx: Db, row: PendingClient, workspace: Workspace) => Promise<Result<T, SignInClientActivationRefusal>>;

const withPendingClient = <T>(
  db: Db, tenantId: string, id: string, run: Locked<T>,
): Promise<Result<T, SignInClientActivationRefusal>> => registryQuery(() => db.transaction(async (tx) => {
  const [workspace] = await tx.select({ id: tenants.id, status: tenants.status })
    .from(tenants).where(eq(tenants.id, tenantId)).for('share');
  if (workspace === undefined) return err('client_not_found');
  const [row] = await tx.select(pendingClientColumns).from(signInClients).where(scopedClient(tenantId, id)).for('update');
  if (row === undefined) return err('client_not_found');
  if (row.state !== 'pending_activation') return err('client_not_pending');
  return run(tx, row, workspace);
}, transactionOptions));

const challengeOf = (row: PendingClient, at: string): SignInClientDnsChallenge | null => {
  if (row.hostChallengeHash === null || row.hostChallengeExpiresAt === null
    || Date.parse(row.hostChallengeExpiresAt) <= Date.parse(at)) return null;
  return { redirectHost: row.redirectHost, challengeHash: row.hostChallengeHash, expiresAt: iso(row.hostChallengeExpiresAt) };
};

type CheckDns = (challenge: SignInClientDnsChallenge) => Promise<boolean>;
type DnsLookup = { challengeHash: string; matched: boolean } | null;

const verifyChallenge = (
  row: PendingClient, clock: Clock, lookup: DnsLookup,
): Result<string, 'challenge_expired' | 'host_control_lost'> => {
  const at = clock.nowIso();
  const challenge = challengeOf(row, at);
  if (challenge === null || lookup === null || lookup.challengeHash !== challenge.challengeHash) return err('challenge_expired');
  return lookup.matched ? ok(at) : err('host_control_lost');
};

const withDnsLookup = async <T>(
  db: Db, tenantId: string, id: string, clock: Clock, checkDns: CheckDns,
  prepare: Locked<PendingClient | null>, run: (lookup: DnsLookup) => Locked<T>,
): Promise<Result<T, SignInClientActivationRefusal>> => {
  const prepared = await withPendingClient(db, tenantId, id, prepare);
  if (!prepared.ok) return prepared;
  const challenge = prepared.value === null ? null : challengeOf(prepared.value, clock.nowIso());
  const lookup = challenge === null ? null : { challengeHash: challenge.challengeHash, matched: await checkDns(challenge) };
  return withPendingClient(db, tenantId, id, run(lookup));
};

type ActivationEvent =
  | { kind: 'activation_requested' | 'host_verified'; actorKind: 'direct_owner' }
  | { kind: 'activation_rejected' | 'activated'; actorKind: 'platform_owner' }
  | { kind: 'host_attested'; actorKind: 'platform_owner'; detail: string };

const updateActivation = async (
  tx: Db, tenantId: string, locked: PendingClient, input: ActivationStamp, event: ActivationEvent,
  update: (at: string) => Partial<typeof signInClients.$inferInsert>,
) => {
  const at = new Date(transitionTime(Date.parse(input.at), locked.updatedAt)).toISOString();
  const [row] = await tx.update(signInClients).set({ ...update(at), updatedAt: at })
    .where(scopedClient(tenantId, locked.id)).returning(publicColumns);
  if (row === undefined) throw new Error('Locked sign-in client could not be updated');
  const record: SignInClientEvent = signInClientEventSchema.parse({
    ...event, id: input.eventId, tenantId, clientId: locked.id, occurredAt: at,
    actorUserId: input.actorUserId, credentialVersion: row.credentialVersion,
  });
  await tx.insert(signInClientEvents).values(record);
  return parsePublic(row);
};

type ActivationAuditAction = 'sign-in-client:activate' | 'sign-in-client:reject' | 'sign-in-client:attest-host';

const auditActivation = async (
  tx: Db, tenantId: string, id: string, input: PlatformStamp, action: ActivationAuditAction, at: string, waived = false,
): Promise<void> => {
  await tx.insert(platformAuditEvents).values({
    id: input.auditId, action, actorUserId: input.actorUserId, actorEmail: input.actorEmail, environment: input.environment,
    status: 'succeeded', detail: JSON.stringify({ tenantId, clientId: id, ...(waived ? { selfApprovalWaived: true } : {}) }),
    durationMs: 0, createdAt: at,
  });
};

const wasAttestedSinceAuthentication = async (
  tx: Db, tenantId: string, row: PendingClient, actorUserId: string, authenticatedAt: string,
): Promise<boolean> => {
  if (row.pendingHostVerifiedAt === null) return true;
  if (Date.parse(authenticatedAt) > Date.parse(row.pendingHostVerifiedAt)) return false;
  const [attestation] = await tx.select({ id: signInClientEvents.id }).from(signInClientEvents).where(and(
    eq(signInClientEvents.tenantId, tenantId), eq(signInClientEvents.clientId, row.id),
    eq(signInClientEvents.kind, 'host_attested'), eq(signInClientEvents.occurredAt, row.pendingHostVerifiedAt),
    eq(signInClientEvents.actorUserId, actorUserId),
  )).limit(1);
  return attestation !== undefined;
};

const createActivationRepository = (
  db: Db, baseDomain: string, additionalPlatformHosts: readonly (string | undefined)[],
): SignInClientActivationRepository => {
  const validateActivationHost = async (
    tx: Db, workspace: Workspace, redirectHost: string, allowedHosts: SignInClientHosts,
  ): Promise<SignInClientActivationRefusal | null> => {
    if (workspace.status !== 'active') return 'workspace_unavailable';
    if (allowedHosts.get(workspace.id)?.has(redirectHost) !== true
      || !signInClientHostSchema.safeParse(redirectHost).success) return 'host_unavailable';
    const excluded = signInClientHostExclusion(tx, redirectHost, { baseDomain, additionalPlatformHosts });
    if (excluded === true) return 'host_unavailable';
    const [result] = await tx.select({ excluded }).from(tenants).where(eq(tenants.id, workspace.id));
    return result?.excluded === false ? null : 'host_unavailable';
  };

  const checkApproval = async (
    tx: Db, tenantId: string, row: PendingClient, workspace: Workspace,
    input: { allowedHosts: SignInClientHosts; actorUserId: string; selfApprovalAllowed: boolean },
  ): Promise<Result<boolean, SignInClientActivationRefusal>> => {
    const refusal = await validateActivationHost(tx, workspace, row.redirectHost, input.allowedHosts);
    if (refusal !== null) return err(refusal);
    const access = createTenantAccessReader(tx);
    const staffGrant = await access.findStaffGrant(input.actorUserId, { tenantId });
    const member = staffGrant === null ? await access.findMember(tenantId, input.actorUserId) : null;
    const selfApproval = staffGrant !== null || (member !== null && member.deletedAt === null);
    if (selfApproval && !input.selfApprovalAllowed) return err('self_approval_forbidden');
    if (row.pendingHostVerifiedAt === null || row.hostProofMethod === null) return err('host_not_verified');
    return ok(selfApproval);
  };

  return {
    findActivationTenant: (id) => registryQuery(async () => {
      const [row] = await db.select({ tenantId: signInClients.tenantId }).from(signInClients).where(eq(signInClients.clientId, id));
      return row?.tenantId ?? null;
    }),
    listPendingActivation: () => registryQuery(async () => {
      const rows = await db.select({ client: publicColumns, workspaceSlug: tenants.slug }).from(signInClients)
        .innerJoin(tenants, eq(tenants.id, signInClients.tenantId))
        .where(and(eq(signInClients.state, 'pending_activation'), isNotNull(signInClients.pendingHostVerifiedAt)))
        .orderBy(asc(signInClients.pendingHostVerifiedAt), asc(signInClients.clientId));
      return rows.flatMap(({ client, workspaceSlug }) => {
        const parsed = parsePublic(client);
        if (parsed.state !== 'pending_activation' || parsed.hostProofMethod === undefined) return [];
        const { id, redirectHost, name, redirectUris, hostProofMethod } = parsed;
        return [{ id, workspaceSlug, redirectHost, name, redirectUris, hostProofMethod }];
      });
    }),
    requestActivation: (tenantId, id, input) => withPendingClient(db, tenantId, id, async (tx, row, workspace) => {
      if (row.hostProofMethod === 'operator_attested') return err('client_not_pending');
      const refusal = await validateActivationHost(tx, workspace, row.redirectHost, input.allowedHosts);
      if (refusal !== null) return err(refusal);
      return ok(await updateActivation(tx, tenantId, row, input, { kind: 'activation_requested', actorKind: 'direct_owner' }, (at) => ({
        ...clearedHostProof, hostChallengeHash: input.challengeHash,
        hostChallengeExpiresAt: hostChallengeExpiresAt(at),
      })));
    }),
    checkActivation: (tenantId, id, input, checkDns) => withDnsLookup(db, tenantId, id, input.clock, checkDns,
      async (tx, row, workspace) => {
        const refusal = await validateActivationHost(tx, workspace, row.redirectHost, input.allowedHosts);
        return refusal === null ? ok(row) : err(refusal);
      },
      (lookup) => async (tx, row, workspace) => {
        const refusal = await validateActivationHost(tx, workspace, row.redirectHost, input.allowedHosts);
        if (refusal !== null) return err(refusal);
        const proof = verifyChallenge(row, input.clock, lookup);
        if (!proof.ok) return proof;
        return ok(await updateActivation(tx, tenantId, row, { ...input, at: proof.value }, {
          kind: 'host_verified', actorKind: 'direct_owner',
        }, (at) => ({ pendingHostVerifiedAt: at, hostProofMethod: 'dns_txt' })));
      }),
    attestHost: (tenantId, id, input) => withPendingClient(db, tenantId, id, async (tx, row, workspace) => {
      if (!input.attestationEnabled) return err('attestation_disabled');
      const refusal = await validateActivationHost(tx, workspace, row.redirectHost, input.allowedHosts);
      if (refusal !== null) return err(refusal);
      const client = await updateActivation(tx, tenantId, row, input, {
        kind: 'host_attested', actorKind: 'platform_owner', detail: input.reason,
      }, (at) => ({ ...clearedHostProof, pendingHostVerifiedAt: at, hostProofMethod: 'operator_attested' }));
      await auditActivation(tx, tenantId, id, input, 'sign-in-client:attest-host', client.updatedAt);
      return ok(client);
    }),
    approveActivation: (tenantId, id, input, checkDns) => withDnsLookup(db, tenantId, id, input.clock, checkDns,
      async (tx, row, workspace) => {
        const allowed = await checkApproval(tx, tenantId, row, workspace, input);
        return allowed.ok ? ok(row.hostProofMethod === 'dns_txt' ? row : null) : allowed;
      },
      (lookup) => async (tx, row, workspace) => {
        const allowed = await checkApproval(tx, tenantId, row, workspace, input);
        if (!allowed.ok) return allowed;
        const selfApproval = allowed.value;
        const { pendingHostVerifiedAt } = row;
        if (pendingHostVerifiedAt === null) return err('host_not_verified');
        let checkedAt: string;
        if (row.hostProofMethod === 'dns_txt') {
          const proof = verifyChallenge(row, input.clock, lookup);
          if (!proof.ok) return proof;
          checkedAt = proof.value;
        } else {
          if (!input.attestationEnabled) return err('attestation_disabled');
          if (await wasAttestedSinceAuthentication(tx, tenantId, row, input.actorUserId, input.authenticatedAt)) {
            return err('attestation_session_reused');
          }
          checkedAt = input.clock.nowIso();
        }
        if (!isRecentSessionAuthentication(input.authenticatedAt, checkedAt)) return err('reauthentication_required');
        const stamp = { ...input, at: checkedAt };
        const client = await updateActivation(tx, tenantId, row, stamp, { kind: 'activated', actorKind: 'platform_owner' }, (at) => ({
          state: 'active', activatedAt: at, activatedByUserId: input.actorUserId,
          hostVerifiedAt: pendingHostVerifiedAt, pendingHostVerifiedAt: null,
        }));
        await auditActivation(tx, tenantId, id, stamp, 'sign-in-client:activate', client.updatedAt, selfApproval);
        return ok(client);
      }),
    rejectActivation: (tenantId, id, input) => withPendingClient(db, tenantId, id, async (tx, row) => {
      const client = await updateActivation(tx, tenantId, row, input, {
        kind: 'activation_rejected', actorKind: 'platform_owner',
      }, () => clearedHostProof);
      await auditActivation(tx, tenantId, id, input, 'sign-in-client:reject', client.updatedAt);
      return ok(client);
    }),
  };
};
