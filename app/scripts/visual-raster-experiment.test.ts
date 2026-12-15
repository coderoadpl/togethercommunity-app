import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { ARMS, LAUNCHES, LOADS_PER_LAUNCH, notRunEntries, planEntries, STORY_SELECTION, summarizeStory, withinDeadline, type Arm, type Sample } from './visual-raster-experiment.js';

const sample = (story: string, arm: Arm, launch: number, load: number, shot: number, sha256 = 'aaa'): Sample =>
  ({ story, arm, launch, load, shot, sha256, bytes: 100, milliseconds: 10 });

describe('visual priming measurement probe', () => {
  it('uses the desktop telemetry story and unconditional single-prime arms', () => {
    expect(STORY_SELECTION).toEqual([{ screen: 'telemetry-overview', viewport: 'desktop' }]);
    expect(ARMS).toEqual(['control', 'prime-clip', 'prime-viewport', 'traced-control']);
  });

  it('balances 152 loads per primary arm and 40 traced controls over four launches', () => {
    const plan = planEntries(['telemetry-overview'], LAUNCHES, LOADS_PER_LAUNCH, 1);
    expect(plan).toHaveLength(496);
    for (let launch = 1; launch <= LAUNCHES; launch += 1) {
      for (const arm of ARMS) expect(plan.filter((entry) => entry.launch === launch && entry.arm === arm)).toHaveLength(arm === 'traced-control' ? 10 : 38);
    }
    expect(plan.slice(0, 4).map(({ arm }) => arm)).toEqual(['control', 'prime-clip', 'prime-viewport', 'traced-control']);
    expect(plan.slice(4, 7).map(({ arm }) => arm)).toEqual(['prime-clip', 'prime-viewport', 'control']);
    expect(plan.filter((entry) => entry.launch === 2).slice(0, 3).map(({ arm }) => arm)).toEqual(['prime-clip', 'prime-viewport', 'control']);
    expect(new Set(plan.map((entry) => `${String(entry.launch)}/${String(entry.load)}/${entry.arm}`)).size).toBe(plan.length);
  });

  it('keeps later shots out of first-shot hash frequencies', () => {
    expect(summarizeStory('a', 'control', [
      sample('a', 'control', 1, 1, 1), sample('a', 'control', 1, 1, 2, 'later'),
      sample('a', 'control', 2, 1, 1), sample('b', 'control', 1, 1, 1, 'other'),
    ])).toMatchObject({ story: 'a', arm: 'control', launches: 2, loads: 2, firstShotHashes: [{ sha256: 'aaa', count: 2 }], laterShots: [{ shot: 2, sha256: 'later' }] });
  });

  it('accounts for every missing entry', () => {
    const plan = planEntries(['a'], 1, 1, 1);
    expect(notRunEntries(plan, [sample('a', 'control', 1, 1, 1)])).toHaveLength(3);
    expect(notRunEntries(plan, plan.map((entry) => sample(entry.story, entry.arm, entry.launch, entry.load, 1)))).toEqual([]);
  });

  it('bounds a hanging entry without waiting for the operation to finish', async () => {
    await expect(withinDeadline(performance.now() + 10, () => new Promise<never>(() => undefined))).rejects.toThrow('wall-clock deadline');
    await expect(withinDeadline(performance.now() + 1000, () => Promise.resolve('finished'))).resolves.toBe('finished');
  });
});
