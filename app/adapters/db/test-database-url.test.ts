import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import setup from './test-database-setup.js';
import { createTestDatabase } from './test-database-name.js';
import { requireTestDatabaseUrl } from './test-database-url.js';

const message = 'Set DATABASE_URL explicitly to a disposable PostgreSQL database before running PostgreSQL tests.';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('explicit PostgreSQL test URL', () => {
  it.each([undefined, '', ' \t\n'])('refuses %j before opening a connection', async (value) => {
    vi.stubEnv('DATABASE_URL', value);
    const connect = vi.spyOn(pg.Client.prototype, 'connect').mockRejectedValue(new Error('Unexpected connection'));
    await expect(setup()).rejects.toThrow(message);
    expect(connect).not.toHaveBeenCalled();
  });

  it('guards the shared database factory even outside the PostgreSQL project', async () => {
    vi.stubEnv('DATABASE_URL', undefined);
    const connect = vi.spyOn(pg.Client.prototype, 'connect').mockRejectedValue(new Error('Unexpected connection'));
    await expect(createTestDatabase('example', 'postgres://127.0.0.1:1/none')).rejects.toThrow(message);
    expect(connect).not.toHaveBeenCalled();
  });

  it('accepts an explicitly set closed address without probing it in the URL guard', () => {
    const url = 'postgres://example:private-value@127.0.0.1:1/none';
    vi.stubEnv('DATABASE_URL', url);
    const connect = vi.spyOn(pg.Client.prototype, 'connect').mockRejectedValue(new Error('Unexpected connection'));
    expect(requireTestDatabaseUrl()).toBe(url);
    expect(connect).not.toHaveBeenCalled();
  });

  it('continues to database initialization for an explicit URL', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://127.0.0.1:1/none');
    const connect = vi.spyOn(pg.Client.prototype, 'connect').mockRejectedValue(new Error('Explicit database reached'));
    await expect(setup()).rejects.toThrow('Explicit database reached');
    expect(connect).toHaveBeenCalledOnce();
  });
});
