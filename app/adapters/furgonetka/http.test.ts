import { describe, expect, it, vi } from 'vitest';
import { createFurgonetkaHttpProvider } from './http.js';

const app = { clientId: 'example-id', clientSecret: 'example-secret' };
const redirectUri = 'https://checkout.example.test/api/integrations/furgonetka/oauth/callback';
const grant = { access_token: 'example-access', refresh_token: 'example-refresh', token_type: 'Bearer', expires_in: 3600 };

describe('Furgonetka HTTP wire', () => {
  it('pins sandbox and production origins and sends only documented OAuth form fields', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(grant)).mockResolvedValueOnce(Response.json(grant));
    const provider = createFurgonetkaHttpProvider(fetcher);
    const authorization = new URL(provider.authorize('sandbox', app.clientId, redirectUri, 'state'));
    expect(authorization.origin).toBe('https://api.sandbox.furgonetka.pl');
    expect(Object.fromEntries(authorization.searchParams)).toEqual({ response_type: 'code', scope: 'api', client_id: app.clientId, redirect_uri: redirectUri, state: 'state' });
    expect((await provider.exchange('sandbox', app, 'example-code', redirectUri)).ok).toBe(true);
    expect(fetcher).toHaveBeenNthCalledWith(1, 'https://api.sandbox.furgonetka.pl/oauth/token', expect.objectContaining({
      method: 'POST', redirect: 'error', body: new URLSearchParams({ grant_type: 'authorization_code', code: 'example-code', redirect_uri: redirectUri }),
      headers: expect.objectContaining({ authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}` }),
    }));
    expect((await provider.refresh('production', app, 'example-refresh')).ok).toBe(true);
    expect(fetcher).toHaveBeenNthCalledWith(2, 'https://api.furgonetka.pl/oauth/token', expect.objectContaining({
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'example-refresh' }),
    }));
  });

  it('fails closed for an ambiguous company or refresh result instead of guessing', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ companies: [{ company_id: 1, actual: true }, { company_id: 2, actual: true }] }))
      .mockResolvedValueOnce(Response.json({ ...grant, expires_in: -1 }))
      .mockRejectedValueOnce(new Error('Mock network interruption'));
    const provider = createFurgonetkaHttpProvider(fetcher);
    expect(await provider.company('sandbox', 'example-access')).toEqual({ ok: false, error: 'denied' });
    expect(await provider.refresh('sandbox', app, 'example-refresh')).toEqual({ ok: false, error: 'ambiguous' });
    expect(await provider.refresh('sandbox', app, 'example-refresh')).toEqual({ ok: false, error: 'ambiguous' });
  });
});
