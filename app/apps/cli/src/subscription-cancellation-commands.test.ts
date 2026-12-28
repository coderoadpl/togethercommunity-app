import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '#core/client/index.js';
import { appError, err, ok } from '#core/domain/index.js';
import { cancellationExampleHistory, cancellationExamplePublicAttempt, cancellationExamplePreview } from '#core/domain/subscription-cancellation.fixture.js';
import { runSubscriptionCancellation } from './subscription-cancellation-commands.js';

beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'error').mockImplementation(() => undefined); process.exitCode = undefined; });
afterEach(() => { vi.restoreAllMocks(); process.exitCode = undefined; });
const harness = (json = false) => {
  const preview = vi.fn<ApiClient['subscriptionCancelPreview']>(async () => ok(cancellationExamplePreview()));
  const write = vi.fn<ApiClient['createSubscriptionCancellation']>(async () => ok({ attempt: cancellationExamplePublicAttempt(), preview: null }));
  const history = vi.fn<ApiClient['subscriptionCancellations']>(async () => ok(cancellationExampleHistory()));
  return { ctx: { json, tenant: 'acme', apiUrl: 'https://platform.example', api: { subscriptionCancelPreview: preview, createSubscriptionCancellation: write, subscriptionCancellations: history } }, preview, write };
};
const expected = () => JSON.stringify(cancellationExamplePreview().expected);

describe('subscription cancellation CLI decisions', () => {
  it('without explicit confirmation only reads and prints a copyable command with an explicit key and exact confirmation', async () => {
    const h = harness();
    await runSubscriptionCancellation(h.ctx, 'subscription-example', { timing: 'now' }, () => 'cli-example');
    expect(h.preview).toHaveBeenCalledExactlyOnceWith('subscription-example', { kind: 'cancel', timing: 'now' }); expect(h.write).not.toHaveBeenCalled();
    const printed = String(vi.mocked(console.log).mock.calls[0]?.[0]);
    expect(printed).toContain("together --api-url 'https://platform.example' --tenant 'acme' subscriptions cancel 'subscription-example' --timing now --request-key 'cli-example' --expected '");
    expect(printed).toContain(expected()); expect(printed).toContain('--yes');
    expect(printed).toContain('Europe/Warsaw, UTC+02:00');
  });
  it('prints only information for an ended target with no offered confirmation', async () => {
    const h = harness(); const preview = cancellationExamplePreview();
    h.preview.mockResolvedValueOnce(ok({ ...preview, eligible: false, blocker: 'already_ended', expected: null }));
    await runSubscriptionCancellation(h.ctx, 'subscription-example', { timing: 'now' });
    expect(String(vi.mocked(console.log).mock.calls[0]?.[0])).not.toContain('--yes'); expect(h.write).not.toHaveBeenCalled();
  });
  it('carries --prior-attempt through observation preview, copyable command and exact POST', async () => {
    const h = harness(); const priorAttempt = cancellationExamplePublicAttempt().id; const preview = cancellationExamplePreview();
    const expected = { ...preview.expected, kind: 'observe' as const, timing: null, priorAttemptReference: priorAttempt };
    h.preview.mockResolvedValueOnce(ok({ ...preview, kind: 'observe', timing: null, expected, observed: expected }));
    await runSubscriptionCancellation(h.ctx, 'subscription-example', { kind: 'observe', priorAttempt }, () => 'observation-key');
    expect(h.preview).toHaveBeenCalledExactlyOnceWith('subscription-example', { kind: 'observe', priorAttemptReference: priorAttempt });
    const command = String(vi.mocked(console.log).mock.calls[0]?.[0]);
    expect(command).toContain(`subscriptions cancellation-observe 'subscription-example' --prior-attempt '${priorAttempt}'`); expect(command).not.toContain('--timing');
    await runSubscriptionCancellation(h.ctx, 'subscription-example', { kind: 'observe', priorAttempt, requestKey: 'observation-key', expected: JSON.stringify(expected), yes: true });
    expect(h.write).toHaveBeenCalledExactlyOnceWith('subscription-example', { kind: 'observe', priorAttemptReference: priorAttempt, requestKey: 'observation-key', expected });
  });
  it('refuses observation without a prior link and rejects a different linked confirmation before I/O', async () => {
    const h = harness();
    await runSubscriptionCancellation(h.ctx, 'subscription-example', { kind: 'observe', yes: true, expected: expected() });
    await runSubscriptionCancellation(h.ctx, 'subscription-example', { timing: 'now', priorAttempt: cancellationExamplePublicAttempt().id, yes: true, expected: expected() });
    expect(h.preview).not.toHaveBeenCalled(); expect(h.write).not.toHaveBeenCalled();
  });
  it('requires an owned request key in JSON mode before any request', async () => {
    const h = harness(true);
    await runSubscriptionCancellation(h.ctx, 'subscription-example', { timing: 'now', yes: true, expected: expected() });
    expect(h.write).not.toHaveBeenCalled(); expect(h.preview).not.toHaveBeenCalled();
    expect(JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0]))).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it.each([undefined, '{}', 'not json'])('requires the complete expected confirmation with --yes (%s)', async (confirmation) => {
    const h = harness();
    await runSubscriptionCancellation(h.ctx, 'subscription-example', { timing: 'now', yes: true, requestKey: 'key-example', expected: confirmation });
    expect(h.write).not.toHaveBeenCalled(); expect(h.preview).not.toHaveBeenCalled();
  });
  it('same-key transport re-delivery sends the retained exact decision without silently re-previewing', async () => {
    const h = harness(true);
    const decision = { timing: 'now', yes: true, requestKey: 'key-example', expected: expected() };
    await runSubscriptionCancellation(h.ctx, 'subscription-example', decision);
    await runSubscriptionCancellation(h.ctx, 'subscription-example', decision);
    expect(h.preview).not.toHaveBeenCalled(); expect(h.write).toHaveBeenCalledTimes(2);
    expect(h.write.mock.calls[0]).toEqual(h.write.mock.calls[1]);
    expect(JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0]))).toMatchObject({ ok: true, data: { attempt: { state: 'unconfirmed' } } });
  });
  it('does not rotate keys, refresh confirmation or retry a state conflict automatically', async () => {
    const h = harness(true); h.write.mockResolvedValueOnce(err(appError('conflict', 'Check current state', { preview: cancellationExamplePreview() })));
    await runSubscriptionCancellation(h.ctx, 'subscription-example', { timing: 'now', yes: true, requestKey: 'key-example', expected: expected() });
    expect(h.write).toHaveBeenCalledTimes(1); expect(h.preview).not.toHaveBeenCalled();
    expect(JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0]))).toMatchObject({ ok: false, error: { code: 'conflict', details: { preview: { subscriptionId: 'subscription-example' } } } });
  });
});
