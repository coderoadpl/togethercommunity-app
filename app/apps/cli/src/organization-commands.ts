import type { Command } from 'commander';
import { z } from 'zod';

import type { ApiClient } from '#core/client/index.js';
import {
  err,
  notFound,
  ok,
  organizationRoleSchema,
  organizationSecretKeySchema,
  organizationStorageConfigurationInputSchema,
  organizationStorageConfigureInputSchema,
  organizationWorkspaceEmailSourceInputSchema,
  organizationWorkspaceFurgonetkaSourceInputSchema,
  organizationWorkspaceInvoicingSourceInputSchema,
  organizationWorkspacePaymentSourceInputSchema,
  organizationWorkspaceShippingSourceInputSchema,
  organizationWorkspaceStorageSourceInputSchema,
  organizationStripeErrorDetailsSchema,
  storageProviderKindSchema,
  stripeModeSchema,
  setOrganizationSecretInputSchema,
  STORAGE_CONFIG_GROUP,
  updateOrganizationInputSchema,
  validation,
  type AppError,
  type Result,
  type WorkspaceConfigSource,
} from '#core/domain/index.js';

import { emailSourceChangeText, withEmailSourceReason } from './email-source-output.js';
import {
  furgonetkaCliSlot,
  furgonetkaServicesText,
  organizationFurgonetkaCliInput,
  organizationFurgonetkaCliOptions,
  organizationFurgonetkaConfigureOptions,
  organizationFurgonetkaSettingsText,
  organizationFurgonetkaSlotText,
} from './furgonetka-settings.js';
import { invoicingSourceChangeText, withInvoicingSourceReason } from './invoicing-source-output.js';
import { emit, terminalSafeText } from './output.js';
import { withPaymentSourceReason } from './payment-source-output.js';
import { configSourceChangeText, withFurgonetkaSourceReason, withShippingSourceReason } from './shipping-source-output.js';
import {
  organizationStorageText,
  storageSourceChangeText,
  withOrganizationStorageReason,
  withStorageSourceReason,
} from './storage-source-output.js';

type OrganizationCliContext = {
  api: Pick<
    ApiClient,
    | 'listOrganizations'
    | 'getOrganization'
    | 'updateOrganization'
    | 'configureOrganizationStripe'
    | 'getOrganizationStripeStatus'
    | 'removeOrganizationStripeMode'
    | 'organizationFurgonetkaSettings'
    | 'organizationFurgonetkaConfigure'
    | 'organizationFurgonetkaServices'
    | 'listOrganizationSecrets'
    | 'setOrganizationSecret'
    | 'deleteOrganizationSecret'
    | 'getWorkspaceConfigSources'
    | 'switchOrganizationWorkspacePaymentSource'
    | 'switchOrganizationWorkspaceEmailSource'
    | 'switchOrganizationWorkspaceInvoicingSource'
    | 'switchOrganizationWorkspaceShippingSource'
    | 'switchOrganizationWorkspaceFurgonetkaSource'
    | 'switchOrganizationWorkspaceStorageSource'
    | 'getOrganizationStorage'
    | 'probeOrganizationStorage'
    | 'configureOrganizationStorage'
    | 'listOrganizationMembers'
    | 'addOrganizationMember'
    | 'setOrganizationMemberRole'
    | 'removeOrganizationMember'
    | 'listOrganizationAuditEvents'
    | 'listOrganizationWorkspaces'
    | 'linkOrganizationWorkspace'
    | 'unlinkOrganizationWorkspace'
    | 'listTenants'
  >;
  json: boolean;
};

type MemberChange = { member: { email: string; role: string; userId: string }; changed: boolean };

const selectorSchema = z.string().trim().min(1);
const orgOptionSchema = z.object({ org: selectorSchema.optional() });
const configSourceLine = (entry: WorkspaceConfigSource): string =>
  [entry.group, entry.source, ...(entry.subfolder === undefined ? [] : [`subfolder ${terminalSafeText(entry.subfolder)}`])].join('\t');
