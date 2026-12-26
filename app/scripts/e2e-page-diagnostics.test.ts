import { describe, expect, it, vi } from 'vitest';

import { createPageDiagnostics, diagnosticUrl, redactDiagnosticText, withNavigationDiagnostics } from './e2e-page-diagnostics.js';

describe('page diagnostic redaction', () => {
  it('keeps request paths without credentials, query values or fragments', () => {
    expect(diagnosticUrl('https://user:password@example.test/api/verify?token=private#private')).toBe('https://example.test/api/verify');
    expect(diagnosticUrl('about:blank')).toBe('about:blank');
    expect(diagnosticUrl('not a URL with private data')).toBe('[unavailable URL]');
  });

  it('redacts URL parameters in navigation errors and nested return paths', () => {
    const output = redactDiagnosticText('goto https://example.test/verify?token=alpha&returnTo=%2Flogin%3Fcode%3Dbeta; /login?code=gamma');
    for (const secret of ['alpha', 'beta', 'gamma', '%2Flogin']) expect(output).not.toContain(secret);
    expect(output).toContain('https://example.test/verify?token=[redacted]');
  });

  it('redacts credentials, headers, bearer values and named secrets', () => {
    const output = redactDiagnosticText([
      'https://user:private@example.test/login#fragment-secret',
      'Cookie: session=private-cookie; another=value',
      'Authorization: Bearer private-header',
      'Bearer private-bearer',
      'password=private-password token="private-token" secret: private-secret',
    ].join('\n'));
    for (const secret of ['private', 'fragment-secret']) expect(output).not.toContain(secret);
    expect(output).toContain('[redacted]');
  });
});

describe('named navigation diagnostics', () => {
  it('does not alter a successful wait', async () => {
    const evaluate = vi.fn(async () => 'complete');
    const wait = vi.fn(async () => 42);
    expect(await withNavigationDiagnostics({ url: () => 'about:blank', evaluate }, 'preview', '/lesson', wait)).toBe(42);
    expect(wait).toHaveBeenCalledOnce();
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('names the failed wait and preserves its original cause without token values', async () => {
    const cause = new Error('navigation failed at https://example.test/login?token=original-secret');
    const page = { url: () => 'https://example.test/login?token=current-secret', evaluate: async () => 'interactive' };
    const failure = await withNavigationDiagnostics(page, 'course-preview-navigation', '/lesson', () => Promise.reject(cause)).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({ cause });
    if (!(failure instanceof Error)) throw new Error('Expected navigation failure');
    expect(failure.message).toContain('[course-preview-navigation] expected path=/lesson; current URL=https://example.test/login; document.readyState=interactive');
    expect(failure.message).not.toContain('original-secret');
    expect(failure.message).not.toContain('current-secret');
  });

  it('keeps the navigation failure when reading page state fails', async () => {
    const cause = new Error('original navigation failure');
    const page = { url: () => 'about:blank', evaluate: () => Promise.reject(new Error('page closed')) };
    await expect(withNavigationDiagnostics(page, 'closed-page', '/login', () => Promise.reject(cause))).rejects.toMatchObject({
      cause, message: expect.stringContaining('document.readyState=unavailable'),
    });
  });

  it('does not reject when artifact storage is unavailable', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(createPageDiagnostics('/dev/null/e2e-artifacts').capture(null, new Error('original failure'))).resolves.toBeUndefined();
      expect(log).toHaveBeenCalledWith('public-authz-e2e: failure artifacts unavailable');
    } finally {
      log.mockRestore();
    }
  });
});
