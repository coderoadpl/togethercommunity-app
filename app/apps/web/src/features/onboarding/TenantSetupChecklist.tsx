import { Button, Chip, List, ListItem, ListItemButton, ListItemText, Typography } from '@mui/material';
import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';

import { tenantSetupProgress, type TenantSetupItem, type TenantSetupItemId, type TenantSetupTier } from '#core/domain/index.js';

import { actions } from '../../api.js';
import { StatusView } from '../../components/layout/index.js';
import { localizeError, useTranslations, type Messages } from '../../i18n/index.js';
import { SetupBanner, SetupRing } from '../../theme.js';

const itemCopy = (
  items: Messages['tenantSetup']['items'],
  id: TenantSetupItemId,
): { label: string; impact: string } => {
  switch (id) {
    case 'stripe':
      return items.stripe;
    case 'email_sending':
      return items.emailSending;
    case 'storage':
      return items.storage;
    case 'legal_terms':
      return items.legalTerms;
    case 'public_home':
      return items.publicHome;
    case 'billing_portal':
      return items.billingPortal;
    case 'video':
      return items.video;
    case 'branding':
      return items.branding;
    case 'invoicing':
      return items.invoicing;
  }
};

const RING_RADIUS = 15;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const CHEVRON_RIGHT_PATH = 'M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z';
const CHEVRON_DOWN_PATH = 'M16.59 8.59 12 13.17 7.41 8.59 6 10l6 6 6-6z';

const SetupGroup = ({ heading, items }: { heading: string; items: TenantSetupItem[] }) => {
  const t = useTranslations();
  const navigate = useNavigate();

  if (items.length === 0) return null;

  return (
    <>
      <Typography variant="overline" component="h3">
        {heading}
      </Typography>
      <List disablePadding>
        {items.map((item) => {
          const copy = itemCopy(t.tenantSetup.items, item.id);
          return (
            <ListItem
              key={item.id}
              disableGutters
              disablePadding
              data-testid={`tenant-setup-item-${item.id}`}
            >
              <ListItemButton
                component="a"
                href={`${item.route}#${item.hash}`}
                onClick={(event) => {
                  event.preventDefault();
                  void navigate({ to: item.route, hash: item.hash });
                }}
                sx={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '0.75rem',
                  flexDirection: { xs: 'column', sm: 'row' },
                }}
              >
                <ListItemText primary={copy.label} secondary={copy.impact} sx={{ flex: 1, minWidth: 0, m: 0 }} />
                <Chip
                  size="small"
                  color={item.configured ? 'success' : 'warning'}
                  variant="outlined"
                  label={item.configured ? t.tenantSetup.itemConfigured : t.tenantSetup.itemMissing}
                  sx={{ flexShrink: 0, alignSelf: 'flex-start', mt: { xs: 0, sm: '0.15rem' } }}
                />
              </ListItemButton>
            </ListItem>
          );
        })}
      </List>
    </>
  );
};

const SetupProgressRing = ({ configured, total }: { configured: number; total: number }) => (
  <SetupRing aria-hidden>
    <svg viewBox="0 0 36 36">
      <circle className="SetupRing-track" cx="18" cy="18" r={RING_RADIUS} />
      <circle
        className="SetupRing-value"
        cx="18"
        cy="18"
        r={RING_RADIUS}
        strokeDasharray={RING_LENGTH}
        strokeDashoffset={total === 0 ? RING_LENGTH : RING_LENGTH * (1 - configured / total)}
      />
    </svg>
    <span className="SetupRing-label">{configured}/{total}</span>
  </SetupRing>
);

export const TenantSetupChecklist = () => {
  const t = useTranslations();
  const titleId = useId();
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  const setup = useQuery(actions.tenantSetupReadiness);

  if (setup.isPending) {
    return (
      <SetupBanner data-testid="tenant-setup-checklist">
        <StatusView surface={false} state={{ kind: 'loading', label: t.common.loading }} />
      </SetupBanner>
    );
  }
  if (setup.isError) {
    return (
      <SetupBanner data-testid="tenant-setup-checklist">
        <StatusView
          surface={false}
          state={{
            kind: 'error',
            message: localizeError(setup.error, t),
            retry: { label: t.common.retry, onRetry: () => void setup.refetch() },
          }}
        />
      </SetupBanner>
    );
  }

  const items = setup.data.setup.items;
  const progress = tenantSetupProgress(setup.data.setup);
  const nextItem = items.find((item) => item.tier === 'required' && !item.configured);
  const byTier = (tier: TenantSetupTier) => items.filter((item) => item.tier === tier);

  return (
    <SetupBanner component="section" aria-labelledby={titleId} data-testid="tenant-setup-checklist">
      <div className="SetupBanner-row">
        <SetupProgressRing configured={progress.configured} total={progress.total} />
        <div className="SetupBanner-text">
          <h2 id={titleId} className="SetupBanner-title">
            {t.tenantSetup.bannerTitle({ configured: progress.configured, total: progress.total })}
          </h2>
          {nextItem === undefined ? (
            <p className="SetupBanner-next" data-testid="tenant-setup-complete">{t.tenantSetup.allConfigured}</p>
          ) : (
            <p className="SetupBanner-next" data-testid="tenant-setup-next">
              {t.tenantSetup.nextStep({ label: itemCopy(t.tenantSetup.items, nextItem.id).label })}
            </p>
          )}
        </div>
        <Button
          className="SetupBanner-toggle"
          variant="text"
          size="small"
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          onClick={() => setExpanded((current) => !current)}
          endIcon={<svg viewBox="0 0 24 24" aria-hidden><path d={expanded ? CHEVRON_DOWN_PATH : CHEVRON_RIGHT_PATH} /></svg>}
          data-testid="tenant-setup-toggle"
        >
          {expanded ? t.tenantSetup.hideItems : t.tenantSetup.showAll}
        </Button>
      </div>
      {expanded ? (
        <div id={listId} className="SetupBanner-list">
          <SetupGroup heading={t.tenantSetup.requiredHeading} items={byTier('required')} />
          <SetupGroup heading={t.tenantSetup.optionalHeading} items={byTier('optional')} />
        </div>
      ) : null}
    </SetupBanner>
  );
};
