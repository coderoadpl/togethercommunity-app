# Migration release classes

`drizzle/release-classes.json` declares a release class for every SQL migration.
`pnpm run migration-release-lint` checks these declarations with a conservative
text detector. It also runs through `pnpm run migration-lint`, inside the existing
`pnpm run check` aggregate.

**A declared class is NOT a proof and NOT an authorisation.** This is validation
and documentation only: the declaration does not approve execution, prove
old-application compatibility, or measure locks, duration, or production data.
The migration runner and transaction handling do not consume these declarations.
The signed production release manifest records them for downstream deployment
planning; the application repository does not calculate an overall release class.

## Signed release manifest

`deploy/build-release.mjs` preserves the `commit`, `sequence`, `appDigest`,
`edgeDigest`, and `edgeMode` fields in `release.json`. It adds the required
`backupDigest` (`sha256:` followed by 64 lowercase hexadecimal digits, excluding
the zero placeholder) and `migrations`. Future format changes must be additive.
Each migration contains only its journal `tag` (without `.sql`) and `class`.
The manifest includes the entire journal in its array order, rather than the
set difference from another release. A nonempty journal must have distinct tags
and each `idx` must equal its array position; malformed journals stop the build. Extra declarations without journal entries
are omitted. Missing declarations and invalid class values both become
`unknown-needs-review`: a package for a planned maintenance window can still
be signed without passing through an unrecognized classification string.
The separate migration release lint continues to reject missing or invalid
class declarations in pull requests.

The production workflow builds the app and manifest from the same checkout.
Before signing, it runs Node without network access, capabilities, privilege
escalation, or a writable root filesystem in the app image addressed by its
published digest. It checks that the baked `APP_COMMIT_SHA` equals `GITHUB_SHA`
and reads both the journal and release class declarations from `/app/drizzle`.
It compares the complete ordered tag–class pairs against the manifest, using
the same normalization rules for missing or invalid classes and never sorting
either side. This proves that
the package covers the same journal as that exact image; its count also equals
that image's `/api/health` `expectedMigrations`, which uses the journal length.
It does not prove that a database has applied those migrations or that the old
application is compatible with the new schema.

The primary CI migration services (`check`, `smoke`, and every `e2e` matrix
entry) use a pinned PostgreSQL 17 image. After the service container becomes healthy and before
migrations, each job queries `SHOW server_version_num` using `psql` inside that
container and fails unless the value is within 170000–179999.
The `check` job sets `MIGRATION_TEST_PG_CONTAINER=postgres` so migration dump
and restore tests use that container's PostgreSQL tools instead of the runner's
possibly older clients. Temporary databases for local PoC, subscription, and
marketing E2E scripts also use PostgreSQL 17.

The self-host quickstart probe is an explicit exception: the `smoke` job also
runs `quickstart:probe`, which starts `docker-compose.yml` and applies migrations
using its pinned PostgreSQL 16 image. That probe tests the supported self-host
configuration; it does not use or inherit the primary service's version check.
Both that Compose file and `docker-compose.dev.yml` keep their existing major
versions because their persistent volumes require a separate upgrade decision.

## Classes

- **additive-safe**: intended to run while the old application version still
  serves. The detector recognizes only narrow nullable-column additions with
  no default or constraint, and indexes on tables created earlier in the same
  migration. Application compatibility still needs review.
- **alone**: must be the only migration of its release. The detector assigns
  new-table and enum-type migrations here, conservatively isolating schema
  units and their references. Indexes on those newly created tables do not
  themselves require a window. This lint does not inspect release membership
  or enforce isolation at runtime.
- **window**: needs a planned window because it blocks, rewrites, or drops.
  Rules include table or column drops, type changes, renames, explicit locks,
  procedural `DO` blocks, table rewrites, and non-concurrent indexes on existing
  tables. All `UPDATE` and `DELETE` statements are classified this way: a
  `WHERE` clause alone is not evidence of a bounded backfill. The detector also
  conservatively requires a window for every `SET NOT NULL`, even when a
  validated check might avoid a scan, and for column defaults or generated
  columns. It does not attempt to prove those exceptions from SQL text.
