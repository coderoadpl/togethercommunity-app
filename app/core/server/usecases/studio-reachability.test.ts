import { describe, expect, it, vi } from 'vitest';

import { unavailable } from '#core/domain/errors.js';
import { err, ok } from '#core/domain/result.js';
import type { SurfaceAssignment } from '#core/domain/surface-domain.js';

import type { DomainProvisioner } from '../ports.js';
import type { StudioOverride, StudioReachabilityRepository } from '../surface-assignment-ports.js';
import { surfacesServedBy } from '../surface-origin.js';
import { surfaceOriginsFixture } from '../testing/surface-origin-fakes.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '../testing/tenant-domain-fakes.js';
import { runStudioReachabilityChecks, STUDIO_REACHABILITY_BATCH } from './studio-reachability.js';

const checkedAt = '2026-12-24T00:00:00.000Z';
const assignedAt = '2026-12-23 00:00:00.123456+00';
const acme = { id: 'acme', slug: 'acme' };
const routing = { appBaseUrl: 'https://example.com', baseDomain: 'example.com', singleTenantMode: false };
const platformHost = 'acme.example.com';
const override = (tenantId: string): StudioOverride => ({ tenantId, domainId: `${tenantId}-studio`, domain: `${tenantId}.example.net`, assignedAt });

const fixture = (reaches: DomainProvisioner['reaches'], overrides: StudioOverride[] = [override(acme.id)]) => {
  const domains = createInMemoryTenantDomainRepository(overrides.map(({ tenantId, domainId, domain }) =>
    tenantDomainFixture({ id: domainId, tenantId, domain, verified: true })));
  const assignments = new Map<string, SurfaceAssignment[]>(overrides.map(({ tenantId, domainId }) => [tenantId, [{ role: 'studio', domainId }]]));
  const studioReachability = {
    listLeastRecentlyChecked: vi.fn<StudioReachabilityRepository['listLeastRecentlyChecked']>(async (limit) => overrides.slice(0, limit)),
    record: vi.fn<StudioReachabilityRepository['record']>(async (tenantId, { domainId }, reachability) => {
      assignments.set(tenantId, [{ role: 'studio', domainId, reachability }]);
      return true;
    }),
  };
  const surfaceOrigins = surfaceOriginsFixture(routing, domains, assignments);
  return {
    domains, studioReachability, surfaceOrigins,
    run: () => runStudioReachabilityChecks({ studioReachability, surfaceOrigins, provisioner: reaches === undefined ? {} : { reaches }, clock: { nowIso: () => checkedAt } }),
  };
};

describe('Studio override reachability check', () => {
  it('stores each result and changes no domain row', async () => {
    const { run, studioReachability, domains } = fixture(async (domain) => ok(domain !== 'acme.example.net'), [override('acme'), override('studio')]);
    const before = await domains.listByTenant('acme');

    expect(await run()).toEqual(ok({ checked: 2, unreachable: 1 }));

    expect(studioReachability.listLeastRecentlyChecked).toHaveBeenCalledWith(STUDIO_REACHABILITY_BATCH);
    expect(studioReachability.record.mock.calls).toEqual([
      ['acme', { domainId: 'acme-studio', assignedAt }, { reachable: false, checkedAt }],
      ['studio', { domainId: 'studio-studio', assignedAt }, { reachable: true, checkedAt }],
    ]);
    expect(await domains.listByTenant('acme')).toEqual(before);
  });

  it('shows a stored result at once in the process that ran the check', async () => {
    let reachable = false;
    const { run, surfaceOrigins } = fixture(async () => ok(reachable));
    expect(await surfacesServedBy(acme, platformHost, surfaceOrigins)).not.toContain('studio');

    await run();
    expect(await surfacesServedBy(acme, platformHost, surfaceOrigins)).toContain('studio');

    reachable = true;
    await run();
    expect(await surfacesServedBy(acme, platformHost, surfaceOrigins)).not.toContain('studio');
  });

  it('does nothing in a mode without the signed challenge', async () => {
    const { run, studioReachability } = fixture(undefined);

    expect(await run()).toEqual(ok({ checked: 0, unreachable: 0 }));

    expect(studioReachability.listLeastRecentlyChecked).not.toHaveBeenCalled();
    expect(studioReachability.record).not.toHaveBeenCalled();
  });

  it('keeps the previous result when a probe was cut short', async () => {
    const { run, studioReachability } = fixture(async () => err(unavailable('DNS could not be checked. Try again shortly.')));

    expect(await run()).toEqual(ok({ checked: 0, unreachable: 0 }));

    expect(studioReachability.record).not.toHaveBeenCalled();
  });

  it('does not count a result for an assignment that changed during the probe', async () => {
    const { run, studioReachability } = fixture(async () => ok(false));
    studioReachability.record.mockResolvedValueOnce(false);

    expect(await run()).toEqual(ok({ checked: 0, unreachable: 0 }));
  });
});
