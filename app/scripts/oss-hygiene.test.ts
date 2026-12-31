import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { afterAll, describe, expect, it } from 'vitest';

import { collectDiff, collectTree, globMatches, InvalidPathError, logPath, parsePolicy, publicFindings, scanLines } from './oss-hygiene.js';
import { INPUT_BYTE_CAP, MAX_PARTS, partitionChange } from './oss-hygiene-review.js';
import type { Change, Detector, Patch, Policy } from './oss-hygiene.js';

const policy: Policy = { detectors: {}, pathRules: [], allowlist: [] };
const ip = (parts: number[]) => parts.join('.');
const publicAddress = ip([9, 8, 7, 6]);
const sharedAddress = ip([100, 70, 1, 2]);
const endpoint = `${ip([9, 8, 7, 6])}.sslip.io`;
const reference = ['op:/', 'synthetic-vault', 'synthetic-item', 'field'].join('/');
const syntheticHome = ['', 'home', 'synthetic-person'].join('/');
const scan = (text: string, path = 'example.txt', custom = policy, terms = '') =>
  scanLines(text.split('\n').map((line, index) => ({ path, line: index + 1, text: line })), custom, terms);

function run(root: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  if (result.status !== 0) throw new Error('Fixture Git command failed');
  return result.stdout.trim();
}

const save = (root: string, message: string) => {
  run(root, ['add', '.']);
  run(root, ['-c', 'user.name=Example', '-c', 'user.email=user@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', message]);
  return run(root, ['rev-parse', 'HEAD']);
};

const temporaryDirectories: string[] = [];
const temporaryDirectory = (prefix: string) => {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
};
afterAll(() => {
  for (const directory of temporaryDirectories) rmSync(directory, { recursive: true, force: true });
});

const repository = () => {
  const root = temporaryDirectory('oss-hygiene-test-');
  run(root, ['init', '-q']);
  writeFileSync(join(root, 'sample.txt'), 'https://example.com 192.0.2.1\n');
  return { root, base: save(root, 'Generic example') };
};

describe('OSS hygiene shapes', () => {
  it.each<[string, Detector]>([
    [publicAddress, 'ipv4'], [sharedAddress, 'shared-ipv4'],
    [['2606', '4700', '4700', '', '1111'].join(':'), 'ipv6'],
    [endpoint, 'address-host'], [`${publicAddress.replaceAll('.', '-')}.nip.io`, 'address-host'],
    [['2001-db8--1', 'sslip', 'io'].join('.'), 'address-host'],
    [`${publicAddress}.xip.io`, 'address-host'], [`${publicAddress}.traefik.me`, 'address-host'],
    [['host', 'synthetic-net', 'ts', 'net'].join('.'), 'tailnet-host'],
    [['vps-deadbeef', 'vps', 'ovh', 'net'].join('.'), 'provider-host'],
    [['ep-synthetic-name', 'eu-central-1', 'aws', 'neon', 'tech'].join('.'), 'provider-host'],
    [['product-a1b2c3d4-team', 'vercel', 'app'].join('.'), 'provider-host'],
    [reference, 'secret-reference'], [['', 'Users', 'synthetic-person', 'work', ''].join('/'), 'home-path'],
    [['', 'home', 'synthetic-person', 'work', ''].join('/'), 'home-path'],
    [['-----BEGIN ', 'OPENSSH PRIVATE KEY-----'].join(''), 'credential'],
    [`ghp_${'a'.repeat(36)}`, 'credential'], [`sk_live_${'a'.repeat(24)}`, 'credential'],
  ])('detects %s as %s without printing its value', (value, detector) => {
    const findings = scan(value);
    expect(findings.some((finding) => finding.detector === detector)).toBe(true);
    expect(JSON.stringify(findings)).not.toContain(value);
    expect(findings.every((finding) => finding.evidence.endsWith(`${value.slice(0, 4)}…`))).toBe(true);
  });

  it.each([
    '0.0.0.0', '10.0.0.1', '127.0.0.1', '169.254.1.1', '172.16.0.1', '172.31.0.1',
    '192.168.1.1', '192.0.2.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '255.255.255.255',
    '2001:db8::1', '::1', 'fe80::1', 'fd00::1', '12:34:56', 'aabbccddeeff00112233445566778899',
    'https://example.com', 'op://<vault>/<item>/<field>', '/home/runner/work/', '/Users/example/work/',
    'version: 1.2.3.4', 'v1.2.3.4',
  ])('accepts generic and non-address text %s', (value) => {
    expect(scan(value)).toEqual([]);
  });

  it('does not exempt lockfile basenames without tree manifest evidence', () => {
    expect(scan(publicAddress, 'app/pnpm-lock.yaml')[0]?.detector).toBe('ipv4');
    expect(scan(`sha256:abc${publicAddress}def`)).toEqual([]);
    expect(scan(`<path d="${publicAddress}"/>`, 'icon.svg')).toEqual([]);
    expect(scan(reference, 'app/pnpm-lock.yaml')[0]?.detector).toBe('secret-reference');
  });

  it('honors switches, mandatory reasons and exact path-scoped exceptions', () => {
    expect(scan(publicAddress, 'doc.txt', { ...policy, detectors: { ipv4: false } })).toEqual([]);
    const custom = parsePolicy({ ...policy, allowlist: [{ path: 'docs/*.txt', detector: 'ipv4', value: publicAddress, reason: 'Synthetic detector fixture.' }] });
    expect(scan(publicAddress, 'docs/sample.txt', custom)).toEqual([]);
    expect(scan(publicAddress, 'app/sample.txt', custom)).toHaveLength(1);
    expect(scan(`${publicAddress} ${ip([8, 7, 6, 5])}`, 'docs/sample.txt', custom)).toHaveLength(1);
    expect(() => parsePolicy({ ...policy, allowlist: [{ path: '**', detector: 'ipv4', value: publicAddress, reason: '' }] })).toThrow();
    expect(() => parsePolicy({ ...policy, allowlist: [{ path: '**', detector: 'ipv4', value: publicAddress, pattern: '.*', reason: 'Invalid ambiguity.' }] })).toThrow();
    expect(() => parsePolicy({ ...policy, detectors: { unknown: true } })).toThrow();
  });

  it('implements path rules, globstar and anchored allowlist patterns', () => {
    expect(globMatches('docs/sample.txt', '**/*.txt')).toBe(true);
    expect(globMatches('sample.txt', '**/*.txt')).toBe(true);
    expect(globMatches('docs/sub/sample.txt', 'docs/*.txt')).toBe(false);
    const custom = parsePolicy({ ...policy, pathRules: [{ glob: 'operators/**', message: 'Keep instance data outside the product.' }] });
    expect(scan('generic text', 'operators/example.yaml', custom)[0]?.detector).toBe('forbidden-path');
    const allowed = parsePolicy({ ...policy, allowlist: [{ path: '**', detector: 'ipv4', pattern: publicAddress.replaceAll('.', '\\.'), reason: 'Synthetic exact pattern.' }] });
    expect(scan(publicAddress, 'x.txt', allowed)).toEqual([]);
    expect(scan(ip([19, 8, 7, 6]), 'x.txt', allowed)).toHaveLength(1);
  });

  it('uses extended private expressions without returning terms or matches', () => {
    const findings = scan('prefix synthetic-alpha\nsynthetic-beta', 'x.txt', policy, 'synthetic-(alpha|beta)');
    expect(findings).toEqual([
      { path: 'x.txt', line: 1, detector: 'private-term', evidence: '' },
      { path: 'x.txt', line: 2, detector: 'private-term', evidence: '' },
    ]);
    expect(scan('generic\nsynthetic-alpha', 'x.txt', policy, '\nsynthetic-(alpha|beta)\n\n')).toEqual([
      { path: 'x.txt', line: 2, detector: 'private-term', evidence: '' },
    ]);
    expect(() => scan('x', 'x.txt', policy, '[')).toThrow('Invalid private-term');
  });
});

