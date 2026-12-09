import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALERT_GATE_STATE_VERSION = 2 as const;

/**
 * A state without `version` was recorded before clearances required a real
 * pass; its first green run replaces `cleared` with the checks that passed in it.
 */
export interface AlertGateState {
  version?: typeof ALERT_GATE_STATE_VERSION;
  green: boolean;
  paging: boolean;
  failing: string[];
  cleared: string[];
}

/**
 * `checks` is the inventory the monitor measured. A failing name outside it is a
 * monitor-level failure — the run could not measure its checks at all — and pages
 * as soon as the monitor is armed, while a check inside it must have been green
 * here once before it may page.
 */
export interface AlertGateInput {
  previous: AlertGateState | null;
  previousConclusion: string | null;
  failing: readonly string[];
  checks: readonly string[];
}

export interface AlertGateDecision {
  shouldPage: boolean;
  recovered: boolean;
  observeOnly: boolean;
  failing: string[];
  pageable: string[];
  reason: string;
  next: AlertGateState;
}

const INITIAL_STATE: AlertGateState = {
  version: ALERT_GATE_STATE_VERSION, green: false, paging: false, failing: [], cleared: [],
};

const unique = (names: readonly string[]): string[] => [...new Set(names)].sort();

const sameSet = (left: readonly string[], right: readonly string[]): boolean =>
  unique(left).join(',') === unique(right).join(',');

const list = (names: readonly string[]): string => (names.length === 0 ? 'nothing' : unique(names).join(','));

export const decideAlert = (input: AlertGateInput): AlertGateDecision => {
  const previous = input.previous ?? INITIAL_STATE;
  const failing = unique(input.failing);
  const measured = unique(input.checks);
  const passing = measured.filter((name) => !failing.includes(name));
  const green = failing.length === 0;
  const legacy = previous.version !== ALERT_GATE_STATE_VERSION;
  const cleared = legacy && green ? passing : unique([...previous.cleared, ...passing]);
  const pageable = failing.filter(
    (name) => previous.cleared.includes(name) || !measured.includes(name),
  );

  const decide = (): Pick<AlertGateDecision, 'shouldPage' | 'recovered' | 'observeOnly' | 'reason'> => {
    if (!previous.green) {
      return {
        shouldPage: false,
        recovered: false,
        observeOnly: true,
        reason: green
          ? 'first green run on this environment; the monitor may page from now on'
          : `observe-only until the first green run on this environment: ${list(failing)}`,
      };
    }
    if (green) {
      return {
        shouldPage: false,
        recovered: previous.paging,
        observeOnly: false,
        reason: previous.paging ? 'green again after a page' : 'green',
      };
    }
    if (pageable.length === 0) {
      return {
        shouldPage: false,
        recovered: false,
        observeOnly: true,
        reason: `only checks that have never been green on this environment are failing: ${list(failing)}`,
      };
    }
    if (previous.failing.length === 0 && input.previousConclusion !== 'failure') {
      return {
        shouldPage: true,
        recovered: false,
        observeOnly: false,
        reason: `the previous completed run was ${input.previousConclusion ?? 'never run'} and this one fails: ${list(pageable)}`,
      };
    }
    if (sameSet(pageable, previous.failing)) {
      return {
        shouldPage: false,
        recovered: false,
        observeOnly: false,
        reason: `the previous run already paged for ${list(pageable)}`,
      };
    }
    return {
      shouldPage: true,
      recovered: false,
      observeOnly: false,
      reason: `the failing set changed from ${list(previous.failing)} to ${list(pageable)}`,
    };
  };

  const decision = decide();

  return {
    ...decision,
    failing,
    pageable,
    next: {
      ...(legacy && !green ? {} : { version: ALERT_GATE_STATE_VERSION }),
      green: previous.green || green,
      paging: green ? false : decision.shouldPage || previous.paging,
      failing: green ? [] : pageable,
      cleared,
    },
  };
};

const names = (value: string | undefined): string[] =>
  (value ?? '').split(',').map((name) => name.trim()).filter((name) => name.length > 0);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];

