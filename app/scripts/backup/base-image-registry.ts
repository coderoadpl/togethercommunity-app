interface BuildResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface RegistryFailure {
  reference: string;
  answer: string;
}

export interface RegistryWaitOptions {
  sleep: (milliseconds: number) => void;
  log: (line: string) => void;
}

export type RegistryWaiter = <T extends BuildResult>(label: string, attempt: () => T) => T;

export const registryWaitSeconds = [10, 20, 40, 80, 120] as const;

const totalWaitSeconds = registryWaitSeconds.reduce((sum, seconds) => sum + seconds, 0);

const transientRegistryAnswer = new RegExp([
  String.raw`\b429 Too Many Requests\b`, 'toomanyrequests', 'Rate exceeded',
  String.raw`\b50[0234] (?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)\b`,
  'TLS handshake timeout', 'i/o timeout', 'connection reset by peer', 'unexpected EOF',
].join('|'), 'u');

export function pinnedBaseImages(dockerfile: string): string[] {
  return [...dockerfile.matchAll(/^FROM\s+(?:--\S+\s+)*(\S+@sha256:[a-f0-9]{64})(?:\s|$)/gmu)].map((match) => match[1] ?? '');
}

function stepTitles(output: string): Map<string, string> {
  const titles = new Map<string, string>();
  for (const [, step = '', title = ''] of output.matchAll(/^#(\d+) (\[[^\]]+\] .+)$/gmu)) {
    if (!titles.has(step)) titles.set(step, title);
  }
  return titles;
}

function stepErrors(output: string): { step: string; text: string }[] {
  return [...output.matchAll(/^#(\d+) ERROR: (.*(?:\n(?!#|\n|ERROR: |-{6}).*)*)/gmu)]
    .map(([, step = '', text = '']) => ({ step, text: text.trim() }));
}

function baseImageReference(title: string, pinned: string[]): string | undefined {
  if (title.startsWith('[auth] ')) return title;
  const reference = /^\[internal\] load metadata for (\S+)$/u.exec(title)?.[1] ?? /^\[[^\]]+ 1\/\d+\] FROM (\S+)$/u.exec(title)?.[1];
  return reference !== undefined && pinned.includes(reference) ? reference : undefined;
}

export function baseImageRegistryFailure(result: BuildResult, pinned: string[]): RegistryFailure | undefined {
  if (result.status === null || result.status === 0) return undefined;
  const output = `${result.stdout}\n${result.stderr}`;
  const titles = stepTitles(output);
  const errors = stepErrors(output);
  if (errors.length === 0) return undefined;
  let failure: RegistryFailure | undefined;
  for (const { step, text } of errors) {
    const reference = baseImageReference(titles.get(step) ?? '', pinned);
    if (reference === undefined || !transientRegistryAnswer.test(text)) return undefined;
    failure ??= { reference, answer: text.replace(/\s*\n\s*/gu, ' | ') };
  }
  return failure;
}

export function registryWaiter(pinned: string[], options: RegistryWaitOptions): RegistryWaiter {
  let waits = 0;
  return (label, attempt) => {
    for (let tries = 1; ; tries += 1) {
      const result = attempt();
      const failure = baseImageRegistryFailure(result, pinned);
      if (failure === undefined) return result;
      const seconds = registryWaitSeconds[waits];
      if (seconds === undefined) {
        throw new Error(`Base image registry did not serve ${failure.reference} within ${String(registryWaitSeconds.length)} waits `
          + `(${String(totalWaitSeconds)} s); last registry answer: ${failure.answer}; ${label} attempt ${String(tries)}, `
          + `exit status ${String(result.status)}\n${`${result.stdout}\n${result.stderr}`.slice(-4000)}`);
      }
      waits += 1;
      options.log(`Base image registry wait ${String(waits)} of ${String(registryWaitSeconds.length)}: ${label} attempt ${String(tries)} `
        + `could not resolve or pull ${failure.reference}; registry answer: ${failure.answer}; retrying in ${String(seconds)} s`);
      options.sleep(seconds * 1000);
    }
  };
}

export function blockingSleep(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}
