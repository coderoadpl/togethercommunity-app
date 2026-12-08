import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  err,
  integrationUnavailable,
  ok,
  validation,
  type AppError,
  type Result,
} from '#core/domain/index.js';
import type { Fa3Validator } from '#core/server/index.js';

const defaultSchemaPath = fileURLToPath(
  new URL('./xsd/schemat_FA(3)_v1-0E.xsd', import.meta.url),
);

// xmllint from libxml2 2.9 exits 1 for a document that does not parse; 2.15 exits 4.
const xmllintExit = { valid: 0, unclassified: 1, schemaViolation: 3, malformedDocument: 4 } as const;
const unavailable = () => err(integrationUnavailable('FA(3) XSD validator is unavailable'));

type Fa3ValidatorOptions = { executable?: string; schemaPath?: string; timeoutMs?: number };

const spawnValidator = (executable: string, schemaPath: string) => {
  try {
    return spawn(executable, ['--noout', '--schema', schemaPath, '-'], { stdio: ['pipe', 'ignore', 'pipe'] });
  } catch {
    return null;
  }
};

const validate = (
  xml: string,
  { executable = 'xmllint', schemaPath = defaultSchemaPath, timeoutMs = 10_000 }: Fa3ValidatorOptions,
): Promise<Result<void, AppError>> => new Promise((resolve) => {
  const child = spawnValidator(executable, schemaPath);
  if (child === null) return resolve(unavailable());
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
    resolve(unavailable());
  }, timeoutMs);
  let diagnostic = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    diagnostic += chunk;
  });
  child.stdin.on('error', () => undefined);
  child.once('error', () => {
    clearTimeout(timeout);
    resolve(unavailable());
  });
  child.once('close', (code, signal) => {
    clearTimeout(timeout);
    if (timedOut || signal !== null) return resolve(unavailable());
    if (code === xmllintExit.valid) return resolve(ok(undefined));
    if (
      code === xmllintExit.unclassified
      || code === xmllintExit.schemaViolation
      || code === xmllintExit.malformedDocument
    ) {
      const lines = diagnostic.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('-:'));
      if (lines.length === 0) return resolve(unavailable());
      return resolve(err(validation('Generated FA(3) failed XSD validation', lines.join('\n'))));
    }
    resolve(unavailable());
  });
  child.stdin.end(xml, 'utf8');
});

export const createFa3XsdValidator = (options: Fa3ValidatorOptions = {}): Fa3Validator => ({
  validate: (xml) => validate(xml, options),
});
