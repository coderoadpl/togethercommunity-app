import { cpSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = dirname(fileURLToPath(import.meta.url));
const releaseClasses = new Set(['additive-safe', 'alone', 'window', 'unknown-needs-review']);
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const isDigest = (value) => digestPattern.test(value ?? '') && value !== `sha256:${'0'.repeat(64)}`;

export const migrationManifest = (journal, declarations) => {
  if (typeof journal !== 'object' || journal === null || !Array.isArray(journal.entries)) {
    throw new Error('Migration journal must contain an entries array');
  }
  const declarationMap = typeof declarations === 'object' && declarations !== null && !Array.isArray(declarations)
    ? declarations
    : {};
  if (journal.entries.length === 0) throw new Error('Migration journal must not be empty');
  const tags = new Set();
  return journal.entries.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || typeof entry.tag !== 'string' || entry.tag.length === 0) {
      throw new Error('Migration journal entry has an invalid shape');
    }
    if (entry.idx !== index) throw new Error('Migration journal idx must match its array position');
    if (tags.has(entry.tag)) throw new Error('Migration journal contains a duplicate tag');
    tags.add(entry.tag);
    const declared = declarationMap[`${entry.tag}.sql`];
    const declaredClass = typeof declared === 'object' && declared !== null && 'class' in declared
      ? declared.class
      : undefined;
    return {
      tag: entry.tag,
      class: typeof declaredClass === 'string' && releaseClasses.has(declaredClass)
        ? declaredClass
        : 'unknown-needs-review',
    };
  });
};

const buildRelease = ({ target, app, edge, backup, commit, sequence, edgeMode = 'default' }) => {
  if (!isDigest(app) || !isDigest(edge) || !isDigest(backup) || !/^[a-f0-9]{40}$/.test(commit)
    || !/^[1-9][0-9]{0,8}$/.test(sequence) || !['default', 'wildcard'].includes(edgeMode)) {
    throw new Error('Invalid release inputs');
  }
  const output = resolve(target);
  if (existsSync(output)) throw new Error('Output must be new');
  const stagingOverlay = join(source, 'k8s', 'overlays', 'staging');
  for (const name of ['flux', 'k8s']) cpSync(join(source, name), join(output, name), { recursive: true, filter: (path) => path !== stagingOverlay });
  const replaceOnce = (file, token, value) => {
    const path = join(output, file);
    const parts = readFileSync(path, 'utf8').split(token);
    if (parts.length !== 2) throw new Error(`Expected exactly one ${token.trim()} in ${file}`);
    writeFileSync(path, parts.join(value));
  };
  for (const [overlay, digest] of Object.entries({ app, migrate: app, edge, 'edge-wildcard': edge })) {
    replaceOnce(`k8s/overlays/prod/${overlay}/kustomization.yaml`, `digest: sha256:${'0'.repeat(64)}`, `digest: ${digest}`);
  }
  if (edgeMode === 'wildcard') {
    replaceOnce('k8s/overlays/prod/kustomization.yaml', '  - edge\n', '  - edge-wildcard\n');
    replaceOnce('flux/kustomizations.yaml', './k8s/overlays/prod/edge\n', './k8s/overlays/prod/edge-wildcard\n');
  }

  const drizzle = join(source, '..', 'app', 'drizzle');
  const journal = JSON.parse(readFileSync(join(drizzle, 'meta', '_journal.json'), 'utf8'));
  const declarations = JSON.parse(readFileSync(join(drizzle, 'release-classes.json'), 'utf8'));
  writeFileSync(join(output, 'release.json'), JSON.stringify({
    commit,
    sequence,
    appDigest: app,
    edgeDigest: edge,
    edgeMode,
    backupDigest: backup,
    migrations: migrationManifest(journal, declarations),
  }, null, 2) + '\n');
};

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [, , target, app, edge, commit, sequence, edgeMode = 'default', backup] = process.argv;
  if (process.argv.length !== 9) {
    throw new Error('Usage: node deploy/build-release.mjs <new-output> <app-digest> <edge-digest> <commit> <release-sequence> <default|wildcard> <backup-digest>');
  }
  buildRelease({ target, app, edge, backup, commit, sequence, edgeMode });
}
