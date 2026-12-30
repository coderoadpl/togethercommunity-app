# Migration import API

The import API moves an existing catalog and audience from another platform into Together. You push courses, modules, lessons, products, members, product grants, course progress, and the redirects that keep links minted by the previous platform working. Products always arrive unpublished and the import sends no e-mail; the import never carries passwords — every imported member is created passwordless and reclaims access via the magic-link or password-reset flow.

Use it when you are switching platforms or restoring a bulk export. Do not use it for day-to-day writes — it creates and updates only records it created, never publishes, and never deletes.

## Local bundle importer

The operator-only local bundle command (`scripts/import.ts`) requires the target
deployment's `SECRETS_MASTER_KEY` in the environment, in dry-run and apply mode.
It validates that the variable is present before constructing the database client.
The key must match the one used for erasure address digests; a different key cannot
recognize those addresses. Load it securely before running from `app/`:

```bash
SECRETS_MASTER_KEY="${SECRETS_MASTER_KEY:?Load the deployment master key first}" \
  pnpm run import --bundle ./example-bundle --tenant example=example --dry-run
```

Use the same environment and replace `--dry-run` with `--apply` to apply the bundle.
This local database command is separate from the API-key-authenticated HTTP import
API below.

## Import keys

An owner creates import keys (API keys with the import scopes) in the panel at `/panel/integrations`, under **Integrations → API keys**. The secret is shown once at creation.

The CLI creates the same keys: `pnpm run cli --tenant <slug> api-key create 'Migration' --scope import:content --expires-at <iso>`.

| Scope | Grants | Does not grant |
|---|---|---|
| `import:content` | Draft upsert of courses, modules, lessons, products, and redirects | Publishing, deleting, editing anything not created by import, any read, any other API |
| `import:users` | Upsert of members (always passwordless), product grants, and course progress | Sending e-mail, the enrollment API, the marketing API, reading member lists, editing members not created by import |

- The two scopes are independent but may be combined on one key. Separate keys reduce the effect of a leaked key and keep their rate-limit counters independent.
- Import scopes cannot be combined with non-import scopes (`enrollment`, `marketing`, `transactional`, `subscriptions:read`, `subscriptions:adopt`, or `report:read`) on the same key. Existing unscoped keys never gain import access.
- **Expiry is mandatory.** The panel defaults to 7 days and caps the lifetime at 30 days. There is no renewal — create a new key.
- An expired key behaves exactly like a revoked one: `401` on every import endpoint. Revocation takes effect immediately.
- Every successful record write, including an `unchanged` result, is recorded in an append-only audit journal per key: kind, `importKey`, resource id, action, payload hash, and timestamp. `GET /api/api-keys/:id/import-audit?cursor=&limit=` (owner session auth, newest first) enumerates the journal so a leaked token can be investigated and cleaned up.

- Every created or updated course, module, lesson, and product also stores a content version — the state the import wrote — in the same transaction as the write, so studio staff can read and restore it from the course change history. The version's author is the key's name, or `import` when the key has none. An `unchanged` record stores no ordinary version; an explicit edition may still mark its content or update an existing edition note.

Send the key in `x-api-key`. Resolve the tenant through its normal tenant hostname, or send the tenant slug in `x-tenant` on a shared host — the same as the [transactional e-mail API](transactional-m2m-email.md).

## Endpoints

| Method & path | Scope | Purpose |
|---|---|---|
| `POST /api/m2m/import/validate` | any `import:*` | Dry run: validate records, resolve references, return a plan. Zero writes. |
| `POST /api/m2m/import/courses` | `import:content` | Batch upsert courses |
| `POST /api/m2m/import/modules` | `import:content` | Batch upsert modules and their chapters |
| `POST /api/m2m/import/lessons` | `import:content` | Batch upsert lessons and their content blocks |
| `POST /api/m2m/import/products` | `import:content` | Batch upsert products, always unpublished |
| `POST /api/m2m/import/redirects` | `import:content` | Batch upsert redirects from paths the previous platform served |
| `POST /api/m2m/import/members` | `import:users` | Batch upsert members |
| `POST /api/m2m/import/grants` | `import:users` | Batch upsert product grants |
| `POST /api/m2m/import/progress` | `import:users` | Batch upsert course progress |

There are no other import-key verbs and no delete endpoint. The owner-authenticated import audit above is the only import listing surface.

## The `together-import/v1` dataset

The HTTP API accepts JSON request envelopes, not a JSONL upload. A JSONL file is a useful local staging format: line 1 can be your own manifest and every following line is one record carrying a `kind` discriminator. Do not send the manifest object to an endpoint. Put the record objects in the `records` array, keep `kind` for `validate`, and remove `kind` when sending records to a kind-specific write endpoint.

