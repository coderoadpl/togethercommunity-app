export function assertBackupBuilderCertificatePolicy(dockerfile: string): void {
  const instructions = dockerfile
    .replace(/\\\r?\n/gu, ' ')
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/\s+/gu, ' '))
    .filter((line) => line !== '' && !line.startsWith('#'));
  let inBuilder = false;
  let builders = 0;
  for (const instruction of instructions) {
    if (/^FROM /iu.test(instruction)) {
      inBuilder = / AS builder$/iu.test(instruction);
      if (inBuilder) builders += 1;
      continue;
    }
    if (!inBuilder) continue;
    const [operation, ...arguments_] = instruction.split(' ');
    const normalized = `${operation?.toUpperCase() ?? ''} ${arguments_.join(' ')}`;
    if (/\bupdate-ca-certificates\b/iu.test(normalized)) {
      throw new Error(`Backup builder must not regenerate the CA bundle: ${normalized}`);
    }
    if (/(?:\betc\/ssl\b|\busr\/(?:local\/)?share\/ca-certificates\b|\bca-certificates\.crt\b)/iu.test(normalized)
      && normalized !== 'RUN test -s /etc/ssl/certs/ca-certificates.crt && pnpm run build:backup') {
      throw new Error(`Backup builder must not modify or extend certificate inputs: ${normalized}`);
    }
  }
  if (builders !== 1) throw new Error('Expected exactly one backup builder stage');
}
