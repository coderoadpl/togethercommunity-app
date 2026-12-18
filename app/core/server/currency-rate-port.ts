import type { RatePublication } from '#core/domain/currency-conversion.js';
import type { Result } from '#core/domain/result.js';

export type RateProviderOutcome = { kind: 'not_published' } | RatePublication;

export type RateProviderError =
  | { kind: 'transport_failure'; message: string }
  | { kind: 'unexpected_status'; status: number }
  | { kind: 'malformed_publication'; message: string };

export interface RateProviderPort {
  fetchPublication(now: string): Promise<Result<RateProviderOutcome, RateProviderError>>;
}