describe('OSS hygiene regression inputs', () => {
  it.each([
    'import x from "../features/home/proposals/a.js"', 'GET /home/settings/profile',
    'const route = "/home/settings/profile"',
    'router.get("/home/settings/profile", handler)', '{ path: "/home/settings/profile" }',
    ...['vscode', 'linuxbrew', 'pwuser', 'ubuntu', 'codespace', 'root', 'runner'].map((user) => `/home/${user}/work/`),
    `path: 'M12 2c-2.72 0-3.06.01-4.12.06'`, 'Release 1.2.3.4 is available',
    `const version = '1.2.3.4'`,
  ])('accepts reproduced ordinary text %s', (value) => {
    expect(scan(value)).toEqual([]);
  });

  it('classifies home paths per match and never exempts a user directory as a route', () => {
    const home = ['', 'Users', 'synthetic-person', 'work', ''].join('/');
    const findings = scan(`const route = "/home/settings/profile"; const directory = "${home}"`);
    expect(findings.map((finding) => finding.detector)).toEqual(['home-path']);
    expect(scan(`GET ${home}`).map((finding) => finding.detector)).toEqual(['home-path']);
    expect(scan(`const href = "${home}"`).map((finding) => finding.detector)).toEqual(['home-path']);
  });

  it.each([
    [`export PATH="${syntheticHome}/bin:$PATH"`, 'environment.sh'],
    [`const path = "${syntheticHome}/data"`, 'example.ts'],
    [`path: "${syntheticHome}/data"`, 'manifest.yaml'],
    [`path: "${syntheticHome}/data"`, 'manifest.yml'],
    [`PATH: "${syntheticHome}/data"`, 'example.ts'],
  ])('reports filesystem assignments %s in %s', (text, path) => {
    expect(scan(text, path).map((finding) => finding.detector)).toEqual(['home-path']);
  });

  it('preserves lowercase TypeScript path fields and existing route assignments', () => {
    for (const text of ['{ path: "/home/settings/profile" }', 'router.get("/home/settings/profile", handler)', 'const href = "/home/settings/profile"', '{ to: "/home/settings/profile" }']) {
      expect(scan(text, 'routes.ts')).toEqual([]);
    }
  });

  it.each(['at', 'the'])('keeps quoted %s address prose visible', (prefix) => {
    expect(scan(`"${prefix} ${sharedAddress}"`).map((finding) => finding.detector)).toEqual(['shared-ipv4']);
  });

  it('keeps addresses in quoted prose and records while accepting complete path data', () => {
    for (const text of [`"A test endpoint is ${publicAddress}."`, `"A ${publicAddress}"`]) {
      expect(scan(text).map((finding) => finding.detector)).toEqual(['ipv4']);
    }
    const address = ['2606', '4700', '4700', '', '1111'].join(':');
    expect(scan(`"A test endpoint is ${address}."`).map((finding) => finding.detector)).toEqual(['ipv6']);
    const path = 'app/apps/web/src/branding-social.tsx';
    expect(scan(readFileSync(join(import.meta.dirname, '../apps/web/src/branding-social.tsx'), 'utf8'), path)).toEqual([]);
    expect(scan(`path: 'M12 2c-2.72 0-3.06.01-4.12.06'`)).toEqual([]);
    expect(scan(`<glyph d="${publicAddress}"/>`)).toEqual([]);
  });

  it('extracts lockfile network hosts independently of transport, userinfo and port', () => {
    const custom = { ...policy, registryHosts: ['registry.npmjs.org'] };
    for (const transport of ['git+ssh', 'ssh', 'git', 'git+https']) {
      for (const host of ['packages.example.org', publicAddress]) {
        const findings = scanLines([{ path: 'package-lock.json', line: 1, text: `resolved: ${transport}://git@${host}:2222/package.git`, lockfile: true }], custom);
        expect(findings.map((finding) => finding.detector)).toContain('registry-host');
        expect(findings.some((finding) => finding.detector === 'ipv4')).toBe(host === publicAddress);
      }
    }
    for (const host of ['packages.example.org', publicAddress]) {
      const findings = scanLines([{ path: 'package-lock.json', line: 1, text: `resolved: git@${host}:package.git`, lockfile: true }], custom);
      expect(findings.map((finding) => finding.detector)).toContain('registry-host');
      expect(findings.some((finding) => finding.detector === 'ipv4')).toBe(host === publicAddress);
    }
    expect(scanLines([{ path: 'package-lock.json', line: 1, text: 'resolved: https://registry.npmjs.org/package', lockfile: true }], custom)).toEqual([]);
  });

  it('scopes existing four-part version test exceptions to their fixture paths', () => {
    const shipped = parsePolicy(JSON.parse(readFileSync(join(import.meta.dirname, '../../.github/oss-hygiene/policy.json'), 'utf8')));
    for (const path of ['app/core/domain/lesson-editions.test.ts', 'app/config-regression/release-version-lint.test.ts']) {
      expect(scan(`expect(valid('1.2.3.4')).toBe(false)`, path, shipped)).toEqual([]);
    }
    expect(scan(`const endpoint = '1.2.3.4'`, 'config.ts', shipped)[0]?.detector).toBe('ipv4');
  });

  it('scopes the image byte exception to one value in one screenshot', () => {
    const shipped = parsePolicy(JSON.parse(readFileSync(join(import.meta.dirname, '../../.github/oss-hygiene/policy.json'), 'utf8')));
    const screenshot = 'app/tasks/visual-goldens/surface-settings-states-light--shadcn--desktop.png';
    const imageBytes = ['3', '', '9'].join(':');
    const otherAddress = ['2606', '4700', '4700', '', '1111'].join(':');
    expect(scan(imageBytes, screenshot)[0]?.detector).toBe('ipv6');
    expect(scan(imageBytes, screenshot, shipped)).toEqual([]);
    expect(scan(`${imageBytes}1`, screenshot, shipped)[0]?.detector).toBe('ipv6');
    expect(scan(otherAddress, screenshot, shipped)[0]?.detector).toBe('ipv6');
    expect(scan(imageBytes, screenshot.replace('light', 'dark'), shipped)[0]?.detector).toBe('ipv6');
  });

  it('does not exempt sentence-final endpoints or arbitrary version-bearing prose', () => {
    expect(scan(`Connect to ${publicAddress}.`)[0]?.detector).toBe('ipv4');
    expect(scan(`The version endpoint is ${publicAddress}`)[0]?.detector).toBe('ipv4');
    expect(scan(`# version: ${ip([51, 68, 10, 20])}`)[0]?.detector).toBe('ipv4');
    const home = ['', 'home', 'synthetic-person', 'work', ''].join('/');
    expect(scan(`const home = '${home}'`)[0]?.detector).toBe('home-path');
  });

  it('matches private terms case-insensitively as text and exposes counts only', () => {
    const findings = scan('prefix\0 SYNTHETIC-ALPHA\nsynthetic-alpha', 'synthetic-path.txt', policy, 'Synthetic-Alpha');
    expect(findings).toHaveLength(2);
    expect(publicFindings(findings)).toEqual({ findings: [], privateTermCount: 2 });
    const serialized = JSON.stringify(publicFindings(findings));
    expect(serialized).not.toContain('synthetic-path');
    expect(serialized).not.toContain('line');
    expect(serialized.toLowerCase()).not.toContain('synthetic-alpha');
  });
});

