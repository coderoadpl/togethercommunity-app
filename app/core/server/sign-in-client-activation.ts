import { appError, signInClientHostChallengeName, type AppError, type SignInClientHosts } from '#core/domain/index.js';

import type { Clock, IdGenerator } from './ports.js';
import type {
  HostChallengeCrypto, HostControlResolver, SignInClientActivationRefusal,
  SignInClientActivationRepository, SignInClientDnsChallenge,
} from './sign-in-client-activation-ports.js';

export interface SignInClientActivationDeps {
  providerEnabled: boolean;
  signInClientActivation: SignInClientActivationRepository;
  signInClientHosts: SignInClientHosts;
  hostControlResolver: HostControlResolver;
  hostChallengeCrypto: HostChallengeCrypto;
  clock: Clock;
  ids: IdGenerator;
}

type Refusal = SignInClientActivationRefusal | 'provider_disabled';

const refusals = {
  provider_disabled: ['not_found', 'Sign-in client activation is disabled'],
  client_not_found: ['not_found', 'Sign-in client not found'],
  client_not_pending: ['conflict', 'The sign-in client is not pending activation'],
  workspace_unavailable: ['forbidden', 'The workspace is not active'],
  host_unavailable: ['conflict', 'The return host is unavailable for activation'],
  challenge_expired: ['conflict', 'Request a new host challenge'],
  host_control_lost: ['conflict', 'The DNS proof was not found'],
  host_not_verified: ['conflict', 'The return host has not been verified'],
  attestation_disabled: ['forbidden', 'Operator host attestation is disabled'],
  attestation_session_reused: ['conflict', 'Authenticate again after attesting the return host'],
  self_approval_forbidden: ['forbidden', 'A platform operator outside this workspace must approve the client'],
  reauthentication_required: ['conflict', 'Authenticate again to manage sign-in client activation'],
} as const satisfies Record<Refusal, readonly [AppError['code'], string]>;

export const activationRefusal = (reason: Refusal): AppError => {
  const [code, message] = refusals[reason];
  return appError(code, message, { reason });
};

export const hostChallengeName = signInClientHostChallengeName;

export const checkHostChallenge = (deps: Pick<SignInClientActivationDeps, 'hostControlResolver' | 'hostChallengeCrypto'>) =>
  async (challenge: SignInClientDnsChallenge): Promise<boolean> => {
    const candidates = await deps.hostControlResolver.resolveTxt(hostChallengeName(challenge.redirectHost));
    return candidates.some((candidate) => deps.hostChallengeCrypto.verifyHostChallenge(candidate, challenge.challengeHash));
  };
