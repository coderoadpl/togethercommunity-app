import type { Clock, EffectiveEmailTransport, MarketingSesCredentialResolver, SesMarketingQuotaReader, TenantSesSettingsRepository } from '#core/server/index.js';

interface MarketingQuotaDeps {
  sesSettings: TenantSesSettingsRepository;
  emailTransport: EffectiveEmailTransport;
  credentials: MarketingSesCredentialResolver;
  quotaReader: SesMarketingQuotaReader | undefined;
  clock: Clock;
}

export const refreshMarketingQuota = async (tenantId: string, deps: MarketingQuotaDeps): Promise<void> => {
  if (deps.quotaReader === undefined) return;
  const bundle = await deps.emailTransport.read(tenantId);
  const settings = bundle.settings;
  if (settings === null || bundle.sesStateFingerprint === undefined || (settings.quotaRefreshedAt !== null
    && Date.parse(deps.clock.nowIso()) - Date.parse(settings.quotaRefreshedAt) < 15 * 60 * 1000)) return;
  const credentials = await deps.credentials.resolve(tenantId, bundle);
  if (!credentials.ok) return;
  const quota = await deps.quotaReader.read(credentials.value);
  if (!quota.ok) return;
  await deps.sesSettings.updateQuotaIfSesStateMatches(tenantId, {
    quotaRatePerSec: quota.value.ratePerSecond,
    quotaDaily: quota.value.daily,
    quotaSentLast24Hours: quota.value.sentLast24Hours,
    quotaRefreshedAt: deps.clock.nowIso(),
    inSandbox: quota.value.inSandbox,
  }, {
    source: bundle.source, sesStateFingerprint: bundle.sesStateFingerprint,
    identity: settings.identity, fromAddress: settings.fromAddress,
    configurationSet: settings.configurationSet, snsTopicArn: settings.snsTopicArn,
  });
};