describe('OSS hygiene Git data boundary', () => {
  it('scans only additions, full commit messages and optional PR text', () => {
    const { root, base } = repository();
    writeFileSync(join(root, 'sample.txt'), `https://example.com\n${publicAddress}\n`);
    const head = save(root, `Generic change\n\n${reference}`);
    const change = collectDiff(root, base, head, JSON.stringify({ title: endpoint, body: '' }));
    const findings = scanLines(change.lines, policy);
    expect(findings.some((finding) => finding.path === 'sample.txt' && finding.line === 2 && finding.detector === 'ipv4')).toBe(true);
    expect(findings.some((finding) => finding.path === '<commit-messages>' && finding.detector === 'secret-reference')).toBe(true);
    expect(findings.some((finding) => finding.path === '<pull-request>' && finding.detector === 'address-host')).toBe(true);
    expect(change.messages).toContain(reference);
    expect(scanLines(collectDiff(root, head, head).lines, policy)).toEqual([]);
    expect(scanLines(collectTree(root, head).lines, policy).some((finding) => finding.detector === 'ipv4')).toBe(true);
  });

  it('fails closed on undecodable content and scans lockfiles without exemptions', () => {
    const { root, base } = repository();
    writeFileSync(join(root, 'binary.bin'), Buffer.from([255, 253, 128]));
    writeFileSync(join(root, 'pnpm-lock.yaml'), reference);
    const head = save(root, 'Add synthetic fixture');
    const change = collectDiff(root, base, head);
    expect(change.skipped).toEqual(['lockfile-without-manifest:pnpm-lock.yaml', 'unscanned:binary.bin']);
    expect(scanLines(change.lines, policy).map((finding) => finding.detector)).toEqual(expect.arrayContaining(['unscanned-content', 'secret-reference']));
    expect(change.patches.some((patch) => patch.content.includes(reference))).toBe(true);
  });

  it('covers transient additions, deduplicates content and keeps consecutive push ranges independent', () => {
    const { root, base } = repository();
    writeFileSync(join(root, 'sample.txt'), `${reference}\n`);
    const first = save(root, 'Add fixture');
    writeFileSync(join(root, 'sample.txt'), 'https://example.com\n');
    const second = save(root, 'Remove fixture');
    const combined = collectDiff(root, base, second);
    expect(scanLines(combined.lines, policy).filter((finding) => finding.detector === 'secret-reference')).toHaveLength(1);
    expect(combined.transient.some((patch) => patch.content.includes(reference))).toBe(true);
    expect(scanLines(collectDiff(root, base, first).lines, policy).some((finding) => finding.detector === 'secret-reference')).toBe(true);
    expect(scanLines(collectDiff(root, first, second).lines, policy)).toEqual([]);
  });

  it('does not import base content through a merge and retains merge-only additions', () => {
    const { root, base: initial } = repository();
    run(root, ['checkout', '-b', 'base-fixture']);
    run(root, ['checkout', '-b', 'feature-fixture']);
    writeFileSync(join(root, 'feature.txt'), 'Generic feature\n');
    save(root, 'Add generic feature');
    run(root, ['checkout', 'base-fixture']);
    writeFileSync(join(root, 'base-only.txt'), `${reference}\n`);
    const base = save(root, 'Add base fixture');
    run(root, ['checkout', 'feature-fixture']);
    run(root, ['-c', 'user.name=Example', '-c', 'user.email=user@example.com', '-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--no-commit', base]);
    const merged = save(root, 'Merge base fixture');
    const change = collectDiff(root, base, merged);
    expect(scanLines(change.lines, policy)).toEqual([]);
    expect(change.transient).toEqual([]);
    expect(change.paths).not.toContain('base-only.txt');
    run(root, ['checkout', '-b', 'resolution-fixture', initial]);
    writeFileSync(join(root, 'resolution.txt'), 'Generic resolution\n');
    save(root, 'Add generic resolution');
    run(root, ['-c', 'user.name=Example', '-c', 'user.email=user@example.com', '-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--no-commit', base]);
    writeFileSync(join(root, 'resolution.txt'), `${reference}\n`);
    save(root, 'Resolve merge fixture');
    writeFileSync(join(root, 'resolution.txt'), 'Generic resolution\n');
    const head = save(root, 'Remove resolution fixture');
    const resolved = collectDiff(root, base, head);
    expect(scanLines(resolved.lines, policy).map((finding) => [finding.path, finding.detector])).toEqual([['resolution.txt', 'secret-reference']]);
    expect(resolved.transient.some((patch) => patch.content.includes(reference))).toBe(true);
  });

  it.each(['sample.txt', 'sample.png'])('retains a transient opaque replacement of %s without printable runs', (path) => {
    const { root } = repository();
    const original = 'Generic fixture\n';
    const custom = { ...policy, binaryExtensions: ['.png'] };
    writeFileSync(join(root, path), original);
    const base = save(root, 'Initial text fixture');
    writeFileSync(join(root, path), Buffer.from([255, 253, 128]));
    save(root, 'Replace fixture');
    writeFileSync(join(root, path), original);
    const head = save(root, 'Restore fixture');
    const change = collectDiff(root, base, head, '', custom);
    const allowed = path.endsWith('.png');
    expect(change.paths).toEqual([path]);
    expect(change.skipped).toEqual([`${allowed ? 'binary' : 'unscanned'}:${path}`]);
    expect(scanLines(change.lines, custom).map((finding) => finding.detector)).toEqual(allowed ? [] : ['unscanned-content']);
    const policyPath = join(root, 'fixture-policy.json');
    writeFileSync(policyPath, JSON.stringify(custom));
    const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), join(import.meta.dirname, 'oss-hygiene.ts'), '--diff', base, head, '--json', '--policy', policyPath], { cwd: root, encoding: 'utf8', env: { ...process.env, OSS_HYGIENE_PRIVATE_TERMS: '' } });
    expect(result.status, result.stderr).toBe(allowed ? 0 : 1);
    expect(JSON.parse(result.stdout).skipped).toEqual(change.skipped);
  });

  it.each(['sample.txt', 'sample.png'])('excludes base opaque %s and counts an introduced parent version once', (path) => {
    const { root } = repository();
    const custom = { ...policy, binaryExtensions: ['.png'] };
    run(root, ['checkout', '-b', 'base-fixture']);
    run(root, ['checkout', '-b', 'feature-fixture']);
    writeFileSync(join(root, 'feature.txt'), 'Generic feature\n');
    const base = save(root, 'Add generic feature');
    run(root, ['checkout', 'base-fixture']);
    writeFileSync(join(root, path), Buffer.from([255, 253, 128]));
    const opaque = save(root, 'Add opaque fixture');
    run(root, ['checkout', 'feature-fixture']);
    run(root, ['-c', 'user.name=Example', '-c', 'user.email=user@example.com', '-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--no-commit', opaque]);
    const merged = save(root, 'Merge opaque fixture');
    const imported = collectDiff(root, opaque, merged, '', custom);
    expect(imported.skipped).toEqual([]);
    expect(imported.paths).not.toContain(path);
    expect(scanLines(imported.lines, custom)).toEqual([]);
    writeFileSync(join(root, path), 'Generic replacement\n');
    const head = save(root, 'Replace merged opaque fixture');
    const inherited = collectDiff(root, base, head, '', custom);
    const allowed = path.endsWith('.png');
    expect(inherited.skipped).toEqual([`${allowed ? 'binary' : 'unscanned'}:${path}`]);
    expect(scanLines(inherited.lines, custom).map((finding) => finding.detector)).toEqual(allowed ? [] : ['unscanned-content']);
    expect(inherited.lines.filter((line) => line.unscanned)).toHaveLength(allowed ? 0 : 1);
  });

  it('counts added occurrences relative to base rather than suppressing every equal line', () => {
    const { root } = repository();
    writeFileSync(join(root, 'sample.txt'), `${reference}\n`);
    const base = save(root, 'Initial counted fixture');
    writeFileSync(join(root, 'sample.txt'), `${reference}\n${reference}\n`);
    save(root, 'Add counted fixture');
    writeFileSync(join(root, 'sample.txt'), `${reference}\n`);
    const head = save(root, 'Remove counted fixture');
    const change = collectDiff(root, base, head);
    expect(scanLines(change.lines, policy).map((finding) => finding.detector)).toEqual(['secret-reference']);
    expect(change.transient).toHaveLength(1);
  });

  it('scans raw printable strings behind a UTF-16 BOM in diff and tree CLI modes', () => {
    const { root, base } = repository();
    const value = `${reference} ${publicAddress} ${['', 'Users', 'synthetic-person', 'work', ''].join('/')}\n`;
    const ascii = Buffer.from(value.length % 2 ? value + ' ' : value);
    const data = Buffer.concat([Buffer.from([255, 254]), ascii]);
    writeFileSync(join(root, 'encoded.txt'), data);
    const head = save(root, 'Add BOM fixture');
    const change = collectDiff(root, base, head);
    for (const collected of [change, collectTree(root, head)]) {
      expect(scanLines(collected.lines, policy).map((finding) => finding.detector)).toEqual(expect.arrayContaining(['secret-reference', 'ipv4', 'home-path']));
    }
    const aiInput = change.patches.map((patch) => patch.content).join('\n');
    expect(aiInput).toContain(reference);
    expect(aiInput).toContain(new TextDecoder('utf-16le').decode(data));
    for (const args of [['--diff', base, head], ['--tree', head]]) {
      const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), join(import.meta.dirname, 'oss-hygiene.ts'), ...args, '--json'], { cwd: root, encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(1);
      expect(JSON.parse(result.stdout).findings.map((finding: { detector: string }) => finding.detector)).toEqual(expect.arrayContaining(['secret-reference', 'ipv4', 'home-path']));
    }
  });

  it.each(['utf16le', 'utf16be'])('deduplicates decoded and extracted findings for genuine %s text', (encoding) => {
    const { root, base } = repository();
    const data = Buffer.from(`${reference}\n`, 'utf16le');
    if (encoding === 'utf16be') data.swap16();
    writeFileSync(join(root, 'encoded.txt'), Buffer.concat([Buffer.from(encoding === 'utf16be' ? [254, 255] : [255, 254]), data]));
    const head = save(root, 'Add wide fixture');
    for (const change of [collectDiff(root, base, head), collectTree(root, head)]) {
      expect(scanLines(change.lines, policy).map((finding) => finding.detector)).toEqual(['secret-reference']);
    }
  });

  it.each(['utf16le', 'utf16be'])('counts references once in genuine %s CRLF text', (encoding) => {
    const { root, base } = repository();
    const data = Buffer.from(`${reference}\r\n`, 'utf16le');
    if (encoding === 'utf16be') data.swap16();
    writeFileSync(join(root, 'encoded.txt'), Buffer.concat([Buffer.from(encoding === 'utf16be' ? [254, 255] : [255, 254]), data]));
    const head = save(root, 'Add wide CRLF fixture');
    for (const change of [collectDiff(root, base, head), collectTree(root, head)]) {
      expect(scanLines(change.lines, policy).map((finding) => finding.detector)).toEqual(['secret-reference']);
    }
  });

  it('does not add a shifted reference when deleting a big-endian appendix and final newline', () => {
    const { root } = repository();
    const encoded = (text: string) => Buffer.concat([Buffer.from([254, 255]), Buffer.from(text, 'utf16le').swap16()]);
    writeFileSync(join(root, 'encoded.txt'), encoded(`${reference}\nGeneric appendix\n`));
    const base = save(root, 'Initial big-endian fixture');
    writeFileSync(join(root, 'encoded.txt'), encoded(reference));
    const head = save(root, 'Remove appendix');
    const change = collectDiff(root, base, head);
    expect(scanLines(change.lines, policy)).toEqual([]);
    expect(change.lines.filter((line) => line.path === 'encoded.txt' && line.text !== '')).toEqual([]);
    const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), join(import.meta.dirname, 'oss-hygiene.ts'), '--diff', base, head, '--json'], { cwd: root, encoding: 'utf8', env: { ...process.env, OSS_HYGIENE_PRIVATE_TERMS: '' } });
    expect(result.status, result.stderr).toBe(0);
  });

  it.each(['utf16le', 'utf16be', 'utf16-no-bom', 'nul'])('scans %s text', (encoding) => {
    const { root, base } = repository();
    const value = `${reference}\n${publicAddress}\n`;
    let data = Buffer.from(value, 'utf16le');
    if (encoding === 'utf16le') data = Buffer.concat([Buffer.from([255, 254]), data]);
    if (encoding === 'utf16be') { data.swap16(); data = Buffer.concat([Buffer.from([254, 255]), data]); }
    if (encoding === 'nul') data = Buffer.from(`generic\0 ${value}`, 'utf8');
    writeFileSync(join(root, 'encoded.txt'), data);
    const head = save(root, 'Add encoded fixture');
    const change = collectDiff(root, base, head);
    expect(change.skipped).toEqual([]);
    expect(scanLines(change.lines, policy).map((finding) => finding.detector)).toEqual(expect.arrayContaining(['secret-reference', 'ipv4']));
  });

  it('does not rescan unchanged UTF-16 lines as additions', () => {
    const { root } = repository();
    const encoded = (value: string) => Buffer.concat([Buffer.from([255, 254]), Buffer.from(value, 'utf16le')]);
    writeFileSync(join(root, 'encoded.txt'), encoded(`${publicAddress}\n`));
    const base = save(root, 'Initial encoded fixture');
    writeFileSync(join(root, 'encoded.txt'), encoded(`${publicAddress}\nhttps://example.com\n`));
    const head = save(root, 'Add generic encoded text');
    expect(scanLines(collectDiff(root, base, head).lines, policy)).toEqual([]);
  });

  it('checks binary paths before content and extracts ASCII and UTF-16LE binary strings', () => {
    const { root, base } = repository();
    const custom: Policy = { ...policy, binaryExtensions: ['.png'], pathRules: [{ glob: '*.png', message: 'Synthetic path rule.' }] };
    const wide = ['host', 'synthetic-net', 'ts', 'net'].join('.');
    writeFileSync(join(root, 'sample.png'), Buffer.concat([Buffer.from([137, 255, 128, 0]), Buffer.from(reference), Buffer.from([0, 0, 255]), Buffer.from(wide, 'utf16le')]));
    const head = save(root, 'Add binary fixture');
    const change = collectDiff(root, base, head, '', custom);
    expect(change.skipped).toEqual(['binary:sample.png']);
    expect(scanLines(change.lines, custom).map((finding) => finding.detector)).toEqual(expect.arrayContaining(['forbidden-path', 'secret-reference', 'tailnet-host']));
    expect(scanLines(collectTree(root, head, custom).lines, custom).map((finding) => finding.detector)).toContain('forbidden-path');
  });

  it('recognizes sibling manifests and checks lockfile URLs, hosts and every other detector', () => {
    const { root, base } = repository();
    const custom = { ...policy, registryHosts: ['registry.npmjs.org'] };
    writeFileSync(join(root, 'package.json'), '{}');
    writeFileSync(join(root, 'pnpm-lock.yaml'), `version: ${publicAddress}\nresolved: https://${publicAddress}/package.tgz\nregistry: https://registry.npmjs.org/package\n${reference}\n`);
    const head = save(root, 'Add dependency fixture');
    const change = collectDiff(root, base, head, '', custom);
    expect(change.skipped).toEqual([]);
    const findings = scanLines(change.lines, custom);
    expect(findings.filter((finding) => finding.detector === 'ipv4')).toHaveLength(1);
    expect(findings.map((finding) => finding.detector)).toEqual(expect.arrayContaining(['registry-host', 'secret-reference']));
    expect(change.patches.map((patch) => patch.content).join('\n')).toContain('registry.npmjs.org');
  });

  it('does not parse package-manager locators as lockfile network hosts', () => {
    const { root, base } = repository();
    const custom = { ...policy, registryHosts: ['registry.npmjs.org'] };
    writeFileSync(join(root, 'package.json'), '{}');
    const descriptors = ['npm:^1.2.3', 'workspace:*', 'file:../package', 'link:../package', 'patch:package.patch', 'portal:../package', 'catalog:default'];
    writeFileSync(join(root, 'yarn.lock'), descriptors.map((descriptor) => `"synthetic-package@${descriptor}":\n  resolution: "synthetic-package@${descriptor.replace('^', '')}"`).join('\n') + '\n"synthetic-package@https://registry.npmjs.org/package":\n');
    const head = save(root, 'Add locator fixtures');
    const change = collectDiff(root, base, head, '', custom);
    expect(change.skipped).toEqual([]);
    expect(change.lines.some((line) => line.path === 'yarn.lock' && line.lockfile)).toBe(true);
    expect(scanLines(change.lines, custom)).toEqual([]);
    const findings = scanLines([{ path: 'yarn.lock', line: 1, text: 'synthetic-package@https://registry.npmjs.org/package', lockfile: true }], policy);
    expect(findings.map((finding) => [finding.detector, finding.evidence])).toEqual([['registry-host', 'regi…']]);
  });

  it('scans PR title and real body lines including tab boundaries', () => {
    const { root, base } = repository();
    const token = `ghp_${'a'.repeat(36)}`;
    const change = collectDiff(root, base, base, JSON.stringify({ title: endpoint, body: `Notes:\n${publicAddress}\n${token}\ntoken\t${token}` }));
    const findings = scanLines(change.lines, policy);
    expect(findings.map((finding) => [finding.line, finding.detector])).toEqual(expect.arrayContaining([[1, 'address-host'], [3, 'ipv4'], [4, 'credential'], [5, 'credential']]));
  });
});

