import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ALERT_GATE_STATE_VERSION, type AlertGateState, decideAlert, parseState } from './alert-gate.js';

const state = (overrides: Partial<AlertGateState> = {}): AlertGateState => ({
  version: ALERT_GATE_STATE_VERSION,
  green: true,
  paging: false,
  failing: [],
  cleared: ['health', 'deep-health'],
  ...overrides,
});

describe('alert gate', () => {
  it('stays observe-only until the monitor has been green on this environment', () => {
    const decision = decideAlert({
      previous: null,
      previousConclusion: null,
      failing: ['health'],
      checks: ['health'],
    });

    expect(decision.shouldPage).toBe(false);
    expect(decision.observeOnly).toBe(true);
    expect(decision.next.green).toBe(false);
  });

  it('does not page on the first green run either, but arms the monitor', () => {
    const decision = decideAlert({
      previous: null,
      previousConclusion: null,
      failing: [],
      checks: ['health', 'deep-health'],
    });

    expect(decision.shouldPage).toBe(false);
    expect(decision.next.green).toBe(true);
    expect(decision.next.cleared).toEqual(['deep-health', 'health']);
  });

  it('pages when a green monitor turns red', () => {
    const decision = decideAlert({
      previous: state(),
      previousConclusion: 'success',
      failing: ['deep-health'],
      checks: ['health', 'deep-health'],
    });

    expect(decision.shouldPage).toBe(true);
    expect(decision.pageable).toEqual(['deep-health']);
    expect(decision.next.paging).toBe(true);
    expect(decision.next.failing).toEqual(['deep-health']);
  });

  it('never pages twice in a row for the same failing set', () => {
    const decision = decideAlert({
      previous: state({ paging: true, failing: ['deep-health'] }),
      previousConclusion: 'failure',
      failing: ['deep-health'],
      checks: ['health', 'deep-health'],
    });

    expect(decision.shouldPage).toBe(false);
    expect(decision.observeOnly).toBe(false);
    expect(decision.next.paging).toBe(true);
  });

  it('keeps the same failing set quiet across a run the gate never reached', () => {
    const decision = decideAlert({
      previous: state({ paging: true, failing: ['deep-health'] }),
      previousConclusion: 'skipped',
      failing: ['deep-health'],
      checks: ['health', 'deep-health'],
    });

    expect(decision.shouldPage).toBe(false);
  });

  it('pages when the previous run failed outside the gate', () => {
    const decision = decideAlert({
      previous: state(),
      previousConclusion: 'failure',
      failing: ['deep-health'],
      checks: ['health', 'deep-health'],
    });

    expect(decision.shouldPage).toBe(true);
  });

  it('pages again once the failing set changes', () => {
    const decision = decideAlert({
      previous: state({ paging: true, failing: ['deep-health'] }),
      previousConclusion: 'failure',
      failing: ['deep-health', 'health'],
      checks: ['health', 'deep-health'],
    });

    expect(decision.shouldPage).toBe(true);
    expect(decision.reason).toContain('deep-health,health');
  });

  it('reports a recovery only after a page went out', () => {
    const recovered = decideAlert({
      previous: state({ paging: true, failing: ['deep-health'] }),
      previousConclusion: 'failure',
      failing: [],
      checks: ['health', 'deep-health'],
    });
    const quiet = decideAlert({
      previous: state({ paging: false, failing: ['deep-health'] }),
      previousConclusion: 'failure',
      failing: [],
      checks: ['health', 'deep-health'],
    });

    expect(recovered.recovered).toBe(true);
    expect(recovered.next.paging).toBe(false);
    expect(recovered.next.failing).toEqual([]);
    expect(quiet.recovered).toBe(false);
  });

  it('lets a check added to an armed monitor inherit observe-only until it is green', () => {
    const added = decideAlert({
      previous: state(),
      previousConclusion: 'success',
      failing: ['storage-presign'],
      checks: ['health', 'deep-health', 'storage-presign'],
    });

    expect(added.shouldPage).toBe(false);
    expect(added.observeOnly).toBe(true);
    expect(added.next.cleared).not.toContain('storage-presign');

    const green = decideAlert({
      previous: added.next,
      previousConclusion: 'failure',
      failing: [],
      checks: ['health', 'deep-health', 'storage-presign'],
    });

    expect(green.next.cleared).toContain('storage-presign');
    expect(decideAlert({
      previous: green.next,
      previousConclusion: 'success',
      failing: ['storage-presign'],
      checks: ['health', 'deep-health', 'storage-presign'],
    }).shouldPage).toBe(true);
  });

  it('clears the KSeF validator only after it has actually passed', () => {
    const attestationFailed = decideAlert({
      previous: state({ cleared: ['health-attestation'] }),
      previousConclusion: 'success',
      failing: ['health-attestation'],
      checks: ['health-attestation'],
    });
    expect(attestationFailed.next.cleared).toEqual(['health-attestation']);

    const checks = ['health-attestation', 'ksef-validator'];
    const firstValidatorFailure = decideAlert({
      previous: attestationFailed.next,
      previousConclusion: 'failure',
      failing: ['ksef-validator'],
      checks,
    });
    expect(firstValidatorFailure.shouldPage).toBe(false);
    expect(firstValidatorFailure.observeOnly).toBe(true);
    expect(firstValidatorFailure.next.cleared).toEqual(['health-attestation']);

    const green = decideAlert({
      previous: firstValidatorFailure.next,
      previousConclusion: 'failure',
      failing: [],
      checks,
    });
    expect(green.next.cleared).toContain('ksef-validator');

    const laterValidatorFailure = decideAlert({
      previous: green.next,
      previousConclusion: 'success',
      failing: ['ksef-validator'],
      checks,
    });
    expect(laterValidatorFailure.shouldPage).toBe(true);
    expect(laterValidatorFailure.pageable).toEqual(['ksef-validator']);
  });

  it('pages for the cleared checks even while a new one is still observed', () => {
    const decision = decideAlert({
      previous: state(),
      previousConclusion: 'success',
      failing: ['health', 'storage-presign'],
      checks: ['health', 'deep-health', 'storage-presign'],
    });

    expect(decision.shouldPage).toBe(true);
    expect(decision.pageable).toEqual(['health']);
  });

  it('pages for a failure outside the measured inventory instead of observing it forever', () => {
    const decision = decideAlert({
      previous: state(),
      previousConclusion: 'success',
      failing: ['unreachable'],
      checks: [],
    });

    expect(decision.shouldPage).toBe(true);
    expect(decision.pageable).toEqual(['unreachable']);
    expect(decision.next.cleared).toEqual(['deep-health', 'health']);
  });

  it('reads a recorded state, rejects invalid JSON and tolerates damaged fields', () => {
    expect(parseState('{"green":true,"paging":false,"failing":["a"],"cleared":["a","b"]}'))
      .toEqual({ green: true, paging: false, failing: ['a'], cleared: ['a', 'b'] });
    expect(parseState(`{"version":${String(ALERT_GATE_STATE_VERSION)},"green":true,"paging":false,"failing":[],"cleared":["a"]}`))
      .toEqual({ version: ALERT_GATE_STATE_VERSION, green: true, paging: false, failing: [], cleared: ['a'] });
    expect(parseState('not json')).toBeNull();
    expect(parseState('{"green":"yes","cleared":[1,"a"]}'))
      .toEqual({ green: false, paging: false, failing: [], cleared: ['a'] });
    expect(parseState('{"version":"2","green":true,"cleared":["a"]}'))
      .toEqual({ green: true, paging: false, failing: [], cleared: ['a'] });
  });
});

