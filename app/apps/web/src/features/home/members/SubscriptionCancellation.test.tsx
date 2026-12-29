import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { cancellationExampleHistory, cancellationExamplePublicAttempt, cancellationExamplePreview } from '#core/domain/subscription-cancellation.fixture.js';
import { cancellationEn } from '#core/contract/index.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { PanelContextProvider } from '../panel-context.js';
import { SubscriptionCancellation } from './SubscriptionCancellation.js';

const renderControl = (verified = true, impersonating = false) => renderWithProviders(
  <PanelContextProvider value={{ tenant: { id: 'workspace-example', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: null }, email: 'owner@example.test', emailVerified: verified, impersonating }}>
    <SubscriptionCancellation subscriptionId="subscription-example" />
  </PanelContextProvider>,
);
const handlers = () => {
  const bodies: unknown[] = []; let previews = 0;
  server.use(
    http.get('/api/subscriptions/:subscriptionId/cancellations', () => HttpResponse.json({ ok: true, data: cancellationExampleHistory([cancellationExamplePublicAttempt()]) })),
    http.get('/api/subscriptions/:subscriptionId/cancel-preview', ({ request }) => {
      previews += 1; const preview = cancellationExamplePreview();
      preview.timing = new URL(request.url).searchParams.get('timing') === 'period_end' ? 'period_end' : 'now'; preview.expected.timing = preview.timing;
      return HttpResponse.json({ ok: true, data: preview });
    }),
    http.post('/api/subscriptions/:subscriptionId/cancellations', async ({ request }) => {
      bodies.push(await request.json()); return HttpResponse.json({ ok: true, data: { attempt: cancellationExamplePublicAttempt(), preview: null } });
    }),
  );
  return { bodies, previews: () => previews };
};