const memberEmailSchema = z.string().trim().toLowerCase().email();
const memberRoleOptionsSchema = orgOptionSchema.extend({ role: organizationRoleSchema });
const auditOptionsSchema = orgOptionSchema.extend({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export interface SecretValueSource {
  env: Record<string, string | undefined>;
  stdin: AsyncIterable<string | Uint8Array> & { isTTY?: boolean };
}

const environmentNameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Name an environment variable');

export const readSecretValue = async (valueEnv: string | undefined, source: SecretValueSource): Promise<Result<string, AppError>> => {
  if (valueEnv !== undefined) {
    const value = source.env[valueEnv]?.trim() ?? '';
    return value === '' ? err(validation(`Environment variable ${valueEnv} is empty or not set`)) : ok(value);
  }
  if (source.stdin.isTTY === true) {
    return err(validation('Pipe the secret value on stdin or name an environment variable with --value-env'));
  }
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of source.stdin) text += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
  const value = (text + decoder.decode()).trim();
  return value === '' ? err(validation('The secret value on stdin is empty')) : ok(value);
};

const clearableTextSchema = z.string().trim().transform((value) => value === '' ? null : value);
const updateOptionsSchema = orgOptionSchema.extend({
  name: z.string().optional(),
  legalName: clearableTextSchema.optional(),
  legalAddress: clearableTextSchema.optional(),
  invoicingProvider: z.enum(['ifirma', 'ksef', 'none']).transform((value) => value === 'none' ? null : value).optional(),
  ksefSubmissionMode: z.string().optional(),
  shipxEnvironment: z.string().optional(),
  shipxSender: z.string().optional(),
});
const secretSetOptionsSchema = orgOptionSchema.extend({ valueEnv: environmentNameSchema.optional() });
const storageConnectionOptionsSchema = secretSetOptionsSchema.extend({
  provider: storageProviderKindSchema,
  endpoint: z.string().url(),
  region: z.string().min(1),
  bucket: z.string().min(1),
  accessKeyId: z.string().min(1),
  rootPrefix: z.string().optional(),
});
const storageConfigureOptionsSchema = storageConnectionOptionsSchema.extend({ objectsCopied: z.boolean().optional() });
const storageSourceOptionsSchema = orgOptionSchema.extend({
  source: organizationWorkspaceShippingSourceInputSchema.shape.source,
  subfolder: z.string().optional(),
  objectsCopied: z.boolean().optional(),
});

const parseSender = (raw: string | undefined): Result<unknown, AppError> => {
  if (raw === undefined) return ok(undefined);
  if (raw.trim() === 'none') return ok(null);
  try {
    const sender: unknown = JSON.parse(raw);
    return ok(sender);
  } catch {
    return err(validation('--shipx-sender takes a JSON object or none'));
  }
};

export const resolveOrganizationId = async (
  api: Pick<ApiClient, 'listOrganizations'>,
  selector: string | undefined,
  env: Record<string, string | undefined> = process.env,
): Promise<Result<string, AppError>> => {
  const chosen = selectorSchema.safeParse(selector ?? env['TOGETHER_CLI_ORG']);
  if (!chosen.success) return err(validation('Select an organization with --org or TOGETHER_CLI_ORG'));
  const listed = await api.listOrganizations();
  if (!listed.ok) return listed;
  const match = listed.value.organizations.find((organization) =>
    organization.id === chosen.data || organization.slug === chosen.data.toLowerCase());
  return match === undefined ? err(notFound('Organization not found')) : ok(match.id);
};

export const resolveWorkspaceId = async (
  api: Pick<ApiClient, 'listTenants'>,
  selector: unknown,
): Promise<Result<string, AppError>> => {
  const chosen = selectorSchema.safeParse(selector);
  if (!chosen.success) return err(validation('Name the workspace by its slug'));
  const listed = await api.listTenants();
  if (!listed.ok) return listed;
  const match = listed.value.tenants.find(({ tenant }) => tenant.id === chosen.data || tenant.slug === chosen.data.toLowerCase());
  return match === undefined ? err(notFound('Workspace not found among your staff workspaces')) : ok(match.tenant.id);
};

export const registerOrganizationCommands = (
  program: Command,
  context: () => Result<OrganizationCliContext, AppError>,
  secretSource: SecretValueSource = { env: process.env, stdin: process.stdin },
): void => {
  const org = program.command('org').description('Organizations above workspaces (members only)');
  const run = <S extends z.ZodTypeAny, T>(
    schema: S,
    action: (ctx: OrganizationCliContext, options: z.output<S>) => Promise<Result<T, AppError>>,
    human: (value: T) => string = (value) => JSON.stringify(value, null, 2),
  ) => async (raw: unknown) => {
    const ctx = context();
    if (!ctx.ok) { emit(ctx, program.opts()['json'] === true, () => ''); return; }
    const options = schema.safeParse(raw);
    if (!options.success) {
      emit(err(validation('Invalid organization command options', options.error.flatten())), ctx.value.json, () => '');
      return;
    }
    emit(await action(ctx.value, options.data), ctx.value.json, human);
  };
  const scoped = <O extends { org?: string | undefined }, T>(
    call: (ctx: OrganizationCliContext, organizationId: string, options: O) => Promise<Result<T, AppError>>,
  ) => async (ctx: OrganizationCliContext, options: O): Promise<Result<T, AppError>> => {
    const organizationId = await resolveOrganizationId(ctx.api, options.org);
    return organizationId.ok ? call(ctx, organizationId.value, options) : organizationId;
  };
  const orgOption = ['--org <id-or-slug>', 'Organization id or slug (default: TOGETHER_CLI_ORG)'] as const;

  org.command('list').description('List the organizations you belong to').action(run(
    z.object({}),
    (ctx) => ctx.api.listOrganizations(),
    (value) => value.organizations.map((entry) => `${entry.slug}\t${entry.role}\t${entry.status}\t${entry.name}\t${entry.id}`).join('\n'),
  ));
  org.command('show').description('Show one organization').option(...orgOption).action(run(
    orgOptionSchema,
    scoped((ctx, organizationId) => ctx.api.getOrganization({ organizationId })),
  ));
  org.command('update').description('Update organization name, legal identity, invoicing and ShipX settings (organization owners only)')
    .option(...orgOption)
    .option('--name <name>', 'Organization name')
    .option('--legal-name <text>', 'Legal name used as seller and footer name (empty clears)')
    .option('--legal-address <text>', 'Legal address used as seller and footer address (empty clears)')
    .option('--invoicing-provider <provider>', 'ifirma, ksef or none')
    .option('--ksef-submission-mode <mode>', 'automatic or manual')
    .option('--shipx-environment <environment>', 'sandbox or production')
    .option('--shipx-sender <json>', 'ShipX sender as a JSON object, or none')
    .action(run(updateOptionsSchema, scoped(async (ctx, organizationId, options: z.output<typeof updateOptionsSchema>) => {
      const sender = parseSender(options.shipxSender);
      if (!sender.ok) return sender;
      const update = updateOrganizationInputSchema.safeParse({
        ...(options.name === undefined ? {} : { name: options.name }),
        ...(options.legalName === undefined ? {} : { legalName: options.legalName }),
        ...(options.legalAddress === undefined ? {} : { legalAddress: options.legalAddress }),
        ...(options.invoicingProvider === undefined ? {} : { invoicingProvider: options.invoicingProvider }),
        ...(options.ksefSubmissionMode === undefined ? {} : { ksefSubmissionMode: options.ksefSubmissionMode }),
        ...(options.shipxEnvironment === undefined ? {} : { shipxEnvironment: options.shipxEnvironment }),
        ...(sender.value === undefined ? {} : { shipxSender: sender.value }),
      });
      if (!update.success) return err(validation('Invalid organization settings', update.error.flatten()));
      return ctx.api.updateOrganization({ organizationId, update: update.data });
    })));
  const scopedStripe = <O extends { org?: string | undefined }, T>(
    call: (ctx: OrganizationCliContext, organizationId: string, options: O) => Promise<Result<T, AppError>>,
  ) => scoped(async (ctx, organizationId, options: O) => {
    const result = await call(ctx, organizationId, options);
    if (ctx.json || result.ok) return result;
    const parsed = organizationStripeErrorDetailsSchema.safeParse(result.error.details);
    return parsed.success ? err({ ...result.error, message: `${result.error.message} (${parsed.data.reason})` }) : result;
  });
  const stripe = org.command('stripe').description('Organization Stripe configuration (session only)');
  const stripeModeOptions = orgOptionSchema.extend({ mode: stripeModeSchema });
  const stripeConfigureOptions = stripeModeOptions.extend({ valueEnv: environmentNameSchema.optional() });
  stripe.command('configure').description('Configure an organization payment mode with a key from --value-env or stdin (owners only)')
    .option(...orgOption).requiredOption('--mode <mode>', 'live or test')
    .option('--value-env <name>', 'Environment variable holding the restricted key (default: read stdin)')
    .action(run(stripeConfigureOptions, scopedStripe(async (ctx, organizationId, options: z.output<typeof stripeConfigureOptions>) => {
      const key = await readSecretValue(options.valueEnv, secretSource);
      return key.ok ? ctx.api.configureOrganizationStripe({ organizationId, mode: options.mode, restrictedKey: key.value }) : key;
    })));
  stripe.command('status').description('Read masked payment configuration for both modes')
    .option(...orgOption).action(run(orgOptionSchema,
      scopedStripe((ctx, organizationId) => ctx.api.getOrganizationStripeStatus({ organizationId }))));
  stripe.command('remove').description('Remove a payment mode that no workspace inherits (owners only)')
    .option(...orgOption).requiredOption('--mode <mode>', 'live or test')
    .action(run(stripeModeOptions, scopedStripe((ctx, organizationId, options: z.output<typeof stripeModeOptions>) =>
      ctx.api.removeOrganizationStripeMode({ organizationId, mode: options.mode }))));
  const furgonetka = org.command('furgonetka').description('Organization Furgonetka configuration');
  furgonetka.command('settings').description('Show the masked organization Furgonetka settings for both connections')
    .option(...orgOption)
    .action(run(orgOptionSchema, scoped((ctx, organizationId) => ctx.api.organizationFurgonetkaSettings({ organizationId })), organizationFurgonetkaSettingsText));
  organizationFurgonetkaConfigureOptions(
    furgonetka.command('configure').description('Configure organization Furgonetka OAuth app credentials or sender defaults (owners only)').option(...orgOption),
  ).action(run(organizationFurgonetkaCliOptions, scoped(async (ctx, organizationId, options: z.output<typeof organizationFurgonetkaCliOptions>) => {
    const input = await organizationFurgonetkaCliInput(options);
    return input.ok ? ctx.api.organizationFurgonetkaConfigure({ organizationId, ...input.value }) : input;
  }), organizationFurgonetkaSlotText));
  const furgonetkaSlotOptions = orgOptionSchema.merge(furgonetkaCliSlot);
  furgonetka.command('services').description('List services available to the organization Furgonetka connection')
    .option(...orgOption).requiredOption('--slot <slot>', 'sandbox or production')
    .action(run(furgonetkaSlotOptions, scoped((ctx, organizationId, options: z.output<typeof furgonetkaSlotOptions>) =>
      ctx.api.organizationFurgonetkaServices({ organizationId, slot: options.slot })), furgonetkaServicesText));
  const storage = org.command('storage').description('Organization S3-compatible storage shared by the workspaces that take it');
  storage.command('show').description('Show the organization storage location without credentials')
    .option(...orgOption)
    .action(run(orgOptionSchema, scoped((ctx, organizationId) => ctx.api.getOrganizationStorage({ organizationId })), organizationStorageText));
  const storageConnection = async (options: z.output<typeof storageConnectionOptionsSchema>) => {
    const secretAccessKey = await readSecretValue(options.valueEnv, secretSource);
    if (!secretAccessKey.ok) return secretAccessKey;
    const { provider, endpoint, region, bucket, accessKeyId, rootPrefix } = options;
    return ok({ provider, endpoint, region, bucket, accessKeyId, secretAccessKey: secretAccessKey.value, rootPrefix: rootPrefix ?? null });
  };
  const storageConnectionCommand = (command: Command) => command
    .option(...orgOption)
    .requiredOption('--provider <provider>', 'aws_s3, cloudflare_r2, backblaze_b2 or minio')
    .requiredOption('--endpoint <url>')
    .requiredOption('--region <region>')
    .requiredOption('--bucket <bucket>')
    .requiredOption('--access-key-id <id>')
    .option('--root-prefix <folder>', 'Folder of the bucket that holds every workspace of the organization (default: the bucket root)')
    .option('--value-env <name>', 'Environment variable holding the secret access key (default: read stdin)');
  storageConnectionCommand(storage.command('probe').description('Run a write, read and delete probe under the root prefix without saving the configuration (owners only)'))
    .action(run(storageConnectionOptionsSchema, scoped(async (ctx, organizationId, options: z.output<typeof storageConnectionOptionsSchema>) => {
      const connection = await storageConnection(options);
      if (!connection.ok) return connection;
      const input = organizationStorageConfigurationInputSchema.safeParse(connection.value);
      if (!input.success) return err(validation('Invalid organization storage configuration', input.error.flatten()));
      return ctx.api.probeOrganizationStorage({ organizationId, ...connection.value });
    }), (value) => value.diagnostic.message));
  storageConnectionCommand(storage.command('configure').description('Re-run the live probe and save the encrypted organization storage with a secret access key from --value-env or stdin (owners only)'))
    .option('--objects-copied', 'Confirm that the objects of every inheriting workspace were copied to the new location')
    .action(run(storageConfigureOptionsSchema, scoped(async (ctx, organizationId, options: z.output<typeof storageConfigureOptionsSchema>) => {
      const connection = await storageConnection(options);
      if (!connection.ok) return connection;
      const configuration = { ...connection.value, ...(options.objectsCopied === undefined ? {} : { objectsCopied: options.objectsCopied }) };
      const input = organizationStorageConfigureInputSchema.safeParse(configuration);
      if (!input.success) return err(validation('Invalid organization storage configuration', input.error.flatten()));
      return withOrganizationStorageReason(await ctx.api.configureOrganizationStorage({ organizationId, ...configuration }), ctx.json);
    }), (value) => `${value.diagnostic.message}\n${organizationStorageText(value.status)}`));
  const secret = org.command('secret').description('Organization secrets (values are never printed)');
  secret.command('list').description('List organization secrets with masked previews').option(...orgOption).action(run(
    orgOptionSchema,
    scoped((ctx, organizationId) => ctx.api.listOrganizationSecrets({ organizationId })),
    (value) => value.secrets.map((entry) => `${entry.key}\t${entry.maskedPreview}\t${entry.updatedAt}`).join('\n'),
  ));
  secret.command('set <key>')
    .description('Store an organization secret read from --value-env or stdin, never from arguments (organization owners only)')
    .option(...orgOption)
    .option('--value-env <name>', 'Environment variable holding the secret value (default: read stdin)')
    .action((key: unknown, raw: unknown) => run(secretSetOptionsSchema, scoped(async (ctx, organizationId, options: z.output<typeof secretSetOptionsSchema>) => {
      const parsedKey = setOrganizationSecretInputSchema.innerType().shape.key.safeParse(key);
      if (!parsedKey.success) return err(validation('Invalid organization secret key', parsedKey.error.flatten()));
      const value = await readSecretValue(options.valueEnv, secretSource);
      if (!value.ok) return value;
      return ctx.api.setOrganizationSecret({ organizationId, key: parsedKey.data, value: value.value });
    }), (value) => `${value.secret.key}\t${value.secret.maskedPreview}\t${value.secret.updatedAt}`)(raw));
  secret.command('delete <key>')
    .description('Delete an organization secret no workspace inherits (organization owners only)')
    .option(...orgOption)
    .action((key: unknown, raw: unknown) => run(orgOptionSchema, scoped(async (ctx, organizationId) => {
      const parsedKey = organizationSecretKeySchema.safeParse(key);
      if (!parsedKey.success) return err(validation('Invalid organization secret key', parsedKey.error.flatten()));
      return ctx.api.deleteOrganizationSecret({ organizationId, key: parsedKey.data });
    }))(raw));
  const member = org.command('member').description('Organization members');
  member.command('list').description('List organization members').option(...orgOption).action(run(
    orgOptionSchema,
    scoped((ctx, organizationId) => ctx.api.listOrganizationMembers({ organizationId })),
    (value) => value.members.map((entry) => `${entry.email}\t${entry.role}\t${entry.userId}`).join('\n'),
  ));
  const memberLine = (value: MemberChange) =>
    `${value.member.email}\t${value.member.role}\t${value.member.userId}\t${value.changed ? 'changed' : 'unchanged'}`;
  const memberChange = <S extends typeof orgOptionSchema | typeof memberRoleOptionsSchema>(
    schema: S,
    call: (ctx: OrganizationCliContext, input: { organizationId: string; email: string }, options: z.output<S>) => Promise<Result<MemberChange, AppError>>,
  ) => (email: unknown, raw: unknown) => run(schema, scoped(async (ctx, organizationId, options: z.output<S>) => {
    const address = memberEmailSchema.safeParse(email);
    if (!address.success) return err(validation('Name the member by e-mail address'));
    return call(ctx, { organizationId, email: address.data }, options);
  }), memberLine)(raw);
  const roleOption = ['--role <role>', 'Organization role: owner or admin'] as const;
  member.command('add <email>')
    .description('Add an existing account with a verified e-mail address (organization owners only)')
    .option(...orgOption).option(...roleOption)
    .action(memberChange(memberRoleOptionsSchema, (ctx, input, options) => ctx.api.addOrganizationMember({ ...input, role: options.role })));
  member.command('role <email>')
    .description('Change the role of an organization member (organization owners only)')
    .option(...orgOption).option(...roleOption)
    .action(memberChange(memberRoleOptionsSchema, (ctx, input, options) => ctx.api.setOrganizationMemberRole({ ...input, role: options.role })));
  member.command('remove <email>')
    .description('Remove an organization member (organization owners only)')
    .option(...orgOption)
    .action(memberChange(orgOptionSchema, (ctx, input) => ctx.api.removeOrganizationMember(input)));
  org.command('audit').description('List recent organization audit events').option(...orgOption)
    .option('--limit <n>', 'Number of events (1-100, default 25)').action(run(
      auditOptionsSchema,
      scoped((ctx, organizationId, options) => ctx.api.listOrganizationAuditEvents({
        organizationId, ...(options.limit === undefined ? {} : { limit: options.limit }),
      })),
    ));
  const workspace = org.command('workspace').description('Workspaces linked to an organization');
  workspace.command('list').description('List the workspaces linked to the organization').option(...orgOption).action(run(
    orgOptionSchema,
    scoped((ctx, organizationId) => ctx.api.listOrganizationWorkspaces({ organizationId })),
    (value) => value.workspaces.map((entry) => `${entry.slug}\t${entry.status}\t${entry.name}\t${entry.id}`).join('\n'),
  ));
  const change = <T>(call: (ctx: OrganizationCliContext, input: { organizationId: string; tenantId: string }) => Promise<Result<T, AppError>>) =>
    (slug: unknown, raw: unknown) => run(orgOptionSchema, scoped(async (ctx, organizationId) => {
      const tenantId = await resolveWorkspaceId(ctx.api, slug);
      return tenantId.ok ? call(ctx, { organizationId, tenantId: tenantId.value }) : tenantId;
    }))(raw);
  workspace.command('link <slug>')
    .description('Link a workspace you own directly to the organization (organization owners only)')
    .option(...orgOption).action(change((ctx, input) => ctx.api.linkOrganizationWorkspace(input)));
  workspace.command('unlink <slug>')
    .description('Unlink a linked workspace from the organization (organization owners only)')
    .option(...orgOption).action(change((ctx, input) => ctx.api.unlinkOrganizationWorkspace(input)));
  const linkedWorkspaceId = async (ctx: OrganizationCliContext, organizationId: string, slug: unknown): Promise<Result<string, AppError>> => {
    const chosen = selectorSchema.safeParse(slug);
    if (!chosen.success) return err(validation('Name the workspace by its slug'));
    const listed = await ctx.api.listOrganizationWorkspaces({ organizationId });
    if (!listed.ok) return listed;
    const match = listed.value.workspaces.find((entry) => entry.id === chosen.data || entry.slug === chosen.data.toLowerCase());
    return match === undefined ? err(notFound('Workspace not found in this organization')) : ok(match.id);
  };
  workspace.command('sources <slug>')
    .description('Show whether each configuration group of a linked workspace comes from the workspace or the organization')
    .option(...orgOption)
    .action((slug: unknown, raw: unknown) => run(orgOptionSchema, scoped(async (ctx, organizationId) => {
      const tenantId = await linkedWorkspaceId(ctx, organizationId, slug);
      return tenantId.ok ? ctx.api.getWorkspaceConfigSources({ organizationId, tenantId: tenantId.value }) : tenantId;
    }), (value) => value.sources.map(configSourceLine).join('\n'))(raw));
  const sourceSetOptions = orgOptionSchema.extend({
    group: z.union([
      organizationWorkspacePaymentSourceInputSchema.shape.group,
      organizationWorkspaceShippingSourceInputSchema.shape.group,
      organizationWorkspaceFurgonetkaSourceInputSchema.shape.group,
    ]),
    source: organizationWorkspaceShippingSourceInputSchema.shape.source,
  });
  const source = workspace.command('source').description('Payment, invoicing, shipping or storage source of a linked workspace');
  source
    .command('set <slug>')
    .description('Take a payment mode, InPost ShipX or Furgonetka from the organization or back from the workspace (organization owners only)')
    .option(...orgOption)
    .requiredOption('--group <group>', 'payments_live, payments_test, shipping_carrier or shipping_furgonetka')
    .requiredOption('--source <source>', 'organization or workspace')
    .action((slug: unknown, raw: unknown) => run(sourceSetOptions, scoped(async (ctx, organizationId, options: z.output<typeof sourceSetOptions>) => {
      const tenantId = await linkedWorkspaceId(ctx, organizationId, slug);
      if (!tenantId.ok) return tenantId;
      const { group, source } = options;
      if (group === 'shipping_furgonetka') {
        return withFurgonetkaSourceReason(await ctx.api.switchOrganizationWorkspaceFurgonetkaSource({ organizationId, tenantId: tenantId.value, group, source }), ctx.json);
      }
      if (group === 'shipping_carrier') {
        return withShippingSourceReason(await ctx.api.switchOrganizationWorkspaceShippingSource({ organizationId, tenantId: tenantId.value, group, source }), ctx.json);
      }
      return withPaymentSourceReason(await ctx.api.switchOrganizationWorkspacePaymentSource({
        organizationId, tenantId: tenantId.value, group, source,
      }), ctx.json);
    }), configSourceChangeText(raw))(raw));
  const invoicingSourceOptions = orgOptionSchema.extend(organizationWorkspaceInvoicingSourceInputSchema.shape);
  source
    .command('invoicing <slug>')
    .description('Take invoicing (provider, legal details, KSeF and iFirma credentials, invoice numbering) from the organization or back from the workspace (organization owners only)')
    .option(...orgOption)
    .requiredOption('--source <source>', 'organization or workspace')
    .option('--series <series>', 'invoice series reserved for the workspace at its first switch to the organization (1 to 12 letters or digits; defaults to the workspace slug)')
    .action((slug: unknown, raw: unknown) => run(invoicingSourceOptions, scoped(async (ctx, organizationId, options: z.output<typeof invoicingSourceOptions>) => {
      const tenantId = await linkedWorkspaceId(ctx, organizationId, slug);
      if (!tenantId.ok) return tenantId;
      return withInvoicingSourceReason(await ctx.api.switchOrganizationWorkspaceInvoicingSource({
        organizationId, tenantId: tenantId.value, source: options.source, ...(options.series === undefined ? {} : { series: options.series }),
      }), ctx.json);
    }), invoicingSourceChangeText)(raw));
  source
    .command('storage <slug>')
    .description('Take object storage from the organization, optionally under a subfolder, or back from the workspace (organization owners only)')
    .option(...orgOption)
    .requiredOption('--source <source>', 'organization or workspace')
    .option('--subfolder <folder>', 'Folder of the organization storage that holds this workspace (organization source only)')
    .option('--objects-copied', 'Confirm that the stored objects of the workspace were copied to the storage it switches to')
    .action((slug: unknown, raw: unknown) => run(storageSourceOptionsSchema, scoped(async (ctx, organizationId, options: z.output<typeof storageSourceOptionsSchema>) => {
      const tenantId = await linkedWorkspaceId(ctx, organizationId, slug);
      if (!tenantId.ok) return tenantId;
      const change = {
        group: STORAGE_CONFIG_GROUP,
        source: options.source,
        ...(options.subfolder === undefined ? {} : { subfolder: options.subfolder }),
        ...(options.objectsCopied === undefined ? {} : { objectsCopied: options.objectsCopied }),
      };
      const input = organizationWorkspaceStorageSourceInputSchema.safeParse(change);
      if (!input.success) return err(validation('Invalid storage source change', input.error.flatten()));
      return withStorageSourceReason(await ctx.api.switchOrganizationWorkspaceStorageSource({ organizationId, tenantId: tenantId.value, ...change }), ctx.json);
    }), storageSourceChangeText)(raw));
  const emailSourceSetOptions = orgOptionSchema.extend(organizationWorkspaceEmailSourceInputSchema.shape);
  workspace.command('email-source').description('E-mail transport source of a linked workspace')
    .command('set <slug>')
    .description('Take the e-mail transport from the organization or back from the workspace (organization owners only)')
    .option(...orgOption)
    .requiredOption('--source <source>', 'organization or workspace')
    .action((slug: unknown, raw: unknown) => run(emailSourceSetOptions, scoped(async (ctx, organizationId, options: z.output<typeof emailSourceSetOptions>) => {
      const tenantId = await linkedWorkspaceId(ctx, organizationId, slug);
      if (!tenantId.ok) return tenantId;
      return withEmailSourceReason(await ctx.api.switchOrganizationWorkspaceEmailSource({
        organizationId, tenantId: tenantId.value, source: options.source,
      }), ctx.json);
    }), emailSourceChangeText)(raw));
};
