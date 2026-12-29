import { appError, contactCampaignAudienceInputSchema, normalizeStoredContactCampaignAudience, err, notFound, ok, validation, type AppError, type Campaign, type ContactCampaignAudience, type Result } from '#core/domain/index.js';

import { authorizeRequiredTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { MarketingContactAudienceDeps } from '../marketing-audience-ports.js';
import type { CampaignRepository } from '../ports.js';
import { prepareMarketingContactAudience, prepareValidatedMarketingContactAudience } from './marketing-contact-audience.js';

export type CampaignWithRun = Campaign & { runNumber: number };

// The run number is read first, so a run that starts between the two reads makes the later transition fail.
export const findCampaignWithRun = async (
  campaigns: Pick<CampaignRepository, 'findById' | 'findRunNumber'>, tenantId: string, campaignId: string,
): Promise<CampaignWithRun | null> => {
  const runNumber = await campaigns.findRunNumber(tenantId, campaignId);
  const campaign = await campaigns.findById(tenantId, campaignId);
  return runNumber === null || campaign === null ? null : { ...campaign, runNumber };
};

export const campaignChanged = (): AppError => appError('conflict', 'The campaign changed; retry the operation');

export const setMarketingCampaignAudience = async (ctx: Ctx, input: { campaignId: string; audience: ContactCampaignAudience }, deps: MarketingContactAudienceDeps & { campaigns: CampaignRepository }): Promise<Result<{ campaign: Campaign }, AppError>> => {
  const tenant = authorizeRequiredTenant(ctx, 'marketing:campaign:write');
  if (!tenant.ok) return tenant;
  const audience = contactCampaignAudienceInputSchema.safeParse(input.audience);
  if (!audience.success) return err(validation('Invalid contact audience', audience.error.flatten()));
  const campaign = await deps.campaigns.findById(tenant.value, input.campaignId);
  if (campaign === null) return err(notFound('Campaign was not found'));
  if (campaign.status !== 'draft') return err(validation('Return the campaign to draft before changing its audience'));
  const prepared = await prepareMarketingContactAudience(tenant.value, audience.data, deps);
  if (!prepared.ok) return prepared;
  const updated = await deps.campaigns.updateContent(tenant.value, campaign.id, { audienceVersion: 2, audience: audience.data, audienceSnapshotId: null, snapshotMaxContactId: null, cursorContactId: null, candidateCount: 0, toSend: 0, skipped: 0 });
  return updated === null ? err(campaignChanged()) : ok({ campaign: updated });
};

export const scheduleMarketingContactCampaign = async (ctx: Ctx, input: { campaignId: string; sendAt: string }, deps: MarketingContactAudienceDeps & { campaigns: CampaignRepository; logger: { warn(message: string): void } }, readCampaign?: Campaign): Promise<Result<Campaign, AppError>> => {
  const tenant = authorizeRequiredTenant(ctx, 'marketing:campaign:send');
  if (!tenant.ok) return tenant;
  const campaign = readCampaign ?? await deps.campaigns.findById(tenant.value, input.campaignId);
  if (campaign === null || campaign.tenantId !== tenant.value || campaign.id !== input.campaignId) return err(notFound('Campaign was not found'));
  if (campaign.status !== 'draft' || campaign.audience === null) return err(validation('A contact campaign must be a draft before scheduling'));
  const audience = normalizeStoredContactCampaignAudience(campaign.audience);
  if (!audience.ok) return audience;
  if (audience.value.changed) deps.logger.warn(`[marketing] normalized overlapping contact audience campaign=${campaign.id}`);
  const prepared = await prepareValidatedMarketingContactAudience(tenant.value, audience.value.audience, deps);
  if (!prepared.ok) return prepared;
  return deps.contactCampaigns.schedule(tenant.value, { ...input, asOf: deps.clock.nowIso() });
};

export const returnMarketingCampaignToDraft = async (ctx: Ctx, input: { campaignId: string }, deps: { campaigns: CampaignRepository }): Promise<Result<Campaign, AppError>> => {
  const tenant = authorizeRequiredTenant(ctx, 'marketing:campaign:write');
  if (!tenant.ok) return tenant;
  const campaign = await findCampaignWithRun(deps.campaigns, tenant.value, input.campaignId);
  if (campaign === null) return err(notFound('Campaign was not found'));
  if (campaign.status !== 'scheduled') return err(validation('Only a scheduled campaign can return to draft'));
  const updated = await deps.campaigns.transition(tenant.value, campaign.id, campaign, { status: 'draft', sendAt: null, audienceSnapshotId: null, snapshotMaxContactId: null, cursorContactId: null, snapshotMaxMemberId: null, cursorMemberId: null, toSend: 0, candidateCount: 0, skipped: 0 });
  return updated === null ? err(campaignChanged()) : ok(updated);
};