describe('alert gate state recorded before the version marker', () => {
  const legacy = (overrides: Partial<AlertGateState> = {}): AlertGateState => ({
    green: true,
    paging: false,
    failing: [],
    cleared: ['health', 'deep-health', 'storage-presign'],
    ...overrides,
  });
  const checks = ['health', 'deep-health', 'storage-presign'];

  it('drops the recorded clearances on the first green run and writes the current version', () => {
    const decision = decideAlert({
      previous: legacy(),
      previousConclusion: 'success',
      failing: [],
      checks: ['health', 'deep-health'],
    });

    expect(decision.shouldPage).toBe(false);
    expect(decision.recovered).toBe(false);
    expect(decision.next).toEqual({
      version: ALERT_GATE_STATE_VERSION, green: true, paging: false, failing: [], cleared: ['deep-health', 'health'],
    });
  });

  it('still pages for a recorded clearance on a red run and stays legacy until a green one', () => {
    const decision = decideAlert({
      previous: legacy(),
      previousConclusion: 'success',
      failing: ['storage-presign'],
      checks,
    });

    expect(decision.shouldPage).toBe(true);
    expect(decision.pageable).toEqual(['storage-presign']);
    expect(decision.next).toEqual({
      green: true, paging: true, failing: ['storage-presign'], cleared: ['deep-health', 'health', 'storage-presign'],
    });

    const recovered = decideAlert({
      previous: decision.next,
      previousConclusion: 'failure',
      failing: [],
      checks,
    });
    expect(recovered.recovered).toBe(true);
    expect(recovered.next.version).toBe(ALERT_GATE_STATE_VERSION);
    expect(recovered.next.cleared).toEqual(['deep-health', 'health', 'storage-presign']);
  });

  it('keeps the union of clearances once the state carries the current version', () => {
    const decision = decideAlert({
      previous: state({ cleared: ['health', 'deep-health', 'storage-presign'] }),
      previousConclusion: 'success',
      failing: [],
      checks: ['health'],
    });

    expect(decision.next.version).toBe(ALERT_GATE_STATE_VERSION);
    expect(decision.next.cleared).toEqual(['deep-health', 'health', 'storage-presign']);
  });

  it('observes a check dropped at the switch until it has passed once', () => {
    const switched = decideAlert({
      previous: legacy(),
      previousConclusion: 'success',
      failing: [],
      checks: ['health', 'deep-health'],
    });
    const firstFailure = decideAlert({
      previous: switched.next,
      previousConclusion: 'success',
      failing: ['storage-presign'],
      checks,
    });

    expect(firstFailure.shouldPage).toBe(false);
    expect(firstFailure.observeOnly).toBe(true);
    expect(firstFailure.pageable).toEqual([]);

    const passed = decideAlert({
      previous: firstFailure.next,
      previousConclusion: 'failure',
      failing: [],
      checks,
    });
    const laterFailure = decideAlert({
      previous: passed.next,
      previousConclusion: 'success',
      failing: ['storage-presign'],
      checks,
    });

    expect(laterFailure.shouldPage).toBe(true);
    expect(laterFailure.pageable).toEqual(['storage-presign']);
  });
});

