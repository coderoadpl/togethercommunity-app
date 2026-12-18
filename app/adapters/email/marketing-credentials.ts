import { appError, emailTransportSecret, err, ok, type AppError, type EmailTransportBundle, type EmailTransportKey, type Result } from '#core/domain/index.js';
import type { EffectiveEmailTransport, MarketingSesCredentialResolver, SesMarketingCredentials } from '#core/server/index.js';

const sesSecret = (bundle: EmailTransportBundle, key: EmailTransportKey, missing: string): Result<string, AppError> => {
  const resolved = emailTransportSecret(bundle, key);
  if (resolved.ok || resolved.error.code !== 'not_found') return resolved;
  return err(appError('ses_not_configured', missing));
};

export const marketingSesCredentials = (bundle: EmailTransportBundle): Result<SesMarketingCredentials, AppError> => {
  const accessKeyId = sesSecret(bundle, 'ses.accessKeyId', 'Tenant SES access key is not configured');
  if (!accessKeyId.ok) return accessKeyId;
  const secretAccessKey = sesSecret(bundle, 'ses.secretAccessKey', 'Tenant SES secret key is not configured');
  if (!secretAccessKey.ok) return secretAccessKey;
  const region = sesSecret(bundle, 'ses.region', 'Tenant SES region is not configured');
  if (!region.ok) return region;
  return ok({ accessKeyId: accessKeyId.value, secretAccessKey: secretAccessKey.value, region: region.value });
};

export const createMarketingSesCredentialResolver = (
  transport: EffectiveEmailTransport,
): MarketingSesCredentialResolver => ({
  resolve: async (tenantId, bundle) => marketingSesCredentials(bundle ?? await transport.read(tenantId)),
});
