import { execFile } from 'node:child_process';
import { chmod, lstat, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

const appDirectory = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(new URL('./oidc-generate-signing-key.ts', import.meta.url));
const run = promisify(execFile);

const generateWith = async (preload: readonly string[], args: readonly string[]) => {
  try {
    const { stdout, stderr } = await run(process.execPath, [...preload, '--import', 'tsx', script, ...args], { cwd: appDirectory });
    return { exitCode: 0, stdout, stderr };
  } catch (error) {
    const failed = z.object({ code: z.number(), stdout: z.string(), stderr: z.string() }).parse(error);
    return { exitCode: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
};
const generate = async (...args: string[]) => await generateWith([], args);

const interruptAfterPartialWrite = [
  "import { open, rm } from 'node:fs/promises';",
  "import { tmpdir } from 'node:os';",
  "import { join } from 'node:path';",
  "const probePath = join(tmpdir(), `oidc-signing-key-probe-${process.pid}`);",
  "const probe = await open(probePath, 'w');",
  'const handle = Object.getPrototypeOf(probe);',
  'await probe.close();',
  'await rm(probePath, { force: true });',
  'const writeFile = handle.writeFile;',
  'handle.writeFile = async function (data) {',
  '  await writeFile.call(this, String(data).slice(0, 16));',
  "  throw new Error('Simulated interrupted write');",
  '};',
].join('\n');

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

  it('refuses a parent path that is not a directory', async () => {
    const directory = await directoryWithMode(0o700);
    const file = join(directory, 'not-a-directory');
    await writeFile(file, 'existing\n', { mode: 0o600 });

    expectRefusal(await generate(join(file, 'oidc-signing-keys.json')), /is not a directory/u);
    expect(await readFile(file, 'utf8')).toBe('existing\n');
  });

  it.each(['an existing file', 'a missing file'])('refuses a destination that is a symlink to %s', async (target) => {
    const directory = await directoryWithMode(0o700);
    const linked = join(directory, 'linked-target.json');
    if (target === 'an existing file') await writeFile(linked, 'existing\n', { mode: 0o600 });
    const path = join(directory, 'oidc-signing-keys.json');
    await symlink(linked, path);

    expectRefusal(await generate(path), /already exists/u);
    expect((await lstat(path)).isSymbolicLink()).toBe(true);
    if (target === 'an existing file') expect(await readFile(linked, 'utf8')).toBe('existing\n');
    else expect(await readdir(directory)).toEqual(['oidc-signing-keys.json']);
  });

  it('leaves no partial file when the write is interrupted', async () => {
    const directory = await directoryWithMode(0o700);
    const preload = `data:text/javascript,${encodeURIComponent(interruptAfterPartialWrite)}`;

    expectRefusal(await generateWith(['--import', preload], [join(directory, 'oidc-signing-keys.json')]), /Simulated interrupted write/u);
    expect(await readdir(directory)).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)('refuses a parent directory owned by another user', async () => {
    const before = await readdir('/');
    expectRefusal(await generate('/oidc-signing-keys.json'), /is not owned by the current user/u);
    expect(await readdir('/')).toEqual(before);
  });

  it('refuses a parent directory that does not exist', async () => {
    const directory = await directoryWithMode(0o700);

    expectRefusal(await generate(join(directory, 'missing', 'oidc-signing-keys.json')), /does not exist/u);
  });
});
