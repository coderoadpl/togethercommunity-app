import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { collectDiff, collectTree, globMatches, parsePolicy, scanLines } from './oss-hygiene.js';
import type { Detector, Policy } from './oss-hygiene.js';

const policy: Policy = { detectors: {}, pathRules: [], allowlist: [] };
const ip = (parts: number[]) => parts.join('.');
const publicAddress = ip([9, 8, 7, 6]);
const sharedAddress = ip([100, 70, 1, 2]);
const endpoint = `${ip([9, 8, 7, 6])}.sslip.io`;
const reference = ['op:/', 'synthetic-vault', 'synthetic-item', 'field'].join('/');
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

const repository = () => {
  const root = mkdtempSync(join(tmpdir(), 'oss-hygiene-test-'));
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

  it('does not interpret lockfile versions, checksums or SVG paths as addresses', () => {
    expect(scan(publicAddress, 'app/pnpm-lock.yaml')).toEqual([]);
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

describe('OSS hygiene Git data boundary', () => {
  it('scans only additions, full commit messages and optional PR text', () => {
    const { root, base } = repository();
    writeFileSync(join(root, 'sample.txt'), `https://example.com\n${publicAddress}\n`);
    const head = save(root, `Generic change\n\n${reference}`);
    const change = collectDiff(root, base, head, endpoint);
    const findings = scanLines(change.lines, policy);
    expect(findings.some((finding) => finding.path === 'sample.txt' && finding.line === 2 && finding.detector === 'ipv4')).toBe(true);
    expect(findings.some((finding) => finding.path === '<commit-messages>' && finding.detector === 'secret-reference')).toBe(true);
    expect(findings.some((finding) => finding.path === '<pull-request>' && finding.detector === 'address-host')).toBe(true);
    expect(change.context).toContain('commitMessages');
    expect(scanLines(collectDiff(root, head, head).lines, policy)).toEqual([]);
    expect(scanLines(collectTree(root, head).lines, policy).some((finding) => finding.detector === 'ipv4')).toBe(true);
  });

  it('lists binary and AI-only lockfile omissions but still scans lockfile secrets', () => {
    const { root, base } = repository();
    writeFileSync(join(root, 'binary.bin'), Buffer.from([0, 1, 2]));
    writeFileSync(join(root, 'pnpm-lock.yaml'), reference);
    const head = save(root, 'Add synthetic fixture');
    const change = collectDiff(root, base, head);
    expect(change.skipped).toEqual(['binary:binary.bin', 'ai-lockfile:pnpm-lock.yaml']);
    expect(scanLines(change.lines, policy)[0]?.detector).toBe('secret-reference');
    expect(change.context).not.toContain(reference);
  });
});
