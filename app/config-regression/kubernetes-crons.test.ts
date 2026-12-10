import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';
import { z } from 'zod';

const appRoot = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(appRoot, path), 'utf8');

const vercelCrons = z.object({
  crons: z.array(z.object({ path: z.string(), schedule: z.string() }).strict()),
}).parse(JSON.parse(read('vercel.json'))).crons;

const cronRows = (table: string): Array<{ path: string; schedule: string }> =>
  [...table.matchAll(/^\| `(?<path>\/[^`]+)` \| `(?<schedule>[^`]+)` \|/gmu)].map((match) => ({
    path: match.groups?.['path'] ?? '',
    schedule: match.groups?.['schedule'] ?? '',
  }));

const documentedCrons = (markdown: string) => cronRows(
  /<!-- scheduled-endpoints:start -->\n(?<table>[\s\S]*?)<!-- scheduled-endpoints:end -->/u.exec(markdown)?.groups?.['table'] ?? '',
);
const documentedK3sOnlyCrons = (markdown: string) => cronRows(
  /^### K3s-only scheduled endpoints\n(?<table>[\s\S]*?)(?=^#{1,3} |$(?![\s\S]))/mu.exec(markdown)?.groups?.['table'] ?? '',
);

const cronImage = 'docker.io/curlimages/curl@sha256:3fb7e13e5d179a845c97d78204f3f1064d1907037f26a3ebf91710571151fd93';
const cronContainer = z.object({ name: z.string(), image: z.literal(cronImage) });
const cronJobSchema = z.object({
  kind: z.literal('CronJob'),
  metadata: z.object({ name: z.string(), namespace: z.literal('together') }),
  spec: z.object({
    schedule: z.string(),
    timeZone: z.literal('Etc/UTC'),
    startingDeadlineSeconds: z.number(),
    successfulJobsHistoryLimit: z.number(),
    jobTemplate: z.object({ spec: z.object({ template: z.object({ spec: z.object({
      initContainers: z.tuple([cronContainer.extend({ name: z.literal('wait-for-app') })]),
      containers: z.array(cronContainer.extend({ command: z.array(z.string()), args: z.array(z.string()) })),
    }) }) }) }),
  }),
});
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const normalizeField = (field: string, minimum: number, maximum: number, aliases: string[] = []) => {
  const allowed = new Set<number>();
  let wildcard = false;
  const fieldValue = (value: string): number => {
    if (/^\d+$/u.test(value)) return Number(value);
    const alias = aliases.indexOf(value.toLowerCase());
    if (alias === -1) throw new Error(`Unsupported cron field value: ${value}`);
    return minimum + alias;
  };
  for (const part of field.split(',')) {
    const groups = /^(?<start>[*?]|\d+|[a-z]{3})(?:-(?<end>\d+|[a-z]{3}))?(?:\/(?<step>\d+))?$/iu.exec(part)?.groups;
    if (groups?.['start'] === undefined) throw new Error(`Unsupported cron field: ${field}`);
    const { start, end, step } = groups;
    const isWildcard = start === '*' || start === '?';
    const first = isWildcard ? minimum : fieldValue(start);
    const last = end !== undefined ? fieldValue(end) : isWildcard || step !== undefined ? maximum : first;
    const stride = Number(step ?? 1);
    if (first < minimum || last < first || last > maximum || stride < 1 || (isWildcard && end !== undefined)) {
      throw new Error(`Invalid cron field: ${field}`);
    }
    wildcard ||= isWildcard && stride === 1;
    for (let value = first; value <= last; value += stride) allowed.add(value);
  }
  return { values: [...allowed].sort((a, b) => a - b), wildcard };
};

const normalizeSchedule = (schedule: string) => {
  const [minute, hour, day, month, weekday, ...extra] = schedule.trim().split(/\s+/u);
  if (minute === undefined || hour === undefined || day === undefined || month === undefined || weekday === undefined || extra.length !== 0) {
    throw new Error(`Expected a five-field cron: ${schedule}`);
  }
  const days = normalizeField(day, 1, 31);
  const weekdaysOfMonth = normalizeField(weekday, 0, 6, weekdays);
  const dates = Array.from({ length: 31 }, (_, index) => {
    const matchesDay = days.values.includes(index + 1);
    return weekdays.map((_, dayOfWeek) => {
      const matchesWeekday = weekdaysOfMonth.values.includes(dayOfWeek);
      return days.wildcard || weekdaysOfMonth.wildcard
        ? matchesDay && matchesWeekday
        : matchesDay || matchesWeekday;
    }).map((matches) => matches ? '1' : '0').join('');
  });
  return {
    minute: normalizeField(minute, 0, 59).values,
    hour: normalizeField(hour, 0, 23).values,
    month: normalizeField(month, 1, 12, months).values,
    dates,
  };
};

