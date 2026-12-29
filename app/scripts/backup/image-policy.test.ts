import { describe, expect, it } from 'vitest';

import type { ImageFile } from './image-archive.js';
import { assertBackupBuilderCertificatePolicy, assertBackupRootfs } from './image-policy.js';

const imageId = `sha256:${'a'.repeat(64)}`;
const inspect = [{ Id: imageId, Architecture: 'amd64', Os: 'linux', Config: { User: '65532:65532', WorkingDir: '/work' } }];

describe('backup root filesystem entry modes', () => {
  it.each<ImageFile['type']>(['file', 'directory', 'symlink', 'hardlink'])('rejects setuid and setgid bits on a %s entry', (type) => {
    for (const mode of [0o4755, 0o2755]) {
      const entry: ImageFile = { path: 'usr/synthetic', mode, uid: 0, gid: 0, type, link: '', data: Buffer.from('synthetic') };
      expect(() => assertBackupRootfs(new Map([[entry.path, entry]]), inspect, imageId, ''))
        .toThrow(`Setuid or setgid image entry: ${entry.path}`);
    }
  });
});

const builder = [
  'FROM synthetic-base AS builder',
  'RUN test -s /etc/ssl/certs/ca-certificates.crt && pnpm run build:backup',
  'RUN test -s /usr/share/doc/ca-certificates/copyright && \\',
  '    dpkg-query -W ca-certificates > /build/ca-certificates.tsv',
];
const dockerfile = (...extra: string[]) => [...builder, ...extra, 'FROM scratch', 'COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt'].join('\n');

describe('backup builder certificate policy', () => {
  it('accepts reads of the inherited bundle and package metadata and the final direct copy', () => {
    expect(() => assertBackupBuilderCertificatePolicy(dockerfile())).not.toThrow();
  });

  it('normalizes instruction case, indentation, whitespace and continuations', () => {
    const source = dockerfile().replace('RUN test -s', '  run  test -s').replace(' && pnpm', ' && \\\r\n    pnpm');
    expect(() => assertBackupBuilderCertificatePolicy(source)).not.toThrow();
  });

  it.each([
    'RUN update-ca-certificates',
    'run   update-ca-certificates --fresh',
    'RUN set -eu; \\\n    update-ca-certificates',
    'RUN ["update-ca-certificates", "--fresh"]',
    'RUN /usr/sbin/update-ca-certificates',
    'COPY extra.crt /usr/local/share/ca-certificates/extra.crt',
    'ADD extra.crt /usr/share/ca-certificates/extra.crt',
    'COPY ["extra.crt", "/etc/ssl/certs/extra.crt"]',
    'RUN cp extra.crt /etc/ssl/certs/',
    'RUN cat extra.crt >> /etc/ssl/certs/ca-certificates.crt',
    'RUN rm /etc/ssl/certs/ca-certificates.crt',
    'RUN sed -i s/old/new/ /etc/ssl/certs/ca-certificates.crt',
    'RUN ln -sf extra.crt /usr/local/share/ca-certificates/extra.crt',
    'RUN test -s /etc/ssl/certs/ca-certificates.crt && pnpm run build:backup && update-ca-certificates',
  ])('rejects a synthetic builder mutation: %s', (mutation) => {
    expect(() => assertBackupBuilderCertificatePolicy(dockerfile(mutation))).toThrow(/must not (?:regenerate|modify or extend)/u);
  });

  it('ignores comments and does not apply the builder policy to unrelated stages', () => {
    const source = `${dockerfile('# RUN update-ca-certificates')}\nFROM synthetic-base AS other\nRUN update-ca-certificates`;
    expect(() => assertBackupBuilderCertificatePolicy(source)).not.toThrow();
  });

  it.each(['FROM scratch', `${dockerfile()}\nFROM synthetic-base AS builder`])('requires one unambiguous builder stage', (source) => {
    expect(() => assertBackupBuilderCertificatePolicy(source)).toThrow('Expected exactly one backup builder stage');
  });
});
