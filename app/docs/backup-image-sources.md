# Backup image locks and source mirror

The backup image has one supported proof platform: `linux/amd64`. This procedure
changes neither the backup schedules nor the library exception. The existing
`backup-image-libraries.tsv` remains the closed library-name allowlist.

## Approved records

- `backup-image-lock.json` records each copied Debian package's exact binary
  version, source package/version, SHA-256 of its copied copyright file, and
  chosen license. It also locks the Node and age binaries and their notices.
  The age record contains the complete Go build information: toolchain, command
  identity, main module, dependencies, module sums, and build settings.
- `backup-image-sources.lock.json` records the exact source file names, HTTPS
  addresses, sizes, and SHA-256 checksums. Debian and PostgreSQL source sets
  include the `.dsc` and every file in its `Checksums-Sha256` field. Source
  identity and the complete file set must agree with the descriptor. Node,
  age, the Go toolchain's standard library, and every shipped Go module also
  have exact source archives. Sources are downloaded as data, never extracted
  or executed by the verifier.
- `LicenseRef-Node-Bundled-Notices` means the complete, checksum-locked upstream
  Node `LICENSE` file, including its individually licensed bundled components.
  A package's selected license does not replace the full copied copyright
  notice or remove other components' attribution requirements. `base-files`
  supplies license texts only, not its GPL-licensed program code.

The initial records were read from the exact digest-pinned donors in
`deploy/backup.Dockerfile`, and age's checksum-verified v1.4.0 amd64 archive.
The Debian records come from the PostgreSQL donor, except `ca-certificates`,
which comes from the Node builder. In particular, the PostgreSQL 17 tools'
`libpq5` is from source package `postgresql-19`; its source is not inferred
from the client major version.

## Enforced build path

The Dockerfile compiles a dependency-free Go verifier in a separate pinned
builder, running its tests with networking disabled. No verifier, compiler,
source archives, or source cache is copied into the final backup image.

The runtime assembly first runs the existing ownership/allowlist guard. The
verifier then compares the actual `PACKAGES.tsv` and copied copyrights with the
approved lock, reads age's embedded metadata using `debug/buildinfo` without
executing age, and compares the binaries and notices with their hashes. Missing
metadata, additional modules, replacements, changed toolchains, changed settings,
missing inputs, and any version/hash mismatch are errors. There is no learning
or auto-approval mode.

`SOURCES.tsv` and `LICENSES.tsv` are generated only after the actual package
inventory matches the lock. Source fetching re-verifies the root and its source
list, downloads every locked source file, checks its length and SHA-256, and
compares each descriptor's exact file set and source identity. A failed request,
missing file, corrupt cache entry, or incomplete descriptor fails the image
build. The built image carries the two approved JSON records at
`/usr/share/licenses/IMAGE-LOCK.json` and `SOURCE-LOCK.json`, alongside the TSVs.

These checks are part of the Dockerfile and therefore apply to the existing
release build without depending on the separate `backup-image` CI job from
#654. No duplicate CI job is introduced here. The PR workflow routing change
in #722 is separate; an absence of full PR CI is not evidence that these
checks passed.

