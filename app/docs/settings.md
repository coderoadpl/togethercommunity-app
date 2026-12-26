# Tenant settings

Video autoplay is controlled by the creator in **Studio → Settings → Platform → Video playback**. The tenant default applies when member overrides are disabled or a member has not chosen a preference; when overrides are enabled, members can choose autoplay from their account page. The CLI exposes the same policy through `tenant settings` and `tenant settings-set --video-autoplay-default <true|false> --member-video-autoplay-override <true|false>`.

Creators can publish a plain-text notice through **Studio → Settings → Platform → Sign-in**.
The notice is disabled by default, preserves line breaks and accepts up to 600
characters. When enabled and nonempty, it appears above the public sign-in form.
The existing public offer payload includes `tenant.signInNotice`; it contains
public copy and must never hold private account or member information. Saving
uses the tenant settings mutation and refreshes the public offer cache.

Owners manage administrators in **Studio → Settings → Team and security →
People** with **Invite person**; the same section has **Your account** and
**Team activity log** tabs. Adding an e-mail address creates a pending
invitation and sends a sign-in link. Every valid
address receives the same opaque confirmation, regardless of whether an account
already exists or has a verified address. Pending invitations appear as
**Invitation sent**, with a **Revoke invitation** action. Any successful
mailbox-proving magic-link sign-in on the tenant host activates the administrator
role automatically, after any required two-factor authentication; the link need
not come from the invitation e-mail, and no owner retry is needed. Password
sign-in and ordinary e-mail verification do not activate pending invitations.

If a successful magic-link sign-in verifies a previously unverified account,
verification removes its password credentials, passkeys, two-factor enrollment
and pending user-bound verification values, including two-factor challenges,
revokes all existing sessions and resets two-factor status in the same locked
transaction, before any invitation is activated. This invalidates authenticators
and challenges created before mailbox ownership was proved. Already verified
accounts are unchanged. The person can continue using sign-in links, set a
password through the e-mailed reset flow and enroll new authenticators.

Administrators can use Studio except platform settings, secrets, API keys and the
integration test. Adding an existing team member is idempotent and never
downgrades an owner. Owners cannot remove themselves or another owner; removing
an administrator or revoking an invitation requires confirmation. Invitation,
activation and revocation events are recorded in the tenant audit history.

The owner-only CLI commands are `team list`, `team add <email>` and
`team remove <email>`. Team changes are recorded in the tenant audit history.

