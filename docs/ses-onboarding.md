# Amazon SES onboarding for Together

Together uses the tenant's own Amazon SES account for marketing mail and, once
the identity is verified, for transactional mail. SMTP remains a
transactional-only fallback. The platform SES key never sends tenant marketing.

Tenant transactional delivery selects verified tenant SES, then tenant SMTP,
then the 1,000-message lifetime platform starter pool. A failure after
selection does not fall through to another provider because an accepted
message with a lost response could otherwise be delivered twice. Repair or
remove a broken tenant transport before retrying. Failed platform sends do not
consume the allowance, and abandoned reservations are reclaimed after 15
minutes.

## 1. Create a tenant AWS key

Create an IAM user or role for Together in the AWS account that owns the SES
identity. Generate an access key and save its access key ID, secret access key,
and AWS Region in **Sending settings → SES credentials**.

The wizard needs these permissions:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "ses:ListIdentities",
        "ses:VerifyDomainDkim",
        "ses:VerifyEmailIdentity",
        "ses:GetIdentityVerificationAttributes",
        "ses:GetIdentityDkimAttributes",
        "ses:CreateConfigurationSet",
        "ses:DescribeConfigurationSet",
        "ses:CreateConfigurationSetEventDestination",
        "ses:UpdateConfigurationSetEventDestination",
        "ses:SetIdentityFeedbackForwardingEnabled",
        "ses:GetSendQuota",
        "ses:SendEmail",
        "ses:SendRawEmail"
      ],
      "Resource": "*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "sns:CreateTopic",
        "sns:SetTopicAttributes",
        "sns:ListSubscriptionsByTopic",
        "sns:Subscribe"
      ],
      "Resource": "*"
    }
  ]
}
```

`ses:ListIdentities` is the only optional entry: it powers identity
auto-detection, and every other step works without it.

Use the same Region throughout. SES identities, sandbox status, quotas,
configuration sets, and the SNS topic are Region-specific.

## Identity auto-detection

Once the AWS key is saved, Together lists the existing identities in that Region
and offers them in the sender form, verified ones first, with the DKIM state of
each domain. An account that already sends from a verified domain — typical when
migrating from another tool — needs no DNS work: pick the identity and save. The
list is capped at the first 500 identities of the account. Without one of
`ses:ListIdentities`, `ses:GetIdentityVerificationAttributes` or
`ses:GetIdentityDkimAttributes`, Together names the missing action next to the
field and the identity stays free text. Saving the sender settings or the AWS key
reads the identity status from AWS immediately, so the checklist reflects reality
without waiting for the six-hourly refresh.

## 2. Run the Together wizard

1. Save the sender name, sender address, identity, legal name, and footer
   address. Use the sending domain as the identity, for example `example.com`.
2. Select **Create domain identity** and add all three CNAME rows shown by
   Together at the DNS provider. Keep the full names and targets; some DNS
   panels append the zone automatically. Skip this step when the chosen identity
   is already verified with DKIM — Together says so above the button.
3. If a domain cannot be changed, use **Use e-mail identity instead**. AWS sends
   a verification message to that exact address. This fallback does not provide
   domain-level DKIM control and is not recommended for sustained sending.
4. Select **Create SES + SNS infrastructure**. This repeat-safe step creates
   separate marketing and transactional SES configuration sets, an SNS topic
   and SES publish policy, the HTTPS subscription to
   `/api/webhooks/ses/:token` on the platform host, and event destinations for
   both sets. The
   marketing set publishes Send, Delivery, Bounce, Complaint, Open, and Click.
   The transactional set publishes only Send, Delivery, Bounce, and Complaint,
   so magic links and other one-to-one messages receive neither SES open pixels
   nor click link wrapping. Open/click events are stored only when the tenant
   enables marketing engagement tracking.
5. Select **Poll AWS status**. A new HTTPS subscription remains pending until
   SNS confirms it. Together keeps SES identity feedback forwarding enabled
   during that period. Only after the poll sees the confirmed subscription does
   Together disable forwarding so bounce and complaint handling stays on the
   authenticated SNS path. If AWS later reports that the identity or DKIM is no
   longer verified, the checklist regresses and broadcasts stop.
6. Select **Send bounce simulator test**. Together sends through SES to
   `bounce@simulator.amazonses.com`. The signed event must return through the
   tenant SNS topic before the webhook checklist item completes. AWS documents
   that simulator addresses work in the sandbox and do not enter the SES
   suppression list.

Every step can be retried. Completed resource identifiers are saved after each
successful step, so a later AWS error does not force the wizard to restart.

## Existing tenant repair

Onboarding, status polls and scheduled identity re-checks ensure the derived
`-transactional` configuration set and its managed event destination using the
tenant's own credentials. Repeating this operation is safe and restores a missing
destination. Resolving a transport, checking availability and sending normal
messages do not call the SES configuration API. If SES rejects a send because
the set or managed destination is missing, Together repairs it once and returns
a retryable error; the outbox retries the message rather than resending inline.
A second enabled destination publishing Open or Click blocks readiness until the
operator removes those engagement events and re-checks status. Repair failures
remain in the saved status across restarts and identity-only diagnostics, until a
successful repair. Together does not modify unrelated destinations.

A stored repair failure never blocks transactional mail. A tenant with a verified
identity and resolvable SES credentials keeps sending transactional messages
through its own SES: with the derived `-transactional` set when a
configuration-set name is saved (even without a topic), and without any
configuration set when none is saved. The server logs a warning with tenant
context for a stored repair failure or a missing configuration set. A tenant
without SES settings, with an unverified identity or with SES credentials that do
not resolve falls through to SMTP, Resend and then the platform pool. Correct the
tenant AWS permissions, then poll status again.

## The webhook lives on the platform host

The SNS subscription always points at the platform host for the tenant:
`<slug>.<platform domain>`, or the configured application origin in
single-tenant mode. Custom domains never change the subscription endpoint, so
adding, verifying, or removing one leaves the feedback loop untouched.
Unsubscribe and preference links keep using the tenant origin, a verified
custom domain included; only the SES and SNS infrastructure is bound to the
platform host.

The webhook route itself accepts a verified notification on any host, so a
subscription registered at an older address keeps delivering until it is
replaced. Together shows a warning in the wizard while the subscribed endpoint
differs from the current one; select **Create SES + SNS infrastructure** again
to subscribe the platform host. Together creates the replacement subscription
and leaves the previously confirmed one in place, so signed events keep
arriving while the new endpoint is still pending. Once SNS confirms the
replacement, Together stores it and removes the subscriptions it supersedes on
this tenant's topic — subscriptions that never left `PendingConfirmation`
cannot be unsubscribed and AWS discards them after three days.

References: [SES mailbox simulator](https://docs.aws.amazon.com/ses/latest/dg/send-an-email-from-console.html),
[configuration sets](https://docs.aws.amazon.com/ses/latest/dg/creating-configuration-sets.html).

## 3. Request SES production access

New SES accounts start in a Region-specific sandbox: recipients must be
verified and the account can send at most 200 messages per 24 hours. Verify the
domain and DKIM in that same Region first; AWS says this can make review and
activation faster. Before submitting, complete Together's identity and DKIM,
configuration-set, SNS webhook test, and sender-footer checklist items.

1. Open the [Amazon SES console](https://console.aws.amazon.com/ses/) in the
   Region saved in Together.
2. Open **Account dashboard**.
3. In the sandbox warning, select **View Get set up page**, then
   **Request production access**.
4. Choose **Marketing** if this tenant will send campaigns. Choose
   **Transactional** only if it will never send marketing through this account.
5. Enter the public website URL, operational contact addresses, preferred
   language, and confirm that recipients requested the messages and that you
   handle bounces and complaints before acknowledging the AWS anti-abuse terms.
6. Paste the appropriate answers below into the use-case description. Replace
   every value in square brackets and make the stated volume realistic.
7. Submit the request. Monitor the contact addresses and answer any follow-up
   from AWS; the initial response usually arrives within 24 hours. Return to
   Together and poll again after approval.

Current AWS flow and sandbox limits:
[Request production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html).

### Ready-to-paste answer: marketing and transactional

```text
[ORGANIZATION LEGAL NAME] operates [WEBSITE URL] and uses Amazon SES for
one-to-one transactional messages triggered by user actions (sign-in links,
password resets, purchase receipts, and access notifications) and for marketing
messages only when the recipient has an active, specific e-mail marketing
consent.

