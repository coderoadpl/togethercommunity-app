import type { TenantDomainStatus } from '#core/domain/index.js';

import type { StatusTone } from '../../../theme.js';

import type { Messages } from '../../../i18n/index.js';

export const domainStatusLabel = (t: Messages, status: TenantDomainStatus): string => {
  switch (status) {
    case 'active':
      return t.tenantDomains.statusActive;
    case 'pending-dns':
      return t.tenantDomains.statusPendingDns;
    case 'provider-verification':
      return t.tenantDomains.statusProviderVerification;
    case 'error':
      return t.tenantDomains.statusError;
  }
};

export const DOMAIN_STATUS_TONE: Record<TenantDomainStatus, StatusTone> = {
  active: 'positive',
  'pending-dns': 'warning',
  'provider-verification': 'info',
  error: 'negative',
};
