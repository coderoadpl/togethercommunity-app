import { z } from 'zod';

export const production779b7198Secret = z.object({
  id: z.string().min(1), organizationId: z.string().min(1),
  key: z.enum([
    'stripe.restrictedKey', 'stripe.testRestrictedKey', 'ifirma.invoiceApiKey', 'ifirma.username',
    'ksef.token', 'ksef.contextNip', 'ksef.test.token', 'ksef.test.contextNip', 'ses.accessKeyId',
    'ses.secretAccessKey', 'ses.region', 'smtp.host', 'smtp.port', 'smtp.user', 'smtp.password',
    'smtp.secure', 'resend.apiKey', 'shipx.organizationId', 'shipx.token', 'telemetry.mongodb',
  ]),
  ciphertext: z.string(), iv: z.string(), authTag: z.string(), maskedPreview: z.string(), updatedAt: z.string().datetime(),
});
export const production779b7198Audit = z.object({
  id: z.string().min(1), organizationId: z.string().min(1),
  kind: z.enum([
    'organization.created', 'organization.updated', 'member.added', 'member.role_changed', 'member.removed',
    'workspace.created', 'workspace.linked', 'workspace.unlinked', 'config_source.changed', 'secret.set', 'secret.deleted',
    'stripe.credential_configured', 'invoicing.series_cutover', 'api_key.created', 'api_key.revoked',
  ]),
  actorUserId: z.string().min(1), actorEmail: z.string().min(1), actorKeyId: z.string().min(1).nullable(),
  subjectTenantId: z.string().min(1).nullable(), subjectUserId: z.string().min(1).nullable(),
  data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.string())])),
  at: z.string().datetime(),
});