Marketing consent is optional and never preselected. Together stores the exact
consent-definition version, linked document version, timestamp, and evidence.
Double opt-in is enabled per consent definition and is our default for new
definitions. Purchased, rented, scraped, and third-party lists are not used.

Together checks the current consent and tenant suppression list immediately
before every marketing send. Recipient addresses in suppression storage are
represented by a tenant-keyed HMAC. A signed Amazon SNS event for a permanent
bounce or complaint creates a suppression that blocks later sends. Soft bounces
are classified and monitored. The SNS topic is tenant-specific and the webhook
accepts only signed messages from that configured topic.

Every marketing message contains a visible preference link and the RFC 8058
List-Unsubscribe and List-Unsubscribe-Post one-click headers. Unsubscribe
requests are idempotent and enforced before future sends.

Together reads GetSendQuota for this AWS account and Region and throttles sends
against the SES per-second and 24-hour quotas. We will begin at approximately
[INITIAL MESSAGES] messages per day and expect to grow gradually to
[EXPECTED MESSAGES] messages per day. We monitor delivery, bounce, and complaint
events and will pause problematic campaigns while investigating address quality
or consent.
```

### Ready-to-paste answer: transactional only

```text
[ORGANIZATION LEGAL NAME] operates [WEBSITE URL] and uses Amazon SES only for
one-to-one transactional messages triggered by a user's action: sign-in links,
password resets, purchase receipts, and access notifications. We do not use
this SES account for purchased, rented, scraped, or unsolicited lists.

