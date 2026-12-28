import {
  GetAccountSendingEnabledCommand,
  SendEmailCommand,
  SESClient,
  type SendEmailCommandOutput,
} from '@aws-sdk/client-ses';

import {
  err,
  emailSendError,
  type EmailSendError,
  integrationAuth,
  integrationUnavailable,
  internal,
  marketingReplyToSchema,
  validation,
  ok,
  type AppError,
  type Result,
} from '#core/domain/index.js';
import type { EmailPort } from '#core/server/index.js';
import { sesSendFailure } from './send-failure.js';

export interface SesEmailSettings {
  from: string;
  replyTo?: string;
  region?: string;
  credentials?: { accessKeyId: string; secretAccessKey: string };
  configurationSet?: string | null;
  configurationRecovery?: { tenantId: string; repair: (tenantId: string) => Promise<void> };
}

export interface SesSender {
  send(command: SendEmailCommand, options?: { disableRetries: boolean }): Promise<SendEmailCommandOutput>;
  healthcheck(): Promise<void>;
}

const sesAuthFailure = (cause: unknown): boolean => {
  if (typeof cause !== 'object' || cause === null) return false;
  const name = 'name' in cause && typeof cause.name === 'string'
    ? cause.name
    : 'code' in cause && typeof cause.code === 'string'
      ? cause.code
      : '';
  const metadata = '$metadata' in cause ? cause.$metadata : null;
  const httpStatusCode = typeof metadata === 'object' && metadata !== null && 'httpStatusCode' in metadata
    ? metadata.httpStatusCode
    : null;
  return httpStatusCode === 403 || [
    'AuthFailure',
    'ExpiredTokenException',
    'InvalidClientTokenId',
    'InvalidSignatureException',
    'SignatureDoesNotMatch',
    'UnrecognizedClientException',
  ].includes(name);
};

const sesConnectionFailure = (cause: unknown): AppError =>
  sesAuthFailure(cause)
    ? integrationAuth('SES rejected the credentials.')
    : integrationUnavailable('Could not connect to SES.');

const defaultSender = (settings: SesEmailSettings): SesSender => {
  const config = {
    ...(settings.region === undefined ? {} : { region: settings.region }),
    ...(settings.credentials === undefined ? {} : { credentials: settings.credentials }),
  };
  const client = new SESClient(config);
  const workerClient = new SESClient({ ...config, maxAttempts: 1 });
  return {
    send: (command, options) => (options?.disableRetries === true ? workerClient : client).send(command),
    healthcheck: async () => {
      await client.send(new GetAccountSendingEnabledCommand({}));
    },
  };
};

export const createSesEmailPort = (
  settings: SesEmailSettings,
  sender: SesSender = defaultSender(settings),
): EmailPort => {
  const healthcheck = async (): Promise<Result<{ healthy: true }, AppError>> => {
    try {
      await sender.healthcheck();
      return ok({ healthy: true });
    } catch (cause) {
      return err(sesConnectionFailure(cause));
    }
  };
  return {
    healthcheck,
    test: async () => {
      const healthy = await healthcheck();
      return healthy.ok
        ? ok({ code: 'email.available', message: 'SES accepted the connection settings.' })
        : healthy;
    },
    send: async (message): Promise<Result<{ messageId: string }, EmailSendError>> => {
      const replyTo = Object.entries(message.headers ?? {}).find(([name]) => name.toLowerCase() === 'reply-to')?.[1] ?? settings.replyTo;
      const parsedReplyTo = replyTo === undefined ? null : marketingReplyToSchema.safeParse(replyTo);
      if (parsedReplyTo !== null && !parsedReplyTo.success) return err(emailSendError(validation('Invalid Reply-To address'), { kind: 'rejected' }));
      try {
        const output = await sender.send(
          new SendEmailCommand({
            Source: settings.from,
            ...(parsedReplyTo?.success ? { ReplyToAddresses: [parsedReplyTo.data] } : {}),
            Destination: { ToAddresses: [message.to] },
            Message: {
              Subject: { Data: message.subject, Charset: 'UTF-8' },
              Body: {
                Html: { Data: message.html, Charset: 'UTF-8' },
                Text: { Data: message.text, Charset: 'UTF-8' },
              },
            },
            ...(settings.configurationSet === undefined || settings.configurationSet === null
              ? {}
              : { ConfigurationSetName: settings.configurationSet }),
          }),
          { disableRetries: message.disableProviderRetries === true },
        );
        if (output.MessageId === undefined || output.MessageId === '') {
          return err(emailSendError(internal('SES accepted the email without returning a MessageId'), { kind: 'ambiguous' }));
        }
        return ok({ messageId: output.MessageId });
      } catch (cause) {
        const failure = sesSendFailure(cause);
        if (failure.kind === 'blocked' && settings.configurationRecovery !== undefined
          && typeof cause === 'object' && cause !== null && 'name' in cause
          && (cause.name === 'ConfigurationSetDoesNotExistException' || cause.name === 'EventDestinationDoesNotExistException')) {
          await settings.configurationRecovery.repair(settings.configurationRecovery.tenantId);
          return err(emailSendError(integrationUnavailable('SES transactional configuration was missing; retry this message through the outbox'), { kind: 'blocked', scope: 'account' }));
        }
        return err(emailSendError(internal(`Could not send SES email: ${String(cause)}`), failure));
      }
    },
  };
};
