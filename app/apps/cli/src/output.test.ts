import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { err, ok, type AppError, type Result } from '#core/domain/index.js';

import { emit, orderStatusLabel, terminalSafeText } from './output.js';

let stdout: string[];
let stderr: string[];

beforeEach(() => {
  stdout = [];
  stderr = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    stdout.push(String(line));
  });
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    stderr.push(String(line));
  });
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

const emitResult = <T>(result: Result<T, AppError>, json: boolean, human: (value: T) => string): void =>
  emit(result, json, human);

describe('emit — human mode', () => {
  it('prints the human string to stdout and leaves exit code unset on success', () => {
    emitResult(ok({ id: 'p1' }), false, (v) => `product ${v.id}`);
    expect(stdout).toEqual(['product p1']);
    expect(stderr).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });

  it('prints error(code): message to stderr and maps the exit code from the taxonomy', () => {
    emitResult(err({ code: 'unauthorized', message: 'log in' }), false, () => 'unused');
    expect(stdout).toEqual([]);
    expect(stderr).toEqual(['error(unauthorized): log in']);
    expect(process.exitCode).toBe(3);
  });

  it('names the element or attribute a lesson content refusal carries in its details', () => {
    emitResult(err({ code: 'validation', message: 'Block 2: the HTML holds an element that is not allowed', details: { refusedElement: 'script' } }), false, () => 'unused');
    emitResult(err({ code: 'validation', message: 'Block 1: the HTML holds an attribute that is not allowed', details: { refusedElement: 'p', refusedAttribute: 'onclick' } }), false, () => 'unused');
    emitResult(err({ code: 'validation', message: 'Block 1: the HTML holds an element that is not allowed', details: { refusedElement: 'x\u202ey' } }), false, () => 'unused');
    expect(stderr).toEqual([
      'error(validation): Block 2: the HTML holds an element that is not allowed (<script>)',
      'error(validation): Block 1: the HTML holds an attribute that is not allowed (attribute onclick on <p>)',
      'error(validation): Block 1: the HTML holds an element that is not allowed (<x\\u202ey>)',
    ]);
  });

  it('writes a tag character of a refused name as an escape of its whole code point', () => {
    expect(terminalSafeText('a\u{e0041}b')).toBe('a\\u{e0041}b');
  });

  it('keeps the refused element out of the json envelope message', () => {
    emitResult(err({ code: 'validation', message: 'Block 2: the HTML holds an element that is not allowed', details: { refusedElement: 'script' } }), true, () => 'unused');
    expect(JSON.parse(stdout[0] ?? '')).toEqual({
      ok: false, error: { code: 'validation', message: 'Block 2: the HTML holds an element that is not allowed', details: { refusedElement: 'script' } },
    });
  });
});

describe('emit — json mode', () => {
  it('writes every terminal-spoofing character as a JSON escape and parses back to the same value', () => {
    const value = { name: 'Clay\u0085\u202eglaze\u2066', note: ['line\u2028break', 'tag\u{e0001}end'], 'key\u202e': 'ok' };
    emitResult(ok(value), true, () => 'ignored');
    const printed = stdout[0] ?? '';
    for (const character of ['\u0085', '\u202e', '\u2066', '\u2028', '\u{e0001}']) expect(printed).not.toContain(character);
    expect(printed).toContain('Clay\\u0085\\u202eglaze\\u2066');
    expect(printed).toContain('tag\\udb40\\udc01end');
    expect(JSON.parse(printed)).toEqual({ ok: true, data: value });
  });

  it('prints ordinary letters and an emoji unchanged', () => {
    const value = { title: '\u017b\u00f3\u0142ta glazura \u{1f3fa}', note: 'Za\u017c\u00f3\u0142\u0107 g\u0119\u015bl\u0105 ja\u017a\u0144' };
    emitResult(ok(value), true, () => 'ignored');
    expect(stdout[0]).toBe(JSON.stringify({ ok: true, data: value }, null, 2));
    expect(JSON.parse(stdout[0] ?? '')).toEqual({ ok: true, data: value });
  });

  it('prints exactly one success envelope and no exit code', () => {
    emitResult(ok({ n: 1 }), true, () => 'ignored');
    expect(stdout).toHaveLength(1);
    expect(JSON.parse(stdout[0] ?? '')).toEqual({ ok: true, data: { n: 1 } });
    expect(stderr).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });

  it('prints exactly one error envelope on stdout and still sets the exit code', () => {
    emitResult(err({ code: 'not_found', message: 'gone' }), true, () => 'ignored');
    expect(stdout).toHaveLength(1);
    expect(JSON.parse(stdout[0] ?? '')).toEqual({ ok: false, error: { code: 'not_found', message: 'gone' } });
    expect(process.exitCode).toBe(5);
  });
});

describe('emit — exit code per error kind', () => {
  it.each([
    ['validation', 2],
    ['unauthorized', 3],
    ['invalid_credentials', 3],
    ['forbidden', 4],
    ['not_found', 5],
    ['conflict', 6],
    ['tenant_not_found', 7],
    ['integration_not_configured', 8],
    ['integration_auth', 9],
    ['internal', 10],
    ['integration_unavailable', 11],
  ] as const)('maps %s to exit %d', (code, exit) => {
    emitResult(err({ code, message: code }), true, () => '');
    expect(process.exitCode).toBe(exit);
  });
});

describe('orderStatusLabel', () => {
  it.each([
    [{ status: 'paid' }, 'paid'],
    [{ status: 'refunded', cancelReason: null }, 'refunded'],
    [{ status: 'paid', cancelReason: 'out_of_stock', refundJobStatus: null }, 'paid (cancelled: out_of_stock)'],
    [{ status: 'refunded', cancelReason: 'out_of_stock', refundJobStatus: 'succeeded' }, 'refunded (cancelled: out_of_stock, refund succeeded)'],
  ])('labels %j as %s', (order, label) => {
    expect(orderStatusLabel(order)).toBe(label);
  });
});

describe('terminalSafeText', () => {
  it('shows control, direction and line separator characters and a backslash as visible escapes, and keeps every other character', () => {
    expect(terminalSafeText('a\u0000\u0007\t\n\u001b\u007f\u0080\u009b\u061c\u200e\u200f\u2028\u2029\u202a\u202e\u2066\u2069\\z'))
      .toBe(String.raw`a\u0000\u0007\u0009\u000a\u001b\u007f\u0080\u009b\u061c\u200e\u200f\u2028\u2029\u202a\u202e\u2066\u2069\\z`);
    expect(terminalSafeText('shop:catalog:read \u00e9\u{1F600} \u200d')).toBe('shop:catalog:read \u00e9\u{1F600} \u200d');
  });
});
