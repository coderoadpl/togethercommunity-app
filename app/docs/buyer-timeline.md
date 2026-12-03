# Buyer timeline

Studio's order detail and marketing contact card show internal notes and
eligible automatic order e-mails. Entries follow the recorded order buyer or
contact owner and ownership epoch, not the recipient address. A contact can
show a buyer's order mail sent to a former address, but not campaign, consent
or other non-order mail. An order-linked legacy send without recorded ownership
shows its message type rather than a rendered subject. An erased send is also
masked. Recorded sends must name the order's buyer and, for a contact timeline,
any recorded contact must match the requested contact. The separate **Sent
e-mails** section follows the [send journal rules](deliverability.md#contact-campaign-snapshots).

## Staff API

These endpoints require a staff session. A shop management key cannot use them.

| Operation | Endpoint | Required capabilities |
|---|---|---|
| Read order | `GET /api/orders/:orderId/timeline` | `order:read` |
| Read contact | `GET /api/marketing/contacts/:contactId/timeline` | `order:read` and `marketing:contact:read` |
| Add order note | `POST /api/orders/:orderId/timeline/notes` | `order:write` |
| Add contact note | `POST /api/marketing/contacts/:contactId/timeline/notes` | `order:write` |

GET returns HTTP 200 with `{ ok: true, data: { entries, nextCursor,
ownerRevision, hasHiddenContactHistory? } }`. Entries are newest first. `limit`
accepts 1–100 (default 50). For another page, send the previous `nextCursor` as
`cursor`. A null `nextCursor` means there are no more pages. Contact results
include `hasHiddenContactHistory: true` when older ownership epochs are hidden.

POST takes JSON `{ ownerRevision, body }` and returns HTTP 201 with
`{ ok: true, data: { entry, ownerRevision } }`. Read the timeline with the corresponding read capabilities first and use the revision from the
page you reviewed. The body must be 1–10,000 characters after trimming and
cannot include NUL. Notes are internal and are not sent to the buyer.

A stale cursor or write returns HTTP 409 `owner_revision_stale` with
`error.details.ownerRevision`. Reload the first page. Review the current
owner before deliberately resubmitting a note. HTTP 409 `buyer_owner_erased`
refuses a note for an erased owner and takes precedence over a stale revision.
HTTP 409 `conflict` means the timeline is busy and can be retried with the same
revision.

See the [CLI commands](cli.md#buyer-timeline) and [member erasure](member-erasure.md).
