import {
  err,
  ok,
  SHIPX_ENVIRONMENTS,
  shipxCourierSendingMethodSchema,
  shipxLockerSendingMethodSchema,
  validation,
  type AppError,
  type Result,
  type ShipxEnvironment,
  type ShipxSender,
  type ShipxSenderSettingsView,
  type ShipxSettingsView,
  type ShipxWorkspaceSettings,
} from '#core/domain/index.js';

import { secretInput } from './secret-input.js';

export const shipxSendingMethodOptions = {
  lockerSendingMethod: shipxLockerSendingMethodSchema.optional(),
  courierSendingMethod: shipxCourierSendingMethodSchema.optional(),
};

type ShipxSendingMethods = Pick<ShipxWorkspaceSettings, 'lockerSendingMethod' | 'courierSendingMethod'>;

export const shipxSendingMethodsPatch = (options: {
  lockerSendingMethod?: ShipxSendingMethods['lockerSendingMethod'] | undefined;
  courierSendingMethod?: ShipxSendingMethods['courierSendingMethod'] | undefined;
}): Partial<ShipxSendingMethods> => ({
  ...(options.lockerSendingMethod === undefined ? {} : { lockerSendingMethod: options.lockerSendingMethod }),
  ...(options.courierSendingMethod === undefined ? {} : { courierSendingMethod: options.courierSendingMethod }),
});

export interface ShipxSlotOptions {
  slot?: ShipxEnvironment | undefined;
  organizationId?: string | undefined;
  tokenEnv?: string | undefined;
  tokenStdin?: boolean | undefined;
  clearCredentials?: boolean | undefined;
}

type ShipxSlotPatch = Partial<Record<ShipxEnvironment, { organizationId?: string; token?: string; clearCredentials?: true }>>;

export const shipxSlotPatch = async (options: ShipxSlotOptions): Promise<Result<ShipxSlotPatch, AppError>> => {
  if (options.tokenEnv !== undefined && options.tokenStdin === true) return err(validation('Provide only one of --token-env and --token-stdin'));
  const tokenGiven = options.tokenEnv !== undefined || options.tokenStdin === true;
  const credentialsGiven = options.organizationId !== undefined || tokenGiven || options.clearCredentials === true;
  if (options.slot === undefined) {
    return credentialsGiven ? err(validation('Name the ShipX connection with --slot sandbox or --slot production')) : ok({});
  }
  if (!credentialsGiven) return err(validation('--slot needs --organization-id, --token-env, --token-stdin or --clear-credentials'));
  if (options.clearCredentials === true && (options.organizationId !== undefined || tokenGiven)) {
    return err(validation('Provide either new credentials or --clear-credentials, not both'));
  }
  const token = tokenGiven ? await secretInput(options.tokenEnv, 'ShipX token') : ok(undefined);
  if (!token.ok) return token;
  return ok({ [options.slot]: {
    ...(options.organizationId === undefined ? {} : { organizationId: options.organizationId }),
    ...(token.value === undefined ? {} : { token: token.value }),
    ...(options.clearCredentials === true ? { clearCredentials: true } : {}),
  } });
};

const UNSAFE_TERMINAL_CHARACTERS = /[\\\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\u{e0000}-\u{e007f}]/gu;

export const shipxSenderValueText = (value: string): string =>
  value.replace(UNSAFE_TERMINAL_CHARACTERS, (character) => character === '\\' ? '\\\\' : `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`);

const NOT_SET = '(not set; InPost uses the organization data)';

export const shipxSenderLine = (sender: ShipxSender | null, whenEmpty = NOT_SET): string => {
  if (sender === null) return `sender: ${whenEmpty}`;
  const text = shipxSenderValueText;
  return `sender: ${text(sender.name)}, ${text(sender.street)} ${text(sender.buildingNumber)}, ${text(sender.postCode)} ${text(sender.city)}`;
};

export const shipxSettingsLines = (view: ShipxSettingsView): string => [
  ...(view.source === 'organization' ? ['source: organization'] : []),
  ...SHIPX_ENVIRONMENTS.map((slot) => {
    const connection = view[slot];
    return `${slot}: ${connection.configured ? 'connected' : 'not connected'}, organization id ${connection.organizationId?.maskedPreview ?? '(not set)'}, token ${connection.token?.maskedPreview ?? '(not set)'}`;
  }),
  `locker sending method: ${view.lockerSendingMethod}`,
  `courier sending method: ${view.courierSendingMethod}`,
  shipxSenderLine(view.sender),
].join('\n');

export const shipxSenderSettingsLines = (view: ShipxSenderSettingsView): string => [
  ...SHIPX_ENVIRONMENTS.map((slot) => `${slot}: ${view.connections[slot].configured ? 'configured' : 'not configured'}`),
  shipxSenderLine(view.sender, '(no sender to show)'),
].join('\n');
