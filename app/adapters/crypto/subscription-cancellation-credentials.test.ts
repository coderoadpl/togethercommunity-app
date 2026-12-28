import { describe, expect, it, vi } from 'vitest';
import { cancellationSourceIdentity, ok } from '#core/domain/index.js';
import type { StripeWebhookSourcePort, StripeWebhookSourceState } from '#core/server/ports.js';
import { createSubscriptionCancellationCredentials } from './subscription-cancellation-credentials.js';

const sourceState = (source: 'workspace' | 'organization'): StripeWebhookSourceState => ({
  source, organizationId: source === 'organization' ? 'organization-example' : null,
  latestSwitch: null, credentialDigest: 'a'.repeat(64), observedAt: '1998-07-01T10:00:00.000Z',
});
const envelope = { ciphertext: 'encrypted-example', iv: 'iv-example', authTag: 'tag-example' };
const setup = (state: StripeWebhookSourceState | null, key: string, missing = false) => {
  const calls: unknown[] = [];
  const source: Pick<StripeWebhookSourcePort, 'inspect'> = { inspect: async (tenantId, mode, decide) => {
    calls.push({ tenantId, mode }); return decide({ state, restrictedKey: missing ? null : envelope });
  } };
  const decrypt = vi.fn(() => ok(key));
  return { calls, decrypt, credentials: createSubscriptionCancellationCredentials(source, { decrypt, encrypt: () => envelope }) };
};

describe('staff cancellation credential source', () => {
  it.each(['workspace', 'organization'] as const)('retains the actual %s reference and credential version without exposing the key in source', async (kind) => {
    const h = setup(sourceState(kind), 'rk_live_example');
    const result = await h.credentials.resolve('workspace-example', 'live');
    expect(result).toMatchObject({ ok: true, value: { source: { kind, reference: kind === 'workspace' ? 'workspace-example' : 'organization-example', version: cancellationSourceIdentity(sourceState(kind), 'workspace-example')?.version } } });
    expect(h.calls).toEqual([{ tenantId: 'workspace-example', mode: 'live' }]);
    if (!result.ok) throw new Error('Missing credential');
    expect(JSON.stringify(result.value.source)).not.toContain('rk_live');
  });
  it('does not fall back to another source when the effective organization key is unavailable', async () => {
    const h = setup(sourceState('organization'), 'rk_live_example', true);
    expect(await h.credentials.resolve('workspace-example', 'live')).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expect(h.calls).toHaveLength(1); expect(h.decrypt).not.toHaveBeenCalled();
  });
  it.each([['rk_test_example', 'live'], ['rk_live_example', 'test']] as const)('refuses mismatched key mode %s for %s', async (key, mode) => {
    const h = setup(sourceState('workspace'), key);
    expect(await h.credentials.resolve('workspace-example', mode)).toMatchObject({ ok: false });
  });
  it('changes the source revision on a switch with an identical credential digest', async () => {
    const state = sourceState('organization'); const h = setup(state, 'rk_live_example');
    const before = await h.credentials.resolve('workspace-example', 'live');
    state.latestSwitch = { id: 'switch-example', organizationId: 'organization-example', at: state.observedAt, change: null };
    const after = await h.credentials.resolve('workspace-example', 'live');
    if (!before.ok || !after.ok) throw new Error('Missing credential');
    expect(after.value.source.version).not.toBe(before.value.source.version);
    expect(after.value.restrictedKey).toBe(before.value.restrictedKey);
  });
  it('resolves the test slot explicitly rather than using a session default', async () => {
    const h = setup(sourceState('organization'), 'rk_test_example');
    expect(await h.credentials.resolve('workspace-example', 'test')).toMatchObject({ ok: true, value: { restrictedKey: 'rk_test_example' } });
    expect(h.calls).toEqual([{ tenantId: 'workspace-example', mode: 'test' }]);
  });
});