A workspace linked to an active organization also has organization-derived
staff: organization owners act as workspace owners and organization admins as
workspace admins, without a row in the team. The team list keeps the direct
team and adds a read-only `organization` section with the organization's
members, their derived role and `source: "organization"`; the Studio team panel
shows the direct team only. Adding or removing an administrator needs an owner
role from a direct workspace grant, so an owner whose role comes from the
organization can read the team but is `forbidden` to change it. Removing a user
whose only access comes from the organization answers `organization_managed`
(HTTP 409, CLI exit 32): the organization's owners change it in the
organization members. Removing the direct administrator grant of a user who
also holds a derived role removes only the direct grant. Staff notification
recipients come from the direct team only. See
[Organizations](cli.md#organizations) and
[Organization-derived workspace roles](security.md#organization-derived-workspace-roles).

## Meta server-side conversions

The owner configures Meta CAPI beside the checkout analytics pixel settings.
`analyticsMetaCapiEnabled` defaults to false. A configured pixel, privacy URL
and stored access token are required before a buyer can grant consent. The optional test event code and
plain-text consent heading, body and button labels are ordinary tenant settings;
the `analyticsMetaCapiAccessToken` is stored separately through the encrypted,
owner-only tenant-secret API and is never returned, even partially.

The CLI supports `tenant settings-set --analytics-meta-capi-enabled <true|false>`,
`--analytics-meta-capi-test-event-code <code>`, and the
`--analytics-meta-capi-consent-{heading,body,accept-label,decline-label}` flags.
An empty string clears the test code or restores a default copy field.
`tenant-secret set analyticsMetaCapiAccessToken <value>` sets the token;
`tenant-secret delete analyticsMetaCapiAccessToken` clears it.
`meta-capi events` lists the selected workspace's latest delivery evidence.
See [Meta CAPI](integrations/meta-capi.md) for payload, consent, withdrawal,
privacy obligations, retry behavior and verification.

## Checkout return origins

`checkoutReturnOrigins` lists at most five origins of the workspace's own shop
site, each an exact `https://host` or `https://host:port` with no path, query,
fragment, user name, password or wildcard. A checkout request may send the buyer
back to that site only through an address on one of these origins: a validated
`cancelUrl` becomes the payment cancel address and a validated `returnUrl` is
stored with the checkout. The payment success address and the confirmation page
do not change. The hosted cart and standard single-product forms use the same
list to validate their `?return=` parameter. These are public shop origins:
`GET /api/public/payment-config` returns them as `checkoutReturnOrigins`,
together with the implicit origins described under [Storefront](#storefront)
(an empty array when there are none). A workspace without any accepted origin
refuses both request fields and ignores the hosted forms' parameter. The owner edits
the list in **Studio → Settings → Sales and invoicing → Return to your shop**, through
`tenant settings-set --checkout-return-origins '<origin>,<origin>'` (an empty
string clears it) or through the shop manifest's `checkoutReturnOrigins`. See
[Return and cancel addresses](shop-integration.md#return-and-cancel-addresses)
for the request rules and error answers.

## Saves from an outdated copy

`checkoutReturnOrigins`, `shippingRates` and `checkoutAppearance` are saved as a
whole. `POST /api/tenant/settings` accepts an optional `startedFrom` object with
the values of these fields that the edit started from. When a value named there
differs from the stored one, the request is refused with `conflict` (HTTP 409)
and `error.details.reason` set to `outdated_copy`, and nothing in it is saved.
Any other `conflict` from this endpoint, such as a carrier connection that
changed while it was being checked, does not carry this reason. A request
without `startedFrom` replaces the supplied field as before and is not compared.
Shop management keys and the shop manifest do not accept `startedFrom`.

What counts as a difference:

- `shippingRates`: the order of the delivery options counts. The Checkout
  keeps the stored order within the options open to everyone and within those a
  coupon unlocks, and shows the unlocked ones after the others. The order inside
  `unlockedByCouponIds` and `shipsTo` does not count.
- `checkoutReturnOrigins`: neither the order of the list nor letter case counts.
- Differences in formatting only do not count for any of the three fields.

The values are compared twice. The first comparison runs after the permission
checks and before coupons are checked or a carrier directory is asked, so a
request that is already outdated reaches neither. The second one runs while the
settings row is locked, so it also covers two saves sent at the same time. When
another session saves between the two, the coupon check and the carrier
directory may still run, and a coupon or carrier error may be answered instead
of `conflict`; the outdated value is not saved in either case.

Studio sends `startedFrom` for these three fields. While a save that carries any
field of a panel is pending, or its answer has not been followed by a successful
settings read, the panel is locked and no settings read and no answer to another
copy of the panel changes an edit in it. A successful answer ends only the
submitted edit; a refusal marks only the submitted edit. An edit is otherwise
compared only with settings that were read.

After a refusal Studio keeps the edit and reads the settings again. While the
first read is running, only the lock is shown, without a refusal message. If
that read fails, pauses or is cancelled, the message says only that the request
was refused and the current settings could not be checked, and offers another
read. In the copy that holds the refused edit it adds that these changes may
already be saved. Until a successful read started after the answer finishes, no
notice claims that the current saved settings differ, and no control offers to
show, discard against or keep against that unverified version. A view of the
saved version returns to the submitted edit when the refusal arrives. The panel
remains locked and makes no claim that the remaining changes are not saved: an
earlier save whose answer was lost can have stored both the delivery options and
the parcel map token already. Closing the panel drops the edit and its refusal;
a panel reopened before that read stays locked and offers the read, and shows
the read settings after it.

After that read, a remaining refusal says that the saved settings differ from
the version the edit started from. When that difference ends, it says only that
the last request was refused and the remaining changes are not saved yet. The
refusal covers both the delivery options and any token sent with them, and stays
in the open panel while something from that request is still an edit. For each
edit it ends once a successful settings read started after the answer returns
the edit, once the edit is taken back, kept or discarded, and with the next
save; a new edit does not bring it back. Any other `conflict` shows its ordinary
error message.

After a successful save Studio shows the submitted field values while waiting
for a settings read started after the answer. The response never writes into the
shared settings cache. Only a successful, non-manual settings read confirms the
current value: a read started before the answer, a manual cache write, a failed,
paused or cancelled read confirms nothing. While the first read is running,
there is no unread notice. If it does not finish successfully, Studio offers to
read again and keeps the affected panel locked, including after closing and
reopening it. One ordinary save still causes one settings read.

The unread-answer record belongs to the settings query in its query client, with
separate entries for affected fields, not to a mounted panel. It is removed when
that query is removed or the client is cleared, and is not shared with a client
for another workspace or signed-in session. A pending settings mutation locks
each of these panels whose fields it carries, including a panel reopened before
the answer. Delivery options and the parcel map token share that lock; an
unrelated panel can still save. A hanging request keeps the affected panel
locked until it ends. The lock prevents a reopened edit or newer submission from
overtaking that answer, so no edit-generation record is needed. Only the
matching submitted draft is ended on success. An edit already open in another
copy of the panel is kept unless a settings read started after the answer
returns that same value, which is then stored.

Only the copy that submitted a change says that "your change" was saved. Another
copy, or a panel reopened before the read, says that an earlier save succeeded.
Notices and the success message of the delivery options name what they concern,
the delivery options, the parcel map token or both, in both languages: a
token-only answer does not describe an unsent or refused delivery-options edit
as saved. The success messages of the other two panels do not name the setting.
The response still requests one fresh settings read, without timers or polling.

A browser tab opened before this behaviour was released sends no `startedFrom`
until it is reloaded.

## Surfaces

The owner assigns verified custom domains to the workspace's `main` role and
to Studio, the Member area, the Storefront and the Checkout in **Studio →
Settings → Addresses → Surfaces** (the `#surfaces` link opens it). The card
previews each resolved address and lists what the change will do before it is
saved; administrators see it read-only. The CLI equivalent is
`tenant surfaces show|set|clear`. See
[Surfaces card](custom-domains.md#surfaces-card) for the rules.

## Storefront

`storefront` says where buyers browse the workspace's shop:
`{ "mode": "builtin", "externalOrigin": null }` is the built-in storefront, the
default, and `{ "mode": "external", "externalOrigin": "https://shop.example.test" }`
is a separate site. `externalOrigin` is optional with `external` (`null` or an
empty string means no address) and always `null` with `builtin`, so switching to
`builtin` clears it. Supplying `storefront` replaces the whole object; omitting
it leaves the stored value.

The external address is an exact `https://host` origin. The request is a
`validation` error (400) and nothing is written when the address has a path,
query, fragment, user name, password, wildcard or any written port, `:443`
included; when its host is an IP address, or a name whose last label is all
digits (such as `shop.example.123`), which URL parsers read as an IP address
and is refused with them; when its host is a single label or a local name
(`localhost`, `.local`, `.localdomain`, `.internal`, `.lan`, `.home.arpa`);
when it is the platform's base domain, one of its subdomains or the
application host; or when the host is a custom domain of another workspace,
verified or not. A trailing `/` is removed and the host is stored in lower
case.

`external` and a domain assigned to the Storefront [surface](#surfaces) exclude
each other. Switching the mode to `external` while such an assignment exists is
a `validation` error (400), and so is assigning a new or different domain to the
Storefront while the mode is `external`; nothing is written in either case.
Clear the assignment or switch the mode to `builtin` first. A workspace that
already holds both keeps working, can edit its external address, can set the
Storefront to the domain it already has without a change and can clear the
assignment.

Implicit return origins: besides the listed `checkoutReturnOrigins`, a checkout
`returnUrl` or `cancelUrl`, the hosted forms' `?return=` parameter and
`/offer/<slug>?return=` are accepted on the workspace's own Storefront and
Checkout addresses (as resolved from its address assignments, `https` only)
and on its stored external address, without listing them. Origins of another
workspace are never accepted. The external address is compared with the
domains of other workspaces both when it is saved and each time these return
origins are computed: while another workspace has registered its host since,
the stored address is ignored, and it is accepted again once that registration
is gone. The list in the public payment configuration is
therefore the union and can hold more than five origins. Surface addresses are
cached for up to 60 seconds after an assignment changes.

When the setting was introduced, every workspace that listed return origins
was set to `external` without an address; every other workspace starts on
`builtin`. `builtin` serves the [built-in storefront](shop.md#built-in-storefront)
only while the deployment sets `BUILTIN_STOREFRONT=enabled`. While it does, the
mode and the external address also decide where the offer section of the
anonymous home [links](shop.md#links-from-the-anonymous-home), and both are
public in the [surface map](custom-domains.md#surface-map-of-a-host).

The owner edits it in **Studio → Settings → Addresses → Storefront** (the
`#storefront` link opens it), through
`tenant settings-set --storefront-mode builtin|external` with
`--storefront-external-origin <origin>` (an empty string clears the address;
`--storefront-mode external` alone keeps the stored one) or through the shop
manifest's `storefront`. `--storefront-external-origin <origin>` given alone,
without `--storefront-mode`, switches the mode to `external`. Shop management
keys cannot change it.
