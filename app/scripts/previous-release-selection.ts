import assert from 'node:assert/strict';
import { dirname } from 'node:path';

import { rootDir, run } from './server-harness.js';

const releaseTag = /^v\d+\.\d+\.\d+$/u;

export interface PreviousRelease {
  tag: string;
  sha: string;
}

export const runCheckedCommand = async (
  program: string,
  args: string[],
  cwd = rootDir,
  label = `${program} ${args.join(' ')}`,
): Promise<string> => {
  const result = await run(program, args, {}, cwd);
  assert.equal(result.code, 0, `${label} failed:\n${result.stdout}${result.stderr}`);
  return result.stdout.trim();
};

export const selectPreviousRelease = async (
  repoDir = dirname(rootDir),
  environment: NodeJS.ProcessEnv = process.env,
): Promise<PreviousRelease> => {
  const override = environment['PREVIOUS_RELEASE_TAG'];
  const listedTags = override === undefined
    ? (await runCheckedCommand('git', ['tag', '--no-contains', 'HEAD', '--sort=-version:refname'], repoDir))
      .split('\n').map((name) => name.trim()).filter((name) => name !== '')
    : [];
  const tag = override ?? listedTags.find((name) => releaseTag.test(name));
  assert(tag !== undefined && releaseTag.test(tag), 'No previous release tag found; fetch full Git history and tags or set PREVIOUS_RELEASE_TAG=vX.Y.Z');
  const sha = await runCheckedCommand('git', ['rev-parse', '--verify', `refs/tags/${tag}^{commit}`], repoDir, `${tag} tag resolution`);
  const head = await runCheckedCommand('git', ['rev-parse', 'HEAD'], repoDir);
  assert.notEqual(sha, head, 'The previous release must not be HEAD');
  return { tag, sha };
};