```jsonl
{"datasetVersion":"together-import/v1","source":"acme-lms","exportedAt":"2026-08-04T00:00:00Z","counts":{"course":3,"module":46,"lesson":1745,"product":4,"member":377,"grant":774,"progress":377}}
```

`source`, `exportedAt`, and `counts` belong only to this local manifest convention. The server does not accept or enforce them; compare the counts against the validate plan and batch summaries during reconciliation.

### `importKey`

Every record carries an `importKey`: unique within its kind for your tenant, 1–200 characters, matching `^[a-z0-9][a-z0-9._:-]*$`. Derive it deterministically from your source ids so a re-run of your transform produces the same keys:

```text
course-<sourceId>   module-<sourceId>   lesson-<sourceId>
product-<sourceAccessId>   member-<sourceUserId>   grant-<sourceUserId>:<sourceAccessId>
```

Records reference each other by `importKey`, never by Together ids. A reference resolves only to a record created by an import for this tenant, or to an eligible record in the same validation call; native resources are never eligible. Otherwise the referencing record fails with `conflict`. Created resources get `id` equal to their `importKey`, and `legacyId` from the record when you supply it.

Archived courses cannot resolve as new course references, including product access items and progress or redirect `courseKey` references; these fail with `conflict`. A `module-as-course` redirect also fails with `conflict` when its module reference resolves to a module whose first course is archived. Existing import updates of the archived course itself remain allowed. See [course management](courses.md) for archive and restore rules.

`createdAt` is optional for courses, modules, lessons, products, and members and preserves the original creation timestamp. Grant and progress records do not accept it. It is an import-only privilege — the normal APIs never accept it.

### Course

```jsonl
{"kind":"course","importKey":"course-abc123","legacyId":"abc123","name":"Front-end from A to Z","description":"","imageUrl":"/api/public/assets/course-cover/00000000-0000-4000-8000-000000000001.png","moduleOrder":["module-m1","module-m2"],"createdAt":"2020-01-01T00:00:00Z"}
```

`imageUrl` accepts `null`, an absolute `http` or `https` URL, or a host-relative path under Together's public image asset route: `/api/public/assets/<kind>/<file>`. Other relative paths are rejected by the import schema. When an import sends an absolute URL on this tenant's platform subdomain or verified custom domain and the URL path is that public asset route, Together stores the host-relative path so the image stays same-origin on every tenant host. External absolute URLs are stored unchanged.

`moduleOrder` must contain unique keys. Entries pointing at modules that do not exist yet fail with `conflict`, so submit courses with `moduleOrder: []` first and update them after the modules land.

### Module

```jsonl
{"kind":"module","importKey":"module-m1","legacyId":"m1","courseKeys":["course-abc123"],"title":"Layout","prefix":"01","chapters":[{"id":"chapter-m1-0","name":"Flexbox","contents":[{"id":"content-m1-0-0","name":"Flex container","lessonKey":"lesson-l1"}]}],"createdAt":"2020-02-01T00:00:00Z"}
```

The display name is computed from `prefix` and `title`; it is never accepted as input. `courseKeys` must be unique and resolve to non-archived imported courses; an archived course reference fails with `conflict`. Chapter and content `id`s are stored verbatim and must be unique within the module — derive them from your source ids too. Each `lessonKey` must resolve or the record fails with `conflict`.

### Lesson

A lesson may include `edition: { number: "2", note: "Updated examples" }`.
The note is optional and limited to 200 characters. Numbers contain one to three
dot-separated non-negative integers without leading zeros, with at most 12
characters in total. They are unique within a lesson and sort numerically by
segment. Omitting `edition` leaves ordinary content versions staff-only.
The edition snapshot is marked in the same transaction as the lesson write.
The existing draft-only import rules still apply; supplying an edition does not
permit import updates to lessons reachable through published products.
Re-importing an existing number updates its note without duplicating or replacing
that edition's original content snapshot. Use a new number for a new edition.

```json
{"kind":"lesson","importKey":"lesson-chapter-3","name":"Chapter 3","isPreview":false,"contents":[{"type":"html","html":"<p>Revised content.</p>"}],"edition":{"number":"2.1","note":"Updated examples"}}
```

```jsonl
{"kind":"lesson","importKey":"lesson-l1","legacyId":"l1","name":"Flex container","isPreview":false,"durationMinutes":12,"contents":[{"type":"video","storageKey":"lessons/l1.mp4","streamVideoId":"vid-1","streamCollectionId":"col-1"},{"type":"embed","embedUrl":"https://youtu.be/xxxxxxxxxxx"},{"type":"embed","embedUrl":"https://codesandbox.io/s/alert-demo-abc123","collapsed":true},{"type":"pdf","pdfUrl":"https://cdn.example.com/l1.pdf","name":"Worksheet"},{"type":"link","url":"https://example.com/docs","description":"Reference"},{"type":"html","html":"<p>Notes.</p>"}],"createdAt":"2020-02-01T00:00:00Z"}
```

