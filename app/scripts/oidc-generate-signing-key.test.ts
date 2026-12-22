import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

const appDirectory = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(new URL('./oidc-generate-signing-key.ts', import.meta.url));
const run = promisify(execFile);

const generate = async (...args: string[]) => {
  try {
    const { stdout, stderr } = await run(process.execPath, ['--import', 'tsx', script, ...args], { cwd: appDirectory });
    return { exitCode: 0, stdout, stderr };
  } catch (error) {
    const failed = z.object({ code: z.number(), stdout: z.string(), stderr: z.string() }).parse(error);
    return { exitCode: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
};

const keyFileSchema = z.tuple([z.object({ kid: z.string().min(1), d: z.string().min(1) })]);

const directories: string[] = [];
const directoryWithMode = async (mode: number) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'oidc-signing-key-')));
  directories.push(directory);
  await chmod(directory, mode);
  return directory;
};

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const expectRefusal = (result: Awaited<ReturnType<typeof generate>>, message: RegExp) => {
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toMatch(message);
};

describe('OIDC signing key generator', { timeout: 60000 }, () => {
  it('writes a new owner-only file and prints only the key id and the path', async () => {
    const directory = await directoryWithMode(0o700);
    const path = join(directory, 'oidc-signing-keys.json');

    const result = await generate(path);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    const [key] = keyFileSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    expect(result.stdout).toBe(`Wrote OIDC signing key ${key.kid} to ${path}\n`);
    expect(result.stdout).not.toContain(key.d);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('refuses to run without an output path', async () => {
    expectRefusal(await generate(), /^Usage: /u);
  });

  it('refuses more than one argument', async () => {
    const directory = await directoryWithMode(0o700);
    expectRefusal(await generate(join(directory, 'a.json'), join(directory, 'b.json')), /^Usage: /u);
    expect(await readdir(directory)).toEqual([]);
  });

  it.each(['-', '/dev/stdout', '/dev/fd/1'])('refuses standard output given as %s', async (destination) => {
    const before = await readdir(appDirectory);
    expectRefusal(await generate(destination), /standard stream or device/u);
    expect(await readdir(appDirectory)).toEqual(before);
  });

  it('never overwrites an existing file', async () => {
    const directory = await directoryWithMode(0o700);
    const path = join(directory, 'oidc-signing-keys.json');
    await writeFile(path, 'existing\n', { mode: 0o600 });

    expectRefusal(await generate(path), /already exists/u);
    expect(await readFile(path, 'utf8')).toBe('existing\n');
  });

  it.each([
    ['readable by others', 0o755],
    ['writable by its group', 0o770],
    ['writable by others', 0o703],
  ])('refuses a parent directory %s', async (_label, mode) => {
    const directory = await directoryWithMode(mode);

    expectRefusal(await generate(join(directory, 'oidc-signing-keys.json')), /grants access to other users/u);
    expect(await readdir(directory)).toEqual([]);
  });

  it('refuses a parent directory that does not exist', async () => {
    const directory = await directoryWithMode(0o700);

    expectRefusal(await generate(join(directory, 'missing', 'oidc-signing-keys.json')), /does not exist/u);
  });
});
