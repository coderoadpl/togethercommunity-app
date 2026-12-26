import { configDefaults, defineConfig } from 'vitest/config';
import { parseCLI } from 'vitest/node';

import pkg from './package.json' with { type: 'json' };
import postgresTestFiles from './postgres-test-files.json' with { type: 'json' };

const commandLineExclusions = parseCLI(['vitest', ...process.argv.slice(2)], { allowUnknownOptions: true }).options.exclude ?? [];

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_COMMIT_SHA__: JSON.stringify('unknown'),
  },
  test: {
    hookTimeout: 60000,
    maxWorkers: 4,
    fileParallelism: process.env['TOGETHER_TEST_SERIAL'] !== '1',
    testTimeout: 60000,
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
      reporter: ['text-summary', 'json', 'json-summary'],
      include: [
        'core/**/*.{ts,tsx}',
        'adapters/**/*.{ts,tsx}',
        'apps/**/*.{ts,tsx}',
        'scripts/**/*.ts',
      ],
      exclude: [
        '**/*.test.{ts,tsx}',
        '**/*.stories.tsx',
        '**/*.d.ts',
        'apps/web/src/test/**',
        'apps/web/**/*.config.ts',
        'core/domain/snapshots/fixtures.ts',
        'adapters/db/seed.ts',
        'adapters/db/seed-data.ts',
        'adapters/db/reseed.ts',
        'adapters/db/reseed-run.ts',
        'adapters/db/migrate.ts',
        'adapters/db/test-database-setup.ts',
        'scripts/coverage-layers.ts',
        'scripts/coverage-report.ts',
        'scripts/coverage-check.ts',
      ],
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          exclude: [...configDefaults.exclude, ...commandLineExclusions, ...postgresTestFiles],
          hookTimeout: 60000,
          include: [
            'core/**/*.test.ts',
            'core/**/*.test.tsx',
            'adapters/**/*.test.ts',
            'adapters/**/*.test.tsx',
            'apps/cli/**/*.test.ts',
            'apps/cli/**/*.test.tsx',
            'apps/server/**/*.test.ts',
            'apps/server/**/*.test.tsx',
            'apps/web/build/**/*.test.ts',
            'eslint-plugin-together/**/*.test.js',
            'config-regression/**/*.test.ts',
            'scripts/**/*.test.ts',
          ],
        },
      },
      {
        extends: true,
        test: {
          name: 'postgres',
          environment: 'node',
          globalSetup: ['adapters/db/test-database-setup.ts'],
          hookTimeout: 60000,
          include: postgresTestFiles,
        },
      },
      {
        extends: true,
        test: {
          name: 'web',
          environment: 'jsdom',
          hookTimeout: 60000,
          testTimeout: 15000,
          include: ['apps/web/src/**/*.test.ts', 'apps/web/src/**/*.test.tsx'],
          setupFiles: [
            'apps/web/src/test/setup.ts',
            'apps/web/src/components/ui/markdown-editor-test-setup.ts',
            'apps/web/src/i18n/dictionaries-test-setup.ts',
          ],
        },
      },
    ],
  },
});
