import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

const permissionsSchema = z.record(z.enum(['read', 'write', 'none']));
const workflowSchema = z.object({
  permissions: permissionsSchema,
  jobs: z.record(z.object({ permissions: permissionsSchema.optional() })),
});

const cases = [
  {
    file: 'oss-hygiene.yml',
    defaults: { contents: 'read' },
    jobs: {
      'oss-hygiene-deterministic': { contents: 'read' },
      'oss-hygiene-ai': { contents: 'read' },
      'oss-hygiene-plan': { contents: 'read' },
      'oss-hygiene-parts': { contents: 'read' },
    },
  },
  {
    file: 'ci.yml',
    defaults: { contents: 'read' },
    jobs: {
      plan: { contents: 'read' },
      check: { contents: 'read', 'id-token': 'write' },
      'dependency-audit': { contents: 'read' },
      'telemetry-mongodb': { contents: 'read', 'id-token': 'write' },
      visual: { contents: 'read' },
      smoke: { contents: 'read', 'id-token': 'write' },
      e2e: { contents: 'read', 'id-token': 'write' },
      'backup-image': { contents: 'read', 'id-token': 'write' },
      'previous-release': { contents: 'read', 'id-token': 'write' },
      'dispatch-ci': { contents: 'read', actions: 'read' },
      'release-tag': { contents: 'write' },
    },
  },
  {
    file: 'cla.yml',
    defaults: {},
    jobs: {
      cla: { contents: 'write', 'pull-requests': 'write', issues: 'write', statuses: 'write' },
    },
  },
  {
    file: 'main-watchdog.yml',
    defaults: {},
    jobs: { watch: { contents: 'read', actions: 'read', deployments: 'read' } },
  },
  {
    file: 'promotion-guard.yml',
    defaults: { contents: 'read' },
    jobs: { 'promotion-guard': { contents: 'read', 'pull-requests': 'write', actions: 'read' } },
  },
  {
    file: 'release-production.yml',
    defaults: {},
    jobs: {
      verify: { contents: 'read', actions: 'read' },
      publish: { contents: 'read', actions: 'read', packages: 'write', 'id-token': 'write' },
    },
  },
  {
    file: 'release-sdk.yml',
    defaults: { contents: 'read' },
    jobs: { publish: { contents: 'read', 'id-token': 'write' } },
  },
  {
    file: 'rollback-production.yml',
    defaults: {},
    jobs: { 'verify-rollback': { packages: 'read' } },
  },
  {
    file: 'rulesets-drift.yml',
    defaults: { contents: 'read' },
    jobs: { 'rulesets-drift': { contents: 'read', issues: 'write' } },
  },
  {
    file: 'staging-links.yml',
    defaults: {},
    jobs: { publish: { deployments: 'write', 'pull-requests': 'write' } },
  },
  {
    file: 'storybook-pages.yml',
    defaults: { contents: 'read' },
    jobs: {
      build: { contents: 'read' },
      assemble: { contents: 'read', pages: 'read' },
      publish: { contents: 'read', pages: 'write', 'id-token': 'write' },
    },
  },
];

describe('workflow token least privilege', () => {
  it.each(cases)('grants only the required jobs write access in $file', (entry) => {
    const path = join(import.meta.dirname, '..', '..', '.github', 'workflows', entry.file);
    const workflow = workflowSchema.parse(parse(readFileSync(path, 'utf8')));
    expect(workflow.permissions).toEqual(entry.defaults);
    expect(Object.values(workflow.permissions)).not.toContain('write');
    expect(Object.fromEntries(Object.entries(workflow.jobs).map(([name, job]) => [
      name, job.permissions ?? workflow.permissions,
    ]))).toEqual(entry.jobs);
  });
});
