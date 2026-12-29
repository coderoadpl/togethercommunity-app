import { z } from 'zod';

import { BACKUP_TABLE_NAME, BackupFailure, isSourceKind, METADATA_LIMIT, SHA256_HEX } from './contracts.js';
import type { ListedObject, ManifestOrigin, Reader, Settings } from './contracts.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MAX_BACKUP_AGE = 36 * HOUR;
const MAX_CLOCK_SKEW = 5 * 60 * 1000;
const SUFFIXES = ['.dump.age', '.sha256', '.manifest.json'] as const;
type Suffix = typeof SUFFIXES[number];
const KEY_FORMAT = /^(neon|ovh)\/(\d{4}-\d{2}-\d{2})\/(backup--(\d{8}T\d{6}Z))(\.dump\.age|\.sha256|\.manifest\.json)$/u;

export const rowCountsSchema = z.record(z.string().regex(BACKUP_TABLE_NAME), z.number().int().nonnegative().safe());
export const utcStamp = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/u, 'Z');

const rehearsalMarker = z.object({ rehearsal: z.literal(true).optional() });
const resourceName = z.string().max(253).regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/u);
const kubernetesOrigin = z.object({ pod: z.unknown(), job: z.unknown() });

const manifestSchema = z.object({
  timestamp: z.string().regex(/^\d{8}T\d{6}Z$/u),
  source: z.custom(isSourceKind),
  role: z.string().min(1),
  database: z.string().min(1),
  dumpFile: z.string(),
  serverVersion: z.string().min(1),
  pgMajor: z.number().int().positive(),
  dumpBytes: z.number().int().positive().safe(),
  encryptedBytes: z.number().int().positive().safe(),
  sha256Dump: z.string().regex(SHA256_HEX),
  sha256Encrypted: z.string().regex(SHA256_HEX),
  recipientSha256: z.string().regex(SHA256_HEX).optional(),
  rowCounts: rowCountsSchema,
  origin: z.unknown(),
  runUrl: z.unknown(),
});

type BackupSet = {
  base: string;
  day: string;
  name: string;
  timestamp: string;
  runTime: number;
  objects: Partial<Record<Suffix, ListedObject>>;
};

export function backupName(timestamp: string): string {
  return `backup--${timestamp.replace(/[:-]/gu, '')}`;
}

function parseKey(key: string, prefix: Settings['prefix']) {
  const match = KEY_FORMAT.exec(key);
  if (!match) return undefined;
  const [, actualPrefix, day, name, compact, extension] = match;
  const suffix = SUFFIXES.find((candidate) => candidate === extension);
  if (actualPrefix !== prefix || !day || !name || !compact || !suffix || day.replace(/-/gu, '') !== compact.slice(0, 8)) return undefined;
  const timestamp = `${day}T${compact.slice(9, 11)}:${compact.slice(11, 13)}:${compact.slice(13, 15)}Z`;
  const parsed = new Date(timestamp);
  if (!Number.isFinite(parsed.getTime()) || utcStamp(parsed) !== timestamp) return undefined;
  return { base: `${prefix}/${day}/${name}`, day, name, timestamp: compact, runTime: parsed.getTime(), suffix };
}

async function inventory(reader: Reader, prefix: Settings['prefix'], strict: boolean): Promise<BackupSet[]> {
  const sets = new Map<string, BackupSet>();
  for await (const object of reader.list()) {
    const parsed = parseKey(object.key, prefix);
    if (!parsed) {
      if (strict || object.key.endsWith('.dump.age')) throw new BackupFailure('unexpected backup object name');
      continue;
    }
    let set = sets.get(parsed.base);
    if (!set) {
      set = { ...parsed, objects: {} };
      sets.set(parsed.base, set);
    }
    set.objects[parsed.suffix] = object;
  }
  return [...sets.values()];
}

function complete(set: BackupSet): boolean {
  return SUFFIXES.every((suffix) => (set.objects[suffix]?.size ?? 0) > 0);
}

async function newestFirst(reader: Reader, settings: Settings): Promise<BackupSet[]> {
  const sets = await inventory(reader, settings.prefix, false);
  return sets.sort((a, b) => b.runTime - a.runTime);
}

export async function completeBackups(reader: Reader, settings: Settings): Promise<BackupSet[]> {
  return (await newestFirst(reader, settings)).filter(complete);
}

export async function newestBackup(reader: Reader, settings: Settings): Promise<BackupSet> {
  const newest = (await newestFirst(reader, settings)).find((set) => set.objects['.dump.age'] !== undefined);
  if (!newest) throw new BackupFailure('no encrypted backup');
  if (!complete(newest)) throw new BackupFailure('newest backup is incomplete or empty');
  return newest;
}

export function isFutureBackup(set: BackupSet, now: Date): boolean {
  return set.runTime - now.getTime() > MAX_CLOCK_SKEW;
}

export function backupAgeHours(set: BackupSet, now: Date): number {
  return Math.floor(Math.max(0, now.getTime() - set.runTime) / HOUR);
}