The `backup-image` CI job (`pnpm run backup:image:check`) pulls the
digest-pinned base images from Amazon ECR Public and Docker Hub on every run,
with no image cache, so each run resolves and verifies the same digests again.
It signs in to Amazon ECR Public through OIDC when `ECR_PUBLIC_ROLE_ARN` is
configured and falls back to anonymous pulls otherwise; Docker Hub images are
always pulled anonymously. See
[Manifest, plan and gate](promotion.md#manifest-plan-and-gate).
When a build fails only because a step
that resolves or pulls one of those pinned base images (or fetches its registry
token) got a throttling answer (`429 Too Many Requests`, `toomanyrequests`),
a `500`, `502`, `503` or `504` answer, or a TLS handshake timeout, I/O timeout,
connection reset or unexpected end of stream, the job waits and runs the same
build command again. It waits at most five times per job, for 10, 20, 40, 80
and 120 seconds (270 seconds in total), and logs each wait with the image
reference, the registry answer and the attempt number. After the fifth wait the
next such failure fails the job with the last registry answer. Every other
failure, including a failed build step, a missing digest, an authorisation
error or a timed-out build, fails the job on its first attempt with its original
output.

Build from the repository root without publishing an image:

```sh
docker buildx build --platform linux/amd64 --file deploy/backup.Dockerfile \
  --target backup --load --tag together-backup:proof app
```

Unit tests use recorded synthetic ELF and source fixtures, an in-memory HTTP
transport, and temporary directories. They require no network or containers:

```sh
GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off \
  go test -C app/scripts/backup/imageproof -count=1 -race ./...
```

Go 1.27 or newer is required. The Dockerfile supplies its own pinned Go version.
For an independently exported image root, compile the verifier outside that
root and run `verify-root ROOT APPROVED_IMAGE_LOCK APPROVED_SOURCE_LOCK`.
Use the reviewed repository records as those arguments, not records trusted
only because they were found inside the image. `check-sources` takes the same
arguments followed by an existing cache directory; it is fully offline.
`fetch-sources` has the same arguments but can fill missing cache entries from
HTTPS. It never silently replaces a corrupt entry.

## Prepare a mirror artifact without publication

Export the dedicated target from the same commit, lock files, platform, and
build arguments as the image being distributed. This prepares files locally;
it does not push an image, upload an artifact, or publish a source location:

```sh
docker buildx build --platform linux/amd64 --file deploy/backup.Dockerfile \
  --target source-mirror --output type=local,dest=./backup-source-mirror app
```

The export contains a directory named by the SHA-256 of the **exact bytes** of
`backup-image-sources.lock.json`. It contains:

- `inventory.json`, byte-identical to that source lock;
- `image-lock.json`, the approved package and build record;
- `files/<sha256>/<original-filename>` for every exact source file;
- `SHA256SUMS`, covering both records and every mirrored source file.

The preparation step is offline and rechecks every cached file and every
source descriptor before copying. It refuses to overwrite an existing
inventory directory. It preserves original file bytes, including source
notices and Debian changes. It creates no archives containing extracted
third-party code in the repository.

An existing verified cache can also be exported using the standalone verifier:

```sh
scratch=$(mktemp -d)
GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off \
  go build -C app/scripts/backup/imageproof -o "$scratch/imageproof" .
"$scratch/imageproof" prepare-mirror app/backup-image-lock.json \
  app/backup-image-sources.lock.json /path/to/verified-cache "$scratch/mirror"
```

## Publication procedure — owner approval required

**Stop before uploading anything.** Preparation and green tests do not authorize
publication. No publication destination or credentials are configured by these
tools. Control 4 remains open until the owner explicitly approves and publication
is verified.

1. Record the backup image digest, commit, and source-inventory digest. Extract
   `SOURCE-LOCK.json` from that image without running its programs and compare
   it byte-for-byte with the prepared `inventory.json`.
2. In the prepared inventory directory, run `sha256sum --check SHA256SUMS` and
   confirm its directory name equals `sha256sum inventory.json`. Preserve this
   verification result with the release evidence.
3. Obtain explicit owner approval for the public destination and upload. The
   destination must allow anonymous HTTPS retrieval without an expiring token
   and retain immutable objects independently of upstream archives.
4. Only after approval, publish the entire inventory directory under its digest
   without renaming individual source files or overwriting an earlier digest.
   Keep the inventory, image lock, and checksums with the sources. A tar archive
   may be an additional transport, not a substitute for documenting how to
   retrieve the individual exact files.
5. Download every published file anonymously into a fresh empty directory and
   verify all lengths and hashes against `inventory.json` and `SHA256SUMS`.
   Record the public inventory URL and the image/source digests. A successful
   upload response alone is not verification.
6. In a separate reviewed change, add the verified public source location to
   the image notices and release record. Keep the exact upstream addresses as
   well. Keep sources obtainable for as long as their image is distributed.

Do not mark #655 fully resolved based on artifact preparation alone.

## Updating an approved lock

A digest refresh that changes a shipped version must fail until its records
are reviewed. Do not copy new values into the lock merely to clear the error.
Use the proposed donors' `dpkg-query` records and copied copyright files, plus
`go version -m -json` on the proposed age binary (this reads it, not executes it).
Review the selected licenses against the full notices and the existing closed
library exception. Resolve exact Debian versions through snapshot.debian.org's
source-file records and PostgreSQL's exact `.dsc`; record the descriptor itself
and all listed files, including their measured sizes and SHA-256 checksums.
Record exact Node/Go/module source archives too. Keep candidate records separate
until reviewed. Verify the approved new record against a clean assembled root,
fetch sources into a fresh cache, rerun offline tests, and prepare a new mirror
inventory. Never bypass these steps with a fallback to an unversioned URL.