Together receives signed Delivery, Bounce, and Complaint events through a
tenant-specific Amazon SNS topic. Permanent bounces and complaints create a
tenant-keyed HMAC suppression that blocks later sends to the affected address.
Together reads GetSendQuota and throttles dispatch against the account's
per-second and 24-hour quotas. We expect approximately [INITIAL MESSAGES]
messages per day initially and [EXPECTED MESSAGES] messages per day after
growth.
```

These answers describe the implemented Together controls; do not claim a
volume, consent source, or website that does not match the tenant's operation.

## 4. Free SMTP options for transactional mail

SMTP in Together is only the second tenant-scoped fallback for transactional
messages, after verified tenant SES and before the platform starter pool.
Together records that the relay accepted the message, but it cannot correlate
later delivery, bounce, or complaint events. Marketing always requires the
tenant's verified SES account.

### Personal Gmail or Google Workspace

Enable two-step verification, create a Google app password, then enter:

- host `smtp.gmail.com`;
- port `465` with secure TLS enabled, or port `587` with secure TLS disabled so
  the connection upgrades with STARTTLS;
- user: the full Gmail address;
- password: the 16-character app password, not the account password.

A consumer Gmail account is approximately limited to 500 outgoing messages or
recipients per day. A paid Workspace user's ordinary Gmail/SMTP limit is
approximately 2,000 messages per day; trial accounts are lower. Workspace's
administrator-managed `smtp-relay.gmail.com` has separate configuration and
limits and is not the app-password setup above.

This works for low-volume tests and occasional notifications, but it is not
recommended for production deliverability. Google can temporarily block
sending after limit, bounce, or abuse signals, and a personal mailbox does not
give Together delivery/bounce telemetry.

References: [Google app passwords](https://support.google.com/accounts/answer/185833),
[consumer Gmail limits](https://support.google.com/mail/answer/22839),
[Workspace Gmail limits](https://support.google.com/a/answer/166852).

### Mailjet free SMTP relay

Mailjet's current free plan allows 6,000 messages per month with a limit of 200
per day and supports SMTP relay without a card. Verify the sender/domain, then
use:

- host `in-v3.mailjet.com`;
- port `465` with secure TLS, or `587` with STARTTLS;
- user: Mailjet API key;
- password: Mailjet secret key.

Mailjet permits transactional mail but requires consent for marketing, forbids
purchased/scraped lists, and applies its anti-abuse and deliverability policy.
Free-plan terms and limits can change, so verify them before relying on the
service.

References: [Mailjet free-plan limit](https://documentation.mailjet.com/hc/en-us/articles/360043048393-What-is-this-200-emails-per-day-limit-on-free-accounts),
[SMTP setup](https://documentation.mailjet.com/hc/en-us/articles/360043229473-How-can-I-configure-my-SMTP-parameters),
[compliance guide](https://documentation.mailjet.com/hc/en-us/articles/360043503313-Mailjet-Compliance-and-Email-Deliverability-Guide).

## Repairing erased-recipient event metadata

For the workspace-scoped suppression and delivery backfill, use the dry run in
[Member erasure](../app/docs/member-erasure.md).

Run `pnpm run email:repair-erased-events --tenant <tenant-id>` from `app/` with
`DATABASE_URL` and `SECRETS_MASTER_KEY` supplied by the deployment's secret
store. This defaults to a dry run and prints matched and changed counts by event
type, matched and changed SNS inbox receipt counts, plus the count of events
without a retained send/outbox link. Review those counts before adding `--apply`.
The command scrubs that tenant's event metadata and matching
`marketing_sns_inbox` receipts; it does not delete events or change delivery
projections.

The repair uses deleted-member markers, retained address HMACs and erased
contact/send/outbox linkage. Unlinked historical events cannot be attributed to
an erased recipient by this repair and are reported rather than guessed. Keep
the original HMAC master key available. Running `--apply` outside a disposable
local test database is an operator decision.
