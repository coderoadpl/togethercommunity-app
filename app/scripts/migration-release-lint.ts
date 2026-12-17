import { join } from 'node:path';

import { lintMigrationReleaseClasses } from './migration-release-classes.js';

try {
  const problems = lintMigrationReleaseClasses(join(import.meta.dirname, '..', 'drizzle'));
  if (problems.length > 0) {
    process.stderr.write(`migration-release-lint: ${String(problems.length)} issue(s)\n${problems.join('\n')}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write('migration-release-lint: OK\n');
  }
} catch (error) {
  process.stderr.write(`migration-release-lint: ${String(error)}\n`);
  process.exitCode = 1;
}
