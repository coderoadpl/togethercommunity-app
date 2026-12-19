import { emailTransportSesCredentials, type AppError, type EmailTransportBundle, type Result } from '#core/domain/index.js';
import type { EffectiveEmailTransport, MarketingSesCredentialResolver, SesMarketingCredentials } from '#core/server/index.js';

export const marketingSesCredentials = (bundle: EmailTransportBundle): Result<SesMarketingCredentials, AppError> =>
  emailTransportSesCredentials(bundle);

export const createMarketingSesCredentialResolver = (
  transport: EffectiveEmailTransport,
): MarketingSesCredentialResolver => ({
  resolve: async (tenantId, bundle) => marketingSesCredentials(bundle ?? await transport.read(tenantId)),
});
