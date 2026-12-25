import { useState } from 'react';
import { Stack } from '@mui/material';
import type { Meta, StoryObj } from '@storybook/react-vite';

import type { FurgonetkaSettingsView } from '#core/domain/furgonetka.js';
import type { TenantRouting } from '#core/domain/index.js';

import {
  SurfacesSettingsStatus,
  SurfacesSettingsView,
  type SurfacesSettingsViewProps,
} from '../features/home/settings/SurfacesSettingsCard.js';
import { surfaceCatalog, type SurfaceDraft } from '../features/home/settings/surface-plan.js';
import { useTranslations } from '../i18n/index.js';
import { withAccountPreview } from './page-decorators.js';

const PLATFORM_HOST = 'acme.together.test';

type CustomDomain = TenantRouting['customDomains'][number];
const domain = (name: string, status: CustomDomain['status'] = 'active'): CustomDomain => ({
  domain: name,
  verified: status === 'active',
  status,
  records: [],
  lastCheckedAt: null,
  lastError: null,
  storageCorsStatus: 'ok',
});

const catalogOf = (domains: readonly CustomDomain[]) => surfaceCatalog({
  tenantHost: PLATFORM_HOST,
  storageCorsOrigins: [`https://${PLATFORM_HOST}`, ...domains.filter((entry) => entry.verified).map((entry) => `https://${entry.domain}`)],
  customDomains: [...domains],
});

const twoDomains = catalogOf([domain('learn.example.com'), domain('shop.example.net'), domain('new.example.org', 'pending-dns')]);
const oneDomain = catalogOf([domain('learn.example.com')]);
const noVerifiedDomain = catalogOf([domain('new.example.org', 'pending-dns')]);

const inherit: SurfaceDraft = { main: null, studio: null, member: null, storefront: null, checkout: null };

const furgonetka: FurgonetkaSettingsView = {
  source: 'workspace',
  redirectUri: `https://${PLATFORM_HOST}/api/integrations/furgonetka/oauth/callback`,
  slots: {
    sandbox: { status: 'not_configured', clientId: null, clientSecret: null, companyId: null, defaults: null, map: null },
    production: {
      status: 'connected',
      clientId: '••••1234',
      clientSecret: '••••5678',
      companyId: 4201,
      defaults: null,
      map: { origin: `https://${PLATFORM_HOST}`, status: 'configured', managed: false },
    },
  },
};

const base: SurfacesSettingsViewProps = {
  saved: inherit,
  draft: inherit,
  catalog: twoDomains,
  currentHostName: PLATFORM_HOST,
  furgonetka: undefined,
  canEdit: true,
  saving: false,
  error: null,
  onChange: () => undefined,
  onSave: () => undefined,
  onDiscard: () => undefined,
};

const Interactive = (props: Partial<SurfacesSettingsViewProps>) => {
  const initial = props.saved ?? base.saved;
  const [draft, setDraft] = useState<SurfaceDraft>(props.draft ?? initial);
  return <SurfacesSettingsView {...base} {...props} draft={draft} onChange={setDraft} onDiscard={() => setDraft(initial)} />;
};

const Change = () => (
  <Stack useFlexGap spacing="1.5rem" data-testid="story-surface-change">
    <Interactive draft={{ ...inherit, studio: 'learn.example.com', checkout: 'shop.example.net' }} furgonetka={furgonetka} />
  </Stack>
);

const States = () => {
  const t = useTranslations();
  return (
    <Stack useFlexGap spacing="1.5rem" data-testid="story-surface-states">
      <SurfacesSettingsStatus state={{ kind: 'loading', label: t.common.loading }} />
      <SurfacesSettingsView {...base} catalog={noVerifiedDomain} />
      <SurfacesSettingsView {...base} catalog={oneDomain} draft={{ ...inherit, main: 'learn.example.com' }} saving />
      <SurfacesSettingsView
        {...base}
        draft={{ ...inherit, storefront: 'shop.example.net' }}
        error={t.surfaceSettings.mixedClasses}
      />
      <SurfacesSettingsView {...base} canEdit={false} saved={{ ...inherit, main: 'learn.example.com', checkout: 'shop.example.net' }} />
    </Stack>
  );
};

const meta = {
  title: 'Settings/Surfaces',
  decorators: [withAccountPreview],
  parameters: { locale: 'en', colorScheme: 'light' },
  render: () => <Change />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const ChangeLight: Story = {};
export const ChangeDark: Story = { parameters: { locale: 'pl', colorScheme: 'dark' } };
export const StatesLight: Story = { render: () => <States /> };
export const StatesDark: Story = { render: () => <States />, parameters: { locale: 'pl', colorScheme: 'dark' } };
export const Playground: Story = { render: () => <Interactive /> };