Nothing is fetched, copied, or re-hosted. Video blocks require `storageKey` and `streamVideoId`; `streamLibraryId` and `streamCollectionId` are optional. Embed blocks take `embedUrl` and an optional `collapsed` boolean — set it for sandboxes whose code calls `alert`, `confirm` or `prompt`, and the member sees a warning plus an expand button instead of an iframe that fires dialogs on load. PDF blocks take `pdfUrl` and an optional `name`, link blocks take `url` and an optional `description`, and HTML blocks take non-empty `html`. Existing URLs and stream identifiers must stay usable.

### Product

```jsonl
{"kind":"product","importKey":"product-p1","legacyId":"p1","type":"course","slug":"front-end-full","title":"Front-end full course","description":"","coverUrl":"/api/public/assets/product-cover/00000000-0000-4000-8000-000000000002.webp","priceCents":0,"currency":"PLN","accessItems":[{"level":"modules","courseKey":"course-abc123","moduleKeys":["module-m1","module-m2"]}],"createdAt":"2020-03-01T00:00:00Z"}
```

`published` is not an accepted field. `type` is `course`, `digital_download`, `membership`, or `physical`; `coverUrl` follows the same absolute URL or public asset path rules as course `imageUrl`; `priceCents` is a non-negative integer and `currency` is a three-letter uppercase code. `accessItems` use `courseKey` plus `excludedModuleKeys` for `level: "course"`, `moduleKeys` for `level: "modules"`, or `lessonKeys` for `level: "lessons"`. The module and lesson arrays must be non-empty. Unresolved references fail with `conflict`; a slug already used by another product fails with `slug_reserved`.

Optional product fields `vatRate` (`5`, `8`, `23`, or `"exempt"`) and `vatExemptionBasis` set the rate and legal basis used by sales-link checkout and invoice positions. An omitted or null rate stores no product override and follows the current workspace invoicing setting; unrelated edits do not freeze that default. Sales-link checkout freezes the resolved rate on each order line, while a single-product invoice without an explicit override uses the setting current at issue time. A workspace without a configured rate may retain an unresolved draft, but must configure VAT before activating a sales link. Exemption requires a legal basis, which can default to the workspace basis. A physical product is collected in person and must have an empty `accessItems` array; it supplies no course or download access.

