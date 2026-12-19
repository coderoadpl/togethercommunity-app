import { describe, expect, it, vi } from 'vitest';

import { FURGONETKA_CONFIG_GROUP, type Identity } from '#core/domain/index.js';
import type { Ctx, OrganizationCtx } from '../context.js';
import type { WorkspaceFurgonetkaSourceRepository } from '../ports.js';
import {
  restoreWorkspaceFurgonetkaSource,
  switchOrganizationWorkspaceFurgonetkaSource,
  type WorkspaceFurgonetkaSourceDeps,
} from './workspace-furgonetka-source.js';

const orgOwnerCtx = (status: 'active' | 'suspended' = 'active'): OrganizationCtx => ({
  identity: { userId: 'owner-1', email: 'owner@example.test', emailVerified: true },
  membership: { organizationId: 'org-1', role: 'owner', organizationStatus: status },
});

const workspaceCtx = (grantSource: 'direct' | 'organization' = 'direct'): Ctx => {
  const identity: Identity = {
    userId: 'owner-1',
    email: 'owner@example.test',
    name: 'Workspace Owner',
    emailVerified: true,
    image: null,
    tenantAccess: 'staff',
    tenantId: 'ws-1',
    tenantSlug: 'acme',
    tenantName: 'Acme',
    staffRole: 'owner',
    staffGrantSource: grantSource,
    memberId: null,
    memberDisplayName: null,
    memberBannedAt: null,
    memberDmOptOutAt: null,
    memberLanguage: null,
    memberVideoAutoplay: null,
  };
  return { identity };
};

const makeDeps = (
  result: Awaited<ReturnType<WorkspaceFurgonetkaSourceRepository['change']>>,
): { deps: WorkspaceFurgonetkaSourceDeps; change: ReturnType<typeof vi.fn> } => {
  const change = vi.fn(async () => result);
  let seq = 0;
  return {
    change,
    deps: {
      workspaceFurgonetkaSources: { change },
      clock: { nowIso: () => '2026-12-19T12:00:00.000Z' },
      ids: { nextId: () => `id-${String(++seq)}` },
    },
  };
};

describe('workspace-furgonetka-source usecases', () => {
  it('switches workspace Furgonetka source as active organization owner', async () => {
    const { deps, change } = makeDeps({ status: 'changed' });
    const res = await switchOrganizationWorkspaceFurgonetkaSource(
      orgOwnerCtx(),
      { organizationId: 'org-1', tenantId: 'ws-1', group: FURGONETKA_CONFIG_GROUP, source: 'organization' },
      deps,
    );
    expect(res).toEqual({ ok: true, value: { changed: true } });
    expect(change).toHaveBeenCalledWith('ws-1', expect.objectContaining({
      organizationId: 'org-1',
      source: 'organization',
      actor: { side: 'organization', userId: 'owner-1' },
    }));
  });

  it('refuses unconfigured organization with conflict reason organization_furgonetka_unconfigured', async () => {
    const { deps } = makeDeps({ status: 'organization_furgonetka_unconfigured' });
    const res = await switchOrganizationWorkspaceFurgonetkaSource(
      orgOwnerCtx(),
      { organizationId: 'org-1', tenantId: 'ws-1', group: FURGONETKA_CONFIG_GROUP, source: 'organization' },
      deps,
    );
    expect(res).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { reason: 'organization_furgonetka_unconfigured' } },
    });
  });

  it('refuses organization admin and suspended organization on switch', async () => {
    const { deps, change } = makeDeps({ status: 'changed' });
    const adminRes = await switchOrganizationWorkspaceFurgonetkaSource(
      {
        identity: { userId: 'admin-1', email: 'admin@example.test', emailVerified: true },
        membership: { organizationId: 'org-1', role: 'admin', organizationStatus: 'active' },
      },
      { organizationId: 'org-1', tenantId: 'ws-1', group: FURGONETKA_CONFIG_GROUP, source: 'organization' },
      deps,
    );
    expect(adminRes).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const suspendedRes = await switchOrganizationWorkspaceFurgonetkaSource(
      orgOwnerCtx('suspended'),
      { organizationId: 'org-1', tenantId: 'ws-1', group: FURGONETKA_CONFIG_GROUP, source: 'organization' },
      deps,
    );
    expect(suspendedRes).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(change).not.toHaveBeenCalled();
  });

  it('restores workspace source only for a direct workspace owner', async () => {
    const { deps, change } = makeDeps({ status: 'changed' });
    const derivedRes = await restoreWorkspaceFurgonetkaSource(
      workspaceCtx('organization'),
      { group: FURGONETKA_CONFIG_GROUP, source: 'workspace' },
      deps,
    );
    expect(derivedRes).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(change).not.toHaveBeenCalled();

    const directRes = await restoreWorkspaceFurgonetkaSource(
      workspaceCtx('direct'),
      { group: FURGONETKA_CONFIG_GROUP, source: 'workspace' },
      deps,
    );
    expect(directRes).toEqual({ ok: true, value: { changed: true } });
    expect(change).toHaveBeenCalledWith('ws-1', expect.objectContaining({
      organizationId: null,
      source: 'workspace',
      actor: { side: 'workspace', userId: 'owner-1' },
    }));
  });
});