describe('OSS hygiene path bytes', () => {
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Example', GIT_AUTHOR_EMAIL: 'user@example.com', GIT_COMMITTER_NAME: 'Example', GIT_COMMITTER_EMAIL: 'user@example.com' };
  const plumbing = (root: string, args: string[], input?: Buffer, env: Record<string, string> = {}) => {
    const result = spawnSync('git', args, { cwd: root, input, env: { ...gitEnv, ...env } });
    if (result.status !== 0) throw new Error('Fixture Git command failed');
    return result.stdout.toString().trim();
  };
  const withTemporaryDirectory = <T>(prefix: string, use: (directory: string) => T): T => {
    const directory = mkdtempSync(join(tmpdir(), prefix));
    try { return use(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
  };
  const commitChange = (root: string, parent: string, files: [Buffer | string, string, string?][], removed: (Buffer | string)[] = [], message = 'Generic example') =>
    withTemporaryDirectory('oss-hygiene-index-', (directory) => {
      const index = { GIT_INDEX_FILE: join(directory, 'index') };
      plumbing(root, ['read-tree', parent], undefined, index);
      const record = (mode: string, oid: string, name: Buffer | string) => Buffer.concat([Buffer.from(`${mode} ${oid}\t`), Buffer.from(name), Buffer.from([0])]);
      const info = [
        ...removed.map((name) => record('0', '0'.repeat(40), name)),
        ...files.map(([name, content, mode = '100644']) => record(mode, plumbing(root, ['hash-object', '-w', '--stdin'], Buffer.from(content)), name)),
      ];
      plumbing(root, ['update-index', '-z', '--index-info'], Buffer.concat(info), index);
      return plumbing(root, ['commit-tree', plumbing(root, ['write-tree'], undefined, index), '-p', parent, '-m', message]);
    });
  const commitNames = (root: string, parent: string, names: Buffer[], content = 'Generic content\n') =>
    commitChange(root, parent, names.map((name) => [name, content]));
  const cli = (root: string, args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), join(import.meta.dirname, 'oss-hygiene.ts'), ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, OSS_HYGIENE_PRIVATE_TERMS: '', ...env } });
  const review = (root: string, mode: string, env: Record<string, string>) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), join(import.meta.dirname, 'oss-hygiene-review.ts'), mode], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });
  const c0 = Buffer.from([0x62, 0x61, 0x64, 0xc0, 0x2e, 0x74, 0x78, 0x74]);
  const c1 = Buffer.from([0x62, 0x61, 0x64, 0xc1, 0x2e, 0x74, 0x78, 0x74]);
  const blocked = (form: string) => `OSS hygiene: the change or one of its commits adds or changes the entry of a path that is not valid UTF-8; give it a valid name. Path bytes: ${form}\n`;
  const treeBlocked = (form: string) => `OSS hygiene: the scanned tree holds a path that is not valid UTF-8; rename it. Path bytes: ${form}\n`;

  it('fails closed on two names that decode to the same replacement text and names each by its bytes', () => {
    const { root, base } = repository();
    expect(c0.toString('utf8')).toBe(c1.toString('utf8'));
    const both = commitNames(root, base, [c0, c1]);
    expect(plumbing(root, ['ls-tree', '--name-only', both]).split('\n')).toHaveLength(3);
    for (const [name, form] of [[c0, String.raw`"bad\xc0.txt"`], [c1, String.raw`"bad\xc1.txt"`]] as const) {
      const head = commitNames(root, base, [name]);
      expect(() => collectDiff(root, base, head)).toThrow(InvalidPathError);
      for (const args of [['--diff', base, head], ['--tree', head], ['--diff', base, head, '--json']]) {
        const result = cli(root, args);
        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toBe(args[0] === '--tree' ? treeBlocked(form) : blocked(form));
      }
    }
    expect(cli(root, ['--diff', base, both]).stderr).toBe(blocked(String.raw`"bad\xc0.txt"`));
    expect(cli(root, ['--tree', both]).stderr).toBe(treeBlocked(String.raw`"bad\xc0.txt"`));
  });

  it('fails closed on a name that only an intermediate commit adds', () => {
    const { root, base } = repository();
    const added = commitNames(root, base, [c1]);
    const removed = plumbing(root, ['commit-tree', `${base}^{tree}`, '-p', added, '-m', 'Generic removal']);
    expect(plumbing(root, ['diff', '--name-only', base, removed])).toBe('');
    const result = cli(root, ['--diff', base, removed]);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(blocked(String.raw`"bad\xc1.txt"`));
  });

  it('prints byte forms in printable ASCII with quotes, backslashes and number signs escaped', () => {
    const { root, base } = repository();
    const name = Buffer.concat([Buffer.from('q"b\\#\x01\x7f'), Buffer.from([0xff, 0xe2, 0x80])]);
    const result = cli(root, ['--tree', commitNames(root, base, [name])]);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(treeBlocked(String.raw`"q\"b\\\x23\x01\x7f\xff\xe2\x80"`));
  });

  it('stops AI planning and preparation before a manifest exists', () => {
    const { root, base } = repository();
    const head = commitNames(root, base, [c0]);
    mkdirSync(join(root, '.github', 'oss-hygiene'), { recursive: true });
    copyFileSync(join(import.meta.dirname, '..', '..', '.github', 'oss-hygiene', 'policy.json'), join(root, '.github', 'oss-hygiene', 'policy.json'));
    const temp = temporaryDirectory('oss-hygiene-runner-');
    const eventPath = join(temp, 'event.json');
    const output = join(temp, 'output');
    writeFileSync(eventPath, JSON.stringify({ pull_request: { title: 'Generic title', body: '', head: { repo: { full_name: 'example/product' } }, base: { repo: { full_name: 'example/product' } } } }));
    writeFileSync(output, '');
    const env = { GITHUB_EVENT_PATH: eventPath, GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_REPOSITORY: 'example/product', GITHUB_OUTPUT: output, SCAN_BASE: base, HEAD_SHA: head, RUNNER_TEMP: temp, PART: '1', PART_COUNT: '1' };
    const plan = review(root, 'plan', env);
    expect(plan.status).toBe(1);
    expect(plan.stdout).toBe('');
    expect(plan.stderr).toBe(blocked(String.raw`"bad\xc0.txt"`));
    expect(readFileSync(output, 'utf8')).toMatch(/^mode<<(HYGIENE_[0-9a-f]{32})\nevaluate\n\1\n$/);
    const prepare = review(root, 'prepare', env);
    expect(prepare.status).toBe(1);
    expect(prepare.stderr).toBe(blocked(String.raw`"bad\xc0.txt"`));
    expect(existsSync(join(temp, 'oss-hygiene-manifest.json'))).toBe(false);
  });

  describe('with a name that is not valid UTF-8 in the base', () => {
    const based = () => {
      const { root, base: start } = repository();
      return { root, base: commitNames(root, start, [c0]) };
    };
    const finding = (path: string, line = 1) => `${logPath(path)}:${String(line)} secret-reference op:/…`;

    it('passes an unrelated change and still examines it', () => {
      const { root, base } = based();
      const clean = cli(root, ['--diff', base, commitChange(root, base, [['normal.txt', 'Generic content\n']])]);
      expect([clean.status, clean.stderr]).toEqual([0, '']);
      const planted = commitChange(root, base, [['normal.txt', `${reference}\n`]]);
      const result = cli(root, ['--diff', base, planted]);
      expect([result.status, result.stderr]).toEqual([1, '']);
      expect(result.stdout).toContain(`\n${finding('normal.txt')}\n`);
      expect(collectDiff(root, base, planted).paths).toEqual(['normal.txt']);
    });

    it('passes a change that deletes it', () => {
      const { root, base } = based();
      const result = cli(root, ['--diff', base, commitChange(root, base, [], [c0])]);
      expect([result.status, result.stderr]).toEqual([0, '']);
    });

    it('blocks a rename to a valid name on its content, not on the name', () => {
      const { root, base } = based();
      const result = cli(root, ['--diff', base, commitChange(root, base, [['renamed.txt', `${reference}\n`]], [c0])]);
      expect([result.status, result.stderr]).toEqual([1, '']);
      expect(result.stdout).toContain(`\n${finding('renamed.txt')}\n`);
    });

    it('fails closed when the change modifies its content', () => {
      const { root, base } = based();
      const result = cli(root, ['--diff', base, commitChange(root, base, [[c0, 'Changed content\n']])]);
      expect([result.status, result.stdout, result.stderr]).toEqual([1, '', blocked(String.raw`"bad\xc0.txt"`)]);
    });

    it('fails closed when a commit modifies it and a later commit restores it', () => {
      const { root, base } = based();
      const restored = commitChange(root, commitChange(root, base, [[c0, 'Changed content\n']]), [[c0, 'Generic content\n']]);
      expect(plumbing(root, ['diff', '--name-only', base, restored])).toBe('');
      expect(cli(root, ['--diff', base, restored]).stderr).toBe(blocked(String.raw`"bad\xc0.txt"`));
    });

    it.each([['a mode change', '100755'], ['a change to a link', '120000'], ['a change to a submodule', '160000']])('fails closed on %s with the same object id, alone and when a later commit restores it', (_change, mode) => {
      const { root, base } = based();
      const changed = commitChange(root, base, [[c0, 'Generic content\n', mode]]);
      const restored = commitChange(root, changed, [[c0, 'Generic content\n']]);
      expect(plumbing(root, ['ls-tree', changed]).split(' ')[0]).toBe(mode);
      expect(plumbing(root, ['diff', '--name-only', base, restored])).toBe('');
      for (const head of [changed, restored]) {
        const result = cli(root, ['--diff', base, head]);
        expect([result.status, result.stdout, result.stderr]).toEqual([1, '', blocked(String.raw`"bad\xc0.txt"`)]);
      }
    });

    it('fails closed on a merge that takes an older entry from a parent in the base history', () => {
      const { root, base: start } = repository();
      const old = commitChange(root, start, [[c0, 'Generic content\n', '100755']]);
      const base = commitChange(root, old, [[c0, 'Generic content\n']]);
      const head = plumbing(root, ['commit-tree', `${old}^{tree}`, '-p', base, '-p', old, '-m', 'Generic merge']);
      expect(plumbing(root, ['ls-tree', head]).split(' ')[0]).toBe('100755');
      const result = cli(root, ['--diff', base, head]);
      expect([result.status, result.stdout, result.stderr]).toEqual([1, '', blocked(String.raw`"bad\xc0.txt"`)]);
    });

    it('fails closed in tree mode', () => {
      const { root, base } = based();
      const result = cli(root, ['--tree', base]);
      expect([result.status, result.stdout, result.stderr]).toEqual([1, '', treeBlocked(String.raw`"bad\xc0.txt"`)]);
    });
  });

  it.each([':/x', ':(top)secret.txt', ':!*.txt', 'star*[x].txt'])('reports a finding in a file named %s', (name) => {
    const { root, base } = repository();
    const neighbour = name.startsWith(':/') ? 'x' : name === 'star*[x].txt' ? 'starAx.txt' : 'secret.txt';
    const head = commitChange(root, base, [[name, `${reference}\n`], [neighbour, `Generic\n${reference}-neighbour\n`]]);
    const result = cli(root, ['--diff', base, head]);
    expect([result.status, result.stderr]).toEqual([1, '']);
    const expected = [[name, 1], [neighbour, 2]] as const;
    expect(result.stdout.split('\n').slice(1, -2)).toEqual([...expected].sort(([left], [right]) => Buffer.compare(Buffer.from(left), Buffer.from(right))).map(([path, line]) => `${logPath(path)}:${String(line)} secret-reference op:/…`));
  });

  it('prints fixed labels unquoted and files of the same names quoted', () => {
    const { root, base } = repository();
    const head = commitChange(root, base, [['<commit-messages>', `${reference}\n`], ['<pull-request>', `${reference}\n`]], [], reference);
    const [result, json] = withTemporaryDirectory('oss-hygiene-pr-', (directory) => {
      const pullRequest = join(directory, 'pr.json');
      writeFileSync(pullRequest, JSON.stringify({ title: reference, body: '' }));
      return [cli(root, ['--diff', base, head, '--pr-file', pullRequest]), cli(root, ['--diff', base, head, '--pr-file', pullRequest, '--json'])];
    });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout.split('\n').slice(1, -2)).toEqual(['"<commit-messages>"', '"<pull-request>"', '<commit-messages>', '<pull-request>'].map((location) => `${location}:1 secret-reference op:/…`));
    expect(JSON.parse(json.stdout)).toHaveProperty('findings', ['<commit-messages>', '<pull-request>', '<commit-messages>', '<pull-request>'].map((path) => ({ path, line: 1, detector: 'secret-reference', evidence: 'op:/…' })));
    const stdin = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), join(import.meta.dirname, 'oss-hygiene.ts'), '--stdin'], { cwd: root, input: `${reference}\n`, encoding: 'utf8', env: { ...process.env, OSS_HYGIENE_PRIVATE_TERMS: '' } });
    expect(stdin.stdout.split('\n')[1]).toBe('<stdin>:1 secret-reference op:/…');
  });

  it('checks path rules once for a fixed label and once for a file of the same name', () => {
    const custom: Policy = { ...policy, pathRules: [{ glob: '<pull-request>', message: 'Synthetic path rule.' }] };
    const lines = [{ path: '<pull-request>', line: 1, text: '', label: true }, { path: '<pull-request>', line: 1, text: '' }];
    expect(scanLines(lines, custom).filter((finding) => finding.detector === 'forbidden-path')).toEqual([
      { path: '<pull-request>', line: 1, detector: 'forbidden-path', evidence: 'Synt…', label: true },
      { path: '<pull-request>', line: 1, detector: 'forbidden-path', evidence: 'Synt…' },
    ]);
  });

  it('fails closed on a change listing with an odd number of fields', () => {
    const { root, base } = repository();
    const head = commitChange(root, base, [['normal.txt', 'Generic content\n']]);
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    const result = withTemporaryDirectory('oss-hygiene-git-', (directory) => {
      writeFileSync(join(directory, 'git'), `#!/bin/sh\n'${realGit}' "$@" || exit $?\ncase " $* " in *" --name-status "*) printf 'M\\0' ;; esac\n`);
      chmodSync(join(directory, 'git'), 0o755);
      return cli(root, ['--diff', base, head], { PATH: `${directory}:${process.env.PATH ?? ''}` });
    });
    expect([result.status, result.stdout, result.stderr]).toEqual([2, '', 'OSS hygiene usage or internal error; check arguments, policy, refs and private-term expressions.\n']);
  });

  it('logs a deterministic finding path in printable ASCII only', () => {
    const { root, base } = repository();
    const name = 'docs##[error]\u{fe0f}\u00a0\r\u{1f600}.txt';
    const head = commitNames(root, base, [Buffer.from(name)], `${reference}\n`);
    const result = cli(root, ['--diff', base, head]);
    expect(result.status, result.stderr).toBe(1);
    const lines = result.stdout.split('\n');
    expect(lines[1]).toBe(String.raw`"docs\u0023\u0023[error]\ufe0f\u00a0\u000d\ud83d\ude00.txt":1 secret-reference op:/…`);
    expect(JSON.parse(lines[1]?.slice(0, lines[1].indexOf('":1 ') + 1) ?? '')).toBe(name);
    expect(result.stdout.replace(' op:/…', '')).toMatch(/^[\x20-\x7e\n]*$/);
  });
});

