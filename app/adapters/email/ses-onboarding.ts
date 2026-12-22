import {
  CreateConfigurationSetCommand,
  CreateConfigurationSetEventDestinationCommand,
  DescribeConfigurationSetCommand,
  GetIdentityDkimAttributesCommand,
  GetIdentityVerificationAttributesCommand,
  GetSendQuotaCommand,
  ListIdentitiesCommand,
  SendEmailCommand,
  SESClient,
  SetIdentityFeedbackForwardingEnabledCommand,
  UpdateConfigurationSetEventDestinationCommand,
  VerifyDomainDkimCommand,
  VerifyEmailIdentityCommand,
} from '@aws-sdk/client-ses';
import {
  CreateTopicCommand,
  ListSubscriptionsByTopicCommand,
  SetTopicAttributesCommand,
  SNSClient,
  SubscribeCommand,
  UnsubscribeCommand,
  type SubscribeCommandInput,
  type SubscribeCommandOutput,
  type Subscription,
} from '@aws-sdk/client-sns';

import {
  err,
  integrationUnavailable,
  normalizeSesWebhookEndpoint,
  ok,
  type AppError,
  type Result,
} from '#core/domain/index.js';
import type {
  SesAccountIdentities,
  SesAccountIdentity,
  SesDkimRecord,
  SesMarketingCredentials,
  SesOnboardingControlPlane,
} from '#core/server/index.js';

const destinationName = 'together-events';
const marketingEventTypes = ['send', 'delivery', 'bounce', 'complaint', 'open', 'click'] as const;
const transactionalEventTypes = ['send', 'delivery', 'bounce', 'complaint'] as const;

const clientsFor = (credentials: SesMarketingCredentials) => {
  const input = {
    region: credentials.region,
    credentials: {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
    },
  };
  return { ses: new SESClient(input), sns: new SNSClient(input) };
};

const errorName = (cause: unknown): string | null => {
  if (typeof cause !== 'object' || cause === null) return null;
  const name = Reflect.get(cause, 'name');
  return typeof name === 'string' ? name : null;
};

const SAFE_AWS_ERROR_NAMES = new Set([
  'InvalidClientTokenId',
  'AccessDenied',
  'AccessDeniedException',
  'SignatureDoesNotMatch',
  'Throttling',
  'ThrottlingException',
]);

const safeErrorCode = (cause: unknown): string | null => {
  const name = errorName(cause);
  return name !== null && SAFE_AWS_ERROR_NAMES.has(name) ? name : null;
};

const failed = (action: string, cause?: unknown): Result<never, AppError> => {
  const code = safeErrorCode(cause);
  const message = code === null
    ? `${action}. Check the AWS key permissions and Region, then retry.`
    : `${action} (${code}: check the AWS key permissions and Region, then retry).`;
  return {
    ok: false,
    error: integrationUnavailable(message),
  };
};

const dkimRecords = (identity: string, tokens: readonly string[] | undefined): SesDkimRecord[] =>
  (tokens ?? []).map((token) => ({
    name: `${token}._domainkey.${identity}`,
    type: 'CNAME',
    value: `${token}.dkim.amazonses.com`,
  }));

const isConfigurationSetMissing = (cause: unknown): boolean =>
  errorName(cause) === 'ConfigurationSetDoesNotExistException';

const isAccessDenied = (cause: unknown): boolean => {
  const name = errorName(cause);
  return name === 'AccessDenied' || name === 'AccessDeniedException';
};

const identityAttributeBatchSize = 100;
const SES_IDENTITY_LIMIT = 500;

interface SesCallFailure {
  deniedAction: string | null;
  cause: unknown;
}

const attempt = async <T>(
  action: string,
  run: () => Promise<T>,
): Promise<Result<T, SesCallFailure>> => {
  try {
    return ok(await run());
  } catch (cause) {
    return err({ deniedAction: isAccessDenied(cause) ? action : null, cause });
  }
};