const holdReason = 'the recorded state could not be read; nothing is sent and the recorded state is kept';

describe('alert gate command', () => {
  let directory: string;
  let recordedStateFile: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'alert-gate-'));
    recordedStateFile = join(directory, 'recorded.json');
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function run(stateRead: string | undefined, failing: string, previousConclusion = '', stateFile = recordedStateFile) {
    const nextStateFile = join(directory, 'next.json');
    const outputFile = join(directory, 'output');
    const summaryFile = join(directory, 'summary');
    writeFileSync(outputFile, '');
    writeFileSync(summaryFile, '');
    const stdout = execFileSync(process.execPath, [join(import.meta.dirname, 'alert-gate.ts')], {
      encoding: 'utf8',
      timeout: 5_000,
      env: {
        ...(stateRead === undefined ? {} : { ALERT_GATE_STATE_READ: stateRead }),
        ALERT_GATE_STATE_FILE: stateFile,
        ALERT_GATE_NEXT_STATE_FILE: nextStateFile,
        ALERT_GATE_MONITOR: 'prod-health.yml',
        ALERT_GATE_FAILING: failing,
        ALERT_GATE_CHECKS: 'health,deep-health',
        ALERT_GATE_PREVIOUS_CONCLUSION: previousConclusion,
        GITHUB_OUTPUT: outputFile,
        GITHUB_STEP_SUMMARY: summaryFile,
      },
    });
    const nextState = existsSync(nextStateFile) ? readFileSync(nextStateFile, 'utf8') : null;
    if (nextState !== null) renameSync(nextStateFile, recordedStateFile);
    const outputs = Object.fromEntries(readFileSync(outputFile, 'utf8').trimEnd().split('\n').map((line) => {
      const separator = line.indexOf('=');
      return [line.slice(0, separator), line.slice(separator + 1)] as const;
    }));
    return { stdout, outputs, summary: readFileSync(summaryFile, 'utf8'), nextState };
  }

  it.each([
    { name: 'a recorded state that could not be fetched', source: JSON.stringify(state()) },
    { name: 'no file at all', source: undefined },
  ])('holds on $name', ({ source }) => {
    if (source !== undefined) writeFileSync(recordedStateFile, source);

    const result = run('unreadable', 'deep-health');

    expect(result.outputs).toEqual({
      should_page: 'false', recovered: 'false', observe_only: 'false', pageable: '',
      reason: holdReason, state_written: 'false',
    });
    expect(result.nextState).toBeNull();
    expect(result.stdout).toBe(`::warning::alert gate (prod-health.yml): ${holdReason}\n`);
    expect(result.summary).toContain(`- reason: ${holdReason}`);
  });

  it('holds when a downloaded state path cannot be read as a file', () => {
    const result = run('downloaded', 'deep-health', '', directory);

    expect(result.outputs).toEqual({
      should_page: 'false', recovered: 'false', observe_only: 'false', pageable: '',
      reason: holdReason, state_written: 'false',
    });
    expect(result.nextState).toBeNull();
    expect(result.stdout).toBe(`::warning::alert gate (prod-health.yml): ${holdReason}\n`);
    expect(result.summary).toContain(`- reason: ${holdReason}`);
  });

  it('starts observe-only on a local read error when no status is passed', () => {
    const result = run(undefined, 'deep-health', '', directory);
    const reason = 'observe-only until the first green run on this environment: deep-health';

    expect(result.outputs).toEqual({
      should_page: 'false', recovered: 'false', observe_only: 'true', pageable: '',
      reason, state_written: 'true',
    });
    expect(parseState(result.nextState ?? '')).toEqual({ version: ALERT_GATE_STATE_VERSION, green: false, paging: false, failing: [], cleared: ['health'] });
    expect(result.stdout).toBe(`::notice::alert gate (prod-health.yml): ${reason}\n`);
  });

  it.each([
    { name: 'missing file', source: undefined },
    { name: 'invalid JSON', source: 'not json' },
    { name: 'JSON scalar', source: '42' },
    { name: 'JSON array', source: '[]' },
    { name: 'JSON null', source: 'null' },
  ])('replaces a fetched state that is damaged ($name) and starts observe-only with a warning', ({ source }) => {
    if (source !== undefined) writeFileSync(recordedStateFile, source);
    const warning = 'the recorded state was damaged and is replaced';
    const reason = 'observe-only until the first green run on this environment: deep-health';

    const result = run('downloaded', 'deep-health');

    expect(result.outputs).toEqual({
      should_page: 'false', recovered: 'false', observe_only: 'true', pageable: '',
      reason, state_written: 'true',
    });
    expect(parseState(result.nextState ?? '')).toEqual({ version: ALERT_GATE_STATE_VERSION, green: false, paging: false, failing: [], cleared: ['health'] });
    expect(result.stdout).toBe(`::warning::alert gate (prod-health.yml): ${warning}\n`
      + `::notice::alert gate (prod-health.yml): ${reason}\n`);
    expect(result.summary).toContain(`- reason: ${reason}\n- ${warning}\n`);
  });

  it.each([undefined, '', 'absent'])('starts observe-only when no state exists (status %s)', (status) => {
    const result = run(status, 'health');

    expect(result.outputs).toMatchObject({
      should_page: 'false', recovered: 'false', observe_only: 'true', state_written: 'true',
      reason: 'observe-only until the first green run on this environment: health',
    });
    expect(parseState(result.nextState ?? '')?.green).toBe(false);
    expect(result.stdout).toMatch(/^::notice::/);
  });

  it('ignores a stray recorded state when the status is absent', () => {
    writeFileSync(recordedStateFile, JSON.stringify(state()));

    const result = run('absent', 'deep-health', 'success');

    expect(result.outputs).toMatchObject({
      should_page: 'false', recovered: 'false', observe_only: 'true', state_written: 'true',
    });
    expect(parseState(result.nextState ?? '')).toEqual({ version: ALERT_GATE_STATE_VERSION, green: false, paging: false, failing: [], cleared: ['health'] });
  });

  it('still reads the available state when no status is passed', () => {
    writeFileSync(recordedStateFile, JSON.stringify(state()));

    expect(run(undefined, 'deep-health', 'success').outputs).toMatchObject({
      should_page: 'true', pageable: 'deep-health', state_written: 'true',
    });
  });

  it('reads a state recorded before the version marker and writes the current version on a green run', () => {
    writeFileSync(recordedStateFile, '{\n  "green": true,\n  "paging": false,\n  "failing": [],\n  "cleared": ["deep-health", "health", "reseed"]\n}\n');

    const red = run('downloaded', 'reseed', 'success');
    expect(red.outputs).toMatchObject({ should_page: 'true', pageable: 'reseed', state_written: 'true' });
    expect(JSON.parse(red.nextState ?? '{}')).not.toHaveProperty('version');

    const green = run('downloaded', '', 'failure');
    expect(green.outputs).toMatchObject({ should_page: 'false', recovered: 'true', state_written: 'true' });
    expect(parseState(green.nextState ?? '')).toEqual({
      version: ALERT_GATE_STATE_VERSION, green: true, paging: false, failing: [], cleared: ['deep-health', 'health'],
    });
  });

  it('pages for a held failure once it can read the green state, then recovers', () => {
    const green = run('absent', '');
    expect(green.outputs).toMatchObject({ should_page: 'false', state_written: 'true' });
    expect(parseState(green.nextState ?? '')?.green).toBe(true);

    const held = run('unreadable', 'deep-health', 'success');
    expect(held.outputs).toMatchObject({ should_page: 'false', recovered: 'false', state_written: 'false' });
    expect(readFileSync(recordedStateFile, 'utf8')).toBe(green.nextState);

    const failed = run('downloaded', 'deep-health', 'failure');
    expect(failed.outputs).toMatchObject({
      should_page: 'true', recovered: 'false', pageable: 'deep-health', state_written: 'true',
    });
    expect(run('downloaded', '', 'failure').outputs).toMatchObject({
      should_page: 'false', recovered: 'true', state_written: 'true',
    });
  });

  it('keeps an open incident through a held green run and announces recovery on the next green', () => {
    run('absent', '');
    const failed = run('downloaded', 'deep-health', 'success');
    expect(failed.outputs).toMatchObject({ should_page: 'true', state_written: 'true' });

    const held = run('unreadable', '', 'failure');
    expect(held.outputs).toMatchObject({ should_page: 'false', recovered: 'false', state_written: 'false' });
    expect(readFileSync(recordedStateFile, 'utf8')).toBe(failed.nextState);

    expect(run('downloaded', '', 'success').outputs).toMatchObject({
      should_page: 'false', recovered: 'true', state_written: 'true',
    });
  });

  it('does not arm an observe-only monitor during a held green run', () => {
    const initial = run('absent', 'health');
    expect(initial.outputs).toMatchObject({ observe_only: 'true', state_written: 'true' });

    const held = run('unreadable', '', 'failure');
    expect(held.outputs).toMatchObject({ should_page: 'false', recovered: 'false', state_written: 'false' });
    expect(readFileSync(recordedStateFile, 'utf8')).toBe(initial.nextState);

    expect(run('downloaded', 'health', 'success').outputs).toMatchObject({
      should_page: 'false', observe_only: 'true', state_written: 'true',
    });
  });
});