describe('OSS hygiene review partition metadata', () => {
  const change = (patches: Patch[], transient: Patch[] = []): Change => ({
    lines: [], patches, transient, messages: '', pullRequest: '', skipped: [],
    paths: [...new Set([...patches, ...transient].map((patch) => patch.path))],
  });
  const payload = (parts: ReturnType<typeof partitionChange>, fileName: string, path: string): string => {
    const marker = `Path: ${JSON.stringify(path)}\n`;
    const sections = parts.flatMap((part) => part.files
      .filter((file) => file.name === fileName || (fileName === 'patches' && file.name.startsWith('patches/')))
      .flatMap((file) => {
        const headers = [...file.content.matchAll(/^Path: "(?:\\.|[^"\\])*"\n/gm)];
        return headers.filter((header) => header[0] === marker).map((header, index) => {
          const start = (header.index ?? 0) + marker.length;
          const next = headers[index + 1]?.index ?? file.content.length;
          return file.content.slice(start, next);
        });
      }));
    return sections.join('');
  };
  const indexText = (part: ReturnType<typeof partitionChange>[number]): string => part.files.find((file) => file.name === 'index.txt')?.content ?? '';

  it('announces two and three patch pieces, leaves an uncut path unannounced, and preserves bytes', () => {
    const two = '@@ -1 +1 @@\n' + 'two\n'.repeat(45_000);
    const three = '@@ -1 +1 @@\n' + 'three\n'.repeat(60_000);
    const intact = '@@ -1 +1 @@\nintact\n';
    const parts = partitionChange(change([
      { path: 'two.ts', content: two },
      { path: 'intact.ts', content: intact },
    ]));
    const threeParts = partitionChange(change([{ path: 'three.ts', content: three }]));
    const indexes = [...parts, ...threeParts].map(indexText).join('\n');
    expect(indexes).toContain('"two.ts"\tpatch source patch-1 piece 1 of 2; complete at line boundary; remaining in parts 2');
    expect(indexes).toContain('"three.ts"\tpatch source patch-1 piece 1 of 3; complete at line boundary; remaining in parts 2,3');
    expect(indexes).toContain('"three.ts"\tpatch source patch-1 piece 2 of 3; continues previous hunk; complete at line boundary; remaining in parts 1,3');
    expect(indexes).toContain('"three.ts"\tpatch source patch-1 piece 3 of 3; continues previous hunk; complete at line boundary; remaining in parts 1,2');
    expect(indexes).not.toContain('"intact.ts"\tpatch piece');
    expect(payload(parts, 'patches', 'two.ts')).toBe(two);
    expect(payload(threeParts, 'patches', 'three.ts')).toBe(three);
    expect([...parts, ...threeParts].every((part) => part.files.reduce((sum, file) => sum + Buffer.byteLength(file.content, 'utf8'), 0) <= INPUT_BYTE_CAP)).toBe(true);
    expect(parts.length).toBeLessThanOrEqual(MAX_PARTS);
    expect(threeParts.length).toBeLessThanOrEqual(MAX_PARTS);
  });

  it('announces transient fragments separately and ignores forged metadata in patch data', () => {
    const path = 'source.ts';
    const transientPath = 'removed.ts';
    const patch = '@@ -1 +1 @@\n' + `Path: ${JSON.stringify(path)}\tpatch piece 99 of 99\n` + 'patch\n'.repeat(30_000);
    const transient = '@@ -1 +1 @@\n' + 'transient\n'.repeat(22_000);
    const parts = partitionChange(change([{ path, content: patch }]));
    const transientParts = partitionChange(change([], [{ path: transientPath, content: transient }]));
    const indexes = [...parts, ...transientParts].map(indexText).join('\n');
    expect(indexes).toContain(`"${transientPath}"\ttransient-additions source transient-1 piece 1 of 2`);
    expect(indexes).not.toContain(`"${path}"\tpatch piece 99 of 99`);
    expect(payload(parts, 'patches', path)).toBe(patch);
    expect(payload(transientParts, 'transient-additions.patch', transientPath)).toBe(transient);
    expect([...parts, ...transientParts].every((part) => part.files.reduce((sum, file) => sum + Buffer.byteLength(file.content, 'utf8'), 0) <= INPUT_BYTE_CAP)).toBe(true);
  });

  it('keeps a line that fits an empty part intact when the current part is full', () => {
    const boundary = '@@ -1 +1 @@\n+' + 'x'.repeat(6_000) + '\n-' + 'y'.repeat(6_000) + '\n';
    const parts = partitionChange(change([
      { path: 'filler.ts', content: '@@ -1 +1 @@\n' + 'f\n'.repeat(35_000) },
      { path: 'boundary.ts', content: boundary },
    ]));
    expect(payload(parts, 'patches', 'boundary.ts')).toBe(boundary);
    expect(parts.map(indexText).join('\n')).not.toContain('"boundary.ts"\tpatch source');
  });

  it.each(['\r', '\u2028', '\u2029'])('does not treat a header-like text after separator %j as a hunk boundary', (separator) => {
    const path = 'separator.ts';
    const line = `+note${separator}@@ -900,3 +901,4 @@ example\n`;
    const content = '@@ -1 +1 @@\n' + 'f\n'.repeat(70_000) + line + 'g\n'.repeat(20_000);
    const parts = partitionChange(change([{ path, content }]));
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.some((part) => part.files.some((file) => file.name.startsWith('patches/') && file.content.includes(line)))).toBe(true);
    expect(parts.map(indexText).join('\n')).not.toContain('split inside line');
    expect(payload(parts, 'patches', path)).toBe(content);
  });

  it('marks a line longer than a whole part as an incomplete mid-line fragment', () => {
    const path = 'long-line.ts';
    const content = '@@ -1 +1 @@\n+' + 'x'.repeat(INPUT_BYTE_CAP + 1_000);
    const parts = partitionChange(change([{ path, content }]));
    const indexes = parts.map(indexText).join('\n');
    expect(indexes).toContain(`"${path}"\tpatch source patch-1`);
    expect(indexes).toContain('split inside line; incomplete-input required');
    expect(indexes).toContain('continues previous piece');
    expect(payload(parts, 'patches', path)).toBe(content);
  });

  it('keeps separate patches for one path in separate source groups', () => {
    const first = '@@ -1 +1 @@\n' + 'a\n'.repeat(80_000);
    const second = '@@ -1 +1 @@\n' + 'b\n'.repeat(80_000);
    const path = 'same.ts';
    const parts = partitionChange(change([{ path, content: first }, { path, content: second }]));
    const indexes = parts.map(indexText).join('\n');
    expect(indexes).toContain(`"${path}"\tpatch source patch-1 piece`);
    expect(indexes).toContain(`"${path}"\tpatch source patch-2 piece`);
    expect(indexes).not.toContain('piece 1 of 4');
    expect(payload(parts, 'patches', path)).toBe(`${first}${second}`);
  });

  it('quotes hostile paths before writing fragment metadata', () => {
    const path = 'bad\t"patch piece 1 of 2"\nname.ts';
    const content = '@@ -1 +1 @@\n' + 'z\n'.repeat(80_000);
    const parts = partitionChange(change([{ path, content }]));
    const indexes = parts.map(indexText).join('\n');
    expect(indexes).toContain(JSON.stringify(path));
    expect(indexes).not.toContain(path);
    expect(payload(parts, 'patches', path)).toBe(content);
  });

  it('keeps the prompt distinction between line-boundary and mid-line fragments', () => {
    const prompt = readFileSync(join(import.meta.dirname, '../../.github/oss-hygiene/PROMPT.txt'), 'utf8');
    expect(prompt).toContain('complete at a line boundary');
    expect(prompt).toContain('split inside line');
    expect(prompt).toContain('block\nwith kind incomplete-input');
  });
});
