import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , target, app, edge, commit, sequence, edgeMode = 'default'] = process.argv;
const isDigest = (value) => /^sha256:[a-f0-9]{64}$/.test(value ?? '') && value !== `sha256:${'0'.repeat(64)}`;
if (![7, 8].includes(process.argv.length) || !isDigest(app) || !isDigest(edge) || !/^[a-f0-9]{40}$/.test(commit) || !/^[1-9][0-9]{0,8}$/.test(sequence) || !['default', 'wildcard'].includes(edgeMode)) {
  throw new Error('Usage: node deploy/build-release.mjs <new-output> <app-digest> <edge-digest> <commit> <release-sequence> [default|wildcard]');
}
const output = resolve(target);
if (existsSync(output)) throw new Error('Output must be new');
const source = dirname(fileURLToPath(import.meta.url));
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

writeFileSync(join(output, 'release.json'), JSON.stringify({ commit, sequence, appDigest: app, edgeDigest: edge, edgeMode }, null, 2) + '\n');
