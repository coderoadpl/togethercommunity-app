import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { notRunEntries, planEntries, summarizeStory, withinDeadline, type Sample } from './visual-raster-experiment.js';

const sample = (story: string, launch: number, load: number, shot: number, sha256 = 'aaa', milliseconds = 10): Sample =>
  ({ story, launch, load, shot, sha256, bytes: 100, milliseconds });

describe('visual software raster stress probe', () => {
  it('gives every story its first load before repeats and every first launch before the second', () => {
    expect(planEntries(['a', 'b', 'c'], 2, 2, 40)).toEqual([
      ...['a', 'b', 'c'].map((story) => ({ story, launch: 1, load: 1, shots: 40 })),
      ...['a', 'b', 'c'].map((story) => ({ story, launch: 1, load: 2, shots: 40 })),
      ...['a', 'b', 'c'].map((story) => ({ story, launch: 2, load: 1, shots: 40 })),
      ...['a', 'b', 'c'].map((story) => ({ story, launch: 2, load: 2, shots: 40 })),
    ]);
    expect(planEntries(['a', 'b'], 1, 1, 3)).toEqual([
      { story: 'a', launch: 1, load: 1, shots: 3 },
      { story: 'b', launch: 1, load: 1, shots: 3 },
    ]);
  });

  it('aggregates hashes across launches and loads and records each minority coordinate', () => {
    const result = summarizeStory('a', [
      sample('a', 1, 1, 1, 'aaa', 10),
      sample('a', 1, 1, 2, 'bbb', 40),
      sample('a', 1, 2, 1, 'aaa', 20),
      sample('a', 2, 1, 1, 'aaa', 30),
      sample('a', 2, 1, 2, 'bbb', 50),
      sample('b', 1, 1, 1, 'ccc', 999),
    ]);
    expect(result).toEqual({
      story: 'a', launches: 2, loads: 3, shots: 5,
      hashes: [{ sha256: 'aaa', count: 3 }, { sha256: 'bbb', count: 2 }],
      majoritySha256: 'aaa',
      nonMajoritySamples: [
        { launch: 1, load: 1, shot: 2, sha256: 'bbb' },
        { launch: 2, load: 1, shot: 2, sha256: 'bbb' },
      ],
      medianMilliseconds: 30, maximumMilliseconds: 50,
    });
  });

  it('has deterministic tied majorities and even medians, and handles no measurements', () => {
    expect(summarizeStory('a', [sample('a', 1, 1, 1, 'bbb', 30), sample('a', 1, 1, 2, 'aaa', 10)]))
      .toMatchObject({ majoritySha256: 'aaa', medianMilliseconds: 20, maximumMilliseconds: 30 });
    expect(summarizeStory('a', [])).toMatchObject({ launches: 0, loads: 0, shots: 0, hashes: [], majoritySha256: null, nonMajoritySamples: [], medianMilliseconds: null, maximumMilliseconds: null });
  });

  it('accounts for every missing shot in partial and untouched entries without hiding repeats', () => {
    const plan = planEntries(['a', 'b'], 2, 2, 3);
    const samples = [sample('a', 1, 1, 1), sample('a', 1, 1, 2), sample('a', 1, 1, 3), sample('b', 1, 1, 1)];
    const notRun = notRunEntries(plan, samples);
    expect(notRun).toHaveLength(7);
    expect(notRun[0]).toEqual({ story: 'b', launch: 1, load: 1, shots: [2, 3] });
    expect(notRun.at(-1)).toEqual({ story: 'b', launch: 2, load: 2, shots: [1, 2, 3] });
    expect(notRun.reduce((sum, entry) => sum + entry.shots.length, samples.length)).toBe(24);
    expect(notRunEntries(plan, plan.flatMap((entry) => Array.from({ length: entry.shots }, (_, shot) => sample(entry.story, entry.launch, entry.load, shot + 1))))).toEqual([]);
    expect(notRunEntries([], [])).toEqual([]);
  });

  it('bounds a hanging entry without waiting for the operation to finish', async () => {
    await expect(withinDeadline(performance.now() + 10, () => new Promise<never>(() => undefined))).rejects.toThrow('wall-clock deadline');
    await expect(withinDeadline(performance.now() + 1000, () => Promise.resolve('finished'))).resolves.toBe('finished');
  });
});
