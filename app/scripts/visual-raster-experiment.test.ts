import { performance } from 'node:perf_hooks';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { includesViewport, VIEWPORTS } from './visual-screen-inventory.js';
import { describe, expect, it } from 'vitest';
import { ACTIVE_ARMS, catalogScreens, clipBounds, LAUNCHES, LOADS_PER_LAUNCH, notRunEntries, planEntries, STORY_SELECTION, summarizeStory, withinDeadline, type Arm, type Sample } from './visual-raster-experiment.js';

const sample = (story: string, arm: Arm, launch: number, load: number, shot: number, sha256 = 'aaa'): Sample =>
  ({ story, arm, launch, load, shot, sha256, bytes: 100, milliseconds: 10 });

describe('visual clip measurement probe', () => {
  it('uses mobile telemetry before desktop and includes server HTML in the catalog', () => {
    expect(STORY_SELECTION).toEqual([{ screen: 'telemetry-overview', viewport: 'mobile' }, { screen: 'telemetry-overview', viewport: 'desktop' }]);
    const screens = catalogScreens();
    expect(new Set(screens.map((screen) => screen.name)).size).toBe(screens.length);
    expect(screens.some((screen) => screen.name === 'telemetry-overview')).toBe(true);
    expect(screens.some((screen) => screen.name === 'hosted-legal-document')).toBe(true);
    expect(ACTIVE_ARMS).toEqual(['amp-control', 'amp-clips', 'wait-control']);
  });

  it('covers exactly every committed golden', () => {
    const expected = catalogScreens().flatMap((spec) => VIEWPORTS.filter((viewport) => includesViewport(spec, viewport)).map((viewport) => `${spec.name}--shadcn--${viewport.name}.png`));
    const goldens = readdirSync(resolve('tasks/visual-goldens')).filter((file) => file.endsWith('.png'));
    expect(expected.sort()).toEqual(goldens.sort());
  });

  it('rotates 90 loads per amplified arm and 60 wait controls over three launches', () => {
    const plan = planEntries(['telemetry-overview'], LAUNCHES, LOADS_PER_LAUNCH, 1);
    expect(plan).toHaveLength(240);
    for (let launch = 1; launch <= LAUNCHES; launch += 1) {
      for (const arm of ACTIVE_ARMS) expect(plan.filter((entry) => entry.launch === launch && entry.arm === arm)).toHaveLength(arm === 'wait-control' ? 20 : 30);
    }
    expect(plan.slice(0, 3).map(({ arm }) => arm)).toEqual(['amp-control', 'amp-clips', 'wait-control']);
    expect(plan.slice(3, 6).map(({ arm }) => arm)).toEqual(['amp-clips', 'wait-control', 'amp-control']);
    expect(plan.filter((entry) => entry.launch === 2).slice(0, 3).map(({ arm }) => arm)).toEqual(['amp-clips', 'wait-control', 'amp-control']);
    expect(new Set(plan.map((entry) => `${String(entry.launch)}/${String(entry.load)}/${entry.arm}`)).size).toBe(plan.length);
  });

  it('tiles the full height exactly once, including a shorter last clip', () => {
    const clips = clipBounds(1440, 9854);
    expect(clips).toHaveLength(11);
    expect(clips.at(-1)).toEqual({ x: 0, y: 9000, width: 1440, height: 854 });
    expect(clips.reduce((height, clip) => height + clip.height, 0)).toBe(9854);
    expect(clipBounds(390, 844)).toEqual([{ x: 0, y: 0, width: 390, height: 844 }]);
  });

  it('keeps later shots out of first-shot hash frequencies', () => {
    expect(summarizeStory('a', 'amp-control', [
      sample('a', 'amp-control', 1, 1, 1), sample('a', 'amp-control', 1, 1, 2, 'later'),
      sample('a', 'amp-control', 2, 1, 1), sample('b', 'amp-control', 1, 1, 1, 'other'),
    ])).toMatchObject({ story: 'a', arm: 'amp-control', launches: 2, loads: 2, firstShotHashes: [{ sha256: 'aaa', count: 2 }], laterShots: [{ shot: 2, sha256: 'later' }] });
  });

  it('accounts for every missing entry', () => {
    const plan = planEntries(['a'], 1, 1, 1);
    expect(notRunEntries(plan, [sample('a', 'amp-control', 1, 1, 1)])).toHaveLength(2);
    expect(notRunEntries(plan, plan.map((entry) => sample(entry.story, entry.arm, entry.launch, entry.load, 1)))).toEqual([]);
  });

  it('bounds a hanging entry without waiting for the operation to finish', async () => {
    await expect(withinDeadline(performance.now() + 10, () => new Promise<never>(() => undefined))).rejects.toThrow('wall-clock deadline');
    await expect(withinDeadline(performance.now() + 1000, () => Promise.resolve('finished'))).resolves.toBe('finished');
  });
});
