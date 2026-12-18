import type { RatePublication } from '#core/domain/currency-conversion.js';
import type { Result } from '#core/domain/result.js';

export type RateProviderError =
  | { kind: 'transport_failure'; message: string }
  | { kind: 'unexpected_status'; status: number }
  | { kind: 'malformed_publication'; message: string };

// Latest-table endpoints have no quiet 404: consumers recognise unchanged effective dates as nothing new.
// Adapters own the fetch-and-body timeout, so a caller cannot accidentally leave a refresh unbounded.
export interface RateProviderPort {
  fetchPublication(now: string): Promise<Result<RatePublication, RateProviderError>>;
}
