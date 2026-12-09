import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const schemaRoot = new URL('../adapters/invoicing/xsd/', import.meta.url);
const output = new URL('../adapters/invoicing/fa3-schemas.generated.ts', import.meta.url);

export const generateFa3Schemas = (): string => {
  const paths = readdirSync(schemaRoot, { recursive: true, encoding: 'utf8' })
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => path.endsWith('.xsd'))
    .sort();
  const entries = paths.map((path) => {
    const base64 = readFileSync(new URL(path, schemaRoot)).toString('base64');
    const lines = Array.from(base64.matchAll(/.{1,120}/gu), ([chunk]) => `    '${chunk}'`);
    return `  '${path}': [\n${lines.join(',\n')},\n  ].join(''),`;
  });
  return `export const fa3Schemas = {\n${entries.join('\n')}\n} as const;\n`;
};

if (import.meta.main) writeFileSync(output, generateFa3Schemas());
