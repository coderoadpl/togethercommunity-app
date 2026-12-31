import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { runCheckedCommand, selectPreviousRelease } from './previous-release-selection.js';

const git = (repo: string, ...args: string[]): string => execFileSync('git', args, {
  cwd: repo,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

const commit = (repo: string, name: string, message: string): void => {
  writeFileSync(join(repo, name), `${message}\n`);
  git(repo, 'add', name);
  git(repo, 'commit', '-m', message);
};

const makeRepository = (): string => {
  const repo = mkdtempSync(join(tmpdir(), 'previous-release-selection-'));
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'ci@example.test');
  git(repo, 'config', 'user.name', 'CI');
  commit(repo, 'base.txt', 'base');
  git(repo, 'tag', 'v0.0.1');
  git(repo, 'switch', '-c', 'release-one');
  commit(repo, 'one.txt', 'release one');
  git(repo, 'switch', 'main');
  git(repo, 'merge', '--no-ff', 'release-one', '-m', 'release one merge');
  git(repo, 'tag', 'v0.1.0');
  git(repo, 'switch', '-c', 'release-ten');
  commit(repo, 'ten.txt', 'release ten');
  git(repo, 'switch', 'main');
  git(repo, 'merge', '--no-ff', 'release-ten', '-m', 'release ten merge');
  git(repo, 'tag', 'v0.10.0');
  return repo;
};

describe('previous release selection', () => {
  it('selects the newest semver tag outside the current branch history', async () => {
    const repo = makeRepository();
    try {
      git(repo, 'switch', '-c', 'work', 'v0.1.0');
      commit(repo, 'work.txt', 'work change');
      git(repo, 'tag', 'v0.11');
      git(repo, 'tag', 'release-latest');

      await expect(selectPreviousRelease(repo)).resolves.toMatchObject({ tag: 'v0.10.0' });
      await expect(selectPreviousRelease(repo, { PREVIOUS_RELEASE_TAG: 'v0.0.1' })).resolves.toMatchObject({ tag: 'v0.0.1' });

      git(repo, 'switch', '--detach', 'v0.10.0');
      await expect(selectPreviousRelease(repo)).resolves.toMatchObject({ tag: 'v0.1.0' });

      git(repo, 'switch', '--detach', 'v0.0.1');
      await expect(selectPreviousRelease(repo)).rejects.toThrow('No previous release tag found');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('includes the selected tag when the previous release dependency install fails', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'previous-release-command-'));
    try {
      await expect(runCheckedCommand(process.execPath, ['-e', 'process.exit(1)'], repo, 'v0.10.0 dependency install'))
        .rejects.toThrow('v0.10.0 dependency install failed');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('rejects a repository with no release tags', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'previous-release-no-tags-'));
    try {
      git(repo, 'init', '-b', 'main');
      git(repo, 'config', 'user.email', 'ci@example.test');
      git(repo, 'config', 'user.name', 'CI');
      commit(repo, 'base.txt', 'base');

      await expect(selectPreviousRelease(repo)).rejects.toThrow(
        'No previous release tag found; fetch full Git history and tags or set PREVIOUS_RELEASE_TAG=vX.Y.Z',
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