Optional `salesChannel` is `any` or `sales_links_only` (see [sales links](sales-links.md#products-sold-only-through-sales-links)). An omitted field creates a product with `any` and leaves the stored channel of an existing imported product unchanged on update; a channel set later in the panel therefore survives a re-import that omits the field. A `membership` cannot be `sales_links_only`: such a record, or an update that turns a `sales_links_only` product into a membership, fails with `validation`.

Optional `personalization` is `{ "label", "description", "inputLabel", "maxLength", "condition" }` or `null` (see [personalisation](shop.md#personalisation)): `label` and `inputLabel` 1–80 characters, `description` up to 1000 characters (default empty), `maxLength` 1–500 (default 200) and `condition` 1–1000 characters or `null` (default). Unknown fields fail with `validation`. An omitted field creates a product without a personalisation and leaves the stored setting of an existing imported product unchanged on update, so a setting made later in the panel survives a re-import that omits the field; `null` removes it. A `membership` cannot offer a personalisation: such a record, or an update that turns a personalised product into a membership, fails with `validation`.

Optional `images` is the ordered [product gallery](products.md#gallery): an array of at most 12 `{ "url", "alt" }` objects. Each `url` follows the same absolute URL or public asset path rules as `coverUrl` (for example `/api/public/assets/product-image/<file>`) and appears at most once; `alt` is trimmed text of up to 250 characters and defaults to `""`. Absolute URLs on the workspace's own hosts are normalized to the public asset path, as for `coverUrl`. Unknown fields fail with `validation`. An omitted field creates a product with an empty gallery and leaves the stored gallery of an existing imported product unchanged on update; `[]` removes every image.

### Member

```jsonl
{"kind":"member","importKey":"member-u789","legacyId":"u789","email":"user@example.com","displayName":"Jan Kowalski","createdAt":"2021-05-06T00:00:00Z"}
```

`email` is normalized to lowercase and `displayName` is a non-empty string of at most 200 characters. Members are always imported passwordless; no password field is accepted.

### Grant

```jsonl
{"kind":"grant","importKey":"grant-u789:p1","legacyId":"e12,e44","memberKey":"member-u789","productKey":"product-p1","startsAt":"2023-01-01T00:00:00Z","expiresAt":"2026-01-01T00:00:00Z"}
```

One grant per member and product. Collapse renewals and repeated purchases in your transform into a single record using the earliest start and the latest expiry; a second grant for the same member and product under a different `importKey` fails with `conflict`. `startsAt` is required. `expiresAt` may be `null` for lifetime access but cannot be earlier than `startsAt`. Imported grants carry the source `import`.

### Progress

The member progress endpoint (`GET /api/student/progress?courseId=...`) adds
`resume: { target, firstIncomplete, isReview }`. Both lesson references are
`{ id, name }` or `null`. Start and the course progress card consume this target.
Among accessible lessons in curriculum order, resume keeps the last visited
lesson if incomplete; otherwise it selects the next incomplete lesson, wrapping
to the first incomplete lesson. With no valid visit it starts at the first
incomplete lesson. When all accessible lessons are complete, it offers the last
visited lesson for review (or the first lesson if the visit no longer exists).
No accessible lessons means a null target. Imported last-viewed and completion
records participate in the same rule. The sequential lesson-next endpoint is
unchanged. The CLI's `student progress` output includes the resume/review target.


Progress is explicitly enabled in the initial rollout. There can be only one progress record per imported member and imported course; using another `importKey` for the same pair fails with `conflict`. Access never depends on progress.

```jsonl
{"kind":"progress","importKey":"progress-u789:abc123","memberKey":"member-u789","courseKey":"course-abc123","completedLessonKeys":["lesson-l1"],"lastViewedLessonKey":"lesson-l1","lastViewedModuleKey":"module-m1","lastViewedChapterId":"chapter-m1-0","updatedAt":"2025-11-02T10:00:00Z"}
```

`completedLessonKeys` is required and contains unique keys; it may be empty. `lastViewedLessonKey`, `lastViewedModuleKey`, and `lastViewedChapterId` are optional. Referenced lessons, modules, and chapters must belong to the referenced course. `updatedAt` is required. Progress records do not accept `legacyId` or `createdAt`.

### Redirect

Together holds no knowledge of the URL shapes of the platform a tenant came from. Your transform decides which paths existed there and what each one now means; the import stores one row per path and the tenant host answers it.

```jsonl
{"kind":"redirect","importKey":"redirect-course-abc123","fromPath":"/course/javascript","target":{"kind":"course","importKey":"course-abc123"},"permanent":true}
{"kind":"redirect","importKey":"redirect-lesson-l1","fromPath":"/course/javascript/wstep","target":{"kind":"lesson","importKey":"lesson-l1","courseKey":"course-abc123"},"permanent":false}
{"kind":"redirect","importKey":"redirect-module-m1","fromPath":"/course/javascript/modul-1","target":{"kind":"module-as-course","importKey":"module-m1"},"permanent":false}
{"kind":"redirect","importKey":"redirect-catalog","fromPath":"/kursy","target":{"kind":"path","path":"/my"},"permanent":false}
```

`fromPath` is the path the previous platform served, starting with `/` and carrying no query string or fragment. A path whose first character after the leading slash is another slash or a backslash is rejected with `validation`, because a browser reads those as another origin. It is normalised before it is stored and before every lookup: case is ignored, repeated slashes collapse, and a trailing slash is dropped, so `/Course/JavaScript/` and `/course/javascript` are the same entry. One path answers once per tenant; a second redirect for the same path under another `importKey` fails with `conflict`, in a write and in a validation call alike.

Paths that end in a document extension are answered — `/kurs/lekcja-1.html` and `/artykul.php` redirect like any other row on a deployment whose edge forwards the path. Paths under `/assets/` and paths ending in a static file extension (`.js`, `.css`, `.png`, `.svg`, `.ico`, `.txt`, `.xml`, fonts and the rest) are served by the web build instead, so a redirect stored for one never answers.

`target` names the destination:

| `kind` | Fields | Resolves to |
|---|---|---|
| `course` | `importKey` of a course | that course's member page |
| `lesson` | `importKey` of a lesson and `courseKey` of its course | that lesson's member page inside the course |
| `module-as-course` | `importKey` of a module | the member page of the course the module belongs to |
| `path` | `path` | that path verbatim, for destinations the import does not own; it obeys the same shape rules as `fromPath`, so a redirect can never leave the tenant's own origin |

A redirect answers before the web app sees the path, so never map a path the platform itself serves (`/my`, `/login`, `/panel`, and the rest of the member and studio routes). On legacy Vercel deployments the edge forwards a fixed prefix list to the server (`app/vercel.json`); a redirect stored outside the forwarded prefixes never answers an ordinary browser request there, and of the forwarded prefixes `/courses/` and `/link/` are the ones meant for redirects — put short links for print and QR codes under `/link/<key>`. On the Node/Kubernetes server, stored redirects answer on every non-asset path (putting short links under `/link/<key>` and legacy course links under `/courses/` keeps them portable across both). The social and search crawlers listed in `app/vercel.json` are forwarded on every path and receive a stored non-asset entry's answer wherever one exists and its target is available. An unknown `/link/` key, or one whose course or lesson target resolves to an archived or missing course, answers `302` to the workspace home and counts no hit. Other paths with an unavailable course target behave as if no entry exists; see the [redirect outcome table](custom-domains.md#redirects-for-links-minted-elsewhere). Content targets resolve through the same reference rules as every other kind, so submit redirects last. The destination is resolved once, at import time, and stored with the row; re-import a redirect after moving its target. For an available target, `permanent: true` answers `301` and `false` answers `302` — use `301` only for a destination that keeps its identity, because browsers cache it. The request's query string is appended to the destination.

New imports and dry validation reject platform-reserved source roots, including
`shop`, `p` and `cart` and everything below them, with `validation`. An already
stored imported row with the same import identity and normalized source path
can be repeated or retargeted while unlocked; dry validation plans the same
unchanged or update action without writing. New identities, moves to a reserved
source and recreation after deletion are refused. Existing rows keep answering
until removed and are marked as conflicts in Studio. No migration deletes or
rewrites those rows.

Every row an import writes is marked `import`; a row a member of staff adds in the studio is marked `manual`. The import owns only the rows it created, keyed by `importKey`, and never rewrites a manual row: when an incoming record normalises to a path a manual row already answers, that record fails with `conflict` and the manual row is left as it is. Delete the manual row in the studio to hand the path back to the import. A row the studio deletes is recreated by the next import that carries its `importKey` only if its source is not reserved. Retargeting an unlocked imported row in the studio keeps its `import` origin; the next import overwrites that edit when its payload differs from the stored row.

The studio counts a workspace's redirects under Settings → Addresses and
manages them on its own page: search, pages of fifty, add, retarget, lock, and
delete. Imported redirects are never created locked, and an import refuses every
locked redirect, including a locked row whose origin is `import`. The list shows aggregate hits and the latest hit time;
the counter stores no visitor data.

### Order

Submit kinds in dependency order: `course`, `lesson`, `module`, `product`, `member`, `grant`, `progress`, `redirect`. Chunk each kind into batches. Because write endpoints do not resolve forward references, submit a course with `moduleOrder: []` before its modules and then update the course with its final module order. Anything else that still points forward is fixed by re-running the affected kind.

## Validate before you write

```http
POST /api/m2m/import/validate HTTP/1.1
Host: acme.example.com
Content-Type: application/json
x-api-key: <secret shown at creation>

{
  "datasetVersion": "together-import/v1",
  "records": [
    {"kind":"course","importKey":"course-abc123","name":"Front-end from A to Z","description":"","imageUrl":null,"moduleOrder":[]},
    {"kind":"lesson","importKey":"lesson-l1","name":"Flex container","isPreview":false,"durationMinutes":12,"contents":[]}
  ]
}
```

Mixed kinds are allowed when the key holds the scope required by every included kind, and eligible records inside one call may reference each other. A record outside the key's scope receives a per-record `forbidden` error. The call writes nothing.

```json
{
  "ok": true,
  "data": {
    "plan": {
      "create": { "course": 3, "module": 0, "lesson": 1745, "product": 0, "member": 0, "grant": 0, "progress": 0 },
      "update": { "course": 0, "module": 0, "lesson": 0, "product": 1, "member": 0, "grant": 0, "progress": 0 },
      "unchanged": { "course": 0, "module": 46, "lesson": 0, "product": 0, "member": 0, "grant": 0, "progress": 0 }
    },
    "errors": [
      { "index": 12, "kind": "lesson", "importKey": "lesson-l13",
        "error": { "code": "validation", "message": "Invalid import record", "details": { "formErrors": [], "fieldErrors": { "name": ["String must contain at least 1 character(s)"] } } } }
    ],
    "warnings": [
      { "index": 40, "kind": "grant", "importKey": "grant-u1:p1",
        "message": "expiresAt in the past — grant will import as expired" }
    ],
    "infos": [
      { "index": 0, "kind": "course", "importKey": "course-abc123",
        "message": "imageUrl normalized to /api/public/assets/course-cover/00000000-0000-4000-8000-000000000001.png" }
    ],
    "valid": false
  }
}
```

Validate checks schemas, per-record scope, duplicate kind-and-`importKey` pairs inside the call, import-lineage reference resolution, duplicate member e-mails, product slug collisions, and whether existing imported records would be updated or left unchanged. Validation reports URL normalization in `infos` and applies the same normalized payload to the plan, but writes nothing. A key already used by an imported record is not an error; a key colliding with a native resource is. Validation checks member e-mails against existing in-tenant members and auth identities and reports a conflict when one already exists; it reveals nothing about accounts outside the tenant. The loop is: fix your export, validate, repeat until `valid: true`, then apply.

## Applying a batch

```http
POST /api/m2m/import/courses HTTP/1.1
Host: acme.example.com
Content-Type: application/json
x-api-key: <secret shown at creation>

{
  "datasetVersion": "together-import/v1",
  "records": [
    {"importKey":"course-abc123","legacyId":"abc123","name":"Front-end from A to Z","description":"","imageUrl":null,"moduleOrder":[]}
  ]
}
```

Write endpoint records carry no `kind` field — the endpoint is the kind. The response is `200 OK` even when individual records fail:

```json
{
  "ok": true,
  "data": {
    "results": [
      { "importKey": "course-abc123", "action": "created", "id": "course-abc123" },
      { "importKey": "course-def456", "action": "error",
        "error": { "code": "conflict", "message": "…" } }
    ],
    "summary": { "created": 1, "updated": 0, "unchanged": 0, "failed": 1 }
  }
}
```

Records are processed independently and in order, each in its own transaction. A failing record does not roll back its siblings — re-running is the recovery path.

## Idempotency and safe re-runs

Every write is an upsert keyed by `importKey`, so submitting the same dataset twice is safe and is the recommended way to prove an import is complete.

- First submission → `created`.
- Same payload again → no write, `unchanged`.
- Different payload → `updated`, but only if the target was created by import for this tenant under the same kind and key and remains updatable. Products must still be unpublished, and a course, module or lesson must not be reachable through a published product, which is checked again in the transaction that writes it; a member's e-mail, a grant's member/product pair, and a progress record's member/course pair cannot change.
- Anything else → `action: "error"` with `error.code: "conflict"` for that record. In particular, two different payloads sharing one `importKey` in a write batch surface as a conflict rather than silently overwriting each other.

The validate plan uses the outcome names `create`, `update`, and `unchanged`. Write results use `created`, `updated`, and `unchanged`; failures use `action: "error"`, with `conflict` appearing as an error code rather than an action.

A full re-run of a finished import returns an all-`unchanged` summary. That is the check to run before you call the migration done.

## Limits

| Limit | Write endpoints | `validate` |
|---|---|---|
| Records per request | 1–200 | 1–5000 |
| Request body | 2 MiB | 10 MiB |
| Requests | 60 per minute per key | 30 per hour per key |
| Records per hour | — | 50,000 per key by default |

Validation has two independent hourly ceilings: 30 requests and `IMPORT_HOURLY_VALIDATION_RECORD_LIMIT` records (default: 50,000). The environment setting must be a positive integer. Every record in a parsed envelope consumes one record unit, including records that fail field validation, reference resolution or scope checks. A malformed envelope consumes neither budget. A request refused by the record ceiling does not consume a request unit. Both hourly windows reset at the start of the next UTC hour; validation budgets are separate from write budgets.

All write endpoints on a key share one daily record counter. Member requests use `IMPORT_DAILY_MEMBER_RECORD_LIMIT` (default: 10,000); all other record kinds use `IMPORT_DAILY_RECORD_LIMIT` (default: 20,000). Both server environment settings must be positive integers and apply per day to each API key within its tenant. A request can claim records only while the shared counter remains within its configured ceiling. Use a separate `import:users` key for member batches if other records would exhaust that ceiling. Counters are independent of other tenant keys. Exceeding a limit returns `429` with `error.code: "rate_limited"`; honor the `Retry-After` header.

### Field lengths and creation times

These limits apply to new import inputs in both write and validation requests. Existing stored content, snapshots and native create/update APIs retain their own schemas; import never truncates a field to make it fit. Lengths count string characters as measured by JavaScript string length.

| Import field | Maximum length |
|---|---:|
| `importKey`, reference/source keys and `legacyId` | 200 |
| Course/lesson names, module titles and prefixes, chapter/content names | 500 |
| Chapter/content ids and progress `lastViewedChapterId` | 200 |
| Absolute image/cover/gallery URLs; lesson embed, PDF and link URLs; compliance `instructionsUrl` | 2,048 |
| PDF block names and link descriptions | 2,000 |
| Lesson HTML blocks | 1,000,000 |
| Video `storageKey` | 1,024 |
| Video provider ids (`streamVideoId`, `streamLibraryId`, `streamCollectionId`) | 200 |
| Member email | 254 |

Stricter existing limits remain: product titles and member display names are 200; course/product descriptions are 50,000; product slugs are 100; edition numbers/notes are 12/200; variant groups/labels are 60; redirect paths are 2,000; VAT exemption bases are 256. Compliance fields retain manufacturer and responsible-person name/address/email limits of 200/300/254 (a record with `manufacturerOutsideEu: true` needs all three responsible-person fields), model and batch identifiers of 100, and safety warnings of 5,000. Public asset paths still have to match their fixed route shape. URL format and protocol rules still apply as well as length caps.

For course, module, lesson, product, member and redirect records, optional `createdAt` must be a valid datetime no more than five minutes ahead of the server clock. The exact five-minute boundary is accepted. One server-clock reading is used for the whole call, identically in validate and write; an invalid or too-future value produces a per-record `validation` error. Past dates remain valid. Future grant `startsAt`/`expiresAt` and progress `updatedAt` are not subject to this creation-time rule.

## Errors

Request-level failures use HTTP status codes:

- `400` with `validation` for a malformed envelope, an unknown `datasetVersion`, too many records, or an oversized body.
- `401` with `unauthorized` for a missing, invalid, expired, or revoked key.
- `403` with `forbidden` when the key lacks the scope the endpoint requires.
- `404` with `tenant_not_found` when the tenant cannot be resolved from the host or `x-tenant`.
- `429` with `rate_limited` when a minute, hourly, or daily limit is exceeded.

Record-level failures appear inside `results[]` (or `errors[]` for validate) and never change the HTTP status:

- `validation` — the record does not match its schema, or a field exceeds its limit.
- `conflict` — a reference lacks import lineage, a course reference resolves to an archived course (including product access items), a `module-as-course` redirect references a module whose first course is archived, a divergent payload targets a record that cannot be updated, a course, module or lesson is reachable through a published product (also when the product was published while the batch was running), a module would attach to a course reachable through one, an e-mail belongs to a pre-existing identity, a second grant/progress row exists for the same logical pair, or another request imported the same course, module, lesson or product key, or its target was deleted or published, while the batch was running, or the `legacyId` already belongs to another row of the same kind (both `changed concurrently`; see below).
- `slug_reserved` — another product already uses the submitted slug.

After `changed concurrently`, send the record again once. What the second answer means depends on what changed:

- Another request imported the same key: the second send succeeds, as `unchanged` when that request stored the same payload and as `updated` when it stored a different one, which your payload then replaces.
- The target was deleted: every further send answers `Imported <kind> "<key>" no longer exists`. The import key stays bound to the deleted row; to import the content again, send it under a new `importKey`.
- The `legacyId` already belongs to another row of the same kind: every send answers `changed concurrently`. Send the record with another `legacyId`, or without one.
- A course that the product gives access to was archived: the second send answers `Referenced course "<key>" is archived`. Unarchive the course and send the record again.
- The product was published: the second send answers `Imported product "<key>" is published and cannot be updated`. Unpublish it and send the record again, or edit it in Studio.

## Drafts only

The import surface cannot make anything public:

- Products are always created unpublished; `published` is not an accepted field, and the normal publish blockers still apply, so a product without pricing and delivery cannot be published at all.
- No e-mail of any kind is sent — no invitations, no verification, no welcome messages.
- Nothing is deleted, no tenant settings are touched, no roles or admin rights exist in any payload, and no media is uploaded.
- Records that were not created by import are never modified.

After the data lands: review the drafts in the panel, attach pricing and delivery, publish the products you want live, and tell members to use the magic-link or forgot-password flow. Revoke the import key when you are done — do not wait for it to expire.

## Importing members (passwordless)

Every imported member is created without a password and with a verified e-mail, because the address was already verified on the source platform. The import sends no e-mail. Once e-mail delivery is configured, members reclaim access through a magic link or the forgot-password flow, and both paths keep whatever credential they set.

- An e-mail already belonging to a pre-existing platform identity cannot be adopted by an import. Deduplicate in your transform and resolve the identity through the normal account flow.

Imported members carry no consent evidence. You are the data controller: import only members you have a legal basis to hold, and notify them on your own terms — the import will not do it for you.

## Build your migration with AI

You do not need a Together-specific integration. Export whatever your platform gives you — a database dump, CSV files, an API export — and have an assistant write the transform from your export's shape to this dataset format.

Give the assistant two things: the record schemas from this document, and a small, secret-free sample of your own export.

> **Prompt template**
>
> I am migrating my course platform to Together. Below are (1) the Together import dataset specification `together-import/v1` — a JSONL format with these record schemas: [paste the record sections of this document]; and (2) a representative sample of my platform's export: [paste two or three records of each entity type, with secrets and personal data removed].
>
> Write a standalone TypeScript script (run with `npx tsx`) that reads my full export from `./export/`, transforms it into a valid `together-import/v1` JSONL file, and follows these rules:
>
> - derive every `importKey` deterministically from my source ids using the documented convention, so re-running the script produces identical keys;
> - preserve original creation timestamps in `createdAt` only for courses, modules, lessons, products, and members;
> - merge repeated enrollments for the same user and product into one grant using the earliest start and the latest expiry;
> - reference other records only by `importKey`, never by generated ids, and emit records in dependency order;
> - write every source field that has no Together equivalent into a separate `unmapped-report.json` instead of dropping it silently;
> - never invent data — if a required Together field has no source value, list the record in `problems.json` instead of guessing;
> - write a manifest line with the real per-kind counts;
> - never put a password or password hash in the output.
>
> Then tell me which of my source fields you could not map and what decisions I need to make.

Review what comes back before you run it. Assistants are good at the mechanical reshaping and bad at silently guessing missing values — `problems.json` and `unmapped-report.json` exist to make those guesses visible.

### Verification checklist

Run through this before you call the migration done.

1. **Counts reconcile.** The manifest counts match your source query totals, and the sum of the batch summaries matches the manifest for every kind.
2. **Validate is clean.** `validate` returns `valid: true` with an empty `errors` array, and every warning has been read and accepted.
3. **The plan matches your expectation.** A first import should be almost entirely `create`; unexpected `update` or `unchanged` entries mean your keys collide with something already in the tenant.
4. **Nothing silently vanished.** `problems.json` is empty or every entry has a decision, and `unmapped-report.json` has been reviewed — keep both files.
5. **Re-run is clean.** Submitting the same dataset again returns an all-`unchanged` summary with zero failures.
6. **Spot-check the drafts.** Open a course in the panel and confirm module order, chapter structure, and lesson blocks of every type you use render correctly; check one product's access items against your source access rules.
7. **Spot-check the people.** Verify one member per access tier has the grant they should have, and request one magic link or password reset for an imported member.
8. **Close the door.** Revoke the import keys, and use the key's import audit to confirm the journal contains exactly what you expected.

## Lesson history and reader editions

In the studio lesson editor, save changes before marking the current content.
Choose an edition number and an optional note in the edition control. The lesson
history also lets staff preview and mark any stored lesson version. Unmarking
hides the edition from readers while retaining its snapshot for staff history
and restore. Ordinary saves and restores keep their existing behavior.

The reader editions response flags every edition whose content (name, blocks
and duration) equals the live lesson (`matchesLive`) and names the newest of them
as `currentEdition`. Readers see an edition badge beside the lesson title: that
edition's number, or **Current version** when no edition matches. When there is anything to switch to, the badge is a button that opens
**Lesson editions**. Its first row is the live lesson and leads to the plain
lesson URL: it shows the number, marking date and note of `currentEdition` with a
**Current** mark, or reads **Current version** when no edition matches. The
other editions follow with their numbers, marking dates and notes, ordered
numerically from newest edition number to oldest; `currentEdition` is not
listed again. The row on
screen is marked. Selecting an edition opens
`/my/courses/<courseId>/lessons/<lessonId>/editions/<number>`, for example
`/my/courses/course-1/lessons/lesson-1/editions/2.10`. Share this URL to link
directly to the snapshot. The path preserves author-chosen numbers such as
`2`, `2.0`, and `2.10` as distinct strings. Unknown or malformed edition numbers
show the lesson not-found notice. This URL requires the same lesson access as
current content, including free previews. An edition view whose content differs
from the live lesson shows a warning naming the edition and its date with a
control that opens the lesson URL without the `/editions/<number>` suffix; the
edition URL of any edition that matches the live lesson shows no warning. When
the editions list cannot be read, the view names the edition with the same
control and makes no claim about newer content.
The reader editions response lists at most the 100 highest edition numbers of
a lesson, and `matchesLive` and `currentEdition` are computed only within that
window: an older edition outside it is never named current, even when its
content equals the live lesson. On the plain lesson URL, when the list is not
empty and no listed edition matches the live lesson, the badge reads
**Current version**. On an edition URL the badge names that edition
(**Edition N**), also for an edition outside the window, which still opens from
its explicit `/editions/<number>` URL; because the list does not name it, that
view shows the neutral line "This is edition N." with the control to the
current lesson instead of the dated warning.
Discussion, progress, completion, and next-lesson navigation keep the lesson's
identity. Unmarked snapshots are unavailable through reader APIs.

The CLI exposes `course lesson-history`, `course mark-edition`,
`course unmark-edition`, `student editions`, and `student edition`.
