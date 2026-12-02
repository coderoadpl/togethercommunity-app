import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { backoffDelayMs, dockerfileBaseImages, isTransientPullFailure, pinnedImageOrPull, pullImages } from './docker-pull.js';

const success = { code: 0, stdout: 'Pulled', stderr: '' };

describe('pullImages', () => {
  it('retries a transient failure and then succeeds', async () => {
    const runner = vi.fn()
      .mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'toomanyrequests' })
      .mockResolvedValueOnce(success);
    const sleep = vi.fn().mockResolvedValue(undefined);

    await pullImages(['image:first'], { runner, sleep, random: () => 0 });

    expect(runner.mock.calls).toEqual([
      ['docker', ['pull', 'image:first']],
      ['docker', ['pull', 'image:first']],
    ]);
    expect(sleep.mock.calls).toEqual([[2000]]);
  });

  it('throws immediately with Docker output for a non-transient failure', async () => {
    const runner = vi.fn().mockResolvedValue({ code: 1, stdout: 'Pulling image\n', stderr: 'manifest unknown' });
    const sleep = vi.fn().mockResolvedValue(undefined);

    await expect(pullImages(['image:missing'], { runner, sleep }))
      .rejects.toThrow('docker pull image:missing failed:\nPulling image\nmanifest unknown');

    expect(runner).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('stops after six transient failures and includes the last output', async () => {
    let attempts = 0;
    const runner = vi.fn(async () => {
      attempts += 1;
      return { code: 1, stdout: `Attempt ${String(attempts)}\n`, stderr: 'toomanyrequests' };
    });
    const sleep = vi.fn().mockResolvedValue(undefined);

    await expect(pullImages(['image:first', 'image:second'], { runner, sleep, random: () => 0 }))
      .rejects.toThrow('docker pull image:first failed:\nAttempt 6\ntoomanyrequests');

    expect(runner).toHaveBeenCalledTimes(6);
    expect(runner.mock.calls).toEqual(
      Array.from({ length: 6 }, () => ['docker', ['pull', 'image:first']]),
    );
    expect(sleep.mock.calls).toEqual([[2000], [4000], [8000], [16000], [30000]]);
  });

  it('waits for each pull to finish before starting the next image', async () => {
    let finishFirst = (): void => {};
    const firstFinished = new Promise<void>((resolve) => { finishFirst = resolve; });
    const runner = vi.fn(async (_command: string, args: string[]) => {
      if (args[1] === 'image:first') await firstFinished;
      return success;
    });
    const sleep = vi.fn().mockResolvedValue(undefined);

    const pulling = pullImages(['image:first', 'image:second'], { runner, sleep });
    expect(runner.mock.calls).toEqual([['docker', ['pull', 'image:first']]]);
    finishFirst();
    await pulling;

    expect(runner.mock.calls).toEqual([
      ['docker', ['pull', 'image:first']],
      ['docker', ['pull', 'image:second']],
    ]);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe('pinnedImageOrPull', () => {
  const digest = (digit: string) => `sha256:${digit.repeat(64)}`;
  const image = `registry.example/caddy@${digest('1')}`;
  const pins = { amd64: [digest('2'), digest('3')], arm64: [digest('4'), digest('5')] } as const;
  const [platformId, configId] = process.arch === 'arm64' ? pins.arm64 : pins.amd64;
  const withPins = async (
    verify: (imageIdsFile: string) => Promise<void>,
    contents = JSON.stringify({ [image]: pins }),
  ) => {
    const directory = mkdtempSync(join(tmpdir(), 'docker-pull-'));
    try {
      const file = join(directory, 'service-images.json');
      writeFileSync(file, contents);
      await verify(file);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
  const inspect = (id: string) => ['docker', ['image', 'inspect', '--format', '{{.Id}}', id]];

  it('returns a present exact id without pulling', async () => withPins(async (imageIdsFile) => {
    const runner = vi.fn().mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'no such image' })
      .mockResolvedValueOnce({ code: 0, stdout: `${configId}\n`, stderr: '' });

    await expect(pinnedImageOrPull(image, { runner, imageIdsFile })).resolves.toBe(configId);
    expect(runner.mock.calls).toEqual([inspect(platformId), inspect(configId)]);
  }));

  it.each([
    { code: 1, stdout: platformId, stderr: 'inspect failed' },
    { code: 0, stdout: `sha256:${'a'.repeat(64)}\n`, stderr: '' },
  ])('falls back to the reference when inspect reports %j', async (result) => withPins(async (imageIdsFile) => {
    const runner = vi.fn().mockResolvedValueOnce(result).mockResolvedValueOnce(result).mockResolvedValueOnce(success);

    await expect(pinnedImageOrPull(image, { runner, imageIdsFile })).resolves.toBe(image);
    expect(runner.mock.calls).toEqual([inspect(platformId), inspect(configId), ['docker', ['pull', image]]]);
  }));

  it('pulls an unlisted image without inspecting', async () => withPins(async (imageIdsFile) => {
    const unlisted = `registry.example/caddy@sha256:${'a'.repeat(64)}`;
    const runner = vi.fn().mockResolvedValue(success);

    await expect(pinnedImageOrPull(unlisted, { runner, imageIdsFile })).resolves.toBe(unlisted);
    expect(runner.mock.calls).toEqual([['docker', ['pull', unlisted]]]);
  }));

  it('returns the first pinned id without inspecting later ids or pulling', async () => withPins(async (imageIdsFile) => {
    const runner = vi.fn().mockResolvedValueOnce({ code: 0, stdout: `${platformId}\n`, stderr: '' });

    await expect(pinnedImageOrPull(image, { runner, imageIdsFile })).resolves.toBe(platformId);
    expect(runner.mock.calls).toEqual([inspect(platformId)]);
  }));

  it.each([
    ['invalid JSON', '{'],
    ['an invalid image entry', JSON.stringify({ [image]: { amd64: ['not a digest'] } })],
  ])('pulls without inspecting when the ids file contains %s', async (_case, contents) => withPins(async (imageIdsFile) => {
    const runner = vi.fn().mockResolvedValue(success);

    await expect(pinnedImageOrPull(image, { runner, imageIdsFile })).resolves.toBe(image);
    expect(runner.mock.calls).toEqual([['docker', ['pull', image]]]);
  }, contents));

  it('pulls without inspecting when the ids file is unreadable', async () => {
    const runner = vi.fn().mockResolvedValue(success);
    const imageIdsFile = new URL('../ci/nonexistent-service-images.json', import.meta.url);

    await expect(pinnedImageOrPull(image, { runner, imageIdsFile })).resolves.toBe(image);
    expect(runner.mock.calls).toEqual([['docker', ['pull', image]]]);
  });
});

describe('backoffDelayMs', () => {
  it('doubles from two seconds and caps the base delay at thirty seconds', () => {
    expect([1, 2, 3, 4, 5, 6].map((attempt) => backoffDelayMs(attempt, () => 0)))
      .toEqual([2000, 4000, 8000, 16000, 30000, 30000]);
  });

  it('adds up to one second of jitter after capping the base delay', () => {
    expect(backoffDelayMs(1, () => 0.5)).toBe(2500);
    expect(backoffDelayMs(6, () => 0.999)).toBe(30999);
  });
});

describe('isTransientPullFailure', () => {
  it.each([
    'toomanyrequests: pull rate limit exceeded',
    'Rate exceeded',
    'net/http: TLS handshake timeout',
    'unexpected EOF',
    'read: connection reset by peer',
    'TOOMANYREQUESTS',
    'rate EXCEEDED',
  ])('recognizes %s', (output) => {
    expect(isTransientPullFailure(output)).toBe(true);
  });

  it.each(['', 'manifest unknown', 'permission denied', 'Cannot connect to the Docker daemon'])
    ('rejects %s', (output) => {
      expect(isTransientPullFailure(output)).toBe(false);
    });
});

describe('dockerfileBaseImages', () => {
  it('skips FROM flags and stage references', () => {
    const dockerfile = [
      'FROM --platform=$BUILDPLATFORM registry.example/node:24 AS builder',
      'FROM registry.example/node:24 AS prod-deps',
      'FROM --platform=linux/amd64 registry.example/node:24-slim AS runtime',
      'FROM builder AS assets',
    ].join('\n');

    expect(dockerfileBaseImages(dockerfile)).toEqual(['registry.example/node:24', 'registry.example/node:24-slim']);
  });

  it('returns only pullable references for the production Dockerfile', () => {
    const images = dockerfileBaseImages(readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8'));

    expect(images.length).toBeGreaterThan(0);
    for (const image of images) expect(image).toMatch(/^[a-z0-9][^\s$]*@sha256:[0-9a-f]{64}$/u);
  });
});
