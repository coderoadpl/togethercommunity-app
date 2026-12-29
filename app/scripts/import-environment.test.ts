import { spawn } from 'node:child_process';
import { createServer } from 'node:net';

import { expect, it } from 'vitest';

it('names the required deployment key in the usage text', async () => {
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/import.ts'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  expect(code).not.toBe(0);
  expect(output).toContain('Usage:');
  expect(output).toContain('SECRETS_MASTER_KEY');
});

it.each(['--dry-run', '--apply'])('requires the erasure key before opening a database connection (%s)', async (mode) => {
  let connections = 0;
  const server = createServer((socket) => { connections += 1; socket.destroy(); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Expected a local TCP address');
    const env = { ...process.env, DATABASE_URL: `postgres://example@127.0.0.1:${String(address.port)}/example` };
    Reflect.deleteProperty(env, 'SECRETS_MASTER_KEY');
    const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/import.ts', '--bundle', 'example-bundle', '--tenant', 'example=example', mode], {
      env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    expect.soft(code).not.toBe(0);
    expect.soft(output).toContain('SECRETS_MASTER_KEY');
    expect(connections).toBe(0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
  }
});
