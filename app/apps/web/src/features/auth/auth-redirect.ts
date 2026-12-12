import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';

import { actions } from '../../api.js';

export const useRedirectSignedInWithTenant = (target = '/', { enabled = true, includeTenantless = false }: {
  enabled?: boolean;
  includeTenantless?: boolean;
} = {}) => {
  const me = useQuery(actions.me);
  const navigate = useNavigate();
  const tenant = me.data?.tenant ?? null;
  const hasTenantMembership = tenant !== null && (tenant.staffRole !== null || tenant.memberId !== null);
  const canRedirect = includeTenantless ? me.data !== undefined : hasTenantMembership;

  useEffect(() => {
    if (enabled && canRedirect) void navigate({ href: target });
  }, [enabled, canRedirect, navigate, target]);
  return me;
};
