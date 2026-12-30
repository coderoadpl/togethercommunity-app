# S3-compatible storage

Together uploads browser assets with presigned `PUT` requests. A tenant bucket
must therefore allow the workspace platform origin and every verified custom
domain. Studio → Integrations → Storage lists the current origins and generates
the complete CORS JSON with these settings:

- allowed origins: the platform subdomain and all verified custom domains;
- allowed methods: `PUT`, `GET`, and `DELETE`;
- allowed headers: `Content-Type`;
- exposed headers: `ETag`.

The list updates when tenant routing changes. Copy the regenerated JSON to the
bucket after verifying or removing a custom domain.

Deep health sends an `OPTIONS` preflight with the tenant origin and
`Access-Control-Request-Method: PUT` to the configured bucket for every listed
origin. Results and the ten-minute probe limit are stored in the database, so
all server instances share them. A rejected response or timeout is a warning
and does not make deep health fail. The outbound probes also have a separate
per-run budget, and an unreachable endpoint is reported as unknown instead of
as a bucket CORS failure. Until a verified custom domain has a successful stored
result, Settings → Addresses links back to the storage wizard.

## Image prefixes

Image assets (covers, branding images, avatars) live under these prefixes in the
tenant bucket:

| Prefix | Holds | Served |
|---|---|---|
| `image-asset-candidates/<workspace>/<kind>/` | an upload between its presigned `PUT` and its completion | never. Completion deletes it, also when its checks fail; the minute sweep deletes a propose-mode key's candidate 20 minutes after its upload started, completed or not, a second `PUT` through a still valid URL included, and deletes it once more 10 minutes later, so a `PUT` accepted before the URL expired that finishes after the first delete does not stay either. A live upload that is never completed stays, and the storage orphan report lists it |
| `image-assets/<workspace>/<kind>/` | completed images, and images a change proposal approval published under their SHA-256, written just before that approval commits; a copy written by an approval that then did not end applied stays until its withdrawal or the minute sweep deletes it | through `/api/public/assets/<kind>/<file>`, a redirect to a signed `GET` |
| `image-asset-quarantine/<workspace>/<key id>/<kind>/` | images a propose-mode shop management key uploaded, awaiting the owner's approval | never publicly; the owner previews them through the change proposal owner route |

Suspended members cannot start or complete an avatar upload: both operations
return `banned` before resolving or accessing storage, as other profile edits do.
They can still remove their existing avatar. Google sign-in skips importing a
picture for a suspended workspace membership without rejecting the sign-in;
the conditional avatar write also refuses a membership suspended during import.

The public asset route asks the storage for `attachment` on every SVG through
the signed `response-content-disposition`. Since a provider that ignores
signed overrides is accepted (below), the server also writes every SVG under
`image-assets/` with a stored `content-disposition: attachment`, both a live
completion and a change proposal approval, so a browser that opens such an
address downloads it on any provider. An SVG written before this release
keeps the metadata it was written with, and nothing rewrites it: on a provider
that ignores overrides, upload the image again in the owner's session (a live
upload writes a new object under a new address, with the stored disposition)
and set the field to that address. Proposing the same bytes again through a
propose-mode key does not help: they have the same digest, so approval reuses
the existing public copy, old metadata included.

