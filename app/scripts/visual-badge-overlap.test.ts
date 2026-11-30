import { crc32, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { cropRgba, decodePng, deriveOverlapBoxes, encodeEnlargedPng, summarizeOverlapHashes } from './visual-badge-overlap.js';

const pngChunk = (type: string, body: Buffer) => {
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typed));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, typed, checksum]);
};

const filteredPng = (width: number, channels: 3 | 4, rows: readonly number[][], filters: readonly number[]) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(rows.length, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(channels === 4 ? 6 : 2, 9);
  const at = (y: number, x: number) => (x < 0 || y < 0 ? 0 : rows[y]?.[x] ?? 0);
  const paeth = (left: number, up: number, upLeft: number) => {
    const distances = [left, up, upLeft].map((value) => Math.abs(left + up - upLeft - value));
    return [left, up, upLeft][distances.indexOf(Math.min(...distances))] ?? 0;
  };
  const scanlines = rows.flatMap((row, y) => [filters[y] ?? 0, ...row.map((value, x) => {
    const left = at(y, x - channels);
    const up = at(y - 1, x);
    const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, at(y - 1, x - channels))][filters[y] ?? 0] ?? 0;
    return (value - predicted) & 255;
  })]);
  const data = deflateSync(Buffer.from(scanlines));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header),
    pngChunk('IDAT', data.subarray(0, 5)), pngChunk('IDAT', data.subarray(5)), pngChunk('IEND', Buffer.alloc(0)),
  ]);
};

const sampleRows = (width: number, channels: number, height: number) =>
  Array.from({ length: height }, (_, y) => Array.from({ length: width * channels }, (_, x) => (x * 37 + y * 101 + x * y * 13) % 256));

describe('badge experiment pixel access', () => {
  it('reverses every row filter of an RGBA screenshot split over two data chunks', () => {
    const rows = sampleRows(3, 4, 5);
    const image = decodePng(filteredPng(3, 4, rows, [0, 1, 2, 3, 4]));
    expect({ width: image.width, height: image.height, channels: image.channels }).toEqual({ width: 3, height: 5, channels: 4 });
    expect([...image.pixels]).toEqual(rows.flat());
  });

  it('crops an RGB screenshot into opaque RGBA pixels', () => {
    const rows = sampleRows(4, 3, 3);
    const image = decodePng(filteredPng(4, 3, rows, [4, 3, 1]));
    expect([...cropRgba(image, { left: 1, top: 1, width: 2, height: 2 })]).toEqual([1, 2].flatMap((y) => [1, 2].flatMap((x) => [...(rows[y]?.slice(x * 3, x * 3 + 3) ?? []), 255])));
    expect(() => cropRgba(image, { left: 3, top: 0, width: 2, height: 1 })).toThrow('outside the screenshot');
  });

  it('writes an enlarged PNG that repeats each source pixel', () => {
    const rgba = Buffer.from([1, 2, 3, 255, 4, 5, 6, 255]);
    const image = decodePng(encodeEnlargedPng(rgba, { width: 2, height: 1 }, 3));
    expect({ width: image.width, height: image.height }).toEqual({ width: 6, height: 3 });
    expect([...cropRgba(image, { left: 2, top: 2, width: 2, height: 1 })]).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
  });

  it('refuses a screenshot that is not an 8-bit RGB or RGBA PNG', () => {
    expect(() => decodePng(Buffer.from('not a png'))).toThrow('is not a PNG');
  });
});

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