const listAllIdentities = async (
  ses: SESClient,
): Promise<Result<string[], SesCallFailure>> => {
  const identities: string[] = [];
  let nextToken: string | undefined;
  do {
    const page = await attempt('ses:ListIdentities', () => ses.send(new ListIdentitiesCommand({
      MaxItems: identityAttributeBatchSize,
      ...(nextToken === undefined ? {} : { NextToken: nextToken }),
    })));
    if (!page.ok) return page;
    identities.push(...(page.value.Identities ?? []));
    nextToken = page.value.NextToken;
  } while (nextToken !== undefined && nextToken !== '' && identities.length < SES_IDENTITY_LIMIT);
  return ok(identities.slice(0, SES_IDENTITY_LIMIT));
};

const describeIdentities = async (
  ses: SESClient,
  identities: readonly string[],
): Promise<Result<SesAccountIdentity[], SesCallFailure>> => {
  const described: SesAccountIdentity[] = [];
  for (let offset = 0; offset < identities.length; offset += identityAttributeBatchSize) {
    const batch = identities.slice(offset, offset + identityAttributeBatchSize);
    const [verification, dkim] = await Promise.all([
      attempt('ses:GetIdentityVerificationAttributes', () =>
        ses.send(new GetIdentityVerificationAttributesCommand({ Identities: [...batch] }))),
      attempt('ses:GetIdentityDkimAttributes', () =>
        ses.send(new GetIdentityDkimAttributesCommand({ Identities: [...batch] }))),
    ]);
    if (!verification.ok) return verification;
    if (!dkim.ok) return dkim;
    described.push(...batch.map((identity) => ({
      identity,
      kind: identity.includes('@') ? 'email' as const : 'domain' as const,
      verified: verification.value.VerificationAttributes?.[identity]?.VerificationStatus === 'Success',
      dkimVerified: dkim.value.DkimAttributes?.[identity]?.DkimVerificationStatus === 'Success',
    })));
  }
  return ok(described);
};

const identityListFailure = (failure: SesCallFailure): Result<SesAccountIdentities, AppError> =>
  failure.deniedAction === null
    ? failed('Could not list the SES identities of this AWS account', failure.cause)
    : ok({ identities: [], accessDeniedAction: failure.deniedAction });

const subscriptionArnState = (arn: string | undefined): { confirmed: boolean; arn: string | null } => {
  const confirmed = arn?.startsWith('arn:') === true;
  return {
    confirmed,
    arn: confirmed ? arn : null,
  };
};

const findHttpsSubscription = (
  items: readonly Subscription[],
  endpoints: readonly (string | null)[],
): Subscription | undefined => {
  const https = items.filter((item) => item.Protocol === 'https' && item.Endpoint !== undefined);
  for (const endpoint of endpoints) {
    if (endpoint === null) continue;
    const normalized = normalizeSesWebhookEndpoint(endpoint);
    const match = https.find((item) => normalizeSesWebhookEndpoint(item.Endpoint ?? '') === normalized);
    if (match !== undefined) return match;
  }
  return undefined;
};

const configurationSetExists = async (
  ses: SESClient,
  name: string,
): Promise<boolean> => {
  try {
    await ses.send(new DescribeConfigurationSetCommand({ ConfigurationSetName: name }));
    return true;
  } catch (cause) {
    if (isConfigurationSetMissing(cause)) return false;
    throw cause;
  }
};

const listSubscriptions = async (
  sns: SNSClient,
  topicArn: string,
) => {
  const subscriptions = [];
  let nextToken: string | undefined;
  do {
    const output = await sns.send(new ListSubscriptionsByTopicCommand({
      TopicArn: topicArn,
      ...(nextToken === undefined ? {} : { NextToken: nextToken }),
    }));
    subscriptions.push(...(output.Subscriptions ?? []));
    nextToken = output.NextToken;
  } while (nextToken !== undefined);
  return subscriptions;
};

interface SnsSubscriptionOperations {
  list(sns: SNSClient, topicArn: string): Promise<Subscription[]>;
  subscribe(sns: SNSClient, input: SubscribeCommandInput): Promise<SubscribeCommandOutput>;
  unsubscribe(sns: SNSClient, subscriptionArn: string): Promise<unknown>;
}

const snsSubscriptionOperations: SnsSubscriptionOperations = {
  list: listSubscriptions,
  subscribe: async (sns, input) => sns.send(new SubscribeCommand(input)),
  unsubscribe: async (sns, subscriptionArn) =>
    sns.send(new UnsubscribeCommand({ SubscriptionArn: subscriptionArn })),
};

