import type { TenantDomainStatus } from '#core/domain/index.js';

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

export const DOMAIN_STATUS_COLOR: Record<TenantDomainStatus, 'success' | 'warning' | 'info' | 'error'> = {
  active: 'success',
  'pending-dns': 'warning',
  'provider-verification': 'info',
  error: 'error',
};
