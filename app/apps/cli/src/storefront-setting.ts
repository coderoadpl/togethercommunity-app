import { z } from 'zod';

import { err, ok, storefrontModeSchema, validation, type AppError, type Result, type StorefrontSetting, type TenantSettings, type UpdateTenantSettingsInput } from '#core/domain/index.js';

export const storefrontOptionsSchema = z.object({
  storefrontMode: storefrontModeSchema.optional(),
  storefrontExternalOrigin: z.string().optional(),
});
type StorefrontOptions = z.output<typeof storefrontOptionsSchema>;
type StorefrontInput = NonNullable<UpdateTenantSettingsInput['storefront']>;

export const hasStorefrontOptions = (options: StorefrontOptions): boolean =>
  options.storefrontMode !== undefined || options.storefrontExternalOrigin !== undefined;

export const storefrontSettingInput = async (
  options: StorefrontOptions,
  currentSettings: () => Promise<Result<{ settings: Pick<TenantSettings, 'storefront'> }, AppError>>,
): Promise<Result<StorefrontInput | undefined, AppError>> => {
  const origin = options.storefrontExternalOrigin?.trim();
  if (options.storefrontMode === undefined && origin === undefined) return ok(undefined);
  if (options.storefrontMode === 'builtin') {
    return origin === undefined || origin === ''
      ? ok({ mode: 'builtin', externalOrigin: null })
      : err(validation('An external storefront address needs --storefront-mode external'));
  }
  if (origin !== undefined && origin !== '') return ok({ mode: 'external', externalOrigin: origin });
  if (origin === '' && options.storefrontMode === 'external') return ok({ mode: 'external', externalOrigin: null });
  const current = await currentSettings();
  if (!current.ok) return current;
  const stored = current.value.settings.storefront;
  if (stored?.mode !== 'external') return ok(origin === '' ? { mode: 'builtin', externalOrigin: null } : { mode: 'external', externalOrigin: null });
  return ok({ mode: 'external', externalOrigin: origin === '' ? null : stored.externalOrigin });
};

export const storefrontSettingLine = (setting: StorefrontSetting | undefined): string =>
  setting?.mode === 'external'
    ? `storefront: external (${setting.externalOrigin ?? 'no address'})`
    : 'storefront: built-in';