const TOPIC_OWNER_ACTIONS = [
  'SNS:Publish',
  'SNS:Subscribe',
  'SNS:GetTopicAttributes',
  'SNS:SetTopicAttributes',
  'SNS:AddPermission',
  'SNS:RemovePermission',
  'SNS:DeleteTopic',
  'SNS:ListSubscriptionsByTopic',
  'SNS:Receive',
];

const topicPolicy = (topicArn: string): string => {
  const accountId = topicArn.split(':')[4] ?? '';
  return JSON.stringify({
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'TopicOwner',
        Effect: 'Allow',
        Principal: { AWS: `arn:aws:iam::${accountId}:root` },
        Action: TOPIC_OWNER_ACTIONS,
        Resource: topicArn,
      },
      {
        Sid: 'SesPublish',
        Effect: 'Allow',
        Principal: { Service: 'ses.amazonaws.com' },
        Action: 'SNS:Publish',
        Resource: topicArn,
        Condition: { StringEquals: { 'AWS:SourceAccount': accountId } },
      },
    ],
  });
};

export const createSesOnboardingControlPlane = (
  factory: (credentials: SesMarketingCredentials) => { ses: SESClient; sns: SNSClient } = clientsFor,
  subscriptions: SnsSubscriptionOperations = snsSubscriptionOperations,
): SesOnboardingControlPlane => ({
  listIdentities: async (credentials) => {
    try {
      const ses = factory(credentials).ses;
      const listed = await listAllIdentities(ses);
      if (!listed.ok) return identityListFailure(listed.error);
      const described = await describeIdentities(ses, listed.value);
      return described.ok
        ? ok({ identities: described.value, accessDeniedAction: null })
        : identityListFailure(described.error);
    } catch (cause) {
      return failed('Could not list the SES identities of this AWS account', cause);
    }
  },
  startDomainIdentity: async (credentials, identity) => {
    try {
      const output = await factory(credentials).ses.send(new VerifyDomainDkimCommand({ Domain: identity }));
      return ok({ records: dkimRecords(identity, output.DkimTokens) });
    } catch (cause) {
      return failed('Could not start SES domain and DKIM verification', cause);
    }
  },
  startEmailIdentity: async (credentials, identity) => {
    try {
      const ses = factory(credentials).ses;
      const existing = await ses.send(new GetIdentityVerificationAttributesCommand({ Identities: [identity] }));
      if (existing.VerificationAttributes?.[identity] === undefined) {
        await ses.send(new VerifyEmailIdentityCommand({ EmailAddress: identity }));
      }
      return ok({ records: [] });
    } catch (cause) {
      return failed('Could not send the SES e-mail identity verification message', cause);
    }
  },
  readIdentity: async (credentials, identity) => {
    try {
      const ses = factory(credentials).ses;
      const [verification, dkim] = await Promise.all([
        ses.send(new GetIdentityVerificationAttributesCommand({ Identities: [identity] })),
        ses.send(new GetIdentityDkimAttributesCommand({ Identities: [identity] })),
      ]);
      const verificationStatus = verification.VerificationAttributes?.[identity]?.VerificationStatus;
      const dkimAttributes = dkim.DkimAttributes?.[identity];
      const isEmail = identity.includes('@');
      return ok({
        verified: verificationStatus === 'Success',
        dkimVerified: isEmail || dkimAttributes?.DkimVerificationStatus === 'Success',
        records: isEmail ? [] : dkimRecords(identity, dkimAttributes?.DkimTokens),
      });
    } catch (cause) {
      return failed('Could not poll the SES identity status', cause);
    }
  },
  ensureConfigurationSet: async (credentials, name) => {
    try {
      const ses = factory(credentials).ses;
      if (!await configurationSetExists(ses, name)) {
        try {
          await ses.send(new CreateConfigurationSetCommand({ ConfigurationSet: { Name: name } }));
        } catch (cause) {
          if (errorName(cause) !== 'ConfigurationSetAlreadyExistsException') throw cause;
        }
      }
      return ok({ name });
    } catch (cause) {
      return failed('Could not create the SES configuration set', cause);
    }
  },
  ensureTopic: async (credentials, name) => {
    try {
      const sns = factory(credentials).sns;
      const output = await sns.send(new CreateTopicCommand({ Name: name }));
      if (output.TopicArn === undefined) {
        return failed('SNS created the topic without returning its ARN');
      }
      await sns.send(new SetTopicAttributesCommand({
        TopicArn: output.TopicArn,
        AttributeName: 'Policy',
        AttributeValue: topicPolicy(output.TopicArn),
      }));
      return ok({ arn: output.TopicArn });
    } catch (cause) {
      return failed('Could not create the SNS topic', cause);
    }
  },
  ensureSubscription: async (credentials, input) => {
    try {
      const sns = factory(credentials).sns;
      const existing = findHttpsSubscription(
        await subscriptions.list(sns, input.topicArn),
        [input.endpoint],
      );
      if (existing !== undefined) {
        return ok({
          ...subscriptionArnState(existing.SubscriptionArn),
          endpoint: existing.Endpoint ?? input.endpoint,
        });
      }
      const created = await subscriptions.subscribe(sns, {
        TopicArn: input.topicArn,
        Protocol: 'https',
        Endpoint: input.endpoint,
      });
      return ok({ ...subscriptionArnState(created.SubscriptionArn), endpoint: input.endpoint });
    } catch (cause) {
      return failed('Could not subscribe the Together webhook to SNS', cause);
    }
  },
  listSubscriptions: async (credentials, topicArn) => {
    try {
      const sns = factory(credentials).sns;
      return ok((await subscriptions.list(sns, topicArn)).flatMap((subscription) =>
        subscription.Protocol === 'https' && subscription.Endpoint !== undefined
          ? [{ arn: subscriptionArnState(subscription.SubscriptionArn).arn, endpoint: subscription.Endpoint }]
          : []
      ));
    } catch (cause) {
      return failed('Could not list the SNS topic subscriptions', cause);
    }
  },
  unsubscribe: async (credentials, subscriptionArn) => {
    try {
      await subscriptions.unsubscribe(factory(credentials).sns, subscriptionArn);
      return ok(undefined);
    } catch (cause) {
      return failed('Could not unsubscribe the previous Together webhook from SNS', cause);
    }
  },
  readInfrastructure: async (credentials, input) => {
    try {
      const { ses, sns } = factory(credentials);
      let configurationSetReady = false;
      let eventDestinationReady = false;
      try {
        const [configuration, transactionalConfiguration] = await Promise.all([
          ses.send(new DescribeConfigurationSetCommand({
            ConfigurationSetName: input.configurationSet,
            ConfigurationSetAttributeNames: ['eventDestinations'],
          })),
          ses.send(new DescribeConfigurationSetCommand({
            ConfigurationSetName: input.transactionalConfigurationSet,
            ConfigurationSetAttributeNames: ['eventDestinations'],
          })),
        ]);
        configurationSetReady = true;
        const destination = configuration.EventDestinations?.find((item) => item.Name === destinationName);
        const transactionalDestination = transactionalConfiguration.EventDestinations
          ?.find((item) => item.Name === destinationName);
        eventDestinationReady = destination?.Enabled === true
          && destination.SNSDestination?.TopicARN === input.topicArn
          && marketingEventTypes.every((eventType) => destination.MatchingEventTypes?.includes(eventType))
          && transactionalDestination?.Enabled === true
          && transactionalDestination.SNSDestination?.TopicARN === input.topicArn
          && transactionalEventTypes.every(
            (eventType) => transactionalDestination.MatchingEventTypes?.includes(eventType),
          )
          && !transactionalDestination.MatchingEventTypes?.includes('open')
          && !transactionalDestination.MatchingEventTypes?.includes('click')
          && !(transactionalConfiguration.EventDestinations ?? []).some((item) =>
            item.Enabled === true && item.MatchingEventTypes?.some((type) => type === 'open' || type === 'click'));
      } catch (cause) {
        if (!isConfigurationSetMissing(cause)) throw cause;
      }
      const subscription = findHttpsSubscription(
        await subscriptions.list(sns, input.topicArn),
        [input.subscribedEndpoint, input.endpoint],
      );
      return ok({
        configurationSetReady,
        eventDestinationReady,
        subscriptionConfirmed: subscriptionArnState(subscription?.SubscriptionArn).confirmed,
      });
    } catch (cause) {
      return failed('Could not inspect the SES and SNS onboarding state', cause);
    }
  },
  ensureEventDestination: async (credentials, input) => {
    try {
      const ses = factory(credentials).ses;
      const configuration = await ses.send(new DescribeConfigurationSetCommand({
        ConfigurationSetName: input.configurationSet,
        ConfigurationSetAttributeNames: ['eventDestinations'],
      }));
      if (!input.engagementTracking && configuration.EventDestinations?.some((item) =>
        item.Name !== destinationName && item.Enabled === true
          && item.MatchingEventTypes?.some((type) => type === 'open' || type === 'click'))) {
        return failed('Transactional SES configuration has another engagement destination');
      }
      const eventDestination = {
        Name: destinationName,
        Enabled: true,
        MatchingEventTypes: [
          ...(input.engagementTracking ? marketingEventTypes : transactionalEventTypes),
        ],
        SNSDestination: { TopicARN: input.topicArn },
      };
      const exists = configuration.EventDestinations?.some((item) => item.Name === destinationName) ?? false;
      try {
        await ses.send(exists
          ? new UpdateConfigurationSetEventDestinationCommand({
            ConfigurationSetName: input.configurationSet,
            EventDestination: eventDestination,
          })
          : new CreateConfigurationSetEventDestinationCommand({
            ConfigurationSetName: input.configurationSet,
            EventDestination: eventDestination,
          }));
      } catch (cause) {
        if (exists || errorName(cause) !== 'EventDestinationAlreadyExistsException') throw cause;
        const current = await ses.send(new DescribeConfigurationSetCommand({
          ConfigurationSetName: input.configurationSet,
          ConfigurationSetAttributeNames: ['eventDestinations'],
        }));
        const managed = current.EventDestinations?.find((item) => item.Name === destinationName);
        const required = input.engagementTracking ? marketingEventTypes : transactionalEventTypes;
        const unsafe = !input.engagementTracking && current.EventDestinations?.some((item) =>
          item.Enabled === true && item.MatchingEventTypes?.some((type) => type === 'open' || type === 'click'));
        if (unsafe || managed?.Enabled !== true || managed.SNSDestination?.TopicARN !== input.topicArn
          || !required.every((type) => managed.MatchingEventTypes?.includes(type))) {
          return failed('Concurrent SES event destination is not ready');
        }
      }
      return ok({ ready: true });
    } catch (cause) {
      return failed('Could not wire SES events to the SNS topic', cause);
    }
  },
  disableFeedbackForwarding: async (credentials, identity) => {
    try {
      await factory(credentials).ses.send(new SetIdentityFeedbackForwardingEnabledCommand({
        Identity: identity,
        ForwardingEnabled: false,
      }));
      return ok({ disabled: true });
    } catch (cause) {
      return failed('Could not disable SES identity feedback forwarding after SNS confirmation', cause);
    }
  },
  readQuota: async (credentials) => {
    try {
      const quota = await factory(credentials).ses.send(new GetSendQuotaCommand({}));
      const daily = Math.floor(quota.Max24HourSend ?? 0);
      return ok({
        ratePerSecond: quota.MaxSendRate ?? 0,
        daily,
        sentLast24Hours: Math.floor(quota.SentLast24Hours ?? 0),
        inSandbox: daily <= 200,
      });
    } catch (cause) {
      return failed('Could not read the SES sending quota', cause);
    }
  },
  sendSimulator: async (credentials, input) => {
    try {
      const output = await factory(credentials).ses.send(new SendEmailCommand({
        Source: `${input.from.name} <${input.from.address}>`,
        Destination: { ToAddresses: [input.to] },
        Message: {
          Subject: { Data: 'Together SES webhook test', Charset: 'UTF-8' },
          Body: {
            Html: { Data: '<p>Together SES webhook round-trip test.</p>', Charset: 'UTF-8' },
            Text: { Data: 'Together SES webhook round-trip test.', Charset: 'UTF-8' },
          },
        },
        ConfigurationSetName: input.configurationSet,
      }));
      return output.MessageId === undefined
        ? failed('SES accepted the simulator test without returning a message id')
        : ok({ messageId: output.MessageId });
    } catch (cause) {
      return failed('Could not send the SES mailbox simulator bounce', cause);
    }
  },
});