export function requireFresh(set: BackupSet, now: Date): void {
  const age = now.getTime() - set.runTime;
  if (isFutureBackup(set, now)) throw new BackupFailure('newest backup is more than five minutes in the future');
  if (!Number.isFinite(age) || age >= MAX_BACKUP_AGE) throw new BackupFailure('newest backup is not younger than 36 hours');
}

export async function objectText(reader: Reader, key: string): Promise<string> {
  const body = await reader.get(key);
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    bytes += buffer.length;
    if (bytes > METADATA_LIMIT) throw new BackupFailure('backup metadata is too large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readManifestJson(reader: Reader, set: BackupSet, settings: Settings): Promise<object> {
  const text = await objectText(reader, `${set.base}.manifest.json`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BackupFailure('invalid backup manifest JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new BackupFailure('invalid backup manifest fields');
  const marker = rehearsalMarker.safeParse(raw);
  if (!marker.success) throw new BackupFailure('invalid backup manifest fields');
  if (marker.data.rehearsal && !settings.rehearsal) throw new BackupFailure('rehearsal backup requires BACKUP_REHEARSAL=true');
  return raw;
}

export async function readManifest(reader: Reader, set: BackupSet, settings: Settings, coreTables: readonly string[] | null = settings.coreTables) {
  return validateManifest(await readManifestJson(reader, set, settings), set, coreTables);
}

export function validateManifest(raw: object, set: BackupSet, coreTables: readonly string[] | null) {
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) throw new BackupFailure('invalid backup manifest fields');
  const manifest = parsed.data;
  if (manifest.timestamp !== set.timestamp || manifest.dumpFile !== `${set.name}.dump`
    || manifest.encryptedBytes !== set.objects['.dump.age']?.size || manifest.pgMajor !== 17) {
    throw new BackupFailure('backup manifest does not match the PostgreSQL 17 artefacts');
  }
  if (coreTables?.some((table) => !Object.hasOwn(manifest.rowCounts, table))) {
    throw new BackupFailure('backup manifest is missing core tables');
  }
  if (coreTables === null && Object.keys(manifest.rowCounts).length === 0) {
    throw new BackupFailure('backup manifest records no row counts');
  }
  return manifest;
}

export function manifestOrigin(manifest: Pick<z.infer<typeof manifestSchema>, 'origin' | 'runUrl'>): ManifestOrigin {
  const parsed = kubernetesOrigin.safeParse(manifest.origin);
  if (parsed.success) {
    const pod = resourceName.safeParse(parsed.data.pod);
    const job = resourceName.safeParse(parsed.data.job);
    if (pod.success || job.success) {
      return { ...(pod.success ? { pod: pod.data } : {}), ...(job.success ? { job: job.data } : {}) };
    }
  }
  return typeof manifest.runUrl === 'string' && manifest.runUrl.length > 0 ? 'legacy' : 'unknown';
}

export function checksumFile(name: string, plainHex: string, encryptedHex: string): string {
  return `${plainHex}  ${name}.dump\n${encryptedHex}  ${name}.dump.age\n`;
}

export function retentionStartDate(value: string | undefined, now: Date): string | undefined {
  const result = z.string().date().optional().safeParse(value);
  if (!result.success) throw new BackupFailure('invalid BACKUP_RETENTION_START_DATE');
  if (result.data !== undefined && result.data > utcStamp(now).slice(0, 10)) {
    throw new BackupFailure('BACKUP_RETENTION_START_DATE is later than the current UTC day');
  }
  return result.data;
}

export async function checkRetention(reader: Reader, settings: Settings, now: Date, startDate: string | undefined): Promise<string[]> {
  const sets = await inventory(reader, settings.prefix, true);
  const newestComplete = sets.reduce<BackupSet | undefined>((latest, set) =>
    complete(set) && (!latest || set.runTime > latest.runTime) ? set : latest, undefined);
  const today = Date.parse(`${utcStamp(now).slice(0, 10)}T00:00:00Z`);
  const expectedDays = new Set(Array.from({ length: 35 }, (_, offset) => utcStamp(new Date(today - offset * DAY)).slice(0, 10))
    .filter((day) => startDate === undefined || day >= startDate));
  const completeDays = new Set<string>();
  const incomplete: BackupSet[] = [];
  for (const set of sets) {
    const day = Date.parse(`${set.day}T00:00:00Z`);
    if (day > today || day < today - 36 * DAY) throw new BackupFailure('backup object is outside the retention window');
    if (isFutureBackup(set, now)) throw new BackupFailure('backup is more than five minutes in the future');
    if (!complete(set)) {
      incomplete.push(set);
      continue;
    }
    await readManifest(reader, set, settings, set === newestComplete ? settings.coreTables : null);
    completeDays.add(set.day);
    expectedDays.delete(set.day);
  }
  if (incomplete.some((set) => !completeDays.has(set.day))) {
    throw new BackupFailure('incomplete or empty backup in retention inventory without a complete set on the same UTC day');
  }
  if (expectedDays.size > 0) throw new BackupFailure('missing daily backup in the 35-day retention window');
  return incomplete.map((set) => set.base);
}
