# Change proposals

A change proposal is a write that a machine asked for and the workspace owner
has not yet decided on. It comes from a [shop management key](shop-management-keys.md)
created in **propose mode**: such a key reads what its read scopes allow, and
every catalogue, sales-link and settings write it sends, the files of digital
products, the InPost sender and course changes included, is stored as a
proposal instead of changing the live shop.
The owner reads each proposal with
a field-level before/after and approves or rejects it. An approval applies
exactly the effect the owner saw, or applies nothing.

## Status

| Surface | Status |
|---|---|
| Propose-mode shop management keys (`mode: "propose"`) | Available |
| Proposals for the eleven catalogue write routes | Available |
| Proposals for sales-link create, update and delete and the shop settings update | Available |
| Key-side list, read and withdraw (`/api/m2m/shop/proposals`) | Available |
| Owner-session list, read, approve and reject (`/api/change-proposals`) | Available |
| Withdrawal of pending proposals when their key is revoked or purged | Available |
| Typed client outcomes and CLI commands | Available |
| Groups: item references, group dry run, all-or-nothing approval, key and owner routes and CLI ([Groups](#groups)) | Available |
| Owner view with live labels and issuer state, pending summary, owner notification ([Owner view](#owner-view)) | Available |
| Owner panel page `/panel/proposals` ([Owner panel](#owner-panel)) | Available |
| Images (product covers, branding): private upload, address checks, owner preview, publication on approval and cleanup ([Images](#images)) | Available |
| Download files of digital products: private staging, proposed attach, replacement and removal, owner download link, review and decision in the owner panel, release on decisions ([Download files](#download-files)) | Available |
| What a product grants: one shared check of courses, modules and lessons, proposed replacement of the whole list, course, module and lesson titles in the owner view, rows and confirmation in the owner panel ([Product access](#product-access)) | Available |
| The InPost sender: a narrow read and the sender proposal `shipx.set-sender` for a key with `shop:integrations:write` ([Integration data](#integration-data)) | Available |
| A dedicated review of a sender proposal in the owner panel and the owner CLI ([InPost sender review](#inpost-sender-review)) | Available |
| Courses: a new private course without modules and a new course name for a key with `shop:courses:write`, references to a created course in a group, the owner view facts of a course proposal, and its review in the owner panel and the owner CLI ([Courses](#courses), [Course review](#course-review)) | Available |
| Who can see a course: making it public or private, its sales address, archiving and restoring it, with the facts of its review compared under the locks of the course and its modules, and the review sentences in the owner panel and the owner CLI ([Course reach](#course-reach)) | Available |
| Lessons and modules: a new lesson without content, and a new module with its chapters and lessons in a course created earlier in the same group, with chapter ids made by the server ([Lessons and modules](#lessons-and-modules)); a new name for a lesson and a new title or prefix for a module, with its review in the owner panel and the owner CLI ([Lesson and module renames](#lesson-and-module-renames)) | Available |
| Coupons: a new coupon for every product or for products named by id, and the archive of an active coupon by its id, proposed by a propose-mode key with `shop:coupons:write` and never in a group, with their review in the owner panel and the owner CLI ([Coupons](#coupons), [Coupon archive](#coupon-archive)) | Available |
| Product gallery images: new gallery addresses and gallery image upload ([Not yet available](#not-yet-available)) | Not yet available |

## What a proposal is

A proposal stores two things:

- **The command**: an `operation` name from the list below and its `input`,
  parsed by the operation's strict proposal validator (an unknown key at any
  depth is refused), with every default filled in. Most operations take the
  live route's validation; `course.create` takes only a name, `course.update`
  an id with a name, a visibility or a sales address, or with a description
  alone, and `course.archive` and `course.restore` only a course id
  ([Courses](#courses), [Course reach](#course-reach),
  [Course description](#course-description)), `lesson.create` only a name,
  `module.create` a course reference, a title, an optional prefix and its
  chapters ([Lessons and modules](#lessons-and-modules)), `lesson.update` a
  lesson id with a name, `module.update` a module id with a title, a
  prefix or both ([Lesson and module renames](#lesson-and-module-renames)),
  `lesson.update-content` a lesson id with the whole new content, its new
  blocks and its kept positions ([Lesson content](#lesson-content)),
  `lesson.set-duration` a lesson id with a duration in minutes or `null`,
  `lesson.set-preview` a lesson id with the preview flag
  ([Lesson duration and preview flag](#lesson-duration-and-preview-flag)),
  `coupon.create` the coupon fields under bounds of its own
  ([Coupons](#coupons)), and `coupon.archive` only a coupon id
  ([Coupon archive](#coupon-archive)). The stored input is what an
  approval will run, never a re-read of the original request. The list of
  operations lives in the domain (`core/domain/change-proposal.ts`); the
  database checks only the shape of the name (a lowercase family, a dot, a
  lowercase action, hyphens allowed, at most 64 characters), so the name of a
  later operation needs no migration; an operation on a new target kind still
  needs one, for the check on `change_proposals.target_kind`.
- **The effect**: what the command would change. It is usually computed by a dry run:
  the live use-case runs inside one database transaction, on the target row
  locked against concurrent writes (a product, price, sales link or the
  settings `FOR NO KEY UPDATE`, so a live stock write that inserts its event
  still proceeds; a course `FOR UPDATE`, with the rows of its modules
  `FOR SHARE` for a [reach operation](#course-reach); a draft deletion and the file
  operations take the stronger locks their sections describe), acting as the owner who issued
  the key, and the
  transaction is always rolled back. The effect is the field-level difference
  between the target before and after (`{ "title": { "before": "A", "after":
  "B" } }`), derived fields included, such as the published flag, the active
  prices or a VAT exemption basis taken from the settings. A stock adjustment
  is stored as a delta (`{ "onHand": { "delta": 5 } }`), never as an absolute
  balance.

The dry run executes the live use-case with the rights of the owner who issued
the key, inside a transaction that always rolls back. What a key may propose is
bounded by the operations registry and the
[route classes](#route-classes), not by the context of the dry run, which
carries the owner's identity and no capability list of the key. The registry
holds the thirty-two operations below.

The dry run never leaves a row, an event, an outbox message or a content
version behind, and object storage deletes that a live operation would make
are dropped with the rollback. Everything the dry run reads, the storage
credentials of a draft deletion included, is read through the transaction's
own connection; it never takes a second database connection. A domain error from the dry run is returned to
the key as the live route returns it (`400`, `404`, `409`), except that a
course operation on a course that is missing from the workspace answers the
course read's fixed `404 Course not found`; no proposal is stored.

| Operation | Shop route | Target |
|---|---|---|
| `product.create` | `POST /api/m2m/shop/products` | a new product |
| `product.update` | `POST /api/m2m/shop/products/update` | product |
| `product.publish` | `POST /api/m2m/shop/products/publish` | product |
| `product.unpublish` | `POST /api/m2m/shop/products/unpublish` | product |
| `product.delete-draft` | `POST /api/m2m/shop/products/delete` | product |
| `price.create` | `POST /api/m2m/shop/products/prices` | product |
| `price.deactivate` | `POST /api/m2m/shop/products/prices/deactivate` | price |
| `stock.enable` | `POST /api/m2m/shop/products/stock/enable` | product |
| `stock.adjust` | `POST /api/m2m/shop/products/stock/adjust` | product |
| `stock.set-threshold` | `POST /api/m2m/shop/products/stock/threshold` | product |
| `sales-link.create` | `POST /api/m2m/shop/sales-links` | a new sales link |
| `sales-link.update` | `POST /api/m2m/shop/sales-links/:id` | sales link |
| `sales-link.delete` | `DELETE /api/m2m/shop/sales-links/:id` | sales link |
| `settings.update` | `POST /api/m2m/shop/settings` | the shop settings |
| `product.set-access` | `POST /api/m2m/shop/products/access` | product |
| `download.add` | `POST /api/m2m/shop/products/downloads` | product |
| `download.replace` | `POST /api/m2m/shop/products/downloads/replace` | product |
| `download.remove` | `POST /api/m2m/shop/products/downloads/remove` | product |
| `shipx.set-sender` | `POST /api/m2m/shop/integrations/shipx/sender` | the InPost sender, stored on the workspace row ([Integration data](#integration-data)) |
| `course.create` | `POST /api/m2m/shop/courses` | a new course ([Courses](#courses)) |
| `course.update` | `POST /api/m2m/shop/courses/:id` (a name) and `POST /api/m2m/shop/courses/:id/update` | course ([Courses](#courses), [Course reach](#course-reach), [Course description](#course-description)) |
| `course.archive` | `POST /api/m2m/shop/courses/:id/archive` | course ([Course reach](#course-reach)) |
| `course.restore` | `POST /api/m2m/shop/courses/:id/restore` | course ([Course reach](#course-reach)) |
| `lesson.create` | `POST /api/m2m/shop/lessons` | a new lesson ([Lessons and modules](#lessons-and-modules)) |
| `module.create` | `POST /api/m2m/shop/modules` | a new module, only in a group ([Lessons and modules](#lessons-and-modules)) |
| `lesson.update` | `POST /api/m2m/shop/lessons/:id` | lesson ([Lesson and module renames](#lesson-and-module-renames)) |
| `module.update` | `POST /api/m2m/shop/modules/:id` | module ([Lesson and module renames](#lesson-and-module-renames)) |
| `lesson.update-content` | `POST /api/m2m/shop/lessons/:id/content` | lesson: its whole content, a kept block named by its position ([Lesson content](#lesson-content)) |
| `lesson.set-duration` | `POST /api/m2m/shop/lessons/:id/duration` | lesson: its duration ([Lesson duration and preview flag](#lesson-duration-and-preview-flag)) |
| `lesson.set-preview` | `POST /api/m2m/shop/lessons/:id/preview` | lesson: whether it is a free preview lesson ([Lesson duration and preview flag](#lesson-duration-and-preview-flag)) |
| `coupon.create` | `POST /api/m2m/shop/coupons` | a new coupon, never in a group ([Coupons](#coupons)) |
| `coupon.archive` | `POST /api/m2m/shop/coupons/:id/archive` | coupon, never in a group ([Coupon archive](#coupon-archive)) |

A draft deletion has its own effect: it lists everything the deletion
destroys, not only the product fields. Besides the product fields it holds
every price of the product (active or not, with its id), every download file
(id, file name, size, status and version) and the stock (tracked or not, on
hand, reserved, low-stock threshold). Approval takes these rows with the
product row exclusively (`FOR UPDATE`), so no download, price or stock change
can slip in between the comparison and the deletion; a download uploaded or a
stock change made after the proposal makes its approval `stale`, and nothing is
deleted, in the database or in object storage.

A sales-link update carries the `expectedRevision` the key read, exactly as on
the live route, and its path id must equal the body id. A sales-link deletion
sends no body; its stored input is `{ "id": … }`. The sales-link effect
includes the link's `revision`, so a link changed after the proposal makes its
approval `stale`. A settings proposal covers exactly the settings fields a
shop management key may write (the same allow-list as the live route) and
never a secret; its effect includes the fields the settings rules rewrite,
such as the VAT rate cleared by a switch to VAT exemption.

## The credential

The owner creates the key in their own session, exactly like a direct key,
with `mode` set to `propose`:

```bash
pnpm --silent run cli api-key shop-management create Catalogue agent \
  --scope shop:catalog:read shop:catalog:write \
  --expires-at 2026-12-01T00:00:00.000Z --mode propose
```

The mode is fixed at creation; `direct` is the default and keeps the existing
behaviour. On a propose-mode key:

- read scopes grant the same reads as on a direct key;
- a catalogue or settings write scope needs its read scope:
  `shop:catalog:write` needs `shop:catalog:read` and `shop:settings:write`
  needs `shop:settings:read`. Creation answers `400` without it and the
  database refuses such a row. A proposal is refused (`403`, before any dry
  run) unless the key also holds the read capability of the operation's family
  (`product:read` for the catalogue, `tenant:settings:read` for the settings,
  `integration:settings:read` for integration data, `course:catalog:read` for
  courses, `coupon:catalog:read` for coupons); one function,
  `authorizeProposalFamily` in `core/server/change-proposal-access.ts`, makes
  this check for single and grouped proposals alike;
- `shop:catalog:write` grants only `proposal:submit:catalog` and
  `proposal:asset:upload`, never `product:write`, `product:price:write` or
  `product:publish`;
- `shop:settings:write` grants only `proposal:submit:settings` and
  `proposal:asset:upload`, never `tenant:settings:write`; the settings update
  becomes a proposal and the branding image routes upload into the key's
  private quarantine ([Images](#images));
- `shop:integrations:write` grants only `proposal:submit:integrations` and
  `integration:settings:read`, never `tenant:secret:read`,
  `tenant:secret:write` or `proposal:asset:upload`. It needs no read scope: it
  carries its own narrow read of the sender ([Integration data](#integration-data)).
  It cannot be held together with `shop:integrations:read`, whose read lists
  secret names and masked previews: creation answers `400` and the database
  refuses such a row. A propose-mode key that holds `shop:integrations:read`
  alone keeps the reads it had;
- `shop:courses:write` grants only `proposal:submit:courses` and needs
  `shop:courses:read`: creation answers `400` without it and the database
  refuses such a row; the proposals it makes are authorized with
  `course:catalog:read` ([Courses](#courses)). A direct-mode key cannot hold
  it: creation answers `400` and the database refuses such a row;
- `shop:coupons:write` grants only `proposal:submit:coupons` and needs both
  `shop:coupons:read` and `shop:catalog:read`: creation answers `400` without
  either and the database refuses such a row; the proposals it makes are
  authorized with `coupon:catalog:read` ([Coupons](#coupons)). A direct-mode
  key cannot hold it either: creation answers `400` and the database refuses
  such a row (`shop_management_keys_direct_coupons_write_check`);
- `shop:fulfilment:write` cannot be granted: creation answers `400`;
- every propose-mode key holds `proposal:own:manage`, which reaches only the
  proposals that key made.

The key's capability list is always a defined array, so `authorize()` never
falls back to the owner's full authority for it.

A propose-mode key's stored hash is taken in a separate propose-mode hash
domain (a fixed label mixed into the secret before hashing); a direct-mode key
keeps the plain hash of its secret. The server accepts a key only through the
domain of its own mode and refuses any other match with `401 Invalid API key`.

### Rolling back

A release that predates migration `0163_change_proposals` ignores the `mode`
column and hashes the presented secret the plain way, so it finds no row for a
propose-mode key and answers `401 Invalid API key`: the key never gains live
write access there. Direct-mode keys keep working. Pending proposals stay in
their tables untouched and are visible again after rolling forward. No purge is
needed for safety; see the [key rollback](shop-management-keys.md#rollback).

Migration `0164_change_proposal_operations` replaces the list check on
`change_proposals.operation` with the shape check. Every row the earlier list
allowed has the new shape, so it validates without failing. Its locks on
`change_proposals`: dropping the old check and adding the new one `NOT VALID`
take `ACCESS EXCLUSIVE` and run in constant time; `VALIDATE CONSTRAINT` scans
the table once. The migrator runs every migration in one transaction, so the
`ACCESS EXCLUSIVE` lock is held until that transaction commits, scan included;
the table holds only proposals, so the scan is short.

Rolling back past this release to one that carries migration 0163 and only the
ten catalogue operations: migrations are not rolled back, and such a release
parses every row it reads with its closed list of ten operations. It throws on
a row with any other operation (`sales-link.*`, `settings.update`), so every
proposal read that meets such a row answers `500`: the owner list, read and
reject, and the key list, read and withdrawal (that release has no approve).
Nothing live changes and nothing is applied; key revocation and purge still
work, and new catalogue proposals are still stored. Before such a rollback,
count the rows the earlier release cannot read:

```sql
select count(*) from change_proposals
where operation not in ('product.create', 'product.update', 'product.publish',
  'product.unpublish', 'product.delete-draft', 'price.create', 'price.deactivate',
  'stock.enable', 'stock.adjust', 'stock.set-threshold');
```

When it is `0`, every stored operation is one that release reads; otherwise
roll forward again to read them. That release also parses key scopes and
target kinds with closed lists, so a count of `0` alone does not make the
rollback safe once a release that writes a scope or a target kind it does not
know has run: check that no key and no proposal holds one (see Values this
release does not know, below). This release itself reads a row of
an operation it does not know and treats it as described under
[Unknown operation](#approval).

**Values this release does not know.** This release also reads rows that hold
a value it does not know, as they would be found after rolling back from a
release that writes such a value. It writes none of them itself: key creation
accepts only the scopes it knows, it stores only the operations of its
registry with their own target kinds, and the database checks on
`shop_management_keys.scopes`, `change_proposals.target_kind` and the `kind`
of `change_proposal_images` and `change_proposal_image_publications` still
allow only the values it knows. What it does with such a row:

- a key scope: the key stays listed and revocable and the scope grants nothing
  ([Unknown scopes](shop-management-keys.md#unknown-scopes));
- a target kind, or a known operation stored with a target kind other than the
  one that operation changes: the proposal is treated like a proposal of an
  unknown operation ([Unknown operation](#approval));
- an image kind of a quarantined image or a publication record: the row is
  never selected by the sweep, a release, the publication sweep or the
  settlement of an approval's publication records, so it and its object stay
  as they are, and the image is never published, signed or served
  ([Images](#images), Cleanup).

Every release from `6befddc8` on reads such rows the same way. The server of
a release before `6befddc8` that reads these tables checks the rows it reads
more strictly than its clients do: a read fails when it parses a row that
holds one of these values, whatever the status of that row:

- a key with a scope it does not know;
- a proposal with a target kind it does not know, or with an operation it knows
  stored with a target kind other than the one that operation changes, even a
  kind it knows: its proposal row parser applies the same check as its writer;
- a quarantined image of a kind it does not know: it fails the quarantine
  release of its workspace (the sweep, and the release after a decision or on
  key revocation, that selects it);
- a publication record of a kind it does not know: its publication sweep reads
  publication records and fails only on a due record of such a kind.

Before retreating past `6befddc8`, check that no key, proposal, quarantined
image or publication record holds any of these values.

A CLI or a typed client built from a release before `6befddc8` parses key
scopes and target kinds with closed lists, but has no check that ties an operation to
its target kind. A key with a scope it does not know makes
it fail to parse the key list that holds that key and the answer that revokes
it; a proposal with a target kind it does not know makes it fail to parse
every proposal list page, proposal, group and key receipt that holds that
proposal, and a panel tab loaded from such a release fails the same way on the
proposal answers it reads. An image kind it does not know is no such cause:
in these answers an image appears only as an address string. Nor is an
operation it does not know, on a target kind it knows, nor an operation it
knows stored with another target kind it knows: such a release already reads
both by their shape. Update the CLI and the typed client, and reload open
panel tabs, before deploying a release that writes a scope or a target kind
that release does not know.

**A scope a release before `6befddc8` does not know.** This release issues
`shop:courses:read` ([Course structure routes](shop-management-keys.md#course-structure-routes)),
a scope no release before `6befddc8` knows. A release before `6befddc8` that
reads shop management keys (migration `0159_shop_management_keys` or later)
parses their scopes with a closed list, so it fails on every key created with
that scope: its key authentication, the workspace's key list and revocation;
a release before `0159` never reads shop management keys. `6befddc8` is in
the history this release is built on, so this release reaches production only
together with `6befddc8` or after it, and once a key with `shop:courses:read`
exists, no release before `6befddc8`, such as a production release deployed
before the promotion that carries `6befddc8`, may be a rollback target. A
retreat to the release before this one, or further to `6befddc8`, needs no
data step for that scope; what those releases do with such a key is under
[Rollback](shop-management-keys.md#rollback).

Migration `0176_propose_integration_scope` replaces the check
`shop_management_keys_propose_scopes_check`: a propose-mode row may now hold
`shop:integrations:write`, and may not hold `shop:fulfilment:write` or both
`shop:integrations:read` and `shop:integrations:write`. It sets a
transaction-local `lock_timeout` of 5 seconds, drops the check and adds its
replacement in the migration transaction; every row the earlier check allowed
passes the new one. Migrations are not rolled back, so after an application
rollback the relaxed check stays. Reverting the scope later needs a reviewed
migration that first rewrites the scopes of the incompatible rows, revoked keys
included, because revocation keeps a key's scopes.

Rolling back to the release the sender proposal followed, which carries the
readers described under Values this release does not know, above. Read from
its code:

- its key schema reads a stored propose-mode key row holding
  `shop:integrations:write`; its propose-mode mapping gives that scope no
  capability and leaves what the key's other scopes grant as it is, so the key
  reads and proposes nothing of the integrations there; its creation schema
  refuses a new such key;
- its registry has no `shipx.set-sender`, so it reads a stored sender proposal,
  whose target kind `settings` it knows, as an [unknown operation](#approval):
  listed, shown and counted, open to rejection and withdrawal, never applied.
  Its approval ends the proposal `stale` with the unknown-operation note before
  any target lock. A group that holds the sender item takes no new item, and
  its approval, unless the group has expired, ends before any item runs, with
  every item `stale` and nothing applied.

The tests of that release, not of this one, check the same rules on other
values: its propose-mode mapping test gives `shop:integrations:write` no
capability, and its tests of operations it does not know (`image.attach-cover`
alone, `course.update` in a group) end the approval `stale` with the
unknown-operation note and change nothing. No test runs a `shipx.set-sender`
proposal through that release.

Rolling back further, to `883a763a`, the release on production when the
sender proposal was added:
`scripts/change-proposal-sender-rollback-883a763a.test.ts` holds copies of that
release's key schemas and propose-mode capability mapping, its stored proposal
and owner detail schemas, its registry lookup and the first statements of its
approval step (up to the unknown-operation check, before any target lock),
taken from that release as it shipped. Its assertions on those copies show the
behaviour of that older release:

- the copied key schema parses a stored propose-mode key row holding
  `shop:integrations:write`, and the copied propose-mode mapping gives that
  scope no capability; the copied creation schema refuses a new such key;
- the copied stored proposal schema parses a stored `shipx.set-sender` row
  and the copied owner detail schema parses the owner view this release builds
  for it; the copied registry lookup finds no operation for it, so the panel,
  which offers an approval only for a registered operation, shows it as an
  [unknown operation](#approval) that cannot be approved;
- the copied approval step ends it `stale` with the unknown-operation note
  before any target lock;
- run over a mixed group's stored items in order (a settings change, the
  sender item and a product change), the copied approval step stops at the
  sender item with that note, before any target lock;
- a catalogue proposal beside the group passes the copied step, and this
  release approves it.

The rest follows from reading that release's code, not from the test. Listing,
reading and rejecting a proposal and the summary do not depend on its
operation, so a pending sender proposal is listed, can be rejected and is
counted like any other pending row; the test runs the summary and the
rejection of this release, not of that one. A `stale` decision writes the
proposal's status and an event, never a target. Group approval runs its image
and file checks first, and an earlier check can end the group before any item
runs. Otherwise the items run in order inside a savepoint: an earlier item can
end the group before the sender item is reached, and otherwise the sender item
ends `stale`; the savepoint is then rolled back. In every case no live effect
of the group is committed. On both earlier releases the four integration writes
without a resource id (Stripe configuration and probe, storage configuration
and the ShipX configuration) again record a top-level `id` or `productId` of
the request body as the resource id in the key history, also for a request the
route then refuses; this too is read from their code.

Before either rollback, count the pending, unexpired proposals that neither
release can apply (the summary counts a pending row only until it expires):

```sql
select count(*) from change_proposals where status = 'pending' and operation = 'shipx.set-sender'
  and expires_at > to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
```

The course shell proposal rollback test models build `a4a2e295`, which holds the
readers described under Values this release does not know, above, the sender
proposal, the atomic course writes and the course structure reads. Migration
`0190_shop_courses_write_scope` widens the scope check of
`shop_management_keys` with `shop:courses:write`, adds a check that refuses
that scope on a direct-mode row, requires `shop:courses:read` beside it on a
propose-mode row, and widens `change_proposals_target_kind_check` with
`course`, each added `NOT VALID` and validated in the same migration
([Rollback](shop-management-keys.md#rollback) names the locks and the counts to
record). Migrations are not rolled back, so the widened checks stay after an
application rollback. `scripts/change-proposal-courses-c2a-rollback-a4a2e295.test.ts`
holds literal copies of that build's key schemas and capability mapping, its
stored proposal schema, its registry lookup, applicability checks and
reference check, its choice of the first item of a group it cannot apply, and
its owner view, owner list and rejection answer schemas, taken from the earlier
build `d5857f06`, whose files they come from are unchanged in `a4a2e295`.
The production release `d48eaaa1` that carries `a4a2e295` also carries the
purchase-smoke key purpose, which among the copied files changes only
`core/domain/shop-management-key.ts` and which the copies leave out; it adds
no scope, maps no scope to other capabilities and leaves the stored scope
schema as it was. Around the copies the test models that build's approval step
up to the target lock and its group approval's choice between ending a group
`stale` and replaying the items. It does not run that build. Its assertions on those copies and models,
over keys and proposals this release stored, show:

- the copied key schema parses a propose-mode key holding
  `shop:courses:write`, the copied mapping gives that scope no capability, and
  the copied creation schema refuses a new key with it in either mode; this
  release's key list, which that release ships unchanged, parses with the
  copied public schema;
- the copied stored proposal schema parses every stored `course.create` and
  `course.update` row, and the copied registry lookup and target kind lookup
  know neither its operation nor `course`;
- the modelled approval step ends a single course proposal `stale` with the
  copied unknown-operation note before any course or target lock;
- run over a group's stored items in order (`course.create`, a
  `product.create` that grants the created course and a `product.set-access`
  that grants it), the modelled approval step stops at the course item with
  that note, before any course or target lock, so the group applies nothing;
- for a group whose `product.update` of a live product comes before a
  `course.create`, the copied choice finds the course item, so the modelled
  group approval ends the group `stale` without replaying the earlier item,
  which the modelled approval step alone would run;
- each of the two product items passes the copied applicability check but
  fails the copied reference check, whose positions do not hold the `courseId`
  of an access item, so the modelled step ends it `stale` before any course or
  target lock;
- the copied owner list and rejection answer schemas parse both single course
  proposals in the shape that build answers with (no `targetCourse` and no
  target label, since that build reads no label for a target kind it does not
  know), while the copied strict owner view schema refuses this release's
  owner view of the course rename, which carries `targetCourse`.

The test also shows, through this release's use-cases, that such a group is
listed, that both single course proposals can be rejected and their rows are
still read by the copied stored proposal schema, and that a revoked key keeps
`shop:courses:write` as stored under the copied key schema; these run this
release's code over the copied schemas, not that build. A CLI, a typed
client or a panel tab built from `a4a2e295` parses an owner view with a strict
schema that has no [`targetCourse`](#courses) field, so it fails to parse an
owner list page, a proposal or a group of this release that holds a course
proposal whose course exists; update the CLI and the typed client, and reload
open panel tabs, after deploying this release. Before such a rollback, count
the pending course proposals:

```sql
select count(*) from change_proposals where status = 'pending' and target_kind = 'course'
  and expires_at > to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
```

Rolling back to `4c7512f0`, the release before this one, which holds the
course shells, and the one the rollback test of the
[reach proposals](#course-reach) checks: the reach proposals add no migration. The names `course.archive` and
`course.restore` have the shape the check on `change_proposals.operation`
allows, their target kind `course` is allowed since
`0190_shop_courses_write_scope`, and their inputs and effects are JSON objects
like every other. `scripts/change-proposal-courses-c2b-rollback-4c7512f0.test.ts`
holds literal copies of that build's strict inputs of `course.create` and
`course.update` with the helpers they use, its stored operation shape, its
operation registry with its applicability checks, its reader of a stored
proposal row, its decision on a single pending proposal, and its course review
and summary, taken from the course shells build `ed68e6e77`, whose files they
come from are unchanged in `4c7512f0` and in `44229300c`, the head of the
course shells branch after merging `staging`; around them it models that build's approval step up to the target
lock, the write of a rejection that decision allows, and its group approval, which replays the items in one savepoint over a course
collection, its history count and its content version, and rolls the savepoint
back once an item does not apply. It does not run that build. Over proposals
this release stored, its assertions show:

- the copied strict input of `course.update` refuses every input that names
  `publiclyVisible` or `salesUrl`, so the modelled approval step ends such a
  proposal `stale` before any course or target lock, and the modelled group
  course lock takes none of its courses;
- the copied registry knows neither `course.archive` nor `course.restore`,
  whose rows have the copied stored operation shape and the `course` target
  kind, so the modelled step ends them `stale` with the copied
  unknown-operation note before any lock;
- the copied summary reviews a `course.update` of a name with a sales address
  by `name`, `publiclyVisible` and `archived`, which leaves `salesUrl` to the
  generic rows, and has no review for a visibility change or an archive, so
  every entry of those, the kept ones included, reaches the generic rows;
- a name-only `course.update` this release stores passes the copied input,
  carries the effect that build stores (the name, with `publiclyVisible` and
  `archived` kept) and runs to its lock as on that build;
- the copied reader reads every stored reach row, a `course.archive` and a
  `course.restore` included, as pending, and the copied decision allows its
  rejection, which turns it into a rejected row the copied reader reads, and
  refuses a second one;
- for a group of a `course.create` and a reach `course.update` of the course
  it creates, and for a group of a rename and a reach `course.update` of
  another course, the modelled group approval runs the earlier item's write
  in its savepoint, stops at the reach item and leaves the committed courses,
  history count and content version as they were; a group of a rename and a
  `course.archive` stops before any item runs.

The test makes no claim about the terminal status each item of such a group
ends with. That build lists proposals with a database query, which the test
does not run: that it lists these rows is read from its code, whose owner
list filters by the workspace, the status with the expiry time, the group and
the page cursor, never by the operation, and passes each row through the copied
reader; it is not tested. Before such a rollback, count the pending reach proposals:

```sql
select count(*) from change_proposals where status = 'pending'
  and (operation in ('course.archive', 'course.restore')
    or (operation = 'course.update' and (input ? 'publiclyVisible' or input ? 'salesUrl')))
  and expires_at > to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
```

Migration `0191_change_proposal_structure_targets` lets the check on
`change_proposals.target_kind` also allow `lesson` and `module` for the
[lesson and module proposals](#lessons-and-modules). It sets
`lock_timeout` to 5 seconds and `statement_timeout` to 15 seconds for its
transaction, drops the old check, adds the new one `NOT VALID` and then
validates it. A lock wait longer than 5 seconds fails the statement, and the
transaction that applies the migration rolls back, so the old check stays.
The statement timeout bounds each statement, not the
migration as a whole. Dropping the old check takes `ACCESS EXCLUSIVE` on
`change_proposals`, and the migrator runs every migration in one transaction,
so that lock is held until the transaction commits, the validating scan
included. The new check allows every kind the old one allowed, so no stored
row can fail it; a test pins every other check of both tables and every
stored row as they were.

The lesson and module rollback test models build `bdb6f525`, which predates
those proposals. The migration is not rolled back and the widened check stays.
That build does not know `lesson.create` or `module.create`, nor the target
kinds `lesson` and `module`. There such rows keep their stored status, a
pending single proposal can still be rejected by the owner or withdrawn by
its key and an open group rejected or withdrawn as a whole through the usual
routes, and no business write of a group holding one survives; which terminal
status each item ends with is not part of the guarantee. `scripts/change-proposal-courses-l1-rollback-bdb6f525.test.ts`
holds literal copies from that build of its target kind list, its operation
registry with its applicability checks and unknown-operation note, its stored
proposal reader, its statuses, its decision on a single pending proposal, and
its decision on an open group and the search for its first item that does
not apply. The copied proposal logic is unchanged in `9f018ab2d`, the
merged course reach base. The test does not run the rollback build. Over a
single `lesson.create` and a group of a `course.create`, a `lesson.create`
and a `module.create` that this release stored, its assertions show:

- the copied reader reads every row with its stored status, pending in
  these rows; the copied registry knows neither operation, the copied target
  kind list refuses both kinds, and each such row carries the note naming its
  own operation, for a lesson "This release does not know the operation
  "lesson.create", so the proposal cannot be applied; nothing was changed";
- the copied single decision, which that build uses for the owner's
  rejection and the key's withdrawal of a single proposal, moves the pending
  lesson row (asserted with a rejection), and the copied group decision
  moves the whole open group, every item of it included, to rejected by the
  owner or withdrawn by the key;
- the copied search for the first item of a group that does not apply names
  the `lesson.create` that follows the applicable `course.create`, and the
  same copied check finds a single `lesson.create` to be one that does not
  apply.

Read from that build's code, not tested: its group approval runs that search
before it applies any item and, when the search names an item, applies no
item of the group and ends that item `stale` with its note; its single
approval ends such a proposal `stale` with the same note; and it lists
proposals with a database query that filters by the workspace, the status
with the expiry time, the group and the page cursor, never by the operation
or the target kind, so it lists these rows. Before such a rollback, count the
pending lesson and module proposals:

```sql
select count(*) from change_proposals where status = 'pending'
  and target_kind in ('lesson', 'module')
  and expires_at > to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
```

The lesson and module rename rollback test models build `9bd1e113`.
No migration is rolled back: that build already knows the target kinds
`lesson` and `module`, but not the operations `lesson.update` and
`module.update`. `scripts/change-proposal-courses-l3-rollback-9bd1e113.test.ts`
holds literal copies from that build of its target kind list, its operation
registry with its applicability checks and unknown-operation note, its stored
proposal reader, its statuses, its decision on a single pending proposal, and
its decision on an open group and the search for its first item that does
not apply. The copied proposal logic is unchanged in `ca6265e98`, the merged
course structure base. The test does not run the rollback build. Over a
single `lesson.update`, a single `module.update` and a group of a
`lesson.create`, a `lesson.update` and a `module.update` that this release
stored, its assertions show:

- the copied reader reads every row as pending; the copied target kind list
  accepts both kinds, the copied registry knows neither rename, each rename
  row carries the note naming its own operation, and the `lesson.create` row
  carries none;
- the copied single decision returns a move to rejected for each pending
  single rename the owner rejects, and the copied group decision returns, for
  every item of the open group, the status rejected by the owner or withdrawn
  by the key; the test checks these returned decisions and does not apply
  them to stored rows;
- the copied search names the `lesson.update` that follows the applicable
  `lesson.create` as the first item of the group that does not apply, and
  finds a single `module.update` to be one that does not apply.

Before such a rollback, count the pending renames:

```sql
select count(*) from change_proposals where status = 'pending'
  and operation in ('lesson.update', 'module.update')
  and expires_at > to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
```

Migration `0192_shop_coupons_scopes` lets `shop_management_keys_scopes_check`
also allow `shop:coupons:read` and `shop:coupons:write`, adds
`shop_management_keys_direct_coupons_write_check` (a direct-mode row may not
hold `shop:coupons:write`), lets
`shop_management_keys_propose_read_scopes_check` also need
`shop:coupons:read` and `shop:catalog:read` beside `shop:coupons:write` on a
propose-mode row, and lets `change_proposals_target_kind_check` also allow
`coupon`, for the [coupon proposals](#coupons). It sets `lock_timeout` to 5
seconds and `statement_timeout` to 15 seconds for its transaction, drops each
check it replaces, adds every new check `NOT VALID` and then validates it. A lock wait
longer than 5 seconds fails the statement, and the transaction that applies
the migration rolls back, so the old checks stay. Dropping a check takes
`ACCESS EXCLUSIVE` on its table, and the migrator runs every migration in one
transaction, so key authentication and every proposal read and write wait
until that transaction commits, the validating scans included. No release
before it writes the new scopes or the new target kind, so no stored row
fails the new checks.

Rolling back to `1bcd3dfd`, the release before the coupon proposals: the
migration is not rolled back and the widened checks stay.
`scripts/change-proposal-coupons-c1-rollback-1bcd3dfd.test.ts` holds literal
copies from that build of its scope list, key schemas, capability mapping and
key creation schema, its target kind list, its operation registry with its
applicability check and unknown-operation note, its stored proposal reader
with its statuses, its decision on a single pending proposal, the outcome step
of its approval (`applyLockedProposal`) and its key revocation use-case with
the helpers, deps interface and public key projection that use-case reads; the
revocation calls today's `authorizeTenant`, image and file release functions
and result helpers, typed with today's repository and event types. The files
those copies come from are unchanged in `405fc9d78`, the merged course
renames base, except `core/domain/shop-management-key.ts` and
`core/server/usecases/shop-management-keys.ts`: the base adds the
[purchase-smoke key purpose](shop-management-keys.md#purchase-smoke-purpose)
to the key schemas, the public key projection and key creation, which the
copies leave out; it adds no scope, maps no scope to other capabilities,
leaves the stored scope schema and the key revocation use-case as they were,
and reads and projects a key without that purpose as before. It does
not run that build. Over a propose-mode key holding `shop:catalog:read` and both
coupon scopes, a direct-mode key holding `shop:catalog:read` and
`shop:coupons:read`, and two `coupon.create` proposals stored by this
release's submission, which wrote no coupon, its assertions show:

- the copied key schemas read both keys with their scopes exactly as stored,
  and read the revocation time of a revoked one;
- the copied scope list knows neither coupon scope; in either mode the copied
  mapping grants nothing for them and grants each key exactly what
  `shop:catalog:read` alone grants, and the copied creation schema refuses a
  key with a coupon scope;
- the copied reader reads each coupon proposal as pending; the copied
  registry does not know `coupon.create`, the copied target kind list refuses
  `coupon`, and the copied applicability check finds each proposal not
  applicable, with the note "This release does not know the operation
  "coupon.create", so the proposal cannot be applied; nothing was changed";
- the copied single decision, given a rejection by the owner or a withdrawal
  by its key, returns that transition for a pending coupon proposal;
- the copied approval outcome, run over a fake proposal transaction, returns
  `stale` with that note for a pending coupon proposal, reaches nothing in the
  transaction scope and leaves the fake coupon store empty;
- the copied revocation of the propose-mode key, over a recording key
  repository, answers the key with its scopes as stored and passes the
  repository one revocation with a `revoked` event and one withdrawal request;
  no SQL runs.

The approval use-case around the outcome step, which records the decision,
the proposal list and the owner view of that build are not copied, and the
repository statements behind the revocation are not run. Before such a
rollback, count the pending coupon proposals:

```sql
select count(*) from change_proposals where status = 'pending'
  and target_kind = 'coupon'
  and expires_at > to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
```

Rolling back to `cae873d9`, the release before the
[coupon archive proposals](#coupon-archive): the archive adds no migration, so
the database keeps what it has.
`scripts/change-proposal-coupons-c2-rollback-cae873d9.test.ts` holds literal
copies from that build of its target kind list, its operation registry with
its applicability check and unknown-operation note, its stored proposal reader
with its statuses, its decision on a single pending proposal, the outcome step
of its approval (`applyLockedProposal`, with stand-ins for the helpers that an
unknown operation never reaches), its owner facts (`changeProposalOwnerFacts`
with every helper of its module, run over this release's test ports for keys,
groups, target labels, people and download files, each recording its calls),
and the projection into the owner view. The copies call today's helpers whose
code this release does not change. The copied parts are unchanged in the
merged coupon creation base `1af8a3f00`. Two of their source files have other
changes: `core/server/usecases/change-proposal-operations.ts` adds the variant
group, variant label and cover to the sales link snapshot, and
`core/server/ports.ts` changes other interfaces, including the payment
provider and organization Stripe ports. The copies take only the stale-run
error from the former and the identifier, clock, event, transition and
decision types from the latter. The test does not run the rollback build.
Over one active coupon, a propose-mode key holding `shop:catalog:read` and
both coupon scopes, and a `coupon.create` and a `coupon.archive` proposal
stored by this release's submission, its assertions show:

- the copied reader reads both proposals as pending, the archive with its
  coupon target and no group; the copied registry knows `coupon.create` but
  not `coupon.archive`, and the copied applicability check finds the creation
  applicable and gives the archive the note "This release does not know the
  operation "coupon.archive", so the proposal cannot be applied; nothing was
  changed";
- the copied single decision, given a rejection by the owner or a withdrawal
  by its key, returns that transition for the pending archive and writes no
  row: it is handed only an id generator and a clock, and the coupon stays
  active with only its `created` event;
- the copied approval outcome, run over a fake proposal transaction, returns
  `stale` with that note, reaches nothing in the transaction scope and leaves
  the coupon active with only its `created` event;
- the copied owner facts, over the creation and the archive, read the key
  list, the group list with no group id and the person who issued the key,
  and make no other port call: no target label, access title or proposed file
  is read;
- the copied projection shows the archive as pending beside the creation, with
  its operation, its coupon target, its stored input and change, its key as
  active with its issuer, no target label or price, and no product list,
  proposed file, access labels or course facts.

The approval use-case around the outcome step, which records the decision,
the owner list query and the owner panel of that build are not copied, and
no repository statement runs. Before such a rollback, count the
pending coupon archive proposals:

```sql
select count(*) from change_proposals where status = 'pending'
  and operation = 'coupon.archive'
  and expires_at > to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
```

Rolling back to `d7ef083f`, the release before
[lesson content proposals](#lesson-content): they add no migration, so the
database keeps what it has.
`scripts/change-proposal-lesson-content-rollback-d7ef083f.test.ts` holds
literal copies from that build of its target kind list and operation registry
with its applicability check and unknown-operation note, its decision on a
single pending proposal, the outcome step of its approval
(`applyLockedProposal`, with stand-ins for the helpers that an unknown
operation never reaches) and the target label request of its owner facts.
The stored proposal reader, the expiry check and the other helpers the copies
call are this release's, whose code this release does not change. The files
the copies come from are unchanged in `8db3f8614`, the coupon archive base,
which contains `d7ef083f` and the later changes from `staging`.
The test does not run that build. Over two lessons, a propose-mode key holding
`shop:catalog:read`, `shop:catalog:write`, `shop:courses:read` and
`shop:courses:write`, and a `lesson.update` and a `lesson.update-content`
proposal stored by this release's submission, its assertions show:

- this release stores both as pending, with their lesson targets and no
  group; the copied registry knows `lesson.update` but not
  `lesson.update-content`, and the copied applicability check finds the
  rename applicable and gives the content proposal the note "This release does
  not know the operation "lesson.update-content", so the proposal cannot be
  applied; nothing was changed";
- the copied single decision, given a rejection by the owner or a withdrawal
  by its key, returns that transition for the pending content proposal and
  writes no row: it is handed only an id generator and a clock, and both
  lessons keep their name and content;
- the copied approval outcome, run over a fake proposal transaction, returns
  `stale` with that note, reaches nothing in the transaction scope and leaves
  both lessons as they were;
- the copied target label request asks for the label of the lesson for the
  rename and for no label for the content proposal.

The owner facts of that build differ from this release's only in that label
request. The approval use-case around the outcome step, the rest of the owner
facts, the projection into the owner view, the owner list query and the owner
panel of that build are not copied, and no repository statement runs. Before
such a rollback, count the pending lesson content proposals:

```sql
select count(*) from change_proposals where status = 'pending'
  and operation = 'lesson.update-content'
  and expires_at > to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
```

Rolling back to `4ad633d9b`, the lesson content base before
[lesson duration and preview proposals](#lesson-duration-and-preview-flag),
requires no migration step: the database keeps what it has.
`scripts/change-proposal-lesson-flags-rollback-0d86bb1d.test.ts` holds
literal copies from `0d86bb1d` of its target kind list and operation registry
with its applicability check and unknown-operation note, its decision on a
single pending proposal, the outcome step of its approval
(`applyLockedProposal`, with stand-ins for the helpers that an unknown
operation never reaches), the target label request of its owner facts and
the operation marker of its owner CLI. The stored proposal reader, the
expiry check and the other helpers the copies call are this release's, whose
code this release does not change. The files the copies come from are
unchanged between `0d86bb1d` and `4ad633d9b`. The test does not run either
build. Over three lessons placed by a public course, a propose-mode key holding
`shop:courses:read` and `shop:courses:write`, and a `lesson.update`, a
`lesson.set-duration` and a `lesson.set-preview` proposal stored by this
release's submission, its assertions show:

- this release stores all three as pending, with their lesson targets and
  no group; the copied registry knows `lesson.update` but neither
  `lesson.set-duration` nor `lesson.set-preview`, and the copied
  applicability check finds the rename applicable and gives each flag
  proposal the note "This release does not know the operation "<operation>",
  so the proposal cannot be applied; nothing was changed";
- the copied marker of the owner CLI is `(unknown to this version, cannot be
  applied)` for each flag proposal and none for the rename;
- the copied single decision, given a rejection by the owner or a withdrawal
  by its key, returns that transition for each pending flag proposal and
  writes no row: it is handed only an id generator and a clock, and the
  lessons keep their name, duration and flag;
- the copied approval outcome, run over a fake proposal transaction, returns
  `stale` with that note for each, reaches nothing in the transaction scope
  and leaves the lessons as they were;
- the copied target label request asks for the label of the lesson for the
  rename and for no label for either flag proposal.

That build's owner panel shows "Change of an unknown kind", which can only
be rejected, and a group that holds one of these proposals can only be
rejected as a whole; these statements come from reading that build's code,
and its panel, its group approval, the approval use-case around the outcome
step, the projection into the owner view and the owner list query are not
copied, and no repository statement runs. Before such a rollback, count the
pending lesson duration and preview proposals:

```sql
select count(*) from change_proposals where status = 'pending'
  and operation in ('lesson.set-duration', 'lesson.set-preview')
  and expires_at > to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
```

Rolling back to `edaddf8b5`, the lesson flags base before
[course description proposals](#course-description), requires no migration
step: the database keeps what it has.
`scripts/change-proposal-course-description-rollback-61313d8d.test.ts` holds
literal copies from `61313d8d` of its course update input schema with the
declarations it uses, its dispatch between a rename and a reach item, its
reach and rename readers of the owner list, its decision on a single pending
proposal, its check of the operation an approval runs and the outcome step of
its approval (`applyLockedProposal`). The files these copies come from are
unchanged between `61313d8d` and `edaddf8b5`. The stored proposal reader,
the applicability check and the other helpers the copies call are this
release's, and match those builds for an input outside a group. The test does
not run either build. Over a public course, a propose-mode key holding
`shop:courses:read` and `shop:courses:write`, a rename and two description
proposals, one setting a text with a line break and one removing the
description, stored by this release's submission, its assertions show:

- this release stores all three as pending `course.update` proposals of the
  course, with no group; `course.update` is an operation that build knows,
  so no row carries a note that names an unknown operation;
- the copied strict schema accepts the stored rename and refuses each stored
  description input, and the copied dispatch sends each to the rename, which
  refuses it with "Invalid course rename";
- the copied approval outcome, run over a fake proposal transaction, returns
  `stale` without a note for each description proposal, reaches nothing in
  the transaction scope and leaves the course as it was;
- the copied single decision, given a rejection by the owner or a withdrawal
  by its key, returns that transition for each pending description proposal,
  and the course keeps its description;
- the copied readers of the owner list give the rename its rename review and
  no reach mark, and give a description proposal neither.

So that build ends an approved description proposal `stale` with no note and
writes nothing, and the owner can still reject one and its key withdraw it.
Its panel, its CLI, its group approval, the approval use-case around the
outcome step, the projection into the owner view and the owner list query are
not copied, and no repository statement runs. Before such a rollback, count
the pending course description proposals:

```sql
select count(*) from change_proposals where status = 'pending'
  and operation = 'course.update' and input ? 'description'
  and expires_at > to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
```

## Route classes

Every shop route that writes declares one class for a propose-mode key in
`apps/server/src/shop-machine-auth.ts`; the server refuses to start when a
shop write route declares none, and a test pins the class of every registered
shop route. A read route may declare the class `refuse` as well. A direct-mode
key is unaffected on every route except the twelve course write routes and the
coupon create and archive routes, which refuse it with `403` before any
handler runs, and the two
[purchase-smoke routes](shop-management-keys.md#purchase-smoke-purpose),
which refuse every key without that purpose; the server also refuses to start
when a route that needs `shop:courses:write` or `shop:coupons:write`, which a
direct-mode key cannot hold, lacks that refusal.

| Class | Routes | A propose-mode key gets |
|---|---|---|
| `proposal` | the thirty-three write routes above | `202` with a receipt; the live handler never runs |
| `direct` | branding and product cover image upload and completion; download file upload, completion, copy and discard (`POST /api/m2m/shop/downloads/upload`, `…/complete`, `…/copy`, `DELETE /api/m2m/shop/downloads/staged/:id`) | the handler runs; an image stays private until approval ([Images](#images)), and a staged file stays private and reaches buyers only through an approved proposal ([Download files](#download-files)) |
| `refuse`, reason `not-in-release` | product gallery image upload and completion | `403 forbidden` |
| `refuse`, reason `secret` | every other integration write route: the secret routes, Stripe configuration and probe, storage configuration and the ShipX configuration | `403 forbidden` |
| `refuse`, reason `side-effect` | order fulfilment and carrier shipment routes | `403 forbidden` |
| `proposal-management` | `/api/m2m/shop/proposals` routes | the key's own proposals; a direct-mode key gets `403` |
| `purchase-smoke` | `POST /api/m2m/shop/purchase-smoke/checkouts` and `GET /api/m2m/shop/purchase-smoke/checkouts/:reference/result` | `403 forbidden`: the route is outside the key purpose |

Reads (`GET`) behave as before for both modes: the staged download file list
(`GET /api/m2m/shop/downloads/staged`) lists the calling key's own staged
files, a product's file list
(`GET /api/m2m/shop/products/:productId/downloads`) is an ordinary read, and
the narrow sender read (`GET /api/m2m/shop/integrations/shipx/sender`) answers
only a key holding `integration:settings:read`. Among shop key scopes only the
propose-mode `shop:integrations:write` puts that capability on a key; the owner
role lists it so that the key's intersection with its issuing owner keeps it,
and no owner-session route uses the narrow read.
The order on a write route is
unchanged: authenticate the key and its issuer, apply the rate limit and the
scope, write the key history `request` row, then dispatch by class. A proposal
therefore leaves a `request` row in the [key history](shop-management-keys.md#key-history)
like any other keyed write.

## Receipts

The `202` answer of a proposal route, and every key-side read, carries the
key receipt:

```json
{
  "ok": true,
  "data": {
    "outcome": "proposed",
    "proposal": {
      "id": "…",
      "status": "pending",
      "operation": "product.update",
      "target": { "kind": "product", "id": "…" },
      "groupId": null,
      "createdAt": "2026-11-20T10:00:00.000Z",
      "expiresAt": "2026-12-20T10:00:00.000Z",
      "input": { "id": "…", "title": "Second edition" },
      "decisionNote": null,
      "appliedResourceId": null,
      "failureCode": null
    }
  }
}
```

After an approval, `appliedResourceId` names the created or changed resource
(the new product of a `product.create`, the new price of a `price.create`, the
new sales link of a `sales-link.create`, the attached file of a `download.add`
or `download.replace`, whose id is the staged file's id, the product of a
`download.remove` or a `product.set-access`, the course of a
`course.create`, `course.update`, `course.archive` or `course.restore`, the
new lesson of a `lesson.create`, the new module of a `module.create`, and the
renamed lesson or module of a `lesson.update` or `module.update`, and the
lesson of a `lesson.update-content`, also when its approval changed nothing, or
of a `lesson.set-duration` or `lesson.set-preview`; `null`
for a settings change and a sender
change), so the key can name it in a
follow-up proposal. The key already reads that family, so
the id tells it nothing its read scope does not. A receipt never contains the
effect, a before value, a live label or the deciding account. Whether a proposal is accepted or refused still depends on
live state (a stock adjustment below zero is refused, a large before value
can hit the effect limit), which is why a write scope always comes with its
read scope: a settings write or proposal that introduces an unlocking coupon id
not already stored on the delivery option with the same id requires
`coupon:catalog:read`; without it, a pair absent on the first read is refused before any coupon
lookup, identically for an own, missing or foreign id. Existing stored ids
may be retained on that same option or removed without that capability.
Retention is checked again under the settings lock, after earlier items of
the same group; a direct settings write may by then have verified ownership
of an id it retained at first. A propose-mode key otherwise
learns nothing from a refused or accepted proposal that it could not read with
its read scope, except for product access lists (below) and three refusals of a course key: the refusal of a change of
nothing tells whether a proposed sales address equals the stored one or
whether one is stored, the refusal of an archive tells that at least one
product names the course, and the refusal of an opening tells that the stored
sales address fails the rule for a proposed one; none returns the address, a
product id, title or count ([Course reach](#course-reach)). The refusals of a
lesson or module rename are listed under
[Lesson and module renames](#lesson-and-module-renames). For that reason the
submission of a product access list does not check its courses, modules and
lessons; the approval does (see [What the key learns](#product-access)). The owner view is
separate and complete: it
adds the effect, the proposing key's name, id, issuer and state (`active`,
`expired`, `revoked`, `purged`), the issuer's state, a live label of the
target, the decision with the deciding account and the event history (see
[Owner view](#owner-view)).

The typed client returns a discriminated result for the eleven catalogue
mutations (`setProductAccess` included), for `createSalesLink`, `updateSalesLink`, `deleteSalesLink` and
`updateSettings`, for `addProductDownload`, `replaceProductDownload` and
`removeProductDownload`, and for `setShipxSender`: `{ outcome: 'applied', product }` (or `price`,
`stock`, `salesLink`, `settings`, `asset`, `deleted`, `sender`) for a direct-mode key,
except `setProductAccess`, which no direct-mode scope grants and which answers
such a key `403`, and `{ outcome: 'proposed', proposal }` for a propose-mode key;
`isProposedChange(value)` narrows it. `proposeCourse`, `proposeCourseRename`,
`proposeCourseUpdate`, `proposeCourseArchive`, `proposeCourseRestore`,
`proposeLesson`, `proposeModule`, `proposeLessonRename` and
`proposeModuleRename` never
apply: each resolves to a `Result` whose
`value` on success is `{ outcome: 'proposed', proposal, group? }`, `group`
being the group receipt of a grouped submission; each of them that takes an
id in its path (`proposeCourseRename`, `proposeCourseUpdate`,
`proposeCourseArchive`, `proposeCourseRestore`, `proposeLessonRename` and
`proposeModuleRename`) answers an id that breaks the id rule of the course
read routes, or that is `.` or `..`, with a `validation` error and sends no
request ([Course write routes](shop-management-keys.md#course-write-routes)). The
keyed CLI commands (`shop products|prices|stock …`, `shop settings set`,
`shop sales-links create|update|delete`, `shop files upload|copy|remove`,
`shop integrations shipx sender set`, `shop courses create|rename|update|archive|restore`,
`shop lessons create|rename`, `shop modules create|rename`)
print the receipt and exit `0` on a `202`.

## Routes

Key side, any scope of a propose-mode key:

| Route | Answer |
|---|---|
| `GET /api/m2m/shop/proposals?status=&groupId=&cursor=&limit=` | `{ proposals: receipt[], nextCursor }`, newest first, this key's proposals only |
| `GET /api/m2m/shop/proposals/:id` | `{ proposal: receipt }`; another key's proposal is `404` |
| `POST /api/m2m/shop/proposals/:id/withdraw` | `{ proposal: receipt }` with status `withdrawn`; a settled proposal is `409` |

Owner session only (the verified owner in their own session: not while viewing
as a member, not an admin, never with an API key):

| Route | Answer |
|---|---|
| `GET /api/change-proposals?status=&groupId=&cursor=&limit=` | `{ proposals: ownerView[], nextCursor, hasMore }`, newest first |
| `GET /api/change-proposals/summary` | `{ pending, pendingGroups, hasProposals }`: the pending, unexpired proposals of the workspace (grouped items included), the groups they belong to, and whether the workspace holds any proposal at all, whatever its status |
| `GET /api/change-proposals/:id` | `{ proposal: ownerView + events }` |
| `POST /api/change-proposals/:id/approve` with `{}` | `{ proposal: ownerView }` with status `applied`, `stale` or `failed`; a settled or expired proposal is `409` |
| `POST /api/change-proposals/:id/reject` with `{ "note"?: string }` | `{ proposal: ownerView }` with status `rejected`; a settled proposal is `409` |
| `GET /api/change-proposals/:id/files/:fileId` | `{ download: { url, expiresAt, fileName, sizeBytes } }`: a 60-second signed download of a file the pending proposal attaches ([Download files](#download-files)) |

`status` is one of the statuses below or `decided`, which keeps every
proposal that is no longer waiting for the owner (any status but `pending`,
an expired one included); `groupId` keeps only the items of one
[group](#groups), `limit` is 1–100 (default 50) and `cursor` is the id of the
last proposal of the previous page. `hasMore` says whether a next page exists
(`nextCursor` is then its cursor); the server reads one row past the page to
know it. A page also ends early once the stored inputs and effects of its
proposals and, on the owner list, the
[text views](#text-view-of-a-new-html-block) it carries, counted as the UTF-8
bytes of their JSON, pass 4 MiB: the
proposal that passes the budget is the last one on the page and, when
proposals follow it, `nextCursor` is its id, `hasMore` is `true` and the next
page continues after it. Every
proposal on a page carries its whole input and effect, and a group's detail
(`GET /api/change-proposals/groups/:id`) always carries the complete effects
of its items. The key-side list takes the same `status` values. A proposal of
another workspace is `404`.
The group routes are listed under [Groups](#groups).

CLI: the owner runs `proposals list [--status] [--group] [--cursor] [--limit]`,
`proposals show <id>`, `proposals approve <id>`,
`proposals reject <id> [--note <text>]`,
`proposals file <id> <file id> --out <path> [--force]` and
`proposals group show|approve|reject <id>`; the key runs
`shop proposals list|show|withdraw` and `shop proposals group create|show|withdraw`
with the key in the environment variable named by `--api-key-env` (default
`TOGETHER_SHOP_KEY`), and adds `--group <id>` to any proposing command except
`shop coupons create` and `shop coupons archive`.

## Owner view

Every owner list item, proposal and group item carries what a card needs, so
the panel reads one page and makes no further call per item:

| Field | Meaning |
|---|---|
| `operation`, `target` | what the proposal changes, with the target kind and id (a `$proposal:` reference inside a group) |
| `targetLabel` | the target's title read from live state at read time: the product title, the product title of a price, the sales link title, the course name; for a creation, the created resource once applied (for an applied `price.create`, the product of the created price, also when the product was a `$proposal:` reference in a group); `null` when the target does not exist (yet), always `null` for a settings change, which the page names in the viewer's language, and always `null` for a `lesson.create` or `module.create`, whose history line, once such an item is applied, names what was created by the name or title in its input, and always `null` for a coupon |
| `targetPrice` | for a price target, and for an applied `price.create`, the live terms of that price as data: `kind`, `interval`, `intervalCount`, `amountCents`, `currency`, so a card tells a monthly from a yearly price of the same product; `null` otherwise |
| `effect`, `input` | the stored before/after and command |
| `groupId`, `groupTitle`, `groupPosition` | the group, when the proposal belongs to one |
| `proposedBy` | `keyId`, `keyName`, `keyState`, `issuerUserId`, `issuerEmail`, `issuerIsVerifiedOwner` (whether that account is still a verified owner of the workspace, the check a key request makes) and `issuerIsFormerTeamMember` |
| `createdAt`, `expiresAt`, `status` | the times and the derived status |
| `decidedAt`, `decidedByUserId`, `decidedByEmail`, `decidedByIsFormerTeamMember`, `decisionNote`, `failureCode`, `failureMessage`, `appliedResourceId` | the decision of a settled proposal |
| `accessLabels` | only on a `product.set-access`, a `product.create` with stored grants and on a [reach proposal](#course-reach) whose effect records the preview lessons of its course, absent on every other proposal: `{ courses, modules, lessons, archivedCourses? }`; the first three are each a list of `{ id, title }`, read from live state at read time: for a `product.set-access`, for every course, module (named in `moduleIds` or `excludedModuleIds`) and lesson id of the access lists before and after; for a `product.create`, the ids in its initial list; for a reach proposal, no course, the modules placed in the course as the effect records them (none for a `course.archive` or a `course.update` that names `salesUrl` but not `publiclyVisible`, which record no modules) and its preview lessons as the effect records them; `title` is `null` for an id that no longer names a course, module or lesson of the workspace; `archivedCourses`, present only when one is, lists the ids of the archived courses of either access list ([Product access](#product-access)) |
| `targetCourse` | only on a proposal whose target is a course that exists when the view is read (for an applied `course.create`, or an applied `course.update` of a course its group created, a rename or a reach item, the created course), absent on every other proposal, a pending creation included: `{ publiclyVisible, archived }` of that course, read at read time for display only ([Courses](#courses)) |
| `scopeProducts` | only on a `coupon.create`, absent on every other proposal: for a coupon whose effect records a product scope, `[{ id, title }]` for every product id of that scope in code-unit order of the ids, with the product title read from live state at read time, `null` for an id that no longer names a product of the workspace; `[]` for a coupon of every product and for an effect that cannot be read as a new coupon ([Coupons](#coupons)) |
| `proposedFiles` | only on a `download.add` or `download.replace`, absent on every other proposal: `[{ id, available, copiedFrom }]` for the staged file it attaches, read at read time: `available` says whether the proposal still holds that staged file, and `copiedFrom` is `{ productId, productTitle, versionNumber }` for a server-side copy (`productTitle` `null` when that product is gone), `null` for an upload or once the staged file is gone ([Download files](#download-files)) |

`proposedFiles` is a key that a panel page or a CLI built from a release
without download file proposals, such as `8141fd15`, does not know, and those
clients parse these answers with a strict
schema: once a file proposal exists, a list page that holds it, its show and
the group that holds it fail to parse there. A panel tab loaded before the
deploy shows its error state until it is reloaded, and an earlier CLI reports
the parse failure until it is updated; the server and the stored data are not
affected. This is accepted and not worked around
([Rolling back](#download-files) under Download files). `accessLabels` is such
a key too for a release without `product.set-access` proposals, such as
`8141fd15`, with the same consequence once a `product.set-access` proposal
exists ([Product access](#product-access)), and `scopeProducts` is such a key
for a release without coupon proposals, such as `1bcd3dfd`, once a
`coupon.create` proposal exists ([Coupons](#coupons)).

An e-mail (`issuerEmail`, `decidedByEmail`) is returned only for an account
that still holds a staff grant in this workspace, direct or derived from the
organisation that manages it. For any other account, a removed team member or
a deleted account, the e-mail is `null` and `issuerIsFormerTeamMember` or
`decidedByIsFormerTeamMember` is `true`, so the page can say "former team
member" without disclosing the address. The reader of those accounts returns
only accounts that hold such a grant, and the owner view checks the grant
again. Ownership follows the same effective grant as the owner session: an
owner derived from the organisation counts as an owner. The accounts and grants of every person on a page are read in one
query, whatever the page size.

The group owner view carries the same `issuerEmail`, `issuerIsVerifiedOwner`
and `issuerIsFormerTeamMember` on its `proposedBy`. The label and the price
are for display only: approval never reads them, and they can differ from the
effect's "before" when the live state moved, which is exactly what a stale
approval reports. None of these fields is ever part of a key receipt.

**Owner notification.** When a propose-mode key submits a proposal, every
owner of the workspace gets an in-app notification of kind `change-proposal`:
the direct owners and the owners derived from the active organisation that
manages the workspace, by the same effective grant the owner session checks.
Its payload carries its own typed field, `changeProposal: { keyName, groupId,
groupTitle }`, with the key name and, for a group, the group id and title. The
community fields repeat them, the key name in `authorDisplay` and the group in
`contextId` and `snippet`, because the release before the typed field reads
only those (Rolling back under [Images](#images)). A notification stored before
the typed field existed has only the community fields;
`changeProposalNotificationFacts` in `core/domain` reads the typed field when
it is there and the community fields otherwise, so such a notification stays
readable. There is at most one unread notification per
owner and key: the notification's source key is `change-proposal:<key id>`,
and the unique source key per recipient makes the insert atomic, so a second
proposal while it is unread adds nothing; once the owner read it, the next
proposal makes it unread again with the new time and a new notification id.
The new id makes every occurrence its own: a late "mark read" of the earlier
occurrence (from another tab or device) finds no row and cannot clear the new
one. A group makes a read notification unread again only when its first item
is stored, never for later items.

Every stored proposal, every group item included, sends each owner a realtime
event of kind `change-proposal`, also when nothing was written because the
owner's notification for that key is still unread (or, for a later group item,
already read): the event then names that existing notification, which stays as
it is. So an open panel refreshes its badge, its list and a group card for
every new proposal without a second unread notification. The notification
stream's `notification` frame carries the id and the kind, live and on a
`Last-Event-ID` replay (`{"id":"…","kind":"change-proposal"}`), so the page
can refresh its pending count on that kind alone.

It is written right after the proposal committed, not in the proposal
transaction, in one short transaction of its own that looks up the owners and
writes or reads their notifications. That transaction keeps a
transaction-local `lock_timeout` and `statement_timeout` of 500 ms (the
`notificationMs` bound, injectable like the other proposal bounds) on each of
its statements. The key's `202` waits for the notification at most that bound
in all, the wait for a database connection included: past it, the submission
logs that the notification passed its deadline and answers, and the bell entry
is not signalled live (no realtime event is published for it). The entry is
not dropped: the notification transaction is not cancelled, its own bounds end
it soon after, and when its write completes the entry appears on the owner's
next bell refresh. A bound that runs out
inside the transaction rolls the notification back and is logged; a failure to
write it is logged too, also when it comes after the deadline. None of these
ever fails or changes the submission, which always answers its committed
receipt. No migration is needed: the kind lives in the existing text
column, the typed field in the existing JSON payload column, and the existing
unique index carries the de-duplication.

## Owner panel

The workspace owner reviews and decides proposals on one page,
`/panel/proposals`, reached from **Proposals** on **Overview** when the
[summary](#routes) reports `pending > 0`. Its badge shows the number of pending
changes. Owner-only links on **Integrations** and **Settings**, the **command palette**,
and the bell notification of kind `change-proposal` also reach this page,
whether or not proposals are pending. The address always works for the owner.
There is no separate proposals sidebar entry or browser-memory visibility rule.
An admin never sees these links; one who opens the address sees an "owner only"
page, and the panel never sends them the owner routes. When the notification
stream delivers a `notification` frame of kind `change-proposal`, the panel
refreshes the pending summary and the proposal lists, so the Overview link
appears when the first pending proposal arrives. When the stream is unavailable
and the bell falls back to polling, the summary is polled at the same 30-second
interval, and a change in its counts refreshes the proposal lists.

The page follows the server's gate. An owner whose e-mail is not verified sees
"verify your e-mail to decide" with a link to the account page, and an owner
viewing the community as a member sees "leave the member view"; neither gets a
Retry that cannot succeed, and no new summary is requested for either. The
Integrations, Settings and command palette entry points remain available to
owners.

**Waiting for you** lists the pending proposals oldest first: one card per
group and one card per single proposal. A card names the change in plain words
("New product", "Stock: add or remove pieces", "Shop settings"), the live label
of what it touches, the proposing key, when it was proposed and when it
expires, and a warning line when the key is revoked, purged or expired, when
the account that issued it is no longer a verified owner, or when that account
is no longer on the team. A price target says which price it is, from the
structured price facts ("Studio Club: PLN 49.00 per month"), on the card, in the
confirmation and in history. A target that no longer exists says so; "not
created yet" is kept for a target that is still to be created or is a
reference inside a group. A group title is the key's text: it is shown under a
line that attributes it to the key and never appears in a sentence the
application speaks in its own voice (the headings, the confirmation, the
settled notice, history), which use the count and fixed wording instead.
Every piece of text written by a key or a person that the page shows (the group
title, the key name, product titles and references inside sentences, a stock
reason, a decision comment, field values) sits in its own `<bdi>` element, so
quotes or right-to-left control characters in it cannot reorder the sentence
around it.

Every changed field of an existing record is one row with a readable label and
the value now and after approval, stacked under the label on narrow screens;
the rows share the component of the course version preview. A new record (a new
product, sales link or price) is one framed definition list under a single
caption, "Will be created with:", with label and value side by side on wide
screens and stacked on narrow ones; a new price shows its terms there as one
line ("PLN 490.00 per year"), on its own card and as a group step; a deleted
record shows only the current value. Money is formatted with its currency, booleans as words, lists as
lists, and every enumerated value (product type, visibility, sales channel,
delivery method, parcel size, price kind and interval, VAT rate and mode,
exemption basis, invoicing provider, KSeF submission mode, invoicing scope,
default language) by the label the products, prices and settings screens use;
an unknown value falls back to its raw text. Long text is collapsed behind
"Show more", except when the collapsed beginnings of the two sides are the
same, where it starts expanded so the difference is visible. An empty value
says so. A stock adjustment shows the delta ("+50 pieces"), its reason (a
return is named as such) and the balance on hand now as context, never a final
balance. An image address is shown as an image only when it is a same-origin
public asset path (`/api/public/assets/…`); any other address is text, and an
image that fails to load is replaced by its address and a "could not be shown"
note. The image a pending proposal proposes under its digest is the exception:
it is loaded only through the owner preview, and an SVG is offered as a
download instead (see [Images](#images)). Inside a group, a `$proposal:` reference is shown as "the product from
step 1" with that step's title. A field the page does not know is shown with
its raw name and its value as text. A proposal the page cannot apply (an
operation it does not know, or a target kind it does not know or that is not
the one its operation changes) has the title "Change of an unknown kind", shows
its operation and its target kind as stored ("Technical name: …", "Technical
item kind: …") and cannot be approved from the page. A pending single proposal
of that kind carries the notice "This version of the app cannot apply this kind
of change, so it can only be rejected here."; a step of an open group carries
"…, so this group can only be rejected as a whole.", and the group's approve
button stays disabled while **Reject group** stays available. A target kind
the page does not know takes the place of the target's name as "Unknown kind
of item: …". In **History** such a proposal has the same title, and its
expanded details show the two technical lines without the notice. A
content-addressed image address (`/api/public/assets/<kind>/<sha256>.<ext>`)
that this version does not read as a proposal image (a kind it does not know,
or an extension its kind does not accept) is shown as text with the note "This
image is not available in this version of the app." and never loaded. Every
operation the server can store and apply has its own
title and is approved from the page, the three download file operations
included ("New download file", "New version of a download file", "Remove a
download file"); their file rows, download and confirmation are described under
[Download files](#download-files). A change of what a product grants ("What a
product grants") shows its two access lists in words; its row and confirmation
are described under [Product access](#product-access). A change of the InPost
sender ("InPost sender") has its own review, described under
[InPost sender review](#inpost-sender-review). A new course ("New course") and
a rename ("New course name") have their own review, described under
[Course review](#course-review). A reach proposal ("Course change" with a
visibility or a sales address, "Archive course", "Restore course") shows its
changed entries and its review sentences ([Course reach](#course-reach)).

A single proposal has **Approve** and **Reject**; a group has **Approve all N
changes** ("Approve the change" for a group of one) and **Reject group**.
Approve asks for one confirmation that repeats what will happen, built from
the same data as the card: the target and the essence ("Creator Workbook
(print): 50 pieces will be added to stock.", "The product “Field Guide (print)”
will be published.", "3 fields of “Field Guide (print)” will change.", "Stock of
“Field Guide (print)” will be tracked from now on, starting at 40 pieces on
hand, with the low-stock alert level at 5."). "Nothing else changes." follows
only a sentence that names every changed field of the proposal; when the
sentence leaves fields unnamed, the confirmation says how many other fields
change instead ("2 other fields will change too."). A group's confirmation
reads "All 5 changes will be applied together, or none.". When the proposal,
or any item of the group, carries a proposed image under its digest (the
images the card loads through the owner preview), the confirmation adds one
more sentence, counted per distinct image: approving makes the proposed image
public at the address shown unless it is public there already, and if it no
longer exists nothing is changed (for a group: none of the changes is applied); a coupon proposal never adds it ([Coupon archive](#coupon-archive)). A file proposal, alone or as a group
item, adds the sentences described under [Download files](#download-files),
and a product access proposal, alone or as a group item, the sentence described
under [Product access](#product-access). A sender proposal has its own sentences,
described under [InPost sender review](#inpost-sender-review), and so have a
new course and a rename ([Course review](#course-review)), and a
[reach proposal](#course-reach).
Reject opens a
dialog with an optional comment that is shown to the proposer.

The group card reads the group itself (`GET /api/change-proposals/groups/:id`).
When the approve dialog opens, the card saves the ordered item ids rendered at
that moment (by position, whatever order the server served them in) and the
approval sends exactly that saved list. While the group is refetching, the
confirm button is disabled. Whenever a refetch (window focus, a list refresh, a
realtime notification) changes the id list compared with what the owner last
acknowledged, the dialog closes and approving needs a fresh click. The card
says "this group changed in the meantime and nothing was applied" when a
dialog was open or the server answered that the items changed (nothing is
applied then), and only "this group changed while you were looking at it" when
no dialog was open, since nothing was attempted. An open dialog also closes
when a refetch shows the group is no longer open (expired, withdrawn or
decided elsewhere); the card then shows that status without the buttons, and
its items as in **History**: without the owner preview of a proposed image,
the download of a proposed file or the notes of a pending access list. A single
proposal needs no such step: its effect is fixed when it is proposed, so a
refetch cannot change what the owner approves.

While a request runs the buttons are disabled, and a busy answer (`503`) tells
the owner to try again in a moment without changing anything. After a decision
a toast reports the outcome and the lists refresh; a `stale` or `failed`
approval stays on the page as an explained notice until it is dismissed, and
the proposal moves to **History**. A `stale` approval is explained as "the
shop changed; the proposer can send it again", except when an item that
attaches an image ended stale because the image is no longer available: the
panel then reads that item's events (a single proposal reads them again from
the server; a group takes them from the items of its approval answer) and,
finding the note code `image_unavailable`, says that the proposed image is no
longer available, nothing was changed, and it has to be uploaded and proposed
again. An item that attaches a file is read the same way for the note code
`file_unavailable` ([Download files](#download-files)). When a single
proposal's events cannot be read, the notice says neutrally that nothing was
applied because the shop changed or a proposed image or file is no longer
available, and that its history shows which. A history row of a `stale`
proposal that attaches an image or a file reads its events the same way and
gives that neutral explanation until they have been read, also when they
cannot be. A `failed` approval, in the
notice and in its history row, says that the shop refused the change and
nothing was applied, followed by the reason. The refusals of a product access
list (a course gone or archived, a module or lesson gone or no longer part of
the course named with it) and of a file change (a product without downloadable
files, a file to be replaced or removed that is gone or not ready, a product
already holding as many files as it can) are worded in the page's language
(`CHANGE_PROPOSAL_REFUSALS` in `core/domain/change-proposal-refusals.ts`); any
other refusal of those operations shows the sentence without a reason, and the
refusal of another operation still shows the server's wording. "Show more proposals" appends the next page
to the same list (settled notices and open dialogs stay) and moves focus to the
first new card. The full-page error appears only when nothing has loaded yet: a
next page that fails keeps the list and shows an inline error with a Retry of
that page, and a background refresh that fails keeps the list, the open dialog
and the notices as they were.

**History** asks the server for the `decided` proposals, 50 per page, with
their status, who decided and when (or "a former team member"), the decision
comment and, on expand, the same field rows and the event timeline; a `stale`
proposal that attaches an image reads its events too and, when the note code
is `image_unavailable`, shows the image line above in the row, labels its
status "Not applied: image no longer available" instead of "the shop changed",
and its timeline entry "Not applied: the proposed image was no longer
available" without repeating the line or showing the note code; the other
items of its group keep the generic label; a proposal that attaches a file is
labelled the same way for `file_unavailable` ([Download files](#download-files)). A
`stale` proposal the page cannot apply reads its events as well: when its
`stale` event carries the note this release records for that proposal, its
status reads "Not applied: not supported by this version", its explanation
"This version of the app cannot apply this kind of change, so nothing was
applied." and its timeline entry "Not applied: this version of the app cannot
apply it"; until its events are read, when they cannot be, or when the note is
another one, and for every other `stale` item of a group that holds such a
proposal on the same page, the status and the timeline entry read "Not
applied" and the explanation "Nothing was applied.", so none of these rows
says that the shop changed. An empty
page shows the empty state, and "Show details" sits on the title row. Nothing
on the page updates live data optimistically: every change on screen comes
from a server answer. Headings inside cards follow the page outline without
skipped levels, and the application sets `<html lang>` to the active language.

The page is in Storybook as `Pages/PanelProposals` (a group of five items, a
stock delta and a settings change) and `Pages/PanelProposalsHistory`, and its
field rows as `Panel/ProposalChanges`, including a proposed image (loaded and
failed, in English and Polish) and a proposed SVG awaiting approval. Storybook
serves a small cover image at the same-origin asset path the fixtures use; it
has no owner preview route, so its fixture API answers the owner preview
address of two known story digests itself, with a small inline image for the
loaded story and an unreadable one for the failed story. File proposals are in
`Panel/ProposalChanges` too (an uploaded file, a copied file, a new version, a
removal that leaves an earlier version current, a removal of the product's only
file and the gone state of **Download file**, each in English and Polish),
in `Pages/PanelProposalFiles` (a group that creates a digital product, adds its
file, adds a price and publishes it, next to a single file proposal; English on
desktop and mobile, Polish on desktop) and in `Pages/PanelProposalFilesHistory`
(an approval that ended stale because its file was no longer available, with
its timeline open). Storybook has no owner link route: its fixture API answers
the link of the gone story's file with `404`, and the link of any other story
file fails, so its row says the download could not be started. Product access
proposals are in `Panel/ProposalChanges` as well (a list that grants a course
without one module, a module and two lessons; a list that names an archived
course, a course and a lesson that no longer exist; a list that lifts the
exclusion of a module; and a list cleared to nothing,
each in English and Polish), and in `Pages/PanelProposalAccess` (those four
next to a group that creates a product and sets what it grants, and sets what
an existing product grants; English and Polish, desktop and mobile). InPost
sender proposals are in `Panel/ProposalChanges` too (a first sender, a phone
change, a removal and a stored sender that could not be read, each in English
and Polish) and in `Pages/PanelProposalSender` (a group with a settings change,
a sender change and a publication next to those four single proposals; English
and Polish, desktop and mobile, and the group's confirmation open in English and
Polish). Course proposals are in `Pages/PanelProposalCourses` (a group that
creates a course and a product that grants it, next to a new course, a rename
and a rename of a public course; English and Polish, desktop and mobile, and
the group's confirmation open in English and Polish). These stories have no
committed golden.

### InPost sender review

A `shipx.set-sender` proposal is titled "InPost sender" on its card, as a group
step and in history, and has no target line. Its card shows all eight sender
fields (name, company, e-mail, phone, street, building number, city and post
code), each as one row with the value now and after approval, and the heading
of each row names the field and its state in a word: unchanged, set, changed or
removed. A row whose state is not unchanged is also highlighted, but the word
carries the state. A missing value reads "— empty —" and a missing company "— no
company —". Every value is literal text in its own `<bdi>` element: no value is
read as a date, a reference or an image. The digest and the state of the stored
value are not shown as rows. The rows are built only from the stored proposal
(`shipxSenderReview` over its input and effect); the page reads no live sender to
show them. When the stored sender could not be read when the key proposed the
change, a warning says so, every row is marked "replaced" and its value now
reads "— could not be read —"; while the proposal is pending, the warning adds
that approving replaces it with the values after approval. A line under the rows
says that the sandbox and the production connection use the same sender and
that the InPost credentials are not part of the change. An effect field outside
the sender review, which the server does not store for this operation, would be
shown as a generic row after it. A group shows the rows in the sender's step;
a group holds at most one sender item.

The confirmation names the changed fields ("The InPost sender will change:
Phone."), the whole new sender when none was stored ("The InPost sender will be
set to …" with the name, the company when it is set, the e-mail, the phone, the
street and building number, the post code and the city, each value in its own
`<bdi>` element), the whole new sender in a sentence of its own when it replaces
a stored sender that could not be read ("The stored InPost sender, which could
not be read, will be replaced with …", followed by the same values), or the
removal, after which InPost uses the organization's own data. An effect without
a changed sender field, which the server refuses to store, would read "This
proposal changes none of the InPost sender values." instead of an empty list.
"Nothing else changes." follows under the rule above, since the sentence
accounts for every sender field of the effect. Further sentences say that the
change applies to every label creation that reads the sender after approval,
that a request that has already read the sender keeps it, and that an
unconfirmed attempt adopted later and a shipment already created at the carrier
are not rewritten; unless the sender is removed, they add that if the carrier
refuses the new sender, that label creation fails, and the sender has to be
corrected for label creation to succeed. A group's confirmation adds the sender
sentence, without "Nothing else changes.", and the further sentences once.

`proposals show` and `proposals group show` in the owner CLI print the same
review as text: a line `InPost sender (now -> after approval):`, then one line
per field with the value now and after approval in double quotes (`(empty)`,
`(no company)` or `(could not be read)` for a missing value) and the state in
parentheses. A control character, a bidirectional formatting character, either
Unicode line separator and a backslash in a value are printed as visible
escapes (`\u{1b}`, `\u{202e}`, `\u{2028}`, `\\`), never raw, because a stored
sender saved through the owner's configuration need not pass the proposal's
rules; a double quote inside a value is printed as `\"`, so the quotes around
each value stay unambiguous. When the stored sender could not be read, a line
says so, and while the proposal is pending it adds that approving replaces it. The digest and the
state of the stored value are not printed; any other field of the effect
follows as a generic effect line. `--json` prints the stored values unchanged.

### Course review

A `course.create` proposal is titled "New course" on its card, as a group step
and in history. While it is pending, its target line reads "Course:" with the
proposed name; once it is applied, with the live name of the created course
while that course exists.
Its card shows the new course as one framed record under "Will be created
with:", whose first row, "Course name", holds the proposed name. When the
effect creates the course private (`publiclyVisible` `false`) with an empty
module order and, where the effect holds them, not archived, with an empty
description, no image and no sales address, those fields get no row of their
own, and while the proposal is pending the record adds "It has no modules or
lessons and is not on the public course list. Staff see it in the panel at
once, and a signed-in member of this workspace who has its id can read its
name.". Otherwise every field of the effect other than the name is a row of the
record, and that sentence is not shown. A field outside those is always a row.
In a group, while the proposal is pending and a later item opens or closes
the public page of the course the step creates, the record shows "A later step
of this group changes who can see this course." instead, whatever the effect
records.

A `course.update` proposal of a name alone is titled "New course name". Its target line names
the course by its live name for a single proposal, or by the recorded name or
step reference in a group. Its "Course name" row uses "Now" and "After approval"
only for a pending single proposal whose recorded name and reach still match
what the owner view can read. A changed live name is shown separately as a
warning: approving would not apply that rename with that name. A group compares
the live name with the first recorded change to the name, not a prior description
or visibility update that leaves the name alone. Later steps retain their own
recorded before and proposed names. While the proposal is
pending, a line under the row says "Everyone who can open this course sees the
new name.", and a notice says "This course is public, so its public page shows
the new name." when the course is publicly visible and not archived, the only
case in which it has a public page, or "If this course is public and not
archived when you approve, its public page shows the new name." when that is
not known. The review takes both facts from the `publiclyVisible` and
`archived` that the effect of the rename records as they were at submission
(an approval ends `stale` when either differs at approval, see
[Courses](#courses)); only
for an effect that records neither does it fall back to the owner view's
`targetCourse`, and with no `targetCourse` for a course of the workspace either,
the second notice shows. When the effect records both and the owner view's
`targetCourse` holds a different public flag or archive state, the card shows
neither the line nor a public page notice and warns instead "This course was
made public or private, or archived or restored, after this change was
proposed. In its current state, approving would not apply this rename." In a group a rename of the name alone comes
before any reach item of its course ([Course reach](#course-reach)), so the
reach a rename records is never one an earlier item of its group set. A rename
of a course an earlier item of the group creates is reviewed by the reach its
step recorded: such a course is private, so it has neither notice.
The two recorded fields
get no row of their own; any other field of the effect follows as a generic
row.

Every course name is literal text in its own `<bdi>` element: it is not read as
a date, a reference or an image. The review is built only from the stored
proposal and the owner view (`changeProposalCourseSummary` in
`core/domain/course-proposal.ts`); the page reads no live course to show it.

The confirmation of a new course reads "A new course will be created: “Field
course”.", followed by the private sentence under the same rule as the record.
A rename reads "The course “Intro course” will be renamed “Basics course”.
Everyone who can open this course sees the new name.", followed by the public
page sentence under the same rule as the card; for a course whose public flag
or archive state differs from the recorded one, the warning of the card takes
the place of both sentences. "Nothing else changes." follows
under the rule above, so a new course whose effect holds a field the sentences
do not account for says how many other fields change instead. A group's
confirmation adds one such sentence per course item, without "Nothing else
changes.". For a rename that later items of its group follow for the same
course, one precedence decides its notes. First, when a later item opens or
closes the public page of the renamed course (a reach item that makes it
public or private, archives or restores it and so changes whether it has a
public page), the rename keeps its recorded and proposed names and adds only "A
later step of this group changes who can see this course.", in place of the
sentence about who sees the new name and the public page sentence; a later
item whose recorded effect the review cannot read counts as such an item when
it is an archive, a restore or a `course.update` that names `publiclyVisible`.
Otherwise, when the recorded effect of a later `course.update` changes the
name again (another rename, or a reach item whose effect holds a name entry
with two different sides), the rename keeps only its own recorded and proposed names and the later item carries what its own review says about the name.
Otherwise the rename keeps its sentences, also before a later item that
changes only the sales address or repeats the current name, which its effect
then does not record as a change. The confirmation of a new course that a
later item opens adds the same later-step line, and not the private sentence.
The cards follow the same precedence: each step's card keeps its recorded
name and proposed name, a rename or a new course whose page a later item opens or
closes shows the later-step line in place of its notes, and a rename that a
later item renames again shows neither the line about who sees the new name
nor the public page notice. The warning about a changed public flag or archive
state is shown for every rename it concerns. If the owner view sees a name or
reach mismatch, or an unavailable initial product grant, the confirmation
labels the consequences as conditional on the entire group succeeding. For
decided rows, history labels a name or record as applied only when it was
applied. Expanding a grouped history row reads the complete decided group for
references, even when the earlier step is on another page. Without a matching
group, the reference stays unresolved rather than being described as missing.

`proposals show` and `proposals group show` in the owner CLI print a new course
as `new course: "<name>"` and, while the proposal is pending and under the same
rule as the record, the line `private, not archived, without modules or
lessons and not on the public course list; staff see it at once, and a
signed-in member of the workspace who has its id can read its name`. They
print `course name (now -> after approval)` only for a pending single rename with
no observed name or reach mismatch. Grouped or unapplied rows use
`course name (recorded before -> proposed)` and applied rows use
`course name (recorded before -> after the change)`. While a rename is pending
and current, they print the line `the course is public, so its
public page shows the new name` or `if the course is public and not archived
when this is approved, its public page shows the new name` under the same rule
as the card; `proposals group show` follows the precedence of the card: a
pending rename or new course whose public page a later item opens or closes
prints `a later item of this group changes who can see this course` in place
of those lines, and a rename that a later item renames again prints neither
line. `proposals show` reads one proposal without the rest of its group, so
for a pending rename or new course that belongs to a group it prints neither
the private line nor a public page line, and prints `who can see this course
after approval can depend on later items of its group; read them with:
together proposals group show <group id>` instead. For a course whose public flag or archive
state differs from the recorded one, a pending rename prints `the course was
made public or private, or archived or restored, after this was proposed; in
its current state, approving would not apply this rename` instead, except when
the command reads one pending item without its group. A changed live name also
replaces the public page line for a pending single rename or a whole group.
A control
character, a bidirectional formatting character, either Unicode line separator
and a backslash in a name are printed as visible escapes (`\u001b`, `\u202e`,
`\\`), and a double quote as `\"`. Any other field of the effect follows as a
generic effect line. `--json` prints the stored values unchanged.

## Approval

The owner approves one proposal at a time. A proposal this release cannot
apply is one of an operation it does not know, or one stored with a target kind
other than the one its operation changes. The approval checks that first,
before the file checks and the image publication records that run before the
transaction: such a proposal has none of them (see [Images](#images) and
[Download files](#download-files)). The approval then runs in one database
transaction:

1. lock the proposal row while it is `pending` and unexpired, then read the
   clock again: a proposal that expired while the approval waited for the lock
   is not applied; its expiry is recorded and the answer is `409` with status
   `expired`. Unless this release cannot apply the proposal, checked again
   here, each image the proposal attaches is then taken and verified (see
   [Images](#images)), and so is each staged file it attaches (see
   [Download files](#download-files)): one that is no longer available makes
   the proposal `stale` without running anything;
2. validate the stored command again, strictly: a proposal this release cannot
   apply, or an input with a key the current validator does not know at any
   depth (a field retired since the proposal, a settings field outside the
   key's allow-list), makes the proposal `stale` without running anything and
   before any course or target lock;
3. lock the target row (for a draft deletion: the product, its prices,
   downloads and stock, exclusively; for a price deactivation: the price's
   product, then the price; for a product access change: first the
   courses its new list names, then the product, see
   [Product access](#product-access)), read the target again (for a
   [reach item](#course-reach), a read that also locks the module rows placed
   in the course), and then read the clock again with the same expiry rule;
4. if a field the stored effect changes no longer holds the value the owner saw
   as "before", stop: the proposal is `stale`;
5. otherwise run the stored command through the live use-case as the approving
   owner, inside a savepoint;
6. read the target again and compute the effect; if it equals the stored
   effect, commit: the proposal is `applied`, and any effect outside the
   database (such as an object storage delete of a removed draft) runs after
   the commit; the one exception is publishing an attached image, which
   happens just before the commit (see [Images](#images));
7. if the effect differs, roll back the savepoint: the proposal is `stale`;
8. if the live use-case refuses the command itself, roll back the savepoint:
   the proposal is `failed`, with the error code and message stored;
9. if the live use-case answers any other error, roll back the whole
   transaction: the proposal stays `pending` and the approval is answered with
   that error.

A refusal of the command itself is an error whose code describes the request
against the current state: `not_found`, `validation`, `conflict`,
`slug_reserved`, `invoice_exemption_basis_missing`, `shipping_required`,
`locker_phone_invalid`, `sold_out`, `fulfilment_conflict`,
`delivery_correction_shipped`, `delivery_correction_shipment_bought`,
`delivery_correction_shipment_exists`, `delivery_correction_member_erased`,
`delivery_correction_conflict`, `shipx_rejected`, `workspace_quota_exceeded`,
`organization_managed`, `feed_cursor_reset`, `not_consented`, `suppressed`,
`unsubscribed` and `pending_confirmation`. Every other code describes the
caller, the configuration or the infrastructure (`internal`, `unavailable`,
`rate_limited`, `integration_unavailable`, `integration_auth`,
`integration_not_configured`, `shipx_unavailable`, `ses_not_configured`,
`broadcasts_disabled`, `transactional_platform_cap_reached`, `unauthorized`,
`invalid_credentials`, `forbidden`, `banned`, `impersonation_read_only`,
`tenant_not_found`, `erasure_key_mismatch`) and can pass, so it never settles a proposal. The
classification is `describesTheRequest` in `core/domain/errors.ts`; a new error
code cannot be added without classifying it.

The decision time recorded on the proposal and its event is the time read
after the target lock and the read of the target, so after any wait for those
locks, not the time the request arrived. An approval that ends
`stale` because an attached image or file is no longer available is decided
before any target lock: its decision time is the time read when that was found.
One that ends `stale` at step 2 is decided at the time read after the proposal
lock, and a group that holds an item this release cannot apply at the time read
after the group lock.

The status change and its event (`applied`, `stale` or `apply_failed`) commit
in the same transaction as the live change, so the owner sees exactly one of
three outcomes and nothing in between. An infrastructure failure (a lost
connection, a database error) rolls everything back and leaves the proposal
`pending`; the owner can retry. So does an error of the live use-case that is
not a refusal of the command (step 9), and any lock wait that runs out (see
[Lock waits](#lock-waits)), answered `503 unavailable`. A repeated or concurrent approve, or an
approve after a reject or a withdrawal, finds no pending row and answers
`409 conflict` with the current status in `error.details.changeProposalStatus`.

| Outcome | Live state | What the proposer should do |
|---|---|---|
| `applied` | changed exactly as the effect showed | nothing; `appliedResourceId` on the receipt names the created or changed resource, to use in a follow-up proposal |
| `stale` | unchanged | read the current state and propose the change again, uploading again an attached image or file that is no longer available; when the note says this release cannot apply the proposal, proposing it again unchanged ends the same way, so propose a change this release applies; the old proposal stays settled |
| `failed` | unchanged | read `failureCode` on the receipt, fix the cause (for example a stock level that would go below zero), then propose again |

**Stale** means the live state moved after the proposal was made: another
writer (the owner in the panel, a direct-mode key, a checkout) changed a field
the proposal changes, or running the command now would give a different
effect than the one the owner approved. It also means an image or a staged file
the proposal attaches is no longer available (see [Images](#images) and
[Download files](#download-files)), even when the live state is unchanged; the
key then has to upload the image or stage the file again before it proposes
again. It also means this release cannot apply the proposal (an operation it
does not know, or a stored target kind other than the one the operation
changes), which no change of the live state causes and no retry of the same
proposal cures; its `stale` note says so. Approval never applies a change the
owner did not see; the proposer has to propose again from the current state.

**Stock delta rule.** A stock adjustment is approved as a delta. Its approval
does not go stale because the balance moved (sales reserve and release stock
all the time): `{ "onHand": { "delta": 5 } }` adds five pieces to whatever is
on hand at approval. It goes stale only when stock tracking itself changed,
and fails when the delta would take the balance below zero.

**Unknown operation.** A proposal row whose operation this release does not
know (written by a later release, read after rolling back) is still listed and
shown to the owner with its operation name, input and effect, and to its key
with its operation name, target and input, as every receipt. It cannot be
approved: approval marks it `stale` with the note "This release does not know
the operation …" on its `stale` event, and changes nothing. The owner may also
reject it, and its key may withdraw it, under the ordinary conditions: while it
is pending and unexpired, and an item of a group only with its whole group.

A row whose target kind this release does not know, or whose known operation
is stored with a target kind other than the one that operation changes, is
treated the same way: it is listed and counted like any other, shown with its
operation and target kind as stored, and may be rejected and withdrawn under
the same conditions. Its approval marks it `stale` with the note "This release
does not know the operation …" when the operation is one this release does not
know, whatever its target kind, and otherwise with the note "This release
applies the operation … only to a … target, not to a "…" target, so the
proposal cannot be applied; nothing was changed", which quotes a stored kind
longer than 64 Unicode code points as its first 64 followed by `...`, so the
note always fits its 500 characters; the proposal keeps the whole kind. Such an approval, like the
approval of an unknown operation, takes no image and no staged file and locks
no course and no target. A group that holds such an item takes no new item
([Group dry run](#group-dry-run)), and its approval, unless the group has
expired, ends before any item runs: that item is `stale` with its note, every
other item `stale` with the note naming it, and nothing is applied.

Only the owner decides (`proposal:decide` is owner-only): the approval runs
the command with the approving owner's session, never with the proposing
key's scopes, and no key can approve anything.

## Statuses

| Status | Meaning |
|---|---|
| `pending` | waiting for the owner |
| `rejected` | the owner rejected it; nothing was applied |
| `withdrawn` | the key withdrew it, or its key was revoked (note `key_revoked`) or purged (note `key_purged`) |
| `expired` | derived: still `pending` 30 days after creation; it can no longer be decided |
| `applied` | the owner approved it and the change was applied as shown |
| `stale` | the owner approved it, the live state had changed, an attached image or file was no longer available, or this release cannot apply it; nothing was applied |
| `failed` | the owner approved it, the live use-case refused it, nothing was applied |

Every transition appends an event (`proposed`, `applied`, `stale`,
`apply_failed`, `rejected`, `withdrawn`, `expired`) in the transaction that
changes the status. A read never writes: the `expired` event is recorded when
an approve, a reject or a withdrawal meets an expired proposal. A reject and a
withdrawal lock the proposal row first and only then read the clock, exactly
like an approval: a proposal that expired while they waited for the lock is
not decided, its expiry is recorded and the answer is `409` with status
`expired`; otherwise the decision time is the time read after the lock. Revoking or purging a key withdraws its pending,
unexpired proposals and deletes its empty groups in the same transaction as
the key change; a proposal already past its expiry stays `expired`. A key that simply expires leaves its
proposals decidable; the owner view shows the key state and whether the
issuing account is still a verified owner.

## Limits

The count limits are checked read-only before the dry run, so a key at
a limit is answered at once, and again in the transaction that stores the
proposal, so two concurrent proposals cannot both take the last slot. Over a
limit the key gets `409 conflict` with the limit named in
`error.details.changeProposalCap`:

| Limit | Value | `changeProposalCap` |
|---|---|---|
| Pending, unexpired proposals per key | 200 | `key_pending` |
| Pending, unexpired coupon proposals per key, checked only for a coupon proposal | 50 | `key_coupons` |
| Pending, unexpired proposals per workspace | 1,000 | `workspace_pending` |
| Proposals created per key in 24 hours, any status | 500 | `key_daily` |
| Stored effect | 1.25 MiB | `effect_size` |

The effect limit is larger than the largest change a valid product input can
describe (every length-limited text field at its maximum before and after,
the unlimited URL fields at a whole request body), so it only stops an effect
over a list that has no length limit, such as the prices and download files of
a deleted draft, or an effect that records stored values the database holds
without a length limit, such as the earlier name, title or prefix that a
lesson or module rename records.

A decision note is at most 500 characters. The key's own rate limits (60
requests a minute, 10,000 a day) apply as on every shop route. The images a
key holds for approval have two limits of their own, checked when an upload
is completed, in the same transaction that records it, and the uploads it
starts a third, checked when an upload is started (see [Images](#images)).
The first two count every image of the key whose object the application has
not deleted yet: a released image counts until its object is deleted and its
row removed, so a storage that refuses deletes cannot grow a key's quarantine
past them:

| Limit | Value | `changeProposalCap` |
|---|---|---|
| Images awaiting approval per key | 100 | `key_quarantined_images` |
| Bytes of images awaiting approval per key | 50 MiB | `key_quarantined_bytes` |
| Image uploads started per key in 15 minutes, completed or not | 60 | `key_image_uploads` |

A propose-mode key stages download files under the same limits as a
direct-mode key ([Download files](shop-management-keys.md#download-files)), and
each staged file is held by at most one pending, unexpired proposal
([Download files](#download-files)).

## Lock waits

Dry runs and inserts of one workspace queue on a workspace lock, for at most
5 seconds. Every lock wait after it, for the whole proposal transaction of a dry
run or an approval, is bounded too: the transaction keeps a 5-second
`lock_timeout` for the proposal row, the target rows, the rows the live use-case
locks and the workspace lock of the sales links. In a dry run the 2-second bound
on each statement (**Statement time** below) ends such a wait first, so it lasts
at most 2 seconds there and 5 seconds in an approval. The 5-second bound covers every
statement of the shorter proposal writes that run on their own: storing a
proposal or a group item (after the workspace lock), a reject, a withdrawal,
recording an expiry and deleting an empty group. A wait that runs out aborts
the whole transaction; once it has rolled back, the request is answered `503
unavailable` with `retry-after: 5`, on the keyed write, withdraw and group
routes and on the owner approve and reject routes alike. Nothing is stored or
applied, and a proposal being decided stays `pending`. A deadlock that the
database detects inside the transaction is answered the same way, busy, like a
lock wait that ran out. So is a conflicting lock of another transaction when a
group locks its products in advance without waiting: a lock on any of their
product and stock rows for a group with a sales-link item, and only one that
conflicts with the exclusive lock on the products for a group with file changes
or draft deletions of several products.
Without a sales-link item the group waits for the stock rows within the bounds
above ([Approval as one unit](#approval-as-one-unit)).

A dry run takes the same target locks as an approval, so a submission can
answer busy too. Submitting a `price.deactivate`, for example, locks the
price's product before the price and answers `503` when another transaction
keeps that product locked past the bound.

A content import that creates or updates a course, module or lesson holds the
lock that dry runs and approvals of the workspace queue on, in shared mode, for
the transaction of that one record. It therefore waits for an open dry run or
approval, and a dry run or an approval waits for it for at most 5 seconds.

The owner notification that follows a stored proposal has its own, shorter
bound (500 ms for each lock wait and statement, and 500 ms in all for the
submission's wait, see [Owner view](#owner-view)); running out of it never
answers busy, because the proposal is already stored.

**Statement time.** A dry run and an approval also bound the time of each
statement with a transaction-local `statement_timeout`: 2 seconds in a dry run
and 5 seconds in an approval. A statement that runs longer is cancelled, the
transaction rolls back and the answer is the same `503` busy answer. Each
statement of a 49-item group dry run takes milliseconds on a development
database, so the bounds stop only a database that is overloaded or stuck, not
a large group; the measured times are in the Groups limits below.

## Groups

A group is several proposals of one key that belong together and depend on
each other, for example a new product, its price, its stock, publishing it
and a sales link for it. Proposed one at a time, the later ones could not even
be validated: a price needs a product id that exists only after the owner
approves the product. In a group the owner approves or rejects them as one
unit, and the unit is applied completely or not at all; every item still
shows the owner a real before/after.

### Creating and joining

A propose-mode key creates a group with a title (1 to 500 characters):

```http
POST /api/m2m/shop/proposals/groups
x-api-key: <propose-mode key>
content-type: application/json

{ "title": "Launch the field guide" }
```

The answer is `201` with `{ group: groupReceipt }`. Every later proposal the
key sends with the header `x-proposal-group: <group id>` joins the group and
gets the next position, assigned atomically; items keep that order. The
proposal answer is the usual `202` receipt plus the `group` receipt. Only the
key that created a group may add to it, read it or withdraw it: for another
key or another workspace the group answers `404` exactly like an unknown id.
A malformed header (anything but letters, digits, `.`, `_` and `-`) is `400`.
A direct-mode key's writes that its scopes allow ignore the header and apply
live; the twelve course write routes and the coupon create and archive routes
refuse a direct-mode key whatever the header. A group is
*open* while every item is `pending` and unexpired, and an item can join only
an open group (`409` otherwise). A coupon proposal never joins a group
([Coupons](#coupons), [Coupon archive](#coupon-archive)).

### References

An item may name a resource that an earlier item of the same group creates,
written as `$proposal:<proposal id>`, for example
`{ "productId": "$proposal:3f6c…" }` after a `product.create` item. A
reference stands only where the operation takes the id of that kind of
resource:

| Operation | Positions that accept a reference |
|---|---|
| `product.update`, `product.publish`, `product.unpublish` | `id` (a product) |
| `product.set-access` | `id` (a product), the `courseId` of each entry of `accessItems` (a course) |
| `product.create` | the `courseId` of each entry of `accessItems` (a course) |
| `course.update` | `id` (a course) |
| `product.delete-draft`, `price.create`, `stock.enable`, `stock.adjust`, `stock.set-threshold` | `productId` (a product) |
| `price.deactivate` | `id` (a price) |
| `sales-link.create` | each entry of `productIds` (a product) |
| `sales-link.update` | `id` (a sales link), each entry of `productIds` (a product) |
| `sales-link.delete` | `id` (a sales link) |
| `download.add`, `download.replace`, `download.remove` | `productId` (a product) |
| `module.create` | `courseId` (a course) and each lesson of each chapter, `chapters.*.lessons.*` (a lesson); both must be references ([Lessons and modules](#lessons-and-modules)) |

Products are created by `product.create`, prices by `price.create`, sales
links by `sales-link.create`, courses by `course.create`, lessons by
`lesson.create` and modules by `module.create`; no position of the table
takes a module, and no product item names a created lesson or module. The positions are
typed paths per operation: of an access item only the `courseId` accepts a
reference, and a reference in its `moduleIds`, `excludedModuleIds` or
`lessonIds`, or in any other field of it, is refused. An access item whose
`courseId` is a reference to a course the group creates may only grant the
whole course: its level must be `course` and it may name no excluded module,
so that what it grants never depends on modules or lessons that only later
items of the group add; such an item with
another level or with excluded modules answers `400` when it is submitted. A file operation creates nothing a later item
names: the attached file's id is the staged file's id, known when it is
proposed. A reference resolves only to an earlier item of
the same group, the same key and the same workspace whose operation creates
that kind of resource: never to a live id, never forward, never across
groups. Anything else answers `400` when the item is submitted: an unknown or
later item, an item of another kind, a malformed reference, and any string
starting with `$proposal` outside a position of the table (in a title, a
description, a course name, a nested field). That last rule exists because a
reference must never be mistaken for content: the stored effects write the ids
the group creates in their reference form, so a text that looked like a
reference could be read as one, or a real reference as text. A proposal
outside a group is refused with `400` before any dry run when any string of
its validated input starts with `$proposal:`, the reference namespace, whether
or not the rest is a valid reference, since it has no earlier item to name; a
text that only begins with `$proposal`, such as a title "$proposal-based
pricing", is accepted there as before. At approval these checks run again on
the stored input, before it is resolved, for every operation: a grouped item
must carry the key of its group and its references must still name earlier
items of that group that create the expected kind, and an item outside a group
must hold no string starting with `$proposal:`; an item that fails ends
`stale` with nothing applied. For a reference
in a path (`/api/m2m/shop/sales-links/:id`, `/api/m2m/shop/courses/:id`), percent-encode it
(`%24proposal%3A…`).

**Worked example.** The five-step launch, with the receipt id of each step
used by the next ones (`P` is the id of the first receipt):

| # | Request (with `x-proposal-group: G`) | Body |
|---|---|---|
| 1 | `POST /api/m2m/shop/products` | `{ "title": "Field guide", "slug": "field-guide", "type": "physical", "priceCents": 3900, "currency": "PLN" }` → receipt `P` |
| 2 | `POST /api/m2m/shop/products/prices` | `{ "productId": "$proposal:P", "kind": "one_time", "amountCents": 3900, "currency": "PLN" }` |
| 3 | `POST /api/m2m/shop/products/stock/enable` | `{ "productId": "$proposal:P", "onHand": 10, "lowStockThreshold": 2 }` |
| 4 | `POST /api/m2m/shop/products/publish` | `{ "id": "$proposal:P" }` |
| 5 | `POST /api/m2m/shop/sales-links` | `{ "slug": "field-guide-offer", "title": "Field guide", "heading": "The field guide", "productIds": ["$proposal:P"] }` |

Step 4 alone would be refused (a physical product needs an active one-time
price), and so it is when sent before step 2; in the group it is validated
against the price of step 2. With the CLI:

```bash
pnpm --silent run cli --tenant acme shop proposals group create --title 'Launch the field guide'
pnpm --silent run cli --tenant acme shop products create --title 'Field guide' --slug field-guide --type physical --price 39 --currency PLN --group G
pnpm --silent run cli --tenant acme shop prices add --product '$proposal:P' --kind one_time --price 39 --currency PLN --group G
pnpm --silent run cli --tenant acme shop stock enable '$proposal:P' --on-hand 10 --threshold 2 --group G
pnpm --silent run cli --tenant acme shop products publish '$proposal:P' --group G
pnpm --silent run cli --tenant acme shop sales-links create --json-file field-guide-offer.json --group G
```

Single quotes keep the shell from expanding `$proposal`. The owner approves the
group once; the approval creates the product, its price, its stock, publishes
it and creates the sales link in one transaction, and each item's
`appliedResourceId` then names the real id.

### Group dry run

A group that holds an item this release cannot apply (see
[Approval](#approval)) takes no new item. The submit still validates the
request, the key's capability, the prepared input and that the group belongs
to the key and is open; then it answers the `409` with
`changeProposalGroupItem` below, before the checks of an incoming file, before
any course or target lock and before any item runs.
Adding an item runs one transaction that always rolls back. It first reads the
group again: when the group was decided, withdrawn or expired while the submit
waited for its locks, the answer is `409` with `changeProposalGroupStatus` and
nothing runs; when the group it reads holds an item this release cannot apply,
also one that joined meanwhile, the answer is the `409` with
`changeProposalGroupItem`; and when another item joined, the answer is `409`
with `changeProposalGroupStatus`. Each of these answers comes before any
course lock and before any item runs.
Then the earlier items of the group are applied in order, as an approval
would apply them (strict re-validation, reference resolution, stale pre-check
and effect comparison). Course description and lesson content items do not
provide references or change facts that later items need for their preview;
submission does not replay those items. Approval still checks all items as
one unit. Only the new item's effect is kept. A price for a proposed product, or
publishing a product whose price is proposed earlier in the group, is
therefore validated and previewed against the state the group will have
produced. A refusal of the new item is returned to the key unchanged and
nothing is stored.

A `409` at submit with `changeProposalGroupItem` in `error.details` names an
earlier item of the group and is one of two kinds, and nothing is stored in
either. The details carry no further name that tells them apart; the message
does. When the message says that the group can no longer be applied as
recorded, that **earlier** item cannot be applied, so neither can the group:
either it no longer applies to the live state (someone changed a field it
changes since it was proposed), or this release cannot apply it, and the
message then says so. The key withdraws the group and proposes it again from
the current state, with operations this release applies. Every other `409`
with `changeProposalGroupItem` refuses only the **new** item because it does
not fit beside the earlier item named: a second item of an operation a group
holds once, a second reach item of the same course, a
name-only `course.update` after the reach item of its course, or a reach item
of a course that shares a preview lesson with the course of another reach item
of the group, or one of the four rules that keep the modules of a course apart
from its reach items and from what grants it
([Lessons and modules](#lessons-and-modules)). The earlier items stay as they
were; the refusal says nothing about whether they apply later. The key can
keep the group and propose the new change in a separate group, which the
messages about a shared preview lesson ask for, as do the messages that
refuse a reach item of a course, or a change of the access of an existing
product that names it, after a module of that course (once this group is
approved, or in a separate group), or withdraw the group and propose it again
in the order or with the combined item the message names: every change of one
course in one item, a new name in that reach item, and, for a module after a
reach item of its course or after a product that grants its course, the
course, its lessons and its modules in a new group, with any new product
that grants the course after its modules, and the same course change, naming
the approved course by its id, or the change of the access of an existing
product, once that group is approved. A `409` that
says the review of who can see the course cannot be built from what the
submission recorded carries no `changeProposalGroupItem` and leaves the group
as it is too. An earlier item whose replay meets an error that
is not a refusal of that item answers that error instead, and the key may
retry. A `409` with `changeProposalGroupStatus` means
the group is no longer open (decided, withdrawn or expired), and one with
`changeProposalCap` names a limit. The dry run leaves no row, event, outbox
message or content version behind, and object storage deletes wait for a
commit that never comes.

**One dry run per group.** At most one dry run of a group runs at a time: a
submit takes a lock of its group before the workspace lock, waits for it at
most 5 seconds and otherwise answers `503` busy with `retry-after: 5`. A key
that sends the items of one group in parallel gets busy answers instead of
holding the workspace lock with several long replays.

**Stable effects.** The ids an item creates differ between a dry run and the
approval. Where such an id appears in an effect at a position that holds an id
of its kind (the course of an access item, the product of a price, the
products of a sales link, the prices of a deleted draft, the course of a new
module, the lessons its chapters place and the modules in that course's module
order), it is stored as the
creating item's reference, both when the effect is stored and when it is
recomputed at approval, so the two compare equal; because the reference
names the item, a reference moved to another item no longer matches. A string
at any other position is compared as stored, also when it equals an id the
group created. Lists
without a meaningful order (the prices and download files of a deleted draft)
are sorted by the id each entry carries after that replacement, so ids that
sort differently at approval do not reorder them; a list whose order means
something (the products of a sales link) keeps its order.

### Approval as one unit

The owner reads the group, then sends the ordered list of item ids they were
shown:

```http
POST /api/change-proposals/groups/<group id>/approve
content-type: application/json

{ "itemIds": ["<item 1>", "<item 2>", "<item 3>", "<item 4>", "<item 5>"] }
```

When the list differs from the group's current items (an item was added after
the owner looked, or the order is different) the answer is `409`
(`changeProposalGroupItemIds` lists the current ones) and nothing is applied.

**Items digest.** A client that shows the group and approves later carries
what the owner reviewed as a short digest: the first 16 hexadecimal characters
of the SHA-256 of the ordered item ids joined by new lines
(`changeProposalGroupItemsDigest` in `core/domain`, exported through
`core/client`; it holds no secret). The owner CLI prints it:
`proposals group show <id>` prints the items, `items digest: <digest>` and the
exact command `together proposals group approve <id> --items-digest <digest>`
(with `--json`, the fields `itemsDigest` and `approveCommand` beside `group`).
For a group that holds an item this release cannot apply it prints, instead of
that command, that this version cannot approve the group because of that item,
and, while the group is open, the command `together proposals group reject <id>`
(with `--json`, `notApplicableItem` and, for an open group, `rejectCommand` in
place of `approveCommand`); for a group no longer open it prints the group's
status and no command.
`proposals group approve <id> --items-digest <digest>` requires the digest and
reads the group. For a group that holds such an item it sends nothing and
exits `6`, the conflict exit code: in text output it prints the group as
`proposals group show` does, and with `--json` it answers a `conflict` error
whose details name the item (`changeProposalGroupItem`) and, for an open group,
the reject command (`rejectCommand`), or otherwise the group's status
(`changeProposalGroupStatus`). When the current
items give another digest it prints them with their new digest and exits `6`
without sending anything; when it matches, it sends exactly those item ids, so
the server's check above protects the owner as well.
Otherwise one transaction locks the group row and its items and reads the
clock. An item no longer pending, or a list that differs, answers `409` as
above. A group that expired while the approval waited for that lock has its
expiry recorded on every item, at the time read after the lock, and answers
`409` with status `expired`, before any course lock and before any item runs.
A group that holds an item this
release cannot apply then ends `stale` without locking a course or running an
item ([Approval](#approval)). Otherwise the approval locks the courses its
items need ([Product access](#product-access), [Courses](#courses)) and the
other rows it takes in advance, listed below, and reads
the clock again: a
group that expired while the approval waited for those locks has its expiry
recorded the same way, at that time, before any image or file is prepared and
before any item runs. Otherwise it applies each item in order
as the approving owner, with every step of a single approval: strict
re-validation, references resolved from the ids created earlier in the
transaction, target lock, the clock read again, stale pre-check, the live
use-case, the effect comparison. A group that expired while an item waited for
its target locks has its expiry recorded the same way, at the time that item
read, and nothing in the group is applied.

| Outcome | Group status | Items | Live state |
|---|---|---|---|
| every item matches | `applied` | all `applied`, each with its `appliedResourceId` | changed exactly as the effects showed; post-commit effects run afterwards |
| one item is stale | `stale` | that item `stale`, every other item `stale` with a note naming it | unchanged |
| one item is refused by the live use-case | `failed` | that item `failed` with its failure code and message, every other item `stale` with a note naming it | unchanged |
| the live use-case answers an error that is not a refusal of the item (see [Approval](#approval)) | `open` | all still `pending` | unchanged; answered with that error |
| a lock wait or a statement runs out of time, a deadlock | `open` | all still `pending` | unchanged; `503` with `retry-after` |
| an infrastructure failure (a lost connection, a database error) | `open` | all still `pending` | unchanged; `500 internal`, the owner can retry |

The note on the other items reads "Not applied: item *n* (*id*) of this group
could not be applied, so nothing in the group was changed". A repeated
approval answers `409` with `changeProposalGroupStatus` and every item's status
in `changeProposalStatuses`.

Before any item runs, the approval locks, in course-id order, every live
course the group's items name: the courses that the `product.set-access` items
name, the `product.create` items grant, the `course.update` items rename,
change who can see or give a new description, and the `course.archive` and `course.restore` items name.
A course the group creates is not locked in advance, since no other writer can
see it; it is locked when its item runs. The approval then locks the modules that the
`module.update` items rename, in id order, and the lessons that the
`lesson.update` items rename, the `lesson.update-content` items give new
content and the `lesson.set-duration` and `lesson.set-preview` items change,
in id order. The courses and modules that place the lesson of a
`lesson.set-preview` item, read without a lock before the course locks, join
the courses and the renamed modules, so they are locked with them in id order
and before any lesson. The approval, and the dry run of a new item in the same
way for the items already in the group and the new item, also when it is the
first, then locks in advance, each only when an item needs it:

1. the workspace's settings row, with `FOR NO KEY UPDATE`, for a
   `settings.update` or `shipx.set-sender` item and for every operation that can
   move the workspace's content version, which is a column of that row:
   `product.update`, `product.publish`, `product.unpublish`, `price.create`,
   `price.deactivate`, `course.create`, `course.update`, `course.archive`,
   `course.restore`, `lesson.update`, `lesson.update-content`,
   `lesson.set-duration` and `lesson.set-preview`. The operation alone decides,
   so the row is taken also when the item turns out not to move the version;
2. the workspace lock of the sales links, for an item that creates, updates or
   deletes one;
3. in one statement and in id order, with `FOR NO KEY UPDATE`, every existing
   product that an item changes, whose price an item deactivates or that a
   sales link names;
4. with `FOR UPDATE`, the stock rows of the products an item changes, in the
   order in which every other stock change of several products takes them: by
   product id compared by UTF-8 bytes, whatever the collation of the database
   ([Stock reservations](data-atomicity.md#stock-reservations));
5. in id order, with `FOR UPDATE`, the products whose files an item changes and
   the products whose draft an item deletes, so that no item needs a stronger
   lock on a product later.

A single proposal that targets a product or a price takes the settings row
under the same rule before that product.

**What a payment takes.** The order of these steps follows from the locks of a
payment, which it keeps until it commits:

1. the settings row, shared, only when the workspace uses the payment account
   of its organization;
2. for a live checkout, one-time or subscription, the stock reservations and
   then the stock rows of its products;
3. for each product that the buyer gets a new grant for, in the order of the
   purchase, a key-share lock on the product, on the member and on the settings
   row, through the foreign keys of the grant. A grant that already exists is
   updated in place without a lock on the product. When its window changes, the
   member event written with it takes a key-share lock on the member and on the
   settings row; when the window stays the same, it takes none of these. A
   physical product gets no grant;
4. the workspace lock of the sales links, when the order came from one;
5. the coupon row, then the lock of the subscription, when it has them;
6. key-share locks on the product, the price, the coupon and the member of the
   order;
7. for a live checkout, the commit of its stock, on the rows it has held since
   step 2, except the stock row of a product whose stock tracking became visible
   only after step 2 had looked that product up, which it locks only here; then
   the other rows it writes after the order.

Beside these it takes workspace-wide advisory locks for the payment mode, the
settlement and the workspace's stored e-mail events
([Data atomicity](data-atomicity.md)). They come before step 2, and no operation
of a proposal takes them. A payment takes no lock on a course, a module or a
lesson.

**Waiting.** A direct sales-link save takes the lock of step 2 and then shares
its products in id order, and the operator script `scripts/import.ts` locks the
products it updates in one id-ordered statement, so a group and either of them
alone do not wait on each other in a cycle over these products: one waits for the
other. The script's progress step can still close a cycle over courses (see the
remaining windows). A group that has taken the
lock of step 2 does not wait in steps 3 to 5, because a payment can hold a stock
row or a key-share lock on a product while it waits for that lock, and a file
write holds a product while it waits for its stock row. A group that needs
several products in step 5 does not wait there even without a sales-link item,
because a payment can hold those products in another order. The approval or the
submission answers busy at once, with nothing applied or stored, when another
transaction holds a conflicting lock on one of the rows of steps 3 to 5 in the
first case, and on one of the products of step 5 in the second. Any other wait
in these steps, such as the wait for the stock rows of several file changes or
draft deletions without a sales-link item, is bounded: at most 5 seconds in an
approval and 2 seconds in a dry run ([Lock waits](#lock-waits)). When it ends in
time, the group goes on.

A payment that arrives while a group holds the settings row, the lock of the
sales links, a stock row or an exclusively locked product waits until the group
ends and is then recorded, except in the windows below.

A product or price that does not exist is skipped here and judged when its item
runs. The remaining rows are locked in item order, one item after the other:
prices, sales links, staged files and the files of a product. An item locks its
settings row, product and stock row again without needing a stronger lock than
the group already has.

**Remaining windows.** These cycles or waits are still possible:

- Three transactions can close a cycle in which no group takes part: a direct
  sales-link save holds the lock of the sales links and waits for a product, a
  direct file write holds that product and waits for its exclusive lock, and a
  payment holds a key-share lock on the product and waits for the lock of the
  sales links. A single file proposal, or a group with one file change or draft
  deletion and no sales-link item, can stand in the place of the direct file
  write. When the product has tracked stock, the payment also holds its stock
  row, so any proposal that changes the product, alone or in a group without a
  sales-link item, can stand there too: it holds the product and waits for the
  stock row.
- Two transactions can close a cycle around a product whose stock tracking is
  turned on after a payment has looked that product up in its step 2, even when
  the payment has not yet looked up its other products.
  The payment holds a key-share
  lock on the product, from a new grant or from the order, and waits for the
  stock row (step 7 of a payment). A file change holds the stock row and waits
  for the exclusive lock on the product. This applies to a direct attachment or
  removal, to a single file proposal, and to a group without a sales-link item
  whose file changes and draft deletions concern one product. When the stock
  tracking was on before step 2, the payment waits for the stock row before it
  holds a lock on the product, so the two do not close this cycle. A group that
  also has a sales-link item does not wait for the product.
- Two transactions can close a cycle over the stock rows of two products when
  the stock tracking of one is turned on after a payment has looked that product
  up in its step 2, even when the payment still waits for the stock row of the
  second. The payment then holds the stock row of the second product. A group
  without a sales-link item that changes both products locks the new stock row of
  the first and waits for that of the second, and the payment waits for the new
  row in its step 7. Both rows can exist before the group starts, and before the
  payment holds its first stock row. A simulated purchase that obtained at least
  one reservation can stand in the place of the payment, when the tracking is
  turned on after its reservation check of that product.
- A payment's wait for the lock of the sales links has no time limit of its own.
  It ends when the holder ends. The proposal transaction bounds each of its lock
  waits and statements, not its whole duration.
- Two transactions can close a cycle over courses. The progress step of
  `scripts/import.ts` does not take the workspace lock of the proposals, and its
  new progress rows take key-share locks on their courses in the order of the
  import data, while a group, or a single proposal that names several courses,
  locks its courses exclusively in id order. Measured with an access list of two
  courses, as a group and as a single proposal: the approval answered `503` and
  the import finished. When the database ends the import instead, its progress
  step is rolled back and the script fails.
- Rows that a group locks only when an item runs, such as a course that did not
  exist when the courses were locked, can still meet another writer in the
  opposite order. The bounded lock wait or the database's deadlock detection
  ends such a wait.

The database ends one transaction of a cycle, and which one is not fixed. When
it is the approval or the submission, the answer is busy, with nothing applied
or stored, and the caller retries. When it is a direct file change by a key, it
answers `500` with nothing changed. When it is a payment, its whole transaction
is rolled back, so it records no order and no grant, the webhook answers `500`,
and its claim on the event is released, so the payment provider's next delivery
of the event is processed from the start. The buyer has paid but has no access
until that delivery.

### Other decisions

The owner rejects a whole group (every pending item, with one note) with
`POST /api/change-proposals/groups/:id/reject` `{ "note"?: string }`; the key
withdraws a whole group with `POST /api/m2m/shop/proposals/groups/:id/withdraw`,
and a group without items is deleted when its key withdraws it. An item of a
group cannot be approved, rejected or withdrawn on its own: the
single-proposal routes answer `409` with `changeProposalGroupId`. Revoking or
purging a key withdraws its open groups with its other pending proposals and
deletes its empty groups, in the same transaction as the key change, exactly
as the key's own withdrawal of an empty group would.

A reject and a withdrawal lock the group and its items first and only then
read the clock, so a group that expired while they waited is not decided: the
expiry is recorded on every item and the answer is `409` with status
`expired`. A join reads the clock after the same locks and answers the group
conflict.

**Expiry.** Every item of a group expires with the group's first item (an
item added later takes that expiry), so a group is never half expired; an
empty group expires 30 days after it was created. Approve, reject and
withdraw record the `expired` event on every item of an expired group.

### What each side sees

| Route | Who | Answer |
|---|---|---|
| `POST /api/m2m/shop/proposals/groups` | the propose-mode key | `201` `{ group: groupReceipt }` |
| `GET /api/m2m/shop/proposals/groups/:id` | the key that created it | `{ group: groupReceipt }` |
| `POST /api/m2m/shop/proposals/groups/:id/withdraw` | the key that created it | `{ group: groupReceipt }` with status `withdrawn` |
| `GET /api/change-proposals/groups/:id` | the verified owner in their own session | `{ group: groupOwnerView }` |
| `POST /api/change-proposals/groups/:id/approve` | the verified owner | `{ group: groupOwnerView }` with status `applied`, `stale` or `failed` |
| `POST /api/change-proposals/groups/:id/reject` | the verified owner | `{ group: groupOwnerView }` with status `rejected` |

The key's group receipt has the id, title, derived status, creation and
expiry times and the ordered item receipts, which never contain an effect, a
before value or the deciding account. The owner view adds the key name, id,
issuer, issuer state and key state, and every item with its effect and events; the owner
proposal list carries `groupId`, `groupTitle` and `groupPosition` on every
item. The derived group status is one of `open`, `expired`, `applied`,
`rejected`, `withdrawn`, `stale`, `failed`. The group routes refuse the same
callers as the single routes: a direct-mode key gets `403` on the key routes,
and an admin, an impersonating owner, an unverified owner and every key are
refused on the owner routes.

### Limits

At most 50 items per group and 20 open groups per key; over a limit the
answer is `409` with `changeProposalCap` set to `group_items` or
`key_open_groups`. A group holds at most one `shipx.set-sender` item. A second
one that the submission already sees in the group answers `409` with the
existing item's id in `changeProposalGroupItem`; a second one appended
concurrently, after that read, answers the general `409` that the group changed
instead; and a full group answers the `group_items` cap first
([Integration data](#integration-data)). Every item counts against the proposal limits above. The
cost of the group dry runs grows with the group; the item cap, the key's rate
limit, the one-dry-run-per-group rule and the statement time bounds of
[Lock waits](#lock-waits) bound it.

Measured on a development PostgreSQL 16 (three runs, a mix of product
creation, a price, stock, a rename and publication of each new product, a
live stock adjustment and a sales link): submitting the 50th item, whose dry
run replays the 49 earlier ones, took 340 to 420 ms in all, and approving the
50-item group took 480 to 520 ms in all. The per-statement bounds (2 seconds
in a dry run, 5 seconds in an approval) are therefore several times the whole
replay and the whole approval, so no valid group reaches them; in a dry run
the 2-second statement bound also ends a row lock wait before the 5-second
`lock_timeout` would.

## Integration data

The only integration setting a key can propose is the InPost (ShipX)
**sender**: the name, company, e-mail, phone, street, building number, city and
post code printed as the sender of InPost shipments. It is one value stored on
the workspace row (`tenants.shipx_sender`) and shared by the test and the live
carrier connection, so a sender proposal names no connection. Secrets and
credentials never become proposals: no proposal input has a credential field,
and nothing is copied from secret storage into a proposal. A credential pasted
into a text field of the sender is still text that the owner reads before
approving.

A propose-mode key needs `shop:integrations:write` for both sender routes;
without it, the key's scope check answers `403`. Both routes answer
`500 internal` "InPost ShipX is unavailable" when the deployment has no ShipX
integration.

**Narrow read.** `GET /api/m2m/shop/integrations/shipx/sender` answers exactly
this success envelope:

```json
{ "ok": true,
  "data": { "sender": { "name": "Acme Studio", "company": null, "email": "parcels@acme.example.test", "phone": "600000000",
                        "street": "Main", "buildingNumber": "1", "city": "Warsaw", "postCode": "00-001" },
            "connections": { "sandbox": { "configured": true }, "production": { "configured": false } } } }
```

`configured` is the same flag as in the ShipX settings view: both the
organization id and the token are present for that connection, the earlier
single pair included when it belongs to that connection. Nothing is decrypted,
and the answer holds no masked preview, update time,
organization id, secret name or Stripe setting. `sender` is `null` both when
no sender is stored and when the stored value does not parse strictly (an
unknown field counts as not parsing); the stored JSON is never returned. The
read needs `integration:settings:read`. Among shop key scopes only the
propose-mode `shop:integrations:write` puts it on a key; the owner role lists it
so that the key's intersection with its issuing owner keeps it, and no
owner-session route uses the narrow read. A direct-mode key gets `403` and reads
the sender on `GET /api/m2m/shop/integrations/shipx` with
`shop:integrations:read`.

**The proposal.** `POST /api/m2m/shop/integrations/shipx/sender` with
`{ "sender": { … } }` or `{ "sender": null }` (remove the sender, so InPost
prints the organization's own data) stores a `shipx.set-sender` proposal for a
propose-mode key: target `{ "kind": "settings", "id": null }`, family
`integrations`, and the submission checks `proposal:submit:integrations` with
`integration:settings:read`. The input is stricter than the owner's form:

- `sender` is required, and an unknown property is refused at every depth;
- every value is well-formed Unicode text (no unpaired UTF-16 surrogate) and
  one line: no control character (a tab or line break
  included), no bidirectional formatting character and neither Unicode line
  separator (U+2028, U+2029). This is checked on the value as sent, so a tab or
  line break at either end is refused rather than trimmed away; the value is
  then trimmed of spaces. The lengths are those of the owner's form (name,
  company, street and city 100 characters, building number 20, e-mail 200), the
  e-mail must be an address and the post code must look like `00-000`;
- the phone is at most 20 characters as sent, must hold a Polish 9-digit
  number (`+48` and `0048` accepted), and is stored, shown and sent as its
  nine digits.

The adapter that builds the ShipX request splits the name into first and last
name on whitespace, so no part of it is longer than the name; no carrier limit
on these fields is documented in this repository, so the limits above are the
local ones.

The snapshot behind the effect is one row per field (`senderName`,
`senderCompany`, `senderEmail`, `senderPhone`, `senderStreet`,
`senderBuildingNumber`, `senderCity`, `senderPostCode`), the state of the
stored value (`senderState`: `absent`, `readable` or `unreadable`) and a digest
of the stored value's text as the database prints it (`shipx_sender::text`;
`senderDigest`, `null` when the column is SQL `NULL`). The digest is taken over
that text, not over the decoded value: a stored JSON `null` is `unreadable`
with its own digest, and two stored values that decode alike, such as two
numbers beyond the exact integer range, have different digests. A receipt never
contains the effect, so the key sees neither the before values nor the
digest. The owner view carries the whole proposed sender in `input` and every
changed field with its before value, the state of the stored value included,
in `effect`; `shipxSenderReview` in `core/domain`, exported through
`core/client`, reads them into eight rows marked `unchanged`, `set`, `changed`
or `removed`, and says when the stored sender was unreadable, from the stored
proposal alone.

- A proposal whose eight values equal those of a readable stored sender is
  refused, whatever the stored form (a stored sender without a `company` key
  reads as `company: null`): "Invalid InPost sender: it would change nothing
  the owner can see". A removal is refused with the same
  answer both when no sender is stored and when the stored value is
  unreadable, so the key cannot tell the two apart.
- A proposal that sets a sender over an unreadable stored value is accepted;
  its effect rows hold empty before values and record the unreadable state,
  the review shows those values as could not be read, and approving replaces
  the stored value.
- Approval locks the workspace row, as a settings change does, and ends
  `stale` when the digest moved, also from one unreadable value to another, or
  when any field moved; the run then writes the sender alone through the
  transaction's connection. The operation is written against a narrow scope
  holding only the sender column of the workspace: it never reaches the secret
  resolver, object storage or a provider, and approval calls no provider.
- A sender proposal may join a group with catalogue and settings items; a
  group holds at most one. An intervening live change of the sender makes the
  whole group `stale` and nothing of it is applied. The statement that the
  sender item reaches no provider and no secret is about that item; image and
  file items of the same group keep their storage work.
- It counts against the [limits](#limits) like any other proposal.
- The key history records the route with no resource id: the body of this
  route holds none, so no value of it is ever copied into the history.

**When it takes effect.** Label creation (`createInpostShipment`) reads the
workspace settings, the sender with both sending methods, once: after it has
loaded the order and before it resolves the credentials. It holds no lock
across the carrier request. An approved sender is therefore used by every label
creation that reads the workspace settings after the approval; a request that
has already read them keeps its sender. An unconfirmed attempt that is adopted
later and a shipment already created at the carrier are not rewritten. If the
carrier refuses the sender, that label creation fails; the sender has to be
corrected for label creation to succeed.

**Direct-mode keys.** For a direct-mode key with `shop:integrations:write` the
same `POST` route saves the sender alone, live, under the same input rules,
authorized like the ShipX configuration (`tenant:secret:write` with the
`shipx:configure` grant), and answers `{ "sender": … }` under `data`. Such a key keeps its
existing owner-granted behaviour on the configuration routes, credentials
included; the guarantee that secrets are typed by the owner and never proposed
is about propose-mode keys and the proposal engine.

```bash
export TOGETHER_SHOP_KEY="$SENDER_PROPOSER_KEY"
pnpm --silent run cli --tenant acme shop integrations shipx sender show
pnpm --silent run cli --tenant acme shop integrations shipx sender set --json-file sender.json
pnpm --silent run cli --tenant acme shop integrations shipx sender set --clear --group G
```

The typed client exposes `getShipxSender` and `setShipxSender`.

## Images

A propose-mode key can propose a new product cover and new branding images
(logo, dark logo, favicon, share image). The quarantined upload itself is
never public. Its public copy is served only on committed evidence for its
address, normally the owner approval of a proposal that attaches it, which
writes the copy just before its commit; identical bytes at an address that
already has committed evidence are public already, and an approval can reuse
that copy instead of writing it. The
use-cases are in `core/server/usecases/change-proposal-images.ts`; the routes
are the shop image routes a direct-mode key uses, which are of route class
`direct` and branch on the key's mode.

| Who | Sees |
|---|---|
| The key | the address the image will have, `quarantined: true`, and its own receipts; never the quarantined bytes |
| The owners | the proposed image through the owner preview while the proposal is pending (the quarantined copy, or the published copy when the address is one a live field already shows), then the public image once approved |
| Everyone else | for a new image, nothing until the approval that writes its public copy commits: the public route serves a content-addressed address only while a live field of the workspace shows it or the input of an applied proposal of the workspace names it in an image field of its kind, and answers `404` otherwise, also during that approval and after one that did not end `applied` (below). An address that already has such evidence is public already |

**Upload.** `POST /api/m2m/shop/image-assets/product-cover/upload` (scope
`shop:catalog:write`) and `POST /api/m2m/shop/image-assets/branding/upload`
(scope `shop:settings:write`) need `proposal:asset:upload` with the
submission capability of the family: `proposal:submit:catalog` for a product
cover, `proposal:submit:settings` for a branding image. They presign a `PUT` to
the private candidate prefix `image-asset-candidates/` like the live upload,
but the signature also covers `content-length` with the declared `sizeBytes`
(1 byte to 4 MiB, below the 5 MiB of a live upload, so the owner preview,
which answers the whole image in one response, stays below the hosted
response limit of 4.5 MB; a larger declared size answers `400` naming
`sizeBytes`), so the storage refuses a body of any other size, and answer
`servePath: null` with `quarantined: true`, because the address depends on the
bytes, and `content-length` with the declared size among the `upload.headers`
the client sends with the `PUT`. Before it answers, each such upload start is recorded in
`change_proposal_image_uploads` (workspace, key, candidate key, creation
time); a key that already started 60 uploads in the last 15 minutes, the
lifetime of the presigned `PUT`, gets `409` with `key_image_uploads` (see
[Limits](#limits)). The minute sweep deletes the candidate object of every
record older than 20 minutes (the lifetime and a 5-minute margin), whether the
upload was completed or not, keeps the record with the time of that delete
(`first_deleted_at`), deletes the candidate once more 10 minutes later and only
then removes the record. Neither an upload that is never completed, nor a
second `PUT` through a still valid URL, nor a `PUT` the storage accepted before
the URL expired that finishes after the first delete stays in the bucket; the
last rests on the storage finishing or abandoning a write it accepted within
those 10 minutes. Only the key whose upload start is recorded for a candidate key can
complete it: another key of the workspace, whatever its mode, and an owner
session completing it through the live route get `404 not_found`, so a
candidate a propose-mode key started is never published without an approval
and never taken over by another key. Completing it (the matching `.../complete`
route) runs the live content checks (size and format; an upload
that fails them is deleted and answers the same validation error), then copies
the bytes to a private, content-addressed key of the key,
`image-asset-quarantine/<workspace>/<key id>/<kind>/<sha256>.<ext>`, deletes the
candidate and answers `{ url, quarantined: true }`, where `url` is the public
address the image will have once approved,
`/api/public/assets/<kind>/<sha256>.<ext>`. Before it deletes the candidate it
records the stored image (digest and extension) on the upload's record
(`completed_digest`, `completed_extension`) unless one is recorded already,
and answers the recorded image: two concurrent completions that read different
bytes of the still writable candidate both answer the first recorded image,
and the other image stays an ordinary quarantined image of the key. A repeated
completion of the same candidate key by the same key, after an answer that was
lost, gets the same answer without reading the candidate again, for as long as
the sweep has not removed the record. Nothing is written under the public
prefix `image-assets/`. The same bytes again give the same key; other bytes
can never replace it, because the digest is the name. Each quarantined image
is a row of `change_proposal_images` (workspace, key, kind, digest, extension,
size, creation time, release time), so the limits, the references and the
cleanup never depend on listing object storage. Under a lock of that key,
completion counts the key's limits (above) over all its rows, pending and
released ones included, and commits the row as pending (`pending_since`), or revives a
released row of the same image as pending; then it writes the quarantined
object and, under the lock again, marks the row written. A pending row counts
toward the limits but is invisible to the submit check, the approval and the
owner preview, and another completion of the same image answers
`503 unavailable` meanwhile. When the storage refuses the write (a `4xx`
answer), the row is rolled back. When the write ends without a definite answer
(no answer, a connection error, a server error), or the process dies before
the second commit, the row stays pending, and the minute sweep deletes its
object and the row once it has been pending for 10 minutes, on the assumption
that the storage finishes or abandons a write within that time. Either way the
candidate is deleted and the storage error is answered. A completion of bytes
the key already holds in a written row asks the storage, under the same lock,
whether the quarantined object is there with the recorded size (a metadata
request), and writes it again only when it is missing or has another size; a
failed metadata request answers its error and writes nothing. The row stays
written during such a repair write, so a pending proposal that attaches it and
an approval keep seeing it. Two concurrent
completions therefore cannot both take the last slot, and every quarantined
object a completion writes is accounted for by a counted row until the sweep
or a release has removed it, with one exception: a repair write whose answer
is lost can land after a release deleted the object and its row, and that
late copy is then neither counted nor swept.

**Attaching.** The key then proposes `product.update` with `coverUrl`,
`product.create` with `coverUrl`, or `settings.update` with `logoUrl`,
`logoDarkUrl`, `faviconUrl` or `ogImageUrl` set to that address, alone or in a
[group](#groups). Every address a propose-mode key sets in one of these five
image fields must be one of its own quarantined images of the kind the field
expects, or a same-origin path `/api/public/assets/<kind>/<file>` of that kind,
where `<file>` is a UUID or a SHA-256 digest with an extension the kind
accepts, that a live product cover or branding field of the workspace already
shows; clearing a field or leaving it unchanged is always allowed. Anything
else, a foreign URL, another key's or another workspace's quarantined image, an
image of another kind, is refused at submit with `400` and the validation
message of the live route, naming the field. The two checkout appearance
images, `checkoutAppearance.logoUrl` and `checkoutAppearance.iconUrl`, cannot
be proposed yet: a new address in either is refused at submit with `400` (see
[Not yet available](#not-yet-available)). Neither can a product gallery entry
whose `url` is not already in the product's live gallery. The stored effect shows the future public address as
the "after" value. The proposal is stored in the transaction that checks again,
holding the row, that each attached image is still quarantined for the key; one
released meanwhile is refused with `400` and the live route's message, with a
form error naming no field: "An image this key uploaded for approval is no
longer available; upload it again". A released row counts as
gone for the submit check and the approval; toward the key's limits it counts
until its object is deleted and the row removed. An owner session and a
direct-mode key set any address the live validator accepts, exactly as before.

**Owner preview.** `GET /api/change-proposals/:id/assets/:digest`
(`getChangeProposalImage`) serves, to the verified owner in their own session
with `proposal:read`, the quarantined bytes of an image that the pending
proposal `:id` attaches. When the key holds no quarantined copy of it but a
live field of the workspace shows its address (an earlier approval published
it, and approval accepts it once its bytes still hash to the digest), the route serves the published copy
under `image-assets/` with the same checks instead. The server reads the bytes, checks their hash again
and answers them with the image's content type, `x-content-type-options: nosniff` and `cache-control: private,
no-store`. The disposition is `inline` for a raster image and always
`attachment` for SVG. The public asset route only asks the storage for
`attachment` on an SVG through a signed response override, which a provider
that ignores overrides does not apply; for that case every SVG under
`image-assets/` is also stored with `content-disposition: attachment`
([Storage](storage.md#image-prefixes)). A key, an admin, an
unverified or impersonating owner, another workspace, a decided or expired
proposal, an image the proposal does not attach, an image neither quarantined
nor shown by a live field and one whose object the storage reports missing or whose bytes no
longer hash to the digest get `401`, `403` or `404`; a failed storage request
is answered with its storage error. No key can read quarantined bytes.

The [owner panel](#owner-panel) loads a pending proposal's proposed
content-addressed image only from this route: a raster image is shown with a
loading and a failed state, its format, a fingerprint (the first twelve
characters of the digest), the address it will have and a note that only the
owners of the workspace can open this preview, that a new image becomes public
at this address when the proposal is approved, and that an image published
there before may already be public (the published copy the route serves for a
reused address). The address is shortened in the middle of the
digest (the fingerprint, an ellipsis, the last four characters, then the
extension), with the full address as its title and for assistive technology.
When the preview cannot be loaded, a warning takes the place of the picture:
the image could not be loaded; if it no longer exists, approving changes
nothing and the image has to be uploaded and proposed again; otherwise try
again in a moment. The preview note is not shown then. The preview reads the
key's quarantined copy whenever the key holds a written, unreleased row of it;
a row still pending its completion or already released is not used, even when
its object still exists. So the warning can be wrong: when the quarantined
copy behind such a row is lost but a public copy of the same image passes the
check before the transaction (below), the preview shows the warning, while
approval can still reuse that public copy, provided the check under the lock
and every other check of the approval pass. A proposed SVG is never
rendered: the panel shows a labelled download link through the same route, the
same facts and the reason. For a decided proposal the panel keeps the rule for every image
address: it shows an image only for a same-origin public asset path, and it
shortens a content-addressed address the same way.

**CLI.** `shop cover upload <productId> <file>` with a propose-mode key
uploads into the quarantine and proposes the `product.update`;
`shop branding upload <kind> <file>` prints the address and the
`shop settings set` command that proposes it, or proposes it itself with
`--attach`. Both accept `--group <id>` ([CLI](cli.md)).

**Publication on approval.** The approval of a proposal this release cannot
apply, or of a group that holds an item it cannot apply, reads, records,
checks and publishes no image, before or inside the transaction
([Approval](#approval)). Otherwise approval, single or of a group, publishes
only the images the stored effect sets, the effect the owner reviewed: an image field
left unchanged is not in the effect, so an address the input repeats unchanged
is never read, recorded or written, even when the key holds a quarantined copy
of it. It takes each such image's unreleased row with a share lock inside the approval
transaction. Unless its public copy already holds the digest (below), it reads
the quarantined bytes and checks that they still hash to the
digest in the address. A missing row, an object the storage reports missing or
bytes that no longer match make the proposal (or the whole group) `stale` with
the note "image_unavailable: The proposed image … is no longer available …"
on the `stale` event of the item that attaches it (its group siblings carry the
usual note naming that item), and nothing is
applied; only a failed storage request answers the error and leaves the
proposal `pending`. An address with no row that a live field already shows is
public already: approval accepts it only when its public copy passed the check
before the transaction and still passes the check under the lock
(below); otherwise the proposal is `stale` with the same note, as the owner
preview refuses it. Every storage request of an approval, of a
publication withdrawal and of the owner's image preview (the read of the
quarantined copy, the check and the write of the public copy, a delete) gives up
after 5 seconds without an answer, the lookup of the storage endpoint included,
the bound a statement of an approval has, and counts as a failed storage request: the approval answers
`503 integration_unavailable` and the proposal stays `pending`, so no storage
request holds the workspace's approval lock longer.

Before the approval transaction opens, the approval checks, for each image the
effect sets, its public object
`image-assets/<workspace>/<kind>/<sha256>.<ext>`: a read of its bytes, whose
hash must be the digest, keeping their size and the entity tag of that same
response when it is a strong one (a quoted string without `W/`). These checks run at most 4 at a
time (`PROPOSAL_IMAGE_REUSE_CHECKS.concurrency`), each request within its 5
seconds, and every request starts and ends within one wall-clock budget of 15
seconds (`PROPOSAL_IMAGE_REUSE_CHECKS.budgetMs`): a request that cannot start
with at least 1 second of it left ends the checks with `503 unavailable`
("retry the request", `Retry-After: 5`), nothing recorded or changed. The read
of the storage configuration before these checks is awaited before that budget
starts and is not counted in it, so a stalled configuration read alone can keep
the approval longer than 15 seconds. Apart from that read, with the 25 seconds
of the [file checks](#download-files), the checks before the transaction aim at
40 seconds of the 60-second server function. An object that
passes is neither written nor recorded and its bytes are not kept, so an
approval never deletes a public object an earlier approval published; a missing
object, or one whose bytes no longer match, is recorded and written again from
the quarantined copy. An object that cannot be read as an image (empty, or
larger than the image size limit), and a storage request that fails here,
answer that error, and nothing is recorded or changed. Writing a copy again
needs the key's quarantined copy: an address with no quarantined row whose
public copy is missing or no longer matches is not written, and the proposal
ends `stale` as above. For every image not passed it commits a publication record of its attempt
in `change_proposal_image_publications` (workspace, attempt, kind, digest,
extension, start time). This single insert runs on its own before the
transaction, so the approval never waits for a second database connection while
it holds one. Under the workspace's approval lock, each public copy that passed
is checked again: one whose read carried a strong entity tag by a metadata
request (`HEAD`) only, whose size and entity tag must be those of that read;
one whose read carried no strong entity tag (none, a weak one, or a value
that is not a quoted string) is read and hashed
again within the 5 seconds of a read, since equal metadata say nothing about
its bytes. Known limit: the 15-second budget and the concurrency of 4 apply
only before the transaction; on a storage that sends no strong entity tag the
reused copies are read again one by one under the lock, each with its own 5
seconds and without a shared budget, so a large group can run past the server
function limit and roll back. A copy that changed makes an address without a quarantined copy
`stale`, and answers `503 unavailable` for one with a quarantined copy. When every item applied, the approval locks the records of the
images it writes (it answers busy, writing nothing, when one is gone), writes
their bytes after the live change and before the status change and the commit, and
deletes its records in the same transaction, so they disappear exactly when the
approval commits. The public asset route signs a content-addressed address only
on committed evidence of its workspace: a live product cover or branding field
shows the address, or the input of an applied proposal names it in an image
field of its kind, an unchanged address the input repeats included; otherwise,
and for a content-addressed name outside the proposal image kinds, it answers
`404` without asking the storage. The evidence is for an address, not for one
write. The approval's live change and status change commit together, so a copy
written before the commit at an address without other evidence is served only
once the approval that wrote it committed, never during that approval and never
after one that did not end `applied`, whatever publication records exist; a
copy written again at an address that already has committed evidence (a
repair, a second proposal of identical bytes) is served at once. A signed link
lasts an hour, so this is checked before signing rather than by any record a
later attempt writes. A UUID-named image is not affected. The workspace's approval lock it holds, and the refusal of
every address with an unresolved delete (below), keep each reused public copy
there until the commit. Publishing before the commit, and checking every reused
address under that lock, mean committed live state never points at an object
that was missing at the commit, also after a crash; a reused copy is known to
match by its hash before the transaction and, at the commit, by the strong
entity tag of the response that was hashed or by hashing it again. Only a delete outside the
application, a loss in the storage, or an application delete that the storage
carries out more than 10 minutes after it was sent can remove a committed
object later: an application delete of a public copy is sent only after its
unresolved mark committed, the mark is cleared only once the storage confirmed
or refused that delete, and a sweep that finds under the lock a mark newer than
the record's 15 minutes, set after it listed the record, sends nothing.

When the approval does not end `applied` (it ends `stale`, `failed` or
expired, a write fails, a lock wait runs out, or the status change or the
commit fails), it withdraws its attempt right after the transaction: each
record is handled in short transactions of its own under the workspace's
approval lock. An object the attempt tried to write is deleted first, except when a
live field shows the address or an applied proposal sets it in one of the five
image fields of its input (an address that appears only in another field, such
as a description, does not count); a record whose object the attempt never tried to write is only dropped. Before
the delete is sent, a first transaction marks the record with the time of the
coming delete (`delete_unresolved_at`) and commits; the delete is sent after that
commit, outside the lock, and a second transaction under the lock clears the mark
and removes the record once the storage confirmed the delete, but only while the
record still carries the mark this withdrawal or sweep wrote: one whose mark a
later sweep replaced meanwhile changes nothing, so it never clears the mark of a
delete still in flight. A withdrawal that finds a record already marked leaves
it, and its object, to the sweep that marked it. While the mark
exists, every approval whose effect sets the address answers `503 unavailable`
and changes nothing, so a delete still in flight, or one that outlives a process
or a database connection that died after sending it, never removes an image a
later approval published. When the
write of an image ended without a definite answer (no answer within its 5
seconds, a connection error, a server error), the storage may still store it
after this delete, so the withdrawal deletes the object but keeps its record,
and the minute sweep deletes the object once more after the record's 15 minutes
and only then removes the record; a write the storage refused (a `4xx` answer)
is withdrawn like any other. The record's 15 minutes then count from the end
of that write, not from the start of the attempt. This rests on the storage
finishing or abandoning a write it accepted within 10 minutes of receiving it;
the signed write itself expires 60 seconds after it was signed. An approval
checks before each write that it starts within 5 minutes of committing its
publication records, or it answers `503 unavailable` and writes nothing more;
the check is per write, so images of a group written before it ran out are
withdrawn like those of any approval that did not end applied. A record is
due for the sweep only 15 minutes after its start, those 5 minutes plus the 10
of the storage, so a process that dies during a write, whose record no
withdrawal restarts, still leaves the storage the full 10 minutes after the
latest write it could have started before the sweep deletes the object. A delete the storage refuses (a
`4xx` answer other than `404`) cannot land later, so the mark is cleared and the
record stays for the sweep. A `404` answer whose body is a complete S3 error
document (an `Error` root closed at the end of the body, no comment or
processing instruction in it, exactly one `Code` element directly under the
root) with the code `NoSuchKey` counts as a confirmed delete: the code is read
from the answer, not checked against the bucket. The record is then removed, except
after a write without a definite answer (above), where the withdrawal keeps it
and restarts its 15 minutes. Any other `404` (an empty body, or one that cannot
be read within its size limit or deadline, a proxy page, a missing bucket
`NoSuchBucket`, another code, a document cut off or carrying a comment)
counts as a delete without a definite answer. When the delete ends without a definite answer (no
answer, a connection error, a server error), or the process dies after sending
it, the storage may still carry it out later, so the record keeps its mark; the
minute sweep deletes the object again 15 minutes after the mark, under the same
assumption, and only then removes the record, so a retry after that publishes
the image again. Once the withdrawal of an attempt without such a
write succeeds, the attempt has left neither a record nor a public copy behind.
A record it cannot remove (the lock wait runs out, the storage
configuration cannot be read, the delete fails, or the process died first)
stays, and the minute sweep retries it: it removes every record of an image
kind this release knows whose start, or whose last delete without a definite
answer, is more than 15 minutes ago,
under the same lock, where it checks again that the record is still due: a
record another sweep marked after this one listed it is left as it is, with no
storage request and no change to the record. It always deletes its object with the same
exceptions, since it cannot know whether the attempt wrote it, 50 workspaces
and 20 records per workspace per run, and leaves a record it again cannot
remove for the next run, with the time of that attempt, so it moves behind the
other records. A public object written by an approval that did not end
applied is therefore removed once the sweep reaches its record and that
workspace's storage answers, unless a live field shows its address or an
applied proposal sets it in an image field. A record names no bucket: when the
workspace's storage connection changed in between, the delete goes to the
current bucket, the record is removed and the copy in the earlier bucket
stays until someone deletes it there.

**Cleanup.** After a decision commits, the quarantined images of the decided
proposals, of the image kinds this release knows, are released: under the
workspace's proposal lock, their rows are
marked released when no pending, unexpired proposal of the same key still
attaches them. Then, for each image, a short transaction under the key's lock
that completion takes marks the row with the time of the coming delete in
`delete_unresolved_at`, if the row is still released, and commits; a completion
that revived it meanwhile keeps the row and its object. The object delete is
sent after that commit, outside any transaction, and a second short
transaction under the key's lock removes the row once the storage confirmed
the delete, or records the failed attempt, only while the row still carries the
mark this step wrote; a step whose mark a later step replaced after the grace
below changes nothing. While the mark exists, the sweep and another release leave the row
alone and a completion of the same image by that key answers `503 unavailable`
instead of reviving the row, so a delete in flight, or one that outlives the
process that sent it, never removes a new quarantined copy. A delete the
storage refuses (a `4xx` answer other than `404`, such as `AccessDenied`)
clears the mark and leaves the row released and invisible, and the sweep
retries it; a busy step leaves it the same way. A bucket policy that refuses
deletes therefore leaves such rows counted toward the key's limits, and the
refusal logged on every sweep run, until the storage permits the delete; it
never blocks a completion of the same image. A `404` answer with a complete
S3 error document whose one direct code is `NoSuchKey` (as above) counts as a
confirmed delete, the code read from the answer
and not checked against the bucket, so the row is removed; any other `404`,
also one whose body cannot be read within its size limit or deadline, counts
as a delete without a definite answer. A delete that ended without a definite answer, or whose process
died, keeps the mark: for 10 minutes the sweep leaves the row alone, then
deletes the object again and removes the row once that delete is confirmed,
and the image can be uploaded again. The 10 minutes count from the time the
step was given, read before it waited for its database connection and the
key's lock, not from the moment the delete was sent, so a step that waited
leaves the storage less than 10 minutes after its delete.
The workspace's approval lock is never held across these storage requests. This
follows an applied, stale or failed
approval, a reject, a withdrawal, a recorded expiry, the revocation of a key
(every image of that key of a kind this release knows) and a purge. An image held by an approval in progress
is released only after that approval ends. The sweep
(`sweepQuarantinedImages`) finishes every released image, releases every row
left pending for 10 minutes by a completion that did not finish (also when a
pending proposal of its key repeats its address in an image field: no proposal
can have attached a row that was never written), and releases every
image older than 7 days that no pending, unexpired proposal of its key
attaches, and every image of a revoked or deleted key, 50 workspaces and 200
images per workspace at a time. Images a pending proposal attaches are left
out in the database query itself, so they never fill a batch and an image
behind them is never starved; the query reads the image fields of each
operation from the stored input exactly as the application does. Every "every"
of this section covers only the image kinds this release knows: rows and
publication records of another kind are left out the same way in every
selection that releases, removes or withdraws (the sweep and its choice of
workspaces, a release after a decision, on revocation and on purge, the
publication sweep, the settlement of an approval's publication records),
before any limit and any update, so they stay exactly as they are and never
fill a batch. A quarantined image row of such a kind still counts toward its
key's image count and byte limits; a publication record counts toward no
limit. The same
sweep removes expired upload candidates (see Upload) and unfinished publication
records (see above). Workspaces, images, upload candidates and publication
records are each taken longest waiting first, by the time of their last failed
removal (recorded in `sweep_attempted_at`) or else their creation or start,
so rows whose removal keeps failing move behind the others, inside a workspace
and across workspaces. A workspace whose storage configuration cannot be read,
whether the lookup answers an error or rejects, records that time on every
released image and upload record the step listed, in one write per step (for
upload records only while the step's budget lasts; a rejection then counts as
a failed workspace), so it cannot stay ahead of the healthy workspaces either. It runs on the existing minute tick,
at most once every 50 seconds per server process, independently of the
[download file sweep](storage.md#download-file-prefixes), each with its own
failure and its own budget of 10 seconds: the `/api/internal/dispatch-email`
cron route runs both after e-mail and refund dispatch, and the Node ticker
starts both before the dispatch and awaits them beside it. On the cron route
both aim to end 50 seconds after the tick started, 10 seconds before the
60-second function limit, and neither starts when the dispatch before them
already reached that end. These ends are scheduling targets, not a guaranteed
return time: no step starts after them, but the wait for a pool connection is
not counted, and statements each bounded on its own can together run past
them (below). Within
its budget the three kinds of work, in this order, quarantined images, upload
candidates and publication records, each get an equal share of what is left
among the kinds that have work at the start of the run, and what one kind
leaves unspent goes to the kinds after it, so deletes that keep hanging in one
workspace's quarantine cannot keep the sweep from the publication records of
another. A step
(a release, an image's removal, a publication record's withdrawal) starts only
when what is left covers a lock wait of at least 250 milliseconds and 1 second
for its storage delete; its lock waits get what is left minus that second, and
its delete, the lookup of the storage endpoint included, gets at most 5 seconds
and what is left, so the sweep's lock waits and storage requests end by its
end, and the 10 seconds before the function limit are for its database
statements and the answer. Every statement that lists work or records an
attempt, the first query for the workspaces included, runs with a statement
timeout and a lock timeout of what is left, but at least 1 second; one that
runs out, for example behind a migration that holds an image table, lists
nothing or records nothing, so that part of the run ends and its rows wait for
the next run. Each statement of a release (the proposal lock, the selection of
the rows and their marking as released) runs with a statement timeout of what
is left of that step's lock wait, set again before each of them, and none
starts once it is spent: the release then changes nothing and its rows wait
for the next run, so a slow release query cannot take the share of the kinds
after it. That allowance starts only once the release holds its database
connection: the wait for a connection from the pool is not counted in it, so
after a long wait the release can still run its statements past the end the
sweep gave that step. A failing sweep is logged and never stops the tick
or the other sweep. A step whose database or storage call rejects is logged
and counted, the sweep goes on with the other workspaces, and a run with any
such failure answers its count, which the tick logs as a failed run. The
storage orphan report counts a quarantined object whose row exists as
`pending` and a published content-addressed image a live field shows as
`referenced`.

**Rolling back.** Migration `0169_change_proposal_images` only adds three
tables and their indexes: `change_proposal_images` (with its release time) and
its index on `created_at`, `change_proposal_image_uploads` and its indexes on
the key and on `created_at`, and `change_proposal_image_publications` and its
index on `started_at`. Each `CREATE INDEX` locks only its new, empty table; the
foreign key of each table to `tenants` takes a `SHARE ROW EXCLUSIVE` lock on
`tenants`, which blocks writes to `tenants` (not reads) until the migration
transaction commits, a moment since nothing is scanned.

Migration `0170_key_download_files` adds a nullable `sweep_attempted_at`
column without a default to each of the three tables (constant time; each
table's `ACCESS EXCLUSIVE` lock is held until the migration commits), and a
nullable `delete_unresolved_at` column with a timestamp format check to
`change_proposal_images` and `change_proposal_image_publications` and a
nullable `pending_since` column with the same check to
`change_proposal_images`, and a nullable `first_deleted_at` column with the
same check and the nullable `completed_digest` and `completed_extension`
columns (a digest and an extension check, and a check that both are set or
neither) to `change_proposal_image_uploads`; each check reads its table once
under that lock, which `0169` created moments before or
which holds only rows of unreleased proposals. A release before it ignores these
columns: `8141fd15` has no schema, statement or query that names any of the
three tables, so it never reads or writes these columns and never meets their
checks.

The release on production when proposed images were added, `8141fd15`,
predates `0169`. What it does with what this release stores and answers is
proven by `scripts/change-proposal-image-rollback-8141fd15.test.ts`, which
holds literal copies of its schemas and parsing steps:

- It ignores the three tables, and its shop image routes refuse a propose-mode
  key (`403`). Quarantined and candidate objects stay private under prefixes
  its public route never reads; after rolling forward, the sweep of this
  release removes them.
- A pending `product.update`, `product.create` or `settings.update` that
  attaches a quarantined image is an operation it knows: the row, its
  before/after effect, the key receipt and the owner view parse as before. It
  publishes nothing, so approving such a proposal there sets the field to an
  address that has no public copy on either release, and after rolling
  forward the sweep removes the quarantined bytes. Uploading and proposing the
  same image again does not repair the field: the same bytes get the same
  address, the field already shows it, so the effect sets no image and the
  approval writes no public copy. Repair it with an upload in the owner's
  editor, which gives the image a new address, or clear the field first and
  then propose the uploaded image again. Reject such proposals or leave them
  pending until rolling forward; do not approve them there.
- A `stale` event note `image_unavailable: …` reads like any other note within
  its 500 characters.
- A product cover or a branding field (`logoUrl`, `logoDarkUrl`, `faviconUrl`,
  `ogImageUrl`) that an approval set to a digest address parses, since its
  address schemas accept any root-relative path. Its public asset route
  `/api/public/assets/:kind/:file` accepts only random-id file names
  (`<uuid>.<ext>`) and answers `404` for `<sha256>.<ext>`. Visitors see a
  missing cover or logo where the image is shown, the browser's default
  favicon, a share preview without an image, and e-mails sent meanwhile with a
  logo image that does not load. The public copy stays in storage (that release deletes only avatar
  objects; its storage orphan report lists the copy as unreferenced, as a
  report only), and the address is served again after rolling forward.
- It serves a public image the way this release does: a `302` to a presigned
  link that asks the storage for `image/svg+xml` and `attachment` for an SVG.
  An SVG this release stored with `content-disposition: attachment` under a
  random-id name, a product cover, a branding image or a course cover, still
  loads in an `img` element and downloads when its address is opened
  directly, on both releases. An SVG uploaded on `8141fd15` during the rollback
  is stored without that header, so a provider that ignores signed response
  overrides serves it without `attachment`, also after rolling forward.
- A `change-proposal` notification keeps the key name in `authorDisplay` and
  the group in `contextId` and `snippet`, as that release writes them; it drops
  the typed `changeProposal` field when it parses the row, so the bell names
  the key and the group as before.

A panel tab or a CLI of that release talking to this release's server: the
begin answer of a shop image upload for a propose-mode key carries
`servePath: null`, which its client refuses as not matching the contract (that
release's server refused such a key anyway); a direct-mode key's answers and a
completion answer parse as before, without the `quarantined` flag. Its panel
loads a pending proposal's content-addressed image from the public address,
which has no copy before approval, so it shows the address with its note that
the image is not shown.

Before such a rollback, count the pending proposals that attach a
content-addressed image:

```sql
select count(*) from change_proposals
where status = 'pending' and input::text ~ '/api/public/assets/[a-z-]+/[0-9a-f]{64}[.]';
```

and the products and workspaces whose live image fields show one:

```sql
select
  (select count(*) from products where cover_url ~ '/api/public/assets/[a-z-]+/[0-9a-f]{64}[.]')
  + (select count(*) from tenants where concat_ws(' ', logo_url, logo_dark_url, favicon_url, og_image_url) ~ '/api/public/assets/[a-z-]+/[0-9a-f]{64}[.]')
  as count;
```

Both are conservative candidate searches, not exact counts. The first
matches such an address anywhere in the stored input, so a proposal whose
description quotes one counts, and it counts a proposal still stored as
`pending` whose expiry has passed. The second matches a product cover or a
branding field that contains such a path anywhere, because a cover or branding
field also takes an absolute URL, so a URL of another origin that contains one
counts too. A count that is not `0` is a list to inspect, not a finding: read
the matching fields of each candidate first. Keep unapproved during the
rollback, as above, only the pending proposals whose expiry has not passed and
whose image field holds such an address; report as missing on that release,
until rolling forward, only the product covers and branding fields whose
root-relative path, or whose absolute URL on the shop's own origin, names such
an address. A URL of another origin that merely contains the path does not
count. Nothing is deleted.

Before rolling back past `8141fd15`, delete the `change-proposal` notifications
first: the step is at the end of [Download files](#download-files).

## Download files

A propose-mode key with `shop:catalog:write` can propose new files, new
versions and removals for the files of a digital-download product. Nothing it
stages reaches a buyer until the owner approves a proposal that attaches it.
The use-cases are in `core/server/usecases/change-proposal-files.ts` and the
operations in the registry (`change-proposal-operations.ts`); the routes are
the [download file routes](shop-management-keys.md#download-files) a
direct-mode key uses.

| Who | Sees |
|---|---|
| The key | its own staged files (name, type, size and, for a copy, its source; the SHA-256 only of a file it uploaded itself) and its receipts; never the bytes, a download link or a fingerprint of a copy |
| The owners | the effect (the product's file list before and after), `proposedFiles` on the owner view, and, while the proposal is pending, a 60-second download link to the staged bytes |
| Buyers | nothing until an approval attaches the file; from then on, the file like any other file of the product |

**Staging.** The key stages a file exactly as a direct-mode key does: the
upload, completion, copy and discard routes are of route class `direct` and
run their handler, which needs `proposal:asset:upload` with
`proposal:submit:catalog` (a propose-mode key with `shop:catalog:write` holds
both; one with only `shop:settings:write` gets `403`), and the copy also
`product:read`. The staged file is private: it lives under
`<workspace>/product-downloads/key-files/<key id>/<file>/`, which no route
serves to a key or a buyer ([Download file prefixes](storage.md#download-file-prefixes)),
and it counts against the key's staging limits
([Download files](shop-management-keys.md#download-files)).

**Proposing.** The three file write routes store a proposal instead of running
their handler, alone or in a [group](#groups):

| Operation | Input | Effect |
|---|---|---|
| `download.add` | `{ productId, stagedFileId, versionNote? }` | the product's file list gains the staged file as a new file |
| `download.replace` | `{ productId, replacesAssetId, stagedFileId, versionNote? }` | the staged file becomes the next version of `replacesAssetId` and supersedes the previous latest version |
| `download.remove` | `{ productId, assetId }` | the file version leaves the list, and the newest remaining ready version of its lineage becomes the latest |

The effect compares the product as `{ exists, type, files }`, where `files`
lists every ready file of the product with its `id`, `lineageId`,
`versionNumber`, `latest`, `fileName`, `contentType`, `sizeBytes`,
`fingerprint` (the file's SHA-256, `null` for a file uploaded in the product
editor) and `versionNote`, sorted by id and without timestamps. The new file's
id is the staged file's id, so the dry run and the approval create the same
file and their effects compare equal. The dry run attaches or removes the file
in its rolled-back transaction and makes no storage request; a removal's
storage delete is dropped with the rollback. A removal may name only a `ready`
file of the product: a file the owner is still uploading in the product editor
(`pending`) is in no snapshot, so its removal would show no effect, and it is
refused at submit, alone or in a group, with `400 validation` "Only a ready file
can be removed by a proposal" (the key's file list already shows that file as
`pending`); an approval's replay refuses it the same way, and the owner's own
delete and a direct-mode key's live removal keep removing any file. A dry run of
one of the three file operations whose effect is empty is refused with
`400 validation` as well, so no file proposal with an empty effect is stored;
so is a `product.set-access` whose list equals the live one
([Product access](#product-access)). The other operations store an empty
effect, and its approval applies the command, which changes nothing. Every stored file proposal therefore compares
the product's ready file list, and a list that changed after the proposal in
any way (another file attached, replaced or removed, or an upload of the
product editor completed, live or by another approval) makes the approval
`stale`.

Before the dry run, the submission checks read-only that the staged file is
one this key staged and that no proposal holds it other than one that ended
`stale` or `failed`: a pending proposal holds it, and so does a rejected,
withdrawn or expired one until the release after that decision (or the minute
sweep) has discarded it, so that release always finds the file; the
transaction that stores the proposal locks the staged row and checks again,
then links the row to the new proposal. A file is therefore held by at most one
pending proposal, and a group cannot attach it twice. A file of another key, a
discarded, unknown or held file, also one an ended proposal has not released
yet, answers `400 validation` with the field error
`stagedFileId: Must be a file this key staged that no other pending proposal
attaches`, and nothing is stored; a file the key discards while its own
submission is running gets the same answer, since a dry run that finds no file
checks the file again. The key may still discard a file a pending
proposal holds; an approval of that proposal then ends `stale` (below).

**Owner link.** `GET /api/change-proposals/:id/files/:fileId`
(`getChangeProposalFileLink`) answers the verified owner in their own session,
with `proposal:read`, a short-lived download of a staged file that the pending,
unexpired proposal `:id` attaches and still holds: it asks the storage whether
the object exists and has the recorded size (5 seconds at most), as the
approval does, and answers
`{ "download": { "url", "expiresAt", "fileName", "sizeBytes" } }` with
`cache-control: private, no-store` and `referrer-policy: no-referrer`. `url` is
a signed `GET` of the staged object, valid for 60 seconds, that asks the
storage for `response-content-disposition: attachment; filename*=UTF-8''<name>`,
`response-content-type: application/octet-stream` and
`response-cache-control: no-store`, so the file is always saved, never shown,
and the bytes never pass through the application. The link is a short-lived
bearer capability: whoever holds the address can fetch the file until it
expires. The server never logs it and its answer is never cached. A key, an
admin, an unverified owner and an owner viewing as a member get `401` or `403`;
another workspace, a decided or expired proposal, a file the proposal does not
attach or no longer holds, and an object the storage reports missing or of
another size than the recorded `sizeBytes` get `404`; a malformed id is `400`; any other storage failure is answered with its
error. With the CLI, `proposals file <id> <file id> --out <path>` streams the
file through this link, never printing the link, into a new temporary file next
to `--out` that only the account running it can read (mode `0600`), writes every byte, and moves it onto `--out` only when the bytes
written are `sizeBytes`, and stops reading without writing the chunk that would
go past `sizeBytes`; it refuses an existing `--out` without `--force`, and a
download that breaks off or has another size removes only the temporary file,
so an existing `--out` is never truncated or removed. `proposals show <id>` and
`proposals group show <id>` list the files a proposal or each item attaches and
the command that downloads each one while it is pending ([CLI](cli.md)).

**Approval.** The approval of a proposal this release cannot apply, or of a
group that holds an item it cannot apply, reads and checks no staged file,
before or inside the transaction ([Approval](#approval)). Otherwise, before
the approval transaction opens, the approval reads each
staged file the proposal (or every item of the group) attaches and, when the
proposal still holds it, asks the storage whether its object exists and has the
recorded size. These file checks run at most 4 at a time
(`CHANGE_PROPOSAL_APPROVAL_FILE_CHECKS.concurrency`), each storage request
within 5 seconds (`KEY_DOWNLOAD_STORAGE_DEADLINES.headMs`), and every storage
request starts and ends within one wall-clock budget of 25 seconds. The
approval waits for each database read of a staged row and for the read of the
storage configuration only until that budget ends: a read that has not
answered by then, or answers after it, ends the checks with `503 unavailable`
as below, whatever it answers later, instead of counting the file as gone or
answering a configuration error. The approval stops waiting, but the read itself
is not cancelled: a stalled read keeps its database connection until the
database answers it. A group holds at most 50 items of any
operation. Only a `download.add` or `download.replace` item reads its staged
row, and only one whose proposal still holds its file asks the storage; a
`download.remove` makes no storage request. A key holds at most 20 staged
files at a time and each is held by at most one pending proposal, so an
approval asks the storage about at most 20 objects, and 20 requests 4 at a
time are 5 rounds of at most 5 seconds. The other 35 seconds of the 60-second server
function (`SERVER_FUNCTION_LIMIT_MS`, the `maxDuration` in `vercel.json`) are
the target for the checks of the public image copies (at most 15 seconds,
[Images](#images)), the transaction and the answer; they are not reserved, so
an approval whose connection pool is held by such stalled reads can still wait
longer for its transaction. None of these file checks runs under
the workspace's approval lock; an image a proposal attaches, alone or in a
mixed group, has its public copy checked before the transaction too. When that
public copy passes, the approval neither reads the quarantined copy nor writes
a public one: under that lock it checks the public copy again, by its metadata
when the earlier read carried a strong entity tag and by reading and hashing it
otherwise. A storage failure of the check before the transaction answers its
error before the transaction opens. When the public copy does not pass and the
key holds no written, unreleased quarantined copy, the proposal ends `stale`
under that lock without another storage request. Otherwise the approval reads
the quarantined copy under that lock and checks its hash, and only when every
item applied writes the public copy before the commit, each storage request
within its own 5 seconds ([Images](#images)). A row that is gone or no longer
held by the proposal, an object the storage reports missing and a different
size count as gone. A check that cannot start with at least 1 second of the
budget left, a check whose staged row or configuration read has not answered
within the budget, or any
storage failure other than a missing object on a request whose 5 seconds the
budget shortened, ends the checks with `503 unavailable` and `Retry-After: 5`;
any other storage failure of a request that had its full 5 seconds, a timeout
included, is answered with its error, the first in the order of the items when
several fail. Either way nothing is decided and the proposal or group stays
`pending`. Inside the transaction, after the proposal or group lock, a group's
advance locks (its courses, products and stock rows among them) and the
quarantined image rows of the proposal, and before a single proposal locks its
product, the approval locks each attached staged row of the
proposing key and checks that it is the row it read before the transaction
(id, key, object key, size, SHA-256, held by this proposal). The storage
confirmed only that the object exists with the recorded size; the SHA-256 is
compared between the two database reads, not with the object. A key cannot
write a staged object, since the server writes it by a copy under a file id of
its own, but bytes replaced with others of the same length outside the
application are not detected. The owner link and the approval each resolve the
workspace's current storage connection, and a staged row names no bucket: when
the owner changes the connection between the review and the approval, the
approval checks, and attaches, the object at the same key in the new bucket.
Both are outside this check. A file that is gone makes the proposal `stale` with the note
`file_unavailable: The proposed file <staged file id> is no longer available,
so the proposal cannot be applied; nothing was changed` on its `stale` event,
and nothing is applied; in a group every file is checked before any item
applies, and one gone file makes the whole group `stale`, with that note on
the item that attaches it and the usual note on the others (the first such
item in group order). The approval holds each staged row until it commits.
The minute sweep, the key's discard and the release after a decision lock the
staged row, delete it and record an owed deletion of its object in one
transaction, and delete the object after that commit while holding only the
owed-deletion row, so a delete whose answer is lost leaves no staged file to
attach or propose. Every one of these paths must lock the staged row to remove it, so it
waits for an approval that holds the row: after the approval commits the row
is gone (attached) and there is nothing to discard or sweep, and a path that
removed the row first leaves the approval nothing to lock, so it ends `stale`.
Between the checks before the transaction and its row lock the key's discard
can remove the row and then the object; the approval then finds no row to
lock and ends `stale`. The sweep commits the removal of a staged row before it
sends the delete, so a delete whose answer is lost never leaves that row
proposable. The
attach makes no
storage request: the new product file points at the staged object, and the
staged row is deleted in the same transaction. A removal's storage delete runs
after the commit; for an object under `key-files/` its owed deletion stays
recorded until the minute sweep confirms a delete
([Download file prefixes](storage.md#download-file-prefixes)). The `files`
lock takes the product row `FOR NO KEY UPDATE`, then its stock row
`FOR UPDATE`, then the product row `FOR UPDATE`, the order a live file write of
a direct-mode key and a draft deletion take, so an approval and a live file
change wait for each other instead of deadlocking.

**In the owner panel.** A file proposal shows one **Files** row, built from
the effect's two file lists matched by id and from `proposedFiles`. A new file reads "Added: workbook.pdf ·
PDF · 12.4 MB · fingerprint 3f6c9a0e12bd", a new version "New version of
workbook.pdf: version 2 → 3 · PDF · 12.4 MB → 13.1 MB · fingerprint
3f6c9a0e12bd" (with the new name on its own line when the new version is named
differently), and a removal "Removed: workbook.pdf version 2 · PDF · 12.4 MB",
followed by the version that becomes current, the version that stays current
or that no version of the file is left. Only when the file list after the
removal holds no ready file does the row add "This is the product’s only file.
If the product is published when you approve, it stays published with nothing
to download."; a list that changes after the proposal makes the approval
`stale`, so only the product's publication can still differ when it applies.
The type is shown by its label (PDF,
EPUB, ZIP, MP3, M4A, MP4, PNG, JPEG; any other type as its raw value). The
fingerprint shows the first twelve characters of the SHA-256, with the full
value as the element's title and for assistive technology, as for a proposed
image; a file uploaded in the product editor has no fingerprint and shows none.
A version note is shown under the file, and a copy names its source ("Copy of
version 2 of a file from “Creator Workbook (print)”", or "Copy of version 2 of
a file from a product that no longer exists"). File names, version notes and
product titles are text a key or a person wrote, and each sits in its own
`<bdi>` element, inside the row and inside the confirmation. The lines that
show them, in the row, in the confirmation and in a group confirmation, break
anywhere, so a 255-character name with no space wraps at 390 px instead of
running past the edge of the dialog.

While the proposal is pending, the row of a new file or a new version has
**Download file**. It asks the [owner link](#download-files) route, shows
"Preparing the download…" while it waits, and then navigates to the returned
address, which the storage answers as an attachment to save; the page never
shows the address and never previews the file. While it waits the button keeps
keyboard focus and is marked `aria-disabled` and `aria-busy`, so the busy
label is announced, and a second press asks nothing. A `404` replaces the
button with the warning "This file is no longer available; approving changes
nothing.", in the warning style of a proposed image that cannot be loaded, and
moves focus to the warning; any other failure keeps the button and says the
download could not be started. When `proposedFiles` says the proposal no longer holds
the file, the row shows the same warning instead of the button. A decided
proposal shows the row without either.

The confirmation is built from the same data. A new file: "“workbook.pdf” (PDF,
12.4 MB, fingerprint 3f6c9a0e12bd) will be added to “Field Guide (digital)”.
Everyone who has access to this product, current buyers included, can download
it at once." A new version that keeps the name: "A new version of
“workbook.pdf” (PDF, 13.1 MB, fingerprint …) becomes version 3 in “Field Guide
(digital)”; buyers get the new version."; one named differently names both
files: "“workbook-2027.pdf” (PDF, 13.1 MB, fingerprint …) becomes version 3 of
“workbook.pdf” in “Field Guide (digital)”; buyers get the new version." A new
file or a new version that is a copy adds its source, because approving gives
the bytes of the other product's file to everyone with access to this one: "It
is a copy of version 2 of a file from “Creator Workbook (print)”.", or "It is a
copy of version 2 of a file from a product that no longer exists." A removal:
"Buyers of “Field Guide (digital)” will no longer be able to download
“workbook.pdf” version 2." followed by the version that becomes or stays
current, or that no version of the file is left. "Nothing else changes."
follows, as after any sentence that names every changed field; when the file
list changed in any other way than the one proposed change, the confirmation
names the operation and counts the changed fields instead. A removal whose file
list after holds no ready file adds the only-file sentence above, and a
proposal that attaches a file adds "If the proposed file no longer exists,
approving does nothing." A group with a file item is approved like any other group:
its confirmation repeats the sentence of each file item, with the copy source
as above; a file added to a product an earlier item of the group creates reads
"… will be added to “Field Guide (digital)”. Everyone who later gets access to
this product can download the file." instead of naming current buyers. An item
whose file a later item of the group replaces, so that the file is in its
product's file list after the last file item of the group but not as its
current version, says buyers can download it only as a previous version, since
a replaced version stays downloadable under the previous versions: "“field-guide.pdf”
(PDF, …) will be attached to “Field Guide (digital)” by this step, but a later
change in this group replaces it, so buyers can download it only as a previous
version." An item whose file is not in that final list, or whose product a
later item deletes, says "… but a later change in this group removes it or
deletes the product, so no buyer gets this file." A removal item says buyers
lose the file only when the file was in the product's list before the first
file item of the group; a file an earlier item attached reads "“field-guide.pdf”
version 1, which an earlier change in this group attaches to “Field Guide
(digital)”, is removed again by this step, so no buyer gets it." A removal
item names the version that becomes or stays current only when no later item
changes the product's files, and compares it with the list before the group.
It adds the only-file sentence when an item's removal
leaves its product no ready file and no later item of the group changes that
product's files, and "If the proposed file no longer exists, none of the
changes is applied." when an item attaches one ("If one of the 2 proposed files
no longer exists, none of the changes is applied." for two distinct files).

An approval that ended `stale` because a file was gone, the note code
`file_unavailable` on its `stale` event, is explained in the settled notice and
in its history row as "The proposed file is no longer available, so nothing was
changed. It has to be staged and proposed again."; the row's status reads "Not
applied: file no longer available" and its timeline entry "Not applied: the
proposed file was no longer available", without the note code. The other items
of its group keep the generic label.

**Release on decisions.** After a decision commits, the files of the decided
proposals are released, never failing the decision: a rejection, a
withdrawal (by the key, or by revoking or purging it) and a recorded expiry
discard the staged file in two steps. First one database transaction removes
the staged row and records the owed deletion of its object; it needs no
storage, and once it committed the file can no longer be attached or proposed.
When it is busy or does not run, the file stays staged and linked to the ended
proposal until the minute sweep removes it. Only then is the object deleted,
which needs the workspace's storage configuration; a delete that cannot be
sent or fails stays owed, and the sweep retries it. A `stale` or `failed` approval only lets
go of the file, which stays staged for the key until it is discarded or its 7
days pass, so the key can propose it again without uploading it again; an
applied attach has made the file a product file. Revoking a propose-mode key
also discards the staged files of that key at once, and a purge discards the
files whose proposal has ended. The minute sweep never removes a staged file a
pending, unexpired proposal holds, even after its 7 days; it also removes a
file still linked to a rejected, withdrawn or expired proposal, in case the
release after that decision did not finish.

**Rolling back.** The release on production when these operations were added,
`8141fd15`, ends at migration `0167` (there is no `0168`; the releases after
it added `0169` and `0170`), so a rollback to it also retreats past
`0170_key_download_files`; the tables and columns it then
ignores are listed under the [key rollback](shop-management-keys.md#rollback).
What that release does with what this release stores is proven by
`scripts/change-proposal-download-rollback-8141fd15.test.ts`, which holds
literal copies of that release's schemas and parsing steps:

- A `download.add`, `download.replace` or `download.remove` proposal, alone or
  as a group item, passes that release's stored-operation shape check, its
  input is a JSON record and its `files` effect a before/after change, so the
  owner list, show and summary, the key's list, show and withdrawal, a
  rejection and a key revocation read it as before. Its panel shows the
  proposal with the unknown-operation notice and **Approve** disabled, where
  the page of this release shows its file row and approves it (In the owner
  panel, above). Its approval ends
  `stale` with the note `This release does not know the operation
  "download.add", so the proposal cannot be applied; nothing was changed` before
  any target lock, and nothing is applied; in a group that item halts the group
  and nothing of it applies.
- That release has no download file route for a key (`404`); the owner's file
  routes and buyer downloads answer as before. It never releases or sweeps a
  staged file: a rejection or withdrawal there leaves the staged row linked to
  its proposal and the object in place, private; an approval there leaves the
  row linked to a proposal that is now `stale`. After rolling forward, the
  minute sweep of this release removes a file linked to a rejected, withdrawn
  or expired proposal, and any other staged file 7 days after staging or once
  its key is revoked, expired or purged, but never a file a pending, unexpired
  proposal holds: a proposal left pending during the rollback keeps its file,
  and the file's bytes count against the key's staging limits, until it is
  decided or expires, also after those 7 days. A file linked to a proposal
  that ended `stale` is free for its key to propose again until the sweep
  removes it.
- Its storage orphan report lists everything under
  `<workspace>/product-downloads/` and has no inventory of the staging tables,
  so it reports the key's staged files, upload objects under `key-uploads/` and
  objects whose deletion is owed as unreferenced, as a report only; it does not
  list the quarantined images under `image-asset-quarantine/`.
- A `stale` event note `file_unavailable: …` reads as any note within its 500
  characters.
- A product file an approval attached is a `ready` file row there, served and
  deleted by its stored object key like any other file; that release neither
  selects nor parses the `sha256` column. It serves the object with the row's
  file name and type as signed response overrides, so the object's stored type
  `application/octet-stream` shows only with a provider that ignores
  overrides, the same on both releases.
- The storage probe's `signedResponseOverrides` is part of an answer only and
  never stored; that release's diagnostic schema drops it.
- This release adds no notification kind: a file proposal raises the
  `change-proposal` notification that `8141fd15` already knows.

A panel tab or a CLI of that release talking to this release's server meets
the [`proposedFiles`](#owner-view) key and fails to parse the answers that carry
it until it is reloaded or updated; after a rollback the server no longer sends
it. Before the rollback, count the proposals it can no longer apply:

```sql
select count(*) from change_proposals
where status = 'pending' and operation like 'download.%';
```

**Rolling back past `8141fd15`.** The notification kind `change-proposal`
first shipped in `8141fd15`; its parent release `b6a8634a` and every earlier
release have a closed list of notification kinds without it and parse every
notification row they read against that list. Before rolling back to such a
release, delete those rows:

```sql
delete from notifications where kind = 'change-proposal';
```

If this step is skipped, that release throws on such a row: listing the
notifications of an owner whose page holds one, and marking one read, answer
`500` until the rows are deleted or the release rolls forward; its unread
count still counts them. The rows only point the owner to the proposals, which
stay listed under [Change proposals](#owner-panel) after rolling forward.

## Product access

A propose-mode key with `shop:catalog:write` can propose the whole list of what
a product grants: the courses, modules and lessons its access items name. A
purchase does not copy that list. Access is resolved on every request from the
current access items of every product the member holds an active grant for
(`core/server/usecases/entitlements.ts`), so a changed list applies at once to
everyone who already has access to the product, current buyers included: they
get what the new list names and lose the access this product gave them to what
it no longer names, unless another product they hold grants it; a preview
lesson stays open to every signed-in member, and staff keep their access. The
download files of a product and the spaces
that name it are not part of this list.

What an item grants (`core/server/usecases/access.ts`):

| Item | Grants |
|---|---|
| `{ level: "course", courseId }` | every module attached to the course, with every lesson in it, inside that course |
| `{ level: "course", courseId, excludedModuleIds }` | the same without the excluded modules; they stay closed only inside this course |
| `{ level: "modules", courseId, moduleIds }` | each module itself, in every course it is attached to |
| `{ level: "lessons", courseId, lessonIds }` | each lesson itself, in every course that uses it |

The `courseId` of a `modules` or `lessons` item does not limit where its modules
or lessons open; it names the course they were chosen from.

Exclusions apply only inside the course whose item names them
(`buildAccessLookup`). For each course, a module is closed inside that course
when every `course` item for that course among all the member's products
excludes it and no `modules` item of their products names it; a `lessons` item
still opens its lessons. A module attached to two courses and excluded by a
`course` item for one of them stays open inside the other for a member who
gets the other course as a whole, from the same product or from another one.

A lesson sits in every course of every module that holds it; these places are
ordered by module creation time, then by the module's course order
(`lessonLocations`), and the first of them is the lesson's first course. A
lesson opens when the member's items open it in any of these places
(`locateAccessibleLesson`): the lesson player with its media, editions and
attachments, completion, discussions, discussion search and the reach of
lesson-thread notifications check every place; a preview lesson still opens in
the player, with its media, editions and attachments, to any signed-in member
without that check, while completion and discussions of it still require a
place their items open. Where a member is sent or
progress is recorded follows a course that opens the lesson for them:

- a lesson-thread notification (the e-mail link and the course of the in-app
  notification) names, for each member, the first place their items open when
  the notification is first stored; staff get the lesson's first course, so
  does a member it opens there. A retried delivery of an already stored
  notification links the e-mail into the first place their items open at the
  retry, and for staff into the lesson's first course at the retry (the
  lesson's own link when no course holds it then), while the in-app notification keeps the course stored
  with it;
- the next lesson (`GET /api/student/lessons/next` and the CLI's
  `student next`) is taken from the first course that opens the lesson for a
  member, or from the lesson's first course when none does; staff walk the
  lesson's first course. It is the lesson that follows the place chosen, so
  when one course holds the lesson in two modules, the walk goes on from the
  module that opens it;
- completion and un-completion take the course the member is viewing as an
  optional `courseId` (the lesson player sends the course it shows) and are
  recorded under it when it opens the lesson for the member (for staff, when
  it holds the lesson), otherwise under the first course that opens it; a
  request without `courseId`, as from the CLI or an older player, is recorded
  under the first course that opens it. Archived courses count only when no
  active course opens the lesson: an archived viewed course, or an archived
  first course, is passed over for the first active course that opens it,
  because progress summaries and the navigation skip archived courses.
  Un-completion also removes the lesson from the member's own progress of the
  named course when that course holds the lesson but is not the course the
  request is recorded under, so a completion recorded there
  while it was open does not come back. The lesson leaves both rows in one
  database transaction, so a failed request removes it from neither and a retry
  finishes the job. Un-completion creates no progress row: when the member has
  none in the course the request is recorded under, it answers that course's
  empty progress and writes nothing there. A named course that does not hold the
  lesson, or that belongs to another workspace, is never written. Once the
  request settles, the player shows the progress the server holds: the course
  it shows, and the course the request was recorded under when that is
  another one, each read again from the server. After a completion from
  **Mark as completed** recorded under another course, the player replaces its
  address with that course's address of the lesson (no new history entry),
  keeping its edition, thread and heading fragment, so a reload or a later
  visit reads the completion there and can undo it. **Complete and continue**
  moves to the next lesson without that replacement, so the history entry of
  the completed lesson keeps the address the member opened;
- the last-viewed position (`POST /api/student/progress/last-viewed` and the
  CLI's `student last-viewed`) is recorded for a member only when the named
  course opens the lesson for them, in the named module when one is sent;
  otherwise it is refused as `forbidden` and nothing is written. Staff, and a
  request without a lesson, are not checked. The lesson player sends it only
  when the lesson is an open row of the course tree it shows, naming the module
  and chapter of the first open row of the lesson when an earlier row of it is
  locked (the breadcrumbs show that row too, and the previous and next lessons
  and the continue action are read from that row, never naming the lesson
  itself). It sends it once per course and
  lesson it shows, and only once the tree has an open row of the lesson, so a
  tree that reads after a failed read still records the position;
- a lesson hit on the search page links only into a course of the member's
  navigation whose tree opens the lesson. While course trees are still
  loading, a hit that no loaded tree opens is held back; once loading ends, a
  hit that no tree opens, including when the tree of the course that would
  open it failed to load, is listed without a link among the hits whose lesson
  does not resolve. A course's own discussion search covers only the lessons
  that course opens.

Releases before this rule pooled exclusions: a module excluded by a `course`
item for any course stayed closed in every course the member got as a whole,
and a lesson was checked only in its first course, in the first module that
holds it. The change only opens content. A course item's exclusions for one
course are now a subset of what was pooled, and a lesson open in its first
course is still open there, so no member loses a module or a lesson. Members
gain:

- (a) a module excluded by a `course` item for one course, inside another
  course it is attached to that a `course` item of theirs grants as a whole
  (without excluding it), from the same product or another one. This includes
  a stale exclusion: a module moved entirely from course A to course B keeps
  the stored exclusion for A, which closed it in B before and no longer does,
  even when B is its only course;
- (b) a lesson whose first course does not open it for them while another
  course that holds it does, for example a member who gets only the second
  course of a shared module;
- (c) a lesson that also sits in another module, of the same or another
  course, that their items open while the first module holding it is excluded
  for them.

Count the modules and the products of case (a) in a workspace before deploying
(replace `acme` with the workspace id):

```sql
with excluded as (
  select p.id as product_id, item->>'courseId' as course_id, excluded_id
  from products p
  cross join lateral jsonb_array_elements(p.access_items) item
  cross join lateral jsonb_array_elements_text(coalesce(item->'excludedModuleIds', '[]'::jsonb)) excluded_id
  where p.tenant_id = 'acme' and item->>'level' = 'course'
)
select count(distinct e.excluded_id) as modules, count(distinct e.product_id) as products
from excluded e
join course_modules m on m.tenant_id = 'acme' and m.id = e.excluded_id
where exists (select 1 from jsonb_array_elements_text(m.course_ids) other where other <> e.course_id);
```

The query counts candidates, not member gains: distinct excluded modules now
attached to a course other than the one the exclusion names (a module still
attached to that course or moved away from it entirely alike), and distinct
products whose `course` items exclude them. A member gains such a module only
while they also hold a `course` item for another of its courses. It does not
count cases (b) and (c).

**One check.** `checkProductAccessItems`
(`core/server/usecases/product-access-items.ts`) is the one check of an access
list. The owner's access editor (`updateProductAccessItems`, also reached by an
admin), product creation (`createProduct`, so a direct-mode key's
`POST /api/m2m/shop/products` as well) and the approval of a `product.create` or
`product.set-access` proposal run it:

- every course exists in the workspace and is not archived;
- every module of a `modules` item, and every excluded module of a `course`
  item, exists and is attached to the item's course;
- every lesson of a `lessons` item exists and sits in a chapter of a module
  attached to the item's course.

A course, module or lesson of another workspace is never found. For an owner
or admin session the check answers `400 validation` with one of the messages "Product access items may
only reference existing, active courses", "… existing modules", "… existing
lessons", "Product access moduleIds must belong to the item courseId",
"Product access excludedModuleIds must belong to the item courseId" or
"Product access lessonIds must belong to the item courseId through its modules
and chapters". The courses of all items are checked first, so a course that
does not exist or is archived in a later item answers the course message even
when an earlier item names a module or lesson that fails; after that, the
module and lesson messages are for the first item in the order of the list
that fails. A shop management key gets one message for every reason the check,
or the write's refusal of an archived course, refuses its list: "Product access
items may only reference active courses of this workspace, and modules and
lessons that belong to the item courseId". The
check reads the courses and the modules of the whole list in one query each,
the ids of the named lessons that exist in the workspace in one query that
reads no lesson content, and the workspace's modules once when the list has a
`lessons` item that names an existing lesson, whatever the number of items, so a
long list costs the locks it runs under no more round trips than a short one,
and its memory grows with the named ids and the workspace's modules, not with
the content of the lessons it names.

Stored lists are not rewritten. The owner's editor checks and writes the list
only when the list it is sent differs from the stored list item by item (items
and the ids within an item compared in any order, repeats ignored), not by what
the items grant: a list that splits one `modules` item into two that open the
same modules is checked again. A save that resends the stored list, as the
checkout consent save of the product editor does, writes only the checkout
consents and leaves the access list as it is stored when the write runs, so it
succeeds for a product whose stored list the check would refuse, an archived
course included, and never writes back a list it read after another editor
changed it; with no consents either, it writes nothing. Changing the list is
refused until every item passes. A `product.create` or `product.set-access` proposal is
checked at its approval and ends `failed` when its list fails it, as does a
`product.create` proposal stored before the check existed.

The check is a point-in-time check. It reads the courses, modules and lessons
when the list is written. Of the rows the check reads, only the courses are
locked (`FOR UPDATE`) until the write commits; modules and lessons are not. The
write also locks the product row it writes. A staff module detach
locks the course row first, so it waits while the write or an approval holds
that course. The owner's editor runs the check before its write takes the
course locks, so a detach can still commit between the check and the lock,
and any detach can run after the commit. A chapter edit or lesson move takes
no course lock, so it can run during or after the check. A list that passed
can therefore later name a module or lesson its course no longer reaches. The
access issues report (`GET /api/products/access-issues`)
lists a stored module of a `modules` item or lesson of a `lessons` item that the
item's course does not reach.

Three paths write access items without the check: the content import
(`core/server/usecases/m2m-import.ts`), the legacy importer
(`adapters/db/importer.ts`), and lesson deletion (`deleteLesson`), which removes
the deleted lesson from every `lessons` item. Lesson deletion deletes the lesson
first and then writes each product that names it, up to 3 times when the
product is busy. An attempt that gets the lock on the product row removes the
lesson from the list stored in it, so it never writes back a list an editor
replaced in the meantime. It adds no course, so it neither locks nor checks the
courses the list names, and an archived course in the list does not stop the
cleanup. A successful answer is the lesson's references collected before the
deletion. A product that stays busy does not stop the cleanup of the other
products and the request still answers success; the server log names that
product, and the answer does not. A product that is gone, or no longer names the
lesson, when its row is locked needs no cleanup: nothing is written or logged for
it and the request goes on. Any other error during the cleanup, thrown by the
database or returned because the previous version of the product cannot be
recorded, stops it and answers `500`, although the lesson is already deleted:
products cleaned before it stay cleaned, the one that failed and those after it
are left as they were, and neither the answer nor the server log names them. In
every case deleting the lesson again answers `404`. A product that was not
cleaned keeps the id of the deleted lesson and
records no version until a list without that id is saved; saving the unchanged
list keeps it. The id opens no lesson. When a module also still names the
lesson, a member who holds the product sees that entry as accessible and its
course as at least partly accessible, and opening the entry answers `404`. The
access issues report lists the id under the product's `missingLessonIds`, so
the operator finds the product there and removes the id from its list. An import key with
`import:content-write` updates a product it imported only while that product is
unpublished, but an unpublished product can still have members with active
grants from earlier sales or owner grants. A re-import therefore changes what
they open at once, with no proposal or owner approval, and its list can name
modules or lessons outside the item's course.

**Proposing.** `POST /api/m2m/shop/products/access` takes `{ id, accessItems }`
and nothing else: `checkoutConsentDefinitionIds`, which the owner's editor also
sets, is refused with `400`. `id` may be a `$proposal:` reference to the product
an earlier item of the same [group](#groups) creates; the group dry run replays
that item first. A propose-mode key gets `202` with a receipt, which carries the
ids the key sent and nothing about the courses. A direct-mode key reaches the
live handler, `updateProductAccessItems`, which needs `product:access:write`; no
scope grants a key that capability, so it gets `403` and nothing changes. A
physical product cannot grant access items (`400`), as in the editor. The CLI
command is `shop products access <productId>` ([CLI](cli.md)).

The route's input refuses a list that repeats an item (two items that grant the
same, ids in any order) or an item that repeats an id, with `400 validation`;
the owner's editor accepts both. A proposal may exclude any module attached to
the item's course, including one that other courses also use; the exclusion
holds only inside that course.

The effect compares the product as `{ exists, accessItems }`, so it is
`{ "accessItems": { "before": [...], "after": [...] } }`, each list as stored and
as sent. Lists are compared item by item: items in any order, ids within an
item in any order, repeats ignored; two lists that grant the same through
differently shaped items (a module list split into two items, intersecting
exclusions) count as different, which can only make a proposal stale or let a
change of nothing through to the owner, never treat a different grant as the
same. A list equal to the live one in this comparison would change nothing and is refused at submit with `400 validation` ("Invalid product access
payload: it would change nothing the owner can see"); the list is stored and
applied in the order it was sent.
The dry run runs the use-case with the identity of the owner who issued the
key and rolls back; it does not run the check, and it writes a list that names
an archived course, so the submission of a `product.set-access`, or of a
`product.create` that grants a list, alone or in a group, is accepted or refused
for the same reasons whatever the courses, modules and lessons it names. The
approval runs the use-case with the session of the approving owner, and with
it the check.

**Locks and outcomes.** The dry run and the approval lock the courses the new
list names first (`FOR UPDATE`, in id order, as the live write of access items
does), then the product row (`FOR NO KEY UPDATE`) and its stock row, as for a
product update; the use-case then writes the list, and at the approval refuses
an archived course. A `product.create` likewise locks the courses its list grants before it
creates the product. In a [group](#groups), the dry run and the approval
first lock, in one statement and in id order, the courses that the
`product.set-access` items name, the `product.create` items grant, the
`course.update` items rename or change who can see, and the `course.archive`
and `course.restore` items name, before any item locks a product row; each of
those items requests its courses again when it runs, which takes nothing new
for a course that pass locked; a course the pass did not find and that
exists again by then is locked at that point, after other rows, where a lock
timeout or deadlock answers busy.
A course that an earlier item of the group creates exists only inside the
transaction, so it is not locked in advance; it is locked when its item runs. The dry run and the approval of a group
that holds an item this release cannot apply lock no course, and neither does
the approval of a group found expired under its lock
([Approval as one unit](#approval-as-one-unit)). The owner's editor and the content import also lock the courses
before they write the product. When Postgres aborts the editor's write as a
deadlock victim, or a lock or statement wait runs out, the editor answers
`503 unavailable` ("The product is busy; nothing was changed, retry the
request") and nothing is written. The approval is `stale` when the product's
list no longer equals, in that comparison, the "before" the owner saw, `failed` with the
`validation` error when the list no longer passes the check (a lesson moved out
of its course, a course archived or deleted), and `applied` otherwise, with the
product as `appliedResourceId`.

**Owner view and panel.** The owner view of a `product.set-access` carries
[`accessLabels`](#owner-view), the titles of every course, module and lesson of
both lists and, when one is, `archivedCourses`, the archived courses of either
list, all read at read time for display only. A page reads the titles of
every access proposal on it together, in queries of at most 10,000 ids each
(Postgres binds at most 65,535 parameters in one statement), so a page that
names more ids than that still reads. A replaced list changes what
its holders open only within what the items of either list reach: a whole
course with every module and lesson attached to it, a module with its lessons
in every course that uses it, a lesson in every course that uses it, so also
in courses neither list names; another product's items keep granting what
they grant.

The panel shows one row, "Included access", with both lists in words: "the
whole course “Intro course”", "the course “Intro course” without its module
“Extras”", "the module “Basics” in every course that uses it (chosen from
“Intro course”)", "the lessons “Welcome”, “Goodbye”, each in every course that
uses it (chosen from “Intro course”)". An id that no longer exists reads
"something that no longer exists" with the id, a course, module or lesson
title that another one of the same kind in either list also bears is followed
by its id ("“Introduction”
(lesson-2)"), so replacing one with another of the same title still reads as a
change, an archived course is followed by "(archived)", and an empty list reads "no course, module or lesson". In Polish the confirmation leads in with "after approval the product
will give access to the following content:", so the phrases that follow are in
the nominative, and an empty list reads "no courses, modules or lessons".
Course, module and lesson titles each sit in their own `<bdi>` element, and the
phrases break anywhere.

While the proposal is pending, the row adds a warning when the list after
approval names an id that no longer exists or an archived course: as the shop
is now, the list does not pass the shop's check and approving would change
nothing unless that changes before the owner approves. A decided proposal shows
the row without the warning.

The confirmation reads "Buyers of “Field guide” will get access to: the whole
course “Intro course”. For everyone who already has access to this product,
current buyers included, this product grants what this list names at once and
stops granting what it no longer names; access that something else gives them,
such as another product, a free preview lesson or a staff role, stays. Nothing
else changes."; for an empty list it says that the product will no longer grant
any course, module or lesson and that for everyone who has access this product
stops granting what it granted at once, while access that something else gives
them stays. When the
list does not pass the check as the row's warning describes, the
confirmation leads with "As the shop is now, the new list of what “Field guide”
grants does not pass the shop’s check, so approving would change nothing; if it
passes the check when you approve, it applies as follows." and then gives the
sentence above: the approval checks the list again, so a course restored or a
lesson moved back in the meantime lets it apply. A group
confirmation adds one access sentence per product, for the list that the
product's last access item in the group leaves, since every item applies in one
transaction and no holder ever gets a list an earlier item sets; the cards of
the group still show each item's lists before and after. The sentence compares
the list before the product's first access item with the list its last item
leaves: when the two name the same items (compared item by item in any order, repeats
ignored) it says that the proposed list is the same as the list it started
from (or that both grant nothing) and that approving makes no net change to that
list, so nobody who has access gains or loses anything through it. It does not
say what the product grants now: it compares the two stored lists. The
product's list makes the approval stale only when its live list then differs, in the same
comparison, from the list before the product's first access item; a list the
owner reordered, or changed and restored, before the approval does not make it
stale. Titles that share a name get their ids from the labels of all the
product's access items, so a lesson replaced by another of the same title two
items later still reads as a change. The warning comes from every access item
of the product, each checked with its own list and labels, so an earlier item
whose list names an archived course or an id that no longer exists warns even
when the last list passes. For a product an
earlier item of the group creates it reads "Everyone who later gets access to
the new product “Starter Pack” will get access to: …" (or "The new product
“Starter Pack” will not grant any course, module or lesson."), and when any of
the product's lists does not pass the check the sentence leads with "As the
shop is now, a list of what “Starter Pack” grants that the group sets does not
pass the shop’s check, so approving would apply none of the changes; only if
every change of the group passes its checks when you approve does the group
apply, with the list as follows.". This is what the dialog says, not all that
approval checks: every item of the group must also pass its own validation,
its stale checks and its replay, or nothing applies. For a draft that a later
`product.delete-draft` of the group deletes, the confirmation makes no claim
about what the product will grant; it keeps only the warning, without the list,
when one of its lists does not pass the check.

A `product.create` that grants a list shows it in its framed record as the
entry "Included access", in the same words as the row, and its confirmation
adds "Everyone who later gets access to the new product “Starter Pack” will
get access to: …" after the sentence that creates the product. In a group that
sentence is given for such an item unless a later `product.set-access` item of
the group sets the new product's list or a later `product.delete-draft` item
deletes it. An unavailable initial grant is still shown with its warning,
even if a later step replaces the grant or deletes the draft. The later list
is labelled as proposed, not as access the group is sure to grant. The owner
view reads the original grant titles and archived status in the same workspace
as the proposal; the key receipt does not include them.

A course from an earlier step is named by the last name proposed for it in the
group and identified by its creation step, not treated as missing. A live
course is named by the last proposed rename and its step unless the owner view
observes a changed live name, a missing course or an archived course. Labels
say "proposed" unless the change was applied.

`proposals show` and `proposals group show` print the titles under `names:`,
with control and direction characters as visible escapes. They distinguish
missing and archived courses from references. The group review labels names
from its steps as proposed unless the group was applied. A pending group with
an unavailable grant shows the warning and marks a later list as conditional
on the whole group succeeding. `--json` prints the stored references and ids
unchanged.

**What the key learns.** A key with `shop:courses:read` reads the ids, names
and structure of the workspace's courses, modules and lessons
([Course structure routes](shop-management-keys.md#course-structure-routes));
a key without it sees their ids only in the access items of the products it
lists. A
submission is refused only for its shape, a repeated item or id, a physical
product or a list equal to the live one, which the key reads; none of these
depends on the courses, modules and lessons it names. The outcome of an
approval, `failed` or `applied`, is on the key's receipt once an owner has
chosen to approve. A direct-mode key that creates a product with access items
learns whether its list passes the check as a whole, under one message for
every reason.

**Rolling back.** The release on production when this operation was added,
`8141fd15`, does not know `product.set-access`; what it does with what this
release stores is proven by
`scripts/change-proposal-download-rollback-8141fd15.test.ts`:

- A `product.set-access` proposal, alone or as a group item, passes that
  release's stored-operation shape check, and its `accessItems` effect is a
  before/after change, so the owner and key lists, shows, rejections and
  withdrawals read it as before. Its panel shows the unknown-operation notice
  with **Approve** disabled, and its approval ends `stale` with the note
  `This release does not know the operation "product.set-access", so the
  proposal cannot be applied; nothing was changed` before any target lock;
  in a group that item halts the group and nothing of it applies.
- That release has no `POST /api/m2m/shop/products/access`, and its product
  creation and owner editor do not check where a lesson sits, so after a
  rollback they accept the lists this release refuses.
- That release applies a pending `product.create` without the course, module
  and lesson checks, as it always did for the creates submitted to it: its
  creation refuses only a course that does not exist in the workspace or is
  archived. A pending create, alone or in a group, whose list would end
  `failed` on this release, for a module or a lesson that does not exist or
  is not part of its course, can therefore be applied there and stays live
  after rolling forward. Keep the pending `product.create` proposals with access items, and
  their groups, unapproved during the rollback. This is read from that
  release's source (`createProduct` in `core/server/usecases/products.ts` and
  the product repository's `create`), not tested.
- A panel tab or a CLI of that release talking to this release's server fails
  to parse an owner view that carries `accessLabels` until it is reloaded or
  updated; after a rollback the server no longer sends it.
- Exclusions per course store nothing new. That release pools exclusions again
  and checks a lesson only in its first course, so the members who gained a
  module or a lesson with this release ([Product access](#product-access))
  lose it again at once. A list with such an exclusion that an approved
  `product.set-access` wrote counts among them. That release also links every
  lesson-thread notification and walks the next lesson in the lesson's first
  course, and drops the `courseId` a lesson player of this release sends with
  a completion, recording it under the lesson's first course. Completions this
  release recorded under another course stay in that course's progress, parse
  there, and count in that course wherever its access rule opens the lesson
  there; its un-completion looks only in the lesson's first course, so such a
  completion cannot be cleared until rolling forward. A last-viewed write this
  release refused stored nothing.
- A lesson-question or thread-reply notification this release stored names,
  in its `courseId`, the course through which that recipient reaches the
  lesson, which can be another course than the lesson's first. That release
  reads it as an ordinary string and links it to
  `/my/courses/<courseId>/lessons/<lessonId>`; for the members of cases (b) and
  (c) its access rule does not open the lesson in that course, so the link
  opens a page they cannot see. Nothing fails to parse.

Before the rollback, count the proposals it can no longer apply:

```sql
select count(*) from change_proposals
where status = 'pending' and operation = 'product.set-access';
```

the candidates among the pending creates it would apply without the checks
(a candidate search: it counts every pending create with access items, also
one whose list passes and one whose expiry has passed):

```sql
select count(*) from change_proposals
where status = 'pending' and operation = 'product.create'
  and jsonb_typeof(input->'accessItems') = 'array' and input->'accessItems' <> '[]'::jsonb;
```

and the modules and products whose exclusions close again, with the query in
[Product access](#product-access).

## Courses

A propose-mode key with `shop:courses:write` (which needs `shop:courses:read`)
proposes a new course and a new course name, each through its own route
([Course write routes](shop-management-keys.md#course-write-routes)),
changes of who can see a course ([Course reach](#course-reach)) and a new
description of a course ([Course description](#course-description)). All of them
belong to the courses family: the submission needs `proposal:submit:courses`
and `course:catalog:read`, checked by the same `authorizeProposalFamily` as
every other family, for a single and a grouped proposal alike.

| Operation | Input | Target | What the approval does |
|---|---|---|---|
| `course.create` | `{ name }` | a new course | creates a course with that name, private (`publiclyVisible: false`), not archived, with no modules, no description, no image and no sales address |
| `course.update` | `{ id, name }` | the course `id` | changes the name of that course and nothing else; an archived course can be renamed |

This section describes `course.update` with a name alone, a rename; with a
visibility or a sales address it is a [reach item](#course-reach), and with a
description alone a [description item](#course-description). The input is
strict: any other key is refused with `400`, so a `course.create` or
`course.update` can never set the image or the modules of a course, and a
`course.create` never sets a description; a course a group creates gets new modules from
[`module.create`](#lessons-and-modules) items of that group. The name as sent must be
well-formed Unicode on one line, without control, bidirectional formatting or
line separator characters, as the fields of a sender proposal; it is then
trimmed and must not be empty, the live course name rule, and it follows the
[reference rules](#references). The id of a rename follows the id rule of the
course read routes (at most 200 characters, no NUL, well-formed Unicode), so
a malformed id answers `400` before any lookup; a `$proposal:` reference to a
course the group creates passes it.

Both run a use-case of `core/server/usecases/course-management.ts` on
repositories bound to the proposal transaction: `course.create` the live
`createCourse`, and `course.update` `renameCourse`, which writes the name and
no other column of the course row. They run in the rolled-back dry run with
the identity of the owner who issued the key, and at the approval with the
session of the approving owner. A rename writes the same version of the
previous course that a rename in the editor writes, authored by the approving
owner. Neither
changes the public content version, except that a rename of a course whose
public flag (`publiclyVisible`) is set moves it, as the editor's rename does,
also while that course is archived. Separately, a course has a public page
only while it is public and not archived, so only then does its public page
show the new name.

The stored effect of a `course.create` records `exists` from `false` to
`true` and, each with a `null` before, `name`, `description` (empty),
`publiclyVisible` (`false`), `archived` (`false`) and `moduleOrder` (empty);
the image and the sales address, both left empty, do not appear in it. The
effect of a `course.update` is the name before and after, together with
`publiclyVisible` and `archived`, each with the same value before and after,
as the course had them at submission. The name is read exactly as stored,
surrounding whitespace included, for the effect and for the comparison at
approval; the version of the previous course is built from the course as the
editor reads it, as an edit in the editor builds it. A rename to the
name the course already has is refused with `400` as a change of nothing. The
approval is `stale` when the stored name, the public flag or the archive state
of the course at approval differs from the one the effect recorded at
submission: a rename then changes a public page the review did not name, or
no longer changes one it did. A `course.update` locks the
course row (`FOR UPDATE`, as the live archive and the product access writes
lock courses) before it reads it. A course id that names no course of the
workspace, another workspace's included, is refused at submission with
`404 Course not found`, the answer of the course read route, and nothing of
that course is read or touched.

**References.** In a group, a `course.update` may rename, and the access
items of a `product.create` or `product.set-access` may grant in `courseId`,
a course an earlier `course.create` item creates ([References](#references)).
The product access check of such an item runs at the approval, after the
course exists in the transaction. Approving a group of a `course.create` and a
`product.create` that grants the new course creates both or neither: when
the product item fails, no course remains.

**Owner view.** For a target course that exists when the view is read, the
owner view of a course proposal carries the course's live name as
`targetLabel` and `targetCourse` with whether it is publicly visible and
whether it is archived: the course of a rename or of a
[reach item](#course-reach), and the created course of an
applied `course.create` or of an applied `course.update`, a rename or a reach
item, of a course its group created. A pending `course.create` and a pending
`course.update` of a course its group creates carry neither (`targetLabel` is
`null`). `changeProposalCourseReview`
in `core/domain` reads the proposed name of a `course.create`, and the names
before and after of a `course.update` with the live visibility of
`targetCourse`, `null` when no live course is read, and has no review for a
reach item or a [description item](#course-description). The owner panel and the owner CLI show a new course and a rename
as their own review ([Course review](#course-review)), which takes the reach of a rename from its
effect and compares it with `targetCourse`.

## Course reach

A propose-mode key with `shop:courses:write` also proposes changes of who can
see a course: making it public or private and its sales address, with
`course.update`, and archiving and restoring it, with `course.archive` and
`course.restore`, each through its own route
([Course write routes](shop-management-keys.md#course-write-routes)). Keys
issued with that scope before these operations existed can propose them as
well. As with every proposal, nothing changes until the owner approves.

| Operation | Input | What the approval does |
|---|---|---|
| `course.update` | `{ id, name?, publiclyVisible?, salesUrl? }` with at least one of the three; `salesUrl: null` removes the address | writes the columns the input names and no other |
| `course.archive` | `{ courseId }` | archives the course |
| `course.restore` | `{ courseId }` | restores an archived course |

A `course.update` that names `publiclyVisible` or `salesUrl`, a
`course.archive` and a `course.restore` are **reach items**; a `course.update`
of a name alone is a rename and stays as [Courses](#courses) describes it. The
input is strict: any other key, a description for one, is refused with `400`.
The id of a `course.update` may be a `$proposal:` reference to a course an
earlier item of the group creates; the `courseId` of an archive or a restore is
a live course id only, and a reference there is refused with `400`, in a group
and outside one. A course id that names no course of the workspace is refused
with `404 Course not found`.

**Sales address.** A proposed `salesUrl` must start with the literal
`https://`, hold at most 2,000 characters, contain no whitespace, control,
bidirectional formatting character, backslash or unpaired surrogate, have no
`@` before the first `/`, `?` or `#` and no `%` in its host, parse as an
`https` address with a host, and pass the stored course schema exactly as sent;
it is stored as sent. An address already stored is compared and shown exactly
as stored. The course repository reads a course only when its stored address,
trimmed, parses as a URL and starts with `https://` in any letter case (the
stored course schema), and a reach item is submitted and applied only after
that read, so the rule
for a proposed address is stricter than what a readable stored one may hold: a
stored address can parse and still have a user name, a backslash, a `%` in its
host or more than 2,000 characters. When an approval would open the public
page of a course (it becomes public while not archived, or is restored while
public) and the item proposes no `salesUrl`, such a stored address, one the
course read accepts and the rule for a proposed one refuses, fails the submission with
`400`: a `course.update` with a message asking to propose a new `salesUrl`, or
`null`, in the same item, and a `course.restore` with a message asking to have
a sales address change approved first, which an archived course allows, and
then to propose the restore. A visibility update that itself proposes a valid
`salesUrl` or `null` is not refused, whatever address is stored.

**Kept facts.** The effect of a reach item records each field it changes with
its value before and after (its changed entries) and, as entries whose
`before` equals `after` (its kept entries), the facts of the table below that
it does not change, also when the input repeats a current value: the facts
about the course that its review states and, on every reach item, the course's
preview lessons:

| Item | Kept entries |
|---|---|
| `course.update` naming `publiclyVisible` | `publiclyVisible`, `archived`, `salesUrl`, `placedModuleIds`, `previewLessonIds`, `previewsOpenElsewhere`, each unless the item changes it |
| `course.update` naming `salesUrl` but not `publiclyVisible` | `publiclyVisible`, `archived`, `previewLessonIds`, and `salesUrl` unless the item changes it |
| `course.archive` | `publiclyVisible`, `previewLessonIds`, `previewsOpenElsewhere` |
| `course.restore` | `publiclyVisible`, `salesUrl`, `placedModuleIds`, `previewLessonIds`, `previewsOpenElsewhere` |

A `name` the item changes and `archived` for an archive or a restore are
changed entries. `placedModuleIds` lists the modules of the workspace whose
course list names the course, `previewLessonIds` the preview lessons their
chapters place, and `previewsOpenElsewhere` those of these preview lessons that
another course of the workspace places which is public and not archived, a
test of each preview lesson of the course. Every reach item records
`previewLessonIds`; the sentences of a `course.update` that names `salesUrl`
but not `publiclyVisible` do not use it, and the group rule below does. The
lists are deduplicated and ordered by the code units of each id. They are ids
and flags read from the rows of the course's own workspace; no lesson content
is read.

The facts are read in three steps, at submission and at approval alike:

1. the course's name, visibility, archive state and sales address, as stored,
   after the course row is locked;
2. the ids of the modules placed in the course and the number of lesson
   placements of each, with the statement that locks those module rows;
3. within the bounds below, and when the course places a module, the preview
   lessons and the test of each, with one more statement: it reads the
   chapters of exactly those locked module rows, the preview flags of the
   lessons they place and, for the test, the other public, not archived
   courses of the workspace and the modules that place them, which it does not
   lock.

Each kept entry is the one value these steps read, on both sides. After the
item writes, the dry run and the approval read the course's name, visibility,
archive state and sales address, and whether it exists, again, and build the
changed entries from the fields the input names (`archived` for an archive or a
restore) only. Only the changed entries count as a change: an item whose
changed entries are empty is refused with `400` as a change of nothing,
whatever it keeps. The approval compares every entry, kept ones included, and
ends `stale` when one moved. The kept entries are part of the stored effect,
which only the owner reads: the key's receipt, status and errors carry none of
them, and a stale reach item answers the key the same `stale` as any other.
The titles the review shows for modules and lessons are read when the owner
views it and are not compared; neither is lesson content, nor the access and
list rules the member sentences describe.

**Locks and bound.** A reach item locks the course row `FOR UPDATE` and then
the rows of the modules that place the course `FOR SHARE`, in id order, at
submission and at approval. It locks no lesson and no product row. A course
row that is missing at its lock answers `404 Course not found` at submission
and ends the approval `stale`. For every reach item, an address-only
`course.update` included, a course that places more than 200 modules, or whose
modules hold more than 2,000 lesson placements, is refused at submission with
`409`, `details.changeProposalCap` `course_reach_size`, from the counts the
locking statement returns and before any lesson id is read; at approval the
same counts end the proposal `stale` with a note that the course grew too
large to review in one step. An approval reads its decision time after these
locks, so a proposal that expires while the approval waits for a module row
is recorded as `expired`, with nothing applied.

**What an approval guarantees.**

1. An approval applies exactly the stored effect or nothing.
2. Every fact about the course that a review sentence states (its visibility,
   archive state and sales address, the modules placed in it, their preview
   lessons and which of those another public, not archived course places) is
   part of the stored effect, as a changed entry with the value before the
   item or as a kept entry, and is compared at approval after the approval
   locked the course row and the module rows placed in it; a moved fact ends
   the approval `stale`, with nothing applied.
3. Writers of the course row and of those module rows cannot commit between
   that comparison and the commit: they wait for the row locks. Among them are
   the course editor and the history restore of a course, a live archive or
   restore, attaching or detaching a module of the course, and an edit of a
   module placed in it. Writers of other rows can commit meanwhile: a new
   module created with the course in its course list, and a change of the
   preview flag of a lesson, a lesson the course places included; so can a
   change of another course that decides whether a shared preview stays open.
   Such a write counts as made after the approval.

No workspace-wide lock and no request deadline are part of this; a reach item
runs inside the transaction bounds of every other operation. A live write by
staff that lands on the course after the approval commits is the
[residual lost update](#residual-lost-update) every approval has.

**Writes.** Each operation runs a use-case of
`core/server/usecases/course-management.ts` on repositories bound to the
proposal transaction, under the identity of the owner who issued the key in
the dry run and of the approving owner at the approval: `course.update`
`updateCourseReach`, and `course.archive` and `course.restore`
`changeCourseArchiveInScope`. Both write the version of the previous course
that the editor writes, authored by that owner. `updateCourseReach` writes only
the columns the input names, so a stored name or sales address the item does
not name keeps its bytes; it moves the public content version when it changes
the public flag, or when the course is public after the item and the item
changes its name or its sales address. `changeCourseArchiveInScope` writes the
archive state and moves the public content version once, as the live archive
and restore do. An archive is refused while the access list of a product of
the workspace names the course, as the live archive is, with `400` at
submission and `failed` at approval, and with the message "A product's access
list names this course, so it cannot be archived until no product names it",
which names no product and counts none.

**Groups.** A group holds at most one reach item per course, compared by the
live id or by the `$proposal:` reference of the course; a second one is
refused with `409 conflict`, "A group changes who can see a course at most
once; put every change of this course into one item; nothing was stored". A
name-only `course.update` of a course may come before its reach item; after
it, it is refused with `409 conflict`, "An earlier item of this group changes
who can see this course; put the new name into that item; nothing was
stored". A `course.update`
may make a course an earlier `course.create` of the group creates public, or
set its sales address. Its kept facts are read from that course inside the
group's transaction, after the earlier items ran: it is private, not archived,
without a stored sales address and without modules or preview lessons, so its
lists are empty. A reach item whose course shares a preview lesson with the
course of another reach item of the group is refused with `409 conflict`,
"This course shares a preview lesson with a course another item of this group
changes who can see; propose them in separate groups; nothing was stored",
judged from the `previewLessonIds` that every reach item records, an
address-only `course.update` included; reach items of courses that share none
stay allowed, and each states its own sentences. A reach item whose recorded
effect the review cannot read, one that records no `previewLessonIds`
included, is refused with `409 conflict`, in a group and outside one, and in a
group, while an earlier reach item is such an item, every later reach item is
refused the same way. The one-item rule and the rename rule are checked
before the dry run, the shared preview and the readable effect after it, and
all of them again under the group lock.

**Review.** `courseReachSentences` in `core/domain/course-reach.ts` builds the
review of a reach item from its stored effect alone, as a list of typed
sentences, per dimension from the transition each kept fact records; module
and lesson titles come from the owner view's `accessLabels`. The owner panel
renders those sentences in English and Polish, and the owner CLI prints the
same English sentences with straight double quotes:

- a page that opens: "The course page becomes open to anyone on the internet:
  its name, description, cover and outline with the modules …." (or "an
  outline with no modules yet"), then "The preview lessons … open with it to
  anyone on the internet, with their content as they are when you approve and
  any edition of them marked for readers." or "No preview lesson opens with
  it.", then "If the modules or preview lessons differ when you approve,
  nothing is applied; their text is not part of that check."; preview lessons
  another public course keeps open are named as already open. A reader who can
  open a lesson can also open the editions of it that are marked for readers,
  so opening a preview lesson opens those too;
- a page that closes says it leaves the public course list and visitors can no
  longer open it, and names the preview lessons that stop being open to anyone;
  a preview lesson another public course keeps open is said to stay open;
- without a page before and after: "Visitors see no change: the course is
  archived, so it has no public page." (or "is not public"), and for an
  archived course whose visibility changes, whether a later restore opens its
  page;
- a sales address the item sets, changes or removes is described by that change
  alone, whatever happens to the page: "The sales address is set to “…”",
  "changes from “…” to “…”", "The sales address “…” is removed.", or, for an
  address the item keeps on a page shown after it, "stays “…”". Every address
  in these sentences, the one a change replaces and the one an item removes
  included, is shown as stored, followed by its site, the host the URL parser
  resolves for it with its port when that is not the default, and the host as
  written when the two differ ("(site …, written as …)"). "Whose destination
  cannot be determined" takes the place of the site as a fallback for an
  address in a recorded effect that the URL parser cannot read; a course whose
  stored address does not parse is not read at all (see the sales address rule
  above), so no reach item is submitted for one, and this text shows only for a
  recorded effect that already holds such a value. The
  sentences that set, change or keep an address end "Where the course
  page links to an external offer, visitors are sent to this address."; the
  removal sentence ends with the removal. No sentence names a product;
- for members: an item that makes the course public, or changes neither its
  visibility nor its archive state, says only "Member access does not
  change."; one that makes it private adds "A signed-in member of this
  workspace who has its address can still see its name and outline."; an
  archive says "An archived course is not on the course list of any member."
  and the same sentence about its name and outline; a restore says "A course
  that is not archived is on the course list of every member whose grants
  cover one of its modules, even one without lessons, or one of its lessons; a
  grant of a whole course counts only for that course.", the rule of the member
  course list: a grant of a whole course covers the modules of that course
  only, so a module or lesson that course shares with this one does not list
  this one through it, while a grant that names a module or a lesson counts in
  every course that places it. No member sentence says which lessons
  open to whom;
- a name the item changes, and that its public page shows the new name when
  the page is shown after the item.

In the owner panel, the card of a reach item shows each changed entry as a row
("Publicly visible", "Archived", "Sales address", "Course name"), never a kept
entry, followed by the sentences as a list under "Once you approve" while the
proposal is pending, or under "What the review stated" otherwise. The approval
confirmation leads with "When you approve, the course “Intro course” changes as
follows:", lists the same sentences with the list of the card, and ends with
"Nothing else changes." under the rule above; a group's confirmation shows the
same lead line and list for each reach item, and the group card shows each
reach item's sentences in its step. A reach item whose stored effect this release cannot read keeps the
generic change list and the general sentence. The owner CLI's
`proposals show` and `proposals group show` print `course (now -> after
approval):` with each changed entry, then `once you approve:` (`what the review
stated:` once decided) with one line per sentence, for each reach item of a
group as well. `scripts/course-reach-sentence-parity.test.ts` renders every
kind of sentence with the CLI and with the formatter the panel's sentences use,
in English, and compares the two texts.

In the panel's sentences every name, title and address is text in its own
`<bdi>` element and is shown whole. A new course name, the earlier and the
new course name of a rename, and the module and lesson titles a sentence names
show the characters that [Lesson and module renames](#lesson-and-module-renames)
lists as visible labels, such as `[U+202E]`, in the panel and in the CLI. The
CLI prints a sales address, its site and written host, and the id of a row
that no longer exists with control, bidirectional formatting and line
separator characters as `\uXXXX` escapes.

## Course description

A key with `shop:courses:write` in propose mode can propose a new description
for a course of its workspace, archived ones included, or the removal of its
description. Keys issued earlier with that scope gain it. The proposal may
stand alone or join a group. It is a `course.update` sent to the update route
of [Course reach](#course-reach), with the description as the only field:

| Operation | Shop route | Body | Stored input |
|---|---|---|---|
| `course.update` | `POST /api/m2m/shop/courses/:id/update` | `{ "description": "…" }`, or `{ "description": "" }` to remove the description | `{ id, description }` |

**Inputs.** The description is plain text of at most 5,000 characters,
stored as sent, without trimming. Line feeds are kept. A tab, a carriage
return and every other character that
[Lesson and module renames](#lesson-and-module-renames) lists as shown with a
visible label, a `[` that opens a literal text shaped like such a label
included, answers `400` with `remove U+XXXX from the description; the review
cannot show it as written`, naming the first such character; a longer text
answers `400` with `at most 5,000 characters`. A body that names any other
field beside the description, `name`, `publiclyVisible`, `salesUrl`, an image
or a field the route does not know, answers `400` with `Send the description
as its own item` on each of those fields, or as a form error for a field
named after a member every JavaScript object inherits, such as `constructor`,
before any of their values is read, and an empty JSON object (`{}`) answers `400` with `A course update names at
least one of name, publiclyVisible, salesUrl and description`. The rename route
`POST /api/m2m/shop/courses/:id` takes no description. The id names a live course: a
[reference](#references) answers `400` on its own, as for every proposal
outside a group, and in an item of a group with `"id" cannot hold a proposal
reference: a course description change names a live course by its id; propose
the description of a course an item of this group creates once that group is
approved`. The description text is checked as every text of an input is
([References](#references)): outside a group a description that starts with
`$proposal:` answers `400`, and in an item of a group one that starts with
`$proposal` answers `400`. An id outside the catalogue id rules answers `400`, and an id that
names no course of the workspace, one of another workspace included, answers
`404` "Course not found". None of these refusals, nor a group rule below,
stores a proposal or a group item; each
comes after the request is written to the key's request history.

**Effect.** The effect stores `description`, with the stored description as
`before` and the proposed one as `after`, and two kept entries whose `before`
and `after` are equal: `publiclyVisible` and `archived`, as the course had them
at submission. At approval the item ends `stale` when the course no longer
exists, or when its description, its public flag or its archive state
differs from the effect's `before`; a change of its name or sales address
since submission does not end it stale. It also ends `stale` when the stored
item is not one the review reads: a target that is not the course its input
names, an input the strict description schema refuses, or an effect other
than those three entries. A stale item writes nothing, and in a group the
whole group ends stale.

**Locks and writes.** The submission and the approval lock the course row
`FOR UPDATE` before they read it, the lock the course editor's save takes, so
a save in the editor waits for the approval and then runs after it. In a group
the course joins the courses the group locks in advance
([Approval as one unit](#approval-as-one-unit)). Approval runs
`setCourseDescriptionInScope` of `core/server/usecases/course-management.ts`
with the session of the approving owner: it records one version of the course
as it was read before the write, the record the course editor makes, writes
the description column and no other column of the course row, and moves the
workspace's public content version when the course is public, also while it is
archived, the rule of the course editor's save. If the description is unchanged,
approval leaves the course, its versions and the public content version as they
are. No member's grants change.

**Group rules.** Each of these answers `409` with `changeProposalGroupItem`
naming the earlier item; no proposal or group item is stored, and the request
stays in the key's request history:

| Refused | Message |
|---|---|
| a second description item for the same course | An earlier item of this group already changes the description of this course; send one description change of this course; nothing was stored |
| a description item after a [reach item](#course-reach) of the same course: a visibility or sales address change, an archive or a restore | An earlier item of this group sets the visibility or sales address of this course, archives it or restores it; send the description change and that course change in separate groups; nothing was stored |
| a reach item of the same course after a description item | An earlier item of this group changes the description of this course; send the course change and the description change in separate groups; nothing was stored |

A description item may share a group with a rename of the same course, in
either order, and with items of other courses, reach items included; the
items apply in their order.

**What the key learns.** The receipt carries the key's own input, the
status, a generic failure code and the note the owner writes when rejecting
it, as every [receipt](#receipts); it never carries the effect, the stored
description, the visibility or the archive state. A key cannot read course
descriptions with `shop:courses:read`. The submission receipt does not state
whether the description would change. A missing course is still refused.

**Review.** The owner CLI prints the target line, `course "<name>", id <id>`
with both shown through visible labels, then `once you approve:`
while the item is pending or `what the review stated:` once it is decided,
and these sentences, in this order:

- `The course's description is replaced by the text below, shown as plain
  text.` or `The course's description is removed.`;
- who reads the change, from the visibility and archive state the effect
  recorded at submission. For a public course that is not archived: `The
  course is public and not archived, so anyone on the internet will see this
  change on its public page and the public course list; members whose access
  includes one of its modules or lessons will see it on their course list and
  the course's page, and staff will see it too.`. For a course that is not
  public: that it has no public page and that staff and members whose access
  includes one of its modules or lessons will see the change on their course
  list and the course's page. For an archived course: that until it is
  restored only staff can read the change, and who will see it once it is
  restored. For a public archived course that includes anyone on the internet,
  on its public page and the public course list. For an archived course that
  is not public, the sentence adds that restoring it does not publish the
  description and that, if the course is public when it is restored, anyone on
  the internet can read the description on its public page and the public
  course list;
- `If, when you approve, the course's description, or whether the course is
  public or archived, differs, nothing is applied.` and `No member's grants
  change.`.

Then it prints `description at submission:`, the description the course had
when the key sent the change, and `description after approval:`
(`description proposed:` once decided), each followed by its text one line
per line, each line after `|`, or `(empty)` for an empty text. Both texts are
shown as text, never rendered as markup; the characters that
[Lesson and module renames](#lesson-and-module-renames) lists show as visible
labels such as `[U+202E]`, which a stored description written in the course
editor can hold, and the CLI writes each line through its terminal-safe text.
`proposals show` of a pending item of a group adds the line that names the
`proposals group show` command for its group. An item the
review cannot read prints `this item could not be read as a course
description change; its stored changes follow as they are` and its stored
fields, the stored texts with the same visible labels, and `proposals list`
marks it `(cannot be read by this version)`.
`scripts/course-reach-sentence-parity.test.ts` compares every sentence of the
CLI with the panel's English text.

The owner panel titles the card "Course description change", names the
course and its id on the target line and states the
same sentences in the owner's language, English or Polish, under "Once you
approve" or "What the review stated", followed by the description in two
columns, "At submission" and "After approval", each a plain text block that keeps its
line breaks; an empty text reads "— empty —". A single confirmation names the
course and its id and repeats the sentences and both texts, and a group view and a group
confirmation show the same on the item's step. An item the review cannot read
lists its stored fields.

**Recorded limits.** The course editor sends a description only when the
text in its form differs from the one it loaded, and then writes that text,
so a save of a form opened before an approval can replace the approved
description. An import that updates a course it imported earlier writes the
course's description from its record, and run after an approval replaces the
approved description (see [Residual lost update](#residual-lost-update)).

## Lessons and modules

A key with `shop:courses:write` in propose mode can propose new lessons, and
new modules in a course that an earlier item of the same group creates. Keys
issued earlier with that scope gain both. Nothing here changes a lesson, a
module or a course that existed before the group: no live module gains a
lesson and no live course gains a module. A direct-mode key gets `403` on
both routes before any handler runs.

| Operation | Shop route | Input |
|---|---|---|
| `lesson.create` | `POST /api/m2m/shop/lessons` | `{ "name": "Clay" }` |
| `module.create` | `POST /api/m2m/shop/modules`, only with `x-proposal-group` | `{ "courseId": "$proposal:<course item>", "title": "Basics", "prefix": "Part 1", "chapters": [{ "name": "Start", "lessons": ["$proposal:<lesson item>"] }] }` |

**Inputs.** Both inputs are strict: an unknown key at any depth, and any id
of the lesson, the module, a chapter or a chapter entry, is refused with
`400`. A lesson name, a module title, a chapter name and a prefix as sent
must be well-formed Unicode on one line, without control, bidirectional
formatting or line separator characters, the checks of a course name; each is
then trimmed and must not be empty, and holds at most 200 UTF-16 code units, a
prefix at most 100. A module has at most 50 chapters in order, each with its
lessons in order, and places at most 200 lessons in all, each lesson at most
once. `prefix` may be left out or `null`, which both mean no prefix; the
module's display name is `<prefix> - <title>`, or the title alone. Lesson content, duration, the preview flag and attachments
cannot be proposed, nor attaching, detaching, reordering or removing anything.

**Only in a group, only of what the group creates.** A `module.create` sent
without `x-proposal-group` answers `400` "A module.create proposal needs a
group: its course and its lessons are created by earlier items of the same
group" before any dry run, and nothing is stored. Its `courseId` must be a
[reference](#references) to a `course.create` item, and each lesson of each
chapter a reference to a `lesson.create` item, of the same group, key and
workspace, earlier in the group; a literal id there answers `400`, for
example `"courseId" must name the course an earlier item of this group
creates, as $proposal:<item id>; a new module goes only into a course
proposed in the same group`. These references are checked before the group
rules below, so a literal id there answers `400` also after an earlier item
that names the same course. A `lesson.create` may stand alone or in a group;
alone it creates a lesson that no module places.

**At approval.** Before its stored input is resolved, the item must carry the
key of its group, and the same positions must still hold references to
earlier items of that group, read by workspace and group id, that create the
expected kind. An item that fails this check ends `stale` with nothing
applied, as does an ungrouped `module.create`.

**Ids.** A key supplies no id. The lesson and module ids are made when they
are created, as for every created resource, so the dry run of the submission
and the approval make different ones. A chapter id is `<proposal id>.c<n>` and
the id of its entries `<proposal id>.c<n>.e<m>`, counted from 1 in input
order. They derive from the server-made proposal id and the positions, so
they are the same in the dry run and at the approval and repeat no id that
another proposal makes. Each entry stores the lesson's name as read in the
same transaction.

**Effect.** A `lesson.create` effect holds `exists`, `name`, `isPreview`
(`false`) and `contentBlocks` (`0`). A `module.create` effect holds `exists`,
`title`, `prefix` when one is given, `name`, `courseIds` (the course
reference), `chapters` (each with its id, name and entries, each entry with
its id, the lesson's name and the lesson reference) and `courseModuleOrder`,
the course's module order before and after, with each module the group creates
written as its reference ([stable effects](#group-dry-run)). The module is
appended to the course's module order after the modules earlier items of the
group add; the course is new, so no other module is in it.

**Bounds.** A `module.create` is refused at submission with `409` and
`changeProposalCap: "course_structure_size"` when the course would then place
more than 200 modules or more than 2,000 lesson placements, each placement of
a lesson in a chapter counted once. The dry run and the approval count the
module rows that place the course, which earlier items inserted in the same
transaction, and read those rows `FOR SHARE`; these are the bounds of the
[reach proposals](#course-reach), so a course built by proposals stays within
the size a reach proposal accepts. Nothing is stored. At
approval the same bound ends the item `stale` with the note "With this module
the course would place more modules or lessons than a proposal can review, so
nothing was changed". With the 50-item limit of a group, one group cannot
reach either bound.

**Group rules.** Each of these answers `409` with `changeProposalGroupItem`
naming the earlier item. Every item joins a group through the same steps: an
order these rules refuse is refused before the dry run when the inputs show
it, checked again after a successful dry run and once more under the lock of
the group. Nothing is stored and the earlier items stay as they were; the
refusal says nothing about whether they apply later:

| Refused | Message |
|---|---|
| a `module.create` of a course after a `course.update` of it that names `publiclyVisible` or `salesUrl` (a [reach item](#course-reach)) | An earlier item of this group sets the visibility or sales address of this course, archives it or restores it, so no module of it can join this group; withdraw the group, propose the course, its lessons and its modules in a new group, and propose that course change again once that group is approved, naming the approved course by its id; nothing was stored |
| a `course.update` of a course after a `module.create` of it, when the update names `publiclyVisible` or `salesUrl` | An earlier item of this group adds a module to this course, so no item that sets the visibility or sales address of this course, archives it or restores it can join this group; propose the same course change again once this group is approved, naming the approved course by its id; nothing was stored |
| a `module.create` of a course after a `product.create` or `product.set-access` that names it | An earlier item of this group grants this course through a product, so no module of it can join this group; withdraw the group, propose the course, its lessons and its modules in a new group with any new product that grants the course after its modules, and change the access of an existing product once that group is approved; nothing was stored |
| a `product.set-access` that names a course after a `module.create` of it | An earlier item of this group adds a module to a course this access list names; change the access of an existing product in a separate group; nothing was stored |

An archive or a restore takes only a live course id, never a reference
([Course reach](#course-reach)), so it never names a course that its group
creates and never meets the first two rules.

A `product.create` that grants the whole created course after its modules is
allowed; a product item names no created module or lesson. The refusals
that `lesson.create` and `module.create` bring (the input of such a proposal,
a module outside a group, the references of a module to earlier items of its
own group, the order of a group's items around a module, and the number of
modules and lesson placements of the course that group creates) depend only on
what the key submitted and tell it nothing about data it did not submit. The
key's read, append and withdrawal of a group answer a group that holds an item
another key proposed as a group that does not exist; the key's list of its own
proposals and the read of its own single item still return its own items with
their group id. As for every proposal,
a submission can also be refused by the
[count limits](#limits), the pending proposals of the whole workspace
included, and a grouped one when an earlier item of its group no longer
applies in the replay.

**Writes.** Approval applies the group in order in one transaction. A
`lesson.create` inserts a lesson with no content, not a preview and without a
duration. A `module.create` reads the names of its lessons, refuses a lesson
of another workspace, appends the new module's id to the course's module
order and inserts the module with its chapters. Neither writes an entity
version or a content version. When the approval records a `stale` or
`failed` decision for an item of the group, no business write of the group
survives, and the statuses of its items and the decision history are written.
An error that is not a refusal of the item, a lock wait that runs out or an
infrastructure failure before the decision commits rolls the whole transaction
back and records nothing: every item stays `pending` and the owner can retry
([Approval as one unit](#approval-as-one-unit)). The response is built after
the decision commits, so a failed or lost response can follow a recorded
decision: the owner reads the group's status before retrying.

**Review.** The owner panel and the owner CLI state what is created from the
same sentence descriptors, in English and, in the panel, in Polish:
`A new lesson "Clay" is created.`, `It has no content and is not a preview
lesson; this step places it in no module.`, and, when a later item of the
group places it, `A later step of this group places it in a module.`; for a
module `A new module "Part 1 - Basics" is added to the course created in step
1.`, one line per chapter (`Chapter 1, "Start", places in this order: "Clay"
(step 2), "Glaze" (step 3).`, `Chapter 1, "Start", places one lesson: "Clay"
(step 2).`, or `places no lesson.`, or `It has no chapters.`), each lesson
named with the step that creates it, and where it comes in the course (`It is
the first module of the course.`, or `It comes after the module that step 4
adds.`). Both close with `No member's grants change; staff can open the new
lessons.`, because staff can open a new lesson at once. Step numbers and the
later placement of a lesson need the items of the group: the panel's group
view and group confirmation, a history detail that has the group's items, and
every CLI output that prints the whole group (`proposals group show`,
`proposals group approve` and `proposals group reject`) state them. With the
items of the group, a module is read as a normal sentence only when its course
and each of its lessons, with the name its entry stores, are created by
earlier items of the group and its
stored module order before it is, in order, the modules that earlier items add
to the same course; otherwise it is shown as stored, as described below. The
CLI's view of a single item, and a history detail without the group's items,
name no step and no later placement; they say `the course this group
creates`, name the lessons without a step and say `It is the first module of
the course.` or that the module comes after the module, or the modules, that
earlier steps of this group add, without their numbers. The history reads the
whole group with the owner's group read and shows a loading state while its
first read runs; a later read keeps the group data it already has, and a
first read that fails leaves the detail without the group's items. Once that
read succeeds, a group split across history pages states the same steps as
the group view. A `course.create` that is private and empty and whose modules
a later step adds says that a later item adds modules to it instead of that
it has none, while it is pending, in the group view and the group
confirmation of the panel and in every CLI output that prints the whole
group. The CLI's view of a single pending `lesson.create` or `module.create`
item of a group points to the group view, and so does its view of a single
pending `course.create` of a group whose stored change it can read as a new
course.

The panel shows these sentences as a list on each "New lesson" and "New
module" card. A module's card puts above that list a "Will be created with"
table of the fields the sentences do not state (its title and prefix, shown as
the literal text); a group confirmation shows each step's list with that
table under it, and a single confirmation of a lesson shows the list; a
lesson has no such table. A decided item keeps the list under "What the
review stated". Once a lesson or module item is applied, its history line
names what it created by the title or name in its input, never as a record
that no longer exists; a rejected, stale, expired or withdrawn item created
nothing.

A `lesson.create` or `module.create` item whose stored change the review
cannot read as a new lesson or module, or whose target kind this version does
not know or does not match the operation, is never shown as a normal
sentence. The panel says so and lists
every stored effect entry literally: its key, and its before and after or its
change, as compact JSON text, or one line when the effect holds no entry; a
group confirmation shows its step with those entries. A key made only of
ASCII letters, digits and underscores is shown as it is, any other key as its
JSON string in quotes, and keys and values keep every space. The
confirmation's note that approving makes a proposed image public never counts
a `lesson.create` or `module.create` item. An item whose target
kind is unknown or does not match its operation cannot be applied, so the
panel offers no approval for it, nor for its group. A single confirmation of
a pending standalone `lesson.create` whose stored change cannot be read uses
the generic approval sentence. The CLI prints `this item could not be read as
a new lesson or module; its stored changes follow as they are`, for a pending
item of a group viewed on its own the pointer to the group view, and then each
stored field on its own line, its name and its JSON values escaped as
terminal-safe text; the view of a single item puts `effect:` above the fields
when there is at least one, and an output that prints the whole group lists
them under the item without that heading.

## Lesson and module renames

A key with `shop:courses:write` in propose mode can propose a new name for a
lesson, and a new title or prefix for a module or the removal of its prefix,
of a lesson or module that exists in its workspace. Keys issued earlier with
that scope gain both. A rename may stand alone or join a group. A direct-mode
key gets `403` on both routes before any handler runs.

| Operation | Shop route | Body | Stored input |
|---|---|---|---|
| `lesson.update` | `POST /api/m2m/shop/lessons/:id` | `{ "name": "Glazing" }` | `{ id, name }` |
| `module.update` | `POST /api/m2m/shop/modules/:id` | at least one of `title` and `prefix`, for example `{ "title": "Kiln firing", "prefix": null }` | `{ id, title?, prefix? }` |

**Inputs.** Both inputs are strict: an unknown key is refused with `400`. A
name, a title and a prefix follow the rules of a new lesson or module
([Lessons and modules](#lessons-and-modules)): one line of well-formed
Unicode without control, bidirectional formatting or line separator
characters, trimmed, not empty, at most 200 UTF-16 code units, a prefix at
most 100. `prefix: null` removes the prefix; a module body that names neither
field answers `400` "Invalid module rename", with "A module update names at
least one of title and prefix" in its details. The `id` names a live lesson or module; a
[reference](#references) there answers `400`, for example `"id" cannot hold a
proposal reference: a lesson rename names a live lesson by its id; a lesson
an item of a group creates is named in that item`. An id that names no lesson
or module of the workspace answers `404` "Lesson not found" or "Module not
found". A rename that would change nothing, compared with the values exactly
as stored, answers `400` "Invalid lesson rename: it would change nothing the
owner can see" (or "Invalid module rename: …"). Nothing is stored after any of
these refusals.

**Effect.** A `lesson.update` effect holds one changed entry, `name`, and no
kept entry. A `module.update` effect holds a changed entry for each named
column whose proposed value differs from the stored one; the column it does
not name, and a named column equal to the stored value, is a kept entry with
the stored value. At approval an item ends `stale` with nothing written when
its lesson or module no longer exists, when a column of its effect, kept or
changed, no longer holds the value the review recorded, or when its stored
input and effect do not form a rename. For a lesson, that is an input its
schema refuses or an effect other than exactly a `name` entry of two strings
whose `after` is the proposed name and differs from its `before`. For a
module, it is an input its schema refuses, an effect other than exactly a
`title` entry of two strings and a `prefix` entry of two strings or nulls, a
named column whose `after` is not the proposed value, a column the input does
not name that changes, or no column that changes. A stored row that the
general decoder of stored proposals cannot read fails the approval, as for
every operation.

**Locks.** Before a dry run or an approval runs any item, it locks rows in
advance, in one order: the courses the items name, in id order, then the
modules the items rename, in id order, then the lessons the items rename, in
id order, then the settings row, the sales-link lock, the products and their
stock rows as [Approval as one unit](#approval-as-one-unit) lists; a single
rename locks its own row the same way. A renamed row that
no longer exists stops there. At submission the row of the new rename answers
`404`, and the row of an earlier item answers `409` "Item *n* of this group no
longer applies to the live state, so the group can no longer be applied as
recorded; nothing was stored"; at approval that item ends `stale` and nothing
is written. The live writes of the course editors that
lock both a course and a module take the course first, as the advance locks
do, and a live lesson save locks only its lesson. A stock transaction that changes
several products takes their stock rows in product id order, as the advance
locks do. The common order prevents cycles over stock rows visible to both
transactions at their respective initial lookups for each product. If tracking
becomes visible after a payment has checked that product, even before it finishes
checking the other products, the payment can first lock that row at stock commit.
The same holds for a simulated purchase that obtained at least one reservation,
after its reservation check of the product. A group locks a row that its advance
locks did not find only when an item of that product runs. A deadlock over such a
row remains possible (see the remaining windows of
[Approval as one unit](#approval-as-one-unit)).

**Writes.** Approval writes the lesson's name, or the module columns the
input names, and records the entity version that the live lesson or module
editor records. A lesson that is a preview lesson also moves the workspace's
content version, as its live save does. The module's display name follows
from the new prefix and title: `<prefix> - <title>`, or the title alone. No
other column of the row changes, and no member's grants change. The review
states neither the version record nor the move of the content version.

**What a rename reaches.** The course outline and lesson player members see,
the outline of a public course page, the preview lessons of the public offer,
the staff lesson list and editor and the product access editor read the live
lesson name; the two outlines fall back to the label of the chapter entry only
when the lesson row is gone, and the player shows the name stored with a saved
edition when that edition is selected. Chapter entries keep their own labels,
which staff edit in the module editor; that editor shows the label and,
beside it, the live lesson name when the two differ. A saved edition of the
lesson keeps the name it was saved with, and a notification or an e-mail
keeps the lesson name it was created with. A public course page answers a conditional read
with `304` while its validator is unchanged; a rename moves that validator
only for a preview lesson, through the content version, so after a module
rename or a rename of a lesson that is not a preview lesson a browser that
already loaded the page can keep the earlier name. The edition marked as current for
readers is the latest one whose saved name, content and duration match the
live lesson, so a rename can change which edition is marked current or leave
none marked. A
module's display name is read live by the same outlines, the staff module
editor and the product access editor. A live write can still put an earlier
value back after an approval (see
[Residual lost update](#residual-lost-update)).

**Group rules.** Each of these answers `409` with `changeProposalGroupItem`
naming the earlier item, in either order, through the same steps as the
[rules of new lessons and modules](#lessons-and-modules); nothing is stored:

| Refused | Message |
|---|---|
| a second rename of the same lesson or module | An earlier item of this group already renames this lesson or module; put both changes into that item, or propose this one again in a new group once this group is approved; nothing was stored |
| a rename after a [reach item](#course-reach) | An earlier item of this group sets the visibility or sales address of a course, archives it or restores it, so no lesson or module rename can join this group; propose the rename in a separate group or on its own; nothing was stored |
| a reach item after a rename | An earlier item of this group renames a lesson or module, so no item that sets the visibility or sales address of a course, archives it or restores it can join this group; propose that course change in a separate group or on its own; nothing was stored |
| a rename of a lesson or module that an earlier `product.create`, `product.set-access` or `product.delete-draft` names by its live id, in the access list it proposes or in the list it replaces or deletes as recorded at its submission | An earlier item of this group names this lesson or module in a product access list, so its rename cannot join this group; propose the rename in a separate group or on its own; nothing was stored |
| a `product.create`, `product.set-access` or `product.delete-draft` that names a lesson or module an earlier item renames, in the access list it proposes or in the list it replaces or deletes as recorded at its submission | An earlier item of this group renames a lesson or module this access list names; propose the product change in a separate group or on its own; nothing was stored |

**What the key learns.** The receipt of a rename carries the key's own input,
the status, a generic failure code and the note the owner writes when
rejecting it, as every [receipt](#receipts). From the outcomes of its renames
a key learns that a lesson or module id exists in its workspace, whether a
proposed value equals the stored one, and, through the `effect_size` refusal
of [Limits](#limits), that the stored effect of the rename is over the size
cap; that effect records the earlier and the new values and, for a module,
also the title or prefix the rename keeps. A key that also holds
`shop:catalog:write` can learn from the refusal of a group that a product
access list names the lesson or module. When a rename follows a product item,
that list is the one recorded in the earlier item, the list it proposes or the
one it replaces or deletes, and can differ from the product's current list when
staff changed it since. When a product item follows a rename, that list is the
one the item would set, or the one it would replace or delete as read when it
is submitted, and nothing of the refused item is stored. The key's
`shop:catalog:read` scope returns the current list. The `shop:courses:read`
scope that such a key holds already answers the names, titles and prefixes as stored
([Course structure routes](shop-management-keys.md#course-structure-routes)). A
lesson or module of another workspace is never read, locked or written and
answers as an id that does not exist.

**Review.** The owner CLI prints the target line `target: lesson "<label>",
id <id>` (or `module`), with the live name as the label or `no longer exists`
when the row is gone; in group output each item reads `item <n>: <operation>
[<status>] <target> (<proposal-id>)`. Then it prints `once you approve:` while the item
is pending or `what the review stated:` once it is decided, and states the
change in English. For a lesson: `The lesson's name changes from "Glaze" to
"Glazing".`, `The new name is shown wherever the lesson's name is read live,
such as course outlines for members, public course pages and the preview
lessons of the public offer.`, `Unless the lesson is a preview lesson, a
browser that already loaded a public course page can keep showing the earlier
name there.`, `Copies stored earlier keep their text: saved editions, chapter
entry labels, and notifications and e-mails already created.`, `A saved edition is marked
as current only while its saved name, content and duration match the lesson,
so after this rename another edition, or none, can be marked as current.` and
`No member's grants change.`. For a module, one sentence for each changed
column (`The module's title changes from … to ….`, `The module gets the
prefix ….`, `The module's prefix changes from … to ….`, `The module's prefix
… is removed.`), then, when the display name changes, `It is shown as "Kiln
firing" (before: "Part 1 - Firing").`, `The new name is shown wherever the
module's name is read live, such as course outlines for members and public
course pages.` and `A browser that already loaded a public course page can
keep showing the earlier name there.`, and last `No member's grants change.`.
A stored earlier value can predate the name rule. Every earlier and proposed
value is shown with these characters as a visible label such as `[U+202E]`:
U+0000 to U+001F, U+007F to U+009F, U+00AD, U+034F, U+061C, U+180E, U+200B,
U+200C, U+200E, U+200F, U+2028 to U+202E, U+2060 to U+2064, U+2066 to
U+2069, U+FEFF, U+E0000 to U+E007F, a lone surrogate, a zero width joiner
(U+200D) unless it follows a pictograph, optionally with skin tone modifiers
or U+FE0F after it, and comes before another pictograph, and a `[` that opens
a literal text shaped like such a label. Variation selectors and the other
formatting characters outside this list are shown as they are. The review of a `course.update`
shows the earlier and the new course name the same way. `proposals show` of a
pending rename that belongs to a group adds `this item is one step of a group;
read the whole group with: together proposals group show <group-id>`. An item
whose stored change the review cannot read as a rename prints `this item could
not be read as a lesson or module rename; its stored changes follow as they
are` and the stored fields.

The owner panel titles the cards "Lesson rename" and "Module rename" and
states the same sentences in the owner's language, English or Polish, each
value as text with the same visible labels: as a list on the card, under
"Once you approve" while the item is pending and under "What the review
stated" once it is decided; in a single confirmation, under "When you
approve:"; and in a group view and a group confirmation, on each rename's own
step. No closing sentence follows them. The card, the confirmation and each
group step show the target line with the live name of the lesson or module
and its id, so two rows of one name differ; a lesson or module that no longer
exists shows "No longer exists" with its id. An item the review cannot read
as a rename says so and lists its stored fields literally, as for
[new lessons and modules](#lessons-and-modules), and its single confirmation
says `This change cannot be applied as it was recorded. Approving it only marks
it as not applied, and nothing will be changed in your shop.` Approving such
an item changes no shop data in any case; it ends `stale` when it is still
pending and not expired at the decision. A group
confirmation that shows such an item opens with `This change cannot be applied
as it was recorded. Approving it changes nothing in your shop.` when the group
holds one item, and with `This group holds a change that cannot be applied as
it was recorded. Approving the group applies none of its changes.` when it
holds more.

## Lesson content

A key with `shop:courses:write` in propose mode can propose the whole content
of a lesson that exists in its workspace: new text, link and embedded video
blocks, and blocks of the current content that it keeps by their position.
Keys issued earlier with that scope gain it. The proposal may stand alone or
join a group. The 100 KiB request body limit, the key's authentication, its
rate limit and its scope check come first, in that order, and a request they
refuse is not written to the key's request history. Only a propose-mode key
can hold the scope, so a direct-mode key gets `403` at the scope check and no
handler of the route runs.

| Operation | Shop route | Body | Stored input |
|---|---|---|---|
| `lesson.update-content` | `POST /api/m2m/shop/lessons/:id/content` | `{ "contents": [...] }` | `{ id, contents }` |

The body lists the new content in order. A `{ "kept": <position> }` entry
keeps the block at that position of the current content, counted from 0,
unchanged; a block of the current content that no entry keeps is removed:

```json
{
  "contents": [
    { "type": "html", "html": "<h2>Glazing</h2>\n<p>Dip each piece for <strong>three</strong> seconds. <a href=\"https://acme.example/glazes\">Glaze chart</a></p>" },
    { "kept": 2 },
    { "type": "link", "url": "https://acme.example/kiln-guide", "description": "Kiln guide" },
    { "type": "embed", "embedUrl": "https://youtu.be/dQw4w9WgXcQ", "collapsed": true }
  ]
}
```

**Inputs.** The body is strict and holds at most 50 entries. An entry is a
kept entry with only the field `kept`, a whole number from 0, each position
kept at most once; or a new block:

- `html`: `html`, text of 1 to 20,000 characters;
- `link`: `url`, text of 1 to 2,048 characters, and an optional
  `description` of 1 to 1,000 characters;
- `embed`: `embedUrl`, text of 1 to 2,048 characters, and an optional
  `collapsed`, `true` or `false`.

A `video` or `pdf` entry answers "a new video block cannot be proposed; add it
in the panel" (or "a new PDF block …"). A video block names an upload of the
workspace's video library and a PDF block a document address, and no key
route uploads a lesson video or document; staff add both in the panel, and a
key keeps an existing one by its position. A field a block kind does not hold
is refused ("a link block cannot hold the field html"). These refusals answer
`400` "Invalid lesson content", with the first refused entry in
`details.fieldErrors.contents`, for example `Block 2: kept must be a whole
number from 0`; entries are numbered from 1.

The content rules then refuse a new block with `400` and the message
`Block <n>: <rule>`:

- **Characters.** A link description, an embed address and every address
  refuse the characters the review labels (the list in
  [Lesson and module renames](#lesson-and-module-renames)); an HTML block
  refuses them too, except line feed and tab. The message names the first
  one: `remove U+200B from the description; the review cannot show it as
  written`.
- **Addresses.** A link `url` is checked before the code sandbox rule and
  its description. The `href` values of an HTML block are read only after the
  whole block passed the character rule above, the nesting depth, the element,
  attribute, text and comment rules and the canonical form rule (see
  **HTML** below); they are then checked one by one in the order the links
  appear. Inside the address check the rules run in this order, and the
  message names the address and the first rule it breaks: at most 2,048
  characters; no space, tab or line break; no character the review labels; no
  `<` or `>`; a value that starts with `https://` must be written in printable
  ASCII (a host outside ASCII in its punycode `xn--` form, any other character
  percent-encoded); it must start with a literal lowercase `https://` followed
  directly by a letter, a digit or `[`; no backslash; no `%` in its authority
  as written, the text between `https://` and the first `/`, `?` or `#`,
  which holds the host and any user name, password or port; it must parse as
  a full address; and no user name or password. Last, its path, query and
  fragment are percent-decoded as written, before dot segments are removed:
  every run of escapes must decode as UTF-8 text, a decoded byte order mark is
  kept, and the decoded text must hold no character the review labels. For
  example: `the address of link 2 in the HTML must be a full address starting
  with https://`, `the link address must not hold a backslash` or `the link
  address, with its percent-encoded characters decoded, holds U+202E where the
  review would label it; remove that character or the percent-encoded
  characters that make the review label it`. An embed address follows the
  embed rule below instead.
- **Code sandboxes.** A link the lesson page would show as an embedded code
  sandbox, such as `https://codesandbox.io/s/clay-demo` or
  `https://codepen.io/studio/pen/abc`, answers `the lesson page would show
  this link as an embedded code sandbox; add it in the panel`.
- **Embeds.** An embed address refuses the characters the review labels and
  must then be a YouTube, Vimeo or Bunny Stream video address: a full address
  whose scheme, read from the parsed address, is `http` or `https` in any
  letter case, so `HTTPS://youtu.be/dQw4w9WgXcQ` is accepted, on a host of one
  of those providers whose path, or for a YouTube `watch` address its `v`
  parameter, holds a video id in the form that provider uses. The message
  names what is missing, for
  example `Must be a YouTube, Vimeo or Bunny Stream URL`. The link address
  rules above do not apply to it. The stored block holds the `https` embed
  address the live editor stores, built from the video id:
  `https://youtu.be/dQw4w9WgXcQ` is stored as
  `https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ`; a Vimeo address keeps
  only its privacy hash and a Bunny Stream address keeps its query.
- **HTML.** An HTML block holds only `p`, `h2`, `h3`, `h4`, `ul`, `ol`, `li`,
  `strong`, `em`, `b`, `i`, `u`, `s`, `code`, `pre`, `blockquote`, `br`, `hr`
  and `a`, no comment, and no attribute except `href` on `a`; an `a` without
  `href` is allowed. Its elements nest at most 32 deep. The messages are fixed
  texts: `the HTML holds an element that is not allowed`, `the HTML holds an
  attribute that is not allowed`, `the HTML may nest elements at most 32 deep`
  and `HTML comments are not allowed`. The first two carry
  `details.changeProposalRefusal`, `html_element_not_allowed` or
  `html_attribute_not_allowed`, and the refused name in
  `details.refusedElement` and `details.refusedAttribute`, each cut at 64
  code points. For these two refusals only, the key CLI adds the name to its
  error line, as `(<span>)` or `(attribute target on <a>)`, cut at 64
  code points and written through its terminal-safe text. An HTML block must
  be written in the form the HTML parser writes it back: `<p>a & b</p>` and
  `<p>a<br/>b</p>` answer `write the HTML in its canonical form`, while a
  block that writes `&amp;`, `&nbsp;` and `<br>`, as in `<p>Clay &amp;
  kiln&nbsp;notes …</p>`, is accepted.
- **The lesson page.** Every new block, as it would be stored, must also be a
  block the live lesson schema accepts; one it refuses answers `the lesson
  page would not accept this block`.

The id names a live lesson; a [reference](#references) there answers `400`
`"id" cannot hold a proposal reference: a lesson content change names a live
lesson by its id; propose the content of a lesson an item of this group
creates once that group is approved`. The id is text of 1 to 200
characters without a NUL character or an unpaired surrogate; another id
answers `400` "Invalid lesson content". An id that names no lesson of the
workspace, one of another workspace included, answers `404` "Lesson not
found". A kept position past the block count shown by the lesson list answers
`400` `Block 3: there is no block at position 3`. None of these refusals, nor
a group rule below, stores a proposal or a group item;
each comes after the request is written to the key's request history, as
every request a key makes to a write route is once it passes the body limit,
the key's authentication, its rate limit and its scope check. A request body
larger than 100 KiB answers `400` before the key is checked and leaves no
history row.

**Effect.** The effect holds `contents`, with the stored content as `before`
and the content the approval would write as `after`, and two kept entries
whose `before` and `after` are equal: `isPreview`, whether the lesson is a
preview lesson, and `publicCourseIds`, the public courses that are not
archived and place the lesson in a chapter of one of their modules, in id
order. All three are stored even when the content would not change. A
proposal equal to the current content, with the fields of each block in any
order, is accepted; its approval ends `applied`, does not write the lesson,
adds no entity version and does not move the workspace's content version.

At approval the item ends `stale` when the lesson no longer exists, when its
stored content or its preview flag differs from the effect, when the set of
ids of the public, not archived courses that contain it differs from
`publicCourseIds`,
when its current content has grown past 512 KiB, or when a kept position is
gone. A submission whose effect cannot be recorded within the existing content
and effect limits is stored without an applicable effect. The owner's review
marks it unavailable, and approval ends it `stale` without running the write.
A stale item does not write the lesson, add an entity version or move the
workspace's content version.

**Locks.** A single proposal locks its lesson row; a group locks it with the
lessons of the [renames](#lesson-and-module-renames), after the courses and the
renamed modules, in id order. Only the lesson row is locked for the content
change: the visibility and archive state of the courses and the chapters of
the modules that place the lesson are read without a lock, after the lesson
lock is taken, and the set of course ids they give is compared with
`publicCourseIds`. The approval compares three things with what the effect
stored at submission: the lesson's stored content, its preview flag and the
set of ids of the public, not archived courses that contain it. A course made
public, private, archived or restored, or a module edit that adds or removes
the lesson, that commits before that read makes the item stale only when it
leaves that set different from `publicCourseIds`: a course made public and
then private again leaves the set equal and does not make the item stale. One that
commits after that read and before the approval commits is not seen by the
approval, which applies the content, so when the approval commits the public,
not archived courses that contain the lesson can already differ from the set
the effect recorded.

**Writes.** Approval resolves each kept entry to the block at its position in
the content read under the lock, writes the new content to the lesson and
records one entity version of the lesson as it was read before the write, the
record the live lesson editor makes, unless the latest stored version of the
lesson is already identical, in which case none is added. A lesson that
is a preview lesson also moves the workspace's content version. No other
column of the lesson changes: its name, preview flag and duration, its places
in chapters and their labels, its saved editions and every member's grants
stay as they are. No stored file is deleted; a video or PDF block the new
content leaves out is only removed from the content.

**What new content reaches.** The lesson player shows the content to staff and
to members whose access includes the lesson; a preview lesson is shown to
every signed-in member of the workspace, and, in a public course that is not
archived, to anyone on the internet. The readers' browsers load the embedded
videos and open the link addresses the content names. A saved edition keeps
its content, and the edition marked as current is the latest one whose saved
name, content and duration match the live lesson. The lesson player reads the
lesson from the server and that answer carries `cache-control: no-store`, so no
shared cache keeps the earlier content; a player page that is already open
keeps the content it loaded until it reads the lesson again.

**Group rules.** Each of these answers `409` with `changeProposalGroupItem`
naming the earlier item; no proposal or group item is stored, and the request
stays in the key's request history:

| Refused | Message |
|---|---|
| a second content item for the same lesson | An earlier item of this group already changes the content of this lesson; combine the content changes of this lesson into one item; nothing was stored |
| a content item after a [reach item](#course-reach) | An earlier item of this group sets the visibility or sales address of a course, archives it or restores it; send the lesson content change and that course change in separate groups; nothing was stored |
| a reach item after a content item | An earlier item of this group changes the content of a lesson; send the course change and the lesson content change in separate groups; nothing was stored |

In these messages "nothing was stored" means that the refused request stored
no proposal item and added nothing to the group, whose earlier items stay as
they were; the request is still written to the key's request history, as for
every refusal above, because these refusals come after authentication and
the history write.

A rename of the same lesson may share the group; the items apply in their
order. A `course.update` that only renames a course is not a reach item.

**What the key learns.** The receipt carries the key's own input with its kept
positions, never the blocks they name, the status, a generic failure code and
the note the owner writes when rejecting it, as every [receipt](#receipts).
From the outcomes a key learns that a lesson id exists in its workspace, that
a kept position is past the block count, which the lesson list of
`shop:courses:read` already shows. The submission receipt does not state whether
the content would change or whether the recorded change can be applied. How
long a submission takes is not made uniform. No key route returns lesson content.

**Review.** The owner CLI prints the target line `target: lesson "<label>",
id <id>`, then `once you approve:` while the item is pending or `what the
review stated:` once it is decided, and these sentences, in this order, each
when it applies:

- `The lesson's content is replaced by the blocks listed below, in this
  order.`, or `All of the lesson's content is removed; the lesson will have
  no content.`;
- `Blocks marked as kept are copied unchanged from the current content.`;
- `HTML blocks are shown here as source text, exactly as they will be stored;
  readers see them as formatted text.`;
- `Readers' browsers will load or open the addresses listed with the new
  blocks; this workspace does not control them, and what they show can change
  after you approve.`;
- who reads the content: `Staff and members whose access includes this lesson
  will read the new content as soon as you approve.`, or, for a preview
  lesson, the signed-in members of the workspace and, in a public course that
  is not archived, anyone on the internet;
- `Saved editions keep their content.`, `A saved edition is marked as current
  only while its saved name, content and duration match the lesson, so after
  this change another edition, or none, can be marked as current.`, `If, when
  you approve, the lesson's content differs, the lesson has become or stopped
  being a free preview lesson, or the public courses that are not archived
  and contain it differ, nothing is applied.` and `No member's grants
  change.`.

An equal proposal states only `The proposed content is the same as the
current content, so approving changes nothing.`. The blocks follow, numbered
from 1: `1. New: text (HTML)` with its [text view](#text-view-of-a-new-html-block),
its source lines after `|` and, under `addresses its links lead to:`, each
`href`; `2. Kept: block 3 of the current content
(link): "https://acme.example/docs"`, for `{ "kept": 2 }`, as the blocks of
the current content are numbered from 1 too; a new link or embed with its address,
its description and `stored as collapsed`. An address reads as
`"https://acme.example/docs" (site acme.example)`, with the host as written
when it differs. Last come the blocks of the current content the new content
removes. Stored text is shown with the visible labels of the renames. An item
the review cannot read prints `this item could not be read as a lesson
content change; its stored changes follow as they are` and its stored fields.

The owner panel titles the card "Lesson content change" and states the same
sentences and blocks in the owner's language, English or Polish: on the card
under "Once you approve" or "What the review stated", in a single
confirmation under "When you approve:", and on the item's step in a group
view and a group confirmation, each with the target line. An item the review
cannot read lists its stored fields.

**Recorded limits.** A live lesson save that sends content replaces the
approved content, also when its sender loaded the lesson before the approval
(see [Residual lost update](#residual-lost-update)). The proposal row
keeps the earlier and the new content (see [Retention](#not-yet-available)).
An approved address leads to a page this workspace does not control, which
can change what it serves later, and an embed loads the video the key chose
from its provider. Only the lesson row is locked at approval; the courses and
modules that decide who reads the content are not (see Locks above). A
proposal's stored effect is at most 1,280 KiB, the current content it
replaces at most 512 KiB and the request body at most 100 KiB. The effect
holds the current content, the new content with every kept block written
out, the preview flag and the ids of the public, not archived courses that
contain the lesson, so a proposal within the content and body limits can
still answer `409` for the size of its effect. An owner list
page ends after the proposal that passes its 4 MiB budget, so a page of large
content changes can hold fewer than `limit` proposals and continues with
`nextCursor`.

### Text view of a new HTML block

Above the source of each new HTML block, the CLI and the panel state `Text of
this block without its markup. What is saved is the source below.` and show
the text of the block: the text of the source in order, without its tags,
read the same way the **HTML** rule above reads it. It is a reading
aid: the source under it is what is saved and what the lesson page formats
for readers, and the text view and the source are both shown in full, with
no toggle. Only new HTML blocks have a text view; kept and removed blocks are
shown as above. The server builds the text view from the stored proposal each
time the owner reads it, and nothing of it is stored. The CLI and the panel
do not compute the text view: they show the view they receive after comparing
its numbered addresses, in order, with the values the literal pattern
`<a href="...">` captures in the block's source, the one spelling the current
**HTML** rule writes, each value with the character references `&quot;`,
`&amp;` and `&nbsp;` decoded. This comparison is a check of the received view,
not a reading of the source: the source is what counts.

The text views of one answer share a size budget, counted as the UTF-8 bytes
of their JSON. The views of one proposal, in the list, its detail and the
approval and rejection answers, hold at most 512 KiB together. The views of a
group, in its detail and in every answer to a decision on the group, share
one budget, counted over the items in their order and over the blocks of each
item in block order. That budget is 1 MiB, or the room the items themselves
leave under 4 MiB when that is less: 4 MiB minus the UTF-8 bytes of the JSON
of the input and of the stored effect of every item of the group, the same
measure the list page uses. A group whose items alone take 4 MiB or more gets
no text view. When the views would still take the whole group answer, with
its titles, notes and events, above 4 MiB, every view of that answer carries
`{ "available": false }`, and when even those entries would take it above
4 MiB, its items carry no `lessonHtmlTexts` field, which the CLI and the panel
also show as not available. So the views never take a group answer above
4 MiB; a group answer that is above 4 MiB without them stays as large as it
was. Because the group budget differs from the budget of one proposal and is
shared by the items, an item can show a different number of text views, more
or fewer, inside its group's answer than in its own detail. The first
block whose view would pass the budget, and every block after it, carries
`{ "available": false }`; a view that is not available takes nothing from the
budget. Its source is still shown in full. The list page keeps its own 4 MiB
budget, described under the list above.

The owner list, the proposal detail, the approval and rejection answers and
each item of a group carry, for a `lesson.update-content` proposal, the field
`lessonHtmlTexts`: one entry per new HTML block, in block order, as
`{ "entry": n, "text": view }`, where `n` is the block's number from 1 in the
new content. A view is `{ "available": true, "lines": [...], "addresses":
[...] }` or `{ "available": false }`. Each line is a list of parts:
`{ "kind": "text", "text": "..." }`, `{ "kind": "address", "number": n }`
for the `[n]` mark of a link, or `{ "kind": "marker", "marker":
"horizontal-rule" }` for an `hr`. A proposal with no new HTML block carries
`[]`; another operation, a lesson content proposal whose stored input or
effect does not read as one, and the items of a group answer that the 4 MiB
check above leaves without views carry no field. A key receipt never carries
it.
The answer schema bounds the field: at most 50 entries, each number from 1 to
50 at most once and in rising order, at most 20,000 lines, 20,000 parts and
80,000 characters of text per view, and at most 1,333 addresses of 1 to
2,048 characters each, 20,000 in total, every mark naming one of them. A
source whose view would pass a bound has the view `{ "available": false }`;
`--json` prints the field as the server sent it.

The CLI and the panel show a new HTML block as not available when the answer
carries no view for its entry, carries `{ "available": false }`, or carries a
view whose numbered addresses, in order, differ from the decoded values the
literal pattern `<a href="...">` captures in the block's source; a view at an
entry that is not a new HTML block is ignored.

- Each `p`, `h2`, `h3`, `h4`, `ul`, `ol`, `li`, `pre` and `blockquote` starts
  a new line, and `br` ends one. A heading and the inline elements `strong`,
  `em`, `b`, `i`, `u`, `s` and `code` show their text with no mark of their
  own.
- A list item starts with `- ` in a `ul` and with its number, as `1. `, in an
  `ol`. A list inside a list item is indented two spaces under its item, a
  list directly inside a list two spaces more, and a further line of the same
  item two spaces. A list item whose content starts with a list shows its own
  `- ` or number on a line of its own, then the list under it.
- Each line inside a `blockquote` starts with `> `.
- Outside `pre`, a run of spaces, tabs and line breaks reads as one space,
  and none starts or ends a line; inside `pre`, spaces, tabs and line breaks
  stay as written. At the end of a `pre`, the final line feed ends the last
  line, and each further final line feed adds one empty line; the source
  keeps the exact ending.
- A character reference reads as its character: `&amp;` as `&`, `&lt;` as
  `<`, `&gt;` as `>` and `&nbsp;` as a no-break space.
- An `hr` reads as `[horizontal line]`; the panel names it in the owner's
  language.
- The text of a link with an `href` is followed by `[n]`, the number of its
  address in the list `addresses its links lead to:` under the block, which
  numbers each address as `[1]`, `[2]` and so on in the order the links
  appear. Every link has its own number, also when two links share an
  address, and a link with no text shows its mark alone. An `a` without
  `href` shows its text only. The text view holds no link; the source and
  the numbered list under it show which `[n]` follows a link.
- Every line is shown with the same visible labels as the source lines: a tab
  of preformatted text reads `[U+0009]`, and text written like a label, such
  as `[U+41]`, reads `[U+005B]U+41]`.
- A block with no text reads `This block shows no text.`

For a source the current **HTML** rule refuses, for example a block stored
by a different release, and for each case above where the view is not
available, the review states `The text view is not available for
this block. Read the source below.` in place of the text view, followed by the
source and, without numbers, the decoded values the literal pattern
`<a href="...">` captures in it. For a source stored by an older release, that
unnumbered list can miss a link written another way, for example with single
quotes or with another attribute before `href`, and can hold text that is not
a link, such as that pattern spelled inside an HTML comment. The source is
what counts: read the destinations of such a block in the source itself.

The CLI prints the text view after the block's `1. New: text (HTML)` line,
each line after `:`, then the source lines after `|`. The panel shows it in
the owner's language as plain text that keeps its line breaks and indentation
and wraps anywhere, between the block's heading and its source, on the card,
in a confirmation and on a group step.

## Lesson duration and preview flag

A key with `shop:courses:write` in propose mode can propose the duration of a
lesson that exists in its workspace, or its removal, and whether the lesson is
a free preview lesson. Keys issued earlier with that scope gain both. Each
proposal may stand alone or join a group. The 100 KiB request body limit, the
key's authentication, its rate limit and its scope check come first, as for
[lesson content](#lesson-content), and a direct-mode key gets `403` at the
scope check.

| Operation | Shop route | Body | Stored input |
|---|---|---|---|
| `lesson.set-duration` | `POST /api/m2m/shop/lessons/:id/duration` | `{ "durationMinutes": <minutes> }` or `{ "durationMinutes": null }` | `{ id, durationMinutes }` |
| `lesson.set-preview` | `POST /api/m2m/shop/lessons/:id/preview` | `{ "isPreview": true }` or `{ "isPreview": false }` | `{ id, isPreview }` |

**Inputs.** Both bodies are strict and their one field is required. A
duration is a whole number of minutes from 1 to 1,440, or `null`, which
removes the lesson's duration; `0`, a fraction, a number above 1,440 or a
missing field answers `400` "Invalid lesson duration". The 1,440-minute bound
applies to proposals only: the live lesson editor sets no upper bound, so a
lesson can already hold a longer duration, which a proposal can replace or
remove. A preview flag that is not `true` or `false`, or a missing field,
answers `400` "Invalid lesson preview flag". The id names a live lesson. A
[reference](#references) there answers `400` on both routes, with a message
that depends on where it is sent: a proposal outside a group gets the message
every proposal outside a group gets, `"id" starts with $proposal:: a proposal
reference stands only in an item of a group, and no value of a proposal
outside a group may start like one`, and an item of a group gets `"id" cannot
hold a proposal reference: a lesson duration change names a live lesson by its
id; propose the duration of a lesson an item of this group creates once that
group is approved`, or the same sentence for the preview flag. An id outside
the catalogue id rules answers `400` with the operation's message, and an id
that names no lesson of the workspace, one of another workspace included,
answers `404` "Lesson not found".

A proposal that would change nothing, a duration equal to the stored one
(`null` for a lesson without a duration) or the flag the lesson already has,
answers `400` "Invalid lesson duration: it would change nothing the owner can
see" or "Invalid lesson preview flag: it would change nothing the owner can
see"; the key reads both fields of every lesson with `shop:courses:read`, so
the refusal tells it nothing new. A proposal that turns the flag on answers
`400` "Preview requires a publicly visible course" when no publicly visible
course contains the lesson, the rule of the live lesson editor; an archived
course that is publicly visible counts, as it does there. None of these
refusals, nor a group rule below, stores a proposal or a group item; each
comes after the request is written to the key's request history.

**Effect.** A duration proposal stores `durationMinutes`, with the stored
duration as `before` and the proposed one as `after`, `null` standing for no
duration. A preview proposal stores `isPreview`; one that turns the flag on
also stores a kept entry `placingCourses` whose `before` and `after` are
equal: every course that contains the lesson in a chapter of one of its
modules, archived courses included, each as its id, whether it is publicly
visible and whether it is archived, in id order. One that turns the flag off
stores only the flag.

At approval a duration item ends `stale` when the lesson no longer exists or
its duration differs from the effect's `before`. A preview item ends `stale`
when the lesson no longer exists, its flag differs from the effect's
`before`, or, for an item that turns the flag on, when a course that contains
the lesson was added or removed, made public or private, archived or
restored, so that `placingCourses` differs, when every course and module of
that placement read is one the lock step took for the placement (a row
locked only for another item does not count; otherwise approval answers busy
first, see **Locks**); the rule that a publicly visible
course must contain the lesson is checked again on the facts read at
approval. A stale item does not write the lesson, adds no entity version and
does not move the workspace's content version.

**Locks.** A duration proposal locks its lesson row. A preview proposal first
reads, without a lock, the courses and modules that place the lesson, then
locks those courses and then those modules `FOR SHARE`, each in id order, and
then the lesson row `FOR UPDATE`. A turn-on item is then decided in this
order. First, after the locks, it reads the flag and then, in one statement,
the placement: the courses that contain the lesson and the modules that place
it in them. Second, when that placement names a course or a module the lock
step did not take, such as a module that came to place the lesson while the
locks were taken, it applies nothing and the approval answers `503` busy
("Change proposals of this workspace are busy; nothing was changed, retry the
request"); the proposal stays pending and the owner approves again. Third,
otherwise, the facts read are compared with the effect, so a course added or
removed, made public or private, archived or restored since submission ends
the item `stale`. The live module editor and the course editor lock the
module or the course row for update, so an edit of a module this approval
holds, and a visibility change, an archive or a restore of a course it holds,
waits for it and then runs after it. The locks hold only the rows the lock step took:
a module that comes to place the lesson after the placement read is a later
change and does not alter what this approval decided. In a group, these
courses and modules join the courses and modules the group locks in advance,
before any lesson ([Approval as one unit](#approval-as-one-unit)); a turn-on
item whose placement needs a course or a module outside those rows gets the same
busy answer, nothing of the group is applied and its items stay pending.

**Writes.** Approval writes only the lesson's duration or only its preview
flag and records one entity version of the lesson as it was read before the
write, the record the live lesson editor makes. A preview change always moves
the workspace's content version; a duration change moves it when the lesson
is a preview lesson, the rule of the live lesson save. A public course page
answers a conditional read with `304` while its validator is unchanged, and
that validator follows the content version, so after a duration change of a
lesson that is not a preview lesson a browser that already loaded the page
can keep the earlier duration. No other column of the lesson changes: its name,
content, places in chapters, saved editions and every member's grants stay as
they are.

**Group rules.** Each of these answers `409` with `changeProposalGroupItem`
naming the earlier item; no proposal or group item is stored, and the request
stays in the key's request history:

| Refused | Message |
|---|---|
| a second duration item for the same lesson | An earlier item of this group already changes the duration of this lesson; send one duration change of this lesson; nothing was stored |
| a second preview item for the same lesson | An earlier item of this group already changes whether this lesson is a free preview lesson; send one preview change of this lesson; nothing was stored |
| a preview item after a content item of the same lesson | An earlier item of this group changes the content of this lesson; send the preview change and the content change of this lesson in separate groups; nothing was stored |
| a content item after a preview item of the same lesson | An earlier item of this group changes whether this lesson is a free preview lesson; send the content change and the preview change of this lesson in separate groups; nothing was stored |
| a preview item after a `module.create` that places the lesson in a chapter | An earlier item of this group places this lesson in a module; send the preview change of this lesson in a separate group; nothing was stored |
| a `module.create` that places the lesson after its preview item | An earlier item of this group changes whether a lesson this module places is a free preview lesson; send the module and that preview change in separate groups; nothing was stored |
| a preview item after a [reach item](#course-reach) | An earlier item of this group sets the visibility or sales address of a course, archives it or restores it; send the lesson preview change and that course change in separate groups; nothing was stored |
| a reach item after a preview item | An earlier item of this group changes whether a lesson is a free preview lesson; send the course change and the lesson preview change in separate groups; nothing was stored |

No registered operation removes a lesson from a chapter, so no item of a
group unplaces a lesson. A `module.create` item places only lessons that
earlier items of its own group create, named by reference, and a preview item
names a live lesson by its id, which a reference cannot stand for; the
reference rules refuse such an item before the placement rule above is
reached, so that rule is a second guard. Apart from the second duration item
for the same lesson above, and the rule that a coupon proposal never joins a
group, a duration item may share a group with any other item, a rename, a
content change or a preview change of the same lesson included, and a preview
item may share one with a rename of the same lesson; the items apply in their
order.

**What the key learns.** The receipt carries the key's own input, the
status, a generic failure code and the note the owner writes when rejecting
it, as every [receipt](#receipts); it never carries the effect. From the
outcomes a key learns that a lesson id exists in its workspace and whether a
publicly visible course contains the lesson, which the course reads of
`shop:courses:read` already show.

**Review.** The owner CLI prints the target line `target: lesson "<label>",
id <id>`, then `once you approve:` while the item is pending or `what the
review stated:` once it is decided, and these sentences, in this order. For a
duration item:

- `The lesson's duration changes from 30 min to 45 min.`, `The lesson gets a
  duration of 45 min.` or `The lesson's duration of 30 min is removed.`;
- `The duration is shown in course outlines to members and staff and, on the
  page of a public course that is not archived, to anyone on the internet.
  Unless the lesson is a free preview lesson, a browser that already loaded
  such a page can keep showing the earlier duration there.`;
- `A saved edition is marked as current only while its saved name, content
  and duration match the lesson, so after this change another edition, or
  none, can be marked as current.`;
- `If the lesson's duration differs when you approve, nothing is applied.`
  and `No member's grants change.`.

For an item that turns the flag on: that the lesson becomes a free preview
lesson which every signed-in member of the workspace can open, with its
content, video, attachments and every edition marked for readers, as they are
at approval and after any later change, and that, while a public course that
is not archived contains it, anyone on the internet can open its content,
video and editions marked for readers, but the public preview neither lists
its attachments nor hands out links to download them, which only signed-in
members and staff get, and that a download link already handed out works for
anyone holding it until it expires; then the public courses
that are not archived and contain the lesson, by title, or, when there is
none, the archived public courses that contain it and that restoring one
opens the lesson to anyone on the internet; then that nothing is applied
when, at approval, the lesson is already a preview lesson or the courses that
contain it, or whether they are public or archived, differ; and `No member's
grants change.`. Which courses are public or archived, and which contain the
lesson, is read from the effect recorded at submission, and the titles are
read when the owner opens the review: a course that was private in that
record is not named, even if it is public by then, and a course that was
public in it is named by its current title, even if it is private by then.
For an item that turns the flag off: that, once approved, only staff and
members whose access includes the lesson can open it, its attachments and its
editions or get new links to its attachments and media, and public course
pages stop offering it as a preview; that a signed link handed out before,
such as a download link for an attachment, can keep working until it expires,
and that a media address that is public on its own (an external video or
document, or a video served without a signing key) is not revoked and stays
usable by anyone who kept it; that nothing is applied when the
lesson is no longer a preview lesson at approval; and `No member's grants
change.`.

A course the owner view finds no title for, such as one deleted since, reads
`something that no longer exists (<id>)`. In the CLI, course titles print in
quotes through its terminal-safe text. An
item the review cannot read prints `this item could not be read as a lesson
duration or free preview lesson change; its stored changes follow as they
are` and its stored fields. Its marker in `proposals list` depends on why:
an item stored with a target kind other than a lesson gets `(cannot be
applied by this version)`, and approving it ends it `stale` with that reason;
an item whose lesson target names another id than its input, or whose stored
effect has another shape, gets `(cannot be read by this version)`.

The owner panel titles the card "Lesson duration change" or "Free preview
lesson change" and states the same sentences in the owner's language,
English or Polish: on the card under "Once you approve" or "What the review
stated", in a single confirmation under "When you approve:", and on the
item's step in a group view and a
group confirmation. An item the review cannot read lists its stored fields.

**Recorded limits.** A live lesson save that sends a duration or a preview flag
replaces the approved one, also when its sender loaded the lesson before the
approval (see [Residual lost update](#residual-lost-update)).

## Coupons

A propose-mode key with `shop:coupons:write`, which it holds only together
with `shop:coupons:read` and `shop:catalog:read`, can propose a new coupon of
its workspace, for every product or for products it names by id. A direct-mode
key cannot hold the scope, so its request is refused with `403` once it
reaches the scope check. A coupon proposal never joins a group.

| Operation | Shop route | Body | Stored input |
|---|---|---|---|
| `coupon.create` | `POST /api/m2m/shop/coupons` | for example `{ "code": "spring10", "kind": "percent", "value": 10, "scope": { "kind": "all" }, "appliesTo": "one_time" }` | the parsed input: the code in capitals, the product ids without repeats and sorted |

**Input.** The input is strict: an unknown key at any depth answers `400`
"Invalid coupon" with the field named, and so does every bound below. No
proposal and no coupon is stored after a refusal; the key history keeps the
`request` row written for every authorised keyed write
([Key history](shop-management-keys.md#key-history)).

| Field | Bound |
|---|---|
| `code` | 3 to 40 ASCII letters, digits, hyphens or underscores, starting with a letter or digit; stored in capitals |
| `kind`, `value` | `percent` with a whole number from 1 to 100, or `amount` with a whole number of minor units from 1 to 10,000,000 |
| `currency` | `PLN`, `EUR` or `USD`; required for `amount`, refused for `percent` |
| `scope` | `{ "kind": "all" }`, or `{ "kind": "products", "productIds": [...] }` with 1 to 50 ids, each at most 200 UTF-16 code units, without a NUL character, an unpaired surrogate or a [reference](#references); either form may also carry `mode`, `whole_order` or `per_unit`, for an `amount` coupon only: an omitted mode means the whole order, an explicit `whole_order` is stored as sent, and `per_unit` requires `appliesTo` `one_time` (the discount rule, mixed carts included, is under [Payments](payments.md#direct-sales-link-checkout)) |
| `appliesTo` | `one_time`, `recurring` or `both` |
| `recurringDuration` | `first_invoice` or `forever`; required for `recurring` and `both`, refused for `one_time`, which stores `first_invoice` |
| `startsAt`, `endsAt` | optional or `null`; a UTC instant on a whole minute, such as `2030-01-31T09:30:00Z`, stored with `.000Z`; the start before the end |
| `maxRedemptions` | optional or `null`; 1 to 100,000 |
| `maxRedemptionsPerMember` | optional or `null`; 1 to 1,000, and not above `maxRedemptions` |

The partner label of a coupon cannot be proposed: a proposed coupon has none.
At submission only, the end must lie after the submission instant ("Invalid
coupon: the coupon would end before it could be used") and neither instant
more than 1830 days after it ("Invalid coupon: an instant is more than 1830
days away"), both `400`.

**Order of refusals.** A request first passes the transport size limit and
then the checks of
[Authenticating a request](shop-management-keys.md#authenticating-a-request)
in their order: `401` answers a request that reaches the key check without a
usable key, the key's rate limit comes before the scope check, and `403`
answers a request that reaches the scope check without the scope. The route
then checks the group header: a malformed one answers `400`. It then parses the input (`400`), then refuses any coupon proposal
that names a group with `409` "Coupon proposals cannot be part of a group:
submit each coupon proposal on its own, outside a group; nothing was stored",
before the group is looked up, so the answer is the same whether or not the
group exists. Without a group it checks the window, that the key still
exists, the [count limits](#limits) and then runs the dry run.

**Effect and kept facts.** The effect lists `exists` (from `false` to `true`)
and each field the new coupon holds a value in: the code, kind, value, scope,
`appliesTo`, `recurringDuration` and the status `active`, and the currency,
the start, the end and each use limit when set. Two facts are kept: `codeFree`, that no coupon of the
workspace, archived ones included, has the same code in any letter case, and,
for a product scope, `scopeProducts`, the ids of the named products that
exist. A dry run that finds the code taken answers `400` "Invalid coupon: this
code is already used by a coupon of this workspace"; one that misses a named
product answers `404` "Product not found". No proposal and no coupon is
stored after either.

**Approval.** It writes one coupon row, status `active`, with the fields of
the effect, no partner label, no payment provider ids and the approval time as
its creation time, and one `created` event of that coupon. It calls no payment
provider, as for a coupon an owner creates. For a whole-order or percentage
coupon, the provider's coupon and promotion code are created by the first
checkout that uses the code and goes through the provider. A `per_unit` coupon
gets no promotion code: for each payable attempt that reaches Stripe, Together
requests a single-use coupon for the computed total. An order
the code makes free that completes without the provider creates none. An approval
ends `stale` when the code is taken by then (also by an archived coupon, also
between the review and the insert), when a named product no longer exists, or
when the stored effect differs from the run: it writes no coupon and no coupon
event, and records the `stale` decision with its proposal event.
An approval does not check the window again. Every review that states an end
says "If this is approved at or after *end*, the code never works.", and every
review that states an end or a use limit says once that a payment page opened
before the end, before a limit is reached, or before both, can still be paid
with the discount; when a limit is set, it adds that if one is reached in the
meantime, the collected payment keeps the discount and no use is recorded.

**Locks.** A dry run and an approval take the named products in id order with
a shared lock, so a live write of those products waits until the transaction
ends; the coupon target itself takes no lock. Two inserts of the same code in
any letter case meet on the workspace's unique code index: the later one waits
until the earlier one commits or rolls back, and inserts nothing when it
committed. Inside the proposal transaction of a dry run or an approval, the
workspace lock is taken first, and each lock wait has the 5-second
`lock_timeout`; the 2-second (dry run) or 5-second (approval)
`statement_timeout` is set after the workspace lock and bounds each statement
that follows ([Lock waits](#lock-waits)). When one runs out the answer is
`503` with `retry-after: 5`, and a proposal being approved stays `pending`.
Each bound applies to one wait or one statement, not to the whole request.

**Groups.** The use-case and the store both refuse to add a coupon proposal to
a group, and a coupon item that a group holds anyway ends
`stale` at the group's approval with the note "A coupon cannot be applied as
part of a group; it must be proposed on its own". A coupon for a product that
a group creates is proposed once the group is approved, naming the product's
id.

**What the key learns.** The receipt carries the key's own input, the status,
a generic failure code, the decision note and, once approved, the new
coupon's id in `appliedResourceId`, as every [receipt](#receipts). From
refusals a key learns whether a code is used by a coupon of its workspace,
archived ones included, which the coupon list of `shop:coupons:read` already
answers; whether a product id exists in its workspace, which the product list
of `shop:catalog:read` already answers; that it holds 50 pending coupon
proposals, which its own receipts show; and nothing from the group refusal.
The other [count limits](#limits) answer as for every operation: the workspace
limit tells the key that the workspace already has 1,000 pending proposals,
and nothing about whose they are.

**Review.** The owner CLI prints `once you approve:` while the item is
pending, or `what the review stated:` once it is decided, then one indented
sentence per line, each warning prefixed `warning: `, and every instant as
`YYYY-MM-DD HH:MM UTC`. The sentences state the code, the discount on the
products' total (prices with tax, before shipping) or, for a `per_unit`
coupon, on every eligible unit up to that unit's price, the purchase kinds, the
invoices a subscription discount covers, the products by live title and id (or
every product, including later ones), where the code works (a sales link only
when one-time purchases are eligible), the window, the two use limits as
checks on new checkouts against recorded uses (the per-buyer one counts the
uses with one email address, and a second sentence says that this limit is
counted per email address given at checkout, a different address having its
own count), and, when either limit is set, that a refund gives no use back
and, for a subscription discount on every invoice, that renewals keep the
discount and are not counted against the limits. When an end or a limit
is set, one sentence says that a payment page opened before the end, before a
limit is reached, or before both, can still be paid with the discount, and
when a limit is set, that if one is reached in the meantime, the collected
payment keeps the discount and no use is recorded. A warning says when an
order can be completed without payment. The owner panel titles the card
"New coupon" and states the same sentences in English or Polish, warnings in a warning box above the list; it
shows every instant in the viewer's time zone, then in brackets the zone's
name, its UTC offset at that instant and the same instant in UTC, such as
`1 Jan 2030, 09:00 (Europe/Warsaw, UTC+01:00; 1 Jan 2030, 08:00 UTC)`; a
viewer whose time zone identifier is exactly `UTC` sees the instant once,
labelled UTC, and every other zone, aliases of UTC such as `Etc/UTC` included,
shows the zone identifier, its offset at that instant and UTC; a single
confirmation lists them. Once
the proposal is applied, the target line names the created coupon by its
stored code.
A stored effect the review cannot read as a new coupon shows "This change
could not be read as a new coupon" in the panel and `this item could not be
read as a new coupon; its stored changes follow as they are` in the CLI, with
the stored fields. The sentences rest on the stored effect, not on the input;
only the product titles are read live ([Owner view](#owner-view)).

**Use limits at payment.** The per-buyer limit is compared by email address
when a checkout starts and by member account when a paid order is recorded. A
paid order whose use is refused by then keeps the discounted amount and
records no use. An order the discount makes free, on a payment page opened
before a limit was reached, is refused when the limit is reached in the
meantime: no order and no access are recorded.

## Coupon archive

The same propose-mode key can propose archiving an active coupon of its
workspace by its id. The route, its scope, the direct-mode refusal and the
group refusal are those of [Coupons](#coupons).

| Operation | Shop route | Body | Stored input |
|---|---|---|---|
| `coupon.archive` | `POST /api/m2m/shop/coupons/:id/archive` | `{}` | `{ "couponId": "<id from the path>" }` |

**Input.** The body is exactly `{}`: a field, or a body that is no JSON
object, answers `400` "Invalid coupon archive". The coupon id comes from the
path; an id with a NUL character or with more than 200 UTF-16 code units
answers the same `400`, with or without a well-formed group header. A
missing coupon and a coupon of another workspace both answer `404` "Coupon
not found" with the same bytes. A coupon that is not active answers `400`
"Invalid coupon archive: it would change nothing the owner can see". No
proposal is stored after a refusal, and the coupon is left as it was.

**Order of refusals.** These messages and this order hold for a request that
passed the guards every JSON route has, the body size limit and the
`Content-Type: application/json` check, which answer `400` with their own
messages. The order is that of [Coupons](#coupons): `401` and `403` come
before the id is read, a malformed group header answers `400` before the body
and the coupon are read, the body and the path id are checked next, and a
valid request sent with a group header then answers `409` with nothing
stored. Without a group, the window, that the key still exists and the
[count limits](#limits) are checked before the dry run reads the coupon, so a
key at a count limit gets the `409` of that limit whether or not the coupon
exists; the `404` and the `400` for a coupon that is not active answer only a
request that reaches the dry run.

**Effect and kept facts.** The effect lists `status` from `active` to
`archived`. Three facts are kept unchanged: `code`, `appliesTo` and
`recurringDuration`. The [count limits](#limits) apply, and the limit of 50
pending coupon proposals per key counts archive proposals with new coupons.

**Approval.** It sets the coupon's status to `archived` and writes one
`archived` event of that coupon: the same write an owner's archive makes. It
leaves every other field of the coupon, its recorded uses, other coupons and
other workspaces as they were, and it calls no payment provider. An approval
ends `stale`, writing no coupon change and no coupon event, when the coupon is
gone, when it was archived in the meantime, for example by staff, when its
code, purchase kinds or subscription duration differ from the stored effect,
or when the archive write changes no row.

**After the approval.** A checkout that starts afterwards no longer accepts
the code. When the payment of a checkout that accepted the code earlier is
recorded, the coupon is checked again before the use is claimed. When that
check finds the coupon archived:

- a paid order is recorded with the discount the payment provider applied,
  and no use is recorded;
- an order the discount makes free is refused: no order and no access are
  recorded, and for a subscription whose first invoice the discount makes
  free, no local subscription either.

The check runs before the claim takes the coupon's lock, and the claim does
not read the coupon's status, so the archive alone does not stop the claim of
a payment whose check passed before the approval committed, also when the
approval takes the coupon first. That claim records a use only when the
coupon's use limits, counted again under the coupon's lock, still allow it,
and only once for the same payment. The coupon stays archived.

A local subscription that already records the coupon with a discount on every
invoice keeps it: each of its renewal orders names the coupon and carries its
discount, also after the archive. A renewal is never recorded as a use, before
or after the archive. Separately, the payment provider keeps the discount on
every invoice of a subscription it started from a checkout that handed it a
coupon with a discount on every invoice, also when that checkout completes
after the approval: the checkout handed the provider that discount, and an
approval calls no provider. No command makes an archived coupon active again,
and its code stays taken: a new coupon of the workspace, created by staff or
by a proposal, cannot use it.

**Locks.** A dry run and an approval write the coupon row, so they wait for a
live write or a checkout claim that holds that row. Inside the proposal
transaction the workspace lock is taken first; each lock wait after it has the
5-second `lock_timeout`, and each statement the 2-second (dry run) or 5-second
(approval) `statement_timeout` ([Lock waits](#lock-waits)). A `503` with
`retry-after: 5` says only that this attempt committed no proposal, no archive
and no decision and may be retried: a proposal being approved stays `pending`
and the coupon is left as it was. It says nothing about which wait ran out,
the coupon row, the workspace lock or a statement. When a checkout claim and
an approval meet on the coupon and each wait stays within these bounds, both
finish, whichever holds the coupon first: the coupon ends archived and the use
the claim recorded stays.

**Groups.** A coupon archive never joins a group. A coupon archive item that
a group holds anyway ends `stale` at the group's approval with the note of
[Coupons](#coupons), and the coupon stays active.

**What the key learns.** The receipt carries the key's own input, the status,
a generic failure code, the decision note and, once approved, the coupon's id
in `appliedResourceId`, as every [receipt](#receipts). From a request that
reaches the dry run a key learns whether a coupon id exists in its workspace
and whether that coupon is active, which the coupon list of
`shop:coupons:read` already answers; a coupon of another workspace answers as
a missing one. The [count limits](#limits) are checked before the coupon is
read and answer as for every operation: its own 200 pending proposals, its 50
pending coupon proposals and its 500 proposals in 24 hours, which its own
receipts show, and the workspace's 1,000 pending proposals, shared by every
key of the workspace, which tells it that the workspace has that many and
nothing about whose they are. A `503` tells it only that the attempt may be
retried.

**Review.** The owner panel titles the card "Archive coupon" and states the
sentences in English or Polish; the owner CLI prints them under `once you
approve:` or `what the review stated:`, and the panel repeats them in the
approval confirmation. In English they read:

- "Approving archives the coupon with the code “*code*”: new checkouts no
  longer accept it."
- "A checkout that already accepted the code can still be paid at the
  discounted price."
- only when the coupon is not one-time only, whatever its subscription
  duration: "A subscription checkout whose first invoice the discount makes
  free is refused if it completes after the approval: no order and no access,
  although the payment provider has already started the subscription."
- only when the coupon is not one-time only and its subscription discount
  covers every invoice: "The payment provider keeps the discount on every
  invoice of a subscription started from a checkout that accepted the code
  before the approval." and "Subscriptions that already have its discount keep
  it on their renewals."
- "An archived coupon cannot be made active again, and its code stays taken:
  no new coupon of this workspace can use it."

The confirmation of a coupon proposal, a new coupon or an archive, never adds
the sentence that approving makes a proposed image public, also when its
stored change holds an image address, which it lists literally.

When the stored effect can be read, the target line names the coupon by the
code it records and by its id, in the panel and in the CLI; the panel keeps
the spaces of the code as stored. The sentences rest on the stored effect. A
stored effect the review cannot read as a coupon archive shows "This change
could not be read as a coupon archive, so its fields are listed below as they
were stored." with the stored fields in the panel, also in the approval
confirmation, and `this item could not be read as a coupon archive; its
stored changes follow as they are` in the CLI, where the target line then
names the coupon by its id alone.

## Not yet available

- **Other course changes.** The image of a course, a description of a course
  its own group creates, a new module in a course that existed before
  its group, a lesson placed in a module that existed before its group, other
  lesson placements, and new video and PDF blocks in a lesson's content cannot
  be proposed; an owner session sets them as before.
- **Other coupon changes.** Restoring an archived coupon, a partner label and
  any other change to an existing coupon cannot be proposed. An owner session
  can set a partner label when it creates a coupon and can archive a coupon,
  as before.
  No staff or key command edits the terms or the partner label of an existing
  coupon; a checkout that goes through the payment provider stores the
  provider's ids on the coupon row.
- **Product gallery images.** The product gallery image upload and completion
  routes refuse a propose-mode key. A `product.create` or `product.update` that
  sets `images` may reorder, remove or re-describe images already in the live
  gallery; a gallery entry whose `url` is not in the live gallery is refused at
  submit with `400` and a validation message on `images` saying that the image
  cannot be proposed yet. An owner session and a direct-mode key set the gallery
  as before.
- **Other file changes.** Renaming and reordering files cannot be proposed.
- **Spaces of a product.** Which spaces a product opens is set on the space
  (`space:write`); no shop management key can change it, directly or as a
  proposal.
- **Other images.** Images other than product covers, branding and the
  product gallery (course covers, avatars) cannot be proposed.
- **Checkout appearance images.** A propose-mode key cannot propose a new
  `checkoutAppearance.logoUrl` or `checkoutAppearance.iconUrl`: a
  `settings.update` that sets either to an address other than the live one is
  refused at submit with `400` and a validation message on `checkoutAppearance`
  saying that the image cannot be proposed yet. Clearing them, leaving them
  unchanged and the other appearance fields stay proposable; an owner session
  and a direct-mode key set them as before.
- **Sales link covers.** A `sales-link.create` or `sales-link.update` that sets
  `coverUrl` to an address other than the live one is refused at submit with
  `400` and a validation message on `coverUrl` saying that the image cannot be
  proposed yet. Clearing it, leaving it unchanged and the variant fields stay
  proposable; an owner session and a direct-mode key set it as before.
- **Other integration data.** No other integration setting can be proposed:
  credentials, clearing credentials, the Stripe mode and probe, the storage
  connection and the invoicing secrets stay with the owner's session and with
  direct-mode keys.
- **Retention.** Terminal proposals and their events are kept; a retention
  purge is a follow-up. Until then a sender proposal that sets a sender keeps
  the whole proposed sender in its `input` and, in its `effect`, only the
  sender fields that differ from the stored sender (with the digest and state
  of the stored value where they changed); one that removes the sender keeps
  `sender: null` in its `input` and, in its `effect`, the previous values of
  the fields it clears with the state and digest of the stored value. A
  lesson content proposal keeps its new blocks in its `input` and the whole
  earlier and new content of the lesson in its `effect`, and a course
  description proposal keeps the proposed description in its `input` and the
  earlier and the proposed description in its `effect`.

## Residual lost update

Approval locks the target row and compares effects, so it never applies
something different from what the owner saw. A live writer (an owner tab or a
direct-mode key) that read the row before the approval took its lock can still
overwrite the applied change afterwards. That lost update exists between two
writers that replace the same field from an older read; closing it needs a
revision column and is out of scope.

A live lesson save reaches a renamed lesson this way only when its request
supplies a name. The save locks the lesson row before it reads it: when an
approval holds the row, the save waits for the approval to commit, reads the
approved lesson and writes only the fields its request supplies. A request
that supplies no name keeps the approved one; a request that supplies the name
its sender loaded before the approval writes that earlier name back. The
lesson form in Studio supplies every field, so a form opened before an
approval does this when it is saved after it. In each module that placed it,
deleting a lesson writes only the chapters, so a title or prefix approved
before that write stays.

The same live lesson save reaches approved content when its request supplies
content. An import that updates a lesson it imported earlier writes the
whole lesson from its record, content included, unless a published product
reaches the lesson; run after an approval, it replaces the approved
content.

An approved duration or preview flag is reached the same way: the live lesson
save replaces the duration only when its request supplies one, and the flag
only when its request supplies one. Restoring an earlier version of a lesson
from its history supplies the name, the content, the duration and the flag, so
a restore run after an approval replaces all four.

An approved course description is reached by the course editor, which sends
a description only when the text in its form differs from the one it loaded:
a form opened before an approval whose text was edited writes that text after
it. An import that updates a course it imported earlier writes the course's
description from its record; run after an approval, it replaces the approved
description.