describe('Studio single-subscription cancellation', () => {
  it.each([[false, false], [true, true]])('keeps history readable but hides every cancellation control (verified=%s, impersonation=%s)', async (verified, impersonating) => {
    const h = handlers(); renderControl(verified, impersonating);
    expect(await screen.findByText(cancellationEn.unconfirmed)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: cancellationEn.check })).not.toBeInTheDocument();
    expect(h.bodies).toEqual([]); expect(h.previews()).toBe(0);
  });
  it('only reads before explicit confirmation and shows local/provider state, mode, exact Warsaw date and access qualifications', async () => {
    const h = handlers(); const user = userEvent.setup(); renderControl();
    await user.click(screen.getByRole('button', { name: cancellationEn.check }));
    expect(await screen.findByText(cancellationEn.activeNow)).toBeInTheDocument();
    expect(screen.getByText(/Recorded access bound:.*Europe\/Warsaw, UTC\+02:00/u)).toBeInTheDocument();
    expect(screen.getByText(/Local state: Active; Provider state: Active/u)).toBeInTheDocument();
    expect(screen.getByText('Payment mode: Real payments')).toBeInTheDocument();
    expect(h.bodies).toEqual([]);
    await user.click(screen.getByRole('button', { name: cancellationEn.confirm }));
    await waitFor(() => expect(h.bodies).toHaveLength(1));
    expect(h.bodies[0]).toMatchObject({ timing: 'now', expected: cancellationExamplePreview().expected });
  });
  it('transport re-delivery retains one decision key while deliberate retry reads and creates a new key', async () => {
    const h = handlers(); const user = userEvent.setup(); const bodies: unknown[] = [];
    server.use(http.post('/api/subscriptions/:subscriptionId/cancellations', async ({ request }) => {
      bodies.push(await request.json());
      return bodies.length === 1 ? HttpResponse.error() : HttpResponse.json({ ok: true, data: { attempt: cancellationExamplePublicAttempt(), preview: null } });
    }));
    renderControl(); await user.click(screen.getByRole('button', { name: cancellationEn.check }));
    await user.click(await screen.findByRole('button', { name: cancellationEn.confirm }));
    await user.click(await screen.findByRole('button', { name: cancellationEn.redeliver }));
    await waitFor(() => expect(bodies).toHaveLength(2)); expect(bodies[0]).toEqual(bodies[1]); expect(h.previews()).toBe(1);
    await user.click(await screen.findByRole('button', { name: cancellationEn.retry }));
    await user.click(await screen.findByRole('button', { name: cancellationEn.confirm }));
    await waitFor(() => expect(bodies).toHaveLength(3)); expect(bodies[2]).not.toEqual(bodies[1]); expect(h.previews()).toBe(2);
  });
  it('records an already-ended observation only after explicit confirmation and keeps current access separate from historical proof', async () => {
    const h = handlers(); const user = userEvent.setup(); const attempt = cancellationExamplePublicAttempt();
    attempt.state = 'already_ended'; attempt.result = { outcome: 'already_ended', confirmedTiming: 'now', diagnostic: 'provider_observed', providerWriteAttempted: false, observedAt: attempt.requestedAt };
    server.use(http.get('/api/subscriptions/:subscriptionId/cancellations', () => HttpResponse.json({ ok: true, data: { ...cancellationExampleHistory([cancellationExamplePublicAttempt()]), effectiveAttempt: attempt } })),
      http.get('/api/subscriptions/:subscriptionId/cancel-preview', ({ request }) => {
        const preview = cancellationExamplePreview(); preview.blocker = 'already_ended'; preview.expected.providerStatus = 'canceled';
        const observing = new URL(request.url).searchParams.get('kind') === 'observe';
        if (observing) { preview.expected.kind = 'observe'; preview.expected.timing = null; preview.expected.priorAttemptReference = attempt.id; }
        return HttpResponse.json({ ok: true, data: { ...preview, kind: observing ? 'observe' : 'cancel', timing: observing ? null : 'now', eligible: observing, expected: observing ? preview.expected : null } });
      }));
    renderControl(); expect(await screen.findByText(/Strongest recorded provider confirmation.*historical/u)).toBeInTheDocument();
    expect(screen.getByText(/Product access shared with other purchases: grant-example \/ Active/u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: cancellationEn.check }));
    expect(await screen.findByText(cancellationEn.already_ended)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: cancellationEn.recordObservation })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: cancellationEn.observe }));
    const record = await screen.findByRole('button', { name: cancellationEn.recordObservation });
    expect(h.bodies).toHaveLength(0); await user.click(record); await waitFor(() => expect(h.bodies).toHaveLength(1));
  });
  it('retains observation kind on retry after resumption and never offers cancellation implicitly', async () => {
    handlers(); const user = userEvent.setup(); const kinds: string[] = []; let resumed = false;
    server.use(http.get('/api/subscriptions/:subscriptionId/cancel-preview', ({ request }) => {
      const kind = new URL(request.url).searchParams.get('kind') ?? 'cancel'; kinds.push(kind);
      const preview = cancellationExamplePreview();
      if (kind === 'cancel') return HttpResponse.json({ ok: true, data: preview });
      const expected = { ...preview.expected, kind: 'observe', timing: null, priorAttemptReference: cancellationExamplePublicAttempt().id, providerCancelAtPeriodEnd: true };
      return HttpResponse.json({ ok: true, data: { ...preview, kind: 'observe', timing: null, observed: expected, expected: resumed ? null : expected, eligible: !resumed, blocker: resumed ? 'observation_unavailable' : 'already_scheduled' } });
    }), http.post('/api/subscriptions/:subscriptionId/cancellations', () => {
      resumed = true; const attempt = cancellationExamplePublicAttempt(); attempt.request.kind = 'observe'; attempt.request.timing = null; attempt.state = 'state_changed';
      if (attempt.result !== null) { attempt.result.outcome = 'state_changed'; attempt.result.diagnostic = 'confirmation_changed'; attempt.result.providerWriteAttempted = false; }
      return HttpResponse.json({ ok: true, data: { attempt, preview: null } });
    }));
    renderControl(); await user.click(screen.getByRole('button', { name: cancellationEn.check }));
    await user.click(await screen.findByRole('button', { name: cancellationEn.observe }));
    await user.click(await screen.findByRole('button', { name: cancellationEn.recordObservation }));
    await user.click(await screen.findByRole('button', { name: cancellationEn.retry }));
    expect(await screen.findByText(cancellationEn.observation_unavailable)).toBeInTheDocument();
    expect(kinds).toEqual(['cancel', 'observe', 'observe']); expect(screen.queryByRole('button', { name: cancellationEn.confirm })).not.toBeInTheDocument();
  });
  it.each(['custom_schedule', 'ambiguous_period'] as const)('offers no confirmation for %s and explains why', async (blocker) => {
    handlers(); const user = userEvent.setup();
    server.use(http.get('/api/subscriptions/:subscriptionId/cancel-preview', () => {
      if (blocker === 'ambiguous_period') return HttpResponse.json({ ok: false, error: { code: 'integration_unavailable', message: 'Cannot confirm', details: { diagnostic: blocker } } }, { status: 503 });
      const preview = cancellationExamplePreview(); preview.blocker = blocker; preview.eligible = false;
      return HttpResponse.json({ ok: true, data: preview });
    }));
    renderControl(); await user.click(screen.getByRole('button', { name: cancellationEn.check }));
    expect(await screen.findByText(blocker === 'custom_schedule' ? cancellationEn.custom_schedule : cancellationEn.ambiguousPeriod)).toBeInTheDocument();
    const confirm = screen.queryByRole('button', { name: cancellationEn.confirm });
    if (blocker === 'ambiguous_period') expect(confirm).not.toBeInTheDocument();
    else expect(confirm).toBeDisabled();
  });
  it('a state conflict requires an explicit new check and never displays an unrequested fresh preview', async () => {
    const h = handlers(); const user = userEvent.setup(); let writes = 0;
    server.use(http.post('/api/subscriptions/:subscriptionId/cancellations', () => {
      writes += 1; const preview = cancellationExamplePreview(); preview.expected.providerStatus = 'past_due';
      return HttpResponse.json({ ok: false, error: { code: 'conflict', message: 'State changed', details: { preview } } }, { status: 409 });
    }));
    renderControl(); await user.click(screen.getByRole('button', { name: cancellationEn.check }));
    await user.click(await screen.findByRole('button', { name: cancellationEn.confirm }));
    expect(await screen.findByText(cancellationEn.states.state_changed)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: cancellationEn.confirm })).not.toBeInTheDocument();
    expect(screen.queryByText(/Provider state: Payment overdue/u)).not.toBeInTheDocument();
    expect(writes).toBe(1); expect(h.previews()).toBe(1);
  });
  it.each([
    { code: 'conflict', status: 409, details: { reason: 'attempt_in_progress' }, copy: cancellationEn.states.in_progress },
    { code: 'forbidden', status: 403, details: undefined, copy: cancellationEn.denied },
    { code: 'rate_limited', status: 429, details: undefined, copy: cancellationEn.rateLimited },
  ])('distinguishes known admission denial $code without claiming transport uncertainty or a failed check', async ({ code, status, details, copy }) => {
    const h = handlers(); const user = userEvent.setup();
    server.use(http.post('/api/subscriptions/:subscriptionId/cancellations', () => HttpResponse.json({ ok: false, error: { code, message: 'Not admitted', details } }, { status })));
    renderControl(); await user.click(screen.getByRole('button', { name: cancellationEn.check }));
    await user.click(await screen.findByRole('button', { name: cancellationEn.confirm }));
    expect(await screen.findByText(copy)).toBeInTheDocument();
    expect(screen.queryByText(cancellationEn.transportError)).not.toBeInTheDocument();
    expect(screen.queryByText(cancellationEn.error)).not.toBeInTheDocument();
    expect(screen.queryByText(cancellationEn.states.state_changed)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: cancellationEn.redeliver })).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: cancellationEn.retry })).toBeInTheDocument(); expect(h.previews()).toBe(1);
  });
  it.each([1, 5, 20])('loads one local history per subscription for %s distinct rows without provider previews or writes', async (count) => {
    const histories: string[] = []; let previews = 0; let writes = 0;
    server.use(
      http.get('/api/subscriptions/:subscriptionId/cancellations', ({ params }) => {
        histories.push(String(params['subscriptionId']));
        return HttpResponse.json({ ok: true, data: cancellationExampleHistory([]) });
      }),
      http.get('/api/subscriptions/:subscriptionId/cancel-preview', () => { previews += 1; return HttpResponse.error(); }),
      http.post('/api/subscriptions/:subscriptionId/cancellations', () => { writes += 1; return HttpResponse.error(); }),
    );
    const ids = Array.from({ length: count }, (_, index) => `subscription-example-${index}`);
    renderWithProviders(
      <PanelContextProvider value={{ tenant: { id: 'workspace-example', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: null }, email: 'owner@example.test', emailVerified: true }}>
        {ids.map((subscriptionId) => <SubscriptionCancellation key={subscriptionId} subscriptionId={subscriptionId} />)}
      </PanelContextProvider>,
    );
    await waitFor(() => expect(histories).toHaveLength(count));
    expect(new Set(histories)).toEqual(new Set(ids));
    expect(await screen.findAllByText(/Product access shared with other purchases/u)).toHaveLength(count);
    expect(previews).toBe(0); expect(writes).toBe(0);
  });
});