A propose-mode key's presigned `PUT` targets the candidate prefix like any
other upload, so the bucket CORS rules above cover it; its signature also
covers `content-length`, so the bucket accepts only a body of the declared
size. The quarantine is
described in [Change proposals](change-proposals.md#images).

## Download file prefixes

Product files live under the workspace's private download prefix:

| Prefix | Holds | Served |
|---|---|---|
| `<workspace>/product-downloads/<product>/<file>/` | files uploaded in the product editor | to buyers with active access, through a signed `GET` or a personalised copy |
| `<workspace>/product-downloads/key-uploads/<key id>/` | a shop management key's upload between its presigned `PUT` (signed for the declared size) and its completion | never. A completion copies it server-side and deletes it; the minute sweep deletes it again once its upload record is 20 minutes old and no completion holds it, a second `PUT` through a still valid URL included, and once more a day after the upload URL expired (a day and 15 minutes after the upload started), so a `PUT` accepted before the URL expired that finishes after the sweep does not stay |
| `<workspace>/product-downloads/key-files/<key id>/<file>/` | files a shop management key staged, by completing an upload or by a server-side copy of a ready product file; once attached, the product file itself | never to a key or a buyer while staged; the verified owner gets a 60-second signed download of one a pending change proposal holds ([Download files](change-proposals.md#download-files)); an attached file is served like any other product file |

A key writes only its own `key-uploads/` object, through the presigned `PUT`
of its upload ([Download files](shop-management-keys.md#download-files)).
Only the server writes under `key-files/`: the completion of an upload and a
key's copy of a ready product file write the staged object with the
workspace's storage credentials, which no key ever receives. The server-side
copy into `key-files/` replaces the object metadata with
`application/octet-stream`, `attachment` and `no-store`, so no header the key
sent with its upload survives.

Who deletes them:

- a `key-uploads/` object: a completion that staged it or that failed for a
  definite reason (nothing uploaded, a wrong size or type, a copy the storage
  refused), and the minute sweep once its upload record is 20 minutes old; for
  a record whose completion attempt is still running or was interrupted (its
  outcome unknown), only once that attempt also started 30 minutes ago, while
  a record with no attempt, a completed one or one that failed definitely
  needs only the 20 minutes. When the
  sweep settles the record it records, in the same transaction, an owed
  deletion of the upload object that is due a day after the upload URL
  expired (a day and 15 minutes after the upload started), and deletes it once
  more then, whether or not an object is there. Until it is due, that owed
  deletion is not counted against the staging limits: the daily limit still
  counts the upload's declared bytes for the day after the upload started,
  which leaves those bytes uncounted for the last 15 minutes before the delete
  is due; once due, it counts until the storage confirms the delete;
- a `key-files/` object that is still staged: a completion or copy that wrote
  it and then failed for a definite reason; the key's discard, also of a file a
  pending proposal holds (an approval of that proposal then ends `stale`);
  the release after a rejection, withdrawal or recorded expiry of the change
  proposal that held it, or after the revocation or purge of its key; and the
  minute sweep 7 days after staging, once the key is revoked, expired or purged,
  or once the proposal that held it was rejected, withdrawn or expired. The
  release and the sweep never delete a file a pending, unexpired proposal
  holds;
- the destination of a completion or copy whose storage outcome is unknown (a
  copy or read the storage did not answer in time, a connection error, a server
  error, a copy answer without a copy result): only the minute sweep, once its
  record is 20 minutes old and 30 minutes have passed since the attempt
  started, the time within which the storage finishes a copy it accepted
  (below), because a copy the storage still runs may land after any earlier
  delete. Until then the
  record keeps the upload object and the destination, and both count against
  the key's limits;
- the destination of a completion attempt that a later completion took over:
  the takeover, which counts that extra object against the key's and the
  workspace's limits under their staging locks and is refused when it does not
  fit, writes a destination of its own under a fresh file id and, in
  the same transaction, records the earlier destination as an owed deletion
  that is due 30 minutes after the earlier attempt started. The minute sweep
  deletes it then, whether or not an object is there, and it counts against the
  key's limits until the storage confirms the delete;
- a `key-files/` object that is attached: removing that file version (by a
  direct-mode key, by an approved `download.remove` proposal or in the product
  editor) or deleting the draft product.

Every staged or upload object is owned by a database row: an upload or copy
record (its upload object, and its destination until a completion hands it to a
staged row), a staged file, or an owed deletion (the upload object of a settled
upload included, until its second delete a day after its upload URL expired). The
exception is a provider write that lands later than the assumptions at the end
of this section allow: such an object has no row and only the storage orphan
report lists it. Which row a storage delete holds depends on the row. The
release of an upload or copy record, after a completion or copy and in the
minute sweep, deletes its objects while its transaction holds the record row.
A staged file is never deleted under its own row: the key's discard, the
release after a decision and the minute sweep lock it, remove it and record an
owed deletion of its object in one committed transaction, and the delete then
runs while a second transaction holds that owed-deletion row, as the sweep's
delete of any owed deletion does (the first delete after an owner's removal is
the exception below). Either way an attach, which needs the staged row,
can no longer take over an object whose delete is sent. The
copy and the read of a completion or copy hold no row lock; they are fenced by
the attempt id and by a destination of their own. A delete that takes effect
while its transaction rolls back, or whose answer is lost, still leaves the row
in place, and the sweep deletes the object again. A `404` answer to a delete
whose body is a complete S3 error document (an `Error` root closed at the end
of the body, no comment or processing instruction in it, exactly one `Code`
element directly under the root) with the code `NoSuchKey` counts as a
confirmed delete: the code is read from the answer, not checked against the
bucket. Any other `404` (an empty body, or one that cannot be read within its
size limit or deadline, a proxy page, a missing bucket `NoSuchBucket`, a
document cut off or carrying a comment) does not. A read, a digest
or a copy answered `404` with `NoSuchBucket`, or with a body that cannot be
read, is a storage error, not a missing object. Removing a file version or deleting a draft product whose file
object a key staged (`key-files/<key id>/<file>/<name>`; an owner file of a
product whose id is `key-files` has one segment less and is not one),
discarding a staged file, and the minute sweep of
a staged file record the object's deletion in
`change_proposal_download_deletions` in the transaction that deletes the file's
row, before any storage delete, owed by the key whose `key-files/` prefix holds the object,
whoever removed the file; the owed bytes count against that key's and the
workspace's staging limits until the storage confirms the delete
([Download files](shop-management-keys.md#download-files)). After a key's
removal or discard, and after the sweep moved a staged file, the deletion that
follows holds and removes that row, and keeps it when the storage does not
confirm the delete; after
a removal in the product editor, an approved removal proposal or a draft
deletion the object is deleted once after its row as before, without the owed
row, and the minute sweep deletes it once more and removes the row. That delete cannot remove a newer file: every
completion attempt and every copy writes a destination of its own under a fresh
file id, and no path writes to a `key-files/` address that a staged file or a
product file names. A late copy of a superseded completion attempt lands only on
that attempt's own destination, which no staged file names and the sweep
deletes. This rests on two assumptions: an S3-compatible provider finishes or
abandons a CopyObject it accepted within 30 minutes (the signed copy request
itself expires 60 seconds after it was signed), and a `PUT` it accepted before
the upload URL expired within a day.

The bucket must not keep object versions: leave versioning off (never
enabled), or, where the provider keeps versions, add a lifecycle rule that
expires noncurrent versions and delete markers. Every delete the server sends
names an object key without a version, so on a bucket that keeps versions it
only adds a delete marker and the earlier bytes stay stored as a noncurrent
version, and each `PUT` through a still valid upload URL keeps one more full
version. The staging limits, the owed deletions and the minute sweep count and
delete current objects only, so on such a bucket the stored bytes grow past
every limit while the database shows them deleted. The storage probe does not
read the bucket's versioning status; check it with the provider when you
configure the bucket.

The minute sweep has a budget of 10 seconds of its own. The cron route runs it
after e-mail and refund dispatch with a fixed server-side deadline 50 seconds
after the tick started (`CRON_FUNCTION_LIMIT_MS` minus 10 s; Kubernetes
`CronJob`s invoke the Node server with a 90-second HTTP timeout and
`activeDeadlineSeconds: 150`), and does not start it
at all when the dispatch before it already reached that end. The Node ticker
starts it before the dispatch and awaits it beside the dispatch, and its tick
ends when both are done. It starts no
workspace and no row after the earlier of the two ends, and the deadlines of
its lock waits and storage requests end by then. These ends are scheduling
targets, not a guaranteed return time: the wait for a pool connection is not
counted in them, and statements bounded one by one can together run past
them. Its discovery of workspaces, the listing of a workspace's rows and the
recording of their failed attempts run with a statement timeout and a lock
timeout of what is left, but at least 1 second, and one that runs out lists or
records nothing, so its rows wait for the next run. The retention purge of a
workspace runs in one transaction and sets, once before its statements, a
statement timeout of what is left and a lock timeout of the lesser of that and
the configured lock wait cap (5 seconds by default). Its statements delete the
records, insert their purge events (skipped when no record was purged) and
delete the expired events, and it deletes nothing when one of them runs out. The timeout bounds each
statement, not the purge as a whole: three statements that each finish within
it can together end, and commit, after the run's budget is spent. The listing
after the purge starts only when what is left still covers a row. The retention purge of a workspace deletes at
most 50 settled records and 50 expired events per run, oldest first, so a
backlog is worked off over several runs. It starts a row only when what is left covers a lock wait of at least 250
milliseconds and 1 second for each of the row's storage deletes (two for an
upload record that still owns its upload object and its destination). The row's
lock wait gets what is left minus those seconds, and each delete, the lookup of
the storage endpoint included, gets at most 10 seconds and what is left minus 1
second for each delete still to come in that row, so the sweep's lock waits and
storage requests end by its end; the remaining 10 seconds of the server-side
budget (`CRON_FUNCTION_LIMIT_MS`) are for its database statements and the answer. It serves workspaces, and inside a
workspace one queue of upload and copy records, staged files and owed deletions
(an owed deletion with a not-before time only once that time passed), longest
waiting first, by the time of a row's last failed delete or else its creation;
a failed delete records its attempt, so rows whose deletion keeps failing move
behind the others. A row another request holds past the lock wait, and a row
the budget could not cover, are tried again on the next run. A workspace whose
database or storage call rejects is logged and counted and the sweep goes on
with the next workspace; a run with any such failure answers its count, which
the tick logs as a failed run, and the rows wait for the next run. Each state change of an
upload or copy record is appended, in the same transaction, to
`change_proposal_download_upload_events` (the record, the key, the attempt, the
kind of change and a short machine reason), which the sweep deletes 30 days
after each event. The storage orphan report counts the objects these rows name
(staged objects, the upload object and the destination of an open record, owed
deletions) as pending, and classifies an attached object like any other
product file. Files uploaded in the product editor are deleted as before: the
object is deleted once after its row.

A file a key staged is stored as `application/octet-stream` with a bare
`attachment` disposition, and a buyer's signed link asks the storage for the
file's type and name instead (`response-content-type`,
`response-content-disposition`). The storage probe that runs when storage is
configured or tested signs such a read of its scratch object and reports
`signedResponseOverrides` in its diagnostic: `"honoured"` when the answer
carries the requested type and name, `"ignored"` when the provider answers the
read without them, and `"refused"` when the read with the overrides fails. None
of them fails the configuration. With a provider that ignores the overrides, a
buyer receives such a file as an `application/octet-stream` download named
after the last segment of its stored object, the file's sanitised name. For a
provider that refuses them the diagnostic message is a warning that buyer
download links carry these overrides, so buyers may not be able to download
files from it. The storage wizard in the panel shows either outcome after the
probe as a warning in the page's language instead of the plain success
message, and still lets the owner save; after saving, the warning says that
the configuration was saved and keeps what buyers' downloads get.

## File versions

Digital download products deliver personalised PDF and EPUB copies or signed,
expiring links as described below.
In the product editor, add a file or enter an optional version note and choose
**Upload new version** on a ready file. The same upload control creates a new
storage object. Completion assigns the next number in that file's lineage and
supersedes the previous latest version atomically. Version notes are trimmed,
limited to 500 characters, and visible to buyers.

Buyers with active product access see the latest ready version of each file in
My products. **Previous versions** expands the full ready version history, with
a separate download link for each version. An expired grant or a non-member
cannot download either current or previous files. Signed links retain the
existing one-hour lifetime; storage URLs are never exposed in read models.

A browser that opens a download link and the download fails is sent back with
`303 See Other` to `/my/products` carrying one of three failure codes
(`no_access`, `not_found` or `failed`) and the product and file references, and
My products names the failure. A signed-out browser is sent to sign-in with a
return to My products. Only a navigation whose `Accept` header ranks
`text/html` above `application/json` is redirected; JSON clients, a missing
`Accept` header and `*/*` keep the JSON error envelope and its status.

Deleting a version removes only its row and its own storage object. Deleting
the latest version promotes the newest remaining ready version atomically.
Deleting the last ready file preserves existing behavior: the product remains
published but has no downloadable file until another upload completes. A new
publication still requires a ready file or another supported delivery method.

New versions do not automatically email buyers. The publisher can send a
campaign to announce an update. Visible watermarks and an online reader are outside this flow. The CLI has no product-file upload command for an owner session; a direct-mode shop management key uploads and attaches files with `shop files upload`, and a propose-mode key uploads them and proposes attaching them with the same command ([Download files](shop-management-keys.md#download-files)).

The additive migration backfills existing files as version 1 in their own
lineages. Pending replacements retain their target until completion; retries of
an already completed upload do not create another version.

## Copy identifiers

Downloads during member impersonation serve the unchanged original through a
signed link after the member, active-grant and ready-asset checks. They do not
read or personalise the object and do not issue a copy registry row.

Each ordinary member download issues a fresh opaque identifier (`copy_` followed by
26 base32 characters encoding 16 cryptographically random bytes). PDF copies
carry it in the Info dictionary under `together:copy` and Keywords, and in XMP
under `together:copy` and `pdf:Keywords`. Info and XMP Keywords stay synchronized.
PDF saving rewrites the file. Signed or certified PDFs are therefore delivered
unchanged through the signed link and recorded as not personalised. PDF/A
conformance is not preserved, including the custom XMP namespace without a
PDF/A extension schema. Use the original stored file when conformance matters.
EPUB copies carry an OPF `dc:identifier` with `opf:scheme="together-copy"` and a
`meta` element with `property="together:copy"`. Existing publication identifiers
remain intact. This deliberately retains both metadata forms required by the
copy format: `opf:scheme` is EPUB 2 markup, while `meta property` and the package
`prefix` are EPUB 3 markup. Strict EPUB 2 and EPUB 3 validators therefore reject
the mixed OPF vocabulary. Use the original stored EPUB when strict conformance
is required. Only metadata changes; there are no visible marks, DRM, limits,
or notifications. A determined user can remove the metadata.

`PERSONALISATION_MAX_BYTES` defaults to 20 MiB for the Node server; the
Kubernetes base manifest (`deploy/k8s/base/together/app/kustomization.yaml`)
sets `PERSONALISATION_MAX_BYTES=4194304` (4 MiB). The legacy Vercel entry point
(`entry.vercel.ts`) hard-clamps the effective ceiling to 4 MiB, even when
configuration requests more, to stay below the [4.5 MB Function response limit](https://vercel.com/docs/functions/limitations#request-body-size).
The clamp applies to recorded size, storage reads and final personalised output,
so oversized copies use the signed-link fallback before any response is committed.
The staff product editor shows a note on a file above the configured ceiling,
whose copies are therefore delivered without an embedded copy identifier;
buyers' rows in My products show no such note.
The recorded asset size and
supported content type are checked before fetching. At most two personalisations
run concurrently per composed server instance through an injected slot adapter;
this is an instance concurrency limit, not a deployment-wide limit. With the
default Node ceiling, an instance can run two concurrent pdf-lib passes on
20 MiB inputs. Parsed PDF objects, decoded metadata and output buffers add
memory overhead, so 40 MiB is not a process memory ceiling. Lower
`PERSONALISATION_MAX_BYTES` when the instance memory budget requires it.
Saturated requests use the signed-link fallback before fetching any object.
Slots are released on success and failure. The S3-compatible reader
uses Content-Length to reject oversized or unknown-size objects before reading
a body, then verifies the streamed byte count without buffering above the
ceiling. PDF and EPUB personalisation buffers only capped files. EPUB container
and OPF expansion and the final output are bounded too. Other ZIP entry local
records remain byte-identical, and `mimetype` is first and uncompressed. Its
original local record is retained when already first, stored and without extra fields.

Unsupported types, oversized files, unavailable storage reads and unsupported
or malformed metadata fall back to the existing one-hour signed link. The
choice is final before any HTTP response is committed. Successful personalised
responses include the original attachment filename, content type, content
length and `Cache-Control: no-store`. Active grants and ready assets remain
mandatory for current and previous versions alike. The API method guard rejects HEAD
with 404 before Hono can dispatch it to GET; it neither fetches an object nor
creates a registry row.

The private `download_copies` registry records every issued response, including
fallbacks with `personalised=false`. Such fallback identifiers are not embedded
in the original file. The row joins tenant, member, product, asset, lineage and
version, and snapshots the filename and issue time. Personalised rows also
store SHA-256 and the exact output byte count; fallbacks leave both null. A
registry write failure prevents delivery. These are issued responses, not proof
that the client finished transferring the file.

`orderId` is the newest order for that tenant, member and product whose current
status is exactly `paid`, ordered by creation time descending and then ID
descending for ties. Pending, failed, refunded and partially refunded orders do
not qualify. When no paid order exists (for example a manual grant, M2M
enrolment or subscription access without a matching paid order), it is null.
Order selection never grants access.

Staff with `order:read` can see issued copies on order and member details and
find an identifier within the product's Downloads tab. The tenant-scoped
`GET /api/download-copies` API requires an order, member, or product plus
identifier filter. The CLI exposes the same operation through `product copies`
with `--order-id`, `--member-id`, or `--product-id` and `--copy-identifier`.
Each request returns at most 50 copies, newest first, ordered by issue time and
ID descending. The cards load further pages only through **Show more copies**.
The API and CLI accept `cursor` / `--cursor` as the last row's `createdAt`, `~`,
and URI-encoded `id` (encode any `~` in the ID as `%7E`). The next page excludes
that row and newer rows, including copies issued between requests.
There is no public registry lookup or buyer-facing registry API.

Member erasure deletes all that member's registry rows in its existing
transaction. Issuance and erasure lock the member row to prevent late registry
writes after erasure. Issued filenames and version references survive asset
deletion until member erasure or tenant deletion; original stored files remain
shared assets. Erasure cannot edit copies already held by buyers.

Tenant owners should explain this metadata identifier and its purpose,
controller access and erasure policy in their terms and privacy information.
Do not put names or email addresses into the file metadata.

## Organization storage

An organization can hold one S3-compatible connection that its linked
workspaces share. A workspace keeps its own bucket by default; an organization
owner switches it with `org workspace source storage` and may give it a
subfolder ([CLI](cli.md#organization-storage-and-source)). Studio →
Integrations → Storage then shows the organization and the subfolder instead of
the connection wizard.

Every object key of an inheriting workspace gets this prefix, and the keys
documented in the sections above follow it unchanged:

```text
[<root prefix>/][<subfolder>/]workspaces/<workspace id>/<key>
```

- The root prefix is optional and belongs to the organization connection; the
  subfolder is optional and belongs to one workspace.
- `workspaces/<workspace id>/` is always present. Neither folder may contain a
  `workspaces` segment, so the first such segment marks the workspace id and
  two workspaces never share a prefix, also without a subfolder or with the
  same subfolder.
- A folder has at most four segments of letters, digits, `.`, `_` and `-`,
  each starting with a letter or digit, without `..` and at most 128 characters
  in total. The database repeats this check on the stored subfolder.
- The storage adapter adds the prefix to every signed request, copy source and
  listing, removes it from listed keys, and rejects a listing answer that holds
  a key outside the prefix. A key with a `.` or `..` segment is never signed
  under a prefix.
- Database rows keep the workspace-relative key, and public addresses
  (`/api/public/assets/<kind>/<file>`) do not change with the source.

A workspace that uses its own connection has no prefix: its keys and addresses
are byte for byte what they were before organization storage existed.

The organization probe writes, reads and deletes its test object under the root
prefix. The bucket CORS rules must list the platform origin and every verified
custom domain of every inheriting workspace; the storage wizard that generates
that JSON is hidden while the storage is inherited, so collect the origins from
each workspace's Settings → Addresses.

### Moving a workspace between storages

Switching the source moves no objects. The switch is refused while the storage
in force lists an object under `image-assets/<workspace id>/`,
`image-asset-candidates/<workspace id>/`,
`image-asset-quarantine/<workspace id>/` or `<workspace id>/`, so a workspace
with files cannot lose sight of them by accident. Copy first, then repeat the
switch with the objects-copied confirmation:

```bash
aws s3 sync s3://workspace-bucket/ s3://organization-bucket/shops/acme-shop/workspaces/<workspace id>/ \
  --endpoint-url https://storage.example.test
```

The check runs inside the switch itself. While it runs, every storage request
of that workspace (upload, download, public asset) answers `503`
(`integration_unavailable`) and succeeds when repeated a moment later, so
nothing is signed for the storage the workspace is about to leave. A request
that already resolved the storage inside a database transaction makes the
switch wait for up to five seconds; after that the switch answers `503` and
changes nothing, so repeat it. Storage requests answer `503` during that wait
too. The check lists the workspace's objects at the provider, so a provider
that does not answer keeps the workspace's storage unavailable until the
listing times out (30 seconds per listing, four listings at most).

Two things stay outside the check. An upload address issued before the switch
remains valid until it expires: a file sent to it afterwards lands in the
storage the workspace left, is never recorded, and the upload has to be
repeated. A request that resolved the storage an instant before the switch can
still finish its write there. Switch while the workspace is quiet, and pause
uploads for the time of a copy: the objects-copied confirmation skips the check
and trusts that the copy is complete.

The check does not see keys written before keys carried the workspace id; copy
the whole bucket as above when in doubt. Changing the subfolder, or the
organization's provider, endpoint, bucket or root prefix, needs the same copy
and confirmation. Replacing only the organization's access keys does not.

Lesson PDF blocks that store an absolute storage address are signed with the
workspace's own saved access keys and never with the organization's, so those
files stay in the workspace bucket and keep working only while that saved
connection is valid.

A suspended organization cannot change its storage connection, and its
inheriting workspaces keep reading and writing their files. Removing the
connection (`org secret delete s3.configuration`) is refused while a workspace
takes it. When an inheriting workspace has no usable organization connection,
storage answers as not configured; it never falls back to the workspace's own
saved connection.

Rolling back to a release without organization storage requires switching every
workspace back to its own storage first: that release cannot read a `storage`
source row.

## Database connections

The node-postgres pool expires idle connections after 30 seconds, enables TCP
keepalive, limits connection attempts to 10 seconds, and allows the process to
exit while connections are idle. PostgreSQL servers, connection poolers, or
network intermediaries can close idle connections while the process remains
running, leaving a dead connection available for reuse.
The pool removes and closes a failed idle client before emitting its error;
the registered error listener logs the failure so it cannot become an unhandled
pool error that crashes the process. The listener does not release the client
again. These settings do not affect the legacy `neon-http` driver.
