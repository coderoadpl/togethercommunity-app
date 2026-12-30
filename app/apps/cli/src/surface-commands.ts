import type { Command } from 'commander';
import { z } from 'zod';

import type { ApiClient } from '#core/client/index.js';
import { err, validation, type AppError, type Result } from '#core/domain/index.js';
import { surfaceRoleSchema, type SurfaceAssignmentsView } from '#core/domain/surface-domain.js';

import { emit } from './output.js';

type SurfaceCliContext = {
  api: Pick<ApiClient, 'getSurfaceAssignments' | 'setSurfaceAssignment' | 'clearSurfaceAssignment'>;
  json: boolean;
};

const ROLES = surfaceRoleSchema.options.join(', ');

const formatSurfaceAssignments = ({ surfaces }: { surfaces: SurfaceAssignmentsView }): string => [
  ...surfaces.assignments.map((entry) => `${entry.role}\t${entry.domain ?? '-'}`),
  ...surfaces.origins.map((entry) => `${entry.surface}\t${entry.origin}`),
].join('\n');

export const registerSurfaceCommands = (tenant: Command, context: () => Result<SurfaceCliContext, AppError>): void => {
  const surfaces = tenant.command('surfaces').description('Domains assigned to the main domain and to each surface, and the origin every surface resolves to');
  const run = <S extends z.ZodTypeAny>(
    schema: S,
    action: (ctx: SurfaceCliContext, input: z.output<S>) => Promise<Result<{ surfaces: SurfaceAssignmentsView }, AppError>>,
  ) => async (...args: unknown[]) => {
    const ctx = context();
    if (!ctx.ok) { emit(ctx, tenant.parent?.opts()['json'] === true, () => ''); return; }
    const input = schema.safeParse(args.slice(0, -1));
    if (!input.success) { emit(err(validation(`Invalid surfaces command arguments; roles are ${ROLES}`, input.error.flatten())), ctx.value.json, () => ''); return; }
    emit(await action(ctx.value, input.data), ctx.value.json, formatSurfaceAssignments);
  };

  surfaces.command('show').description('Show the domain of each role and the resolved origin of each surface (staff)').action(
    run(z.tuple([z.object({})]), (ctx) => ctx.api.getSurfaceAssignments()),
  );
  surfaces.command('set <role> <domain>').description(`Assign a verified custom domain of the workspace to a role: ${ROLES} (owner only)`).action(
    run(z.tuple([surfaceRoleSchema, z.string().trim().min(1).max(253), z.object({})]),
      (ctx, [role, domain]) => ctx.api.setSurfaceAssignment({ role, domain })),
  );
  surfaces.command('clear <role>').description('Remove the domain of a role; its surfaces fall back to the main domain or the platform subdomain (owner only)').action(
    run(z.tuple([surfaceRoleSchema, z.object({})]), (ctx, [role]) => ctx.api.clearSurfaceAssignment({ role })),
  );
};
