import { lstat, open, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { generateOidcSigningKey } from '#adapters/auth/oauth2-signing.js';

const USAGE = 'Usage: tsx scripts/oidc-generate-signing-key.ts <new-file-in-a-private-directory>';
const OWNER_ONLY = 0o600;
const GROUP_AND_OTHER_BITS = 0o077;
const STANDARD_STREAM_PATHS = new Set(['-', '/dev/stdout', '/dev/stderr', '/dev/tty', '/dev/fd/1', '/dev/fd/2', '/proc/self/fd/1', '/proc/self/fd/2']);

const refuse = (message: string): never => {
  throw new Error(message);
};

const outputPathFrom = (args: readonly string[]): string => {
  if (args.length !== 1) return refuse(USAGE);
  const [path] = args;
  if (path === undefined || path === '') return refuse(USAGE);
  if (STANDARD_STREAM_PATHS.has(path) || path.startsWith('/dev/')) {
    return refuse('Refusing to write the private signing key to a standard stream or device; name a new file.');
  }
  return resolve(path);
};

const privateParentDirectory = async (path: string): Promise<string> => {
  const directory = await realpath(dirname(path)).catch(() => refuse(`The directory for ${path} does not exist.`));
  const stats = await lstat(directory);
  const uid = process.getuid?.();
  if (!stats.isDirectory()) return refuse(`${directory} is not a directory.`);
  if (uid !== undefined && stats.uid !== uid) return refuse(`${directory} is not owned by the current user.`);
  if ((stats.mode & GROUP_AND_OTHER_BITS) !== 0) {
    return refuse(`${directory} grants access to other users; use a directory only you can read, write and enter (chmod 700).`);
  }
  return directory;
};

const createExclusively = async (path: string) => {
  try {
    return await open(path, 'wx', OWNER_ONLY);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      return refuse(`${path} already exists; the generator never overwrites a file.`);
    }
    throw error;
  }
};

const writeSigningKeyFile = async (args: readonly string[]): Promise<string> => {
  const requested = outputPathFrom(args);
  const path = join(await privateParentDirectory(requested), basename(requested));
  const file = await createExclusively(path);
  try {
    await file.chmod(OWNER_ONLY);
    const key = await generateOidcSigningKey();
    await file.writeFile(`${JSON.stringify([key])}\n`);
    await file.sync();
    return `Wrote OIDC signing key ${key.kid} to ${path}\n`;
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  } finally {
    await file.close();
  }
};

try {
  process.stdout.write(await writeSigningKeyFile(process.argv.slice(2)));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'OIDC signing key generation failed'}\n`);
  process.exitCode = 1;
}
