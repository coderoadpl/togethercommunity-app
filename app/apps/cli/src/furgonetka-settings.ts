import { readFile } from 'node:fs/promises';
import type { Command } from 'commander';
import { z } from 'zod';
import { furgonetkaContracts } from '#core/contract/furgonetka.js';
import { err, ok, validation } from '#core/domain/index.js';
import { secretInput } from './secret-input.js';

export const furgonetkaCliSlot = furgonetkaContracts.services.input.passthrough();
export const furgonetkaCliOptions = furgonetkaCliSlot.extend({
  clientId: z.string().optional(), clientSecretEnv: z.string().optional(), clientSecretStdin: z.boolean().optional(),
  defaultsFile: z.string().optional(), mapOrigin: z.string().optional(), mapKeyEnv: z.string().optional(), mapKeyStdin: z.boolean().optional(),
});

export const furgonetkaConfigureOptions = (command: Command) => command
  .requiredOption('--slot <slot>', 'sandbox or production')
  .option('--client-id <id>')
  .option('--client-secret-env <name>', 'environment variable holding the OAuth client secret')
  .option('--client-secret-stdin', 'read the OAuth client secret from stdin')
  .option('--defaults-file <path>', 'read sender, carrier points, parcel and label defaults from a JSON file')
  .option('--map-origin <origin>', 'verified checkout origin for a pasted map key')
  .option('--map-key-env <name>', 'environment variable holding the map key')
  .option('--map-key-stdin', 'read the map key from stdin');

export const furgonetkaCliInput = async (options: z.output<typeof furgonetkaCliOptions>) => {
  const appSecret = options.clientSecretEnv !== undefined || options.clientSecretStdin === true;
  const mapSecret = options.mapKeyEnv !== undefined || options.mapKeyStdin === true;
  if ((options.clientSecretStdin === true && (options.clientSecretEnv !== undefined || options.mapKeyStdin === true))
    || (options.mapKeyStdin === true && options.mapKeyEnv !== undefined)) return err(validation('Select one input source per secret, and use stdin at most once.'));
  if ((options.clientId !== undefined) !== appSecret || (options.mapOrigin !== undefined) !== mapSecret) {
    return err(validation('Provide the client ID with its secret and the map origin with its key.'));
  }
  let defaults: unknown;
  if (options.defaultsFile !== undefined) {
    try {
      defaults = JSON.parse(await readFile(options.defaultsFile, 'utf8'));
    } catch {
      return err(validation('Could not read the Furgonetka defaults JSON file.'));
    }
  }
  const clientSecret = appSecret ? await secretInput(options.clientSecretEnv, 'Furgonetka client secret') : ok(undefined);
  if (!clientSecret.ok) return clientSecret;
  const mapKey = mapSecret ? await secretInput(options.mapKeyEnv, 'Furgonetka map key') : ok(undefined);
  if (!mapKey.ok) return mapKey;
  const parsed = furgonetkaContracts.configure.input.safeParse({ slot: options.slot, defaults,
    ...(appSecret ? { app: { clientId: options.clientId, clientSecret: clientSecret.value } } : {}),
    ...(mapSecret ? { map: { origin: options.mapOrigin, apiKey: mapKey.value } } : {}),
  });
  return parsed.success ? ok(parsed.data) : err(validation('Invalid Furgonetka configuration'));
};

export const furgonetkaSettingsText = (settings: z.output<typeof furgonetkaContracts.settings.output>) => [
  `OAuth redirect URI (both apps): ${settings.redirectUri}`,
  'Use Studio on that origin to connect a workspace account.',
  ...Object.entries(settings.slots).map(([slot, view]) => `${slot}: ${furgonetkaSlotText(view)}`),
].join('\n');
export const furgonetkaSlotText = (view: z.output<typeof furgonetkaContracts.configure.output>) =>
  `${view.status}; client ID ${view.clientId ?? '(unset)'}; client secret ${view.clientSecret ?? '(unset)'}; map ${view.map?.status ?? '(unset)'}`;
export const furgonetkaServicesText = (services: z.output<typeof furgonetkaContracts.services.output>) =>
  services.map((service) => `${String(service.serviceId)}  ${service.carrierCode}  ${service.carrierLabel}  (${service.owner})`).join('\n');
