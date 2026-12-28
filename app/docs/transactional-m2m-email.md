# Transactional M2M e-mail API

Create a tenant API key with the `transactional` scope. Existing unscoped keys keep their legacy enrollment and marketing access and cannot use this API.

An owner can create the limited key through `POST /api/api-keys` with `{"name":"orders-app","scopes":["transactional"]}`. The secret is returned once.
New tenant API keys need a name not used by an active, unexpired key in the
workspace. The name check and insertion share one transaction under the existing
workspace row lock, so simultaneous creations cannot both claim an active name.
A revoked or expired key frees its name. The names `staff-refunds`
and `payment-event-rejections` are reserved for platform messages and cannot be
issued; existing keys with either name receive `404` on message-status reads.

Send the key in `x-api-key`. Resolve the tenant through its normal tenant hostname or send the tenant slug in `x-tenant` when using a shared host.

## Submit a message

`POST /api/m2m/transactional/messages`

```http
POST /api/m2m/transactional/messages HTTP/1.1
Host: shop.example.com
Content-Type: application/json
x-api-key: together_api_key

{
  "to": "buyer@example.com",
  "subject": "Your receipt",
  "html": "<p>Payment received.</p>",
  "text": "Payment received.",
  "replyTo": "support@example.com",
  "idempotencyKey": "order-123-receipt-v1"
}
```

At least one of `html` or `text` is required. Custom headers are not accepted. The key is rate-limited independently from other tenant API keys.
The complete JSON request body is limited to 512 KiB, including field names and JSON encoding overhead.

The API accepts no member or contact ID. At enqueue it records the unambiguous
live member at `to`, or the address contact's linked member if there is no live
match. It records a contact at that address that has no `contact_erased` event
or tombstone address, and is either unlinked or linked to the same resolved
member. Two live matches prevent recording a member. With neither ID, the
send is recorded as address-only. Address reassignment does not change the
recorded owner.

A new message returns `202 Accepted`:

```json
{
  "ok": true,
  "data": {
    "messageId": "message-id",
    "statusUrl": "/api/m2m/transactional/messages/message-id"
  }
}
```

Repeating the same request with the same `idempotencyKey` returns the original message ID with `200 OK` and does not enqueue another message. Reusing the key for a different request returns `409 Conflict`.

## Read message status

`GET /api/m2m/transactional/messages/:id` returns the unified send projection and its delivery events. Use the same tenant API key authentication. The projection
masks a send when its redaction marker is set, its recorded owner is erased, or
the [owner-less erasure rule](deliverability.md#contact-campaign-snapshots)
finds durable proof. It uses the message type as the subject, sets `subjectRedacted`, returns
`redacted@anonymized.invalid` as the recipient, and sets `failureMessage` to
null. Delivery events retain their operational metadata but omit personal
fields such as recipient addresses, headers and tracked links. Except for the
workspace support address, a new send to an address with a recorded member
erasure requires a live member with that address and a live paid order or a
sign-in after the latest erasure. An erased-member record or an erasure
suppression for the address counts, whether or not the suppression has been
lifted.

Status ownership is still the source application name, not a stored key id.
Existing duplicate names keep their current status access. Revoking a key and
reusing its name also reuses that source's status access. A stored key id would be
needed for per-key ownership; serializing creation does not provide that guarantee.

## Message language

Platform templates resolve their language in this order: the recipient's stored member preference, then an explicit `language` in the request payload (or the `x-together-language` header on a sign-in request), then the tenant default, then Polish. A member who picked a language in their account keeps receiving e-mail in it whatever the browser or the calling system asks for; a payload language only decides for recipients with no stored preference.

## Errors

- `400` for an invalid or oversized payload.
- `401` for a missing or invalid API key.
- `403` when the API key lacks the `transactional` scope.
- `409` when an idempotency key was used for a different request.
- `412` when the tenant has no configured SES, SMTP, or Resend transport (for a workspace inheriting the organization e-mail source, only the organization's SES configuration counts — dormant workspace transports are never used; see [Organization e-mail source](deliverability.md#organization-e-mail-source)).
- `422` when the recipient has an active hard-bounce, complaint or erasure suppression, or fails the [relationship check after a recorded member erasure](member-erasure.md#transactional-m2m-after-erasure). The workspace support address is exempt from the relationship check. Global marketing unsubscribe and manual suppression do not block transactional mail.
- `429` when the per-key minute or daily limit is exceeded. Honor the `Retry-After` response header.

API-submitted messages never use Together's platform fallback pool. They enter the normal transactional outbox and appear in the send log with the API key name as the source app.
