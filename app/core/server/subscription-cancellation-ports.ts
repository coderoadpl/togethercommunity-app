import type {
  AppError, CancellationProviderOutcome, CancellationRecord, CancellationSource, MemberSubscription,
  ProductGrant, Result, StaffRole, MemberEvent,
} from '#core/domain/index.js';

export type CancellationEvent = Extract<MemberEvent, { type: 'subscription-cancellation-requested' | 'subscription-cancellation-result' }>;
export interface SubscriptionCancellationState {
  subscription: MemberSubscription;
  grant: ProductGrant | null;
  attempts: CancellationRecord[];
  decisionRevision: { request: string; result: string };
  source: CancellationSource | null;
  databaseNow: string;
  actor: { role: StaffRole | null; emailVerified: boolean };
}
export interface SubscriptionCancellationRepository {
  read(tenantId: string, subscriptionId: string, actorUserId: string): Promise<SubscriptionCancellationState | null>;
  change<T>(tenantId: string, subscriptionId: string, actorUserId: string,
    decide: (state: SubscriptionCancellationState, admissionAt: string) => Result<{ value: T; event?: CancellationEvent }, AppError>,
  ): Promise<Result<T, AppError>>;
}
export interface SubscriptionCancellationCredentials {
  resolve(tenantId: string, mode: 'live' | 'test'): Promise<Result<{ source: CancellationSource; restrictedKey: string }, AppError>>;
}
export interface SubscriptionCancellationProvider {
  readSubscriptionForCancellation(input: {
    tenantId: string; mode: 'live' | 'test'; providerSubscriptionId: string;
  }, credential: { restrictedKey: string }): Promise<CancellationProviderOutcome>;
}
