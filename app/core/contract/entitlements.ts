import { z } from 'zod';

import {
  createApplicationKeyInputSchema,
  entitlementCheckInputSchema,
  entitlementCheckOutputSchema,
  applicationKeyPageSizeSchema,
  applicationKeyPublicSchema,
} from '#core/domain/index.js';

export const entitlementContracts = {
  checkEntitlements: { input: entitlementCheckInputSchema, output: entitlementCheckOutputSchema },
} as const;

const applicationKeyCursorSchema = z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/u);

export const apiKeysApplicationListQuerySchema = z.object({
  limit: z.string().regex(/^[1-9][0-9]{0,2}$/u).transform(Number).pipe(applicationKeyPageSizeSchema).optional(),
  cursor: applicationKeyCursorSchema.optional(),
}).strict();

export interface ApiKeysApplicationListQuery {
  limit?: number;
  cursor?: string;
}

export const apiKeysApplicationListOutputSchema = z.object({
  apiKeys: z.array(applicationKeyPublicSchema),
  nextCursor: applicationKeyCursorSchema.nullable(),
});

export const apiKeysApplicationCreateInputSchema = createApplicationKeyInputSchema;

export type ApiKeysApplicationCreateInput = z.input<typeof apiKeysApplicationCreateInputSchema>;

export const apiKeysApplicationCreateOutputSchema = z.object({
  apiKey: applicationKeyPublicSchema,
  secret: z.string(),
});

export const apiKeysApplicationRevokeOutputSchema = z.object({
  apiKey: applicationKeyPublicSchema,
});
