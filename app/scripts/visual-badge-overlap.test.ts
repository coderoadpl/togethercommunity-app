import { describe, expect, it } from 'vitest';
import { deriveOverlapBoxes, summarizeOverlapHashes } from './visual-badge-overlap.js';

const bell = { left: 10.25, top: 16.25, right: 30.25, bottom: 36.25 };
const badge = { left: 21.25, top: 7.25, right: 39.25, bottom: 25.25 };
const digit = { left: 27.1, top: 10.2, right: 33.4, bottom: 23.8 };
const viewport = { width: 100, height: 100 };

describe('badge experiment crop boxes', () => {
  it('rounds the bell–badge intersection with a fixed margin but no digit margin', () => {
    expect(deriveOverlapBoxes(bell, badge, digit, viewport)).toEqual({
      overlapBox: { left: 19, top: 14, width: 14, height: 14 },
      digitBox: { left: 27, top: 10, width: 7, height: 14 },
    });
  });

  it('clips to the viewport and keeps the digit crop inside the badge', () => {
    expect(deriveOverlapBoxes(bell, badge, { ...digit, bottom: 26.4 }, { width: 32, height: 26 })).toEqual({
      overlapBox: { left: 19, top: 14, width: 13, height: 12 },
      digitBox: { left: 27, top: 10, width: 5, height: 16 },
    });
  });

  it('rejects disjoint geometry and fully offscreen crops', () => {
    expect(() => deriveOverlapBoxes({ ...bell, right: 20 }, badge, digit, viewport)).toThrow('do not overlap');
    expect(() => deriveOverlapBoxes(bell, badge, digit, { width: 15, height: 10 })).toThrow('outside the viewport');
  });
});

describe('badge experiment hash summary', () => {
  it('counts exact overlaps independently by screen and arm', () => {
    expect(summarizeOverlapHashes([
      { screen: 'course', arm: 'control', overlapSha256: 'A' },
      { screen: 'course', arm: 'candidate', overlapSha256: 'A' },
      { screen: 'course', arm: 'control', overlapSha256: 'B' },
      { screen: 'course', arm: 'candidate', overlapSha256: 'A' },
      { screen: 'course', arm: 'control', overlapSha256: 'A' },
      { screen: 'start', arm: 'control', overlapSha256: 'B' },
    ])).toEqual([
      { screen: 'course', arm: 'control', distinctOverlapHashes: 2, occurrencesByHash: { A: 2, B: 1 } },
      { screen: 'course', arm: 'candidate', distinctOverlapHashes: 1, occurrencesByHash: { A: 2 } },
      { screen: 'start', arm: 'control', distinctOverlapHashes: 1, occurrencesByHash: { B: 1 } },
    ]);
    expect(summarizeOverlapHashes([])).toEqual([]);
  });
});