export const parseState = (source: string): AlertGateState | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  return {
    ...(parsed['version'] === ALERT_GATE_STATE_VERSION ? { version: ALERT_GATE_STATE_VERSION } : {}),
    green: parsed['green'] === true,
    paging: parsed['paging'] === true,
    failing: stringArray(parsed['failing']),
    cleared: stringArray(parsed['cleared']),
  };
};

type StateReadResult =
  | { kind: 'state'; state: AlertGateState }
  | { kind: 'damaged' }
  | { kind: 'read-error' };

const readState = (path: string | undefined): StateReadResult => {
  if (path === undefined || path === '') return { kind: 'damaged' };
  let source: string;
  try {
    source = readFileSync(path, 'utf8');
  } catch (error) {
    return isRecord(error) && error['code'] === 'ENOENT' ? { kind: 'damaged' } : { kind: 'read-error' };
  }
  const state = parseState(source);
  return state === null ? { kind: 'damaged' } : { kind: 'state', state };
};

const summary = (monitor: string, decision: Omit<AlertGateDecision, 'next'>, damageWarning: string | null): string => [
  `### Alert gate — ${monitor}`,
  '',
  `- failing: \`${list(decision.failing)}\``,
  `- pageable: \`${list(decision.pageable)}\``,
  `- paging: \`${String(decision.shouldPage)}\``,
  `- observe-only: \`${String(decision.observeOnly)}\``,
  `- reason: ${decision.reason}`,
  ...(damageWarning === null ? [] : [`- ${damageWarning}`]),
  '',
].join('\n');

const run = (env: NodeJS.ProcessEnv): void => {
  const stateRead = env['ALERT_GATE_STATE_READ'];
  const recorded = stateRead === 'absent' || stateRead === 'unreadable'
    ? null
    : readState(env['ALERT_GATE_STATE_FILE']);
  const hold = stateRead === 'unreadable' || (stateRead === 'downloaded' && recorded?.kind === 'read-error');
  const damageWarning = stateRead === 'downloaded' && recorded?.kind === 'damaged'
    ? 'the recorded state was damaged and is replaced'
    : null;
  const failing = names(env['ALERT_GATE_FAILING']);
  const decision = hold ? {
    shouldPage: false,
    recovered: false,
    observeOnly: false,
    failing: unique(failing),
    pageable: [],
    reason: 'the recorded state could not be read; nothing is sent and the recorded state is kept',
    next: null,
  } : decideAlert({
    previous: recorded?.kind === 'state' ? recorded.state : null,
    previousConclusion: env['ALERT_GATE_PREVIOUS_CONCLUSION']?.trim() || null,
    failing,
    checks: names(env['ALERT_GATE_CHECKS']),
  });
  const monitor = env['ALERT_GATE_MONITOR'] ?? 'monitor';

  const nextStatePath = env['ALERT_GATE_NEXT_STATE_FILE'];
  let stateWritten = false;
  if (decision.next !== null && nextStatePath !== undefined && nextStatePath !== '') {
    writeFileSync(nextStatePath, `${JSON.stringify(decision.next, null, 2)}\n`);
    stateWritten = true;
  }

  const outputPath = env['GITHUB_OUTPUT'];
  if (outputPath !== undefined && outputPath !== '') {
    appendFileSync(outputPath, [
      `should_page=${String(decision.shouldPage)}`,
      `recovered=${String(decision.recovered)}`,
      `observe_only=${String(decision.observeOnly)}`,
      `pageable=${decision.pageable.join(',')}`,
      `reason=${decision.reason}`,
      `state_written=${String(stateWritten)}`,
      '',
    ].join('\n'));
  }

  const summaryPath = env['GITHUB_STEP_SUMMARY'];
  if (summaryPath !== undefined && summaryPath !== '') {
    appendFileSync(summaryPath, summary(monitor, decision, damageWarning));
  }

  if (damageWarning !== null) process.stdout.write(`::warning::alert gate (${monitor}): ${damageWarning}\n`);
  process.stdout.write(`::${hold ? 'warning' : 'notice'}::alert gate (${monitor}): ${decision.reason}\n`);
};

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) run(process.env);
