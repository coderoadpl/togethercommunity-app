import type { Result, SignInClientHostProofMethod, SignInClientHosts, SignInClientPublic } from '#core/domain/index.js';

import type { Clock, SignInClientMutation } from './ports.js';

export type SignInClientActivationRefusal =
  | 'client_not_found' | 'client_not_pending' | 'workspace_unavailable' | 'host_unavailable'
  | 'challenge_expired' | 'host_control_lost' | 'host_not_verified' | 'attestation_disabled'
  | 'attestation_session_reused' | 'self_approval_forbidden' | 'reauthentication_required';

type Activation = Result<SignInClientPublic, SignInClientActivationRefusal>;

interface DirectOwnerMutation extends SignInClientMutation {
  actorUserId: string;
}

interface PlatformOwnerMutation extends DirectOwnerMutation {
  actorEmail: string;
  auditId: string;
  environment: string;
}

export interface SignInClientDnsChallenge {
  redirectHost: string;
  challengeHash: string;
  expiresAt: string;
}

type TimedMutation<T> = Omit<T, 'at'> & { clock: Clock };

export interface HostControlResolver {
  resolveTxt(name: string): Promise<readonly string[]>;
}

export interface HostChallengeCrypto {
  generateHostChallenge(): string;
  hashHostChallenge(challenge: string): string;
  verifyHostChallenge(candidate: string, hash: string): boolean;
}

export const hostChallengeExpiresAt = (at: string): string =>
  new Date(Date.parse(at) + 72 * 60 * 60 * 1000).toISOString();

type CheckDns = (challenge: SignInClientDnsChallenge) => Promise<boolean>;

export interface SignInClientActivationRepository {
  findActivationTenant(id: string): Promise<string | null>;
  listPendingActivation(): Promise<{
    id: string;
    workspaceSlug: string;
    redirectHost: string;
    name: string;
    redirectUris: string[];
    hostProofMethod: SignInClientHostProofMethod;
  }[]>;
  requestActivation(tenantId: string, id: string, input: DirectOwnerMutation & {
    allowedHosts: SignInClientHosts;
    challengeHash: string;
  }): Promise<Activation>;
  checkActivation(tenantId: string, id: string, input: TimedMutation<DirectOwnerMutation> & {
    allowedHosts: SignInClientHosts;
  }, checkDns: CheckDns): Promise<Activation>;
  attestHost(tenantId: string, id: string, input: PlatformOwnerMutation & {
    allowedHosts: SignInClientHosts;
    attestationEnabled: boolean;
    reason: string;
  }): Promise<Activation>;
  approveActivation(tenantId: string, id: string, input: TimedMutation<PlatformOwnerMutation> & {
    allowedHosts: SignInClientHosts;
    attestationEnabled: boolean;
    selfApprovalAllowed: boolean;
    authenticatedAt: string;
  }, checkDns: CheckDns): Promise<Activation>;
  rejectActivation(tenantId: string, id: string, input: PlatformOwnerMutation): Promise<Activation>;
}
