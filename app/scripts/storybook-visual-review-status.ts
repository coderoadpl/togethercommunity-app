import { realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

type Phase = 'preflight' | 'capture' | 'compare' | 'fixture' | 'complete';
type Stop = 'capture-startup' | 'raster-pin' | 'coverage-inventory' | 'storybook-index' | 'golden-inventory' |
  'missing-story' | 'duplicate-mapping' | 'golden-missing' | 'golden-unreadable' | 'uncovered-golden' | 'selection-check' |
  'capture-failed' | 'comparison-aborted' | 'fixture-failed';
type Comparison = 'pass' | 'changed' | 'size-mismatch' | 'golden-missing';
type Record = { file: string; comparison: Comparison; countedPixels?: number; fixture: 'pending' | 'pass' | 'failure' };

export const createVisualReviewCheckpoint = (output: string, discover: () => readonly string[]) => {
  const path = join(dirname(output), 'visual-review-capture.json');
  const temporary = `${path}.${process.pid}.tmp`;
  const identity = { run: process.env['GITHUB_RUN_ID'], attempt: process.env['GITHUB_RUN_ATTEMPT'] };
  let inventory: readonly string[] | null = null;
  let phase: Phase = 'preflight';
  let reason: Stop | null = 'capture-startup';
  let active: string | null = null;
  let uncovered: readonly string[] = [];
  const records = new Map<string, Record>();
  try { inventory = [...new Set(discover())]; } catch { inventory = null; }
  const save = () => {
    try {
      if (realpathSync(dirname(output)) !== dirname(output)) return;
      writeFileSync(temporary, JSON.stringify({ version: 1, ...identity, inventory, phase, reason, active, uncovered, records: [...records.values()] }), { mode: 0o600, flag: 'wx' });
      renameSync(temporary, path);
    } catch { return; }
  };
  const stage = (next: Phase, stop: Stop | null, file: string | null = null) => {
    phase = next;
    reason = stop;
    active = file;
    save();
  };
  save();
  return {
    preflight(stop: Stop, file?: string) { stage('preflight', stop, file); },
    uncovered(files: readonly string[]) {
      uncovered = files;
      stage('preflight', 'uncovered-golden');
    },
    capture(file?: string) { stage('capture', 'capture-failed', file); },
    compare(file: string) { stage('compare', 'comparison-aborted', file); },
    compared(file: string, comparison: Comparison, countedPixels?: number) {
      records.set(file, { file, comparison, ...(countedPixels === undefined ? {} : { countedPixels }), fixture: 'pending' });
      stage('fixture', 'fixture-failed', file);
    },
    fixture(file: string, failed: boolean) {
      const record = records.get(file);
      if (record) record.fixture = failed ? 'failure' : 'pass';
      save();
    },
    complete() {
      if (inventory !== null && inventory.length > 0 && inventory.every((file) => records.get(file)?.fixture === 'pass' || records.get(file)?.fixture === 'failure')) {
        stage('complete', null);
      }
    },
  };
};
