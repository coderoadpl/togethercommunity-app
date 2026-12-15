import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { ARMS, CLUSTERS, LAUNCHES, LOADS_PER_LAUNCH, notRunEntries, planEntries, STORY_SELECTION, summarizeStory, withinDeadline, type Arm, type Sample } from './visual-raster-experiment.js';

const sample = (story: string, arm: Arm, launch: number, load: number, shot: number, sha256 = 'aaa'): Sample =>
  ({ story, arm, launch, load, shot, sha256, bytes: 100, milliseconds: 10 });

describe('visual cause measurement probe', () => {
  it('uses only the desktop telemetry story without a repaint arm', () => {
    expect(STORY_SELECTION).toEqual([{ screen: 'telemetry-overview', viewport: 'desktop' }]);
    expect(ARMS).toEqual(['control']);
    expect(CLUSTERS).toHaveLength(11);
  });

  it('plans 96 independent navigations and two full-page shots over four launches', () => {
    const plan = planEntries(['telemetry-overview'], LAUNCHES, LOADS_PER_LAUNCH, 2);
    expect(plan).toHaveLength(96);
    expect(plan[0]).toEqual({ story: 'telemetry-overview', arm: 'control', launch: 1, load: 1, shots: 2 });
    expect(plan[24]).toEqual({ story: 'telemetry-overview', arm: 'control', launch: 2, load: 1, shots: 2 });
    expect(plan[95]).toEqual({ story: 'telemetry-overview', arm: 'control', launch: 4, load: 24, shots: 2 });
  });

  it('keeps later shots out of first-shot hash frequencies', () => {
    expect(summarizeStory('a', 'control', [
      sample('a', 'control', 1, 1, 1),
      sample('a', 'control', 1, 1, 2, 'later'),
      sample('a', 'control', 2, 1, 1),
      sample('b', 'control', 1, 1, 1, 'other'),
    ])).toMatchObject({
      story: 'a', arm: 'control', launches: 2, loads: 2,
      firstShotHashes: [{ sha256: 'aaa', count: 2 }],
      laterShots: [{ shot: 2, sha256: 'later' }],
    });
    expect(summarizeStory('missing', 'control', [])).toMatchObject({ loads: 0, firstShotHashes: [], laterShots: [] });
  });

  it('accounts for a missing second shot and missing loads', () => {
    const plan = planEntries(['a'], 1, 2, 2);
    expect(notRunEntries(plan, [sample('a', 'control', 1, 1, 1)])).toEqual([
      { story: 'a', arm: 'control', launch: 1, load: 1, shots: [2] },
      { story: 'a', arm: 'control', launch: 1, load: 2, shots: [1, 2] },
    ]);
    expect(notRunEntries(plan, plan.flatMap((entry) => Array.from({ length: entry.shots }, (_, shot) => sample(entry.story, entry.arm, entry.launch, entry.load, shot + 1))))).toEqual([]);
  });

  it('bounds a hanging entry without waiting for the operation to finish', async () => {
    await expect(withinDeadline(performance.now() + 10, () => new Promise<never>(() => undefined))).rejects.toThrow('wall-clock deadline');
    await expect(withinDeadline(performance.now() + 1000, () => Promise.resolve('finished'))).resolves.toBe('finished');
  });
});
