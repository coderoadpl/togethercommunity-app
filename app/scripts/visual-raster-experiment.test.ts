import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { ARMS, notRunEntries, planEntries, STORY_SELECTION, summarizeStory, withinDeadline, type Arm, type Sample } from './visual-raster-experiment.js';

const sample = (story: string, arm: Arm, launch: number, load: number, shot: number, sha256 = 'aaa'): Sample =>
  ({ story, arm, launch, load, shot, sha256, bytes: 100, milliseconds: 10 });

describe('visual final repaint probe', () => {
  it('interleaves both arms for every story and reverses the order on the next load and launch', () => {
    const plan = planEntries(['a', 'b'], 2, 2, 1);
    expect(plan.slice(0, 4)).toEqual([
      { story: 'a', arm: 'control', launch: 1, load: 1, shots: 1 },
      { story: 'a', arm: 'treatment', launch: 1, load: 1, shots: 1 },
      { story: 'b', arm: 'treatment', launch: 1, load: 1, shots: 1 },
      { story: 'b', arm: 'control', launch: 1, load: 1, shots: 1 },
    ]);
    expect(plan.slice(4, 6).map((entry) => entry.arm)).toEqual(['treatment', 'control']);
    expect(plan.slice(8, 10).map((entry) => entry.arm)).toEqual(['treatment', 'control']);
    expect(plan).toHaveLength(16);
  });

  it('plans sixteen first loads per arm and story over two launches without later shots', () => {
    expect(STORY_SELECTION).toHaveLength(11);
    expect(STORY_SELECTION).toContainEqual({ screen: 'panel-dashboard', viewport: 'desktop' });
    expect(STORY_SELECTION).toContainEqual({ screen: 'telemetry-overview', viewport: 'mobile' });
    const stories = STORY_SELECTION.map(({ screen, viewport }) => `${screen}/${viewport}`);
    const plan = planEntries(stories, 2, 8, 1);
    expect(plan).toHaveLength(352);
    for (const story of stories) for (const arm of ARMS) {
      const entries = plan.filter((entry) => entry.story === story && entry.arm === arm);
      expect(entries).toHaveLength(16);
      expect(new Set(entries.map((entry) => entry.launch)).size).toBe(2);
    }
  });

  it('keeps later shots and the other arm out of first-shot hash frequencies', () => {
    expect(summarizeStory('a', 'treatment', [
      sample('a', 'treatment', 1, 1, 1),
      sample('a', 'treatment', 1, 1, 2, 'later'),
      sample('a', 'treatment', 2, 1, 1),
      sample('a', 'control', 1, 1, 1, 'control'),
      sample('b', 'treatment', 1, 1, 1, 'other'),
    ])).toMatchObject({
      story: 'a', arm: 'treatment', launches: 2, loads: 2,
      firstShotHashes: [{ sha256: 'aaa', count: 2 }],
      laterShots: [{ shot: 2, sha256: 'later' }],
    });
    expect(summarizeStory('missing', 'control', [])).toMatchObject({ loads: 0, firstShotHashes: [], laterShots: [] });
  });

  it('accounts for missing shots separately in each arm', () => {
    const plan = planEntries(['a'], 1, 1, 3);
    expect(notRunEntries(plan, [sample('a', 'control', 1, 1, 1)])).toEqual([
      { story: 'a', arm: 'control', launch: 1, load: 1, shots: [2, 3] },
      { story: 'a', arm: 'treatment', launch: 1, load: 1, shots: [1, 2, 3] },
    ]);
    expect(notRunEntries(plan, plan.flatMap((entry) => Array.from({ length: entry.shots }, (_, shot) => sample(entry.story, entry.arm, entry.launch, entry.load, shot + 1))))).toEqual([]);
  });

  it('bounds a hanging entry without waiting for the operation to finish', async () => {
    await expect(withinDeadline(performance.now() + 10, () => new Promise<never>(() => undefined))).rejects.toThrow('wall-clock deadline');
    await expect(withinDeadline(performance.now() + 1000, () => Promise.resolve('finished'))).resolves.toBe('finished');
  });
});