const cronJobs = () => parseAllDocuments(read('../deploy/k8s/base/together/app/cron-jobs.yaml'))
  .map((document) => cronJobSchema.parse(document.toJSON()));

const cronJobCalls = () => cronJobs().map(({ metadata, spec }) => {
  const calls = spec.jobTemplate.spec.template.spec.containers.filter(({ name }) => name === 'call');
  const [call] = calls;
  expect(calls, `${metadata.name} call containers`).toHaveLength(1);
  expect(call?.command, `${metadata.name} command`).toEqual(['curl']);
  const urls = call?.args.filter((arg) => /^https?:\/\//u.test(arg)) ?? [];
  expect(urls, `${metadata.name} endpoint URLs`).toHaveLength(1);
  const url = z.string().url().parse(urls[0]);
  return { path: new URL(url).pathname, schedule: spec.schedule };
});

const byPath = (crons: Array<{ path: string; schedule: string }>) =>
  [...crons].sort((left, right) => left.path.localeCompare(right.path));

describe('Kubernetes scheduled calls', () => {
  it('lists every platform cron with the same path and schedule', () => {
    expect(vercelCrons.length).toBeGreaterThan(0);
    expect(byPath(documentedCrons(read('docs/kubernetes.md')))).toEqual(byPath(vercelCrons));
  });

  it('runs one UTC CronJob per Vercel or documented K3s-only endpoint on the same schedule', () => {
    const expected = byPath([...vercelCrons, ...documentedK3sOnlyCrons(read('docs/kubernetes.md'))]);
    const actual = byPath(cronJobCalls());
    expect(new Set(expected.map(({ path }) => path)).size, 'Declared cron paths must be unique').toBe(expected.length);
    expect(actual.map(({ path }) => path), 'CronJob endpoint paths').toEqual(expected.map(({ path }) => path));
    const schedules = new Map(expected.map(({ path, schedule }) => [path, schedule]));
    for (const { path, schedule } of actual) {
      const expectedSchedule = schedules.get(path);
      if (expectedSchedule === undefined) throw new Error(`Unexpected CronJob: ${path}`);
      expect(normalizeSchedule(schedule), `${path}: ${schedule} must match ${expectedSchedule}`).toEqual(normalizeSchedule(expectedSchedule));
    }
  });

  it('limits late starts and retained successes for KSeF dispatch', () => {
    const dispatch = cronJobs().find(({ metadata }) => metadata.name === 'together-dispatch-ksef');
    expect(dispatch?.spec).toMatchObject({ startingDeadlineSeconds: 30, successfulJobsHistoryLimit: 1 });
  });

  it('compares expanded UTC schedules rather than cron spelling', () => {
    expect(normalizeSchedule('0,15,30,45 0-23 ? JAN MON')).toEqual(normalizeSchedule('*/15 * * 1 1'));
    expect(normalizeSchedule('0 0 1 * 1')).not.toEqual(normalizeSchedule('0 0 * * 1'));
  });

  it('catches a cron that is added, dropped or rescheduled on one side only', () => {
    const documented = read('docs/kubernetes.md');
    const rescheduled = documented.replace('| `/api/internal/dispatch-ksef` | `* * * * *` |', '| `/api/internal/dispatch-ksef` | `*/5 * * * *` |');
    const dropped = documented.replace(/^\| `\/api\/internal\/domain-check` .*\n/mu, '');

    expect(rescheduled).not.toBe(documented);
    expect(dropped).not.toBe(documented);
    expect(byPath(documentedCrons(rescheduled))).not.toEqual(byPath(vercelCrons));
    expect(byPath(documentedCrons(dropped))).not.toEqual(byPath(vercelCrons));
    expect(byPath(documentedCrons(documented))).not.toEqual(byPath([
      ...vercelCrons,
      { path: '/api/internal/added', schedule: '* * * * *' },
    ]));
  });
});