- **unknown-needs-review**: SQL outside the recognized rules, empty input, or
  unsupported lexical syntax. It never silently becomes additive-safe. A
  reviewer must resolve the uncertainty before scheduling execution; declaring
  it unknown only records that uncertainty, not clearance to run.

For validation the order is `additive-safe < alone < window < unknown-needs-review`.
The highest detected class across all statements is the minimum declaration.
Unknown is deliberately strongest so it cannot be hidden behind a window label.
Concurrent indexes are classified at least `alone`, but the existing migration
lint still rejects them because the current runner uses a transaction.
Quoted or schema-qualified relation names must match exactly for the detector
to recognize a newly created table. A plain `CREATE TABLE` must have one balanced,
nonempty column-definition list and no trailing clauses; unsupported clauses
remain unknown. Every top-level `CREATE TABLE ... AS` requires a window,
regardless of the query spelling. `AS` inside a column definition is not a
query marker. Nested block comments are unsupported and fall back to unknown.
These conservative limits can over-classify migrations.

The runner's default 5000 ms instruction lock-wait limit applies to row locks in
data migrations as well as schema locks. An `UPDATE` or `DELETE` can therefore
fail with SQLSTATE `55P03`, rolling back the migration transaction. This budget
neither changes a release class nor proves that running alongside another
version is appropriate. Advisory migration serialization has its separate
five-minute wait. See [migration statement limits and failure fields](deployment-environments.md#migration-statement-limits-and-failure-fields)
for explicit budgets, transaction scope, and error fields.

## Application-only JSON compatibility

Coupon-unlocked delivery adds `unlockedByCouponIds` inside existing shipping-rate
JSON, with no SQL migration or registry entry. Its application rollout is a
**window** change, not additive-safe for mixed-version serving: the preceding
application strips the unknown key on read and offers the rate to everyone;
a full shipping-settings write by that application erases the gate. Disable
gated rates before rollback and retain their configuration separately. The
shipping rollback test records this limit. SQL class lint does not detect or
certify application-only compatibility.

International manual delivery adds `shipsTo` inside existing shipping-rate
JSON, with no SQL migration or registry entry. The preceding release strips
`shipsTo` on read and treats those options as Poland-only, and a full
shipping-settings write through that release erases the field permanently.
Checkout snapshots created before rollback keep their `allowedCountries` array
so in-flight payments still fulfil against it; record configured destinations
before rolling back.

## Add a migration

1. Add the SQL migration and journal entry using the existing migration process.
   Never change an already applied SQL file or historical journal entry to
   satisfy a release-class declaration.
2. Determine the detected minimum and review the SQL and application
   compatibility independently. For unsupported SQL, either extend the detector
   with a tested conservative rule or retain `unknown-needs-review`. A `window`
   label cannot replace an unknown minimum.
3. Add its exact filename to `drizzle/release-classes.json`. Choose the detected
   minimum or a stronger class; for example, a nullable-column addition may be
   conservatively declared `window` instead of `additive-safe`:

   ```json
   {
     "0198_example.sql": { "class": "window" }
   }
   ```

   If a new migration's minimum is unknown, declare
   `{ "class": "unknown-needs-review" }` without `historical`. This passes
   validation but only records unresolved uncertainty, not clearance to run.
4. Run `pnpm run migration-release-lint` and `pnpm run migration-lint`. Missing
   declarations, labels weaker than the detected minimum, invalid metadata,
   and declarations naming nonexistent SQL files fail validation. A passing
   lint is not permission to migrate or deploy.
5. Update `config-regression/migration-release-classes.snapshot.json` with the
   reviewed filename-to-minimum result, not a stronger declared class. Run
   `pnpm exec vitest run config-regression/migration-release-classes.test.ts --maxWorkers=1`.
   The snapshot covers every SQL file; exact declaration equality and required
   historical markers are checked only through prefix `0196`. New declarations
   may be stronger than their minima and must not carry a historical marker.
   Do not automatically lower declarations to make validation pass.

The initial declaration covers every migration through `0196`. Its labels are
exactly the detector's minima, not retrospective safety claims. Historical
unknowns carry `"historical": true`, explicitly recording that they predate this
rule without inventing a safety class. The marker is required for those unknowns
and rejected for new migration numbers or non-unknown declarations. It changes
neither the detector nor the validation strength. `0177` detects as `window` and
`0189` as `alone` from SQL alone; there are no filename-specific overrides.

## Declared classes and reasons

Written reviews exist for the unresolved migrations
[`0206`](surface-assignments-migration-review.md),
[`0207`](checkout-inline-attempts-migration-review.md),
[`0209`](surface-main-first-verified-migration-review.md) and
[`0210`](oidc-migration-review.md). The
[release preparation](release-preparation-0212-0216.md) covers `0212`, `0213`,
`0214` and `0216`, including their locks and pre-checks. The
[promotion preparation](promotion-preparation-staging-next.md) lists the
`staging-next` migrations missing from `staging` through `0217`, `0206`–`0217`, with a
proposed class and release cut for each. These documents change no declared
class.

- `0208_passkey_rp_id.sql` is declared `additive-safe`, the detected minimum: it
  adds the nullable `rp_id` column without a default to `passkey`. The previous
  release does not read it and its writes leave it empty. Earlier passkeys are
  not backfilled; each records its relying party at its first successful sign-in
  under the new release, as described in [security](security.md).
- `0211_tenant_audit_related_member.sql` is declared `window`, stronger than the
  detected minimum `additive-safe`. The SQL alone is additive: it adds the
  nullable `related_member_id` column to `tenant_audit_events` and the nullable
  `transferred_from_member_id` column to `product_grants`, both without a
  default, and servers of the previous release keep working while it runs. The
  window is for the application released with it. Once staff change a member's
  e-mail address or transfer access, that release stores rows which the previous
  release handles wrongly:
  - The previous release refuses the audit event kinds `member.email_changed` and
    `member.access_transferred`. Every page of the workspace audit list that
    contains one answers `500`, during a rolling deploy and after a rollback.
  - The previous release does not clear `transferred_from_member_id` when the
    holder of transferred access buys the product, is granted it by staff or gets
    it from an import. A later refund of the order the access came from,
    processed by the new release, then ends the access the holder acquired. This
    happens during a rolling deploy, and after a rollback once the new release
    serves again. While only the previous release serves, such a refund leaves
    the transferred access in place instead.

  Stop every server of the previous release before the new one serves, or let no
  staff member use the two actions until the last one has stopped. The production
  manifest replaces servers gradually, so sharing the window of `0212` is not
  enough by itself. Before a rollback past `0211`, record the audit events of the
  two kinds and the grants whose `transferred_from_member_id` is set; do not
  delete audit history. Without such a grant the second failure cannot occur.
  When the new release serves again, review the recorded grants before it
  processes refunds: where the holder acquired the product in between, grant it
  again with the same end date, which clears the column. A staff grant that
  changed no date left no record, so ask staff about those. The integration test
  `adapters/db/member-transfer-previous-release.integration.test.ts` records both
  failures and this repair.
- `0212_tenant_storefront_mode.sql` is declared `window`, the detected minimum:
  it replaces and validates two checks on `tenants` and updates every workspace
  with a listed checkout return origin. The
  [release preparation](release-preparation-0212-0216.md#0212-storefront-mode)
  describes the block of `tenants` and the changed rows.

- `0213_checkout_test_tokens.sql` is declared `alone`, the detected minimum: it
  creates the new `checkout_test_tokens` table with indexes on that table only
  and touches no existing table, so the previous release keeps working while
  it runs. The table holds the single-use test-purchase tokens described in
  [Test purchases on a separate Checkout host](security.md#test-purchases-on-a-separate-checkout-host).
  Retention: the scheduled purge deletes each row one day after it expires.
- `0214_cross_border_vat.sql` is declared `alone`, the detected minimum: it
  adds the nullable `cross_border_vat` column to `tenants` and creates the new
  `order_vat_decisions` table with an index on that table only. The previous
  release does not read either, so it keeps working while the migration runs.
  The table holds the stored VAT decisions described in
  [Cross-border VAT](cross-border-vat.md).
- `0215_studio_reachability.sql` is declared `additive-safe`, the detected
  minimum: it adds two nullable columns without a default to
  `surface_assignments`. The previous release does not read them and its writes
  leave them unchanged. They hold the latest check result described in
  [Recover Studio when its address breaks](custom-domains.md#recover-studio-when-its-address-breaks).
  A server of the previous release, during a rolling deploy or after a rollback,
  does not reset the two columns when it moves Studio, so a stored failure can
  attach to the new domain until the next check, and stays, if that domain was
  verified in manual or hosting-provider mode, until the role is cleared and set
  again.
- `0216_free_checkout_fulfilments.sql` is declared `alone`, the detected
  minimum: it creates the new `free_checkout_fulfilments` table with indexes on
  that table only. It changes no existing table, but its foreign key takes a
  short lock on `tenants` while it is added: reads continue and writes to
  `tenants` wait until the migration commits. The previous release does not read
  the new table, so it keeps working while the migration runs. The table holds
  the durable zero-value checkout fulfilment intents described in
  [Terms acceptance on the Together checkout page](payments.md#terms-acceptance-on-the-together-checkout-page).
- `0217_campaign_run_number.sql` is declared `additive-safe`, the detected
  minimum: it adds the nullable `run_number` column without a default to
  `campaigns`; null counts as zero. The previous release does not read it and
  its writes leave it unchanged, so a campaign that a server of the previous
  release resumes during a rolling deploy or after a rollback keeps its number,
  an answer to a send of its earlier run can still pause it, and a staff change
  whose request read its earlier run is not refused for the run. Servers and
  workers of the previous release also still write the start of a campaign, a
  staff change, an automatic pause and the end of a tick as the whole campaign
  record they read, without a condition on the status, the run or the lease, so
  until they are replaced such a write can overwrite a status, an edit or a
  lease that changed in between. A server of the previous release also deletes a
  campaign that it read as a draft by workspace and id only, so until it is
  replaced such a deletion can remove a campaign that was scheduled or started
  in between. The column marks the campaign runs described in
  [Data atomicity](data-atomicity.md).

- `0218_email_outbox_clean_attempt.sql` is declared `additive-safe`, the detected
  minimum: it adds one nullable integer to `email_outbox`, without a default,
  backfill, index or constraint change. Old projections ignore the column and
  old writes leave it unchanged. With previous attempts, only equality between
  `clean_through_attempt` and `attempts` proves a clean history; NULL or a mismatch
  is conservative ambiguity. Claims clear the proof. An old lease recovery
  increments `attempts`, so it cannot leave a matching clean proof behind.
  Old workers retain their old retry cap and can leave above-cap queued work
  waiting after rollback. The behaviour and operator checks are documented in
  [Transactional provider failures](deliverability.md#transactional-provider-failures).

## Older-release rollback for fixed product prices

The fixed product-price rollout is application-only and does not add or alter a
SQL migration. An older release can therefore start against the same database
without a migration rollback or journal change. That database compatibility does
not mean that the older checkout understands the new currency choice.
Pending price change proposals and shop manifests carrying a currency other than
PLN, EUR or USD are refused when applied after rollout.

Before serving an older application release, reduce every product used by a
legacy standalone, cart or sales-link checkout to the price shape that release
expects: one active, non-imported, one-time price per product, and one shared
currency across every product in a sales link. Use the supported price
management command or route to deactivate the extra active prices; do not edit
SQL or delete price history. If the extra rows remain active, older cart and
sales-link resolution can report an ambiguity or same-currency failure.

Without an explicit `priceId`, the older standalone checkout ignores the new
currency request and uses the product's legacy base `priceCents` and `currency`.
An explicit active, non-imported `priceId` still selects that stored price and
its currency, including EUR or USD. The older hosted page lists prices using
its existing plan controls; it has no new currency switch. Verify both the
legacy base values and any explicitly selectable price before rollback. Do not
advertise the new `currency` request as a selection mechanism on the older release.

When returning to the fixed-price release, re-check each product's active price
list, restore only the intended one-per-currency rows, and verify the public
offer and a hosted checkout in each advertised currency. Existing orders remain
immutable in their recorded amount and currency; rollback changes only which
new checkouts can be selected. Follow the normal release-class review and
runtime smoke gates before switching traffic in either direction.
